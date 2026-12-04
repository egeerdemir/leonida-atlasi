"use strict";
/* Leonida Atlası — bağımlılıksız, canvas tabanlı karo haritası. */

const $ = (id) => document.getElementById(id);
const VERSION = "10";
// Tarayıcı eski sayfayı önbellekten, bu dosyayı yenisinden aldıysa düğmeler eksik kalır: sayfayı bir kez taze yükle.
if (!["pins", "layers", "settings", "theme", "coords"].every($)) {
  let tried = false;
  try { tried = sessionStorage.getItem("leonida-atlasi:yenile") === VERSION; sessionStorage.setItem("leonida-atlasi:yenile", VERSION); } catch { tried = true; }
  if (!tried) location.replace(location.pathname + "?v=" + Date.now() + location.hash);
  document.body.classList.add("ready");
  throw new Error("Sayfa eski sürümde kaldı; yenilemek gerekiyor.");
}
const viewport = $("viewport");
const canvas = $("map");
const ctx = canvas.getContext("2d", { alpha: false });
const pinCanvas = $("pins");
const pctx = pinCanvas.getContext("2d");
const panel = $("panel");

const WORLD = 16384;                       // dünya ızgarası ±16384 m
const MAX_Z = 6;                           // z5 = 1 m/piksel, z6 = 0,5 m/piksel
const BOUNDS = { w: -10400, e: 3200, s: -8200, n: 10400 };
const VICE = { w: -4200, e: 3000, s: -3100, n: 3700 };
const SEA = "#2f90b0";
const SAVED_KEY = "leonida-atlasi:yer-imleri";
const GROUP_COLORS = ["#a98bff", "#ff9a3c", "#ffe14d", "#ff4fa8", "#22e1ff", "#7dff9b", "#ff5c6c", "#d16bff", "#5c9bff", "#ffb6a3"];
const THEME_KEY = "leonida-atlasi:tema";
const SOURCES = ["GTAVIMap by jeanropke", "GTA VI Landmarks Data (CC BY 4.0), map.gtadb.org", "GTA6Help"];

const cam = { x: -3600, y: 1100, s: 0.05 };
const state = { query: "", groups: new Set(), cat: -1, savedOnly: false, limit: 60 };
const tiles = new Map();                   // "z,c,r" -> { img, ok, loading, failed, retry }
const wanted = new Map();                  // bu karede istenen karolar -> öncelik
const pointers = new Map();
const stats = { loaded: [0, 0, 0, 0, 0, 0, 0], failed: 0 };

let W = 0, H = 0, dpr = 1, minScale = 0.02, maxScale = 2;
let masks = [];
let places = [], byKey = new Map(), cats = [], groups = [];
let matched = [], pins = [], selected = null;
let saved = loadSaved();
let raf = 0, fallback = 0, lastTime = 0, activeLoads = 0;
let zoomAnim = null, flyAnim = null, inertia = null;
let moved = false, trail = [], listTimer = 0, toastTimer = 0;
let night = true;
const SETTINGS_KEY = "leonida-atlasi:ayarlar";
const settings = { pins: true, names: true, unnamed: false, regions: true, regionNames: true, regionFill: true };

/* ---------- yardımcılar ---------- */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mobile = () => window.innerWidth <= 720;
const fold = (v) => String(v || "").toLocaleLowerCase("tr").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i");

function loadSaved() {
  try {
    const keys = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]");
    return new Set(Array.isArray(keys) ? keys : []);
  } catch { return new Set(); }
}
function storeSaved() {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify([...saved])); }
  catch { toast("Tarayıcı yer imlerini kalıcı olarak saklayamadı."); }
}
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------- kamera ---------- */
function pad() {
  if (panel.classList.contains("closed")) return { left: 0, bottom: mobile() ? 60 : 0 };
  return mobile() ? { left: 0, bottom: panel.offsetHeight + 8 } : { left: panel.offsetWidth + 16, bottom: 0 };
}
function center() {
  const p = pad();
  return { cx: (W + p.left) / 2, cy: (H - p.bottom) / 2 };
}
function fit(b) {
  const p = pad();
  const s = Math.min((W - p.left) / (b.e - b.w), (H - p.bottom) / (b.n - b.s)) * 0.94;
  return { x: (b.w + b.e) / 2, y: (b.s + b.n) / 2, s };
}
function limit() {
  cam.s = clamp(cam.s, minScale, maxScale);
  cam.x = clamp(cam.x, BOUNDS.w, BOUNDS.e);                // ada hep görüş alanında kalsın
  cam.y = clamp(cam.y, BOUNDS.s, BOUNDS.n);
}
function stopMotion() { zoomAnim = flyAnim = inertia = null; }
function invalidate() {
  if (raf) return;
  raf = requestAnimationFrame(frame);
  // Sekme arka plandayken rAF durur; çizim yine de ilerlesin.
  fallback = setTimeout(() => frame(performance.now()), 250);
}

function zoomBy(factor, ax, ay) {
  const { cx, cy } = center();
  if (ax === undefined) { ax = cx; ay = cy; }
  flyAnim = inertia = null;
  const from = zoomAnim ? zoomAnim.s : cam.s;
  zoomAnim = {
    s: clamp(from * factor, minScale, maxScale), ax, ay,
    wx: cam.x + (ax - cx) / cam.s, wy: cam.y - (ay - cy) / cam.s,
  };
  invalidate();
}
function flyTo(x, y, s, instant) {
  stopMotion();
  s = clamp(s, minScale, maxScale);
  if (instant || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    cam.x = x; cam.y = y; cam.s = s;
  } else {
    const jump = Math.hypot(x - cam.x, y - cam.y) * Math.min(cam.s, s) + Math.abs(Math.log2(s / cam.s)) * 300;
    flyAnim = { fx: cam.x, fy: cam.y, fs: cam.s, x, y, s, t: 0, dur: clamp(260 + jump * 0.25, 320, 900) };
  }
  invalidate();
  scheduleList();
}

/* ---------- karolar ---------- */
function hasTile(z, c, r) {
  const n = 4 << z;
  if (c < 0 || r < 0 || c >= n || r >= n) return false;
  const i = r * n + c;
  return (masks[z][i >> 3] >> (i & 7)) & 1;
}
function want(key, priority) {
  const entry = tiles.get(key);
  if (entry && (entry.ok || entry.loading || entry.retry > performance.now())) return;
  wanted.set(key, priority);
}
function pump() {
  if (!wanted.size || activeLoads >= 8) return;
  const queue = [...wanted].sort((a, b) => a[1] - b[1]);
  for (const [key] of queue) {
    if (activeLoads >= 8) break;
    const z = +key[0];
    const entry = tiles.get(key) || { img: null, ok: false, loading: false, fails: 0, retry: 0 };
    const img = new Image();
    entry.loading = true;
    entry.img = img;
    tiles.set(key, entry);
    activeLoads++;
    img.decoding = "async";
    img.onload = () => {
      activeLoads--; entry.ok = true; entry.loading = false; stats.loaded[z]++;
      invalidate();
    };
    img.onerror = () => {
      activeLoads--; entry.loading = false; entry.fails++; stats.failed++;
      entry.retry = performance.now() + 2000 * entry.fails;
      if (stats.failed === 6 && !stats.loaded.some(Boolean)) toast("Harita karoları yüklenemiyor. Bağlantını kontrol et.");
      invalidate();
    };
    img.src = "tiles/" + z + "/" + key + ".jpg";
  }
}
function trimCache() {
  if (tiles.size <= 700) return;
  for (const [key, entry] of tiles) {
    if (tiles.size <= 560) break;
    if (key[0] !== "0" && !entry.loading) tiles.delete(key);
  }
}

function drawTiles() {
  const { cx, cy } = center();
  const k = cam.s * dpr;                                   // cihaz pikseli / metre
  const z = clamp(Math.ceil(Math.log2(k) + 5 - 0.25), 0, MAX_Z);
  const size = 32768 / (4 << z);                           // karo kenarı, metre
  const left = cam.x - cx / cam.s, right = cam.x + (W - cx) / cam.s;
  const top = cam.y + cy / cam.s, bottom = cam.y - (H - cy) / cam.s;
  const c0 = Math.floor((left + WORLD) / size), c1 = Math.floor((right + WORLD) / size);
  const r0 = Math.floor((WORLD - top) / size), r1 = Math.floor((WORLD - bottom) / size);
  const ox = cx * dpr - (cam.x + WORLD) * k, oy = cy * dpr - (WORLD - cam.y) * k;
  const midC = (c0 + c1) / 2, midR = (r0 + r1) / 2;

  wanted.clear();                                          // eski görünümün istekleri düşsün
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = SEA;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  for (let r = r0; r <= r1; r++) {
    const y0 = Math.round(oy + r * size * k), y1 = Math.round(oy + (r + 1) * size * k);
    for (let c = c0; c <= c1; c++) {
      const x0 = Math.round(ox + c * size * k), x1 = Math.round(ox + (c + 1) * size * k);
      let asked = false;
      for (let level = z; level >= 0; level--) {
        const shift = z - level, pc = c >> shift, pr = r >> shift;
        if (!hasTile(level, pc, pr)) continue;
        const key = level + "," + pr + "," + pc;             // dosya adı: z,satır,sütun
        const entry = tiles.get(key);
        if (!asked) { want(key, Math.hypot(c - midC, r - midR)); asked = true; }
        if (entry && entry.ok) {
          tiles.delete(key); tiles.set(key, entry);        // LRU: en son kullanılan sona
          const part = 256 >> shift;
          ctx.drawImage(entry.img, (c - (pc << shift)) * part, (r - (pr << shift)) * part, part, part, x0, y0, x1 - x0, y1 - y0);
          break;
        }
      }
    }
  }
  return z;
}

/* ---------- işaretçiler ---------- */
// Gruplar kademeli bir ağaçta tutulur: her düzeydeki grup, bir alt düzeydeki
// grupların birleşimidir. Düzey değişince işaretçiler üst gruptan kendi
// yerlerine doğru kayar; böylece yakınlaşırken hiçbir nokta zıplamaz.
const BASE_SCALE = 0.03, RAW = 6;
let tree = [], level = -1, morph = null, ghosts = [];

function buildTree() {
  tree = [];
  tree[RAW] = matched.map((p) => ({ x: p.x, y: p.y, n: 1, p, up: null }));
  for (let k = RAW - 1; k >= 0; k--) {
    const cell = 74 / (BASE_SCALE * 2 ** k), grid = new Map(), out = [];
    for (const child of tree[k + 1]) {
      const key = (Math.floor(child.x / cell) + 40000) * 100000 + Math.floor(child.y / cell) + 40000;
      let node = grid.get(key);
      if (!node) { node = { x: 0, y: 0, n: 0, p: child.p, up: null }; grid.set(key, node); out.push(node); }
      node.x += child.x * child.n; node.y += child.y * child.n; node.n += child.n;
      child.up = node;
    }
    for (const node of out) { node.x /= node.n; node.y /= node.n; }
    tree[k] = out;
  }
  level = -1;
  morph = null;
}

function layoutPins(elapsed) {
  const { cx, cy } = center();
  const v = cam.s >= (level === RAW ? 1.25 : 1.55) ? RAW : clamp(Math.log2(cam.s / BASE_SCALE), 0, RAW - 1);
  if (level < 0) level = Math.round(v);
  else if (Math.abs(v - level) > 0.62) {
    const next = Math.round(v);
    morph = { from: level, to: next, t: 0 };
    level = next;
  }
  if (morph) {
    morph.t += elapsed / 280;
    if (morph.t >= 1) morph = null;
  }
  pins = [];
  ghosts = [];
  const place = (node, k, toward, f, alpha, list) => {
    let wx = node.x, wy = node.y;
    if (f < 1) {
      let a = node;
      for (let i = k; i > toward; i--) a = a.up;
      wx = a.x + (node.x - a.x) * f; wy = a.y + (node.y - a.y) * f;
    }
    const x = cx + (wx - cam.x) * cam.s, y = cy - (wy - cam.y) * cam.s;
    if (x < -40 || y < -40 || x > W + 40 || y > H + 40) return;
    if (node.n === 1 && node.p === selected) return;
    list.push({ x, y, n: node.n, p: node.p, a: alpha, r: node.n === 1 ? (k === RAW ? 7 : 6) : 10 + Math.min(10, Math.log2(node.n) * 1.2) });
  };
  if (!settings.pins) { /* işaretçiler kapalı: yalnızca seçili konum */ } else if (!morph) {
    for (const node of tree[level] || []) place(node, level, level, 1, 1, pins);
  } else {
    const fine = Math.max(morph.from, morph.to), coarse = Math.min(morph.from, morph.to);
    const e = morph.t < 0.5 ? 2 * morph.t * morph.t : 1 - (-2 * morph.t + 2) ** 2 / 2;
    const f = morph.to > morph.from ? e : 1 - e;            // 1 = kendi yerinde, 0 = üst grupta
    const fineList = morph.to === fine ? pins : ghosts, coarseList = morph.to === fine ? ghosts : pins;
    for (const node of tree[coarse]) place(node, coarse, coarse, 1, 1 - f, coarseList);
    for (const node of tree[fine]) place(node, fine, coarse, f, f, fineList);
  }
  if (selected) pins.push({ x: cx + (selected.x - cam.x) * cam.s, y: cy - (selected.y - cam.y) * cam.s, n: 1, p: selected, r: 10, a: 1, sel: true });
  return !!morph;
}

/* ---------- bölgeler ---------- */
const REGION_COLORS = ["#ff4fa8", "#22e1ff", "#ffe14d", "#a98bff", "#7dff9b", "#ff9a3c", "#5c9bff"];
let regions = null, regionAlpha = [0, 0, 0];

async function loadRegions() {
  try {
    const response = await fetch("data/bolgeler.json?v=" + VERSION);
    if (!response.ok) return;
    const data = await response.json();
    regions = data.levels.map((shapes) => shapes.map(([name, color, at, km2, polys]) => {
      const path = new Path2D();
      for (const rings of polys) for (const ring of rings) {
        path.moveTo(ring[0], ring[1]);
        for (let i = 2; i < ring.length; i += 2) path.lineTo(ring[i], ring[i + 1]);
        path.closePath();
      }
      return { name, label: name.toLocaleUpperCase("en"), color: REGION_COLORS[color], x: at[0], y: at[1], size: Math.sqrt(km2) * 1000, polys, path };
    }));
    invalidate();
  } catch { /* bölgeler olmadan da harita çalışır */ }
}

function regionLevel() { return cam.s < 0.075 ? 0 : cam.s < 0.24 ? 1 : 2; }

function regionAt(wx, wy) {
  if (!regions || !settings.regions) return "";
  for (const shape of regions[regionLevel()]) {
    let inside = false;
    for (const rings of shape.polys) for (const r of rings) {
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        if ((r[i + 1] > wy) !== (r[j + 1] > wy) && wx < (r[j] - r[i]) * (wy - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
      }
    }
    if (inside) return shape.name;
  }
  return "";
}

function drawRegions(c, elapsed) {
  if (!regions) return false;
  const target = settings.regions ? regionLevel() : -1, step = elapsed / 260;
  let fading = false;
  for (let k = 0; k < 3; k++) {
    const goal = k === target ? 1 : 0;
    if (regionAlpha[k] !== goal) {
      regionAlpha[k] = goal > regionAlpha[k] ? Math.min(1, regionAlpha[k] + step) : Math.max(0, regionAlpha[k] - step);
      if (regionAlpha[k] !== goal) fading = true;
    }
  }
  const { cx, cy } = center();
  const soft = clamp(1.6 - cam.s, 0.25, 1);                    // yakında dolgu geri çekilsin
  const boxes = [];
  for (let k = 0; k < 3; k++) {
    const alpha = regionAlpha[k];
    if (!alpha) continue;
    c.setTransform(dpr * cam.s, 0, 0, -dpr * cam.s, dpr * (cx - cam.x * cam.s), dpr * (cy + cam.y * cam.s));
    c.lineJoin = "round";
    for (const shape of regions[k]) {
      if (settings.regionFill) {
        c.globalAlpha = alpha * soft * (night ? 0.13 : 0.2);
        c.fillStyle = shape.color;
        c.fill(shape.path, "evenodd");
      }
      c.strokeStyle = shape.color;
      c.globalAlpha = alpha * 0.22;
      c.lineWidth = 5 / cam.s;
      c.stroke(shape.path);
      c.globalAlpha = alpha * 0.9;
      c.lineWidth = 1.25 / cam.s;
      c.stroke(shape.path);
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const big = k === 0;
    c.font = (big ? "800 13px" : "700 11px") + " ui-sans-serif, system-ui, sans-serif";
    if ("letterSpacing" in c) c.letterSpacing = big ? "3px" : "2px";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.lineJoin = "round";
    for (const shape of settings.regionNames ? regions[k] : []) {
      const x = cx + (shape.x - cam.x) * cam.s, y = cy - (shape.y - cam.y) * cam.s;
      if (x < -80 || y < -20 || x > W + 80 || y > H + 20) continue;
      const w = c.measureText(shape.label).width;
      if (shape.size * cam.s < w * 0.55) continue;                // bölge yazıdan küçükse yazma
      const box = [x - w / 2 - 6, y - 10, x + w / 2 + 6, y + 10];
      if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      boxes.push(box);
      c.globalAlpha = alpha * 0.85;
      c.lineWidth = 4;
      c.strokeStyle = "#160a2b";
      c.strokeText(shape.label, x, y);
      c.globalAlpha = alpha;
      c.fillStyle = shape.color;
      c.fillText(shape.label, x, y);
    }
    if ("letterSpacing" in c) c.letterSpacing = "0px";
  }
  c.globalAlpha = 1;
  return fading;
}

function drawPins(elapsed) {
  const c = pctx;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  const fading = drawRegions(c, elapsed);
  c.textAlign = "center";
  c.textBaseline = "middle";
  const all = ghosts.length ? ghosts.concat(pins) : pins;
  for (const pin of all) {                                    // önce gruplar
    if (pin.n === 1) continue;
    c.globalAlpha = pin.a;
    c.beginPath();
    c.arc(pin.x, pin.y, pin.r + 4, 0, 6.2832);
    c.fillStyle = "#ff2e9738";
    c.fill();
    c.beginPath();
    c.arc(pin.x, pin.y, pin.r, 0, 6.2832);
    c.fillStyle = "#1b0b33f2";
    c.fill();
    c.lineWidth = 1.75;
    c.strokeStyle = "#ff4fa8";
    c.stroke();
    c.fillStyle = "#fff4fb";
    c.font = "700 " + (pin.n > 99 ? 10 : 11) + "px ui-sans-serif, system-ui, sans-serif";
    c.fillText(pin.n > 999 ? (pin.n / 1000).toFixed(1).replace(".", ",") + "b" : String(pin.n), pin.x, pin.y + 0.5);
  }
  for (const pin of all) {
    if (pin.n > 1) continue;
    c.globalAlpha = pin.a;
    if (pin.sel) {
      c.beginPath();
      c.arc(pin.x, pin.y, 18, 0, 6.2832);
      c.fillStyle = "#ff2e9740";
      c.fill();
    }
    c.beginPath();
    c.arc(pin.x, pin.y, pin.r, 0, 6.2832);
    c.fillStyle = pin.p.color;
    c.fill();
    c.lineWidth = pin.sel ? 3 : 2;
    c.strokeStyle = pin.sel ? "#ffffff" : "#1b0b33";
    c.stroke();
    if (saved.has(pin.p.key)) {
      c.beginPath();
      c.arc(pin.x, pin.y, pin.r + 3.5, 0, 6.2832);
      c.lineWidth = 2;
      c.strokeStyle = "#ffe14d";
      c.stroke();
    }
  }
  c.globalAlpha = 1;
  if (cam.s < 1.1 || morph || !settings.names) return fading;                    // yakınken adlar
  c.font = "600 12px ui-sans-serif, system-ui, sans-serif";
  c.textAlign = "left";
  c.lineJoin = "round";
  const boxes = [];
  for (let i = pins.length - 1; i >= 0 && boxes.length < 70; i--) {
    const pin = pins[i];
    if (pin.n > 1 || pin.p.unnamed) continue;
    const name = pin.p.name.length > 30 ? pin.p.name.slice(0, 29) + "…" : pin.p.name;
    const x = pin.x + pin.r + 5, w = c.measureText(name).width;
    if (boxes.some((b) => x < b.x + b.w + 8 && x + w + 8 > b.x && Math.abs(pin.y - b.y) < 16)) continue;
    boxes.push({ x, y: pin.y, w });
    c.lineWidth = 3.5;
    c.strokeStyle = night ? "#12061ff0" : "#fffffff0";
    c.strokeText(name, x, pin.y);
    c.fillStyle = night ? "#fff4fb" : "#1b0b33";
    c.fillText(name, x, pin.y);
  }
  return fading;
}

function drawScale() {
  const metres = 90 / cam.s;
  const order = 10 ** Math.floor(Math.log10(metres));
  const d = (metres / order >= 5 ? 5 : metres / order >= 2 ? 2 : 1) * order;
  const el = $("scale");
  el.querySelector("i").style.width = Math.round(d * cam.s) + "px";
  el.lastElementChild.textContent = d >= 1000 ? d / 1000 + " km" : d + " m";
}

/* ---------- kare döngüsü ---------- */
function frame(time) {
  cancelAnimationFrame(raf);
  clearTimeout(fallback);
  raf = 0;
  if (!masks.length || !W) return;
  const elapsed = Math.min(1000, Math.max(1, time - lastTime || 16));
  const dt = Math.min(48, elapsed);
  lastTime = time;
  let moving = false;
  const { cx, cy } = center();

  if (flyAnim) {
    const a = flyAnim;
    a.t = Math.min(1, a.t + elapsed / a.dur);
    const e = a.t < 0.5 ? 4 * a.t ** 3 : 1 - (-2 * a.t + 2) ** 3 / 2;
    cam.s = a.fs * (a.s / a.fs) ** e;
    cam.x = a.fx + (a.x - a.fx) * e;
    cam.y = a.fy + (a.y - a.fy) * e;
    if (a.t >= 1) flyAnim = null; else moving = true;
  } else if (zoomAnim) {
    const a = zoomAnim;
    const step = 1 - Math.exp(-elapsed / 70);
    cam.s *= (a.s / cam.s) ** step;
    if (Math.abs(Math.log(a.s / cam.s)) < 0.004) { cam.s = a.s; zoomAnim = null; } else moving = true;
    cam.x = a.wx - (a.ax - cx) / cam.s;
    cam.y = a.wy + (a.ay - cy) / cam.s;
  } else if (inertia) {
    const decay = Math.exp(-dt / 160);
    cam.x -= inertia.vx * dt / cam.s;
    cam.y += inertia.vy * dt / cam.s;
    inertia.vx *= decay; inertia.vy *= decay;
    if (Math.hypot(inertia.vx, inertia.vy) < 0.02) inertia = null; else moving = true;
  }
  limit();
  drawTiles();
  if (layoutPins(elapsed)) moving = true;
  if (drawPins(elapsed)) moving = true;
  drawScale();
  pump();
  trimCache();
  if (moving) invalidate(); else scheduleList();
}

function resize() {
  const first = !W;
  W = viewport.clientWidth; H = viewport.clientHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  pinCanvas.width = canvas.width;
  pinCanvas.height = canvas.height;
  const whole = fit(BOUNDS);
  minScale = whole.s * 0.7;
  maxScale = clamp(4 / dpr, 1.5, 4);                        // en yakın düzeyin en çok 2 katı
  if (first) Object.assign(cam, whole);
  invalidate();
}

/* ---------- filtre ve liste ---------- */
function applyFilters() {
  const terms = fold(state.query).trim().split(/\s+/).filter(Boolean);
  matched = places.filter((p) =>
    (!state.savedOnly || saved.has(p.key)) &&
    (state.cat >= 0 ? p.c === state.cat : (state.savedOnly || settings.unnamed || !p.unnamed) && (!state.groups.size || state.groups.has(p.g))) &&
    terms.every((t) => p.search.includes(t)));
  state.limit = 60;
  buildTree();
  renderList(true);
  invalidate();
}
function scheduleList() {
  clearTimeout(listTimer);
  listTimer = setTimeout(() => renderList(false), 180);
}
function renderList(resetScroll) {
  const term = fold(state.query).trim();
  for (const p of matched) {
    p.d = Math.hypot(p.x - cam.x, p.y - cam.y);
    p.rank = !term || p.nameFold === term ? 0 : p.nameFold.startsWith(term) ? 1 : p.nameFold.includes(term) ? 2 : 3;
  }
  const sorted = [...matched].sort((a, b) => a.rank - b.rank || a.d - b.d);
  const list = $("results");
  const frag = document.createDocumentFragment();
  for (const p of sorted.slice(0, state.limit)) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.key = p.key;
    if (p === selected) b.setAttribute("aria-current", "true");
    const dot = document.createElement("i");
    dot.style.setProperty("--c", p.color);
    const text = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = (saved.has(p.key) ? "★ " : "") + p.name;
    const sub = document.createElement("small");
    sub.textContent = [cats[p.c].tr, p.area].filter(Boolean).join(" · ");
    text.append(name, sub);
    const dist = document.createElement("em");
    dist.textContent = p.d >= 1000 ? (p.d / 1000).toFixed(1).replace(".", ",") + " km" : Math.round(p.d / 10) * 10 + " m";
    b.append(dot, text, dist);
    li.append(b);
    frag.append(li);
  }
  if (sorted.length > state.limit) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "more";
    b.dataset.more = "1";
    b.textContent = "Daha fazla göster";
    li.append(b);
    frag.append(li);
  }
  const scroll = list.scrollTop;
  list.replaceChildren(frag);
  list.scrollTop = resetScroll ? 0 : scroll;
  $("count").textContent = places.length ? matched.length.toLocaleString("tr-TR") + " konum" : "";
  $("saved-count").textContent = saved.size ? "(" + saved.size + ")" : "";
  const notice = $("notice");
  notice.hidden = matched.length > 0;
  if (!places.length) notice.textContent = "Konumlar yükleniyor…";
  else if (state.savedOnly && !saved.size) notice.textContent = "Henüz yer imin yok. Bir konuma tıkla, sonra “Yer imi ekle”ye bas.";
  else notice.textContent = "Eşleşen konum yok. Filtreleri temizlemeyi dene.";
}

/* ---------- seçim ve ayrıntı ---------- */
function select(p, fly) {
  selected = p || null;
  const detail = $("detail");
  detail.hidden = !p;
  if (p) {
    $("detail-type").textContent = cats[p.c].tr;
    $("detail-type").style.setProperty("--c", p.color);
    $("detail-title").textContent = p.name;
    $("detail-area").textContent = p.area || "Leonida";
    const facts = [];
    if (p.real) facts.push(["Gerçek hayattaki karşılığı", p.real]);
    if (p.note) facts.push(["Not", p.note]);
    facts.push(["Oyun koordinatı", "x " + p.x + " · y " + p.y]);
    facts.push(["Veri kaynağı", SOURCES[p.src]]);
    const dl = $("detail-facts");
    dl.replaceChildren(...facts.flatMap(([k, v]) => {
      const dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = k; dd.textContent = v;
      return [dt, dd];
    }));
    syncBookmark();
    history.replaceState(null, "", "#yer=" + encodeURIComponent(p.key));
    if (fly) {
      if (mobile()) setPanel(false);
      flyTo(p.x, p.y, Math.max(cam.s, Math.min(1, maxScale)));
    }
  } else if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  for (const b of $("results").querySelectorAll("button[data-key]")) {
    if (p && b.dataset.key === p.key) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
  }
  invalidate();
}
function syncBookmark() {
  const on = selected && saved.has(selected.key);
  $("bookmark").textContent = on ? "★ Yer imlerinde" : "☆ Yer imi ekle";
  $("bookmark").setAttribute("aria-pressed", String(!!on));
}
function pinAt(x, y) {
  let best = null, bestD = Infinity;
  for (const pin of pins) {
    const d = Math.hypot(pin.x - x, pin.y - y) - pin.r;
    if (d < 8 && d < bestD) { best = pin; bestD = d; }
  }
  return best;
}
function tap(x, y) {
  const pin = pinAt(x, y);
  if (!pin) return select(null);
  if (pin.n === 1) return select(pin.p, false);
  const { cx, cy } = center();
  flyTo(cam.x + (pin.x - cx) / cam.s, cam.y - (pin.y - cy) / cam.s, cam.s * 2.6);
}
function setPanel(open) {
  panel.classList.toggle("closed", !open);
  $("panel-toggle").setAttribute("aria-expanded", String(open));
  invalidate();
}

/* ---------- girdi ---------- */
function local(event) {
  const rect = viewport.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
viewport.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  stopMotion();
  moved = pointers.size > 0;
  const p = local(event);
  pointers.set(event.pointerId, { ...p, sx: p.x, sy: p.y });
  trail = [{ t: performance.now(), x: p.x, y: p.y }];
  viewport.setPointerCapture(event.pointerId);
});
viewport.addEventListener("pointermove", (event) => {
  const prev = pointers.get(event.pointerId);
  const next = local(event);
  if (!prev) {
    if (event.pointerType === "mouse") {
      viewport.classList.toggle("pointing", !!pinAt(next.x, next.y));
      const c = center();
      const wx = cam.x + (next.x - c.cx) / cam.s, wy = cam.y - (next.y - c.cy) / cam.s, zone = regionAt(wx, wy);
      $("coords").textContent = (zone ? zone + " · " : "") + "x " + Math.round(cam.x + (next.x - c.cx) / cam.s) + " · y " + Math.round(cam.y - (next.y - c.cy) / cam.s);
    }
    return;
  }
  const { cx, cy } = center();
  if (pointers.size === 1) {
    if (!moved && Math.hypot(next.x - prev.sx, next.y - prev.sy) > 5) moved = true;
    if (moved) {
      viewport.classList.add("dragging");
      const dx = next.x - prev.x, dy = next.y - prev.y;
      cam.x -= dx / cam.s; cam.y += dy / cam.s;
      const now = performance.now();
      trail.push({ t: now, x: next.x, y: next.y });
      while (trail.length > 2 && now - trail[0].t > 120) trail.shift();
      invalidate();
    }
  } else if (pointers.size === 2) {
    const other = [...pointers].find(([id]) => id !== event.pointerId)[1];
    const before = Math.hypot(prev.x - other.x, prev.y - other.y);
    const after = Math.hypot(next.x - other.x, next.y - other.y);
    const mx0 = (prev.x + other.x) / 2, my0 = (prev.y + other.y) / 2;
    const mx1 = (next.x + other.x) / 2, my1 = (next.y + other.y) / 2;
    if (before > 8 && after > 8) {
      const wx = cam.x + (mx0 - cx) / cam.s, wy = cam.y - (my0 - cy) / cam.s;
      cam.s = clamp(cam.s * after / before, minScale, maxScale);
      cam.x = wx - (mx1 - cx) / cam.s;
      cam.y = wy + (my1 - cy) / cam.s;
      invalidate();
    }
  }
  prev.x = next.x; prev.y = next.y;
});
function release(event) {
  if (!pointers.delete(event.pointerId)) return;
  if (pointers.size) return;
  viewport.classList.remove("dragging");
  if (event.type !== "pointerup") return;
  if (!moved) {
    const p = local(event);
    tap(p.x, p.y);
  } else if (trail.length > 1) {
    // Son 120 ms'deki ortalama hız; bırakmadan önce durulduysa atalet yok.
    const first = trail[0], last = trail[trail.length - 1], now = performance.now();
    const dt = Math.max(60, last.t - first.t);
    let vx = (last.x - first.x) / dt, vy = (last.y - first.y) / dt;
    const speed = Math.hypot(vx, vy);
    if (now - last.t < 60 && speed > 0.2) {
      const cap = Math.min(1, 1.5 / speed);
      inertia = { vx: vx * cap, vy: vy * cap };
      invalidate();
    }
  }
}
viewport.addEventListener("pointerup", release);
viewport.addEventListener("pointercancel", release);
viewport.addEventListener("wheel", (event) => {
  event.preventDefault();
  const p = local(event);
  const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? H : 1;
  const delta = clamp(event.deltaY * unit, -240, 240);
  zoomBy(Math.exp(-delta * (event.ctrlKey ? 0.012 : 0.0028)), p.x, p.y);
}, { passive: false });
viewport.addEventListener("dblclick", (event) => {
  const p = local(event);
  zoomBy(2, p.x, p.y);
});
viewport.addEventListener("keydown", (event) => {
  const step = 120 / cam.s;
  const keys = {
    ArrowLeft: () => flyTo(cam.x - step, cam.y, cam.s), ArrowRight: () => flyTo(cam.x + step, cam.y, cam.s),
    ArrowUp: () => flyTo(cam.x, cam.y + step, cam.s), ArrowDown: () => flyTo(cam.x, cam.y - step, cam.s),
    "+": () => zoomBy(1.6), "=": () => zoomBy(1.6), "-": () => zoomBy(1 / 1.6),
  };
  if (!keys[event.key]) return;
  event.preventDefault();
  keys[event.key]();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("settings").hidden) { openSettings(false); return; }
  if (event.key === "Escape" && selected && !$("credits").open) select(null);
});

$("vice").addEventListener("click", () => { const v = fit(VICE); flyTo(v.x, v.y, v.s); });
$("reset").addEventListener("click", () => { const v = fit(BOUNDS); flyTo(v.x, v.y, v.s); });
$("zoom-in").addEventListener("click", () => zoomBy(1.8));
$("zoom-out").addEventListener("click", () => zoomBy(1 / 1.8));
$("panel-toggle").addEventListener("click", (event) => { event.stopPropagation(); setPanel(panel.classList.contains("closed")); });
panel.querySelector(".brand").addEventListener("click", () => { if (mobile()) setPanel(panel.classList.contains("closed")); });
function setTheme(isNight) {
  night = isNight;
  document.body.classList.toggle("day", !night);
  $("theme").setAttribute("aria-pressed", String(night));
  if (!$("settings").hidden) syncSettings();
  $("theme").title = night ? "Gündüz haritasına geç" : "Gece haritasına geç";
  try { localStorage.setItem(THEME_KEY, night ? "gece" : "gunduz"); } catch { /* saklanamazsa sorun değil */ }
  invalidate();
}
$("theme").addEventListener("click", () => setTheme(!night));
function syncSettings() {
  for (const input of $("settings").querySelectorAll("input")) {
    input.checked = input.dataset.set === "night" ? night : settings[input.dataset.set];
  }
}
function openSettings(open) {
  $("settings").hidden = !open;
  $("layers").setAttribute("aria-expanded", String(open));
  if (open) syncSettings();
}
$("layers").addEventListener("click", () => openSettings($("settings").hidden));
$("settings").addEventListener("change", (event) => {
  const key = event.target.dataset.set;
  if (key === "night") { setTheme(event.target.checked); return; }
  settings[key] = event.target.checked;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* saklanamazsa sorun değil */ }
  if (key === "unnamed") applyFilters(); else invalidate();
});
viewport.addEventListener("pointerdown", () => openSettings(false));
$("open-credits").addEventListener("click", () => $("credits").showModal());
$("close-detail").addEventListener("click", () => select(null));

let queryTimer = 0;
$("query").addEventListener("input", (event) => {
  state.query = event.target.value;
  clearTimeout(queryTimer);
  queryTimer = setTimeout(applyFilters, 90);
});
$("groups").addEventListener("click", (event) => {
  const b = event.target.closest("button");
  if (!b) return;
  const g = +b.dataset.group;
  if (state.groups.has(g)) state.groups.delete(g); else state.groups.add(g);
  state.cat = -1;
  $("category").value = "-1";
  for (const chip of $("groups").children) chip.setAttribute("aria-pressed", String(state.groups.has(+chip.dataset.group)));
  applyFilters();
});
$("category").addEventListener("change", (event) => {
  state.cat = +event.target.value;
  if (state.cat >= 0) {
    state.groups.clear();
    for (const chip of $("groups").children) chip.setAttribute("aria-pressed", "false");
  }
  applyFilters();
});
for (const [id, on] of [["tab-all", false], ["tab-saved", true]]) {
  $(id).addEventListener("click", () => {
    state.savedOnly = on;
    $("tab-all").setAttribute("aria-selected", String(!on));
    $("tab-saved").setAttribute("aria-selected", String(on));
    applyFilters();
  });
}
$("results").addEventListener("click", (event) => {
  const b = event.target.closest("button");
  if (!b) return;
  if (b.dataset.more) { state.limit += 60; return renderList(false); }
  select(byKey.get(b.dataset.key), true);
});
$("bookmark").addEventListener("click", () => {
  if (!selected) return;
  if (saved.has(selected.key)) saved.delete(selected.key); else saved.add(selected.key);
  storeSaved();
  syncBookmark();
  if (state.savedOnly) applyFilters(); else renderList(false);
  invalidate();
});
$("share").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    toast("Bağlantı kopyalandı.");
  } catch { toast("Bağlantı adres çubuğunda hazır."); }
});
window.addEventListener("storage", (event) => {
  if (event.key !== SAVED_KEY) return;
  saved = loadSaved();
  syncBookmark();
  applyFilters();
});

/* ---------- başlangıç ---------- */
function decodeMask(text) {
  const raw = atob(text), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
async function start() {
  setPanel(!mobile());
  let data;
  try {
    const response = await fetch("data/atlas.json?v=" + VERSION);
    if (!response.ok) throw new Error(response.status);
    data = await response.json();
  } catch {
    $("notice").textContent = "Harita verisi yüklenemedi. Sayfayı yenilemeyi dene.";
    return;
  }
  masks = Array.from({ length: MAX_Z + 1 }, (_, z) => decodeMask(data.tiles[z]));
  groups = data.groups.map(([en, tr], i) => ({ en, tr, color: GROUP_COLORS[i] }));
  cats = data.categories.map(([slug, tr, en, group, count]) => ({ slug, tr, en, group, count }));
  places = data.items.map(([key, name, c, x, y, area, note, real, src]) => {
    const cat = cats[c], unnamed = name === "Unnamed building";
    const shown = unnamed ? "Adsız bina" : name;
    return {
      key, name: shown, c, g: cat.group, x, y, area, note, real, src, unnamed, color: groups[cat.group].color,
      nameFold: fold(shown), search: fold([shown, name, cat.tr, cat.en, groups[cat.group].tr, area, real].join(" ")),
    };
  });
  byKey = new Map(places.map((p) => [p.key, p]));
  for (const key of saved) if (!byKey.has(key)) saved.delete(key);
  $("data-date").textContent = data.updated;

  $("groups").replaceChildren(...groups.map((g, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.group = i;
    b.setAttribute("aria-pressed", "false");
    b.style.setProperty("--c", g.color);
    b.append(document.createElement("i"), g.tr);
    return b;
  }));
  const selectEl = $("category");
  selectEl.replaceChildren(new Option("Tüm kategoriler", "-1"));
  groups.forEach((g, gi) => {
    const og = document.createElement("optgroup");
    og.label = g.tr;
    cats.map((c, i) => [c, i]).filter(([c]) => c.group === gi).sort((a, b) => a[0].tr.localeCompare(b[0].tr, "tr"))
      .forEach(([c, i]) => og.append(new Option(c.tr + " (" + c.count.toLocaleString("tr-TR") + ")", i)));
    selectEl.append(og);
  });

  let theme = "gece";
  try { theme = localStorage.getItem(THEME_KEY) || "gece"; } catch { /* varsayılan gece */ }
  setTheme(theme !== "gunduz");
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    for (const key of Object.keys(settings)) if (typeof stored[key] === "boolean") settings[key] = stored[key];
  } catch { /* varsayılan ayarlar */ }
  loadRegions();
  new ResizeObserver(resize).observe(viewport);
  resize();
  setTimeout(() => document.body.classList.add("ready"), 650);
  applyFilters();
  const key = decodeURIComponent((location.hash.match(/^#yer=(.+)$/) || [])[1] || "");
  if (key && byKey.has(key)) {
    const p = byKey.get(key);
    select(p, false);
    flyTo(p.x, p.y, 1, true);
  }
  window.atlas = { cam, stats, tiles, flyTo, get matched() { return matched.length; }, get pins() { return pins; } };
}
start();
