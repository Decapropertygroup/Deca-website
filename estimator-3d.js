// Deca 3D building finder: address in, Google's photorealistic 3D model shown, the building's outline
// found (Queensland Government footprint, else picked off the model, else traced by hand) and every wall
// face measured on its own: its length along the roof line and its gutter height above the ground in
// front of it. Shared by the internal painting calculator and the website's estimate pages. Holds no
// prices. The website copy is written by build-website-engine.py; edit this one.
//
// Needs an import map for 'three', 'three/addons/' and '3d-tiles-renderer' (0.5.4 with three 0.185;
// older three draws nothing), and a Google key that allows Map Tiles, Maps JavaScript, Geocoding and
// Places (New) on the page's address.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GoogleCloudAuthPlugin, GLTFExtensionsPlugin, ReorientationPlugin, TileCompressionPlugin, UnloadTilesPlugin } from '3d-tiles-renderer/plugins';

// ── geometry helpers
const M_PER_DEG_LAT = 110540;
const toLocal = (lat, lon, lat0, lon0) => [(lon - lon0) * Math.cos(lat0 * Math.PI / 180) * 111320, (lat - lat0) * M_PER_DEG_LAT];
const inside = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c; } return c; };
const median = (a) => { const b = [...a].sort((p, q) => p - q); return b[Math.floor(b.length / 2)]; };
const pct = (arr, q) => { const b = [...arr].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(q * b.length))]; };
export const shoelace = (r) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return Math.abs(a) / 2; };
function douglasPeucker(pts, tol) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = 0, dmax = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((b[0] - a[0]) * (a[1] - pts[i][1]) - (a[0] - pts[i][0]) * (b[1] - a[1])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    if (d > dmax) { dmax = d; idx = i; }
  }
  if (dmax <= tol) return [a, b];
  return douglasPeucker(pts.slice(0, idx + 1), tol).slice(0, -1).concat(douglasPeucker(pts.slice(idx), tol));
}
function simplifyRing(ring, tol) {
  if (ring.length < 5) return ring;
  let i0 = 0, i1 = 0, dm = 0;
  ring.forEach((p, i) => ring.forEach((q, j) => { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d > dm) { dm = d; i0 = i; i1 = j; } }));
  const [lo, hi] = [Math.min(i0, i1), Math.max(i0, i1)];
  const c1 = ring.slice(lo, hi + 1), c2 = ring.slice(hi).concat(ring.slice(0, lo + 1));
  return douglasPeucker(c1, tol).slice(0, -1).concat(douglasPeucker(c2, tol).slice(0, -1));
}
// drop corners that leave a face shorter than minLen (grid steps on a model-traced outline)
function mergeShort(ring, minLen) {
  const r = ring.slice();
  for (let pass = 0; pass < 6 && r.length > 4; pass++) {
    let changed = false;
    for (let i = 0; i < r.length && r.length > 4; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < minLen) { r.splice((i + 1) % r.length, 1); changed = true; }
    }
    if (!changed) break;
  }
  return r;
}
// narrowest side of the smallest box round the outline, for the roof pitch
function shortSide(ring) {
  let best = Infinity, side = 0;
  for (let a = 0; a < 90; a += 1) {
    const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of ring) { const u = x * c + y * s, v = -x * s + y * c; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
    if ((x1 - x0) * (y1 - y0) < best) { best = (x1 - x0) * (y1 - y0); side = Math.min(x1 - x0, y1 - y0); }
  }
  return side;
}
export function facesFromRing(ring, baseZ, h) {
  return ring.map((a, k) => {
    const b = ring[(k + 1) % ring.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let n = [(b[1] - a[1]) / L, -(b[0] - a[0]) / L];
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (inside([m[0] + n[0] * 0.5, m[1] + n[1] * 0.5], ring)) n = [-n[0], -n[1]];
    return { a, b, n, len: L, ground: baseZ, h, on: true, measured: false };
  });
}
export const boxFaces = (L, W, H) => facesFromRing([[-L / 2, -W / 2], [L / 2, -W / 2], [L / 2, W / 2], [-L / 2, W / 2]], 0, H);
const n1 = (v) => (Math.round(v * 10) / 10).toFixed(1);

// Queensland Government (QRA) building footprints: free, no key, CORS open
async function qldFootprint(lat, lon, radius = 25) {
  const base = 'https://gisservices.qra.qld.gov.au/arcgis/rest/services/Foundation_Data/Queensland_Building_Footprints/FeatureServer/0/query';
  const q = `?geometry=${lon},${lat}&geometryType=esriGeometryPoint&inSR=4326&distance=${radius}&units=esriSRUnit_Meter&spatialRel=esriSpatialRelIntersects&outFields=Building_Area&outSR=4326&f=geojson`;
  const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 8000);
  const r = await fetch(base + q, { signal: ac.signal }); clearTimeout(to);
  if (!r.ok) return null;
  const gj = await r.json();
  const cands = (gj.features || []).filter((f) => f.geometry && f.geometry.type === 'Polygon').map((f) => {
    const ring = f.geometry.coordinates[0].map(([x, y]) => toLocal(y, x, lat, lon)).slice(0, -1);
    const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length, cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
    return { ring, hit: inside([0, 0], ring), dist: Math.hypot(cx, cy), area: f.properties.Building_Area || shoelace(ring) };
  }).sort((a, b) => (b.hit - a.hit) || (a.dist - b.dist));
  if (!cands.length) return null;
  return { outline: cands[0].ring, area: cands[0].area, hit: cands[0].hit, all: cands.map((c) => ({ ring: c.ring, area: c.area })), src: 'Queensland Government' };
}

// OpenStreetMap building outlines (Overpass): the rest of Australia, where Queensland's data stops. Many new
// estates have every house drawn and numbered. A house whose number and street match the address wins even
// when the pin sits on the footpath. Free, no key, CORS open; two servers because the main one gets busy.
async function osmFootprint(lat, lon, radius = 25, name = '') {
  const q = `[out:json][timeout:12];way["building"](around:${radius},${lat},${lon});out geom;`;
  // ask both servers at once and take the first good answer (either can be slow or busy), 25 s at most
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 25000);
  const ask = (u) => fetch(u, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ac.signal })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('busy')))).then((j) => (j && j.elements ? j : Promise.reject(new Error('bad'))));
  const gj = await Promise.any(['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'].map(ask)).catch(() => null);
  clearTimeout(to); ac.abort();
  if (!gj) return null;
  const m = /^\s*(?:[\w-]+\s*\/\s*)?(\d+[a-z]?)\s+([^,]+)/i.exec(name || ''), num = m && m[1].toLowerCase(), street = m && m[2].trim().toLowerCase().split(/\s+/)[0];
  const cands = (gj.elements || []).filter((w) => w.type === 'way' && w.geometry && w.geometry.length > 3).map((w) => {
    const ring = w.geometry.map((g) => toLocal(g.lat, g.lon, lat, lon)).slice(0, -1), t = w.tags || {};
    const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length, cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
    const match = !!(num && (t['addr:housenumber'] || '').toLowerCase() === num && (t['addr:street'] || '').toLowerCase().startsWith(street));
    return { ring, hit: inside([0, 0], ring) || match, match, dist: Math.hypot(cx, cy), area: shoelace(ring) };
  }).filter((c) => c.area > 15).sort((a, b) => (b.match - a.match) || (b.hit - a.hit) || (a.dist - b.dist));
  if (!cands.length) return null;
  return { outline: cands[0].ring, area: cands[0].area, hit: cands[0].hit, all: cands.map((c) => ({ ring: c.ring, area: c.area, src: 'OpenStreetMap' })), src: 'OpenStreetMap' };
}
// Queensland first; anywhere it has nothing to say, OpenStreetMap
async function footprint(lat, lon, radius = 25, name = '') {
  const qld = await qldFootprint(lat, lon, radius).catch(() => null);
  if (qld && qld.all.length) return qld;
  return osmFootprint(lat, lon, radius, name).catch(() => null);
}

// options: { key, onStatus(text), onFaces(faces, info), onFaceClick(i), style: 'paint'|'plain', ropeAbove, background }
export function createViewer(container, opt = {}) {
  const KEY = opt.key || '';
  const status = (t) => opt.onStatus && opt.onStatus(t);
  const style = opt.style || 'paint';

  // ── scene
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.domElement.style.display = 'block'; renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
  container.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opt.background || '#eef1f4');
  THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 4000); camera.up.set(0, 0, 1);
  camera.position.set(-30, -45, 30);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb9b2a8, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(30, -20, 40); scene.add(sun);
  const ground = new THREE.Mesh(new THREE.CircleGeometry(80, 64), new THREE.MeshLambertMaterial({ color: '#d9d4cc' }));
  ground.position.z = -0.02; scene.add(ground);

  let group = new THREE.Group(); scene.add(group);
  const glass = (c, o = 0.55) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  const bandMats = ['#f4b48c', '#e8501a', '#8f2a08'].map((c) => glass(c));
  const ropeMat = glass('#4b5d6b'), plainMat = glass('#e8501a', 0.45), offMat = glass('#9aa3ab', 0.25);
  const gutterMat = new THREE.MeshBasicMaterial({ color: '#1d1b19' });
  const buildingMat = new THREE.MeshLambertMaterial({ color: '#f3efe9' });
  const edgeMat = new THREE.LineBasicMaterial({ color: '#b8afa4' });

  // ── state
  let found = null, mode = 'address', box = null, placeName0 = '', lat0 = 0, lon0 = 0, picking = false, nearby = [];
  let tiles = null, groundSet = false, lastGround = 0, groundStable = 0, roughDone = false;
  let autoTries = 99, autoReadyAt = 0, measureAt = Infinity, idleSince = 0, labels = [];
  const tilesHolder = new THREE.Group(); tilesHolder.rotation.x = Math.PI / 2; scene.add(tilesHolder); // tiles are Y-up, we are Z-up
  const pin = new THREE.Group();
  pin.add(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 12, 8).rotateX(Math.PI / 2).translate(0, 0, 6), new THREE.MeshBasicMaterial({ color: '#e8501a' })));
  pin.add(new THREE.Mesh(new THREE.SphereGeometry(1.2, 16, 12).translate(0, 0, 12.5), new THREE.MeshBasicMaterial({ color: '#e8501a' })));
  pin.visible = false; scene.add(pin);

  // ── Google
  async function loadMapsJs() {
    if (!(window.google && google.maps && google.maps.importLibrary)) {
      await new Promise((res, rej) => {
        window.__decaMapsReady = res;
        const sc = document.createElement('script');
        sc.src = `https://maps.googleapis.com/maps/api/js?key=${KEY}&loading=async&callback=__decaMapsReady`;
        sc.onerror = rej; document.head.appendChild(sc);
      });
    }
  }
  async function geocode(address) {
    await loadMapsJs();
    const { Geocoder } = await google.maps.importLibrary('geocoding');
    const r = await new Geocoder().geocode({ address, region: 'au' });
    const loc = r.results[0].geometry.location;
    return { lat: loc.lat(), lon: loc.lng(), name: r.results[0].formatted_address };
  }
  // Google's address box. onPick({lat, lon, name}) fires when the person picks an address.
  async function autofill(holder, onPick) {
    await loadMapsJs();
    const { PlaceAutocompleteElement } = await google.maps.importLibrary('places');
    const pac = new PlaceAutocompleteElement({ includedRegionCodes: ['au'] });
    pac.style.width = '100%'; pac.style.colorScheme = 'light';
    holder.appendChild(pac);
    pac.addEventListener('gmp-select', async ({ placePrediction }) => {
      const place = placePrediction.toPlace();
      await place.fetchFields({ fields: ['location', 'formattedAddress'] });
      onPick({ lat: place.location.lat(), lon: place.location.lng(), name: place.formattedAddress });
    });
    return pac;
  }
  function loadTiles(lat, lon) {
    if (tiles) { tilesHolder.remove(tiles.group); tiles.dispose(); }
    tiles = new TilesRenderer();
    tiles.registerPlugin(new GoogleCloudAuthPlugin({ apiToken: KEY, autoRefreshToken: true }));
    const draco = new DRACOLoader().setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.185.0/examples/jsm/libs/draco/gltf/');
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
    tiles.registerPlugin(new TileCompressionPlugin());
    tiles.registerPlugin(new UnloadTilesPlugin());
    tiles.registerPlugin(new ReorientationPlugin({ lat: lat * Math.PI / 180, lon: lon * Math.PI / 180, height: 0, recenter: true }));
    tiles.errorTarget = 4;
    tiles.addEventListener('load-model', ({ scene: model }) => {
      model.traverse((o) => { if (o.isMesh && o.material && o.material.map) { const m = new THREE.MeshBasicMaterial({ map: o.material.map }); o.material.dispose(); o.material = m; } });
    });
    tiles.setCamera(camera); tiles.setResolutionFromRenderer(camera, renderer);
    tilesHolder.position.set(0, 0, 0);
    tilesHolder.add(tiles.group);
    groundSet = false; groundStable = 0; roughDone = false; measureAt = Infinity;
  }

  // The hit height and the size of the triangle it landed on. Google's first tiles are a coarse shell
  // with triangles hundreds of metres across that can sit kilometres below the real ground, so a
  // ground reading is only trusted once the triangles under it are small.
  const ray = new THREE.Raycaster();
  const _va = new THREE.Vector3(), _vb = new THREE.Vector3(), _vc = new THREE.Vector3();
  function hitInfo(x, y) {
    ray.set(new THREE.Vector3(x, y, 100000), new THREE.Vector3(0, 0, -1));
    const h = ray.intersectObject(tiles.group, true)[0];
    if (!h) return null;
    const pos = h.object.geometry.attributes.position, f = h.face;
    _va.fromBufferAttribute(pos, f.a).applyMatrix4(h.object.matrixWorld);
    _vb.fromBufferAttribute(pos, f.b).applyMatrix4(h.object.matrixWorld);
    _vc.fromBufferAttribute(pos, f.c).applyMatrix4(h.object.matrixWorld);
    return { z: h.point.z, size: Math.max(_va.distanceTo(_vb), _vb.distanceTo(_vc), _vc.distanceTo(_va)) };
  }

  // overhead height map of the model, and a colour pass to tell trees from roofs
  const heightMat = new THREE.ShaderMaterial({
    vertexShader: 'varying float vZ; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vZ = w.z; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: 'varying float vZ; void main(){ gl_FragColor = vec4(vZ, 0.0, 0.0, 1.0); }',
    side: THREE.DoubleSide,
  });
  function heightMap(S, N, cx = 0, cy = 0) {
    tilesHolder.updateMatrixWorld(true);
    const rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType, format: THREE.RGBAFormat });
    const cam = new THREE.OrthographicCamera(-S / 2, S / 2, S / 2, -S / 2, 1, 4000);
    cam.up.set(0, 1, 0); cam.position.set(cx, cy, 1500); cam.lookAt(cx, cy, 0); cam.updateMatrixWorld();
    const swapped = []; tiles.group.traverse((o) => { if (o.isMesh) { swapped.push([o, o.material]); o.material = heightMat; } });
    const hide = [group, pin, ground, traceGroup].map((o) => [o, o.visible]);
    hide.forEach(([o]) => (o.visible = false));
    const bg = scene.background; scene.background = null;
    const clear = renderer.getClearAlpha(); renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
    const buf = new Float32Array(N * N * 4); renderer.readRenderTargetPixels(rt, 0, 0, N, N, buf);
    swapped.forEach(([o, m]) => (o.material = m));
    const rtc = new THREE.WebGLRenderTarget(N, N);
    renderer.setRenderTarget(rtc); renderer.clear(); renderer.render(scene, cam);
    const col = new Uint8Array(N * N * 4); renderer.readRenderTargetPixels(rtc, 0, 0, N, N, col);
    renderer.setRenderTarget(null); renderer.setClearColor(0xffffff, clear); scene.background = bg;
    hide.forEach(([o, v]) => (o.visible = v)); rt.dispose(); rtc.dispose();
    const H = new Float32Array(N * N), green = new Uint8Array(N * N);
    for (let i = 0; i < N * N; i++) {
      H[i] = buf[i * 4 + 3] > 0.5 ? buf[i * 4] : NaN;
      const r = col[i * 4], g = col[i * 4 + 1], b = col[i * 4 + 2];
      green[i] = (2 * g - r - b > 18 && g > r) ? 1 : 0;
    }
    return { H, green }; // row 0 is the south edge (y = -S/2), column 0 the west edge
  }
  const maxFilter = (H, N, r) => minFilter(H.map((v) => -v), N, r).map((v) => -v);
  function minFilter(H, N, r) {
    const tmp = new Float32Array(N * N), out = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let m = Infinity; for (let k = Math.max(0, x - r); k <= Math.min(N - 1, x + r); k++) { const v = H[y * N + k]; if (v < m) m = v; }
      tmp[y * N + x] = m;
    }
    for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) {
      let m = Infinity; for (let k = Math.max(0, y - r); k <= Math.min(N - 1, y + r); k++) { const v = tmp[k * N + x]; if (v < m) m = v; }
      out[y * N + x] = m;
    }
    return out;
  }

  // ── THE MEASURE. Every face on its own: the gutter just inside the roof edge, the ground 2 m out in
  // front of it, so a building on a slope gets a tall face downhill and a short one uphill. With slide
  // on, the official footprint is first moved (up to 5 m) onto Google's roof, and dropped if it does
  // not sit on one (in city blocks it can be several buildings merged, or straddle a street).
  function measure(slide) {
    const ring = found.outline;
    const ext = Math.max(...ring.map((p) => Math.max(Math.abs(p[0]), Math.abs(p[1]))));
    const S = Math.min(240, Math.ceil(ext * 2 + 40)), res = S > 90 ? 0.5 : 0.25, N = Math.round(S / res);
    const { H, green } = heightMap(S, N);
    const Hn = H.map((v) => (Number.isNaN(v) ? Infinity : v));
    const rC = Math.round(Math.min(40, Math.max(18, ext + 5)) / res);
    const G = maxFilter(minFilter(Hn, N, rC), N, rC); // the ground: follows slopes, strips buildings and trees
    const cellOf = (x, y) => { const cx = Math.floor((x + S / 2) / res), cy = Math.floor((y + S / 2) / res); return cx < 0 || cy < 0 || cx >= N || cy >= N ? -1 : cy * N + cx; };
    const roof = new Uint8Array(N * N);
    for (let i = 0; i < N * N; i++) roof[i] = H[i] - G[i] > 2.0 && !green[i] ? 1 : 0;

    const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), fp = [];
    for (let y = Math.min(...ys); y <= Math.max(...ys); y += res) for (let x = Math.min(...xs); x <= Math.max(...xs); x += res)
      if (inside([x, y], ring)) fp.push([x, y]);
    let shift = [0, 0];
    if (slide) {
      let bestScore = -Infinity; const step = Math.max(res, 0.5), reach = 10;
      for (let dy = -reach; dy <= reach; dy += step) for (let dx = -reach; dx <= reach; dx += step) {
        let sc = 0;
        for (const [x, y] of fp) { const i = cellOf(x + dx, y + dy); if (i >= 0) sc += roof[i] ? 1 : -1; }
        sc -= 0.02 * Math.hypot(dx, dy) * fp.length / reach;
        if (sc > bestScore) { bestScore = sc; shift = [dx, dy]; }
      }
    }
    const R = ring.map(([x, y]) => [x + shift[0], y + shift[1]]);
    const roofAbs = [];
    for (const [x, y] of fp) { const i = cellOf(x + shift[0], y + shift[1]); if (i >= 0 && roof[i]) roofAbs.push(H[i]); }
    if (roofAbs.length < 20) return false;
    const cover = roofAbs.length / fp.length;
    found.fit = { cover: Math.round(cover * 100) / 100, shift, fpCells: fp.length, S, res };
    if (slide && (cover < 0.75 || Math.abs(shift[0]) >= 9.9 || Math.abs(shift[1]) >= 9.9)) return 'misfit';

    // Wall height, walking in from each face. The wall is the first lift from the ground up onto the
    // roof: the gutter of a house. Past that, only a real wall counts: at least 1.8 m straight up within
    // a metre, the face of an upper storey or a tower set back behind a podium. Roof slopes, hips, solar
    // panels and other bumps do not, and trees (green) are skipped. Without that rule a single storey
    // house read as two storeys (fixed 2 Dec 2026). A drop of more than 1.5 m (a courtyard, past the
    // ridge) ends the walk.
    const faces = facesFromRing(R, 0, 0), allG = [], D = Math.min(15, Math.max(3, shortSide(R) / 2));
    const win = Math.max(1, Math.round(1.0 / res)); // a metre of samples
    for (const f of faces) {
      const t = [f.b[0] - f.a[0], f.b[1] - f.a[1]], nS = Math.max(2, Math.round(f.len / 0.75)), gs = [], ts = [];
      for (let s = 0; s < nS; s++) {
        const fr = (s + 0.5) / nS, m = [f.a[0] + t[0] * fr, f.a[1] + t[1] * fr];
        const gi = cellOf(m[0] + f.n[0] * 2, m[1] + f.n[1] * 2);
        if (gi < 0 || !Number.isFinite(G[gi])) continue;
        const g = G[gi];
        gs.push(g);
        // the height profile inward from the edge, trees dropped, then smoothed (median of three)
        const raw = [];
        for (let d = 0; d <= D; d += res) {
          const ci = cellOf(m[0] - f.n[0] * d, m[1] - f.n[1] * d);
          if (ci < 0) break;
          raw.push(Number.isFinite(H[ci]) && !green[ci] ? H[ci] : NaN);
        }
        const P = raw.map((v, i) => { const w = [raw[i - 1], v, raw[i + 1]].filter(Number.isFinite).sort((a, b) => a - b); return w.length ? w[Math.floor(w.length / 2)] : NaN; });
        // first lift onto the roof: the first point more than 1.8 m above the ground, settled over the
        // next metre (the lowest reading there, so a gutter lip or a bump does not count)
        let i0 = P.findIndex((v) => v - g > 1.8);
        if (i0 < 0 || i0 * res > 3) continue; // nothing raised at the edge: no wall here
        const settle = P.slice(i0, i0 + win + 1).filter(Number.isFinite);
        let top = Math.min(...settle), i = i0 + win;
        // the outline can sit a little inside the real roof edge (survey offset), which would start the
        // walk part way up the roof slope: the gutter is the lowest roof found within 2 m either side.
        // Low-rise only (under 9 m): beside a tower the lower roofs are balconies and podiums, not its gutter.
        if (top - g <= 9) for (let d = -2; d <= 2; d += res) {
          const ci = cellOf(m[0] - f.n[0] * d, m[1] - f.n[1] * d);
          if (ci >= 0 && Number.isFinite(H[ci]) && !green[ci] && H[ci] - g > 1.8 && H[ci] < top) top = H[ci];
        }
        // further walls: a rise of 1.8 m or more within a metre, measured from where the roof sits
        while (i + win < P.length) {
          const a = P[i], b = P[i + win];
          if (!Number.isFinite(a) || !Number.isFinite(b)) { i++; continue; }
          if (b - a < -1.5) break;
          if (b - a >= 1.8) {
            const up = P.slice(i + win, i + 2 * win + 1).filter(Number.isFinite);
            const level = up.length ? Math.min(...up) : b;
            top += Math.max(0, level - a); i += 2 * win; continue;
          }
          i++;
        }
        if (top - g > 1.8) ts.push(top);
      }
      allG.push(...gs);
      if (gs.length && ts.length >= Math.max(1, nS / 3)) { f.ground = median(gs); f.top = median(ts); f.h = f.top - f.ground; f.measured = true; }
    }
    // Can a boom lift stand in front of this face? Tom, 2 Dec 2026: it needs a 2 m clear strip in front of the
    // wall, and that ground can fall 5 degrees at most. Along the face, every metre is checked: the strip from
    // the wall out to 2 m (past the eave line) must have nothing over 1.2 m tall in it (a fence, a garden
    // wall, a carport, a neighbour; plants do not count, a boom works over beds and round trees). The fall is read across that strip and along the face. A boom can work round
    // a short obstruction, so the face passes when at least 70% of its length is clear.
    const maxSlope = opt.boomMaxSlope ?? Math.tan(5 * Math.PI / 180); // 5 degrees, 8.7% fall: the most a boom takes
    const clearW = opt.boomClear ?? 2.0;
    for (const f of faces) {
      const t = [f.b[0] - f.a[0], f.b[1] - f.a[1]], at = (fr, d) => cellOf(f.a[0] + t[0] * fr + f.n[0] * d, f.a[1] + t[1] * fr + f.n[1] * d);
      const nS = Math.max(3, Math.round(f.len));
      let across = 0, nA = 0, clearN = 0;
      for (let k = 0; k < nS; k++) {
        const fr = (k + 0.5) / nS;
        const i1 = at(fr, 0.5), i2 = at(fr, 0.5 + clearW);
        if (i1 >= 0 && i2 >= 0 && Number.isFinite(G[i1]) && Number.isFinite(G[i2])) { across = Math.max(across, Math.abs(G[i2] - G[i1]) / clearW); nA++; }
        let clear = true;
        for (let d = 0.5; d <= 0.5 + clearW; d += res) { const ci = at(fr, d); if (ci >= 0 && Number.isFinite(H[ci]) && H[ci] - G[ci] > 1.2 && !green[ci]) { clear = false; break; } }
        if (clear) clearN++;
      }
      const e1 = at(0.1, 1.5), e2 = at(0.9, 1.5);
      const along = e1 >= 0 && e2 >= 0 && Number.isFinite(G[e1]) && Number.isFinite(G[e2]) ? Math.abs(G[e2] - G[e1]) / Math.max(1, f.len * 0.8) : 0;
      f.slope = Math.round(Math.max(across, along) * 1000) / 1000;
      f.blocked = Math.round((1 - clearN / nS) * 100) / 100;
      f.boomOK = nA > 0 && f.slope <= maxSlope && f.blocked <= 0.3;
    }
    const meas = faces.filter((f) => f.measured);
    if (meas.length < 2) return false;
    const base = pct(allG, 0.2);
    const typical = median(meas.flatMap((f) => Array(Math.max(1, Math.round(f.len))).fill(f.h)));
    for (const f of faces) {
      if (!f.measured) { f.ground = median(allG); f.h = typical; }
      // a short wall reading far taller than the building is a notch in the outline that sits inside the
      // roof, not a real wall: give it the building's typical height
      else if (f.len < 5 && f.h > typical + 2.5) { f.h = typical; f.measured = false; }
      f.h = Math.round(f.h * 10) / 10;
      f.on = f.h >= 2.0;
    }
    const gutterZ = median(meas.map((f) => f.top)), ridgeZ = pct(roofAbs, 0.95);
    const rise = Math.max(0, ridgeZ - gutterZ), half = shortSide(R) / 2;
    const pitch = rise < 0.4 ? 3 : Math.max(5, Math.min(40, Math.atan2(rise, half) * 180 / Math.PI));
    const hs = faces.filter((f) => f.on).map((f) => f.h);
    Object.assign(found, {
      outline: R, faces, base, cover, roofArea: shoelace(R), pitch: Math.round(pitch), ridge: ridgeZ - base, shift: Math.hypot(...shift),
      typical, lo: Math.min(...hs), hi: Math.max(...hs), fall: pct(allG, 0.9) - base,
    });
    const src = found.source === 'qld' ? 'Outline from the ' + (found.fpSrc || 'Queensland Government') + ' building footprint' + (found.fpSrc === 'OpenStreetMap' ? ' (© OpenStreetMap contributors)' : '') + (found.shift > 0.4 ? `, lined up on Google's 3D model (moved ${n1(found.shift)} m). ` : '. ')
      : found.source === 'trace' ? 'Outline traced by hand. ' : (found.note || "Outline picked off Google's 3D model. ");
    status(`${found.name}. ${src}${faces.length} walls measured one by one: gutter ${n1(typical)} m typical` +
      (found.hi - found.lo > 0.6 ? `, ${n1(found.lo)} to ${n1(found.hi)} m` : '') + (found.fall > 1.5 ? `, the ground falls ${n1(found.fall)} m across the site` : '') + '.');
    pin.visible = false;
    draw(); frame();
    opt.onFaces && opt.onFaces(faces, found);
    return true;
  }

  // ── outside Queensland, or where the footprint does not fit: find the building on the model itself
  function detect(S, cx = 0, cy = 0, maxR = 0) {
    const res = S > 80 ? 0.5 : 0.25, N = Math.round(S / res);
    const { H, green } = heightMap(S, N, cx, cy);
    const tol = res > 0.3 ? 0.45 : 0.3;
    const Hn = H.map((v) => (Number.isNaN(v) ? Infinity : v));
    const rC = Math.round((S > 80 ? 40 : 18) / res);
    const G = maxFilter(minFilter(Hn, N, rC), N, rC);
    const nd = (i) => H[i] - G[i], idx = (x, y) => y * N + x, c0 = N / 2;
    const roofLike = (x, y) => {
      const h = H[idx(x, y)]; let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue; const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < N && yy < N && Math.abs(H[idx(xx, yy)] - h) < tol) n++;
      }
      return n >= 5 && !green[idx(x, y)];
    };
    let seed = -1, best = Infinity;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = idx(x, y), d = Math.hypot(x - c0, y - c0) * res;
      if (d < 15 && nd(i) > 2.5 && d < best && roofLike(x, y)) { best = d; seed = i; }
    }
    if (seed < 0) return { error: 'no raised building near the pin' };
    const inR = new Uint8Array(N * N), q = [seed]; inR[seed] = 1; let touches = false;
    const sx = seed % N, sy = (seed / N) | 0;
    while (q.length) {
      const i = q.pop(), x = i % N, y = (i / N) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= N || ny >= N) { touches = true; continue; }
        const j = idx(nx, ny);
        if (maxR && Math.hypot(nx - sx, ny - sy) * res > maxR) continue;
        if (inR[j] || !(nd(j) > 2.0) || !roofLike(nx, ny)) continue;
        inR[j] = 1; q.push(j);
      }
    }
    if (touches) return { tooSmall: true };
    const out = new Uint8Array(N * N), q2 = [];
    for (let k = 0; k < N; k++) for (const i of [idx(k, 0), idx(k, N - 1), idx(0, k), idx(N - 1, k)]) if (!inR[i] && !out[i]) { out[i] = 1; q2.push(i); }
    while (q2.length) {
      const i = q2.pop(), x = i % N, y = (i / N) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
        const j = idx(nx, ny); if (!inR[j] && !out[j]) { out[j] = 1; q2.push(j); }
      }
    }
    const cells = [];
    for (let i = 0; i < N * N; i++) if (!out[i]) { inR[i] = 1; cells.push(i); }
    if (cells.length * res * res < 25) return { error: 'raised area too small for a building' };
    const edge = cells.filter((i) => { const x = i % N, y = (i / N) | 0; return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => !inR[idx(x + dx, y + dy)]); });
    const P = cells.map((i) => [cx - S / 2 + ((i % N) + 0.5) * res, cy - S / 2 + (((i / N) | 0) + 0.5) * res]);
    const EP = edge.map((i) => [cx - S / 2 + ((i % N) + 0.5) * res, cy - S / 2 + (((i / N) | 0) + 0.5) * res]);
    let bestA = 0, bestArea = Infinity;
    for (let a = 0; a < 90; a += 0.5) {
      const c = Math.cos(a * Math.PI / 180), s_ = Math.sin(a * Math.PI / 180);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [x, y] of EP) { const u = x * c + y * s_, v = -x * s_ + y * c; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
      const area = (x1 - x0) * (y1 - y0); if (area < bestArea) { bestArea = area; bestA = a; }
    }
    const c = Math.cos(bestA * Math.PI / 180), s_ = Math.sin(bestA * Math.PI / 180), g = 0.5;
    const U = P.map(([x, y]) => [x * c + y * s_, -x * s_ + y * c]);
    const ux0 = Math.min(...U.map((p) => p[0])) - g, uy0 = Math.min(...U.map((p) => p[1])) - g;
    const W = Math.ceil((Math.max(...U.map((p) => p[0])) - ux0) / g) + 2, Hh = Math.ceil((Math.max(...U.map((p) => p[1])) - uy0) / g) + 2;
    const occ = new Uint16Array(W * Hh); U.forEach(([u, v]) => { occ[Math.floor((v - uy0) / g) * W + Math.floor((u - ux0) / g)]++; });
    const full = new Uint8Array(W * Hh); const need = res < g ? 2 : 1;
    for (let i = 0; i < W * Hh; i++) full[i] = occ[i] >= need ? 1 : 0;
    for (let pass = 0; pass < 2; pass++) for (let y = 1; y < Hh - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; if (full[i]) continue;
      if (full[i - 1] + full[i + 1] + full[i - W] + full[i + W] >= 3) full[i] = 1;
    }
    const morph = (src, grow) => {
      const o2 = new Uint8Array(W * Hh);
      for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
        let v = grow ? 0 : 1;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy, f = xx >= 0 && yy >= 0 && xx < W && yy < Hh ? src[yy * W + xx] : 0;
          v = grow ? (v | f) : (v & f);
        }
        o2[y * W + x] = v;
      }
      return o2;
    };
    let sm = full;
    sm = morph(morph(sm, true), true); sm = morph(morph(sm, false), false);
    sm = morph(morph(sm, false), false); sm = morph(morph(sm, true), true);
    full.set(sm);
    const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < Hh ? full[y * W + x] : 0);
    const edges = new Map(), key = (x, y) => x + ',' + y;
    const addE = (a, b) => { const k = key(...a); if (!edges.has(k)) edges.set(k, []); edges.get(k).push(b); };
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) if (at(x, y)) {
      if (!at(x, y - 1)) addE([x, y], [x + 1, y]);
      if (!at(x + 1, y)) addE([x + 1, y], [x + 1, y + 1]);
      if (!at(x, y + 1)) addE([x + 1, y + 1], [x, y + 1]);
      if (!at(x - 1, y)) addE([x, y + 1], [x, y]);
    }
    let loopBest = null, areaBest = 0;
    while (edges.size) {
      const [k0] = edges.entries().next().value; const start = k0.split(',').map(Number);
      let cur = start; const loop = [start];
      for (let guard = 0; guard < 100000; guard++) {
        const k = key(...cur), l = edges.get(k); if (!l || !l.length) break;
        const nxt = l.shift(); if (!l.length) edges.delete(k);
        if (nxt[0] === start[0] && nxt[1] === start[1]) break;
        loop.push(nxt); cur = nxt;
      }
      const a2 = shoelace(loop); if (a2 > areaBest) { areaBest = a2; loopBest = loop; }
    }
    if (!loopBest) return { error: 'could not trace the outline' };
    const pts = loopBest.map(([x, y]) => { const u = ux0 + x * g, v = uy0 + y * g; return [u * c - v * s_, u * s_ + v * c]; });
    return { outline: mergeShort(simplifyRing(pts, 0.75), 2.0) };
  }
  const detectAny = (cx = 0, cy = 0, maxR = 0) => { let d = detect(60, cx, cy, maxR); if (d.tooSmall) d = detect(140, cx, cy, maxR); if (d.tooSmall) d = { error: 'the building is bigger than the area searched' }; return d; };
  function runAutoDetect() {
    autoTries++;
    const r = detectAny();
    if (r.error) {
      if (autoTries < 4) { lookDown(null); autoReadyAt = performance.now() + 2500; return; }
      picking = true; pin.visible = false;
      status(`Couldn't find the building at the address pin. Click the roof of the building on the model, or trace it.`);
      return;
    }
    found = { outline: r.outline, name: placeName0.split(',').slice(0, 2).join(','), source: 'model' };
    lookDown(found.outline); measureAt = performance.now() + 2500;
  }

  // ── trace by clicking the roof corners
  let tracing = false, tracePts = [], traceGroup = new THREE.Group(); scene.add(traceGroup);
  const traceMat = new THREE.MeshBasicMaterial({ color: '#e8501a' }), traceLine = new THREE.LineBasicMaterial({ color: '#e8501a' });
  function drawTrace() {
    scene.remove(traceGroup); traceGroup = new THREE.Group(); scene.add(traceGroup);
    tracePts.forEach((p) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 8), traceMat); m.position.set(p[0], p[1], p[2] + 0.2); traceGroup.add(m); });
    if (tracePts.length > 1) traceGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(tracePts.map((p) => new THREE.Vector3(p[0], p[1], p[2] + 0.2))), traceLine));
  }
  function trace() {
    if (!tiles) { status('Find the address first, then trace.'); return; }
    tracing = true; tracePts = []; drawTrace(); found = null; draw();
    camera.position.set(0, -1, 75); controls.target.set(0, 0, 0);
    status('Click each corner of the roof (the gutter line), going round the building, then click the first corner again to finish. Scroll to zoom, right-drag to move.');
  }
  function finishTrace() {
    tracing = false;
    found = { outline: tracePts.map((p) => [p[0], p[1]]), name: placeName0 ? placeName0.split(',').slice(0, 2).join(',') : 'Traced building', source: 'trace' };
    scene.remove(traceGroup); pin.visible = false;
    status(`Traced outline, ${found.outline.length} corners. Measuring the walls off the 3D model...`);
    measureAt = performance.now();
  }
  let downAt = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const r = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if (!tracing) {
      const hit = ray.intersectObjects(labels, false)[0];
      if (hit && opt.onFaceClick) { opt.onFaceClick(hit.object.userData.i); return; }
      if (picking && tiles && groundSet) { const m = ray.intersectObject(tiles.group, true)[0]; if (m) pickAt(m.point.x, m.point.y); }
      return;
    }
    const h = ray.intersectObject(tiles.group, true)[0];
    if (!h) return;
    const p = [h.point.x, h.point.y, h.point.z];
    if (tracePts.length >= 3 && Math.hypot(p[0] - tracePts[0][0], p[1] - tracePts[0][1]) < 1.5) return finishTrace();
    tracePts.push(p); drawTrace();
    status(`${tracePts.length} corner${tracePts.length > 1 ? 's' : ''}. Keep going round; click the first corner again to finish.`);
  });
  window.addEventListener('keydown', (e) => { if (tracing && e.key === 'Enter' && tracePts.length >= 3) finishTrace(); });

  // ── drawing
  function numberSprite(i) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const x = cv.getContext('2d');
    x.fillStyle = '#1d1b19'; x.beginPath(); x.arc(32, 32, 30, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#fff'; x.font = 'bold 30px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(i + 1), 32, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false }));
    sp.scale.set(1.1, 1.1, 1); sp.renderOrder = 10; sp.userData.i = i;
    return sp;
  }
  function quad(a, b, z0, z1, mat) {
    const p = [a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1, a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1];
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    return new THREE.Mesh(g, mat);
  }
  const currentFaces = () => (mode === 'box' ? box : found && found.faces);
  function draw() {
    scene.remove(group); group = new THREE.Group(); scene.add(group); labels = [];
    ground.visible = mode === 'box' || !tiles; tilesHolder.visible = mode !== 'box';
    const faces = currentFaces();
    if (!faces || !faces.length) return;
    if (mode === 'box') {
      const shape = new THREE.Shape(faces.map((f) => new THREE.Vector2(f.a[0], f.a[1])));
      const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.5, faces[0].h - 0.05), bevelEnabled: false });
      group.add(new THREE.Mesh(g, buildingMat)); group.add(new THREE.LineSegments(new THREE.EdgesGeometry(g), edgeMat));
    }
    faces.forEach((f, i) => {
      const off = 0.12, a = [f.a[0] + f.n[0] * off, f.a[1] + f.n[1] * off], b = [f.b[0] + f.n[0] * off, f.b[1] + f.n[1] * off];
      const g0 = f.ground, top = f.ground + f.h;
      if (f.on === false) group.add(quad(a, b, g0, top, offMat));
      else if (style === 'plain') group.add(quad(a, b, g0, top, plainMat));
      else if (opt.ropeAbove && f.h > opt.ropeAbove) group.add(quad(a, b, g0, top, ropeMat));
      else [[g0, Math.min(g0 + 3, top)], [g0 + 3, Math.min(g0 + 6, top)], [g0 + 6, top]].forEach(([z0, z1], k) => { if (z1 - z0 > 0.01) group.add(quad(a, b, z0, z1, bandMats[k])); });
      const gut = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, f.len, 6).rotateX(Math.PI / 2), gutterMat);
      gut.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, top);
      gut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(b[0] - a[0], b[1] - a[1], 0).normalize());
      group.add(gut);
      if (opt.numbers !== false) {
        const sp = numberSprite(i); sp.position.set((a[0] + b[0]) / 2 + f.n[0] * 0.9, (a[1] + b[1]) / 2 + f.n[1] * 0.9, top + 0.9);
        group.add(sp); labels.push(sp);
      }
    });
  }
  function frame() {
    const faces = currentFaces(); if (!faces || !faces.length) return;
    const xs = faces.map((f) => f.a[0]), ys = faces.map((f) => f.a[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const g0 = Math.min(...faces.map((f) => f.ground)), hMax = Math.max(...faces.map((f) => f.h));
    const size = Math.max(30, hMax * 1.8, Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.6);
    const cz = g0 + hMax / 2;
    controls.target.set(cx, cy, cz);
    camera.position.set(cx - size * 0.55, cy - size * 0.75, cz + size * 0.5);
  }

  // Google's loader only draws tiles the camera can see, so before the overhead height map is taken the
  // camera looks straight down over the whole building. A low view beside a tower misses half of it.
  function lookDown(ring, cx0 = 0, cy0 = 0) {
    const pts = ring && ring.length ? ring : [[cx0 - 20, cy0 - 20], [cx0 + 20, cy0 + 20]];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    controls.target.set(cx, cy, 0);
    camera.position.set(cx, cy - 0.01, Math.max(110, ext * 2.2 + 70));
    idleSince = performance.now();
  }
  // ── public
  async function find(place) {
    if (!KEY) { status('The 3D model needs the website address to load. Enter the building size instead.'); return; }
    status('Looking up the address...');
    const g = typeof place === 'string' ? await Promise.race([geocode(place), new Promise((r) => setTimeout(() => r(null), 8000))]).catch(() => null) : place;
    if (!g) { status('Address not found. Try adding the suburb.'); return; }
    mode = 'address'; found = null; placeName0 = g.name; lat0 = g.lat; lon0 = g.lon; picking = false; draw();
    loadTiles(g.lat, g.lon); draw();
    // start high: before the ground is known the real surface can be anywhere from sea level to 1,600 m
    camera.position.set(-400, -600, 2200); controls.target.set(0, 0, 200);
    status('Loading the 3D model and finding the building...');
    autoTries = 99; // no guessing off the model while the outline lookups are out
    const fp = await footprint(g.lat, g.lon, 60, g.name).catch(() => null);
    const name = g.name.split(',').slice(0, 2).join(',');
    nearby = []; clearNearby();
    if (fp && fp.hit) { found = { outline: simplifyRing(fp.outline, 0.25), name, source: 'qld', fpSrc: fp.src, fpArea: fp.area }; autoTries = 99; status(`${name}. Measuring every wall off Google's 3D model...`); }
    else if (fp && fp.all.length) {
      nearby = fp.all; autoTries = 99;
      status(`${name}. This address points at the whole complex, not one building. Once the model loads, click the roof of your building (the outlined ones are the buildings we know of).`);
    }
    else { autoTries = 0; autoReadyAt = performance.now() + 4000; status(`${name}. Finding the building on Google's 3D model...`); }
    // a slow outline lookup can come back after the ground has settled: carry on from there
    if (groundSet && found) { lookDown(found.outline); measureAt = performance.now() + 2500; }
    else if (groundSet && nearby.length) { picking = true; pin.visible = true; lookDown(nearby.flatMap((c) => c.ring).concat([[0, 0]])); setTimeout(drawNearby, 3000); }
  }

  let nearGroup = new THREE.Group(); scene.add(nearGroup);
  const nearMat = new THREE.LineBasicMaterial({ color: '#e8501a', depthTest: false, transparent: true });
  function clearNearby() { scene.remove(nearGroup); nearGroup = new THREE.Group(); scene.add(nearGroup); }
  function drawNearby() {
    clearNearby();
    for (const c of nearby) {
      const z = (hitInfo((c.ring[0][0] + c.ring[1][0]) / 2, (c.ring[0][1] + c.ring[1][1]) / 2) || { z: 6 }).z + 0.3;
      const pts = c.ring.concat([c.ring[0]]).map(([x, y]) => new THREE.Vector3(x, y, z));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), nearMat); line.renderOrder = 20; nearGroup.add(line);
    }
  }
  // the person clicked their building: outline from the footprint under the click, else off the model there
  async function pickAt(x, y) {
    picking = false;
    const lat = lat0 + y / M_PER_DEG_LAT, lon = lon0 + x / (Math.cos(lat0 * Math.PI / 180) * 111320);
    const name = placeName0.split(',').slice(0, 2).join(',');
    status('Measuring the building you picked...');
    const cen = (r) => [r.reduce((a, p) => a + p[0], 0) / r.length, r.reduce((a, p) => a + p[1], 0) / r.length];
    const near = nearby.find((c) => inside([x, y], c.ring)) ||
      nearby.map((c) => ({ c, d: Math.min(...c.ring.map(([u, v]) => Math.hypot(u - x, v - y))) })).filter((o) => o.d < 6).sort((a, b) => a.d - b.d).map((o) => o.c)[0];
    if (near) {
      found = { outline: simplifyRing(near.ring, 0.25), name, source: 'qld', fpSrc: near.src, fpArea: near.area, picked: [x, y] };
      nearby = []; clearNearby(); lookDown(found.outline); measureAt = performance.now() + 2500;
      return;
    }
    const fp = await footprint(lat, lon).catch(() => null);
    if (fp && fp.hit) {
      nearby = []; clearNearby();
      found = { outline: simplifyRing(fp.outline.map(([u, v]) => [u + x, v + y]), 0.25), name, source: 'qld', fpSrc: fp.src, fpArea: fp.area, picked: [x, y] };
      lookDown(found.outline); measureAt = performance.now() + 2500;
      return;
    }
    lookDown(null, x, y); await new Promise((r) => setTimeout(r, 4000));
    const d = detectAny(x, y, 35);
    if (d.outline) { found = { outline: d.outline, name, source: 'model', picked: [x, y] }; lookDown(found.outline); measureAt = performance.now() + 2500; }
    else { picking = true; status(`Couldn't separate that building on the model (${d.error}). Try clicking the middle of its roof, or trace it.`); }
  }
  function pick() { if (!tiles) { status('Find the address first.'); return; } tracing = false; picking = true; status('Click the roof of the building on the model.'); }
  function remeasure() { if (!found || !found.outline) return; found.faces = null; status('Measuring again...'); lookDown(found.outline); measureAt = performance.now() + 2500; draw(); }
  function setBox(L, W, H) { mode = 'box'; box = boxFaces(L, W, H); draw(); frame(); return box; }
  function setMode(m) { mode = m; draw(); if (m === 'box') frame(); }

  function resize() { const r = container.getBoundingClientRect(); if (!r.width || !r.height) return; renderer.setSize(r.width, r.height, false); camera.aspect = r.width / r.height; camera.updateProjectionMatrix(); }
  new ResizeObserver(resize).observe(container); resize();

  renderer.setAnimationLoop(() => {
    controls.update();
    if (tiles && tilesHolder.visible) {
      camera.updateMatrixWorld(); tiles.setResolutionFromRenderer(camera, renderer); tiles.update();
      const now = performance.now();
      const idle = tiles.stats.downloading === 0 && tiles.stats.queued === 0 && tiles.stats.parsing === 0;
      if (!idle) idleSince = now; // wait for the tiles to finish sharpening before measuring
      // the ground: lowest third of hits on a ring 40 m round the address (roads and yards). A rough
      // reading while tiles load, then fine ones only between downloads, until the walls are measured.
      if ((idle || !roughDone) && now - lastGround > 1000 && !(found && found.faces)) {
        lastGround = now; tilesHolder.updateMatrixWorld(true);
        const hs = [...Array(12)].map((_, k) => hitInfo(40 * Math.cos(k * Math.PI / 6), 40 * Math.sin(k * Math.PI / 6))).filter(Boolean);
        const zs = hs.map((h) => h.z).sort((a, b) => a - b), size = hs.length ? median(hs.map((h) => h.size)) : Infinity;
        const lower = zs.slice(0, Math.ceil(zs.length / 3));
        if (hs.length >= 8 && size < 200) { // rough first (triangles under 200 m), then settled (under 60 m, two readings in a row)
          const z = median(lower);
          if (!idle && roughDone) { /* wait for the tiles */ } else if (Math.abs(z) > 0.3) { tilesHolder.position.z -= z; groundStable = 0; idleSince = now; }
          else if (size < 60 && lower[lower.length - 1] - lower[0] < 8) groundStable++; // flat ground keeps big triangles even at full detail
          if (!roughDone) { roughDone = true; controls.target.set(0, 0, 4); camera.position.set(-35, -52, 60); }
          if (!groundSet && groundStable >= 2) {
            groundSet = true; pin.visible = !found;
            if (found) { lookDown(found.outline); measureAt = now + 2500; }
            else if (nearby.length) { picking = true; pin.visible = true; lookDown(nearby.flatMap((c) => c.ring).concat([[0, 0]])); setTimeout(drawNearby, 3000); }
          }
        }
      }
      if (groundSet && found && !found.faces && now > measureAt && idle && now - idleSince > 1200) {
        measureAt = now + 2500;
        const r = measure(found.source === 'qld' && !found.shift);
        if (r === 'misfit') {
          const area = Math.round(found.fpArea || 0), pk = found.picked || [0, 0], d = detectAny(pk[0], pk[1]); found.detect = d.error || 'ok';
          if (d.outline) { lookDown(d.outline); found = { outline: d.outline, name: found.name, source: 'model', picked: found.picked, note: `The ${found.fpSrc || 'Queensland Government'} outline here (${area} m²) does not sit on one building, so the outline was taken off Google's 3D model. ` }; measureAt = now + 2500; }
          else { found.faces = []; picking = true; status(`${found.name}. Couldn't find the building at the address pin. Click the roof of the building on the model, or trace it.`); }
        } else if (!r) status('Still sharpening the 3D model...');
      }
      if (groundSet && !found && autoTries < 4 && now > autoReadyAt && idle) runAutoDetect();
      if (opt.attribution && now - (window.__attribAt || 0) > 2000) {
        window.__attribAt = now; const a = []; tiles.getAttributions(a);
        opt.attribution.textContent = 'Google' + (a.length ? ' | ' + a.map((x) => x.value).join(', ') : '');
      }
    }
    renderer.render(scene, camera);
  });

  return {
    find, trace, pick, remeasure, setBox, setMode, draw, frame, autofill, resize,
    get found() { return found; }, get faces() { return currentFaces(); }, get busy() { return mode === 'address' && !!tiles && !(found && found.faces); },
    get debug() { return { tiles, tilesHolder, camera, controls, groundSet }; },
  };
}
