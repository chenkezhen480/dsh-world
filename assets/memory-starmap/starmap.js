
(function () {
'use strict';

/* ===== 基础工具 ===== */
var TAU = Math.PI * 2;
function $(s) { return document.querySelector(s); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smooth(t) { return t * t * (3 - 2 * t); }
function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
var rnd = mulberry32(20261207);
function rr(a, b) { return a + rnd() * (b - a); }
function rand(a, b) { return a + Math.random() * (b - a); }
function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }
function shuffle(arr) { var a = arr.slice(); for (var i = a.length - 1; i > 0; i--) { var j = (Math.random() * (i + 1)) | 0; var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function hexRgb(hex) { var n = parseInt(hex.slice(1), 16); return (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255); }
function trunc(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/* ===== 配色与发光贴图 ===== */
var C = {
  core: '#cfe6ff', core2: '#6fc8ff', memory: '#ffb85c', memory2: '#ff8f5a', diary: '#7fdcff', wiki: '#8ff0d8',
  note: '#b9a2ff', note2: '#d4c2ff', tool: '#ffa24d', ok: '#6dffb0', fail: '#ff5d6c',
  eeg: '#cfc4ff', think: '#c4aeff', white: '#ffffff'
};
var FONT = '"Inter","PingFang SC","HarmonyOS Sans SC","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",system-ui,sans-serif';
var sprites = {};
function makeSprite(hex, hot) {
  var size = 128, c = document.createElement('canvas'), g, gr, h = size / 2, rgb = hexRgb(hex);
  c.width = c.height = size;
  g = c.getContext('2d');
  gr = g.createRadialGradient(h, h, 0, h, h, h);
  gr.addColorStop(0, hot ? 'rgba(255,255,255,1)' : 'rgba(' + rgb + ',1)');
  gr.addColorStop(0.14, 'rgba(' + rgb + ',0.85)');
  gr.addColorStop(0.38, 'rgba(' + rgb + ',0.26)');
  gr.addColorStop(1, 'rgba(' + rgb + ',0)');
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return c;
}
Object.keys(C).forEach(function (k) { sprites[k] = makeSprite(C[k], k === 'white'); });

/* ===== 三层球壳：内核 / 中层（日记·wiki + 工具卫星带） / 外环（笔记） ===== */
var CAM = 4.4;
var shells = {
  inner:  { key: 'inner',  r: 0.46, spin: 0.0, tilt: 0.42,  v: 0.11,  color: C.memory, rgb: hexRgb(C.memory), visible: true },
  middle: { key: 'middle', r: 0.74, spin: 1.3, tilt: -0.24, v: -0.05, color: C.diary,  rgb: hexRgb(C.diary),  visible: true },
  outer:  { key: 'outer',  r: 1.0,  spin: 2.1, tilt: 0.14,  v: 0.024, color: C.note,   rgb: hexRgb(C.note),   visible: true },
  /* 工具卫星：不再单独算一层，而是绕着中层球壳的一条倾斜卫星带 */
  tools:  { key: 'tools',  r: 0.8,  spin: 0.4, tilt: -0.5,  v: 0.07,  color: C.tool,   rgb: hexRgb(C.tool),   visible: true },
  /* 星野：三层之外散落的记忆，一个缓缓自转的螺旋盘；r 只是占位，每个节点有自己的半径 */
  field:  { key: 'field',  r: 1.0,  spin: 0.0, tilt: 0.26,  v: 0.03,  color: '#8fb4ff', rgb: hexRgb('#8fb4ff'), visible: true }
};

/* ===== 运行时状态 ===== */
var S = { mode: 'idle', think: 0, thinkTarget: 0, thought: '', auto: true, spin: true, labels: false,
  level: 0, look: 0, attn: 0, attnTarget: 0, charBg: true, emph: { inner: 1, middle: 1, outer: 1, tools: 1, field: 1 } };
var view = { yaw: 0.6, pitch: 0.3, zoom: 1, zt: 0, vy: 0, vp: 0, drift: 0.035 };
/* ===== 分层隔离：停在哪一层就只看那一层 =====
   切层时离开的那一层向外膨胀、像被穿过镜头一样淡出；进入的那一层从中心长大 —— 往里切是钻入，往外切是退出来 */
var ISO_DUR = 1.0;
var iso = { t0: -1, dur: ISO_DUR, lv: 0, from: {}, to: {}, fromR: {}, toR: {},
  cur: { inner: 1, middle: 1, outer: 1, tools: 1, field: 1 },
  curR: { inner: 1, middle: 1, outer: 1, tools: 1, field: 1 } };
var zoomTw = { t0: -1, dur: ISO_DUR, from: 1, to: 1 };
/* 层级归属：外环 = 笔记(1)，中层 = 日记 / wiki + 工具卫星(2)，内核 = 人设与归档条(3)；星野只在全景(0) */
var LVL_OF = { inner: 3, middle: 2, tools: 2, outer: 1, field: 0 };
/* 亮度目标：全景时全亮，否则只有当前层（工具卫星跟着中层一起亮） */
function isoTargets(lv) {
  var out = {}, k;
  for (k in shells) out[k] = (lv === 0 || LVL_OF[k] === lv) ? 1 : 0;
  return out;
}
/* 由内到外的深度：内核 0 < 中层 / 工具卫星带 1 < 外环 2 < 星野 3；层级停在哪一档：全景 3、外环 2、中层 1、内核 0 */
var DEPTH = { inner: 0, middle: 1, tools: 1, outer: 2, field: 3 };
var LV_DEPTH = [3, 2, 1, 0];
function startIso(lv) {
  var tg = isoTargets(lv), k, was = LV_DEPTH[iso.lv], now = LV_DEPTH[lv];
  iso.lv = lv;
  for (k in shells) {
    iso.from[k] = iso.cur[k]; iso.fromR[k] = iso.curR[k]; iso.to[k] = tg[k];
    if (tg[k] > 0.5) {
      /* 进入：比原来那一层更深 → 从中心长大；更浅 → 从镜头外收回来（不能反过来，否则内层会跑到外环外面去） */
      if (iso.from[k] < 0.5) iso.fromR[k] = DEPTH[k] < was ? 0.55 : 2;
      iso.toR[k] = 1;
    } else if (iso.from[k] > 0.5) {
      /* 离开：钻进去时向外膨胀、穿过镜头；退出来时缩回中心 */
      iso.toR[k] = now < was ? 2 : 0.55;
    } else {
      iso.toR[k] = iso.fromR[k];
    }
  }
  iso.t0 = T;
}
function stepIso() {
  var p, e, k;
  if (iso.t0 < 0) return;
  /* 先加速后减速：钻进去是一段过程，不是一下跳过去 */
  p = clamp((T - iso.t0) / iso.dur, 0, 1); e = p * p * (3 - 2 * p);
  for (k in shells) { iso.cur[k] = lerp(iso.from[k], iso.to[k], e); iso.curR[k] = lerp(iso.fromR[k], iso.toR[k], e); }
  if (p >= 1) iso.t0 = -1;
}
/* 这一层现在画不画：被面板关掉，或被分层隔离藏起来 */
function shown(s) { return !!s && s.visible && iso.cur[s.key] > 0.01; }
/* 这一层是不是当前层（全景时所有层都算当前层） */
function isCurrent(s) { return S.level === 0 || (!!s && LVL_OF[s.key] === S.level); }
/* 分层隔离下的可视半径 */
function radiusOf(s) { var m = iso.curR[s.key]; return s.r * (m === undefined ? 1 : m); }
function isoScale(s) { var m = s && iso.curR[s.key]; return m === undefined ? 1 : m; }
var tour = { on: false, t: 0 };
var nodes = [], links = [], byId = {};
var POOL_MAX = 800, pool = [], poolSeq = 0, pulseIdx = new Int16Array(64), pulseN = 0;
var PT_BEAM = 1, PT_BURST = 2, PT_FLY = 3, PT_RIPPLE = 4, PT_PULSE = 5;
var calls = {};
var selected = null, hover = null, drag = null, pointers = {}, pinch = null, overviewOpen = false;
var T = 0, W = 0, H = 0, DPR = 1, cx = 0, cy0 = 0, fov = 1, baseFov = 1, cY = 1, sY = 0, cP = 1, sP = 0, padL = 0, padR = 0;
var waveAcc = 0, beatAcc = 0, eegAcc = 0;
var core = { id: 'persona', layer: 'persona', color: C.core, flash: 0, sx: 0, sy: 0, z: 0, k: 1, size: 0.13, data: null, links: [], shell: { visible: true, key: 'inner' } };
byId[core.id] = core;

/* ===== 节点与连线 ===== */
function shellOf(layer) {
  return layer === 'memory' ? shells.inner : layer === 'note' ? shells.outer : layer === 'tool' ? shells.tools : shells.middle;
}
function addNode(layer, data, o) {
  var shell = o.field ? shells.field : shellOf(layer);
  var n = {
    id: data.id || (layer + '-' + Math.random().toString(36).slice(2, 7)), layer: layer, shell: shell, r: o.r || shell.r, field: !!o.field,
    ux: o.ux, uy: o.uy, uz: o.uz, size: o.size, color: o.color, rgb: hexRgb(o.color), sprite: o.sprite,
    phase: rnd() * TAU, ph: Math.atan2(o.uz, o.ux), tw: rr(0.7, 2.2), flash: 0, links: [], data: data, sx: 0, sy: 0, z: 0, k: 1, wx: 0, wy: 0, wz: 0, ready: false, tier: rnd() < 0.12 ? 1 : rnd() < 0.42 ? 2 : 3, reveal: 0
  };
  nodes.push(n); byId[n.id] = n;
  return n;
}
function addLink(a, b, kind) {
  var i, L;
  if (!a || !b || a === b) return null; // real worlds may have a diary or note but no archived chats yet
  for (i = 0; i < a.links.length; i++) if (a.links[i].a === b || a.links[i].b === b) return a.links[i];
  L = { a: a, b: b, kind: kind, r: (a.r + b.r) / 2, flash: 0, color: kind === 'cross' ? b.color : a.color, cx: 0, cy: 0 };
  links.push(L); a.links.push(L); b.links.push(L);
  return L;
}
function linkNearest(n, list, k, kind) {
  var c = list.filter(function (b) { return b !== n; }).map(function (b) { return { b: b, d: n.ux * b.ux + n.uy * b.uy + n.uz * b.uz }; })
    .sort(function (x, y) { return y.d - x.d; }).slice(0, k);
  c.forEach(function (o) { addLink(n, o.b, kind); });
}
function linkLayer(list, k, kind) { list.forEach(function (a) { linkNearest(a, list, k, kind || 'same'); }); }
function removeNode(n) {
  nodes.splice(nodes.indexOf(n), 1); delete byId[n.id];
  links = links.filter(function (L) { return L.a !== n && L.b !== n; });
  nodes.forEach(function (m) { m.links = m.links.filter(function (L) { return L.a !== n && L.b !== n; }); });
  if (selected === n) select(null);
  if (hover === n) hover = null;
}
function fib(n, jitter) {
  var pts = [], ga = Math.PI * (3 - Math.sqrt(5)), i, y, rad, th, ph, a;
  for (i = 0; i < n; i++) {
    y = 1 - (i + 0.5) * 2 / n; rad = Math.sqrt(Math.max(0, 1 - y * y)); th = ga * i;
    ph = Math.acos(clamp(y, -1, 1)) + (rnd() - 0.5) * jitter; a = th + (rnd() - 0.5) * jitter * 2;
    pts.push([Math.sin(ph) * Math.cos(a), Math.cos(ph), Math.sin(ph) * Math.sin(a)]);
  }
  return pts;
}
function placeOnSphere(list, jitter, make) {
  var pts = fib(list.length, jitter);
  list.forEach(function (item, i) { make(item, pts[i], i); });
}
/* 星野布局：两条旋臂 + 一圈晕，越远越稀疏；返回单位向量与半径 */
function placeField(list, make) {
  list.forEach(function (item, i) {
    var halo = rnd() < 0.42, arm = (i % 2) * Math.PI;
    var rho = 1.35 + Math.pow(rnd(), 0.85) * 1.5;
    var th = arm + rho * 1.35 + (rnd() - 0.5) * 1.7;
    var y = halo ? (rnd() * 2 - 1) * 1.4 : (rnd() - 0.5) * 0.7 * (1.15 - rho / 3.2);
    var r = Math.sqrt(rho * rho + y * y);
    make(item, [Math.cos(th) * rho / r, y / r, Math.sin(th) * rho / r], r);
  });
}
function randomUnit() {
  var y = Math.random() * 2 - 1, a = Math.random() * TAU, rad = Math.sqrt(1 - y * y);
  return [rad * Math.cos(a), y, rad * Math.sin(a)];
}
function clearAll() {
  var i;
  nodes = []; links = []; byId = {}; calls = {};
  for (i = 0; i < POOL_MAX; i++) pool[i].alive = false;
  pulseN = 0;
  selected = null; hover = null; hideCard();
  byId[core.id] = core;
  S.mode = 'idle'; S.thinkTarget = 0; S.thought = '';
  setMode('idle');
}
function build(data) {
  var mem = data.memory || [], dz = data.diary || [], wz = data.wiki || [], notes = data.notes || [], tools = data.tools || [];
  var midList = [], fieldList = [], i, j, lat, a0, span, mid, cl, n, strips, mids, notesN, fieldN, coreStrips;
  clearAll();
  core.data = data.persona || { name: 'Agent', role: '', summary: '', traits: [] };
  core.links = [];
  /* 内层：随机分布的总记忆归档条；一半留在内核，另一半散落到星野 */
  for (i = 0; i < mem.length; i++) {
    if (i % 2 === 1) { fieldList.push({ layer: 'memory', d: mem[i] }); continue; }
    lat = rr(-1.12, 1.12); a0 = rr(0, TAU); span = rr(0.75, 2.2); mid = a0 + span / 2; cl = Math.cos(lat);
    n = addNode('memory', mem[i], {
      ux: cl * Math.cos(mid), uy: Math.sin(lat), uz: cl * Math.sin(mid),
      color: i % 3 === 0 ? C.memory2 : C.memory, sprite: sprites.memory, size: 0.02
    });
    n.strip = { lat: lat, a0: a0, span: span, thick: rr(0.008, 0.014), N: 20, px: new Float32Array(21), py: new Float32Array(21), pz: new Float32Array(21), pk: new Float32Array(21), acc: new Float32Array(21) };
    n.weight = rr(0.4, 1);
  }
  /* 中层：日记与 wiki 交错；每三条里有一条散落到星野 */
  for (j = 0; j < Math.max(dz.length, wz.length); j++) {
    if (j < dz.length) midList.push({ layer: 'diary', d: dz[j] });
    if (j < wz.length) midList.push({ layer: 'wiki', d: wz[j] });
  }
  /* 每两条里留一条在中层：日记与 wiki 交替着留下，中层两类都有（其余散落到星野） */
  midList = midList.filter(function (item, k) { if (k % 4 === 1 || k % 4 === 2) { fieldList.push(item); return false; } return true; });
  placeOnSphere(midList, 0.42, function (item, u) {
    var wiki = item.layer === 'wiki';
    return addNode(item.layer, item.d, { ux: u[0], uy: u[1], uz: u[2], color: wiki ? C.wiki : C.diary, sprite: wiki ? sprites.wiki : sprites.diary, size: wiki ? rr(0.026, 0.034) : rr(0.02, 0.027) });
  });
  /* 外环：笔记；一半散落到星野 */
  notes.forEach(function (d, idx) { if (idx % 5 < 3) fieldList.push({ layer: 'note', d: d }); });
  placeOnSphere(notes.filter(function (d, idx) { return idx % 5 >= 3; }), 0.5, function (d, u, idx) {
    var alt = idx % 4 === 0;
    return addNode('note', d, { ux: u[0], uy: u[1], uz: u[2], color: alt ? C.note2 : C.note, sprite: alt ? sprites.note2 : sprites.note, size: rr(0.016, 0.024) });
  });
  /* 星野：散落在三层之外的整片宇宙里 —— 一个缓缓自转的螺旋盘，外加一圈晕 */
  placeField(fieldList, function (item, u, r) {
    var fm = item.layer === 'memory', wiki = item.layer === 'wiki', note = item.layer === 'note';
    var n = addNode(item.layer, item.d, {
      field: true, r: r, ux: u[0], uy: u[1], uz: u[2],
      color: fm ? C.memory : wiki ? C.wiki : note ? (rnd() < 0.3 ? C.note2 : C.note) : C.diary,
      sprite: fm ? sprites.memory : wiki ? sprites.wiki : note ? sprites.note : sprites.diary,
      size: fm ? 0.026 : wiki ? rr(0.03, 0.04) : note ? rr(0.022, 0.032) : rr(0.026, 0.036)
    });
    if (fm) {
      n.strip = { lat: Math.asin(clamp(u[1], -1, 1)), a0: Math.atan2(u[2], u[0]) - 0.26 / r, span: 0.52 / r, thick: rr(0.012, 0.018), N: 16, px: new Float32Array(17), py: new Float32Array(17), pz: new Float32Array(17), pk: new Float32Array(17), acc: new Float32Array(17) };
      n.weight = rr(0.4, 1);
    }
    n.tier = rnd() < 0.2 ? 1 : rnd() < 0.5 ? 2 : 3;
    return n;
  });
  /* 中层的工具卫星带：均匀排在绕中层球壳的那条倾斜轨道上 */
  tools.forEach(function (d, i) {
    var a = i / Math.max(1, tools.length) * TAU;
    var t = addNode('tool', d, { ux: Math.cos(a), uy: 0, uz: Math.sin(a), color: C.tool, sprite: sprites.tool, size: 0.026 });
    t.tool = d.id; t.gi = i;
    return t;
  });
  /* 连线：层内近邻 + 跨层回链 */
  strips = nodes.filter(function (x) { return x.strip; });
  coreStrips = strips.filter(function (x) { return !x.field; });
  mids = nodes.filter(function (x) { return x.shell === shells.middle; });
  notesN = nodes.filter(function (x) { return x.layer === 'note' && !x.field; });
  linkLayer(coreStrips, 1, 'same');
  linkLayer(mids, 2, 'same');
  linkLayer(notesN, 2, 'same');
  mids.forEach(function (m) {
    var c = shuffle(strips).slice(0, 3), best = c[0], bd = -2;
    c.forEach(function (s) { var d = s.ux * m.ux + s.uy * m.uy + s.uz * m.uz; if (d > bd) { bd = d; best = s; } });
    addLink(best, m, 'cross');
  });
  notesN.forEach(function (x) {
    var c = shuffle(mids).slice(0, 5), best = c[0], bd = -2;
    c.forEach(function (m) { var d = m.ux * x.ux + m.uy * x.uy + m.uz * x.uz; if (d > bd) { bd = d; best = m; } });
    addLink(best, x, 'cross');
  });
  /* 星野：各自连到最近的同伴，并有一部分回链到核心 */
  fieldN = nodes.filter(function (x) { return x.field; });
  fieldN.forEach(function (x) {
    var pool = x.layer === 'memory' ? mids : x.layer === 'note' ? mids : coreStrips;
    linkNearest(x, fieldN, 1, 'same');
    if (rnd() < 0.4 && pool.length) addLink(pick(pool), x, 'cross');
  });
  refreshCounts();
  renderPanel();
}
function counts() {
  var c = { memory: 0, diary: 0, wiki: 0, note: 0, tool: 0, field: 0 };
  nodes.forEach(function (n) { c[n.layer]++; if (n.field) c.field++; });
  return c;
}
function refreshCounts() { renderPanel(); }
function layerOn(key) { return key === 'core' ? core.shell.visible : shells[key].visible; }
function toggleLayer(key) { if (key === 'core') core.shell.visible = !core.shell.visible; else shells[key].visible = !shells[key].visible; }
function spawnNode(layer, data) {
  var u = randomUnit(), wiki = layer === 'wiki', n;
  if (layer !== 'note' && !wiki) layer = 'diary';
  n = addNode(layer, data, {
    ux: u[0], uy: u[1], uz: u[2], size: layer === 'note' ? 0.022 : 0.027,
    color: layer === 'note' ? C.note : wiki ? C.wiki : C.diary, sprite: layer === 'note' ? sprites.note : wiki ? sprites.wiki : sprites.diary
  });
  n.tier = 1;
  linkNearest(n, nodes.filter(function (m) { return m.shell === n.shell; }), 2, 'same');
  if (layer === 'note') linkNearest(n, nodes.filter(function (m) { return m.shell === shells.middle; }), 1, 'cross');
  else linkNearest(n, nodes.filter(function (m) { return m.strip; }), 1, 'cross');
  return n;
}
function capLayer(layer, max) {
  var list = nodes.filter(function (n) { return n.layer === layer; });
  while (list.length > max) removeNode(list.shift());
}

/* ===== 3D 投影 ===== */
var P = { x: 0, y: 0, z: 0, k: 1 }, R = { x: 0, y: 0, z: 0 }, WV = [0, 0, 0];
function rotShell(s, ux, uy, uz) {
  var ca = Math.cos(s.spin), sa = Math.sin(s.spin), x1 = ux * ca + uz * sa, z1 = -ux * sa + uz * ca;
  var cb = Math.cos(s.tilt), sb = Math.sin(s.tilt);
  R.x = x1; R.y = uy * cb - z1 * sb; R.z = uy * sb + z1 * cb;
  return R;
}
function proj(x, y, z) {
  var x1 = x * cY + z * sY, z1 = -x * sY + z * cY, y2 = y * cP - z1 * sP, z2 = y * sP + z1 * cP, k = fov / (CAM - z2);
  P.x = cx + x1 * k; P.y = cy0 - y2 * k; P.z = z2; P.k = k;
  return P;
}
/* 只扩散全景的星野。保留原有旋臂角度与深度，靠近侧栏或操作条时平滑收拢，避免在边缘堆成直线。 */
var FIELD_SPREAD = 1.25, fieldBottom = 0;
function fitFieldPoint(p) {
  var dx = (p.x - cx) * FIELD_SPREAD, dy = (p.y - cy0) * FIELD_SPREAD;
  var roomX = Math.max(1, dx < 0 ? cx - padL - 20 : padR - cx - 20);
  var roomY = Math.max(1, dy < 0 ? cy0 - Math.max(40, H * 0.08) : fieldBottom - cy0);
  var reach = Math.max(Math.abs(dx) / roomX, Math.abs(dy) / roomY), ease = 1;
  if (reach > 0.6) ease = (0.6 + 0.4 * (reach - 0.6) / (reach - 0.2)) / reach;
  p.x = cx + dx * ease; p.y = cy0 + dy * ease;
  return p;
}
function silR(r) { if (r > CAM - 0.6) r = CAM - 0.6; return r * fov / Math.sqrt(CAM * CAM - r * r); }

/* ===== 递进观看：全景 → 外环 → 中层 → 内核（只有三层；星野只在全景） ===== */
var LEVELS = [
  /* 全景的取景半径 1.22 = 星野内缘，zoom 恰好是 1 */
  { key: 'all', name: '全景', r: 1.22, fill: 1.0, color: '#9fb0e6', emph: { inner: 1, middle: 1, outer: 1, tools: 1, field: 1 } },
  { key: 'outer', name: '外环 · 笔记', r: 1.0, fill: 0.95, color: C.note, emph: { inner: 0.6, middle: 0.8, outer: 1.12, tools: 0.92, field: 0.85 } },
  { key: 'middle', name: '中层 · 日记 / wiki / 工具', r: 0.8, fill: 0.9, color: C.diary, emph: { inner: 0.76, middle: 1.12, outer: 0.7, tools: 1.1, field: 0.66 } },
  { key: 'inner', name: '内核 · 人设与归档条', r: 0.46, fill: 0.88, color: C.memory, emph: { inner: 1.16, middle: 0.68, outer: 0.56, tools: 0.66, field: 0.5 } }
];
/* 安全区半径（像素）：baseFov = 可用半高 * 2 * 1.733 */
function fitR() { return baseFov / 3.466; }
function ratioAt(r, zoom) { return r * baseFov * zoom / Math.sqrt(CAM * CAM - r * r) / fitR(); }
function zoomForLevel(lv) { return LEVELS[lv].fill / ratioAt(LEVELS[lv].r, 1); }
/* 滚轮缩放时实时判定层级：放大到某层球壳足够大，就进入该层 */
function detectLevel() {
  var lv = S.level, z = view.zoom;
  var o = ratioAt(1.0, z), m = ratioAt(0.74, z), n = ratioAt(0.46, z);
  /* 进入阈值略高于退出阈值，避免在边界上来回跳 */
  if (lv < 3 && n >= 0.8) return 3;
  if (lv < 2 && m >= 0.8) return 2;
  if (lv < 1 && o >= 0.88) return 1;
  if (lv === 3 && n < 0.73) return m >= 0.8 ? 2 : (o >= 0.88 ? 1 : 0);
  if (lv === 2 && m < 0.73) return o >= 0.88 ? 1 : 0;
  if (lv === 1 && o < 0.82) return 0;
  return lv;
}
function setLevel(lv, keepTour) {
  if (!keepTour) stopTour();
  lv = clamp(lv | 0, 0, 3);
  /* 镜头与分层隔离同步：同一个 400ms 缓出过渡，不瞬切 */
  zoomTw.from = view.zoom; zoomTw.to = zoomForLevel(lv); zoomTw.t0 = T;
  view.zt = 0;
  if (S.level !== lv) { S.level = lv; syncLevelBar(); startIso(lv); hideCard(); }
}
function startTour() { tour.on = true; tour.t = 0; setLevel(0, true); updateTourBtn(); }
function stopTour() { if (!tour.on) return; tour.on = false; updateTourBtn(); }
function updateTourBtn() {
  var b = $('#btnTour');
  b.classList.toggle('on', tour.on);
  b.textContent = tour.on ? '递进导览 · 开' : '递进导览';
}
/* 柔光开关：星云 + 雾光 + 光晕 */
function setGlow(on) { Q.auto = false; Q.bloom = on ? 2 : 0; Q.nebula = on; updateGlowBtn(); }
/* 保留原背景开关与 API；关掉就回到程序生成的星云。 */
function setCharBg(on) {
  S.charBg = !!on;
  if (!S.charBg && bgVideo.readyState >= 1) bgVideo.currentTime = 0;
  updateCharBtn();
  syncVideo();
}
function updateCharBtn() {
  var b = $('#btnChar');
  if (!b) return;
  b.classList.toggle('on', S.charBg);
  b.setAttribute('aria-pressed', String(S.charBg));
  b.textContent = S.charBg ? '视频背景 · 开' : '视频背景 · 关';
}
function updateGlowBtn() {
  var b = $('#btnGlow');
  b.classList.toggle('on', Q.bloom > 0);
  b.textContent = Q.bloom > 0 ? '柔光 · 开' : '柔光 · 关';
}
/* 层级强调：只做轻微亮度变化，不压暗用户正在看的层 */
function emphOf(s) {
  /* 分层隔离是权威亮度：当前层 1、相邻层 12%、其余 0；全景时才叠加一点层级强调 */
  var i = s && s.key ? iso.cur[s.key] : 1;
  if (i === undefined) i = 1;
  if (S.level === 0 && s && s.key && S.emph[s.key] !== undefined) i *= S.emph[s.key];
  return i;
}
function worldOf(n) { rotShell(n.shell, n.ux, n.uy, n.uz); WV[0] = R.x * n.r; WV[1] = R.y * n.r; WV[2] = R.z * n.r; return WV; }
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/* ===== 画布与背景 ===== */
var cv = $('#stage'), ctx = cv.getContext('2d');
var eegCv = $('#eeg'), eegCtx = eegCv.getContext('2d');
var bg = null, nebA = null, nebB = null;
var BGM = { x: 0, y: 0 };
var videoBg = $('#videoBg'), bgVideo = $('#backgroundVideo');
var videoReady = bgVideo.readyState >= 2, reducedVideo = window.matchMedia('(prefers-reduced-motion: reduce)');
var videoCrop = { x: 0, y: 0, w: 1, h: 1 };
function hasVideoBg() { return S.charBg && videoReady && !bgVideo.error; }
function syncVideo() {
  var visible = hasVideoBg();
  if (videoBg.hidden === visible) { videoBg.hidden = !visible; resize(); }
  if (!S.charBg || document.hidden || reducedVideo.matches || bgVideo.error) {
    bgVideo.pause();
    if (reducedVideo.matches && bgVideo.readyState >= 1 && bgVideo.currentTime !== 0) bgVideo.currentTime = 0;
  } else {
    bgVideo.muted = true;
    bgVideo.play().catch(function () {});
  }
}
bgVideo.addEventListener('loadeddata', function () { videoReady = true; syncVideo(); });
function videoUnavailable() {
  videoReady = false;
  $('#btnChar').hidden = true;
  syncVideo();
}
bgVideo.addEventListener('error', videoUnavailable);
if (bgVideo.error) videoUnavailable();
reducedVideo.addEventListener('change', syncVideo);
document.addEventListener('visibilitychange', syncVideo);
/* 轮廓仍留给人物。只按视频位置估算脸部区域，不对每帧做像素回读。 */
function resizeVideoCrop() {
  var scale = Math.max(W / bgVideo.videoWidth, H / bgVideo.videoHeight);
  videoCrop.w = bgVideo.videoWidth * scale; videoCrop.h = bgVideo.videoHeight * scale;
  videoCrop.x = (W - videoCrop.w) * (W <= H ? 0.21 : 0.50);
  videoCrop.y = (H - videoCrop.h) * 0.50;
}
function overChar(x, y) {
  if (!hasVideoBg()) return false;
  var u = ((x - videoCrop.x) / videoCrop.w - 0.29) / 0.18;
  var v = ((y - videoCrop.y) / videoCrop.h - 0.42) / 0.26;
  return u * u + v * v < 1;
}
var bloomCv = document.createElement('canvas'), bloomCtx = bloomCv.getContext('2d');
var stars = [], bokeh = [], motes = [];
/* 画质：bloom 2 柔光全开 / 1 轻量 / 0 关；auto 为真时帧率太低会自动降档 */
var Q = { bloom: 2, nebula: true, motes: true, auto: true };
(function () {
  var r = mulberry32(7), i, y, a, rad, far;
  for (i = 0; i < 900; i++) {
    y = r() * 2 - 1; a = r() * TAU; rad = Math.sqrt(1 - y * y); far = 2.8 + r() * 1.0;
    stars.push({ x: rad * Math.cos(a) * far, y: y * far, z: rad * Math.sin(a) * far, s: i < 380 ? 0.5 + r() * 1.3 : 0.35 + r() * 0.7, a: i < 380 ? 0.25 + r() * 0.6 : 0.1 + r() * 0.32, p: r() * TAU, tw: 0.5 + r() * 1.5 });
  }
  /* 散景：少量大而淡的柔光圆 */
  for (i = 0; i < 26; i++) {
    y = r() * 2 - 1; a = r() * TAU; rad = Math.sqrt(1 - y * y);
    bokeh.push({ x: rad * Math.cos(a) * 3.0, y: y * 3.0, z: rad * Math.sin(a) * 3.0, r: 12 + r() * 30, a: 0.03 + r() * 0.055, p: r() * TAU, tw: 0.2 + r() * 0.5, c: r() < 0.5 ? 'eeg' : r() < 0.8 ? 'think' : 'memory' });
  }
  /* 星尘：在三层之间缓缓公转的微粒 */
  for (i = 0; i < 150; i++) {
    motes.push({ rad: 0.22 + r() * 1.02, lat: (r() * 2 - 1) * 1.25, lon: r() * TAU, v: (r() < 0.5 ? 1 : -1) * (0.02 + r() * 0.07), size: 0.006 + r() * 0.011, tw: 0.5 + r() * 1.5, ph: r() * TAU, a: 0.22 + r() * 0.4, c: r() < 0.45 ? 'eeg' : r() < 0.75 ? 'memory' : r() < 0.9 ? 'note' : 'wiki' });
  }
  /* 星野的尘埃：铺满整片宇宙，越远越稀越暗 */
  for (i = 0; i < 520; i++) {
    far = 1.25 + Math.pow(r(), 0.85) * 2.4;
    motes.push({ rad: far, lat: (r() * 2 - 1) * (r() < 0.34 ? 1.4 : 0.55), lon: r() * TAU, v: (r() < 0.5 ? 1 : -1) * (0.008 + r() * 0.03), size: 0.005 + r() * 0.011, tw: 0.4 + r() * 1.4, ph: r() * TAU, a: 0.22 + r() * 0.4, c: r() < 0.5 ? 'eeg' : r() < 0.8 ? 'note' : 'wiki' });
  }
})();
function buildBg() {
  var g, gr, i, Wp = W + 2 * BGM.x, Hp = H + 2 * BGM.y, blobs = [[0.22, 0.28, 0.42, '90,60,200', 0.10], [0.78, 0.72, 0.46, '20,120,170', 0.09], [0.7, 0.2, 0.3, '200,90,60', 0.05], [0.3, 0.8, 0.34, '40,70,190', 0.08]];
  bg = document.createElement('canvas');
  bg.width = Math.max(1, Math.round(Wp * DPR)); bg.height = Math.max(1, Math.round(Hp * DPR));
  g = bg.getContext('2d'); g.scale(DPR, DPR);
  gr = g.createRadialGradient(W * 0.5, H * 0.48, 0, W * 0.5, H * 0.48, Math.max(W, H) * 0.75);
  gr.addColorStop(0, '#1b1038'); gr.addColorStop(0.45, '#110a26'); gr.addColorStop(1, '#07040f');
  g.fillStyle = gr; g.fillRect(0, 0, Wp, Hp);
  for (i = 0; i < blobs.length; i++) {
    var b = blobs[i], r = Math.max(W, H) * b[2], x = W * b[0], y = H * b[1];
    gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(' + b[3] + ',' + b[4] + ')'); gr.addColorStop(1, 'rgba(' + b[3] + ',0)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  }
  nebA = buildNebula(11, 14, 0.06, 1.0);
  nebB = buildNebula(29, 24, 0.042, 0.62);
  g.globalCompositeOperation = 'lighter';
  g.drawImage(nebB, -W * 0.15, -H * 0.15, W * 1.3, H * 1.3);
  g.globalCompositeOperation = 'source-over';
}
/* 星云：预渲染的柔光团，逐帧只做缓慢漂移（1x 分辨率即可，本身就是糊的） */
function buildNebula(seed, count, alpha, sizeMul) {
  var c = document.createElement('canvas'), g, r = mulberry32(seed), i, x, y, rad, col, gr;
  var cols = ['120,90,255', '60,190,255', '255,150,110', '90,255,200', '255,120,220', '90,120,255'];
  var w = W * 1.3, h = H * 1.3, m = Math.max(W, H);
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  g = c.getContext('2d');
  for (i = 0; i < count; i++) {
    x = r() * w; y = r() * h; rad = (0.1 + r() * 0.28) * m * sizeMul; col = cols[(r() * cols.length) | 0];
    gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(' + col + ',' + (alpha * (0.35 + r() * 0.65)).toFixed(3) + ')');
    gr.addColorStop(0.5, 'rgba(' + col + ',' + (alpha * 0.22).toFixed(3) + ')');
    gr.addColorStop(1, 'rgba(' + col + ',0)');
    g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  return c;
}
var colL = document.querySelector('.col-l'), colR = document.querySelector('.col-r'), dock = $('.dock');
function resize() {
  var lr, rr, left, right;
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  lr = colL ? colL.getBoundingClientRect() : null; rr = colR ? colR.getBoundingClientRect() : null;
  left = lr && lr.width ? lr.right + 8 : 0;
  right = rr && rr.width ? rr.left - 8 : W;
  padL = left; padR = right;
  BGM.x = Math.round(W * 0.022); BGM.y = Math.round(H * 0.024);
  cx = (left + right) / 2;
  cy0 = H / 2 - 14;
  baseFov = Math.min((right - left - 16) * 1.733, (H - 104) * 1.733);
  /* 视频开启时把星图让出眼睛：宽屏靠右，竖屏略下移。 */
  if (hasVideoBg()) {
    if (W > 860) { baseFov *= 0.75; cx = left + (right - left) * 0.72; }
    else {
      baseFov *= 0.86; cx += (right - left) * 0.09;
      if (H > W) cy0 += H * 0.15;
    }
  }
  fieldBottom = (dock ? dock.getBoundingClientRect().top : H - 80) - 22;
  if (hasVideoBg()) resizeVideoCrop();
  else buildBg();
}

/* ===== 特效构造 ===== */
/* 粒子池：上限 800，满了就复用最旧的；更新与绘制都不新建对象 */
(function () {
  var i;
  for (i = 0; i < POOL_MAX; i++) pool.push({ alive: false, type: 0, born: 0, t: 0, dur: 1, r: 0, v: 0, strength: 1, color: '#ffffff', a: null, b: null, cb: null, x: 0, y: 0, z: 0, n: 0, ph: 0, sprite: null });
})();
function spawn(type) {
  var p = null, i, q, old = 0;
  for (i = 0; i < POOL_MAX; i++) { q = pool[i]; if (!q.alive) { p = q; break; } if (q.born < pool[old].born) old = i; }
  if (!p) p = pool[old];
  p.alive = true; p.type = type; p.t = 0; p.dur = 1; p.born = ++poolSeq; p.cb = null; p.a = null; p.b = null; p.r = 0; p.v = 0; p.strength = 1; p.n = 0;
  return p;
}
/* 脉冲：一圈环向外扩散，环上带 12 个亮点 */
function spawnPulse(strength, color) {
  var p = spawn(PT_PULSE);
  p.r = 0.08; p.v = 0.46; p.strength = strength; p.color = color || C.core; p.ph = T;
  return p;
}
function pulseBoost(r) {
  var b = 0, i, d, q;
  for (i = 0; i < pulseN; i++) { q = pool[pulseIdx[i]]; d = Math.abs(q.r - r); if (d < 0.08) { d = 1 - d / 0.08; b += d * d * q.strength * 0.8; } }
  return b;
}
/* 彗星形光束：从 a 飞到 b（a / b 可以是节点、核心，a 为 null 时用世界坐标 x/y/z），头亮尾淡带拖尾 */
function spawnBeam(a, b, dur, color, sprite, cb) {
  var p = spawn(PT_BEAM);
  p.a = a; p.b = b; p.dur = dur; p.color = color; p.sprite = sprite || sprites.white; p.cb = cb || null;
  return p;
}
/* 返回：在卫星上炸开一圈小星点 */
function spawnBurst(node, color, n) {
  var p = spawn(PT_BURST);
  p.a = node; p.color = color; p.n = n || 14; p.dur = 0.62; p.ph = rand(0, TAU);
  return p;
}
/* 写入：星星从右栏面板飞进目标层 */
function spawnFly(node, color, cb) {
  var p = spawn(PT_FLY), pr = panel.getBoundingClientRect();
  p.a = node; p.color = color; p.dur = 0.75; p.x = pr.left + pr.width / 2; p.y = pr.top + pr.height / 2; p.cb = cb || null;
  return p;
}
/* 落点涟漪 */
function spawnRipple(node, color) {
  var p = spawn(PT_RIPPLE);
  p.a = node; p.color = color; p.dur = 0.9;
  return p;
}



/* 思考时的信息传递：沿连线缓缓滑行的柔和光脉冲，优先走跨层连线 */

/* 群体同步放电：球壳上缓缓扫过的亮度波 */

/* ===== 状态显示与轨迹日志 ===== */
var panel = $('#panel');
var stateEl = $('#state'), stateName = $('#stateName'), stateText = $('#stateText'), eegVal = $('#eegVal');
var lvBar = $('#lvBar'), lvName = $('#lvName'), watchEl = $('#watch');
function syncLevelBar() {
  var btns = lvBar.children, i, L = LEVELS[S.level];
  for (i = 0; i < btns.length; i++) btns[i].classList.toggle('on', +btns[i].dataset.lv === S.level);
  lvName.textContent = L.name;
  watchEl.style.setProperty('--c', L.color);
}
var MODE = {
  idle: ['星图', '#8fa3c8'], thinking: ['思考中', C.think], tool: ['工具调用', C.tool],
  recall: ['记忆召回', C.memory], write: ['写入', C.diary], message: ['收到消息', '#ffffff']
};
function setMode(mode, text) {
  var m = MODE[mode] || MODE.idle;
  S.mode = mode;
  stateEl.style.setProperty('--c', m[1]);
  stateName.textContent = m[0];
  stateText.textContent = text || '';
}
function layerName(n) {
  return n.layer === 'memory' ? '内核 · 归档条' : n.layer === 'diary' ? '中层 · 日记' : n.layer === 'wiki' ? '中层 · wiki'
    : n.layer === 'note' ? '外环 · 笔记' : n.layer === 'tool' ? '中层 · 工具' : '内核 · 人设';
}
function titleOf(n) { var d = n.data || {}; return d.title || d.text || d.name || d.id || ''; }
function bodyOf(n) { var d = n.data || {}; return d.text || d.summary || ''; }

/* ===== 详情面板 ===== */
function select(n) {
  selected = n;
  overviewOpen = false;
  if (n) { n.flash = Math.max(n.flash, 0.9); focusLevel(n); }
  renderPanel();
}
function showOverview() { selected = null; overviewOpen = true; renderPanel(); }
function toggleOverview() {
  if (selected) { selected = null; overviewOpen = true; }
  else overviewOpen = !overviewOpen;
  renderPanel();
}
function focusLevel(n) {
  /* 点击节点：进入它所在的那一层（已经是该层时也照做，镜头会重新对位） */
  var lv = n.field ? 0 : n.layer === 'tool' ? 2 : n === core || n.strip ? 3 : n.shell === shells.middle ? 2 : n.shell === shells.outer ? 1 : 0;
  setLevel(lv);
}
function renderPanel() {
  var n = selected, html, rel, d, c;
  var closeBtn = '<button class="back panel-close" id="panelClose" type="button" aria-label="收起面板">收起 ✕</button>';
  if (!n) {
    c = counts();
    html = closeBtn + '<h2>星图概览</h2>' +
      '<p>三层同心球壳的记忆星图：内核、中层、外环。展示这个世界的近期归档、日记、认识页和笔记。要查找更早的条目，请打开世界控制台的「档案」。</p>' +
      '<ul class="layers">' +
      '<li data-layer="inner" class="' + (shells.inner.visible ? '' : 'off') + '"><i style="--c:var(--memory)"></i><div><b>内核 · 人设与归档</b><span>角色设定「' + esc(core.data.name) + '」+ ' + c.memory + ' 条总记忆归档条（近期摘录）</span></div></li>' +
      '<li data-layer="middle" class="' + (shells.middle.visible ? '' : 'off') + '"><i style="--c:var(--mid)"></i><div><b>中层 · 日记 / wiki</b><span>' + c.diary + ' 篇日记 + ' + c.wiki + ' 篇 wiki，沉淀过程与结论</span></div></li>' +
      '<li data-layer="tools" class="' + (shells.tools.visible ? '' : 'off') + '"><i style="--c:var(--tool)"></i><div><b>中层 · 工具卫星带</b><span>' + '此视图不连接实时工具轨迹</span></div></li>' +
      '<li data-layer="outer" class="' + (shells.outer.visible ? '' : 'off') + '"><i style="--c:var(--note)"></i><div><b>外环 · 笔记</b><span>' + c.note + ' 条随手笔记，灵感、思考与随手记录</span></div></li>' +
      '<li data-layer="field" class="' + (shells.field.visible ? '' : 'off') + '"><i style="--c:#b9a2ff"></i><div><b>星野 · 游离记忆</b><span>' + c.field + ' 条记忆散落在三层之外，只在全景显示</span></div></li>' +
      '</ul>' +
      '<p class="dim">点任意节点查看内容（会自动推进到它所在的那一层）；点上面任一层可单独开关。滚轮或双指捏合放大逐层递进，拖拽旋转，双击复位，键盘 0-3 切层。</p>';
  } else {
    d = n.data || {};
    rel = n.links.map(function (L) { return L.a === n ? L.b : L.a; });
    html = closeBtn + '<button class="back" id="back">← 返回概览</button>' +
      '<div class="tag" style="--c:' + n.color + '">' + layerName(n) + '</div>' +
      '<h2>' + esc(titleOf(n)) + '</h2>' +
      '<p class="dim">' + esc(d.date || d.id || '') + (n !== core ? ' · 星图邻点 ' + rel.length + ' 个' : ' · ' + esc(d.role || '')) + '</p>' +
      (bodyOf(n) ? '<p>' + esc(bodyOf(n)) + '</p>' : '') +
      (d.ref ? '<button type="button" class="read-node" id="readNode">读原文</button><pre class="node-source" id="nodeSource" hidden></pre>' : '') +
      (d.traits ? '<ul class="traits">' + d.traits.map(function (t) { return '<li><b>' + esc(t[0]) + '</b><span>' + esc(t[1]) + '</span></li>'; }).join('') + '</ul>' : '') +
      (rel.length ? '<div class="rel"><h3>星图邻点（布局连线）</h3><ul>' + rel.map(function (o) { return '<li><button data-id="' + esc(o.id) + '" style="--c:' + o.color + '"><i></i>' + esc(trunc(titleOf(o), 22)) + '</button></li>'; }).join('') + '</ul></div>' : '');
  }
  panel.innerHTML = html;
  var panelOpen = !!n || overviewOpen;
  var col = panel.closest('.col-r');
  if (col) col.classList.toggle('inspecting', panelOpen);
  var ovBtn = $('#btnOverview');
  if (ovBtn) { ovBtn.classList.toggle('on', panelOpen); ovBtn.setAttribute('aria-expanded', String(panelOpen)); }
}
panel.addEventListener('click', function (e) {
  var b = e.target.closest('button'), li = e.target.closest('li[data-layer]');
  if (li) { toggleLayer(li.dataset.layer); li.classList.toggle('off', !layerOn(li.dataset.layer)); return; }
  if (!b) return;
  if (b.id === 'back') showOverview();
  else if (b.id === 'panelClose') { selected = null; overviewOpen = false; renderPanel(); }
  else if (b.id === 'readNode' && selected && selected.data.ref) {
    var source = $('#nodeSource'), node = selected;
    b.disabled = true; source.hidden = false; source.textContent = '读取中…';
    fetch('../console/memory/read?limit=4000&ref=' + encodeURIComponent(node.data.ref), { cache: 'no-store' })
      .then(async function (res) {
        var body = await res.json();
        if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : '读取失败，请刷新记忆');
        if (node === selected && source.isConnected) source.textContent = body.content + (body.nextOffset ? '\n\n（仅展示开头，完整内容可在世界控制台的档案里阅读。）' : '');
      }).catch(function (err) { if (source.isConnected) source.textContent = String(err.message || err) })
      .finally(function () { if (b.isConnected) b.disabled = false })
  } else if (b.dataset.id) select(byId[b.dataset.id] || null);
});

/* ===== 命中测试与交互 ===== */
function hitTest(mx, my) {
  var best = null, bd = 1e9, i, j, n, d, st, score, th, dc;
  for (i = 0; i < nodes.length; i++) {
    n = nodes[i];
    /* 被分层隔离藏起来的层不参与命中 */
    if (!shown(n.shell) || !n.ready) continue;
    if (n.strip) {
      st = n.strip; d = 1e9;
      for (j = 0; j <= st.N; j++) { var dd = Math.hypot(st.px[j] - mx, st.py[j] - my); if (dd < d) d = dd; }
      d -= 3;
    } else d = Math.hypot(n.sx - mx, n.sy - my);
    th = Math.max(9, n.size * n.k * 0.9);
    if (d < th) { score = d + (n.z < 0 ? 6 : 0); if (score < bd) { bd = score; best = n; } }
  }
  if (shown(core.shell)) {
    dc = Math.hypot(mx - cx, my - cy0);
    if (dc < silR(0.19) && dc < bd) best = core;
  }
  return best;
}
var hcard = $('#hcard'), hTimer = 0, hPending = null, hNode = null, hx = 0, hy = 0;
function cardHtml(n) {
  var d = n.data || {}, s = bodyOf(n) || titleOf(n), meta = layerName(n) + (d.date ? ' · ' + d.date : d.id ? ' · ' + d.id : '');
  return '<b>' + esc(trunc(titleOf(n), 40)) + '</b>' +
    '<p>' + esc(trunc(s, 58)) + '</p>' +
    '<span>' + esc(meta) + '</span>';
}
function placeCard() {
  var w = hcard.offsetWidth, h = hcard.offsetHeight;
  hcard.style.left = clamp(hx + 8, 8, W - w - 8) + 'px';
  hcard.style.top = clamp(hy + 8, 8, H - h - 8) + 'px';
}
function hideCard() {
  hPending = null;
  if (hTimer) { clearTimeout(hTimer); hTimer = 0; }
  hNode = null;
  if (hcard) hcard.classList.remove('show');
}
/* 悬停 500ms 后才弹卡片；卡片跟着鼠标走，偏移 8px */
function hoverAt(n, x, y) {
  hx = x; hy = y;
  if (n !== hPending) {
    hPending = n;
    if (hTimer) { clearTimeout(hTimer); hTimer = 0; }
    if (!n) { hNode = null; if (hcard) hcard.classList.remove('show'); return; }
    hTimer = setTimeout(function () {
      hTimer = 0;
      if (hPending !== n || drag || !hcard) return;
      hNode = n;
      hcard.innerHTML = cardHtml(n);
      placeCard();
      hcard.classList.add('show');
    }, 500);
  }
  if (n && hNode === n) placeCard();
}
function resetView() { view.pitch = 0.3; view.vy = 0; view.vp = 0; setLevel(0); }
/* 触摸 / 鼠标统一走 Pointer Events：单指或拖拽旋转、点选；双指捏合缩放（与滚轮共用 view.zoom 与层级判定） */
function pointerIds() { var ids = [], k; for (k in pointers) ids.push(k); return ids; }
function stopMomentum() { view.vy = 0; view.vp = 0; view.zt = 0; stopTour(); zoomTw.t0 = -1; }
cv.addEventListener('pointerdown', function (e) {
  var ids, a, b;
  pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
  if (cv.setPointerCapture) { try { cv.setPointerCapture(e.pointerId); } catch (_) { /* 合成事件没有可捕获的指针 */ } }
  stopMomentum();
  hideCard();
  ids = pointerIds();
  if (ids.length === 1) {
    drag = { x: e.clientX, y: e.clientY, vx: 0, vy: 0, dist: 0, moved: false };
    cv.classList.add('dragging');
  } else if (ids.length === 2) {
    /* 第二根手指按下：放弃单指旋转，改走双指捏合缩放 */
    drag = null;
    cv.classList.remove('dragging');
    a = pointers[ids[0]]; b = pointers[ids[1]];
    pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: view.zoom };
  }
});
cv.addEventListener('pointermove', function (e) {
  var dx, dy, ids, a, b, d;
  if (pointers[e.pointerId]) { pointers[e.pointerId].x = e.clientX; pointers[e.pointerId].y = e.clientY; }
  if (pinch) {
    ids = pointerIds();
    if (ids.length >= 2) {
      a = pointers[ids[0]]; b = pointers[ids[1]];
      d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > 0) view.zoom = clamp(pinch.zoom * d / pinch.dist, 0.6, 4.4);
      return;
    }
    pinch = null;
  }
  if (drag) {
    dx = e.clientX - drag.x; dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    drag.dist += Math.abs(dx) + Math.abs(dy);
    if (drag.dist > 4) drag.moved = true;
    view.yaw += dx * 0.006;
    view.pitch = clamp(view.pitch + dy * 0.006, -1.45, 1.45);
    drag.vx = lerp(drag.vx, dx, 0.5); drag.vy = lerp(drag.vy, dy, 0.5);
    return;
  }
  if (e.pointerType === 'touch') return;
  hover = hitTest(e.clientX, e.clientY);
  sectorHover = sectorAt(e.clientX, e.clientY);
  cv.style.cursor = hover ? 'pointer' : 'grab';
  hoverAt(hover, e.clientX, e.clientY);
});
function endDrag(e) {
  var n;
  if (!drag) return;
  if (!drag.moved) { n = hitTest(e.clientX, e.clientY); select(n === selected ? null : n); }
  else { view.vy = clamp(drag.vx * 0.36, -4, 4); view.vp = clamp(drag.vy * 0.36, -4, 4); }
  drag = null;
  cv.classList.remove('dragging');
}
function releasePointer(e, cancelled) {
  var ids, p;
  delete pointers[e.pointerId];
  ids = pointerIds();
  if (pinch) {
    if (ids.length >= 2) return;
    pinch = null;
    if (ids.length === 1 && !cancelled) {
      /* 捏合结束后还剩一根手指：可以接着旋转，但不把这次抬手当成点选 */
      p = pointers[ids[0]];
      drag = { x: p.x, y: p.y, vx: 0, vy: 0, dist: 5, moved: true };
    } else {
      drag = null; cv.classList.remove('dragging');
    }
    return;
  }
  if (cancelled) { drag = null; cv.classList.remove('dragging'); return; }
  endDrag(e);
}
cv.addEventListener('pointerup', function (e) { releasePointer(e, false); });
cv.addEventListener('pointercancel', function (e) { releasePointer(e, true); });
cv.addEventListener('pointerleave', function () { if (!drag) { hover = null; sectorHover = -1; hideCard(); } });
cv.addEventListener('wheel', function (e) {
  e.preventDefault();
  view.zt = 0; stopTour(); zoomTw.t0 = -1;
  view.zoom = clamp(view.zoom * Math.exp(-e.deltaY * 0.0012), 0.6, 4.4);
}, { passive: false });
window.addEventListener('keydown', function (e) {
  if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key >= '0' && e.key <= '3') setLevel(+e.key);
  else if (e.key === 'Escape') select(null);
});
cv.addEventListener('dblclick', resetView);


$('#tgLabels').addEventListener('change', function (e) { S.labels = e.target.checked; });
$('#tgSpin').addEventListener('change', function (e) { S.spin = e.target.checked; });
/* 图例卡片：点标题栏右边的「图例」按钮开合 */
var glBtn = $('#btnLegend'), glCard = $('#gl');
if (glBtn && glCard) glBtn.addEventListener('click', function () {
  var on = glCard.classList.toggle('show');
  glBtn.classList.toggle('on', on);
});

/* 记忆是只读视图；不接受跨窗口注入事件，也不播演示数据。 */
var EMPTY_WORLD = { persona: { name: '当前世界', role: '世界人设', summary: '', traits: [] } };
var fetchingMemory = false;
async function refreshMemory() {
  if (fetchingMemory) return;
  fetchingMemory = true;
  var button = $('#btnRefresh'), status = $('#stateText');
  button.disabled = true; status.title = ''; status.textContent = '正在读取记忆…';
  var failure = '读取记忆失败，请刷新';
  try {
    var response = await fetch('./data.json', { cache: 'no-store' });
    if (!response.ok) {
      if (response.status === 409) failure = '记忆范围或内容刚发生变化，请刷新。';
      if (response.status === 401 || response.status === 403) failure = '请从已登录的 DSH 打开记忆';
      throw new Error(failure);
    }
    var data = await response.json();
    build(data);
    var count = data.memory.length + data.diary.length + data.wiki.length + data.notes.length;
    status.textContent = data.coverage === 'partial'
      ? '部分来源未读到 · 已载入 ' + count + ' 条'
      : count ? '已载入 ' + count + ' 条记忆' : '这个世界还没有记忆';
  } catch (_) {
    build(EMPTY_WORLD);
    status.textContent = status.title = failure;
  }
  finally { fetchingMemory = false; button.disabled = false; }
}
$('#dock').addEventListener('click', function (e) {
  var b = e.target.closest('button'), k;
  if (!b) return;
  if (b.dataset.lv !== undefined) { setLevel(+b.dataset.lv); return; }
  k = b.dataset.k;
  if (k === 'char') setCharBg(!S.charBg);
  else if (k === 'glow') setGlow(!(Q.bloom > 0));
  else if (k === 'tour') { if (tour.on) stopTour(); else startTour(); }
  else if (k === 'reset') resetView();
  else if (k === 'refresh') void refreshMemory();
});
var ovBtnEl = $('#btnOverview');
if (ovBtnEl) ovBtnEl.addEventListener('click', toggleOverview);

/* ===== 每帧更新 ===== */
function update(dt) {
  var key, i, p, e, lv, rv, act, damp, fd, fl, q, cb;
  T += dt;
  if (!drag && S.spin) view.yaw += view.drift * dt;
  view.yaw += view.vy * dt;
  view.pitch = clamp(view.pitch + view.vp * dt, -1.45, 1.45);
  damp = Math.exp(-dt * 3.2); view.vy *= damp; view.vp *= damp;
  /* 镜头：按钮 / 导览 / 键盘与分层隔离同步过渡；滚轮直接改 zoom，再实时判定层级 */
  if (zoomTw.t0 >= 0) {
    p = clamp((T - zoomTw.t0) / zoomTw.dur, 0, 1); e = p * p * (3 - 2 * p);
    view.zoom = lerp(zoomTw.from, zoomTw.to, e);
    if (p >= 1) zoomTw.t0 = -1;
  } else {
    lv = detectLevel();
    if (lv !== S.level) { S.level = lv; syncLevelBar(); startIso(lv); }
  }
  stepIso();
  if (tour.on) { tour.t += dt; if (tour.t > 4.6) { tour.t = 0; setLevel((S.level + 1) % 4, true); } }
  for (key in shells) S.emph[key] += (LEVELS[S.level].emph[key] - S.emph[key]) * (1 - Math.exp(-dt * 2.6));
  S.attn += (S.attnTarget - S.attn) * (1 - Math.exp(-dt * (S.attnTarget > S.attn ? 5.5 : 1.5)));
  rv = dt / 4.6;
  for (i = 0; i < nodes.length; i++) { if (nodes[i].reveal > 0) { nodes[i].reveal -= rv; if (nodes[i].reveal < 0) nodes[i].reveal = 0; } }
  act = 1 + S.think * 0.9 + (S.mode === 'tool' ? 0.6 : 0) + (S.mode === 'recall' ? 0.5 : 0);
  if (S.spin) for (key in shells) shells[key].spin += shells[key].v * dt * act;
  S.think += (S.thinkTarget - S.think) * (1 - Math.exp(-dt * 3.5));
  fd = Math.exp(-dt * 1.7); fl = Math.exp(-dt * 1.9);
  for (i = 0; i < nodes.length; i++) nodes[i].flash *= fd;
  for (i = 0; i < links.length; i++) links[i].flash *= fl;
  core.flash *= fl;
  /* 心跳脉冲：待机慢一些，活跃时快一些 */
  beatAcc += dt;
  if (beatAcc > (S.mode === 'idle' ? 3.4 : 1.9)) {
    beatAcc = 0;
    spawnPulse(S.mode === 'idle' ? 0.6 : 0.85, S.mode === 'thinking' ? C.think : S.mode === 'tool' ? C.tool : C.core);
  }
  /* 粒子池：推进寿命，到期回收；同时记下活着的脉冲，下游不用扫全池 */
  pulseN = 0;
  for (i = 0; i < POOL_MAX; i++) {
    q = pool[i];
    if (!q.alive) continue;
    if (q.type === PT_PULSE) {
      q.r += q.v * dt * (1 + S.think * 0.3);
      if (q.r > 3.6) { q.alive = false; continue; }
      if (pulseN < 64) pulseIdx[pulseN++] = i;
      continue;
    }
    q.t += dt / q.dur;
    if (q.t >= 1) { q.alive = false; if (q.cb) { cb = q.cb; q.cb = null; cb(); } }
  }
  eegAcc += dt;
  if (eegAcc > 0.25) {
    eegAcc = 0;
    eegVal.textContent = (S.think > 0.5 ? 'β ' : S.think > 0.2 ? 'α ' : 'θ ') + (6 + S.think * 9 + Math.sin(T) * 0.6).toFixed(1) + ' Hz · ' + (0.1 + S.think * 0.8).toFixed(2);
  }
}

/* ===== 绘制 ===== */
/* ===== 外环尘埃：密度沿纬度变化，两极稀赤道密 ===== */
var DUST = [];
(function () {
  var r = mulberry32(31337), i, y, a, rad;
  for (i = 0; i < 260; i++) {
    do { y = r() * 2 - 1; } while (r() > 1 - y * y);
    a = r() * TAU; rad = Math.sqrt(1 - y * y);
    DUST.push({ ux: rad * Math.cos(a), uy: y, uz: rad * Math.sin(a), s: 1 + r() * 1.2, a: 0.35 + r() * 0.5, tw: 0.4 + r() * 1.4, ph: r() * TAU, c: r() < 0.3 ? 1 : 0 });
  }
})();
/* ===== 思考用的值噪声表：20 条细弧线靠它抖动，不用正弦 ===== */
var NOISE = new Float32Array(256);
(function () { var r = mulberry32(7), i; for (i = 0; i < 256; i++) NOISE[i] = r() * 2 - 1; })();
function vnoise(x) {
  var i = Math.floor(x), f = x - i, a = NOISE[i & 255], b = NOISE[(i + 1) & 255];
  f = f * f * (3 - 2 * f);
  return a + (b - a) * f;
}
var ARCS = [];
(function () {
  var r = mulberry32(99), i;
  for (i = 0; i < 20; i++) ARCS.push({ r: 0.25 + r() * 0.36, a0: r() * TAU, span: 0.5 + r() * 1.3, ph: r() * 100, sp: 0.5 + r() * 1.1 });
})();
/* ===== 悬臂 24 区星座：每区 15°，形状取自 5 个模板，相邻区不重复 ===== */
var SECTORS = 24, CTPL = [], sectors = [], sectorHover = -1;
(function () {
  var r = mulberry32(4242), i, j, k, order = [0, 2, 4, 1, 3], tpl, c, n, pts;
  CTPL = [
    { pts: [[-0.92, 0.52], [-0.46, -0.18], [0, -0.5], [0.46, 0.1], [0.92, -0.42]], ed: [[0, 1], [1, 2], [2, 3], [3, 4]] },
    { pts: [[-0.82, 0.58], [0.82, 0.58], [0, -0.82], [0, 0.26]], ed: [[0, 1], [1, 2], [2, 0], [3, 0], [3, 1]] },
    { pts: [[-0.9, 0.22], [-0.62, -0.42], [-0.16, -0.7], [0.36, -0.64], [0.8, -0.28], [0.9, 0.26], [0, -0.08]], ed: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [1, 6], [6, 3]] },
    { pts: [[0, -0.86], [0, 0.86], [-0.86, 0], [0.86, 0], [0, 0]], ed: [[0, 4], [4, 1], [2, 4], [4, 3]] },
    { pts: [[0, -0.9], [0.74, 0], [0, 0.9], [-0.74, 0], [0, 0]], ed: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [4, 2]] }
  ];
  for (i = 0; i < SECTORS; i++) {
    tpl = CTPL[order[i % 5]];
    /* 模板按 5 循环、星数按 5 循环但相位错开：24 个（模板, 星数）组合两两不同 */
    n = 5 + (i * 3 + Math.floor(i / 5)) % 5;
    c = { i: i, tpl: order[i % 5], th: i * TAU / SECTORS + 0.13, rho: 1.72 + 0.78 * ((i * 3 + Math.floor(i / 5) * 2) % 5) / 4, R: 0.19 + 0.05 * ((i + Math.floor(i / 5) * 3) % 4),
      ph: r() * TAU, dir: r() < 0.5 ? -1 : 1, al: 1, ed: tpl.ed, stars: [] };
    pts = tpl.pts;
    for (j = 0; j < pts.length; j++) c.stars.push({ x: pts[j][0], y: pts[j][1], d: (r() * 2 - 1) * 0.15, sx: 0, sy: 0, z: 0, k: 1 });
    while (c.stars.length < n) {
      k = (c.stars.length * 7 + i) % pts.length;
      c.stars.push({ x: pts[k][0] + (r() * 2 - 1) * 0.34, y: pts[k][1] + (r() * 2 - 1) * 0.34, d: (r() * 2 - 1) * 0.15, sx: 0, sy: 0, z: 0, k: 1 });
    }
    sectors.push(c);
  }
})();
function drawConstellations() {
  var s = shells.field, i, j, c, st, A, B, al, zmin, zmax, dz, d01, Rc, rho, th, phi, lx, lz, wx, wy, wz, len, p, sz, zm, sc;
  if (!shown(s)) return;
  al = emphOf(s);
  zm = Math.sqrt(view.zoom);
  /* 星野节点本身就很远，放大时封顶，免得穿到镜头后面 */
  sc = Math.min(isoScale(s), 1.3);
  for (i = 0; i < sectors.length; i++) {
    c = sectors[i];
    c.al += ((sectorHover === i ? 1.3 : sectorHover >= 0 ? 0.7 : 1) - c.al) * 0.18;
    th = c.th; rho = c.rho * sc; Rc = c.R * sc;
    phi = c.ph + T * 0.05 * c.dir;
    zmin = 1e9; zmax = -1e9;
    for (j = 0; j < c.stars.length; j++) {
      st = c.stars[j];
      lx = st.x * Math.cos(phi) - st.y * Math.sin(phi); lz = st.x * Math.sin(phi) + st.y * Math.cos(phi);
      wx = (rho + Rc * lx) * Math.cos(th) - Rc * lz * Math.sin(th);
      wz = (rho + Rc * lx) * Math.sin(th) + Rc * lz * Math.cos(th);
      wy = Rc * st.d;
      len = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
      rotShell(s, wx / len, wy / len, wz / len);
      p = proj(R.x * len, R.y * len, R.z * len);
      st.sx = p.x; st.sy = p.y; st.z = p.z; st.k = p.k;
      if (st.z < zmin) zmin = st.z;
      if (st.z > zmax) zmax = st.z;
    }
    dz = Math.max(1e-3, zmax - zmin);
    ctx.strokeStyle = '#cfd9ff';
    for (j = 0; j < c.ed.length; j++) {
      A = c.stars[c.ed[j][0]]; B = c.stars[c.ed[j][1]];
      d01 = clamp(((A.z + B.z) / 2 - zmin) / dz, 0, 1);
      ctx.globalAlpha = clamp((0.22 + 0.5 * d01) * al * c.al, 0, 1);
      ctx.lineWidth = (0.5 + 1.2 * d01) * zm;
      ctx.beginPath(); ctx.moveTo(A.sx, A.sy); ctx.lineTo(B.sx, B.sy); ctx.stroke();
    }
    for (j = 0; j < c.stars.length; j++) {
      st = c.stars[j];
      d01 = clamp((st.z - zmin) / dz, 0, 1);
      /* 星光大小随深度变化：这里是屏幕像素，不能再乘透视系数 k */
      sz = (1.1 + 1.9 * d01) * zm;
      ctx.globalAlpha = clamp((0.55 + 0.45 * d01) * al * c.al, 0, 1);
      ctx.drawImage(sprites.white, st.sx - sz, st.sy - sz, sz * 2, sz * 2);
    }
  }
}
function sectorAt(mx, my) {
  var i, j, c, d, best = -1, bd = 1e9, mx0, my0, n, rr;
  if (!shown(shells.field)) return -1;
  for (i = 0; i < sectors.length; i++) {
    c = sectors[i]; mx0 = 0; my0 = 0; n = c.stars.length; rr = 0;
    for (j = 0; j < n; j++) { mx0 += c.stars[j].sx; my0 += c.stars[j].sy; }
    mx0 /= n; my0 /= n;
    for (j = 0; j < n; j++) rr = Math.max(rr, Math.hypot(c.stars[j].sx - mx0, c.stars[j].sy - my0));
    d = Math.hypot(mx - mx0, my - my0);
    if (d < rr + 10 && d < bd) { bd = d; best = i; }
  }
  return best;
}
var PARS = [-1.05, -0.52, 0, 0.52, 1.05];
/* ===== 外环星云：软云团 + 丝状纤维，画进 1/4 分辨率缓冲再整屏叠回 —— 又软又便宜 ===== */
var nebCv = document.createElement('canvas'), nebCtx = nebCv.getContext('2d');
var NEBPUFF = [], NEB = [], NEBFIL = [], NEBCOL = ['185,162,255', '255,140,214', '110,214,255'];
function makePuff(rgb, seed) {
  var size = 192, c = document.createElement('canvas'), g = c.getContext('2d'), r = mulberry32(seed), i, x, y, rad, a, gr;
  g.globalCompositeOperation = 'lighter';
  for (i = 0; i < 20; i++) {
    x = size / 2 + (r() - 0.5) * size * 0.46;
    y = size / 2 + (r() - 0.5) * size * 0.46;
    rad = size * (0.1 + r() * 0.24);
    a = 0.04 + r() * 0.07;
    gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(' + rgb + ',' + a.toFixed(3) + ')');
    gr.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = gr;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  return c;
}
(function () {
  var r = mulberry32(4711), i, y, a, rad;
  for (i = 0; i < 3; i++) NEBPUFF.push(makePuff(NEBCOL[i], 31 + i * 17));
  /* 星云是盘状物质：集中在赤道带，两极只有零星几团 */
  for (i = 0; i < 22; i++) {
    y = (r() * 2 - 1) * (i % 5 === 0 ? 0.95 : 0.6);
    a = r() * TAU; rad = Math.sqrt(1 - y * y);
    NEB.push({ ux: rad * Math.cos(a), uy: y, uz: rad * Math.sin(a), s: 0.2 + r() * 0.26, a: 0.55 + r() * 0.45, c: (r() * 3) | 0, tw: 0.12 + r() * 0.25, ph: r() * TAU });
  }
  for (i = 0; i < 9; i++) NEBFIL.push({ lat: (r() * 2 - 1) * 0.75, a0: r() * TAU, span: 0.7 + r() * 1.4, ph: r() * 60, sp: 0.25 + r() * 0.5, w: 7 + r() * 12, c: (r() * 3) | 0 });
})();
function drawOuterNebula() {
  var s = shells.outer, i, j, n, f, p, sz, em, r, Rr, sw, sh, g = nebCtx, sc, cl, sl, a, x, y;
  if (!shown(s)) return;
  em = emphOf(s);
  if (em < 0.01) return;
  sw = Math.max(8, Math.round(W / 4)); sh = Math.max(8, Math.round(H / 4));
  if (nebCv.width !== sw || nebCv.height !== sh) { nebCv.width = sw; nebCv.height = sh; }
  sc = sw / W;
  g.setTransform(sc, 0, 0, sc, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, W, H);
  g.globalCompositeOperation = 'lighter';
  r = radiusOf(s); Rr = silR(r);
  /* 一圈弥散环，替掉硬边轮廓 */
  g.strokeStyle = 'rgb(' + NEBCOL[0] + ')';
  g.globalAlpha = 0.13 * em; g.lineWidth = 30;
  g.beginPath(); g.arc(cx, cy0, Rr, 0, TAU); g.stroke();
  g.globalAlpha = 0.09 * em; g.lineWidth = 11; g.stroke();
  /* 丝状纤维：沿纬度圈游走的噪声曲线 */
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (i = 0; i < NEBFIL.length; i++) {
    f = NEBFIL[i]; cl = Math.cos(f.lat); sl = Math.sin(f.lat);
    g.beginPath();
    for (j = 0; j <= 22; j++) {
      a = f.a0 + f.span * j / 22;
      rotShell(s, cl * Math.cos(a), sl, cl * Math.sin(a));
      p = proj(R.x * r, R.y * r, R.z * r);
      x = p.x; y = p.y + vnoise(f.ph + j * 0.55 + T * f.sp) * 18;
      j ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.strokeStyle = 'rgb(' + NEBCOL[f.c] + ')';
    g.globalAlpha = 0.12 * em; g.lineWidth = f.w;
    g.stroke();
  }
  /* 软云团 */
  for (i = 0; i < NEB.length; i++) {
    n = NEB[i];
    rotShell(s, n.ux, n.uy, n.uz);
    p = proj(R.x * r, R.y * r, R.z * r);
    sz = n.s * p.k * 2.3;
    g.globalAlpha = clamp(n.a * 0.75 * (0.62 + 0.38 * Math.sin(T * n.tw + n.ph)) * em * (p.z > 0 ? 1 : 0.55) * (overChar(p.x, p.y) ? 0.3 : 1), 0, 1);
    g.drawImage(NEBPUFF[n.c], p.x - sz, p.y - sz, sz * 2, sz * 2);
  }
  g.globalAlpha = 1;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'low';
  ctx.globalAlpha = 1;
  ctx.drawImage(nebCv, 0, 0, W, H);
  ctx.restore();
}
function drawStars(sparse) {
  var cy = Math.cos(view.yaw * 0.12), sy = Math.sin(view.yaw * 0.12), cp = Math.cos(view.pitch * 0.12), sp = Math.sin(view.pitch * 0.12);
  var i, s, x1, z1, y2, z2, k, px, py, al;
  ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = '#ffffff';
  /* 散景光斑：少量大而淡的柔光圆 */
  for (i = 0; i < (sparse ? 0 : bokeh.length); i++) {
    s = bokeh[i]; x1 = s.x * cy + s.z * sy; z1 = -s.x * sy + s.z * cy; y2 = s.y * cp - z1 * sp; z2 = s.y * sp + z1 * cp;
    k = fov / (CAM - z2); px = cx + x1 * k; py = cy0 - y2 * k;
    if (px < -60 || px > W + 60 || py < -60 || py > H + 60) continue;
    ctx.globalAlpha = s.a * (0.6 + 0.4 * Math.sin(T * s.tw + s.p));
    ctx.drawImage(sprites[s.c], px - s.r, py - s.r, s.r * 2, s.r * 2);
  }
  for (i = 0; i < stars.length; i++) {
    if (sparse && i % 3) continue;
    s = stars[i]; x1 = s.x * cy + s.z * sy; z1 = -s.x * sy + s.z * cy; y2 = s.y * cp - z1 * sp; z2 = s.y * sp + z1 * cp;
    k = fov / (CAM - z2); px = cx + x1 * k; py = cy0 - y2 * k;
    if (px < 0 || px > W || py < 0 || py > H) continue;
    al = s.a * (0.6 + 0.4 * Math.sin(T * s.tw + s.p));
    /* 视频背景上只留稀疏的远星，并避开人物面部。 */
    if (sparse && overChar(px, py)) al *= 0.15;
    ctx.globalAlpha = al;
    ctx.fillRect(px, py, s.s, s.s);
  }
}
/* 星云：两层柔光团缓慢漂移 */
function drawNebula() {
  if (!Q.nebula || !nebA) return;
  var ox = W * 0.15, oy = H * 0.15;
  ctx.globalAlpha = 0.7 + 0.3 * Math.sin(T * 0.21);
  ctx.drawImage(nebA, -ox + Math.sin(T * 0.05) * W * 0.06, -oy + Math.cos(T * 0.04) * H * 0.05, W * 1.3, H * 1.3);
}
/* 星尘：三层之间缓缓公转的微粒 */
function drawMotes() {
  var i, m, lon, cl, sl, p, a, sz, em;
  if (!Q.motes) return;
  em = emphOf(shells.field);
  if (em < 0.01) return;
  for (i = 0; i < motes.length; i++) {
    m = motes[i]; lon = m.lon + T * m.v; cl = Math.cos(m.lat); sl = Math.sin(m.lat);
    p = proj(cl * Math.cos(lon) * m.rad, sl * m.rad, cl * Math.sin(lon) * m.rad);
    if (CAM - p.z < 0.8 || p.x < -20 || p.x > W + 20 || p.y < -20 || p.y > H + 20) continue;
    a = m.a * (0.45 + 0.55 * Math.sin(T * m.tw + m.ph)) * (0.4 + 0.6 * clamp(p.z / m.rad * 0.5 + 0.5, 0, 1)) * em;
    sz = m.size * p.k * 2.4;
    ctx.globalAlpha = clamp(a, 0, 1);
    ctx.drawImage(sprites[m.c], p.x - sz, p.y - sz, sz * 2, sz * 2);
  }
}
/* 柔光：把发光体画进一张低分辨率缓冲，再放大叠回画面。
   不做整屏回读（回读在软件渲染下一帧要二十多毫秒），亮部自然晕开。 */
function glowPass() {
  var i, j, n, st, s, Rr, a, p, g = bloomCtx, sw, sh, keys = ['outer', 'middle', 'inner'];
  if (!Q.bloom) return;
  sw = Math.max(8, Math.round(W / (Q.bloom > 1 ? 8 : 13)));
  sh = Math.max(8, Math.round(H / (Q.bloom > 1 ? 8 : 13)));
  if (bloomCv.width !== sw || bloomCv.height !== sh) { bloomCv.width = sw; bloomCv.height = sh; }
  g.setTransform(sw / W, 0, 0, sh / H, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, W, H);
  g.globalCompositeOperation = 'lighter';
  for (i = 0; i < 3; i++) {
    s = shells[keys[i]];
    if (!shown(s)) continue;
    g.globalAlpha = clamp(0.11 * emphOf(s), 0, 1);
    g.strokeStyle = 'rgb(' + s.rgb + ')'; g.lineWidth = 5;
    g.beginPath(); g.arc(cx, cy0, silR(radiusOf(s)), 0, TAU); g.stroke();
  }
  g.lineCap = 'round';
  for (i = 0; i < nodes.length; i++) {
    n = nodes[i];
    if (!n.strip || !shown(n.shell)) continue;
    st = n.strip;
    a = (0.08 + n.flash * 0.25 + n.reveal * 0.15 + (n === selected ? 0.2 : 0)) * emphOf(n.shell) * fieldEmphasis(n);
    if (a < 0.02) continue;
    g.globalAlpha = clamp(a, 0, 1);
    g.strokeStyle = n.color;
    g.lineWidth = clamp(st.thick * st.pk[st.N >> 1] * 3.6, 2, 22);
    g.beginPath(); g.moveTo(st.px[0], st.py[0]);
    for (j = 1; j <= st.N; j++) g.lineTo(st.px[j], st.py[j]);
    g.stroke();
  }
  g.lineCap = 'butt';
  for (i = 0; i < nodes.length; i++) {
    n = nodes[i];
    if (n.strip || !shown(n.shell)) continue;
    Rr = Math.min(34, n.size * n.k * 2.2);
    g.globalAlpha = clamp((0.17 + n.flash * 0.35 + (n === selected ? 0.3 : 0)) * emphOf(n.shell) * fieldEmphasis(n), 0, 1);
    g.drawImage(n.sprite, n.sx - Rr, n.sy - Rr, Rr * 2, Rr * 2);
  }
  if (shown(core.shell)) {
    Rr = 0.13 * (baseFov / CAM) * Math.sqrt(view.zoom) * 3.4;
    g.globalAlpha = clamp(0.26 + 0.2 * S.think + core.flash * 0.25, 0, 1);
    g.drawImage(sprites.core, cx - Rr, cy0 - Rr, Rr * 2, Rr * 2);
  }
  for (i = 0; i < pulseN; i++) {
    p = pool[pulseIdx[i]]; a = p.strength * 0.11 * (1 - p.r / 3.6);
    if (a <= 0) continue;
    g.globalAlpha = clamp(a, 0, 1); g.strokeStyle = p.color; g.lineWidth = 6;
    g.beginPath(); g.arc(cx, cy0, silR(p.r), 0, TAU); g.stroke();
  }
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'low';
  ctx.globalAlpha = (Q.bloom > 1 ? 0.55 : 0.4) / Math.sqrt(view.zoom);
  ctx.drawImage(bloomCv, 0, 0, W, H);
  ctx.restore();
}
var GPX = new Float32Array(64), GPY = new Float32Array(64), GPZ = new Float32Array(64);
function drawGraticule(s, em) {
  var SEG = 36, i, j, lat, a, cl, sl, ph, p, band, started, r, r0, r1, b;
  var FADE_D = [0.12, 0.4, 0.75, 1, 1], FADE_M = [0.1, 0.45, 1, 0.45, 0.1];
  r = radiusOf(s);
  ctx.strokeStyle = 'rgb(' + s.rgb + ')'; ctx.lineWidth = 0.8;
  /* 纬线：每 15° 一条（-75°..75°），越靠近轮廓越淡 —— 看得见的那半圈两端自然渐隐 */
  for (i = 0; i < 11; i++) {
    lat = (-75 + i * 15) * Math.PI / 180; cl = Math.cos(lat); sl = Math.sin(lat);
    for (j = 0; j <= SEG; j++) {
      a = j / SEG * TAU;
      rotShell(s, cl * Math.cos(a), sl, cl * Math.sin(a));
      p = proj(R.x * r, R.y * r, R.z * r);
      GPX[j] = p.x; GPY[j] = p.y; GPZ[j] = p.z;
    }
    for (band = 0; band < 5; band++) {
      ctx.globalAlpha = 0.3 * em * FADE_D[band];
      ctx.beginPath(); started = false;
      for (j = 0; j <= SEG; j++) {
        if (GPZ[j] <= 0) { started = false; continue; }
        b = Math.min(4, Math.floor(GPZ[j] / r * 5));
        if (b !== band) { started = false; continue; }
        if (started) ctx.lineTo(GPX[j], GPY[j]); else { ctx.moveTo(GPX[j], GPY[j]); started = true; }
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 0.09 * em;
    ctx.beginPath(); started = false;
    for (j = 0; j <= SEG; j++) {
      if (GPZ[j] > 0) { started = false; continue; }
      if (started) ctx.lineTo(GPX[j], GPY[j]); else { ctx.moveTo(GPX[j], GPY[j]); started = true; }
    }
    ctx.stroke();
  }
  /* 经线：每 15° 一条，从 -75° 到 75°，两端渐隐 */
  for (i = 0; i < 24; i++) {
    a = i / 24 * TAU;
    for (j = 0; j <= SEG; j++) {
      ph = (-75 + 150 * j / SEG) * Math.PI / 180;
      rotShell(s, Math.cos(ph) * Math.cos(a), Math.sin(ph), Math.cos(ph) * Math.sin(a));
      p = proj(R.x * r, R.y * r, R.z * r);
      GPX[j] = p.x; GPY[j] = p.y; GPZ[j] = p.z;
    }
    for (band = 0; band < 5; band++) {
      r0 = Math.floor(SEG * band / 5); r1 = Math.floor(SEG * (band + 1) / 5);
      ctx.globalAlpha = (GPZ[r0] > 0 || GPZ[r1] > 0 ? 0.3 : 0.1) * em * FADE_M[band];
      ctx.beginPath();
      for (j = r0; j <= r1; j++) { if (j === r0) ctx.moveTo(GPX[j], GPY[j]); else ctx.lineTo(GPX[j], GPY[j]); }
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
/* 星野的盘面：一层很淡的椭圆雾光 + 两道极淡的轨道，暗示旋臂所在的平面 */
function drawGalaxy() {
  var s = shells.field, p, i, rho, th, arm, main, pass, k, sc;
  if (!shown(s)) return;
  sc = isoScale(s);
  /* 旋臂光带：两条主臂 + 两条次臂，对数螺线，缓慢流转；星野只有散点，不带球面结构 */
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (i = 0; i < 4; i++) {
    arm = i < 2 ? i * Math.PI : (i - 2) * Math.PI + 0.6;
    main = i < 2;
    for (pass = 0; pass < 4; pass++) {
      ctx.beginPath();
      for (k = 0; k <= 40; k++) {
        rho = (1.25 + 2.2 * k / 40) * sc;
        th = arm + Math.log(rho / sc / 1.25) / 0.42 + T * 0.012;
        rotShell(s, Math.cos(th), 0, Math.sin(th));
        p = proj(R.x * rho, R.y * rho, R.z * rho);
        k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
      }
      if (pass === 3) {
        ctx.globalAlpha = (main ? 0.26 : 0.12) * emphOf(s); ctx.strokeStyle = main ? '#e4e9ff' : '#ead9ff'; ctx.lineWidth = 1.1;
      } else {
        ctx.globalAlpha = (main ? [0.065, 0.09, 0.125][pass] : [0.04, 0.055, 0.075][pass]) * emphOf(s);
        ctx.strokeStyle = main ? '#9db2ff' : '#c3a2ff'; ctx.lineWidth = main ? [30, 17, 7][pass] : [22, 12, 5][pass];
      }
      ctx.stroke();
    }
  }
  ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  ctx.globalAlpha = 1;
}
/* ===== 中层能量网格的附加特效：赤道光环、扫描波、交点星点、经线电流 ===== */
var MIDNODE = [];
(function () {
  var i, j;
  for (i = 0; i < 11; i++) for (j = 0; j < 24; j++) {
    MIDNODE.push({ lat: (-75 + i * 15) * Math.PI / 180, lon: j / 24 * TAU, ph: ((i * 7 + j * 13) % 17) / 17 * TAU, tw: 0.7 + ((i * 5 + j * 3) % 9) / 9 * 1.6, k: 0.6 + ((i * 3 + j * 11) % 7) / 7 * 0.9 });
  }
})();
function drawMiddleFx(s, em) {
  var i, j, n, r, ang, cl, sl, p, sz, u, lat, lon, ph, started, x0, y0, x1, y1, z0, tw;
  r = radiusOf(s);
  ctx.lineCap = 'round';
  /* 赤道光环：给整片网格一个锚点 */
  ctx.strokeStyle = 'rgb(' + s.rgb + ')';
  ctx.beginPath(); started = false;
  for (j = 0; j <= 48; j++) {
    ang = j / 48 * TAU;
    rotShell(s, Math.cos(ang), 0, Math.sin(ang));
    p = proj(R.x * r, R.y * r, R.z * r);
    if (p.z <= 0) { started = false; continue; }
    if (started) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); started = true; }
  }
  ctx.globalAlpha = 0.07 * em; ctx.lineWidth = 10; ctx.stroke();
  ctx.globalAlpha = 0.15 * em; ctx.lineWidth = 4; ctx.stroke();
  ctx.globalAlpha = 0.55 * em; ctx.lineWidth = 1.1; ctx.stroke();
  /* 扫描波：一道亮带在两极之间来回扫 */
  lat = Math.asin(clamp(Math.sin(T * 0.42) * 0.92, -1, 1));
  cl = Math.cos(lat); sl = Math.sin(lat);
  ctx.beginPath(); started = false;
  for (j = 0; j <= 48; j++) {
    ang = j / 48 * TAU;
    rotShell(s, cl * Math.cos(ang), sl, cl * Math.sin(ang));
    p = proj(R.x * r, R.y * r, R.z * r);
    if (p.z <= 0) { started = false; continue; }
    if (started) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); started = true; }
  }
  ctx.strokeStyle = '#eaf6ff';
  ctx.globalAlpha = 0.07 * em; ctx.lineWidth = 18; ctx.stroke();
  ctx.globalAlpha = 0.17 * em; ctx.lineWidth = 6; ctx.stroke();
  ctx.globalAlpha = 0.6 * em; ctx.lineWidth = 1.3; ctx.stroke();
  /* 交点星点：经纬线相交处一闪一闪的小亮点 */
  for (i = 0; i < MIDNODE.length; i++) {
    n = MIDNODE[i]; cl = Math.cos(n.lat); sl = Math.sin(n.lat);
    rotShell(s, cl * Math.cos(n.lon), sl, cl * Math.sin(n.lon));
    p = proj(R.x * r, R.y * r, R.z * r);
    if (p.z <= 0) continue;
    tw = 0.5 + 0.5 * Math.sin(T * n.tw + n.ph);
    sz = (1.4 + 2.4 * n.k) * (0.65 + 0.35 * tw);
    ctx.globalAlpha = clamp((0.25 + 0.6 * tw) * em * (0.4 + 0.6 * p.z / r), 0, 1);
    ctx.drawImage(sprites.white, p.x - sz, p.y - sz, sz * 2, sz * 2);
  }
  /* 经线电流：每条经线上一颗光点从一极滑到另一极，带一小段拖尾 */
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.6;
  for (i = 0; i < 24; i++) {
    lon = i / 24 * TAU;
    u = (T * 0.11 + i * 0.37) % 1;
    for (j = 0; j < 3; j++) {
      ph = (-75 + 150 * clamp(u - j * 0.03, 0, 1)) * Math.PI / 180;
      rotShell(s, Math.cos(ph) * Math.cos(lon), Math.sin(ph), Math.cos(ph) * Math.sin(lon));
      p = proj(R.x * r, R.y * r, R.z * r);
      if (j === 0) { x0 = p.x; y0 = p.y; z0 = p.z; } else if (j === 1) { x1 = p.x; y1 = p.y; }
    }
    if (z0 <= 0) continue;
    ctx.globalAlpha = clamp(0.5 * em * (0.35 + 0.65 * z0 / r), 0, 1);
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    sz = 3.4;
    ctx.globalAlpha = clamp(0.85 * em * (0.35 + 0.65 * z0 / r), 0, 1);
    ctx.drawImage(sprites.white, x0 - sz, y0 - sz, sz * 2, sz * 2);
  }
  ctx.lineCap = 'butt';
}
/* ===== 内核玻璃球的附加特效：边缘光晕、镜面高光、焦散纹、极光冠、环绕微粒 ===== */
var CAUS = [], AUR = [], ISPARK = [];
(function () {
  var r = mulberry32(2024), i, u, a, rad;
  for (i = 0; i < 12; i++) CAUS.push({ a0: r() * TAU, span: 0.8 + r() * 1.5, lat: (r() * 2 - 1) * 0.9, ph: r() * 50, sp: 0.3 + r() * 0.5, w: 2 + r() * 3 });
  for (i = 0; i < 34; i++) AUR.push({ lon: i / 34 * TAU, ph: r() * 40, sp: 0.4 + r() * 0.8, len: 0.16 + r() * 0.26 });
  for (i = 0; i < 46; i++) {
    u = r() * 2 - 1; a = r() * TAU; rad = Math.sqrt(1 - u * u);
    ISPARK.push({ ux: rad * Math.cos(a), uy: u, uz: rad * Math.sin(a), rr: 0.92 + r() * 0.32, ph: r() * TAU, tw: 1.2 + r() * 2.2, k: 0.6 + r() * 0.8 });
  }
})();
function drawInnerFx(s, em) {
  var i, j, c, n, r, Rr, cl, sl, lon, lat, p, started, u, sz, x0, y0, x1, y1, z0, t, sg, L;
  r = radiusOf(s); Rr = silR(r);
  ctx.lineCap = 'round';
  /* 边缘光晕：贴着一圈柔光，让玻璃球的轮廓发亮 */
  ctx.strokeStyle = 'rgb(' + s.rgb + ')';
  ctx.globalAlpha = 0.09 * em; ctx.lineWidth = Rr * 0.2;
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 1.02, 0, TAU); ctx.stroke();
  ctx.globalAlpha = 0.15 * em; ctx.lineWidth = Rr * 0.07;
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 1.01, 0, TAU); ctx.stroke();
  /* 左上高光弧：玻璃的镜面反射 */
  ctx.strokeStyle = '#fff3dc';
  ctx.globalAlpha = 0.22 * em; ctx.lineWidth = Math.max(4, Rr * 0.05);
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 0.93, -2.35, -1.55); ctx.stroke();
  ctx.globalAlpha = 0.5 * em; ctx.lineWidth = Math.max(1.2, Rr * 0.012);
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 0.93, -2.5, -1.35); ctx.stroke();
  /* 焦散纹：光在玻璃球面上流动的亮纹 */
  ctx.strokeStyle = 'rgb(255,214,150)';
  for (i = 0; i < CAUS.length; i++) {
    c = CAUS[i];
    ctx.beginPath(); started = false;
    for (j = 0; j <= 20; j++) {
      u = j / 20;
      lon = c.a0 + c.span * u + T * c.sp * 0.15;
      lat = c.lat + 0.24 * vnoise(c.ph + u * 3.1 + T * c.sp);
      cl = Math.cos(lat); sl = Math.sin(lat);
      rotShell(s, cl * Math.cos(lon), sl, cl * Math.sin(lon));
      p = proj(R.x * r, R.y * r, R.z * r);
      if (p.z <= 0) { started = false; continue; }
      if (started) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); started = true; }
    }
    ctx.globalAlpha = 0.07 * em; ctx.lineWidth = c.w * 3.2; ctx.stroke();
    ctx.globalAlpha = 0.3 * em; ctx.lineWidth = c.w * 0.5; ctx.stroke();
  }
  /* 极光冠：两极各一圈朝外飘的光柱 */
  for (sg = -1; sg <= 1; sg += 2) {
    for (i = 0; i < AUR.length; i++) {
      c = AUR[i];
      lon = c.lon + T * 0.08 * sg;
      lat = sg * 1.02; cl = Math.cos(lat); sl = Math.sin(lat);
      rotShell(s, cl * Math.cos(lon), sl, cl * Math.sin(lon));
      p = proj(R.x * r, R.y * r, R.z * r);
      x0 = p.x; y0 = p.y; z0 = p.z;
      L = 1.04 + c.len * (0.5 + 0.5 * vnoise(c.ph + T * c.sp));
      p = proj(R.x * r * L, R.y * r * L, R.z * r * L);
      x1 = p.x; y1 = p.y;
      if (z0 <= 0) continue;
      t = 0.5 + 0.5 * vnoise(c.ph + 3.3 + T * c.sp);
      ctx.strokeStyle = i % 3 === 0 ? 'rgb(255,150,190)' : 'rgb(255,206,140)';
      ctx.globalAlpha = 0.06 * em * t; ctx.lineWidth = 7;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.globalAlpha = 0.34 * em * t; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    }
  }
  /* 环绕微粒：贴着玻璃球外侧的一圈细碎闪光 */
  for (i = 0; i < ISPARK.length; i++) {
    n = ISPARK[i];
    rotShell(s, n.ux, n.uy, n.uz);
    p = proj(R.x * r * n.rr, R.y * r * n.rr, R.z * r * n.rr);
    t = 0.5 + 0.5 * Math.sin(T * n.tw + n.ph);
    sz = (1.2 + 2 * n.k) * (0.6 + 0.4 * t);
    ctx.globalAlpha = clamp((0.2 + 0.6 * t) * em * (p.z > 0 ? 1 : 0.35), 0, 1);
    ctx.drawImage(sprites.white, p.x - sz, p.y - sz, sz * 2, sz * 2);
  }
  ctx.lineCap = 'butt';
}
/* 工具卫星带的轨道：把这一层的赤道圈投影成折线，前半圈亮、后半圈淡 */
var RING = { n: 96, x: new Float32Array(97), y: new Float32Array(97), z: new Float32Array(97) }, RING_SPAN = 8;
function ringOf(s, r) {
  var j, a, p;
  for (j = 0; j <= RING.n; j++) {
    a = j / RING.n * TAU;
    rotShell(s, Math.cos(a), 0, Math.sin(a));
    p = proj(R.x * r, R.y * r, R.z * r);
    RING.x[j] = p.x; RING.y[j] = p.y; RING.z[j] = p.z;
  }
}
function drawShells() {
  var i, j, j0, a1, a2, s, Rr, g, em, a0, d, p, r, sz;
  /* 内核：玻璃感 —— 边缘最亮、中间透 */
  s = shells.inner;
  if (shown(s)) {
    em = emphOf(s); Rr = silR(radiusOf(s));
    g = ctx.createRadialGradient(cx, cy0, Rr * 0.25, cx, cy0, Rr);
    g.addColorStop(0, 'rgba(' + s.rgb + ',0.015)');
    g.addColorStop(0.7, 'rgba(' + s.rgb + ',' + (0.05 * em).toFixed(4) + ')');
    g.addColorStop(0.92, 'rgba(' + s.rgb + ',' + (0.26 * em).toFixed(4) + ')');
    g.addColorStop(1, 'rgba(' + s.rgb + ',' + (0.72 * em).toFixed(4) + ')');
    ctx.globalAlpha = 1; ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy0, Rr, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(' + s.rgb + ',' + (0.78 * em).toFixed(4) + ')'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy0, Rr, 0, TAU); ctx.stroke();
    drawInnerFx(s, em);
  }
  /* 中层：经纬网格线，每 15° 一条，两端渐隐 */
  if (shown(shells.middle)) { drawGraticule(shells.middle, emphOf(shells.middle)); drawMiddleFx(shells.middle, emphOf(shells.middle)); }
  /* 外环：粒子尘埃，两极稀赤道密 */
  s = shells.outer;
  if (shown(s)) {
    em = emphOf(s); r = radiusOf(s); Rr = silR(r);
    ctx.strokeStyle = 'rgba(' + s.rgb + ',' + (0.07 * em).toFixed(4) + ')'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy0, Rr, 0, TAU); ctx.stroke();
    for (i = 0; i < DUST.length; i++) {
      d = DUST[i];
      rotShell(s, d.ux, d.uy, d.uz);
      p = proj(R.x * r, R.y * r, R.z * r);
      ctx.globalAlpha = clamp(d.a * (0.55 + 0.45 * Math.sin(T * d.tw + d.ph)) * em * (p.z > 0 ? 1 : 0.4), 0, 1);
      sz = d.s * 1.9;
      ctx.drawImage(d.c ? sprites.note2 : sprites.white, p.x - sz, p.y - sz, sz * 2, sz * 2);
    }
  }
  /* 中层的工具卫星带：一条绕中层球壳的倾斜轨道，三段流光沿轨道滑动 */
  s = shells.tools;
  if (shown(s)) {
    em = emphOf(s); r = radiusOf(s); ringOf(s, r);
    ctx.strokeStyle = C.tool; ctx.lineWidth = 1;
    ctx.globalAlpha = 0.12 * em;
    ctx.beginPath(); ctx.moveTo(RING.x[0], RING.y[0]);
    for (i = 1; i <= RING.n; i++) ctx.lineTo(RING.x[i], RING.y[i]);
    ctx.stroke();
    ctx.globalAlpha = 0.34 * em;
    ctx.beginPath();
    for (i = 0; i < RING.n; i++) {
      if (RING.z[i] > 0 && RING.z[i + 1] > 0) { ctx.moveTo(RING.x[i], RING.y[i]); ctx.lineTo(RING.x[i + 1], RING.y[i + 1]); }
    }
    ctx.stroke();
    for (i = 0; i < 3; i++) {
      a0 = T * 0.05 + i * TAU / 3;
      j0 = Math.floor(((a0 / TAU) % 1 + 1) % 1 * RING.n);
      ctx.beginPath();
      for (j = 0; j < RING_SPAN; j++) {
        a1 = (j0 + j) % RING.n; a2 = (j0 + j + 1) % RING.n;
        ctx.moveTo(RING.x[a1], RING.y[a1]); ctx.lineTo(RING.x[a2], RING.y[a2]);
      }
      ctx.globalAlpha = 0.42 * em; ctx.lineWidth = 1.3; ctx.stroke();
      ctx.globalAlpha = 0.09 * em; ctx.lineWidth = 8; ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
/* 视频中的脸部少叠高亮，悬停或选中时照常高亮节点。 */
function fieldFaceDim(x, y) {
  if (!hasVideoBg()) return 1;
  var u = ((x - videoCrop.x) / videoCrop.w - 0.29) / 0.16;
  var v = ((y - videoCrop.y) / videoCrop.h - 0.42) / 0.24;
  return 0.28 + 0.72 * smooth(clamp((u * u + v * v - 0.42) / 0.70, 0, 1));
}
function fieldEmphasis(n) {
  return n.field && n !== selected && n !== hover ? n.faceDim : 1;
}
function projectNodes() {
  var i, j, n, st, s, N, cl, sl, a, p, m, sc;
  for (i = 0; i < nodes.length; i++) {
    n = nodes[i];
    sc = isoScale(n.shell);
    /* 钻入时半径会放大，别让节点穿到镜头后面去 */
    if (n.r * sc > CAM - 0.8) sc = (CAM - 0.8) / n.r;
    if (n.strip) {
      st = n.strip; s = n.shell; N = st.N; cl = Math.cos(st.lat); sl = Math.sin(st.lat);
      for (j = 0; j <= N; j++) {
        a = st.a0 + st.span * j / N;
        rotShell(s, cl * Math.cos(a), sl, cl * Math.sin(a));
        p = proj(R.x * n.r * sc, R.y * n.r * sc, R.z * n.r * sc);
        if (n.field) fitFieldPoint(p);
        st.px[j] = p.x; st.py[j] = p.y; st.pz[j] = p.z; st.pk[j] = p.k;
        if (j === (N >> 1)) { n.wx = R.x * n.r * sc; n.wy = R.y * n.r * sc; n.wz = R.z * n.r * sc; }
      }
      m = N >> 1;
      n.sx = st.px[m]; n.sy = st.py[m]; n.z = st.pz[m]; n.k = st.pk[m]; n.ready = true;
      if (n.field) n.faceDim = fieldFaceDim(n.sx, n.sy);
      continue;
    }
    rotShell(n.shell, n.ux, n.uy, n.uz);
    n.wx = R.x * n.r * sc; n.wy = R.y * n.r * sc; n.wz = R.z * n.r * sc;
    p = proj(n.wx, n.wy, n.wz);
    if (n.field) { fitFieldPoint(p); n.faceDim = fieldFaceDim(p.x, p.y); }
    n.sx = p.x; n.sy = p.y; n.z = p.z; n.k = p.k; n.ready = true;
  }
  core.sx = cx; core.sy = cy0; core.k = fov / CAM;
}
function drawLinks() {
  var i, L, A, B, f, a, p, mx, my, mz, ml, sc;
  ctx.lineWidth = 1;
  for (i = 0; i < links.length; i++) {
    L = links[i]; A = L.a; B = L.b;
    if (!shown(A.shell) || !shown(B.shell)) continue;
    /* 非当前层不画连线：只看当前层内部的连线 */
    if (S.level !== 0 && !(isCurrent(A.shell) && isCurrent(B.shell))) continue;
    sc = isoScale(A.shell);
    f = clamp((A.z + B.z) / (2 * L.r) * 0.5 + 0.5, 0, 1);
    a = ((L.kind === 'cross' ? 0.085 : 0.12) * (0.3 + 0.7 * f) + L.flash * 0.75) * (emphOf(A.shell) + emphOf(B.shell)) / 2;
    if (a < 0.012) continue;
    mx = (A.wx + B.wx) / 2; my = (A.wy + B.wy) / 2; mz = (A.wz + B.wz) / 2; ml = Math.hypot(mx, my, mz) || 1;
    p = proj(mx / ml * L.r * sc, my / ml * L.r * sc, mz / ml * L.r * sc);
    if (A.field || B.field) { fitFieldPoint(p); a *= Math.min(fieldEmphasis(A), fieldEmphasis(B)); }
    L.cx = p.x; L.cy = p.y;
    ctx.strokeStyle = L.flash > 0.04 ? L.color : '#9fb4e8';
    ctx.beginPath(); ctx.moveTo(A.sx, A.sy); ctx.quadraticCurveTo(L.cx, L.cy, B.sx, B.sy);
    if (f > 0.55) { ctx.globalAlpha = clamp(a * 0.18, 0, 1); ctx.lineWidth = 3; ctx.stroke(); ctx.lineWidth = 1; }
    ctx.globalAlpha = a > 1 ? 1 : a;
    ctx.stroke();
  }
}
function drawStrips() {
  var i, j, e, c, n, st, N, hl, front, a, w, mid, len, fs, chars, count, ii, tt, x, y, ang, depth, wMid, jx, ex, ey, dx, dy, dl, em, k, q, wsum, cnt, acc, span, d, rev, ci, sz, vis, u;
  ctx.lineCap = 'round';
  for (i = 0; i < nodes.length; i++) {
    n = nodes[i];
    if (!n.strip || !shown(n.shell)) continue;
    em = emphOf(n.shell) * fieldEmphasis(n);
    st = n.strip; N = st.N;
    hl = n.flash + pulseBoost(n.r) + (n === selected ? 0.7 : 0) + (n === hover ? 0.4 : 0) + n.reveal * 0.45;
    /* 按朝向整段描边：一段一次 stroke，避免圆头端点叠加出串珠 / 虚线感 */
    j = 0;
    while (j < N) {
      front = (st.pz[j] + st.pz[j + 1]) > 0;
      k = j; wsum = 0; cnt = 0;
      while (k < N && ((st.pz[k] + st.pz[k + 1]) > 0) === front) { wsum += Math.max(0.8, st.thick * st.pk[k]); cnt++; k++; }
      w = wsum / cnt * (1 + hl * 0.45);
      a = ((front ? 0.8 : 0.2) * (0.5 + 0.5 * n.weight) * (n.field ? 0.62 : 1) + hl * 0.28) * em;
      ctx.globalAlpha = clamp(a, 0, 1);
      ctx.strokeStyle = hl > 0.75 ? '#ffeccb' : n.color;
      ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(st.px[j], st.py[j]);
      for (q = j + 1; q <= k; q++) ctx.lineTo(st.px[q], st.py[q]);
      ctx.stroke();
      if (hl > 0.12) { ctx.globalAlpha = clamp(hl * 0.12, 0, 1); ctx.strokeStyle = n.color; ctx.lineWidth = w * 3.2; ctx.stroke(); }
      j = k;
    }
    /* 两端各一颗小光珠，不画卡片图标 */
    for (e = 0; e < 2; e++) {
      jx = e ? N : 0; ex = st.px[jx]; ey = st.py[jx]; dx = ex - cx; dy = ey - cy0; dl = Math.hypot(dx, dy) || 1;
      ctx.globalAlpha = (st.pz[jx] > 0 ? 0.9 : 0.25) * em; ctx.strokeStyle = n.color; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(ex - dx / dl * 4, ey - dy / dl * 4); ctx.lineTo(ex + dx / dl * 5, ey + dy / dl * 5); ctx.stroke();
      sz = Math.max(3.5, st.thick * st.pk[jx] * 2.4);
      ctx.globalAlpha = (st.pz[jx] > 0 ? 0.6 : 0.16) * em;
      ctx.drawImage(n.sprite, ex - sz, ey - sz, sz * 2, sz * 2);
    }
    /* 流光：一颗光点沿归档条滑过去 */
    u = (T * 0.22 + n.phase / TAU) % 1;
    j = Math.floor(u * N);
    if (j < N && st.pz[j] > 0) {
      tt = u * N - j;
      x = lerp(st.px[j], st.px[j + 1], tt); y = lerp(st.py[j], st.py[j + 1], tt);
      sz = Math.max(3.5, st.thick * st.pk[j] * 3.4);
      ctx.globalAlpha = clamp(0.85 * em, 0, 1);
      ctx.drawImage(n.sprite, x - sz, y - sz, sz * 2, sz * 2);
    }
    /* 归档条上的文字：默认不画；只有打开「标签」开关、且这一层是当前层时才写 */
    vis = S.labels && isCurrent(n.shell) ? 1 : 0;
    if (!vis) continue;
    mid = N >> 1;
    /* 累计弧长：文字按自然字宽排在条带中段，不硬拉满整条 */
    acc = 0;
    for (j = 0; j < N; j++) { st.acc[j] = acc; acc += Math.hypot(st.px[j + 1] - st.px[j], st.py[j + 1] - st.py[j]); }
    st.acc[N] = acc; len = acc;
    if (st.pz[mid] <= 0.3 * n.r || len < 26) continue;
    fs = clamp(9.5 * Math.sqrt(view.zoom), 9.5, 17);
    chars = String(n.data.text || '').split('');
    span = Math.min(len - 12, chars.length * fs * 1.06);
    count = Math.min(chars.length, Math.floor(span / (fs * 1.02)));
    if (count <= 0) continue;
    depth = clamp(st.pz[mid] / n.r, 0, 1); wMid = st.thick * st.pk[mid];
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = fs + 'px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = n === selected ? '#ffffff' : '#ffe6bd';
    /* 条带在屏幕上若是从右往左走，字序要倒过来，否则会读成反的 */
    rev = st.px[mid + 1] - st.px[mid] < 0;
    for (c = 0; c < count; c++) {
      ci = rev ? count - 1 - c : c;
      d = len / 2 + ((ci + 0.5) / count - 0.5) * span;
      ii = 0;
      while (ii < N - 1 && st.acc[ii + 1] < d) ii++;
      tt = clamp((d - st.acc[ii]) / Math.max(1e-3, st.acc[ii + 1] - st.acc[ii]), 0, 1);
      x = lerp(st.px[ii], st.px[ii + 1], tt); y = lerp(st.py[ii], st.py[ii + 1], tt);
      ang = Math.atan2(st.py[ii + 1] - st.py[ii], st.px[ii + 1] - st.px[ii]);
      if (Math.cos(ang) < 0) ang += Math.PI;
      ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
      ctx.globalAlpha = clamp((0.45 + 0.45 * depth + hl * 0.4) * em, 0, 1);
      ctx.fillText(chars[c], 0, -(wMid * 0.5 + fs * 0.75));
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'lighter';
  }
  ctx.lineCap = 'butt';
}
/* 代表性节点的图标：工具=钥匙，笔记=笔，记忆=卡片，其余（日记 / wiki）=书 */
/* 工具卫星的极简天体符号：六种之间只换内部图形 */
var GLYPHS = ['tri3', 'sq4', 'star5', 'hex6', 'spiral', 'rhomb'];
/* 极简天体符号：1.5px 白线、70% 不透明度、圆盘内居中；kind 取 0-5 */
function drawIcon(kind, x, y, s, alpha) {
  var i, a, r, m, rr2;
  ctx.save();
  ctx.translate(x, y); ctx.scale(s, s);
  ctx.globalAlpha = clamp(alpha, 0, 1) * 0.7;
  ctx.strokeStyle = '#ffffff'; ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 1.5 / s; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.beginPath();
  if (kind === 0) {
    /* 三点连线 */
    for (i = 0; i < 3; i++) { a = -Math.PI / 2 + i * TAU / 3; i ? ctx.lineTo(Math.cos(a) * 0.72, Math.sin(a) * 0.72) : ctx.moveTo(Math.cos(a) * 0.72, Math.sin(a) * 0.72); }
    ctx.closePath();
  } else if (kind === 1) {
    /* 四点方 */
    ctx.rect(-0.6, -0.6, 1.2, 1.2);
  } else if (kind === 2) {
    /* 五角 */
    for (i = 0; i < 10; i++) { a = -Math.PI / 2 + i * Math.PI / 5; r = i % 2 ? 0.32 : 0.78; i ? ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r) : ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r); }
    ctx.closePath();
  } else if (kind === 3) {
    /* 六芒 */
    for (i = 0; i < 3; i++) { a = -Math.PI / 2 + i * TAU / 3; i ? ctx.lineTo(Math.cos(a) * 0.8, Math.sin(a) * 0.8) : ctx.moveTo(Math.cos(a) * 0.8, Math.sin(a) * 0.8); }
    ctx.closePath();
    for (i = 0; i < 3; i++) { a = Math.PI / 2 + i * TAU / 3; i ? ctx.lineTo(Math.cos(a) * 0.8, Math.sin(a) * 0.8) : ctx.moveTo(Math.cos(a) * 0.8, Math.sin(a) * 0.8); }
    ctx.closePath();
  } else if (kind === 4) {
    /* 螺旋 */
    for (i = 0; i <= 44; i++) { a = i / 44 * TAU * 1.75; r = 0.12 + 0.68 * i / 44; i ? ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r) : ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r); }
  } else {
    /* 菱形 */
    ctx.moveTo(0, -0.82); ctx.lineTo(0.56, 0); ctx.lineTo(0, 0.82); ctx.lineTo(-0.56, 0); ctx.closePath();
  }
  ctx.stroke();
  /* 「三点」「四点」要把点读出来 */
  if (kind === 0 || kind === 1) {
    m = kind === 0 ? 3 : 4; rr2 = kind === 0 ? 0.72 : 0.85;
    for (i = 0; i < m; i++) { a = -Math.PI / 2 + i * TAU / m; ctx.beginPath(); ctx.arc(Math.cos(a) * rr2, Math.sin(a) * rr2, 0.15, 0, TAU); ctx.fill(); }
  }
  ctx.restore();
}
function drawNodes() {
  var i, n, depth, boost, em, Rr, dot, R2;
  for (i = 0; i < nodes.length; i++) {
    n = nodes[i];
    if (n.strip || !shown(n.shell)) continue;
    depth = clamp(n.z / n.r * 0.5 + 0.5, 0, 1);
    boost = n.flash + pulseBoost(n.r);
    em = emphOf(n.shell) * fieldEmphasis(n);
    Rr = n.size * n.k;
    if (n.layer === 'tool') {
      /* 工具卫星：圆盘 + 一套极简天体符号 */
      R2 = clamp(Rr * 2.4, 8, 14);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = clamp((0.5 + 0.4 * depth + boost * 0.4) * em, 0, 1);
      ctx.fillStyle = 'rgba(9,14,30,0.62)';
      ctx.beginPath(); ctx.arc(n.sx, n.sy, R2, 0, TAU); ctx.fill();
      ctx.globalAlpha = clamp(0.7 * em, 0, 1);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(n.sx, n.sy, R2, 0, TAU); ctx.stroke();
      drawIcon((n.gi | 0) % 6, n.sx, n.sy, R2 * 0.6, em);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp((0.1 + boost * 0.3) * em, 0, 1);
      ctx.drawImage(n.sprite, n.sx - R2 * 2.2, n.sy - R2 * 2.2, R2 * 4.4, R2 * 4.4);
    } else {
      /* 普通节点：默认只是一个 2–3px 的亮点加微光，不画名字、不画摘要 */
      ctx.globalAlpha = clamp((0.1 + boost * 0.22) * em, 0, 1);
      ctx.drawImage(n.sprite, n.sx - Rr * 2.8, n.sy - Rr * 2.8, Rr * 5.6, Rr * 5.6);
      dot = 1 + 0.5 * depth;
      ctx.globalAlpha = clamp((0.45 + 0.55 * depth + boost * 0.6) * em, 0, 1);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(n.sx, n.sy, dot, 0, TAU); ctx.fill();
    }
    if (n === selected || n === hover) {
      ctx.globalAlpha = 0.9 * em; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.arc(n.sx, n.sy, n.layer === 'tool' ? R2 + 4 : 8, 0, TAU); ctx.stroke();
    }
  }
}
/* 脑电波：二十面体顶点的收放靠它，值噪声叠加，不用正弦 */
function eegAt(t) { return vnoise(t * 1.9) * 0.62 + vnoise(t * 4.3 + 11.7) * 0.28; }
/* 思考：20 条噪声抖动的细弧线，绕着核心游走 */
function drawThinkArcs(k, amp) {
  var i, j, a, n, rr, ang, x, y;
  if (amp < 0.02) return;
  ctx.lineWidth = 1;
  for (i = 0; i < ARCS.length; i++) {
    a = ARCS[i];
    ctx.beginPath();
    for (j = 0; j <= 26; j++) {
      n = j / 26;
      rr = a.r * k * (1 + 0.12 * amp * vnoise(a.ph + n * 5.2 + T * a.sp));
      ang = a.a0 + n * a.span + T * 0.12 * (i % 2 ? 1 : -1);
      x = cx + Math.cos(ang) * rr; y = cy0 + Math.sin(ang) * rr * 0.86;
      j ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.strokeStyle = i % 3 === 0 ? '#eaf2ff' : C.eeg;
    ctx.globalAlpha = clamp(amp * (i % 3 === 0 ? 0.5 : 0.26), 0, 1);
    ctx.stroke();
  }
}
/* ===== 内核：中子星 —— 极小的白热星体 + 偶极磁力线 + 两极喷流，磁轴绕自转轴进动 ===== */
var NS = { tilt: 0.46, spin: 0.4, L: [1.7, 2.6, 3.8, 5.3], nphi: 6, seg: 26, m: [0, 1, 0], e1: [1, 0, 0], e2: [0, 0, 1] };
var NSX = new Float32Array(NS.L.length * NS.nphi * (NS.seg + 1)),
    NSY = new Float32Array(NS.L.length * NS.nphi * (NS.seg + 1)),
    NSZ = new Float32Array(NS.L.length * NS.nphi * (NS.seg + 1));
/* 磁轴 m 绕自转轴（世界 Y）进动；e1 / e2 是垂直于磁轴的一组正交基 */
function nsBasis(spin) {
  var st = Math.sin(NS.tilt), ct = Math.cos(NS.tilt), cs = Math.cos(spin), sn = Math.sin(spin), m = NS.m, e1 = NS.e1, e2 = NS.e2;
  m[0] = st * cs; m[1] = ct; m[2] = st * sn;
  e1[0] = sn; e1[1] = 0; e1[2] = -cs;
  e2[0] = -ct * cs; e2[1] = st; e2[2] = -ct * sn;
}
function drawCore() {
  var em = emphOf(core.shell), k = fov / CAM;
  var breathe = 1 + 0.05 * Math.sin(T * 2.1) + S.think * 0.12 + core.flash * 0.28;
  var RS = 0.075 * breathe, Rb = silR(RS), g, i, j, li, pi, base, a1, cph, sph, lam, cl, sl, rr, wx, wy, wz, p, pass, aura, t, sz, m, e1, e2, stretch, sg;
  if (em < 0.01) return;
  m = NS.m; e1 = NS.e1; e2 = NS.e2;
  nsBasis(T * NS.spin);
  /* 磁层随脑电波呼吸轻微收放 */
  stretch = 1 + 0.09 * eegAt(T) * (0.35 + S.think) + core.flash * 0.12;
  /* 外圈辉光：X 射线级别的蓝白 */
  ctx.globalCompositeOperation = 'lighter';
  aura = Rb * (6 + S.think * 1.5 + core.flash * 2);
  ctx.globalAlpha = clamp((0.22 + 0.16 * S.think + core.flash * 0.2) * em, 0, 1);
  ctx.drawImage(sprites.core2, cx - aura, cy0 - aura, aura * 2, aura * 2);
  aura = Rb * 3;
  ctx.globalAlpha = clamp((0.45 + 0.2 * S.think + core.flash * 0.25) * em, 0, 1);
  ctx.drawImage(sprites.core, cx - aura, cy0 - aura, aura * 2, aura * 2);
  /* 偶极磁力线：r = L·cos²λ，从一极出、绕一圈、回到另一极 */
  for (li = 0; li < NS.L.length; li++) for (pi = 0; pi < NS.nphi; pi++) {
    base = (li * NS.nphi + pi) * (NS.seg + 1);
    a1 = pi * TAU / NS.nphi + 0.3; cph = Math.cos(a1); sph = Math.sin(a1);
    for (j = 0; j <= NS.seg; j++) {
      lam = (-80 + 160 * j / NS.seg) * Math.PI / 180; cl = Math.cos(lam); sl = Math.sin(lam);
      rr = NS.L[li] * cl * cl * RS * stretch;
      wx = rr * (cl * cph * e1[0] + cl * sph * e2[0] + sl * m[0]);
      wy = rr * (cl * cph * e1[1] + cl * sph * e2[1] + sl * m[1]);
      wz = rr * (cl * cph * e1[2] + cl * sph * e2[2] + sl * m[2]);
      p = proj(wx, wy, wz);
      NSX[base + j] = p.x; NSY[base + j] = p.y; NSZ[base + j] = p.z;
    }
  }
  ctx.strokeStyle = 'rgb(150,214,255)'; ctx.lineWidth = 1;
  for (pass = 0; pass < 2; pass++) {
    ctx.globalAlpha = clamp((pass ? 0.5 : 0.16) * em, 0, 1);
    ctx.beginPath();
    for (li = 0; li < NS.L.length; li++) for (pi = 0; pi < NS.nphi; pi++) {
      base = (li * NS.nphi + pi) * (NS.seg + 1);
      for (j = 0; j < NS.seg; j++) {
        if (((NSZ[base + j] + NSZ[base + j + 1]) > 0) !== !!pass) continue;
        ctx.moveTo(NSX[base + j], NSY[base + j]); ctx.lineTo(NSX[base + j + 1], NSY[base + j + 1]);
      }
    }
    ctx.stroke();
  }
  /* 两极喷流：沿磁轴的一对细长光锥 */
  for (i = 0; i < 2; i++) {
    sg = i ? -1 : 1;
    for (j = 0; j < 12; j++) {
      t = j / 12;
      rr = RS * (1.15 + 6.2 * t) * stretch * sg;
      p = proj(m[0] * rr, m[1] * rr, m[2] * rr);
      sz = Rb * (0.45 + 1.5 * t);
      ctx.globalAlpha = clamp(0.62 * (1 - t) * (1 - t) * em * (p.z > 0 ? 1 : 0.45), 0, 1);
      ctx.drawImage(sprites.core, p.x - sz, p.y - sz, sz * 2, sz * 2);
    }
  }
  /* 星体：极小的白热球 */
  g = ctx.createRadialGradient(cx, cy0, 0, cx, cy0, Rb * 1.9);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.42, 'rgba(232,244,255,0.96)');
  g.addColorStop(0.72, 'rgba(160,214,255,0.5)');
  g.addColorStop(1, 'rgba(110,180,255,0)');
  ctx.globalAlpha = clamp(em, 0, 1); ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(cx, cy0, Rb * 1.9, 0, TAU); ctx.fill();
  /* 思考：核心呼吸 + 20 条噪声抖动的细弧线 */
  drawThinkArcs(k, S.think * em);
  ctx.globalAlpha = 1;
}

function drawEffects() {
  var i, j, q, t, e, a, n, ang, rr, sz, x, y, x0, y0, x1, y1, hx, hy, u0, u1, u, v, cxp, cyp, p, k0;
  k0 = fov / CAM;
  ctx.lineCap = 'round';
  for (i = 0; i < POOL_MAX; i++) {
    q = pool[i];
    if (!q.alive) continue;
    t = q.t;
    if (q.type === PT_PULSE) {
      /* 脉冲：一圈环向外扩散，环上带 12 个亮点 */
      a = q.strength * 0.24 * (1 - q.r / 3.6);
      if (a <= 0) continue;
      rr = silR(q.r);
      ctx.strokeStyle = q.color;
      ctx.globalAlpha = clamp(a, 0, 1); ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.arc(cx, cy0, rr, 0, TAU); ctx.stroke();
      ctx.globalAlpha = clamp(a * 0.2, 0, 1); ctx.lineWidth = 10; ctx.stroke();
      ctx.globalAlpha = clamp(a * 0.08, 0, 1); ctx.lineWidth = 28; ctx.stroke();
      sz = 3.2 + 2.2 * q.strength;
      ctx.globalAlpha = clamp(a * 2.4, 0, 1);
      for (j = 0; j < 12; j++) {
        ang = q.ph + j * TAU / 12;
        ctx.drawImage(sprites.white, cx + Math.cos(ang) * rr - sz, cy0 + Math.sin(ang) * rr - sz, sz * 2, sz * 2);
      }
      continue;
    }
    if (q.type === PT_BEAM) {
      /* 彗星形光束：头亮尾淡带拖尾 */
      if (!q.b) continue;
      if (q.a) { x0 = q.a.sx; y0 = q.a.sy; } else { p = proj(q.x, q.y, q.z); x0 = p.x; y0 = p.y; }
      x1 = q.b.sx; y1 = q.b.sy;
      e = smooth(clamp(t, 0, 1));
      hx = lerp(x0, x1, e); hy = lerp(y0, y1, e);
      ctx.strokeStyle = q.color;
      for (j = 0; j < 8; j++) {
        u1 = e - j * 0.035; u0 = e - (j + 1) * 0.035;
        if (u1 <= 0) break;
        if (u0 < 0) u0 = 0;
        ctx.globalAlpha = clamp((1 - j / 8) * 0.5, 0, 1);
        ctx.lineWidth = (1 - j / 8) * 3.2 + 0.6;
        ctx.beginPath(); ctx.moveTo(lerp(x0, x1, u0), lerp(y0, y1, u0)); ctx.lineTo(lerp(x0, x1, u1), lerp(y0, y1, u1)); ctx.stroke();
      }
      sz = 9;
      ctx.globalAlpha = clamp(Math.min(t * 6, 1) * (t > 0.85 ? (1 - t) / 0.15 : 1), 0, 1);
      ctx.drawImage(q.sprite, hx - sz, hy - sz, sz * 2, sz * 2);
      continue;
    }
    if (q.type === PT_BURST) {
      /* 返回：在卫星上炸开一圈小星点 */
      a = q.a;
      if (!a || !byId[a.id]) continue;
      n = q.n; e = easeOut(clamp(t, 0, 1));
      for (j = 0; j < n; j++) {
        ang = q.ph + j * TAU / n;
        rr = (5 + 26 * e) * (0.75 + 0.25 * ((j * 7) % 3));
        sz = (1 - t) * 3.4 + 0.8;
        ctx.globalAlpha = clamp((1 - t) * 0.9, 0, 1);
        ctx.drawImage(sprites.white, a.sx + Math.cos(ang) * rr - sz, a.sy + Math.sin(ang) * rr - sz, sz * 2, sz * 2);
      }
      continue;
    }
    if (q.type === PT_FLY) {
      /* 写入：星星从右栏面板飞进目标层 */
      a = q.a;
      if (!a || !byId[a.id]) continue;
      e = smooth(clamp(t, 0, 1));
      cxp = (q.x + a.sx) / 2 + (q.y - a.sy) * 0.2; cyp = (q.y + a.sy) / 2 - (q.x - a.sx) * 0.2;
      for (j = 0; j < 9; j++) {
        u = clamp(e - j * 0.04, 0, 1); v = 1 - u;
        x = v * v * q.x + 2 * v * u * cxp + u * u * a.sx;
        y = v * v * q.y + 2 * v * u * cyp + u * u * a.sy;
        sz = (1 - j / 9) * 8 + 1.5;
        ctx.globalAlpha = clamp((1 - j / 9) * 0.85, 0, 1);
        ctx.drawImage(j ? sprites.white : a.sprite, x - sz, y - sz, sz * 2, sz * 2);
      }
      continue;
    }
    if (q.type === PT_RIPPLE) {
      /* 落点涟漪 */
      a = q.a;
      if (!a || !byId[a.id]) continue;
      ctx.strokeStyle = q.color; ctx.lineWidth = 1.2;
      for (j = 0; j < 2; j++) {
        u = clamp(t * 1.25 - j * 0.22, 0, 1);
        if (u <= 0) continue;
        ctx.globalAlpha = clamp(Math.pow(1 - u, 1.4), 0, 1);
        ctx.beginPath(); ctx.arc(a.sx, a.sy, (4 + 34 * easeOut(u)) * (a.k / k0), 0, TAU); ctx.stroke();
      }
      continue;
    }
  }
  ctx.lineCap = 'butt';
}
function text(str, x, y, color, alpha, align, size) {
  ctx.font = (size || 11) + 'px ' + FONT;
  ctx.textAlign = align || 'left'; ctx.textBaseline = 'middle';
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(4,6,12,0.85)';
  ctx.strokeText(str, x, y);
  ctx.fillStyle = color; ctx.fillText(str, x, y);
}

/* 标签分级：全景只给最重要的少量标签，看哪一层就多给哪一层 */

/* 标签：默认全关；打开「标签」开关后，也只给当前层写名字 */
function drawLabels() {
  var i, n, depth, em, out;
  if (!S.labels) return;
  ctx.globalCompositeOperation = 'source-over';
  for (i = 0; i < nodes.length; i++) {
    n = nodes[i];
    if (n.strip || !shown(n.shell) || !isCurrent(n.shell)) continue;
    depth = clamp(n.z / n.r * 0.5 + 0.5, 0, 1);
    if (depth < 0.6) continue;
    em = emphOf(n.shell) * fieldEmphasis(n);
    out = n.sx >= cx ? 1 : -1;
    text(trunc(titleOf(n), 14), n.sx + out * 8, n.sy - 9, n.color, (0.35 + 0.5 * depth) * em, out > 0 ? 'left' : 'right', 11);
  }
  ctx.globalCompositeOperation = 'lighter';
}
function render() {
  cY = Math.cos(view.yaw); sY = Math.sin(view.yaw); cP = Math.cos(view.pitch); sP = Math.sin(view.pitch);
  fov = baseFov * view.zoom;
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  var withVideo = hasVideoBg();
  if (withVideo) ctx.clearRect(0, 0, W, H);
  else ctx.drawImage(bg, -BGM.x, -BGM.y, W + 2 * BGM.x, H + 2 * BGM.y);
  ctx.globalCompositeOperation = 'lighter';
  if (!withVideo) drawNebula();
  drawStars(withVideo);
  drawGalaxy();
  drawConstellations();
  drawShells();
  drawOuterNebula();
  projectNodes();
  drawMotes();
  drawLinks();
  drawStrips();
  drawNodes();
  if (shown(core.shell)) drawCore();
  drawEffects();
  glowPass();
  drawLabels();
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
}
function drawEeg() {
  var c = eegCtx, w = 480, h = 92, x, y, t, amp, i, act;
  c.clearRect(0, 0, w, h);
  c.strokeStyle = 'rgba(150,175,255,0.12)'; c.lineWidth = 1;
  c.beginPath(); c.moveTo(0, h / 2); c.lineTo(w, h / 2); c.stroke();
  amp = 0.14 + S.think * 0.62;
  c.beginPath();
  for (x = 0; x <= w; x += 2) {
    t = T * 1.6 + x * 0.028;
    y = Math.sin(t * 2.1) * 0.42 + Math.sin(t * 3.7 + 1.3) * 0.24 + Math.sin(t * 6.3 + 0.4) * 0.1;
    y = h / 2 - y * amp * h * 0.4;
    x ? c.lineTo(x, y) : c.moveTo(x, y);
  }
  c.strokeStyle = C.eeg; c.lineWidth = 6; c.globalAlpha = 0.18; c.stroke();
  c.globalAlpha = 1; c.lineWidth = 2; c.stroke();
  act = 0;
  act = Object.keys(calls).length ? 1 : 0;
  if (act > 0) {
    c.beginPath();
    for (x = 0; x <= w; x += 2) {
      t = T * 2.4 + x * 0.03;
      y = Math.sin(t) * 0.5 + Math.sin(t * 2.3 + 1) * 0.25;
      y = h * 0.84 - y * act * h * 0.1;
      x ? c.lineTo(x, y) : c.moveTo(x, y);
    }
    c.strokeStyle = C.tool; c.globalAlpha = 0.8; c.lineWidth = 1.5; c.stroke(); c.globalAlpha = 1;
  }
}

/* ===== 启动 ===== */
var last = performance.now(), slowAcc = 0, slowN = 0;
function frame(now) {
  var raw = Math.max(0, (now - last) / 1000), dt = Math.min(0.05, raw);
  last = now;
  /* 画质自适应：连续偏慢就降一档柔光，优先保证流畅 */
  if (Q.auto && Q.bloom > 0) {
    slowAcc += raw; slowN++;
    if (slowN >= 60) {
      if (slowAcc / slowN > 0.055) { if (Q.bloom === 2) { Q.bloom = 1; Q.nebula = false; } else Q.bloom = 0; updateGlowBtn(); }
      slowAcc = 0; slowN = 0;
    }
  }
  update(dt);
  render();
  drawEeg();
  requestAnimationFrame(frame);
}
build(EMPTY_WORLD);
resize();
void refreshMemory();
window.addEventListener('resize', resize);
requestAnimationFrame(frame);
if (/[?&]bg=0/.test(location.search)) setCharBg(false);
else syncVideo();
if (/[?&]q=low/.test(location.search)) setGlow(false);
else if (/[?&]q=high/.test(location.search)) { Q.auto = false; Q.bloom = 2; Q.nebula = true; }

window.StarMap = {
  version: '0.2-world',
  getState: function () { return { mode: S.mode, think: S.think, level: S.level, levelName: LEVELS[S.level].name, zoom: view.zoom, counts: counts(), calls: Object.keys(calls) }; },
  select: function (id) { select(id ? byId[id] || null : null); },
  resetView: resetView,
  setLevel: function (lv) { setLevel(lv); },
  tour: function (on) { if (on) startTour(); else stopTour(); },
  setGlow: function (on) { setGlow(!!on); },
  setCharBg: function (on) { setCharBg(!!on); },
  debug: function () { return { nodes: nodes, links: links, shells: shells, view: view, S: S, tour: tour, levels: LEVELS, Q: Q, bg: { video: bgVideo, ready: videoReady, enabled: S.charBg }, sectors: sectors, iso: iso }; }
};

})();
