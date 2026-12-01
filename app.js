'use strict';
/* Launch Control: David's Apple Reminders as a 3D launch control room (three.js r128, in vendor/).
   Stations sit in rows by urgency: Overdue and Today up front and big, Tomorrow and This week behind, This month and
   Later at the back (smaller, dimmer). Reminders with no date orbit a globe far out past the window ("Deep space").
   The big mission control screen counts down to the next deadline.
   The reminders come from the private davyrockett/launch-control-data repo (tasks.json), which Launch Control Sync on
   David's Mac keeps up to date (mac/ in this repo). "Done" adds the reminder to done.json; the Mac ticks it off.
   Saved on this device (localStorage keys start with "lc."): data (last copy of tasks.json), pending (Done taps the Mac
   hasn't handled yet), theme, sync-token. */

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('lc.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('lc.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const touchy = matchMedia('(pointer: coarse)').matches;
const narrow = () => innerWidth <= 700;

/* =====================================================================================================
   Data: tasks.json from GitHub (via the Mac), and Done taps going back
   ===================================================================================================== */
const REPO = 'https://api.github.com/repos/davyrockett/launch-control-data/contents/';
// The Apps screen's "Save for every app" saves the key as lc.sync-token; otherwise use the one another app keeps here.
const KEYS = ['lc.sync-token', 'ct.sync-token', 'rundown.sync-token', 'sn.sync-token', 'ml.sync-token', 'sp.sync-token',
  'sosed.sync-token', 'ge150.sync-token', 'healthlog-sync-token', 'z4log-sync-token'];
function syncKey() {
  for (const k of KEYS) { try { const v = localStorage.getItem(k); if (v) return v.replace(/^"|"$/g, ''); } catch (e) { /* blocked */ } }
  try { return JSON.parse(localStorage.getItem('js.syncToken')) || ''; } catch (e) { return ''; }
}
const toB64 = (s) => { let bin = ''; new TextEncoder().encode(s).forEach((b) => { bin += String.fromCharCode(b); }); return btoa(bin); };
const fromB64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
function gh(path, opts = {}) {
  return fetch(REPO + path, { cache: 'no-store', ...opts,
    headers: { Authorization: `Bearer ${syncKey()}`, Accept: 'application/vnd.github+json' } });
}
async function readJSON(path) {
  const r = await gh(path).catch(() => null);
  if (!r) return { err: 'offline' };
  if (!r.ok) return { err: r.status === 401 ? 'bad-key' : r.status === 404 ? 'no-access' : 'error' };
  const f = await r.json();
  return { json: JSON.parse(fromB64(f.content)), sha: f.sha };
}

let data = store.get('data', null);        // { updated, checked, tasks: [{id, list, name, due, allDay, priority, repeats}], lists }
let pending = store.get('pending', []);    // [{ id, name, list, at, sent }]
const sync = { state: data ? 'cached' : '', at: 0, busy: false };

async function pull() {
  if (!syncKey()) { sync.state = 'no-key'; drawSync(); return; }
  if (sync.busy) return;
  if (!navigator.onLine) { sync.state = 'offline'; drawSync(); return; }
  sync.busy = true;
  try {
    await sendPending();
    const t = await readJSON('tasks.json');
    if (t.err) { sync.state = t.err; return; }
    data = t.json; store.set('data', data);
    sync.state = 'ok'; sync.at = Date.now();
    if (pending.some((p) => p.sent)) await settlePending();
    refresh();
  } catch (e) { sync.state = 'error'; } finally { sync.busy = false; drawSync(); }
}

// Done taps go into done.json's "requests" for the Mac. Sent ones stay hidden here until the Mac has ticked them off
// and saved the reminders again (a repeating reminder keeps its id and just moves to its next date).
async function sendPending() {
  const todo = pending.filter((p) => !p.sent && Date.now() - p.at > 4500);   // after the Undo moment
  if (!todo.length) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const d = await readJSON('done.json');
    if (d.err) return;
    const reqs = Array.isArray(d.json.requests) ? d.json.requests : [];
    const log = Array.isArray(d.json.log) ? d.json.log : [];
    const same = (p) => (r) => r.id === p.id && r.at === p.at;
    // Already there (an earlier send got through but its answer was lost, e.g. the phone locked): don't send it again,
    // or a repeating reminder would get ticked off twice.
    const fresh = todo.filter((p) => !reqs.some(same(p)) && !log.some(same(p)));
    if (!fresh.length) { todo.forEach((p) => { p.sent = true; }); store.set('pending', pending); return; }
    fresh.forEach((p) => { reqs.push({ id: p.id, name: p.name, list: p.list, at: p.at }); });
    const body = JSON.stringify({ ...d.json, requests: reqs }, null, 1) + '\n';
    const put = await gh('done.json', { method: 'PUT',
      body: JSON.stringify({ message: `Done: ${fresh.map((p) => p.name).join(', ')}`.slice(0, 200), content: toB64(body), sha: d.sha }) }).catch(() => null);
    if (!put) return;
    if (put.ok) { todo.forEach((p) => { p.sent = true; }); store.set('pending', pending); return; }
    if (put.status !== 409 && put.status !== 422) return;   // changed meanwhile: read it again
  }
}
async function settlePending() {
  const d = await readJSON('done.json');
  if (d.err) return;
  const log = Array.isArray(d.json.log) ? d.json.log : [];
  pending = pending.filter((p) => {
    if (Date.now() - p.at > 2 * 864e5) return false;   // give up after two days
    const h = log.find((l) => l.id === p.id && l.at === p.at);
    return !(h && data && data.checked >= h.handled);
  });
  store.set('pending', pending);
}

const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};
function drawSync() {
  const macOld = data && Date.now() - data.checked > 4 * 3600e3;   // the Mac saves at least every 3 hours
  const st = sync.state;
  const [dot, short] =
    st === 'no-key' ? ['bad', 'Needs your access key'] :
    st === 'bad-key' ? ['bad', 'Access key not accepted'] :
    st === 'no-access' ? ['bad', 'Key can\'t reach the data'] :
    !data ? [st === 'offline' ? 'warn' : '', st === 'offline' ? 'Offline' : 'Loading…'] :
    macOld ? ['warn', `Mac last checked ${ago(data.checked)}`] :
    st === 'offline' || st === 'error' || st === 'cached' ? ['warn', `Saved copy · ${ago(data.checked)}`] :
    ['ok', `In sync · ${ago(data.updated)}`];
  $('sync-dot').className = 'dot ' + dot;
  $('sync-text').textContent = short;
  const n = pending.filter((p) => p.sent).length;
  $('sync-line').textContent = {
    'no-key': 'This device doesn\'t have your access key yet. Add it on the Apps screen (Settings > Access key), or paste it below.',
    'bad-key': 'GitHub didn\'t accept the access key on this device (mistyped or expired).',
    'no-access': 'Your access key can\'t reach the launch-control-data repo yet. Give it access on GitHub (the "davyrockett apps" key).',
    offline: 'Offline. Showing the last copy saved on this device.',
    error: 'Something went wrong reaching GitHub. Showing the last copy saved on this device.',
  }[st] || (data ? `Reminders last changed ${ago(data.updated)}. Your Mac last checked ${ago(data.checked)}.` +
    (macOld ? ' That\'s a while: is the Mac asleep or off?' : '') +
    (n ? ` ${n} Done tap${n === 1 ? '' : 's'} waiting for the Mac.` : '') : 'Checking…');
  const k = syncKey();
  $('key-line').textContent = k ? 'This device has an access key saved.' : 'Paste the same access key your other apps use.';
}

/* =====================================================================================================
   Time buckets
   ===================================================================================================== */
const BK = [
  { k: 'overdue', l: 'Overdue', c: 'Abort recovery', col: '#e34948' },
  { k: 'today', l: 'Today', c: 'T-0', col: '#eda100' },
  { k: 'tomorrow', l: 'Tomorrow', c: 'T-1 day', col: '#1baf7a' },
  { k: 'week', l: 'This week', c: 'T-7 days', col: '#1da9b8' },
  { k: 'month', l: 'This month', c: 'T-30 days', col: '#3987e5' },
  { k: 'later', l: 'Later', c: 'Long range', col: '#6c7ee8' },
  { k: 'someday', l: 'Someday', c: 'Deep space', col: '#9085e9' },
];
BK.forEach((b) => { b.t = []; });
const LCOL = { 'Inbox': '#3987e5', 'Personal': '#eb6834', 'Personal Music': '#1baf7a', 'Resounding Joy': '#eda100', 'Crossing': '#e87ba4',
  'Z4': '#e66767', 'Reminders': '#9085e9', 'On hold': '#b4b2a9', 'Long Term Reminders': '#4fb3d9', 'To Watch, Listen, Read': '#c97fd6',
  'Groceries': '#a88b6a' };
const SPARE = ['#d4a72c', '#5fb88a', '#d9748f', '#7f9be0', '#c98b4a', '#62b5b0'];
function lcol(list) {
  if (LCOL[list]) return LCOL[list];
  const h = data && data.lists && data.lists[list];
  if (h) return (LCOL[list] = h);
  let n = 0; for (const ch of list) n = (n * 31 + ch.charCodeAt(0)) | 0;
  return (LCOL[list] = SPARE[Math.abs(n) % SPARE.length]);
}
const day0 = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
const addD = (n) => { const d = day0(); d.setDate(d.getDate() + n); return d; };
const parse = (s) => { const [d, t = '00:00'] = s.split('T'); const [y, m, dd] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return new Date(y, m - 1, dd, h, mi); };
function bucket(t) {
  if (!t.due) return 'someday';
  const d = parse(t.due), dd = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - day0()) / 864e5);
  return dd < 0 ? 'overdue' : dd === 0 ? 'today' : dd === 1 ? 'tomorrow' : dd <= 7 ? 'week' : dd <= 31 ? 'month' : 'later';
}
const BI = (k) => BK.findIndex((b) => b.k === k);
const md = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const wd = (d) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
let RANGE = {};
function ranges() {
  RANGE = { overdue: 'Due before ' + md(day0()), today: wd(day0()), tomorrow: wd(addD(1)), week: md(addD(2)) + ' – ' + md(addD(7)),
    month: md(addD(8)) + ' – ' + md(addD(31)), later: md(addD(32)) + ' and beyond', someday: 'No due date' };
}
function fmt(t) {
  if (!t.due) return 'No date';
  const d = parse(t.due);
  let s = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  if (!t.allDay) s += ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return s;
}

/* =====================================================================================================
   The room (built once; the reminders in it are rebuilt by setTasks)
   ===================================================================================================== */
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FONT = '"Atkinson Hyperlegible", system-ui, sans-serif', HEAD = '"Big Shoulders Display", "Atkinson Hyperlegible", sans-serif';
const NIGHT = { fog: 0x04060b, fogN: 320, fogF: 1100, bg: '#04060b', sky: [[0.008, 0.012, 0.035], [0.07, 0.09, 0.19], [0.22, 0.11, 0.2]], ground: 0x080b10,
  floor: [0x0b0f16, 0.65, 0.36], wall: [0x0b111c, 0.3], mull: 0x161d2b, mount: 0x070a12, desk: [0x161d2b, 0.55], deskTop: 0x0e1420, frame: 0x080c14,
  pad: 0x262a32, keyDim: 0x173a44, strip: 0x2f8f78, inner: 0x0a1426, amb: [0x2a2050, 0.7], hemi: [0x22305a, 0x050505, 0.45],
  sun: [0x8fa8ff, 0.35, -300, 260, -900], room: [0x9fd8ff, 0.35], spot: 2.2, bloom: [0.6, 0.62], aurora: 1, sunM: [0xfff6d8, -700, 300, -1400],
  S: { bg: '#050d16', tx: '#f4f3ee', mu: '#9a9890', sec: '#c3c2b7', line: '#14303a', scan: 'rgba(255,255,255,0.022)', card: 'rgba(6,16,26,0.84)',
    acc: '#5dcaa5', acc2: '#9fe1cb', radar: 'rgba(29,158,117,0.45)', sweep: 'rgba(93,202,165,0.16)', border: '#0f6e56' } };
// "Day" is dusk (David, 2026-11-20, picked from options): the night room a touch lighter, a sunset through the window.
const DAY = { fog: 0xc7dbed, fogN: 420, fogF: 1700, bg: '#0b0d16', sky: [[0.14, 0.18, 0.36], [0.95, 0.55, 0.36], [0.95, 0.42, 0.16]], ground: 0x8d897f,
  floor: [0x1a1f2a, 0.65, 0.36], wall: [0x1c2230, 0.3], mull: 0x161d2b, mount: 0x7d8ca0, desk: [0x232b3a, 0.55], deskTop: 0x0e1420, frame: 0x080c14,
  pad: 0xb5b2aa, keyDim: 0x173a44, strip: 0x2f8f78, inner: 0x0a1426, amb: [0x6a5a78, 0.8], hemi: [0xffb488, 0x1a1a2a, 0.6],
  sun: [0xffa860, 1.0, -60, 20, -200], room: [0x9fd8ff, 0.35], spot: 2.2, bloom: [0.6, 0.62], aurora: 0, sunM: [0xffb070, -500, 60, -1400],
  S: NIGHT.S };
let isDay = false, S = NIGHT.S;

const wrap = $('wrap'), panel = $('panel'), panelBody = $('panel-body'), tip = $('tip');
let W = innerWidth || 1024, H = innerHeight || 768;   // 0 while a page opens in the background
const renderer = new THREE.WebGLRenderer({ antialias: true });
// Full sharpness (David, 2026-11-21: "Up resolution, especially on phone"): phones draw at their own pixel density, up to 3.
renderer.setPixelRatio(touchy ? Math.min(3, devicePixelRatio) : clamp(devicePixelRatio, 1.5, 2));
renderer.setSize(W, H);
wrap.prepend(renderer.domElement);
renderer.domElement.tabIndex = 0;
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x04060b, 320, 1100);
const camera = new THREE.PerspectiveCamera(52, W / H, 0.3, 4000);
const HOME = { p: V(0, 21, 29), t: V(0, 4, -10) };
function homeView() {   // a tall phone screen stands further back (outside the room: those walls hide) to see the whole arc
  const a = W / H;
  if (!(a < 1.2)) { const sx = narrow() ? 0 : 7; return { p: HOME.p.clone().add(V(sx, 0, 0)), t: HOME.t.clone().add(V(sx, 0, 0)) }; }   // clear of the side panel
  // Sized for the front rows: the least urgent back corners may crop at the edges.
  const D = clamp(17.5 / (Math.tan(26 * Math.PI / 180) * a), 36, 125), dir = V(0, 0.42, 0.9).normalize();
  const t = V(0, 4, -9);
  return { p: t.clone().addScaledVector(dir, D), t };
}
const hv0 = homeView();
camera.position.copy(hv0.p);
const controls = new THREE.OrbitControls(camera, renderer.domElement);
controls.target.copy(hv0.t);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.maxDistance = 460; controls.minDistance = 1.5;
let composer = null, bloom = null;
if (THREE.EffectComposer && THREE.UnrealBloomPass && THREE.RenderPass) {
  // The glow pass draws into an off-screen picture first, which loses the browser's edge smoothing; a multisampled
  // picture keeps edges smooth (WebGL 2: every current Mac, iPhone and iPad).
  const rt = renderer.capabilities.isWebGL2 && THREE.WebGLMultisampleRenderTarget
    ? Object.assign(new THREE.WebGLMultisampleRenderTarget(W, H, { format: THREE.RGBAFormat }), { samples: 4 }) : undefined;
  composer = new THREE.EffectComposer(renderer, rt);
  composer.addPass(new THREE.RenderPass(scene, camera));
  bloom = new THREE.UnrealBloomPass(new THREE.Vector2(W, H), 0.6, 0.5, 0.62);
  composer.addPass(bloom);
  composer.setSize(W, H);
}
const mat = (c, o = {}) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.85, metalness: 0.15 }, o));
const basic = (c, o = {}) => new THREE.MeshBasicMaterial(Object.assign({ color: c }, o));
// Textures repeat every TEXU units of real size (not once per face), so a long wall and a small desk share one scale.
const TEXU = 6;
function uvWorld(g, w, h, d) {
  const uv = g.attributes.uv, dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];   // +x, -x, +y, -y, +z, -z faces
  for (let i = 0; i < uv.count; i++) { const f = dims[Math.floor(i / 4)]; uv.setXY(i, uv.getX(i) * f[0] / TEXU, uv.getY(i) * f[1] / TEXU); }
}
const box = (w, h, d, m, x, y, z, p = scene) => { const g = new THREE.BoxGeometry(w, h, d); uvWorld(g, w, h, d); const b = new THREE.Mesh(g, m); b.position.set(x, y, z); p.add(b); return b; };

const amb = new THREE.AmbientLight(0x2a3550, 0.5); scene.add(amb);
const hemi = new THREE.HemisphereLight(0x22305a, 0x050505, 0.45); scene.add(hemi);
const roomL = [[0, 20, 0], [0, 14, -18]].map((p) => { const l = new THREE.PointLight(0x9fd8ff, 0.35, 70); l.position.set(...p); scene.add(l); return l; });
const sunL = new THREE.DirectionalLight(0x8fa8ff, 0.35); sunL.position.set(-300, 260, -900); scene.add(sunL);
const skyU = { uTop: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() } };
scene.add(new THREE.Mesh(new THREE.SphereGeometry(2000, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyU,
  vertexShader: 'varying vec3 vP;void main(){vP=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
  fragmentShader: 'uniform vec3 uTop;uniform vec3 uHor;uniform vec3 uGlow;varying vec3 vP;void main(){float h=clamp(vP.y,0.0,1.0);vec3 c=mix(uHor,uTop,pow(h,0.4));c+=uGlow*pow(1.0-h,12.0)*0.7;gl_FragColor=vec4(c,1.0);}' })));
let sd = 5; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
let stars;
{ const g = new THREE.BufferGeometry(), n = 3000, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const R = 1800, t = rnd() * 6.283, p = Math.acos(0.05 + rnd() * 0.95); a[i * 3] = R * Math.sin(p) * Math.cos(t); a[i * 3 + 1] = R * Math.cos(p); a[i * 3 + 2] = R * Math.sin(p) * Math.sin(t); }
  g.setAttribute('position', new THREE.BufferAttribute(a, 3));
  stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.8, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85 }));
  scene.add(stars); }
const moon = new THREE.Mesh(new THREE.SphereGeometry(40, 32, 32), basic(0xe8e6dc, { fog: false })); moon.position.set(-420, 330, -1300); scene.add(moon);
const sunM = new THREE.Mesh(new THREE.SphereGeometry(55, 32, 32), basic(0xfff6d8, { fog: false })); sunM.position.set(-700, 300, -1400); scene.add(sunM);
const mountM = mat(0x070a12);
for (let i = 0; i < 46; i++) { const a = i / 46 * 6.283 + rnd() * 0.1, r = 760 + rnd() * 180, h = 50 + rnd() * 130; const m = new THREE.Mesh(new THREE.ConeGeometry(90 + rnd() * 90, h, 5), mountM); m.position.set(Math.cos(a) * r, h / 2 - 2, Math.sin(a) * r - 200); m.rotation.y = rnd() * 3; scene.add(m); }
const groundM = mat(0x080b10); const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), groundM); ground.rotation.x = -Math.PI / 2; ground.position.y = -0.06; scene.add(ground);
const floorM = mat(0x0b0f16, { metalness: 0.65, roughness: 0.36 }); const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 60), floorM); floor.rotation.x = -Math.PI / 2; scene.add(floor);
const wallM = mat(0x0b111c, { metalness: 0.3, roughness: 0.7 }), mullM = mat(0x161d2b, { metalness: 0.6, roughness: 0.4 });
box(80, 2.5, 0.6, wallM, 0, 1.25, -30); box(80, 11, 0.6, wallM, 0, 18.5, -30); [-26, -13, 13, 26].forEach((x) => box(0.5, 10.5, 0.5, mullM, x, 7.75, -30));
box(80, 0.08, 0.14, basic(0x1d9e75), 0, 2.56, -29.6);
// Side walls, back wall and ceiling hide while the camera is outside them (a dollhouse view), so you can stand back.
const shell = { l: box(0.6, 24, 60, wallM, -40, 12, 0), r: box(0.6, 24, 60, wallM, 40, 12, 0), b: box(80, 24, 0.6, wallM, 0, 12, 30), c: box(80, 0.6, 60, wallM, 0, 24, 0) };
const shellStrips = [];
const stripM = basic(0x2f8f78, { transparent: true, opacity: 0.55 });
[-15, 0, 15].forEach((x) => shellStrips.push(['c', box(0.35, 0.08, 54, stripM, x, 23.62, 0)]));
[-20, -10, 0, 10, 20].forEach((z) => { shellStrips.push(['l', box(0.12, 18, 0.3, stripM, -39.6, 12, z)], ['r', box(0.12, 18, 0.3, stripM, 39.6, 12, z)]); });
function cullShell() {
  const p = camera.position, on = { l: p.x > -40.3, r: p.x < 40.3, b: p.z < 30.3, c: p.y < 24.3 };
  for (const k in shell) shell[k].visible = on[k];
  shellStrips.forEach(([k, m]) => { m.visible = on[k] && m.userData.on !== false; });
}

// Aurora (night): big soft purple, teal and magenta washes from above that slowly breathe. Off at dusk.
const aurora = { on: 1, lights: [[0x8a4dff, 1.4, 55, -22, 22, -6], [0x1fd6c0, 1.3, 55, 22, 22, -10], [0xff3fb0, 0.8, 45, 0, 22, 16]].map(([c, i, d, x, y, z]) => {
  const l = new THREE.PointLight(c, i, d); l.position.set(x, y, z); l.userData.base = i; scene.add(l); return l; }), strips: [] };
[[0x8a4dff, -18, -6], [0x1fd6c0, 18, -10]].forEach(([c, x, z]) => {
  const m = box(30, 0.2, 0.2, basic(c, { transparent: true, opacity: 0.5 }), x, 23.5, z); aurora.strips.push(m); shellStrips.push(['c', m]); });

// The launch pad outside the window
const PAD = V(0, 0, -220);
const padM = mat(0x262a32); const pad = new THREE.Mesh(new THREE.CylinderGeometry(32, 36, 2, 48), padM); pad.position.set(PAD.x, 1, PAD.z); scene.add(pad);
const tower = new THREE.Group(); tower.position.set(15, 2, PAD.z); scene.add(tower);
const tw = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(7, 80, 7, 1, 12, 1)), new THREE.LineBasicMaterial({ color: 0xd85a30 })); tw.position.y = 40; tower.add(tw);
box(5, 80, 5, mat(0x3a2018), 0, 40, 0, tower);
const arm = box(9, 1.2, 1.2, mat(0x5f5e5a), -6, 52, 0, tower);
const beaconM = basic(0xff4040, { transparent: true }); const beacon = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 12), beaconM); beacon.position.y = 82; tower.add(beacon);
const rocket = new THREE.Group(); rocket.position.set(PAD.x, 2, PAD.z); scene.add(rocket);
const wM = mat(0xf1efe8, { roughness: 0.42, metalness: 0.25 }), rM = mat(0xe24b4a, { roughness: 0.5 }), kM = mat(0x1a1a1a, { roughness: 0.6 });
const core = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 54, 40), wM); core.position.y = 33; rocket.add(core);
[18, 44].forEach((y) => { const r = new THREE.Mesh(new THREE.CylinderGeometry(4.06, 4.06, 1.2, 40), kM); r.position.y = y; rocket.add(r); });
const nose = new THREE.Mesh(new THREE.ConeGeometry(4, 14, 40), rM); nose.position.y = 67; rocket.add(nose);
[-6.6, 6.6].forEach((x) => { const b = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 32, 24), wM); b.position.set(x, 22, 0); rocket.add(b); const c = new THREE.Mesh(new THREE.ConeGeometry(2, 5, 24), rM); c.position.set(x, 40.5, 0); rocket.add(c); });
box(9, 0.6, 9, kM, 0, 6.2, 0, rocket);
const flame = new THREE.Mesh(new THREE.ConeGeometry(5, 28, 24), basic(0xffc04a, { transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
flame.rotation.x = Math.PI; flame.position.y = -8; flame.visible = false; rocket.add(flame);
const flameL = new THREE.PointLight(0xffa040, 0, 300); flameL.position.y = -4; rocket.add(flameL);
const spots = [-48, 48].map((x) => { const s = new THREE.SpotLight(0xfff4e0, 2.2, 340, 0.3, 0.5); s.position.set(x, 3, PAD.z + 52); s.target = core; scene.add(s); box(3, 2, 1, basic(0xfff4e0), x, 3, PAD.z + 52); return s; });
const beams = [-90, 90].map((x, i) => { const g = new THREE.CylinderGeometry(16, 0.8, 460, 24, 1, true); g.translate(0, 230, 0);
  const m = new THREE.Mesh(g, basic(0x9fb8ff, { transparent: true, opacity: 0.045, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
  m.position.set(x, 0, PAD.z - 60); m.userData.ph = i * 2.1; scene.add(m); return m; });
const steamM = () => new THREE.MeshStandardMaterial({ color: 0xc4cad4, transparent: true, opacity: 0, depthWrite: false, roughness: 1 });
const wisps = []; for (let i = 0; i < 22; i++) { const m = new THREE.Mesh(new THREE.SphereGeometry(2.5, 12, 12), steamM()); m.userData.ph = i / 22; scene.add(m); wisps.push(m); }
const plume = []; for (let i = 0; i < 16; i++) { const m = new THREE.Mesh(new THREE.SphereGeometry(6, 12, 12), steamM()); m.userData.a = i / 16 * 6.283; scene.add(m); plume.push(m); }
const shoot = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 60), basic(0xffffff, { transparent: true, opacity: 0, blending: THREE.AdditiveBlending, fog: false })); scene.add(shoot);
let shootT = -1, shootNext = 4; const shootV = V(0, 0, 0);
let dust;
{ const g = new THREE.BufferGeometry(), n = 380, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = (rnd() - 0.5) * 76; a[i * 3 + 1] = 0.5 + rnd() * 22; a[i * 3 + 2] = (rnd() - 0.5) * 56; }
  g.setAttribute('position', new THREE.BufferAttribute(a, 3));
  dust = new THREE.Points(g, new THREE.PointsMaterial({ color: 0x9fe1cb, size: 0.07, transparent: true, opacity: 0.35, depthWrite: false })); scene.add(dust); }

// ---------- drawing on canvases (screens, cards, labels) ----------
const ink = (c) => c;   // bucket colours as they are (dark screens in both looks)
// k draws the same picture with k times the pixels (sharper text); the drawing code keeps its own w x h units.
function ctex(w, h, k = 1) { const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k); const t = new THREE.CanvasTexture(c); t.anisotropy = renderer.capabilities.getMaxAnisotropy(); const x = c.getContext('2d'); x.scale(c.width / w, c.height / h); return { c, x, t, w, h }; }
function fit(x, s, w) { if (x.measureText(s).width <= w) return s; while (s.length > 1 && x.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; }
function rr(x, a, b, w, h, r) { x.beginPath(); if (x.roundRect) x.roundRect(a, b, w, h, r); else x.rect(a, b, w, h); }
function dot(x, cx, cy, r, c) { x.fillStyle = c; x.beginPath(); x.arc(cx, cy, r, 0, 6.283); x.fill(); }
function scan(x, w, h) { x.fillStyle = S.scan; for (let y = 0; y < h; y += 4) x.fillRect(0, y, w, 1); }
function drawCard(tx, t, col) {
  const x = tx.x; x.clearRect(0, 0, 512, 112);
  x.fillStyle = S.card; rr(x, 2, 2, 508, 108, 16); x.fill();
  x.strokeStyle = col; x.globalAlpha = 0.65; x.lineWidth = 2; rr(x, 2, 2, 508, 108, 16); x.stroke(); x.globalAlpha = 1;
  x.fillStyle = col; x.fillRect(14, 20, 6, 72);
  x.fillStyle = S.tx; x.font = '700 31px ' + FONT; x.fillText(fit(x, t.name, 456), 34, 50);
  dot(x, 41, 79, 6, lcol(t.list)); x.font = '22px ' + FONT; x.fillStyle = S.sec;
  x.fillText(fit(x, t.list + (t.due ? '  ·  ' + fmt(t) : ''), 440), 54, 87);
  tx.t.needsUpdate = true;
}
function drawSat(tx, t) {
  const x = tx.x; x.clearRect(0, 0, 512, 84);
  x.fillStyle = S.card; rr(x, 2, 2, 508, 80, 14); x.fill();
  x.strokeStyle = lcol(t.list); x.globalAlpha = 0.6; x.lineWidth = 2; rr(x, 2, 2, 508, 80, 14); x.stroke(); x.globalAlpha = 1;
  dot(x, 30, 42, 9, lcol(t.list)); x.fillStyle = S.tx; x.font = '700 29px ' + FONT; x.fillText(fit(x, t.name, 448), 50, 52);
  tx.t.needsUpdate = true;
}
function drawScreen(b) {
  const { x, w, h } = b.tex;
  x.fillStyle = S.bg; x.fillRect(0, 0, w, h); scan(x, w, h);
  x.strokeStyle = b.col; x.globalAlpha = 0.8; x.lineWidth = 5; x.strokeRect(3, 3, w - 6, h - 6); x.globalAlpha = 1;
  x.fillStyle = ink(b.col); x.font = '800 60px ' + HEAD; x.fillText(b.l.toUpperCase(), 28, 72); x.fillStyle = S.mu; x.font = '24px ' + FONT; x.fillText(b.c, 28, 106);
  x.textAlign = 'right'; x.fillStyle = S.tx; x.font = '800 110px ' + HEAD; x.fillText(b.t.length, w - 28, 108);
  x.fillStyle = S.mu; x.font = '22px ' + FONT; x.fillText(b.t.length === 1 ? 'task' : 'tasks', w - 28, 136); x.textAlign = 'left';
  x.fillStyle = S.sec; x.font = '25px ' + FONT; x.fillText(RANGE[b.k], 28, 150); x.fillStyle = S.line; x.fillRect(28, 172, w - 56, 2);
  if (!b.t.length) { x.fillStyle = S.acc; x.font = '700 38px ' + FONT; x.fillText('All clear', 28, 236); b.tex.t.needsUpdate = true; return; }
  const cnt = {}; b.t.forEach((t) => { cnt[t.list] = (cnt[t.list] || 0) + 1; });
  let px = 28, py = 222; x.font = '25px ' + FONT;
  Object.keys(cnt).forEach((k) => { const s = k + ' ' + cnt[k], tw = x.measureText(s).width + 48; if (px + tw > w - 20) { px = 28; py += 42; }
    if (py > h - 16) return; x.fillStyle = lcol(k); x.fillRect(px, py - 18, 16, 16); x.fillStyle = S.tx; x.fillText(s, px + 24, py); px += tw; });
  b.tex.t.needsUpdate = true;
}

// ---------- the six stations ----------
const deskM = mat(0x161d2b, { metalness: 0.55, roughness: 0.45 }), deskTopM = mat(0x0e1420, { metalness: 0.4, roughness: 0.5 });
const frameM = mat(0x080c14, { metalness: 0.6, roughness: 0.35 }), keyDimM = basic(0x173a44);

// ---------- real materials: surface textures drawn here in code (nothing to download) ----------
// Each set is near-white, so the day/night colours above still set the overall tone; the textures add the detail.
// map = colour detail, bump = small dents and ridges that catch the light, rough = where it's shinier or duller.
function texSet(draw, n = 512) {
  const out = {};
  ['map', 'bump', 'rough'].forEach((k) => {
    const c = document.createElement('canvas'); c.width = c.height = n; draw[k](c.getContext('2d'), n);
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); out[k] = t;
  });
  return out;
}
let tsd = 7; const trnd = () => (tsd = (tsd * 16807) % 2147483647) / 2147483647;
function grain(x, n, amt) {   // fine speckle over everything drawn so far
  const d = x.getImageData(0, 0, n, n), p = d.data;
  for (let i = 0; i < p.length; i += 4) { const v = (trnd() - 0.5) * amt; p[i] += v; p[i + 1] += v; p[i + 2] += v; }
  x.putImageData(d, 0, 0);
}
const g8 = (v) => `rgb(${v},${v},${v})`;
// Raised-floor tiles: 2 x 2 per texture, each a slightly different shade, with dark seams and a bevel.
const floorT = texSet({
  map: (x, n) => { const h = n / 2; for (let i = 0; i < 4; i++) { const tx = (i % 2) * h, ty = (i >> 1) * h;
      x.fillStyle = g8(228 + Math.round(trnd() * 16)); x.fillRect(tx, ty, h, h);
      x.fillStyle = 'rgba(255,255,255,0.22)'; x.fillRect(tx + 5, ty + 5, h - 10, 3); x.fillRect(tx + 5, ty + 5, 3, h - 10);
      x.fillStyle = 'rgba(0,0,0,0.1)'; x.fillRect(tx + 5, ty + h - 8, h - 10, 3); x.fillRect(tx + h - 8, ty + 5, 3, h - 10);
      x.strokeStyle = g8(172); x.lineWidth = 4; x.strokeRect(tx + 1, ty + 1, h - 2, h - 2); }
    grain(x, n, 16); },
  bump: (x, n) => { const h = n / 2; x.fillStyle = '#000'; x.fillRect(0, 0, n, n);
    for (let i = 0; i < 4; i++) { const tx = (i % 2) * h, ty = (i >> 1) * h; x.fillStyle = g8(150); x.fillRect(tx + 4, ty + 4, h - 8, h - 8); x.fillStyle = '#fff'; x.fillRect(tx + 9, ty + 9, h - 18, h - 18); }
    grain(x, n, 10); },
  rough: (x, n) => { x.fillStyle = g8(200); x.fillRect(0, 0, n, n); const h = n / 2;
    for (let i = 0; i < 4; i++) { x.fillStyle = g8(170 + Math.round(trnd() * 50)); x.fillRect((i % 2) * h + 6, (i >> 1) * h + 6, h - 12, h - 12); }
    grain(x, n, 40); },
});
// Brushed metal: long horizontal streaks.
function streaks(x, n, base, spread, alpha) {
  x.fillStyle = g8(base); x.fillRect(0, 0, n, n);
  for (let i = 0; i < 2600; i++) { const v = Math.round(base + (trnd() - 0.5) * spread), y = trnd() * n, len = 40 + trnd() * 380;
    x.fillStyle = `rgba(${v},${v},${v},${alpha})`; x.fillRect(trnd() * n - 40, y, len, 1 + (trnd() < 0.2 ? 1 : 0)); }
}
const metalT = texSet({
  map: (x, n) => { streaks(x, n, 225, 50, 0.55); grain(x, n, 6); },
  bump: (x, n) => { streaks(x, n, 128, 120, 0.5); },
  rough: (x, n) => { streaks(x, n, 190, 90, 0.6); },
});
// Wall panels: two panels across, a seam halfway up, screws in the corners.
function panels(x, n, face, seam, screw) {
  x.fillStyle = face; x.fillRect(0, 0, n, n); const h = n / 2;
  x.fillStyle = seam; x.fillRect(0, 0, n, 5); x.fillRect(0, h - 2, n, 5); x.fillRect(0, 0, 5, n); x.fillRect(h - 2, 0, 5, n);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const sx = (i >> 1) * h + (i % 2 ? h - 18 : 18), sy = (j >> 1) * h + (j % 2 ? h - 18 : 18);
    x.fillStyle = screw; x.beginPath(); x.arc(sx, sy, 5, 0, 6.283); x.fill(); }
}
const wallT = texSet({
  map: (x, n) => { panels(x, n, g8(232), g8(150), g8(170)); x.fillStyle = 'rgba(255,255,255,0.25)';
    for (let i = 0; i < 4; i++) x.fillRect((i % 2) * n / 2 + 8, (i >> 1) * n / 2 + 8, n / 2 - 16, 2); grain(x, n, 12); },
  bump: (x, n) => { panels(x, n, g8(200), '#000', '#fff'); grain(x, n, 8); },
  rough: (x, n) => { panels(x, n, g8(215), g8(255), g8(120)); grain(x, n, 30); },
});
// Keyboard decks: matte rubber with a fine non-slip dot grid.
function dots(x, n, base, dot) { x.fillStyle = base; x.fillRect(0, 0, n, n); x.fillStyle = dot; for (let i = 4; i < n; i += 8) for (let j = 4; j < n; j += 8) { x.beginPath(); x.arc(i, j, 1.6, 0, 6.283); x.fill(); } }
const rubberT = texSet({
  map: (x, n) => { dots(x, n, g8(232), g8(244)); grain(x, n, 8); },
  bump: (x, n) => { dots(x, n, '#000', '#fff'); },
  rough: (x, n) => { dots(x, n, g8(255), g8(200)); },
});
function dress(m, t, bump) { m.map = t.map; m.bumpMap = t.bump; m.bumpScale = bump; m.roughnessMap = t.rough; m.needsUpdate = true; }
dress(floorM, floorT, 0.035); dress(wallM, wallT, 0.04); dress(mullM, metalT, 0.008);
dress(deskM, metalT, 0.008); dress(frameM, metalT, 0.006); dress(deskTopM, rubberT, 0.01);
{ const uv = floor.geometry.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 80 / TEXU, uv.getY(i) * 60 / TEXU); }
const STEP = 1.12, SLOTS = 5;
// Rows by urgency: NOW up front and big, NEXT in the middle, LATER at the back (smaller and dimmer). Deep space is outside.
const LAY = [{ x: -5.6, z: 5, s: 1.1, dim: 1 }, { x: 5.6, z: 5, s: 1.1, dim: 1 },
  { x: -17.5, z: -8, s: 0.95, dim: 0.84 }, { x: 17.5, z: -8, s: 0.95, dim: 0.84 },
  { x: -25, z: -21, s: 0.82, dim: 0.64 }, { x: 25, z: -21, s: 0.82, dim: 0.64 }];
const FACE = V(0, 0, 44);   // every console turns toward a point behind the usual view
const CARDG = new THREE.PlaneGeometry(4.6, 1.0), LABG = new THREE.PlaneGeometry(3.4, 0.56), SATG = new THREE.SphereGeometry(0.16, 12, 12);
const picks = []; let cardMeshes = [];
BK.slice(0, 6).forEach((b, i) => {
  const L = LAY[i], g = new THREE.Group();
  g.position.set(L.x, 0, L.z); g.rotation.y = Math.atan2(FACE.x - L.x, FACE.z - L.z); g.scale.setScalar(L.s); scene.add(g); b.g = g; b.dim = L.dim;
  const col = new THREE.Color(b.col), accM = basic(col);
  const d = box(8.4, 2.4, 3.2, deskM, 0, 1.2, 0, g);
  const kb = box(8.4, 0.22, 1.9, deskTopM, 0, 2.5, 0.85, g); kb.rotation.x = 0.3;
  for (let k = 0; k < 14; k++) box(0.46, 0.08, 0.3, k % 5 === 0 ? accM : keyDimM, -3.25 + (k % 7) * 1.08, 0.14, k < 7 ? -0.35 : 0.25, kb);
  b.strip = basic(col, { transparent: true, opacity: 0.9 }); box(8.4, 0.09, 0.09, b.strip, 0, 2.44, 1.64, g);
  const pool = new THREE.Mesh(new THREE.CircleGeometry(5.5, 40), basic(col, { transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false }));
  pool.rotation.x = -Math.PI / 2; pool.position.set(0, 0.04, 2); g.add(pool); pool.material.opacity = 0.1 * L.dim;
  const pl = new THREE.PointLight(col, 0.75 * L.dim * L.dim, 16); pl.position.set(0, 3.4, 3); g.add(pl); b.pl = pl;
  const sg = new THREE.Group(); sg.position.set(0, 5, -0.9); sg.rotation.x = -0.18; g.add(sg);
  const fr = box(7.7, 4.4, 0.3, frameM, 0, 0, 0, sg);
  b.tex = ctex(640, 360, 2);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 4.05), basic(0xffffff, { map: b.tex.t })); scr.position.z = 0.2; sg.add(scr); b.scrM = scr.material;
  if (i === 0) {   // Overdue: two alarm beacons that flash in turn
    b.beacons = [-3.75, 3.75].map((bx) => { box(0.62, 0.22, 0.62, frameM, bx, 2.3, 0.05, sg);
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), basic(0xff3b30, { transparent: true })); m.position.set(bx, 2.58, 0.05); sg.add(m); return m; });
  }
  [d, fr, scr].forEach((m) => { m.userData.bi = i; picks.push(m); });
  b.cs = new THREE.Group(); b.cs.position.set(0, 7.75, -0.9); g.add(b.cs); b.cards = []; b.off = 0;
});
// The runway: a thin line down the middle of the floor. (The balls that ran along it were removed, David 2026-11-21.)
const RUN = { z0: -28, z1: 16 };
box(0.12, 0.04, RUN.z1 - RUN.z0, basic(0x1d9e75), 0, 0.04, (RUN.z0 + RUN.z1) / 2);
// ---------- fit-out (David, 2026-11-21, picked from previews): the built detail that makes it a working room ----------
// Ceiling trusses with light panels, server racks, a window sill, floor markings and a glow strip under each desk.
// No extra lights: all of it is plain geometry and glowing colour, so it costs almost nothing.
{ const hide = (k, m) => { shellStrips.push([k, m]); return m; };   // goes away with its wall or the ceiling (dollhouse view)
  [-24, -12, 0, 12, 24].forEach((z) => hide('c', box(79, 1.1, 0.6, mullM, 0, 23.1, z)));
  [-27, 27].forEach((x) => hide('c', box(0.6, 0.8, 59, mullM, x, 22.6, 0)));
  const panM = basic(0xbfe6ff, { transparent: true, opacity: 0.5 });
  [[-8, 6], [8, 6], [-18, -6], [18, -6], [-8, -18], [8, -18]].forEach(([x, z]) => { hide('c', box(9, 0.12, 2.6, panM, x, 23.55, z)); hide('c', box(9.6, 0.3, 3.2, frameM, x, 23.6, z)); });
  box(80, 0.3, 1.6, mullM, 0, 2.65, -29); box(80, 0.6, 1.2, mullM, 0, 13.2, -29.3);   // window sill and header
  const lineM = basic(0x2f8f78, { transparent: true, opacity: 0.8 });
  [-26, -13, 13, 26].forEach((x) => box(0.08, 10.4, 0.08, lineM, x, 7.8, -29.7));
  // Server racks along the side walls: one drawn front panel of slots and status lights.
  const rc = document.createElement('canvas'); rc.width = 256; rc.height = 512; const rx = rc.getContext('2d');
  rx.fillStyle = '#05070b'; rx.fillRect(0, 0, 256, 512); rx.strokeStyle = '#1a2230'; rx.lineWidth = 3; rx.strokeRect(6, 6, 244, 500);
  for (let y = 20; y < 492; y += 20) { rx.fillStyle = '#0b1018'; rx.fillRect(16, y, 224, 15);
    for (let k = 0; k < 9; k++) if (trnd() < 0.6) { rx.fillStyle = ['#3dffb0', '#3dffb0', '#ffb030', '#4aa8ff', '#ff4a40'][Math.floor(trnd() * 4.3)]; rx.fillRect(24 + k * 9, y + 5, 5, 5); }
    rx.fillStyle = '#131b28'; for (let k = 0; k < 10; k++) rx.fillRect(120 + k * 11, y + 3, 7, 9); }
  const rT = new THREE.CanvasTexture(rc); rT.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const rackM = [mullM, mullM, mullM, mullM, basic(0xffffff, { map: rT }), mullM], rackG = new THREE.BoxGeometry(5.6, 11, 1.6);
  [-1, 1].forEach((sd) => { const k = sd < 0 ? 'l' : 'r';
    [-22, -15, -8, 8, 15, 22].forEach((z) => { const m = new THREE.Mesh(rackG, rackM); m.position.set(sd * 38.7, 5.5, z); m.rotation.y = -sd * Math.PI / 2; scene.add(m); hide(k, m); });
    hide(k, box(0.15, 0.15, 58, basic(0x2fe0c0, { transparent: true, opacity: 0.8 }), sd * 39.5, 0.12, 0)); });
  // Hazard stripes round the NOW row.
  const hc = document.createElement('canvas'); hc.width = hc.height = 64; const hx = hc.getContext('2d'); hx.fillStyle = '#eda100'; hx.fillRect(0, 0, 64, 64);
  hx.fillStyle = '#0a0a0a'; hx.beginPath(); hx.moveTo(0, 64); hx.lineTo(32, 0); hx.lineTo(64, 0); hx.lineTo(32, 64); hx.fill();
  const stripe = (w, dp, x, z) => { const t = new THREE.CanvasTexture(hc); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(Math.max(w, dp) / 0.5, 1); if (dp > w) t.rotation = Math.PI / 2;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, dp), basic(0xffffff, { map: t, transparent: true, opacity: 0.6, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.035, z); scene.add(m); };
  stripe(27, 0.4, 0, 0.6); stripe(27, 0.4, 0, 9.4); stripe(0.4, 9.2, -13.5, 5); stripe(0.4, 9.2, 13.5, 5);
  BK.slice(0, 6).forEach((b) => box(8.2, 0.1, 0.1, basic(b.col, { transparent: true, opacity: 0.8 * b.dim }), 0, 0.12, 1.66, b.g));
}
// Row names painted on the floor (redrawn with the screens, so they pick up the heading font once it has loaded).
const marks = [['NOW', 8.2, 5, '#ffe1d8'], ['NEXT', -3, 10, '#eda100'], ['LATER', -15.5, 9, '#5dcaa5']].map(([txt, z, w, col]) => {
  const tx = ctex(1024, 256);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 4), basic(0xffffff, { map: tx.t, transparent: true, opacity: 0.55, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.set(0, 0.03, z); scene.add(m); return { tx, txt, col }; });
function drawMarks() {
  marks.forEach(({ tx, txt, col }) => { const x = tx.x; x.clearRect(0, 0, 1024, 256); x.fillStyle = col; x.font = '800 210px ' + HEAD; x.textAlign = 'center'; x.fillText(txt, 512, 200); tx.t.needsUpdate = true; });
}
function applyDim() {   // the back rows sit in a dimmer part of the room
  BK.slice(0, 6).forEach((b) => { const v = b.dim; b.scrM.color.setScalar(v); b.cards.forEach((m) => m.material.color.setScalar(v)); });
}

// ---------- Deep space (no due date) ----------
// Far out past the window: nothing here is due, so it drifts at a distance.
const HB = BK[6], DS = V(24, 10, -82), DK = 2.8, SK = 1.7;   // DK: globe size; SK: the spread-out ring
const dsG = new THREE.Group(); dsG.position.copy(DS); dsG.scale.setScalar(DK); scene.add(dsG);
const globe = new THREE.Group(); dsG.add(globe);
const innerM = basic(0x0a1426); const inner = new THREE.Mesh(new THREE.SphereGeometry(1.75, 32, 32), innerM); globe.add(inner); inner.userData.bi = 6; picks.push(inner);
globe.add(new THREE.Mesh(new THREE.IcosahedronGeometry(1.95, 2), basic(0x1d9e75, { wireframe: true, transparent: true, opacity: 0.45 })));
const eq = new THREE.Mesh(new THREE.TorusGeometry(2.5, 0.025, 6, 80), basic(0x9085e9, { transparent: true, opacity: 0.7 })); eq.rotation.x = Math.PI / 2.3; globe.add(eq);
const sats = [];
const plaque = ctex(512, 96, 2);
const pm = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.68), basic(0xffffff, { map: plaque.t, transparent: true })); pm.position.set(0, 3.1, 0); dsG.add(pm); pm.userData.bi = 6; picks.push(pm);
function drawPlaque() {
  const x = plaque.x; x.clearRect(0, 0, 512, 96); x.fillStyle = S.card; rr(x, 2, 2, 508, 92, 14); x.fill();
  x.fillStyle = ink('#9085e9'); x.font = '800 40px ' + HEAD; x.fillText('DEEP SPACE', 24, 46);
  x.fillStyle = S.sec; x.font = '24px ' + FONT; x.fillText('Someday · ' + HB.t.length + ' with no date', 24, 80); plaque.t.needsUpdate = true;
}

// ---------- Deep space by list: one small solar system per list (David, 2026-11-21) ----------
// "One cloud" is the original globe; "By list" gives each list its own sun (its colour, "Crossing · 13") with that list's
// reminders as planets on their own rings. The two layouts blend (lb 0 -> 1) so the planets fly between them.
let byList = store.get('deep-lists', false), lb = byList ? 1 : 0, dsW = 0;
const SYS_Y = 14;
const SUN_COL = 0xffffff;   // every list's sun: pale gold (from SUN_TEX), unlike any list colour
// The suns' surface: pale gold with darker granules and bright flecks, so it reads as a texture instead of one blown-out
// glow (dim enough that the bloom doesn't wash out the cage around it).
let SUN_TEX = null;
function sunTex() {
  if (SUN_TEX) return SUN_TEX;
  const c = document.createElement('canvas'); c.width = 512; c.height = 256; const x = c.getContext('2d');
  x.fillStyle = '#d6bd88'; x.fillRect(0, 0, 512, 256);
  let sd = 7; const r = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  const blob = (col, a, n, rmin, rmax) => { x.fillStyle = col; for (let i = 0; i < n; i++) {
    const px = r() * 512, py = 20 + r() * 216, rad = rmin + r() * (rmax - rmin); x.globalAlpha = a * (0.5 + r() * 0.5);
    [-512, 0, 512].forEach((o) => { x.beginPath(); x.ellipse(px + o, py, rad * 1.6, rad, 0, 0, 6.283); x.fill(); }); } };
  blob('#8f6a3a', 0.55, 260, 3, 9);    // granules
  blob('#f6e6bd', 0.6, 220, 2, 7);     // bright cells
  blob('#6e4a24', 0.7, 9, 6, 13);      // a few sunspots
  blob('#fff6dc', 0.9, 40, 1, 2.5);    // flecks
  x.globalAlpha = 1;
  SUN_TEX = new THREE.CanvasTexture(c);
  return SUN_TEX;
}   // height of the middle row of solar systems
const systems = [];
function buildSystems() {
  systems.forEach((y) => { scene.remove(y.sun); scene.remove(y.lab); y.sun.geometry.dispose(); y.sun.material.dispose(); [y.halo, y.cage, y.ring].forEach((m) => { m.geometry.dispose(); m.material.dispose(); }); y.lab.material.dispose(); y.tx.t.dispose(); });
  systems.length = 0;
  const groups = {}; sats.forEach((o) => { (groups[o.t.list] = groups[o.t.list] || []).push(o); });
  const all = Object.keys(groups).map((k) => { const n = groups[k].length, R = 1.4 + Math.sqrt(n) * 1.35, cols = n > 6 ? 2 : 1; return { list: k, os: groups[k], n, R, cols, rows: Math.ceil(n / cols), w: Math.max(2 * R, R + 2.2 + cols * 4.4) + 2.5 }; })
    .sort((a, b) => b.n - a.n);
  const rows = [[], [], []], rw = [0, 0, 0];   // three rows, biggest systems shared out so the rows are about as wide
  all.forEach((y) => { const r = rw.indexOf(Math.min(...rw)); rows[r].push(y); rw[r] += y.w; });
  rows.forEach((row, r) => { let x = DS.x - rw[r] / 2; row.forEach((y) => { y.c = V(x + y.R + 1.25, SYS_Y + (1 - r) * 9, DS.z + (r - 1) * 3); x += y.w; }); });
  dsW = Math.max(...rw);
  let sd3 = 23; const r3 = () => (sd3 = (sd3 * 16807) % 2147483647) / 2147483647;
  all.forEach((y) => {
    y.sunR = 0.45 + Math.sqrt(y.n) * 0.16;
    // The sun is a warm white-gold (David, 2026-12-01: "a different color than the ones that orbit it"); a faint halo in the
    // list's colour keeps it tied to its planets.
    y.sun = new THREE.Mesh(new THREE.SphereGeometry(y.sunR, 28, 20), basic(SUN_COL, { map: sunTex(), transparent: true })); y.sun.position.copy(y.c); scene.add(y.sun);
    y.halo = new THREE.Mesh(new THREE.SphereGeometry(y.sunR * 2.1, 28, 20), basic(lcol(y.list), { transparent: true, opacity: 0, depthWrite: false, side: THREE.BackSide }));
    y.sun.add(y.halo);
    // Like the One cloud globe (David, 2026-12-01: "some cool texture … like the one cloud view has"): a slowly turning
    // wireframe cage and a tilted ring, both in the list's colour.
    y.cage = new THREE.Mesh(new THREE.IcosahedronGeometry(y.sunR * 1.4, 1), basic(lcol(y.list), { wireframe: true, transparent: true, opacity: 0, depthWrite: false }));
    y.ring = new THREE.Mesh(new THREE.TorusGeometry(y.sunR * 1.75, 0.03, 6, 64), basic(lcol(y.list), { transparent: true, opacity: 0, depthWrite: false }));
    y.ring.rotation.set(Math.PI / 2.3, 0, (r3() - 0.5) * 0.6); y.sun.add(y.cage, y.ring);
    y.tx = ctex(512, 96, 2);
    y.lab = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.68), basic(0xffffff, { map: y.tx.t, transparent: true, depthWrite: false })); y.lab.scale.setScalar(2); scene.add(y.lab);
    y.sun.userData = { bi: 6, list: y.list, n: y.n }; y.lab.userData = y.sun.userData;
    y.q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.28 + r3() * 0.12, 0, (r3() - 0.5) * 0.2));
    y.os.forEach((o, j) => {
      o.sys = y; o.r2 = 1.1 + (y.R - 1.1) * (j + 1) / y.n; o.sp2 = 0.55 / Math.sqrt(o.r2); o.th2 = r3() * 6.283;
      const cj = Math.floor(j / y.rows), rj = j % y.rows;   // Spread: labelled columns beside the sun (two for a long list)
      o.tgt2 = y.c.clone().add(V(y.R * 0.35 + 0.8 + cj * 4.4, ((y.rows - 1) / 2 - rj) * 0.8, 0));
    });
    cardMeshes.push(y.sun, y.lab); systems.push(y);
    drawSys(y);
  });
}
function drawSys(y) {
  const x = y.tx.x; x.clearRect(0, 0, 512, 96); x.fillStyle = S.card; rr(x, 2, 2, 508, 92, 14); x.fill();
  x.strokeStyle = lcol(y.list); x.globalAlpha = 0.6; x.lineWidth = 2; rr(x, 2, 2, 508, 92, 14); x.stroke(); x.globalAlpha = 1;
  dot(x, 34, 48, 11, lcol(y.list)); x.fillStyle = S.tx; x.font = '700 36px ' + FONT; x.fillText(fit(x, y.list, 360), 58, 61);
  x.textAlign = 'right'; x.fillStyle = S.sec; x.font = '32px ' + FONT; x.fillText(y.n, 488, 60); x.textAlign = 'left';
  y.tx.t.needsUpdate = true;
}

// ---------- a gentle word on the big screen (David, 2026-11-21: "something gentle to get me motivated that's always new") ----------
// Written here (no AI, works offline). Lines that use the real reminders and the time of day keep it feeling fresh;
// lc.msg-seen remembers recent ones so nothing repeats until most of the pool has been shown.
const NUM = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const num = (n) => NUM[n] || String(n);
const MSG = {
  calm: [
    'One small thing, done well, is a good day’s start.',
    'You don’t have to do it all. Just the next bit.',
    'Progress counts even when it’s quiet.',
    'Five minutes on one thing is enough to get moving.',
    'Start messy. Tidy later.',
    'The list isn’t a scoreboard. It’s a map.',
    'Nothing here needs to be perfect. It just needs a turn.',
    'Pick the one that would feel lightest to finish.',
    'A rocket burns most of its fuel in the first minute. Getting started is the hard part.',
    'Small steps still leave footprints.',
    'Done is a lovely word. Let’s earn one.',
    'Be kind to the person who wrote this list. That’s you.',
    'Take a breath. Then one thing.',
    'You’ve handled harder days than this one.',
    'You can come back to the rest. Really.',
    'One tick on the list changes how the whole list feels.',
    'Every mission is a lot of small checks in a row.',
    'Ground control says: you’re doing fine.',
    'If it takes two minutes, it’s a gift to future you.',
    'Rest is part of the flight plan too.',
    'Slow is smooth. Smooth is fast.',
    'Let one thing be easy today.',
    'No rush. Just a direction.',
    'Even the moon goes one phase at a time.',
    'You don’t need motivation to start. Starting makes the motivation.',
    'Clear one small thing and let it count.',
    'A good practice session starts with tuning up. So does a good day.',
    'You know how to break a hard passage into small bars. Same idea.',
    'Play it slow first. Speed comes later.',
    'Today doesn’t have to be a big day. A real one is enough.',
    'The best time to start was earlier. The next best is now, gently.',
    'One clean bar beats a messy run-through.',
    'Steady hands. One switch at a time.',
    'Your future self is cheering you on.',
    'Fewer things, done with care.',
    'It’s okay if today’s mission is a short one.',
    'Just open it. You don’t have to finish it yet.',
    'Something small and finished beats something big and waiting.',
    'Check one box, then decide what’s next.',
    'All systems are fine. Including you.',
    'Look how far the list has already come.',
    'Make it easy to start: set it up, then step in.',
    'Momentum is gentle at first. Give it a nudge.',
    'You’re allowed to do the fun one first.',
    'Stay curious about the next step instead of worried about the whole climb.',
    'Every orbit started with a slow lift-off.',
    'A little at a time is still all the way, eventually.',
    'Good enough, sent, is better than perfect, waiting.',
    'You’re building the day one small decision at a time.',
    'Breathe out. Pick up where you left off.',
    'Tidy one corner. The rest will feel lighter.',
    'Quiet effort adds up.',
    'Showing up is most of the job.',
    'Trust the plan you made when you were calm.',
    'Even a short burn changes the orbit.',
    'Let’s get one thing off the launch pad.',
    'Your list believes in you. Mostly.',
    'Nothing here is an emergency. It’s just a next step.',
    'You get to choose what matters most right now.',
    'Make a little room. Then make a little progress.',
  ],
  morning: ['Good morning. Coffee first, then one small win.', 'Fresh day, clean slate. What’s one easy start?', 'Morning. Let’s warm up with something light.', 'The day is wide open. Pick a gentle first step.'],
  afternoon: ['Afternoon check-in: one thing, then a break.', 'Halfway through the day. A small finish would feel good.', 'Afternoon slump? Pick the shortest task on the board.', 'Plenty of day left for one good thing.'],
  evening: ['Evening. One tiny thing, then let the day rest.', 'Wind-down mode: anything quick to set tomorrow up?', 'You did enough today. One more small one, only if you want.', 'Evening light. Easy does it.'],
  night: ['It’s late. The list will keep. Rest well.', 'Night shift: nothing here needs you right now.', 'Stars are out. Tomorrow you’ll be fresher.', 'Late night. Maybe just write down what’s on your mind and sleep.'],
  overdue: [
    (n) => `${num(n)} overdue. That’s just a list, not a verdict. Pick one.`,
    (n) => `${num(n)} waiting in recovery. Bring one home.`,
    (n) => `${num(n)} things are late, and that’s okay. Start with the smallest.`,
    (n) => `Overdue isn’t failure. It’s just “not yet.” ${num(n)} not-yets.`,
    (n) => `${num(n)} overdue. Could any be crossed off as no longer needed?`,
  ],
  today: [
    (n) => `${num(n)} on today’s flight plan. One at a time.`,
    (n) => `Today has ${num(n).toLowerCase()} for you. Plenty of time.`,
    (n) => `${num(n)} for today. Pick the one you’d enjoy most.`,
  ],
  pick: [
    (t) => `Maybe just start with “${t}.”`,
    (t) => `“${t}” could be a nice small win.`,
    (t) => `What’s the very first step of “${t}”? Just that.`,
    (t) => `How about five minutes on “${t}”?`,
    (t) => `Clear the runway: “${t}.”`,
  ],
  clear: ['Board’s clear. Enjoy the quiet.', 'Nothing overdue, nothing pressing. Nicely done.', 'All clear today. Good time to rest or to plan.', 'Smooth skies. Take the win.'],
};
const msg = { text: '', at: 0, next: 0 };
function pickMsg() {
  const od = BK[0].t, td = BK[1].t, hr = new Date().getHours();
  const part = hr < 5 ? 'night' : hr < 12 ? 'morning' : hr < 17 ? 'afternoon' : hr < 22 ? 'evening' : 'night';
  const pool = MSG.calm.concat(MSG[part]);
  if (od.length) pool.push(...MSG.overdue.map((f) => f(od.length)));
  if (td.length) pool.push(...MSG.today.map((f) => f(td.length)));
  const near = od.concat(td);
  if (near.length) { const t = near[Math.floor(Math.random() * near.length)], nm = t.name.length > 42 ? t.name.slice(0, 40) + '…' : t.name; pool.push(...MSG.pick.map((f) => f(nm))); }
  if (!od.length && !td.length) pool.push(...MSG.clear);
  const seen = store.get('msg-seen', []);
  let fresh = pool.filter((m) => !seen.includes(m) && m !== msg.text); if (!fresh.length) fresh = pool.filter((m) => m !== msg.text);
  msg.text = fresh[Math.floor(Math.random() * fresh.length)]; msg.at = performance.now(); msg.next = Date.now() + 20 * 60000;
  store.set('msg-seen', [msg.text].concat(seen).slice(0, 80));
}
function wrapText(x, s, w) {
  const out = []; let line = '';
  s.split(' ').forEach((word) => { const t = line ? line + ' ' + word : word; if (x.measureText(t).width > w && line) { out.push(line); line = word; } else line = t; });
  if (line) out.push(line); return out;
}

// ---------- the big mission control screen ----------
const BIG = { x: 0, y: 18.5, z: -29.3, w: 27, h: 9 };
const big = ctex(1536, 512, touchy ? 1.5 : 2);
const bigScr = new THREE.Mesh(new THREE.PlaneGeometry(BIG.w, BIG.h), basic(0xffffff, { map: big.t })); bigScr.position.set(BIG.x, BIG.y, BIG.z); scene.add(bigScr);
bigScr.userData.big = true; picks.push(bigScr); box(28, 9.8, 0.3, frameM, 0, 18.5, -29.5);
let tasks = [], blips = [], segs = [], bigHover = null;
const RC = { x: 1290, y: 262, r: 190 };
function drawBig(T) {
  const { x, w, h } = big;
  x.fillStyle = S.bg; x.fillRect(0, 0, w, h); scan(x, w, h); x.strokeStyle = S.border; x.lineWidth = 6; x.strokeRect(3, 3, w - 6, h - 6);
  const n = new Date();
  x.fillStyle = S.acc; x.font = '800 50px ' + HEAD; x.fillText('MISSION CONTROL', 48, 74);
  x.fillStyle = S.mu; x.font = '30px ' + FONT;
  x.fillText(n.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + '   ' + n.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' }), 48, 114);
  if (!msg.text && tasks.length) pickMsg();
  if (bigHover && bigHover.kind === 'msg') { x.fillStyle = S.line; rr(x, 36, 136, 952, 228, 12); x.fill(); }
  if (msg.text) {
    let size = 60, lines = [];
    for (; size >= 36; size -= 4) { x.font = '600 ' + size + 'px ' + FONT; lines = wrapText(x, msg.text, 920); if (lines.length <= 3) break; }
    const lh = size * 1.24, top = 250 - (lines.length * lh) / 2 + size * 0.8;   // centred between the date and the bar
    x.globalAlpha = clamp((performance.now() - msg.at) / 800, 0, 1); x.fillStyle = S.tx;
    lines.slice(0, 3).forEach((l, k) => x.fillText(l, 48, top + k * lh)); x.globalAlpha = 1;
  } else { x.fillStyle = S.tx; x.font = '500 64px ' + FONT; x.fillText('Waiting for data', 48, 236); }
  segs = []; let bx = 48; const bw = 920, tot = tasks.length;
  if (tot) BK.forEach((b, i) => {
    const sw = bw * b.t.length / tot; if (sw <= 0) return;
    const hv = bigHover && bigHover.kind === 'seg' && bigHover.i === i;
    x.fillStyle = b.col; x.globalAlpha = hv ? 1 : 0.85; x.fillRect(bx, hv ? 378 : 384, Math.max(2, sw - 4), hv ? 38 : 26); x.globalAlpha = 1;
    x.fillStyle = hv ? S.tx : S.sec; x.font = (hv ? '700 ' : '') + '21px ' + FONT;
    const lb = b.t.length + ' ' + b.l.toLowerCase();
    if (x.measureText(lb).width < sw - 6) x.fillText(lb, bx, 446); else if (sw > 22) x.fillText(b.t.length, bx, 446);
    segs.push({ x0: bx, x1: bx + sw, i }); bx += sw;
  });
  const cx = RC.x, cy = RC.y, RR = RC.r;
  x.strokeStyle = S.radar; x.lineWidth = 2; [RR, RR * 0.66, RR * 0.33].forEach((r) => { x.beginPath(); x.arc(cx, cy, r, 0, 6.283); x.stroke(); });
  x.beginPath(); x.moveTo(cx - RR, cy); x.lineTo(cx + RR, cy); x.moveTo(cx, cy - RR); x.lineTo(cx, cy + RR); x.stroke();
  const sw = (T * 1.1) % 6.283;
  x.fillStyle = S.sweep; x.beginPath(); x.moveTo(cx, cy); x.arc(cx, cy, RR, sw - 0.7, sw); x.closePath(); x.fill();
  x.strokeStyle = S.acc; x.beginPath(); x.moveTo(cx, cy); x.lineTo(cx + Math.cos(sw) * RR, cy + Math.sin(sw) * RR); x.stroke();
  blips.forEach((p) => {
    const df = ((sw - p.a) % 6.283 + 6.283) % 6.283, hv = bigHover && bigHover.kind === 'blip' && bigHover.p === p;
    x.globalAlpha = hv ? 1 : Math.max(0.28, 1 - df / 3.2);
    const bx2 = cx + Math.cos(p.a) * p.r, by2 = cy + Math.sin(p.a) * p.r; dot(x, bx2, by2, hv ? 12 : 8, p.c);
    if (hv) { x.strokeStyle = S.tx; x.lineWidth = 2; x.beginPath(); x.arc(bx2, by2, 17, 0, 6.283); x.stroke(); }
  });
  x.globalAlpha = 1; x.fillStyle = S.mu; x.font = '22px ' + FONT; x.textAlign = 'center'; x.fillText('Closer to center = more urgent', cx, cy + RR + 38); x.textAlign = 'left';
  big.t.needsUpdate = true;
}
function bigRegion(uv) {
  const px = uv.x * 1536, py = (1 - uv.y) * 512;
  if (py >= 368 && py <= 458) { const s = segs.find((s) => px >= s.x0 && px < s.x1); if (s) { const b = BK[s.i]; return { kind: 'seg', i: s.i, text: b.t.length + ' ' + b.l.toLowerCase() + '. Click to open the station.' }; } }
  if (msg.text && py >= 136 && py <= 364 && px >= 36 && px <= 988) return { kind: 'msg', text: touchy ? 'Tap for another' : 'Click for another' };
  const dx = px - RC.x, dy = py - RC.y;
  if (Math.hypot(dx, dy) < RC.r + 12) {
    let best = null, bd = touchy ? 40 : 24;
    blips.forEach((p) => { const d = Math.hypot(px - (RC.x + Math.cos(p.a) * p.r), py - (RC.y + Math.sin(p.a) * p.r)); if (d < bd) { bd = d; best = p; } });
    if (best) return { kind: 'blip', p: best, i: best.bi, id: best.t.id, text: best.t.name + ' · ' + BK[best.bi].l };
  }
  return null;
}

// ---------- today's schedule (David, 2026-12-01: "incorporate my calendar for today's schedule") ----------
// A second screen on the back wall, left of the big one, plus a schedule view in the panel. The events come from
// Rundown's public calendar file (rundown-data/data.json, refreshed every hour by Rundown's GitHub job): Personal,
// Davy Rockett gigs, David & RaeLynn, and Resounding Joy once its link is set there. No key needed to read it.
const CAL_URL = 'https://raw.githubusercontent.com/davyrockett/rundown-data/main/data.json';
const CAL_COL = { personal: '#4A7FC1', rj: '#3E9B5E', gigs: '#E27039', us: '#B4589A' };   // same colours as Rundown
const SCH_COL = '#5dcaa5';
let cal = store.get('cal', null);   // { events, calendars, at }
async function loadCal() {
  try {
    const r = await fetch(CAL_URL, { cache: 'no-store' }); if (!r.ok) return;
    const j = await r.json();
    cal = { events: Array.isArray(j.events) ? j.events : [], calendars: j.calendars || {}, at: Date.now() }; store.set('cal', cal);
    drawSched(); if (!bigFocus) { if (cur === 8) showSched(true); else if (cur === -1) showOverview(); }
  } catch (e) { /* offline: keep the last copy */ }
}
const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const hm = (d) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const inMin = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? 'in ' + m + ' min' : 'in ' + Math.floor(m / 60) + ' hr' + (m % 60 ? ' ' + (m % 60) + ' min' : ''); };
function todayEvents() {
  if (!cal) return [];
  const t = ymd(new Date()), d0 = day0(), d1 = addD(1), now = Date.now();
  return cal.events.filter((e) => e && e.start && (e.allDay ? e.start.slice(0, 10) <= t && (e.end || e.start).slice(0, 10) >= t
    : parse(e.start) < d1 && parse(e.end || e.start) > d0))
    .map((e) => {
      const ev = { ...e, col: CAL_COL[e.cal] || '#9085e9', calName: (cal.calendars && cal.calendars[e.cal]) || '', off: /^cancel/i.test(e.title || '') };
      if (!e.allDay) { ev.s = parse(e.start); ev.e2 = parse(e.end || e.start); ev.past = ev.e2.getTime() <= now; ev.now = ev.s.getTime() <= now && !ev.past; }
      return ev;
    })
    .sort((a, b) => (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0) || (a.s && b.s ? a.s - b.s : 0) || String(a.title).localeCompare(String(b.title)));
}
// The next thing that hasn't started (cancelled ones don't count).
const nextEvent = (evs) => evs.find((e) => !e.allDay && !e.off && e.s.getTime() > Date.now());
const SCH = { x: -27, y: 18.2, z: -29.3, w: 20, h: 8 };
const sch = ctex(1280, 512, touchy ? 1.5 : 2);
const schScr = new THREE.Mesh(new THREE.PlaneGeometry(SCH.w, SCH.h), basic(0xffffff, { map: sch.t })); schScr.position.set(SCH.x, SCH.y, SCH.z); scene.add(schScr);
schScr.userData.sched = true; picks.push(schScr); box(SCH.w + 0.8, SCH.h + 0.8, 0.3, frameM, SCH.x, SCH.y, SCH.z - 0.2);
function drawSched() {
  const { x, w, h } = sch;
  x.fillStyle = S.bg; x.fillRect(0, 0, w, h); scan(x, w, h); x.strokeStyle = S.border; x.lineWidth = 6; x.strokeRect(3, 3, w - 6, h - 6);
  x.fillStyle = SCH_COL; x.font = '800 48px ' + HEAD; x.fillText('TODAY’S SCHEDULE', 44, 70);
  const evs = todayEvents(), nx = nextEvent(evs), nowE = evs.find((e) => e.now && !e.off);
  x.textAlign = 'right'; x.fillStyle = S.sec; x.font = '28px ' + FONT;
  x.fillText(!cal ? '' : nowE ? 'Now: ' + fit(x, nowE.title, 520) : nx ? 'Next ' + inMin(nx.s - Date.now()) : evs.some((e) => !e.allDay) ? 'Nothing else today' : '', w - 44, 66);
  x.textAlign = 'left'; x.fillStyle = S.line; x.fillRect(44, 92, w - 88, 2);
  if (!cal || !evs.length) {
    x.fillStyle = cal ? SCH_COL : S.mu; x.font = '700 40px ' + FONT; x.fillText(cal ? 'Nothing on the calendar today' : 'Loading your calendar…', 44, 170);
    sch.t.needsUpdate = true; return;
  }
  let y = 112;
  const allDay = evs.filter((e) => e.allDay), timed = evs.filter((e) => !e.allDay);
  if (allDay.length) {   // one line of chips
    x.fillStyle = S.mu; x.font = '22px ' + FONT; x.fillText('ALL DAY', 44, y + 30); let px = 160;
    allDay.forEach((e) => { x.font = '600 26px ' + FONT; const s = fit(x, e.title, 360), tw = x.measureText(s).width + 44; if (px + tw > w - 44) return;
      x.fillStyle = e.col; x.globalAlpha = 0.22; rr(x, px, y + 2, tw, 40, 20); x.fill(); x.globalAlpha = 1; dot(x, px + 18, y + 22, 7, e.col);
      x.fillStyle = S.tx; x.fillText(s, px + 32, y + 31); px += tw + 12; });
    y += 56;
  }
  const RH = 54, maxRows = Math.max(1, Math.floor((430 - y) / RH));
  const first = timed.findIndex((e) => !e.past), from = timed.length <= maxRows ? 0 : clamp((first < 0 ? timed.length : first) - 1, 0, timed.length - maxRows);
  timed.slice(from, from + maxRows).forEach((e) => {
    x.globalAlpha = e.past || e.off ? 0.42 : 1;
    if (e.now && !e.off) { x.fillStyle = SCH_COL; x.globalAlpha = 0.14; rr(x, 32, y, w - 64, RH - 6, 10); x.fill(); x.globalAlpha = 1; }
    x.fillStyle = S.sec; x.font = '28px ' + FONT; x.fillText(hm(e.s), 44, y + 36);
    x.fillStyle = e.col; x.fillRect(214, y + 8, 8, RH - 22);
    x.fillStyle = S.tx; x.font = '700 32px ' + FONT; const tt = fit(x, e.title, 790); x.fillText(tt, 240, y + 37);
    if (e.off) { x.fillStyle = S.tx; x.fillRect(240, y + 26, x.measureText(tt).width, 3); }
    const tag = e.off ? '' : e.now ? 'NOW' : e === nx ? 'NEXT' : '';
    if (tag) { x.textAlign = 'right'; x.fillStyle = SCH_COL; x.font = '800 30px ' + HEAD; x.fillText(tag, w - 48, y + 36); x.textAlign = 'left'; }
    x.globalAlpha = 1; y += RH;
  });
  const hidden = timed.length - Math.min(timed.length, maxRows);
  if (hidden) { x.textAlign = 'right'; x.fillStyle = S.mu; x.font = '22px ' + FONT;
    x.fillText([from ? from + ' earlier' : '', timed.length - from - maxRows > 0 ? (timed.length - from - maxRows) + ' later' : ''].filter(Boolean).join(' · ') + ' · see the list', w - 48, 438); x.textAlign = 'left'; }
  // The day as a bar: each event a block in its calendar's colour, and a line for now.
  const hrs = timed.map((e) => [e.s.getHours() + e.s.getMinutes() / 60, e.e2.getHours() + e.e2.getMinutes() / 60 || 24]);
  const h0 = Math.min(8, ...hrs.map((r) => Math.floor(r[0]))), h1 = Math.max(21, ...hrs.map((r) => Math.ceil(Math.max(r[0], r[1]))));
  const bx = 44, bw = w - 88, by = 456, X = (hr) => bx + bw * (hr - h0) / (h1 - h0);
  x.fillStyle = S.line; rr(x, bx, by, bw, 16, 8); x.fill();
  timed.forEach((e, k) => { if (e.off) return; const [a, b] = hrs[k]; x.fillStyle = e.col; x.globalAlpha = e.past ? 0.4 : 0.95; x.fillRect(X(a), by, Math.max(4, X(Math.max(a, b)) - X(a) - 2), 16); });
  x.globalAlpha = 1; x.fillStyle = S.mu; x.font = '19px ' + FONT; x.textAlign = 'center';
  for (let hr = Math.ceil(h0 / 3) * 3; hr <= h1; hr += 3) x.fillText(hr % 12 === 0 ? (hr % 24 ? 'noon' : '12am') : (hr % 12) + (hr < 12 ? 'am' : 'pm'), X(hr), by + 44);
  x.textAlign = 'left';
  const n = new Date(), nh = n.getHours() + n.getMinutes() / 60;
  if (nh >= h0 && nh <= h1) { x.fillStyle = S.tx; x.fillRect(X(nh) - 2, by - 10, 4, 36); dot(x, X(nh), by - 10, 6, S.tx); }
  sch.t.needsUpdate = true;
}
function schedRow(e) {
  const nx = e.nx, tag = e.off ? '' : e.now ? '<span class="tag">Now</span>' : nx ? '<span class="tag">Next · ' + inMin(e.s - Date.now()) + '</span>' : '';
  return '<div class="task ev' + (e.past ? ' past' : '') + (e.off ? ' off' : '') + '"><span class="tm">' + (e.allDay ? 'All day' : hm(e.s) + '<br><span>' + hm(e.e2) + '</span>') +
    '</span><span class="tx"><span class="ti">' + esc(e.title) + '</span>' + tag + '<br><span class="meta"><i style="background:' + e.col + '"></i>' + esc(e.calName || 'Calendar') +
    (e.location && !/^https?:/i.test(e.location) ? ' · ' + esc(e.location) : '') + '</span></span></div>';
}
function showSched(keep) {
  const top = panel.scrollTop, evs = todayEvents(), nx = nextEvent(evs);
  let h = '<button type="button" class="p-back" data-over="1">‹ Overview</button><div class="p-title" style="color:' + SCH_COL + '">Today’s schedule</div>' +
    '<div class="p-sub">' + wd(new Date()) + '</div>';
  if (!cal) h += '<div class="p-sub">Loading your calendar…</div>';
  else if (!evs.length) h += '<div class="clear">Nothing on the calendar today.</div>';
  else evs.forEach((e) => { h += schedRow({ ...e, nx: e === nx }); });
  if (cal) h += '<div class="p-note">From your calendars (' + esc(Object.values(cal.calendars).join(', ')) + '), the same ones Rundown shows. Updated every hour.</div>';
  panelBody.innerHTML = h;
  panel.scrollTop = keep ? top : 0;
}
function goSched() {
  setWalk(false); exitBig(); focusSys = null; cur = 8; showSched(); unfold(); dropHint();
  const vf = camera.fov * Math.PI / 360, hf = Math.atan(Math.tan(vf) * camera.aspect);
  if (narrow()) {   // the list covers the bottom: frame the screen in the top half
    const d = Math.max((SCH.w * 1.08 / 2) / Math.tan(hf), (SCH.h * 2.8 / 2) / Math.tan(vf));
    flyTo(V(SCH.x, SCH.y - SCH.h * 0.8, SCH.z + d), V(SCH.x, SCH.y - SCH.h * 0.8, SCH.z)); return;
  }
  const d = Math.max((SCH.w * 1.5 / 2) / Math.tan(hf), (SCH.h * 1.2 / 2) / Math.tan(vf)), sx = d * Math.tan(hf) * 0.27;
  flyTo(V(SCH.x + sx, SCH.y, SCH.z + d), V(SCH.x + sx, SCH.y, SCH.z));
}

/* ---------- putting the reminders in the room ---------- */
let shownSig = '';
function visibleTasks() {
  const hide = new Set(pending.map((p) => p.id));
  return (data && Array.isArray(data.tasks) ? data.tasks : []).filter((t) => !hide.has(t.id));
}
// Called whenever the data, the hidden Done taps or the date changes. Rebuilds only if something shows differently.
function refresh(force) {
  const list = visibleTasks();
  const sig = day0().getTime() + '|' + list.map((t) => t.id + t.name + t.due + t.list).join('|');
  if (sig === shownSig && !force) return;
  shownSig = sig;
  setTasks(list);
}
function setTasks(list) {
  ranges();
  tasks = list.map((t) => ({ ...t, b: bucket(t) }));
  BK.forEach((b) => {
    b.t = tasks.filter((t) => t.b === b.k).sort((x, y) => b.k === 'someday'
      ? (x.list < y.list ? -1 : x.list > y.list ? 1 : x.name.localeCompare(y.name))
      : (parse(x.due) - parse(y.due)) || x.name.localeCompare(y.name));
  });
  cardMeshes = [];
  BK.slice(0, 6).forEach((b, i) => {
    b.cards.forEach((m) => { b.cs.remove(m); m.userData.tx.t.dispose(); m.material.dispose(); });
    b.cards = []; b.off = 0;
    b.t.forEach((t) => {
      const tx = ctex(512, 112, 2);
      const m = new THREE.Mesh(CARDG, basic(0xffffff, { map: tx.t, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      m.userData = { bi: i, task: t, tx }; b.cs.add(m); b.cards.push(m); cardMeshes.push(m);
      m.material.color.setScalar(b.dim);
    });
  });
  sats.forEach((o) => { scene.remove(o.s); scene.remove(o.lab); o.s.material.dispose(); o.tx.t.dispose(); o.lab.material.dispose(); });
  sats.length = 0;
  const NS = HB.t.length, tiers = Math.max(3, Math.ceil(NS / 18)), ringR = NS > 54 ? 12 : 10.5;
  let sd2 = 11; const r2 = () => (sd2 = (sd2 * 16807) % 2147483647) / 2147483647;
  HB.t.forEach((t, i) => {
    const s = new THREE.Mesh(SATG, basic(lcol(t.list))); scene.add(s); s.userData = { bi: 6, task: t };
    const tx = ctex(512, 84);
    const lab = new THREE.Mesh(LABG, basic(0xffffff, { map: tx.t, transparent: true, depthWrite: false, opacity: 0 })); lab.visible = false; lab.scale.setScalar(SK); scene.add(lab); lab.userData = { bi: 6, task: t };
    const ang = i / NS * 6.283, tier = i % tiers;
    sats.push({ s, lab, tx, t, q: new THREE.Quaternion().setFromEuler(new THREE.Euler((r2() - 0.5) * 2.2, r2() * 6.28, (r2() - 0.5) * 2.2)),
      r: 2.7 + r2() * 1.5, th: r2() * 6.283, sp: 0.15 + r2() * 0.35,
      tgt: V(Math.sin(ang) * ringR, (tier / (tiers - 1) - 0.5) * 6.4, Math.cos(ang) * ringR).multiplyScalar(SK).add(DS) });
    cardMeshes.push(s, lab);
  });
  buildSystems();
  blips = tasks.filter((t) => ['overdue', 'today', 'tomorrow', 'week'].includes(t.b)).map((t, i) => {
    const r = { overdue: [30, 75], today: [90, 125], tomorrow: [135, 160], week: [160, 185] }[t.b];
    return { a: (i * 2.399) % 6.283, r: r[0] + ((i * 37) % 100) / 100 * (r[1] - r[0]), c: BK[BI(t.b)].col, bi: BI(t.b), t };
  });
  bigHover = null;
  redrawAll();
  if (!bigFocus) { if (cur >= 0 && cur < 7) showStation(cur); else if (cur === 8) showSched(true); else showOverview(); }
}
function redrawAll() {
  BK.slice(0, 6).forEach((b) => { drawScreen(b); b.cards.forEach((m) => drawCard(m.userData.tx, m.userData.task, b.col)); });
  sats.forEach((o) => drawSat(o.tx, o.t)); systems.forEach(drawSys); drawPlaque(); drawMarks(); drawBig(clock.elapsedTime); drawSched();
}

/* =====================================================================================================
   Day and night (follows Appearance in Settings: Light = day, Dark = night)
   ===================================================================================================== */
const ICO = { sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>' };
function applyTheme(d) {
  isDay = d; const P = d ? DAY : NIGHT; S = P.S;
  document.documentElement.setAttribute('data-theme', 'dark');   // panels stay dark in both looks
  document.querySelector('meta[name=theme-color]').setAttribute('content', P.bg);
  scene.fog.color.setHex(P.fog); scene.fog.near = P.fogN; scene.fog.far = P.fogF;
  skyU.uTop.value.setRGB(...P.sky[0]); skyU.uHor.value.setRGB(...P.sky[1]); skyU.uGlow.value.setRGB(...P.sky[2]);
  groundM.color.setHex(P.ground); floorM.color.setHex(P.floor[0]); floorM.metalness = P.floor[1]; floorM.roughness = P.floor[2];
  wallM.color.setHex(P.wall[0]); wallM.metalness = P.wall[1]; mullM.color.setHex(P.mull); mountM.color.setHex(P.mount);
  deskM.color.setHex(P.desk[0]); deskM.metalness = P.desk[1]; deskTopM.color.setHex(P.deskTop); frameM.color.setHex(P.frame); padM.color.setHex(P.pad);
  keyDimM.color.setHex(P.keyDim); stripM.color.setHex(P.strip); innerM.color.setHex(P.inner);
  amb.color.setHex(P.amb[0]); amb.intensity = P.amb[1]; hemi.color.setHex(P.hemi[0]); hemi.groundColor.setHex(P.hemi[1]); hemi.intensity = P.hemi[2];
  sunL.color.setHex(P.sun[0]); sunL.intensity = P.sun[1]; sunL.position.set(P.sun[2], P.sun[3], P.sun[4]);
  roomL.forEach((l) => { l.color.setHex(P.room[0]); l.intensity = P.room[1]; }); spots.forEach((s) => { s.intensity = P.spot; });
  stars.visible = !d; moon.visible = !d; sunM.visible = d; beams.forEach((b) => { b.visible = !d; });
  sunM.material.color.setHex(P.sunM[0]); sunM.position.set(P.sunM[1], P.sunM[2], P.sunM[3]);
  aurora.on = P.aurora; aurora.strips.forEach((m) => { m.userData.on = !!P.aurora; });
  dust.material.color.setHex(0x9fe1cb); if (d) { shootT = -1; shoot.material.opacity = 0; }
  if (bloom) { bloom.strength = P.bloom[0]; bloom.threshold = P.bloom[1]; bloom.enabled = P.bloom[0] > 0; }
  applyDim();
  redrawAll();
  $('theme-ico').innerHTML = d ? ICO.moon : ICO.sun;
  $('theme-label').textContent = d ? 'Night' : 'Dusk';
  $('bTheme').title = d ? 'Switch to night' : 'Switch to dusk';
}
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
function themeFromSettings() {
  const t = store.get('theme', 'dark');
  applyTheme(t === 'auto' ? !darkMQ.matches : t === 'light');
  markSegs();
}
darkMQ.addEventListener('change', () => { if (store.get('theme', 'dark') === 'auto') themeFromSettings(); });
$('bTheme').onclick = () => { store.set('theme', isDay ? 'dark' : 'light'); themeFromSettings(); };

/* =====================================================================================================
   The side panel
   ===================================================================================================== */
let frozen = false, spread = 0;
function schedButton() {   // the first row of the overview: today's calendar
  const evs = todayEvents(), nx = nextEvent(evs), nowE = evs.find((e) => e.now && !e.off), live = evs.filter((e) => !e.off).length;
  const sub = !cal ? 'Loading your calendar…' : nowE ? 'Now: ' + esc(nowE.title) : nx ? 'Next: ' + esc(nx.title) + ' at ' + hm(nx.s) : live ? 'Nothing else today' : 'Nothing on the calendar';
  return '<button type="button" class="st sched" data-sched="1"><span class="sw" style="background:' + SCH_COL + '"></span><span class="tx">Today’s schedule<br><span class="rg">' + sub +
    '</span></span><span class="n">' + (cal ? live : '') + '</span></button>';
}
function showOverview() {
  const od = BK[0].t.length, td = BK[1].t.length;
  panelBody.innerHTML = '<div class="p-title">Mission overview</div><div class="p-sub">' +
    (data ? tasks.length + ' to do. ' + od + ' overdue, ' + td + ' due today.' : syncKey() ? 'Loading your reminders…' : 'Add your access key in Settings to load your reminders.') + '</div>' +
    schedButton() +
    BK.map((b, i) => '<button type="button" class="st" data-st="' + i + '"><span class="sw" style="background:' + b.col + '"></span><span class="tx">' + b.l +
      ' <span class="rg">· ' + b.c + '</span><br><span class="rg">' + RANGE[b.k] + '</span></span><span class="n">' + b.t.length + '</span></button>').join('');
}
function row(t) {
  return '<div class="task"><span class="tx">' + esc(t.name) + '<br><span class="meta"><i style="background:' + lcol(t.list) + '"></i>' + esc(t.list) +
    (t.due ? ' · ' + fmt(t) : '') + (t.repeats ? ' · repeats' : '') + '</span></span><button type="button" class="done-btn" data-done="' + esc(t.id) + '">Done</button></div>';
}
function showStation(i) {
  const b = BK[i];
  let h = '<button type="button" class="p-back" data-over="1">‹ Overview</button><div class="p-title" style="color:' + b.col + '">' + b.l + '</div><div class="p-sub">' + b.c + ' · ' + RANGE[b.k] + '</div>';
  if (b.k === 'someday') {
    h += '<div class="deep"><span class="lbl">Layout</span><div class="seg" role="group" aria-label="Layout">' +
      '<button type="button" class="btn" data-deep="one" aria-pressed="' + !byList + '">One cloud</button>' +
      '<button type="button" class="btn" data-deep="lists" aria-pressed="' + byList + '">By list</button></div>' +
      (byList ? '<button type="button" class="btn" id="bAllSys">All lists</button>' : '') + '</div>';
    h += '<div class="deep"><button type="button" class="btn" id="bFreeze">' + (frozen ? 'Unfreeze' : 'Freeze') + '</button><label for="spread">Spread</label>' +
      '<input type="range" id="spread" min="0" max="100" step="1" value="' + Math.round(spread * 100) + '"><span class="out" id="spreadOut">' + spreadText() + '</span></div>';
  }
  if (!b.t.length) h += '<div class="clear">All clear.</div>';
  else if (b.k === 'someday') { let last = ''; b.t.forEach((t) => { if (t.list !== last) { h += (byList ? '<button type="button" class="grp" data-sys="' + esc(t.list) + '" title="Zoom to this list" style="color:' : '<div class="grp" style="color:') + lcol(t.list) + '">' + esc(t.list) + (byList ? '</button>' : '</div>'); last = t.list; } h += row(t); }); }
  else b.t.forEach((t) => { h += row(t); });
  panelBody.innerHTML = h;
  panel.scrollTop = 0;
}
const spreadText = () => (spread === 0 ? 'Orbiting' : spread === 1 ? 'Spread out' : Math.round(spread * 100) + '%');
panel.addEventListener('click', (e) => {
  const a = e.target.closest('[data-st]'), o = e.target.closest('[data-over]'), d = e.target.closest('[data-done]');
  const dm = e.target.closest('[data-deep]');
  if (dm) {
    byList = dm.dataset.deep === 'lists'; store.set('deep-lists', byList);
    panelBody.querySelectorAll('[data-deep]').forEach((b) => b.setAttribute('aria-pressed', String(b === dm)));
    if (cur === 6 && !walk) { deepView(); showStation(6); } return;
  }
  if (e.target.closest('#bAllSys')) { deepView(); return; }
  const gs = e.target.closest('[data-sys]');
  if (gs) { zoomSys(gs.dataset.sys); gs.classList.remove('hit'); void gs.offsetWidth; gs.classList.add('hit'); return; }
  if (e.target.closest('#bFreeze')) { frozen = !frozen; e.target.closest('#bFreeze').textContent = frozen ? 'Unfreeze' : 'Freeze'; return; }
  if (d) { markDone(d.dataset.done); return; }
  if (e.target.closest('[data-sched]')) { goSched(); return; }
  if (a) goStation(+a.dataset.st);
  if (o) { if (walk) { cur = -1; showOverview(); } else goHome(); }
});
panel.addEventListener('input', (e) => {
  if (e.target.id !== 'spread') return;
  spread = +e.target.value / 100; $('spreadOut').textContent = spreadText();
  if (cur === 6 && !walk) { if (focusSys) zoomSys(focusSys); else deepView(); }
});
$('panel-fold').onclick = () => panel.classList.toggle('folded');
function unfold() { panel.classList.remove('folded'); }

/* ---------- Done ---------- */
let toastTimer = 0, lastDone = null;
function toast(text, undo) {
  $('toast-text').textContent = text; $('toast-undo').hidden = !undo; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, undo ? 4500 : 6000);
}
function markDone(id) {
  const t = tasks.find((x) => x.id === id);
  if (!t) return;
  if (!syncKey()) { toast('To tick things off from here, add your access key in Settings.'); return; }
  lastDone = { id: t.id, name: t.name, list: t.list, at: Date.now(), sent: false };
  pending.push(lastDone); store.set('pending', pending);
  refresh();
  toast(`Ticked off “${t.name}”.`, true);
  setTimeout(() => { pull(); }, 4800);
}
$('toast-undo').onclick = () => {
  if (lastDone && !lastDone.sent) { pending = pending.filter((p) => p !== lastDone); store.set('pending', pending); refresh(); }
  lastDone = null; $('toast').hidden = true;
};

/* =====================================================================================================
   Moving around: flying between views, the big screen, walking
   ===================================================================================================== */
let fly = null, watch = false, cur = -1;
function flyTo(p, t) { fly = { p, t }; watch = false; }
let walk = false, yaw = 0, pitch = 0, bobT = 0; const keys = {}, touch = {}; const EYE = 5.4;
const walkHint = $('walkHint'), cross = $('cross'), padEl = $('pad'), hint = $('hint'), bWalk = $('bWalk'), bigBack = $('bigBack');
hint.textContent = touchy ? 'Drag to look around, pinch to zoom. Tap a console, the big screen, your schedule, or Deep space out the window.'
  : 'Drag to look around. Scroll to zoom. Click a console, the big screen, your schedule, or Deep space out the window. Enter to walk.';
walkHint.textContent = touchy ? 'Use the arrows to walk · drag to look' : 'W A S D or arrows to move · drag to look · Shift to run · Esc to stop';
let hintGone = false;
function dropHint() { if (!hintGone) { hintGone = true; hint.style.opacity = 0; } }
let bigFocus = false;
const show = (el, on) => { el.style.opacity = on ? 1 : 0; el.style.pointerEvents = on ? 'auto' : 'none'; };
function exitBig() { if (!bigFocus) return; bigFocus = false; bigHover = null; show(panel, true); show(bigBack, false); $('bBig').classList.remove('on'); }
function goBig() {
  setWalk(false); cur = 7; bigFocus = true; show(panel, false); show(bigBack, true); dropHint(); $('bBig').classList.add('on');
  const vf = camera.fov * Math.PI / 360, hf = Math.atan(Math.tan(vf) * camera.aspect);
  const d = Math.max((BIG.w * 1.06 / 2) / Math.tan(hf), (BIG.h * 1.12 / 2) / Math.tan(vf));
  flyTo(V(BIG.x, BIG.y, BIG.z + d), V(BIG.x, BIG.y, BIG.z));
}
bigBack.onclick = () => goHome();
$('bBig').onclick = goBig;
function setWalk(on) {
  if (on === walk) return;
  walk = on; controls.enabled = !on; fly = null; watch = false;
  for (const k in keys) keys[k] = false; for (const k in touch) touch[k] = false;
  bWalk.classList.toggle('on', on);
  if (on) {
    exitBig(); dropHint();
    const d = new THREE.Vector3(); camera.getWorldDirection(d); yaw = Math.atan2(-d.x, -d.z); pitch = 0;
    const p = camera.position;
    if (p.z > -30 && p.z < 30 && Math.abs(p.x) < 40) { p.x = clamp(p.x, -38.5, 38.5); p.z = clamp(p.z, -28.5, 28.5); }
    collide(p.clone(), p); camera.rotation.order = 'YXZ';
    show(walkHint, true); cross.style.opacity = 1; show(padEl, true);
    bWalk.querySelector('span').textContent = 'Stop walking'; renderer.domElement.focus();
  } else {
    const f = V(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    controls.target.copy(camera.position).addScaledVector(f, 10);
    show(walkHint, false); cross.style.opacity = 0; show(padEl, false);
    bWalk.querySelector('span').textContent = 'Walk';
  }
}
bWalk.onclick = () => setWalk(!walk);
function goStation(i, focusId, focusList) {
  if (i !== 6) focusSys = null;
  if (i === 7) { goBig(); return; }
  if (i === 8) { goSched(); return; }
  exitBig(); cur = i; showStation(i); unfold(); dropHint();
  if (focusId) {   // from the big screen: point out that one reminder in the list
    const b = [...panelBody.querySelectorAll('[data-done]')].find((x) => x.dataset.done === focusId), r = b && b.closest('.task');
    if (r) { r.classList.add('hit'); r.scrollIntoView({ block: 'center' }); }
  }
  if (focusList) {   // a list's sun in Deep space: jump to that group
    const g = [...panelBody.querySelectorAll('.grp')].find((x) => x.textContent === focusList);
    if (g) { g.classList.add('hit'); g.scrollIntoView({ block: 'start' }); }
  }
  if (walk) return;
  // On a phone the list covers the bottom of the screen, so look a little lower to keep the station above it.
  const lift = narrow() ? 2.6 : 0;
  if (i === 6) { if (focusList && byList) zoomSys(focusList); else deepView(); }
  else { const g = BK[i].g; flyTo(g.localToWorld(V(narrow() ? 0 : 2.3, 9.2 + lift, 14.5 + lift * 2)), g.localToWorld(V(narrow() ? 0 : 2.3, 7.4 - lift * 0.9, 0))); }
}
let focusSys = null;   // the list whose solar system is zoomed in on (By list layout)
function zoomSys(list) {   // fly in close to one list's solar system, framing its orbits (or its spread-out columns)
  const y = systems.find((s) => s.list === list); if (!y) { deepView(); return; }
  focusSys = list;
  const left = y.c.x - y.R - 0.6, right = y.c.x + (spread > 0.3 ? Math.max(y.R, y.R * 0.35 + 0.8 + y.cols * 4.4) : y.R) + 0.6;
  const hw = (right - left) / 2, hh = Math.max(y.R * 0.6, (spread > 0.3 ? y.rows * 0.4 : 0) + 1.2) + 1.6;
  const vf = camera.fov * Math.PI / 360, hf = Math.atan(Math.tan(vf) * camera.aspect);
  const d = Math.max(hw / Math.tan(hf) * (narrow() ? 1.3 : 2), hh / Math.tan(vf) * 1.4, 12), sx = narrow() ? 0 : d * Math.tan(hf) * 0.27;
  const c = V((left + right) / 2 + sx, y.c.y + 0.6, y.c.z); flyTo(c.clone().add(V(0, d * 0.22, d)), c.clone().add(V(0, narrow() ? -hh * 0.9 : 0, 0)));
}
function deepView() {   // out past the window (stays outside it); further back when the ring is spread out
  focusSys = null;
  if (byList) {   // frame both rows of solar systems
    const vf = camera.fov * Math.PI / 360, hf = Math.atan(Math.tan(vf) * camera.aspect);
    const d = clamp((dsW / 2 + 2) / Math.tan(hf) * (narrow() ? 1 : 1.3), 30, 48), sx = narrow() ? 0 : d * Math.tan(hf) * 0.27;
    const c = V(DS.x + sx, SYS_Y, DS.z); flyTo(c.clone().add(V(0, 4, d)), c.clone().add(V(0, narrow() ? -6 : 0, 0))); return;
  }
  const k = 1 + spread * 0.25, sx = narrow() ? 0 : 7 * k;
  flyTo(DS.clone().add(V(sx, 8 * k, 36 * k)), DS.clone().add(V(sx, narrow() ? -6 * k : 0, 0)));
}
function goHome() { setWalk(false); exitBig(); cur = -1; focusSys = null; const h = homeView(); flyTo(h.p, h.t); showOverview(); }
$('bOver').onclick = goHome;
$('bNext').onclick = () => { setWalk(false); goStation((cur + 1) % 9); };
$('bWin').onclick = () => { setWalk(false); exitBig(); cur = -1; flyTo(V(0, 9, -24), V(0, 36, -220)); showOverview(); };
let touched = false;
// A press starts the camera controls too, so leaving the big screen waits for a real drag or zoom (a click on it opens things).
controls.addEventListener('start', () => { touched = true; fly = null; watch = false; dropHint(); });
renderer.domElement.addEventListener('wheel', () => exitBig(), { passive: true });

const obstacles = BK.slice(0, 6).map((b, i) => ({ x: b.g.position.x, z: b.g.position.z, r: 4.8 * LAY[i].s }));
[-26, -13, 13, 26].forEach((x) => obstacles.push({ x, z: -30, r: 1 }));
const rocketOb = { x: PAD.x, z: PAD.z, r: 10 }, towerOb = { x: 15, z: PAD.z, r: 5.5 };
function collide(prev, p) {
  const m = 1.2;
  if (p.z > -30 - m && p.z < 30 + m) [-40, 40].forEach((wx) => { const s = Math.sign(prev.x - wx) || 1; if ((p.x - wx) * s < m) p.x = wx + s * m; });
  if (p.x > -40 - m && p.x < 40 + m) { const s = Math.sign(prev.z - 30) || -1; if ((p.z - 30) * s < m) p.z = 30 + s * m; }
  p.x = clamp(p.x, -700, 700); p.z = clamp(p.z, -1000, 250);
  obstacles.concat(rocket.position.y < 20 ? [rocketOb, towerOb] : [towerOb]).forEach((o) => {
    const dx = p.x - o.x, dz = p.z - o.z, d = Math.hypot(dx, dz) || 0.001; if (d < o.r) { p.x = o.x + dx / d * o.r; p.z = o.z + dz / d * o.r; }
  });
}
const MOVE = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift', ' ']);
addEventListener('keydown', (e) => {
  if (!$('settings-sheet').hidden || e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (!walk) {
    if (k === 'escape' && bigFocus) { goHome(); return; }
    if (k === 'enter' && document.activeElement === renderer.domElement) { e.preventDefault(); setWalk(true); }
    return;
  }
  if (k === 'escape') { setWalk(false); return; }
  if (MOVE.has(k)) { e.preventDefault(); keys[k] = true; }
});
addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
padEl.querySelectorAll('[data-k]').forEach((b) => {
  const k = b.dataset.k;
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); touch[k] = true; b.setPointerCapture(e.pointerId); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => b.addEventListener(ev, () => { touch[k] = false; }));
});
let launchT = -1; const bL = $('bLaunch');
bL.onclick = () => {
  if (launchT >= 0) return; launchT = 0; bL.classList.add('on');
  if (!walk) { exitBig(); flyTo(V(0, 9, -24), V(0, 36, -220)); setTimeout(() => { if (!walk) watch = true; }, 1300); }
};

/* ---------- clicking and hovering in the room ---------- */
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(); let down = null, last = null, dragging = false;
function hit(e, list) {
  const r = renderer.domElement.getBoundingClientRect();
  mouse.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); ray.setFromCamera(mouse, camera);
  return ray.intersectObjects(list, false).find((h) => h.object.visible && (!h.object.material.transparent || h.object.material.opacity > 0.25));
}
const cvs = renderer.domElement;
cvs.addEventListener('pointerdown', (e) => {
  down = [e.clientX, e.clientY]; last = [e.clientX, e.clientY]; dragging = true; wrap.style.cursor = 'grabbing'; tip.style.opacity = 0;
  if (walk) { cvs.setPointerCapture(e.pointerId); cvs.focus(); }
});
cvs.addEventListener('pointerup', (e) => {
  dragging = false; wrap.style.cursor = 'grab';
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > (touchy ? 10 : 5)) return;
  const h = hit(e, cardMeshes.concat(picks)); if (!h) return;
  if (h.object.userData.big) { if (bigFocus && h.uv) { const r = bigRegion(h.uv); if (r && r.kind === 'msg') pickMsg(); else if (r) goStation(r.i, r.id); } else goBig(); return; }
  if (h.object.userData.sched) { goSched(); return; }
  const u = h.object.userData; goStation(u.bi, u.task && u.task.id, u.list);
});
function showTip(e, html) { tip.innerHTML = html; tip.style.left = Math.min(e.clientX + 14, W - 270) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; tip.style.opacity = 1; }
cvs.addEventListener('pointermove', (e) => {
  if (dragging) {
    if (walk && last) { yaw -= (e.clientX - last[0]) * 0.0045; pitch = clamp(pitch - (e.clientY - last[1]) * 0.0045, -1.35, 1.35); }
    if (bigFocus && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > (touchy ? 10 : 5)) exitBig();
    last = [e.clientX, e.clientY]; return;
  }
  if (e.pointerType === 'touch') return;
  const h = hit(e, cardMeshes.concat([bigScr, schScr])); bigHover = null;
  if (h && h.object.userData.sched) { showTip(e, '<b>Today’s schedule</b><br><span class="s">Click to see the whole day</span>'); wrap.style.cursor = 'pointer'; return; }
  if (h && h.object.userData.big) {
    if (bigFocus && h.uv) { const r = bigRegion(h.uv); bigHover = r; if (r) { showTip(e, esc(r.text)); wrap.style.cursor = 'pointer'; } else { tip.style.opacity = 0; wrap.style.cursor = 'grab'; } }
    else { showTip(e, '<b>Mission control</b><br><span class="s">Click to focus on the big screen</span>'); wrap.style.cursor = 'pointer'; }
    return;
  }
  wrap.style.cursor = 'grab';
  if (h && h.object.userData.list) { const u = h.object.userData; showTip(e, '<b>' + esc(u.list) + '</b><br><span class="s">' + u.n + ' with no date · click to zoom in</span>'); }
  else if (h && h.object.userData.task) { const t = h.object.userData.task; showTip(e, '<b>' + esc(t.name) + '</b><br><span class="s">' + esc(t.list) + ' · ' + fmt(t) + '</span>'); }
  else tip.style.opacity = 0;
});
cvs.addEventListener('pointerleave', () => { tip.style.opacity = 0; bigHover = null; });

/* =====================================================================================================
   Animation
   ===================================================================================================== */
const clock = new THREE.Clock();
let lastSch = 0, lastBig = 0, lastDay = day0().getTime(); const tmpV = new THREE.Vector3();
function loop() {
  const dt = Math.min(clock.getDelta(), 0.05), T = clock.elapsedTime;
  BK[0].strip.opacity = 0.6 + 0.4 * (0.5 + 0.5 * Math.sin(T * 2.2)); beaconM.opacity = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(T * 2.4));
  BK.slice(0, 6).forEach((b) => {
    const n = b.cards.length; if (!n) return;
    if (n <= SLOTS) b.cards.forEach((m, j) => { m.position.y = (n - 1 - j) * STEP + Math.sin(T * 1.1 + j * 0.9) * 0.05; m.material.opacity = 0.95; m.visible = true; });
    else {
      b.off += dt * 0.3; const L = n * STEP, hi = (SLOTS - 1) * STEP;
      b.cards.forEach((m, j) => { const p = ((((SLOTS - 1 - j) * STEP + b.off) % L) + L) % L; const f = clamp(Math.min(p / 0.7 + 1, (hi - p) / 0.7 + 1), 0, 1);
        m.position.y = p; m.material.opacity = 0.95 * f; m.visible = f > 0.02; });
    }
  });
  const od = BK[0];
  if (od.beacons) { const on = od.t.length > 0, ph = (T * 1.6) % 1 < 0.5;
    od.beacons.forEach((m, j) => { m.visible = on; m.material.opacity = (j === 0) === ph ? 1 : 0.18; });
    od.pl.intensity = on ? 0.75 + 0.9 * Math.max(0, Math.sin(T * 6.3)) : 0.75; }
  if (!frozen) { globe.rotation.y += dt * 0.1; sats.forEach((o) => { o.th += o.sp * dt; o.th2 += o.sp2 * dt; }); }
  lb = byList ? Math.min(1, lb + dt / 1.4) : Math.max(0, lb - dt / 1.4);
  const eL = lb < 0.5 ? 2 * lb * lb : 1 - Math.pow(-2 * lb + 2, 2) / 2;
  globe.scale.setScalar(Math.max(0.001, 1 - eL)); globe.visible = eL < 0.999; pm.visible = eL < 0.5; pm.material.opacity = 1 - eL * 2;   // each sun has its own label instead
  pm.quaternion.copy(camera.quaternion);
  aurora.lights.forEach((l, i) => { l.intensity = aurora.on * l.userData.base * (0.85 + 0.15 * Math.sin(T * 0.23 + i * 2.1)); });
  const e = spread < 0.5 ? 2 * spread * spread : 1 - Math.pow(-2 * spread + 2, 2) / 2, la = clamp((spread - 0.35) / 0.4, 0, 1);
  sats.forEach((o) => {
    tmpV.set(Math.cos(o.th) * o.r, 0, Math.sin(o.th) * o.r).applyQuaternion(o.q).multiplyScalar(DK).add(DS);
    o.s.position.lerpVectors(tmpV, o.tgt, e); o.s.scale.setScalar(DK + (SK * 1.5 - DK) * e);
    if (eL > 0 && o.sys) {   // flying to (or orbiting) its own list's sun
      tmpV.set(Math.cos(o.th2) * o.r2, 0, Math.sin(o.th2) * o.r2).applyQuaternion(o.sys.q).add(o.sys.c).lerp(o.tgt2, e);
      o.s.position.lerp(tmpV, eL); o.s.scale.setScalar(o.s.scale.x + (2.4 - o.s.scale.x) * eL);
    }
    const lv = focusSys && o.sys && o.sys.list === focusSys ? Math.max(la, eL) : la;   // zoomed in on its system: show names
    o.lab.visible = lv > 0.01; o.lab.material.opacity = lv * 0.95;
    if (o.lab.visible) {   // above the planet in the cloud; to its right in a list's column
      const ls = SK + (1.15 - SK) * eL; o.lab.scale.setScalar(ls); o.lab.quaternion.copy(camera.quaternion);
      o.lab.position.copy(o.s.position).add(tmpV.set(1.7 * ls + 0.45, 0, 0).applyQuaternion(camera.quaternion).multiplyScalar(eL)); o.lab.position.y += 0.48 * SK * (1 - eL);
    }
  });
  systems.forEach((y) => {
    const v = eL > 0.01; y.sun.visible = v; y.lab.visible = v; y.sun.material.opacity = eL; y.halo.material.opacity = eL * 0.18; y.cage.material.opacity = eL * 0.85; y.ring.material.opacity = eL * 0.7;
    if (v && !frozen) { y.sun.rotation.y += dt * 0.12; y.cage.rotation.y += dt * 0.25; y.cage.rotation.x += dt * 0.07; } y.lab.material.opacity = eL;
    if (v) { y.lab.quaternion.copy(camera.quaternion); y.lab.position.copy(y.c); y.lab.position.y += y.sunR + 1.4 + e * ((y.rows - 1) / 2 * 0.8 + 0.4); }
  });
  dust.rotation.y = Math.sin(T * 0.05) * 0.08; dust.position.y = Math.sin(T * 0.21) * 0.3;
  beams.forEach((b) => { b.rotation.z = Math.sin(T * 0.22 + b.userData.ph) * 0.38; b.rotation.x = -0.12 + Math.sin(T * 0.15 + b.userData.ph) * 0.12; });
  wisps.forEach((m, i) => { const p = (T * 0.05 + m.userData.ph) % 1; m.position.set(PAD.x + Math.sin(i * 1.7) * 9 * (0.3 + p), 4 + p * 42, PAD.z + Math.cos(i * 2.3) * 7 * (0.3 + p)); m.scale.setScalar(0.8 + p * 2.6); m.material.opacity = launchT > 1 ? 0 : (isDay ? 0.3 : 0.2) * (1 - p) * Math.min(1, p * 5); });
  if (!isDay && shootT < 0 && T > shootNext) {
    shootT = 0; shoot.position.set(-500 + Math.random() * 1000, 420 + Math.random() * 250, -900 - Math.random() * 300);
    shootV.set((Math.random() < 0.5 ? -1 : 1) * (500 + Math.random() * 300), -220, 60); shoot.lookAt(shoot.position.clone().add(shootV));
  }
  if (shootT >= 0) { shootT += dt; shoot.position.addScaledVector(shootV, dt); shoot.material.opacity = Math.max(0, Math.sin(Math.min(1, shootT / 1.1) * Math.PI)) * 0.9; if (shootT > 1.1) { shootT = -1; shoot.material.opacity = 0; shootNext = T + 5 + Math.random() * 7; } }
  if (T - lastBig > 0.1) {
    if (msg.next && Date.now() > msg.next) pickMsg();   // a new line every 20 minutes
    drawBig(T); lastBig = T;
    if (T - lastSch > 20) {   // the schedule moves on with the clock
      lastSch = T; drawSched();
      if (cur === 8 && !bigFocus && !walk) showSched(true); else if (cur === -1 && !bigFocus) { const sb = panelBody.querySelector('[data-sched]'); if (sb) sb.outerHTML = schedButton(); }
    }
    if (innerWidth && (innerWidth !== W || innerHeight !== H)) onResize();   // a missed resize (opened in the background)
    const d0 = day0().getTime(); if (d0 !== lastDay) { lastDay = d0; refresh(); }   // past midnight: reminders move along a station
  }
  if (launchT >= 0) {
    launchT += dt; const lt = launchT; if (lt > 0.5) arm.rotation.y = Math.min(1.2, (lt - 0.5) * 0.8);
    if (lt > 1.3) {
      flame.visible = true; flame.scale.set(1, 0.85 + Math.random() * 0.3, 1); flameL.intensity = 3 + Math.random();
      const a = Math.max(0, lt - 3); rocket.position.y = 2 + 3.5 * a * a;
      plume.forEach((m) => { const k = Math.min(1, (lt - 1.3) / 4); m.position.set(PAD.x + Math.cos(m.userData.a) * k * 50, 4 + k * 6, PAD.z + Math.sin(m.userData.a) * k * 50); m.scale.setScalar(0.4 + k * 1.9); m.material.opacity = Math.max(0, 0.5 * (1 - (lt - 6) / 10)); });
    }
    if (lt > 4 && lt < 9) { const sh = 0.05 * (1 - (lt - 4) / 5); camera.position.x += (Math.random() - 0.5) * sh; camera.position.y += (Math.random() - 0.5) * sh; }
    if (lt > 20) { launchT = -1; watch = false; rocket.position.y = 2; arm.rotation.y = 0; flame.visible = false; flameL.intensity = 0; plume.forEach((m) => { m.material.opacity = 0; }); bL.classList.remove('on'); }
  }
  if (walk) {
    const fwd = (keys.w || keys.arrowup || touch.f ? 1 : 0) - (keys.s || keys.arrowdown || touch.b ? 1 : 0), str = (keys.d ? 1 : 0) - (keys.a ? 1 : 0);
    const turn = (keys.arrowleft || touch.tl ? 1 : 0) - (keys.arrowright || touch.tr ? 1 : 0);
    yaw += turn * 1.9 * dt; const run = keys.shift, sp = (run ? 20 : 8.5) * dt;
    const mv = V(-Math.sin(yaw) * fwd + Math.cos(yaw) * str, 0, -Math.cos(yaw) * fwd - Math.sin(yaw) * str);
    if (mv.lengthSq() > 0) { mv.normalize().multiplyScalar(sp); const prev = camera.position.clone(), np = prev.clone().add(mv); collide(prev, np); camera.position.x = np.x; camera.position.z = np.z; bobT += dt * (run ? 13 : 8.5); }
    camera.position.y += (EYE + Math.sin(bobT) * 0.07 - camera.position.y) * 0.1; camera.rotation.set(pitch, yaw, 0, 'YXZ');
  } else {
    const k = 1 - Math.pow(0.013, dt);   // the same glide speed on a slow phone as on a fast Mac
    if (fly) { camera.position.lerp(fly.p, k); controls.target.lerp(fly.t, k); if (camera.position.distanceTo(fly.p) < 0.05) fly = null; }
    if (watch) { const rp = rocket.position.clone(); rp.y += 36; controls.target.lerp(rp, k); }
    controls.update();
  }
  cullShell();
  if (composer) composer.render(); else renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
function onResize() {
  if (!innerWidth || !innerHeight) return;
  W = innerWidth; H = innerHeight; renderer.setSize(W, H); if (composer) composer.setSize(W, H);
  camera.aspect = W / H; camera.updateProjectionMatrix();
  if (bigFocus) goBig(); else if (cur === -1 && !walk && !touched) goHome();   // still on the first view: re-frame it
}
addEventListener('resize', onResize);

/* =====================================================================================================
   Settings
   ===================================================================================================== */
const sheet = $('settings-sheet');
function openSettings() {
  $('ver-line').textContent = `You're on ${window.APP_VERSION}.`; $('set-update').disabled = false;
  drawSync(); markSegs(); sheet.hidden = false;
}
function closeSettings() { sheet.hidden = true; }
$('settings-open').onclick = openSettings;
$('sync-chip').onclick = openSettings;
sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('[data-close]')) closeSettings(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSettings(); });
function markSegs() {
  const t = store.get('theme', 'dark');
  document.querySelectorAll('.seg[data-key=theme] [data-v]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === t)));
}
document.querySelectorAll('.seg[data-key=theme] [data-v]').forEach((b) => { b.onclick = () => { store.set('theme', b.dataset.v); themeFromSettings(); }; });
$('sync-now').onclick = () => { $('sync-line').textContent = 'Checking…'; pull(); };
$('key-save').onclick = () => {
  const v = $('key-input').value.trim(); if (!v) return;
  try { localStorage.setItem('lc.sync-token', v); } catch (e) { /* private mode */ }
  $('key-input').value = ''; pull();
};
$('set-update').onclick = async () => {
  const ver = $('ver-line'), ub = $('set-update'), reg = window.SW_REG;
  if (!reg || !navigator.onLine) { ver.textContent = 'Connect to the internet, then try again.'; return; }
  ub.disabled = true; ver.textContent = 'Checking…';
  try { await reg.update(); } catch (e) { /* offline */ }
  const w = reg.waiting || reg.installing;
  if (w) {
    ver.textContent = 'Updating now…';
    const go = () => w.postMessage('skipWaiting');
    if (w.state === 'installed') go(); else w.addEventListener('statechange', () => { if (w.state === 'installed') go(); });
  } else { ver.textContent = `You're on the latest version (${window.APP_VERSION}).`; ub.disabled = false; }
};

/* =====================================================================================================
   Start
   ===================================================================================================== */
ranges();
themeFromSettings();
refresh(true);
loop();
drawSync();
pull();
setInterval(() => { if (document.visibilityState === 'visible') pull(); }, 60000);
setInterval(drawSync, 30000);
loadCal();
setInterval(() => { if (document.visibilityState === 'visible') loadCal(); }, 10 * 60000);   // Rundown refreshes it hourly
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { pull(); if (!cal || Date.now() - cal.at > 10 * 60000) loadCal(); } });
addEventListener('online', pull);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => redrawAll());
if (narrow()) panel.classList.add('folded');

/* ---------- offline support + updates (see sw.js) ---------- */
(async () => {
  if (!('serviceWorker' in navigator) || location.hostname === 'localhost') return;   // testing on the Mac: always the newest files
  const reg = await navigator.serviceWorker.register('sw.js').catch(() => null);
  if (!reg) return;
  window.SW_REG = reg;
  const banner = $('update-banner');
  const hadController = Boolean(navigator.serviceWorker.controller);
  const apply = (worker) => worker.postMessage('skipWaiting');
  const justOpened = () => performance.now() < 20000;   // nothing to lose right after opening, so update on its own
  const handle = (worker) => {
    if (!worker || !navigator.serviceWorker.controller) return;
    if (justOpened()) apply(worker); else { banner.hidden = false; $('update-btn').onclick = () => apply(worker); }
  };
  const watchW = (worker) => {
    if (!worker) return;
    if (worker.state === 'installed') return handle(worker);
    worker.addEventListener('statechange', () => { if (worker.state === 'installed') handle(worker); });
  };
  handle(reg.waiting); watchW(reg.installing);
  reg.addEventListener('updatefound', () => watchW(reg.installing));
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  const check = () => { if (navigator.onLine) reg.update().catch(() => {}).then(() => handle(reg.waiting)); };
  check();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
})();
