// 新小屋 · 第④路：真实天气 → 3D 天气牌，以及七日真实天气笺。
//
// - 地点不写死：先读本机保存（dsh.weather.location.v1）→ 没有就请宿主 `/weather/locate` 粗定位（公网 IP 优先、
//   系统时区兜底）→ 都拿不到就不请求天气，牌/面板显示「暂无天气」，绝不默认任何城市。
// - 改地址：面板内嵌搜索（宿主代理 Open-Meteo geocoding），选中后只存本机 localStorage（只用于天气），并按新地点
//   重新拉实况+7日、重画牌/写 window.__dshWeatherSource/snapshot/present。
// - 只读同源 ./weather（宿主 dsh-world 代取 Open-Meteo 并缓存）；绝不直连外网。
// - 5 分钟刷新一次；页面隐藏时不请求，回来时若已过刷新点就补取（createWeatherFeed 自带，动态 URL 取当前地点）。
// - 非 200 / 超时 / 字段不全：静默保留上次成功 source；还没有成功过就仍是「暂无天气」。
// - 天气牌点击只开七日笺，不 setFocus、不切镜头；Esc 只在本面板打开、且当前不是浏览器全屏时关闭。
// - 不写 console；所有事件回调都有 try/catch，坏数据/坏 DOM 不会冒到页面。
import { WEATHER_ENDPOINT, createWeatherFeed, parseLocal, readCurrent, viewModel } from './weather-sign.js';
import { createWeatherForecastPanel } from './weather-forecast.js';
import {
  LOCATION_STORAGE_KEY, normalizeLocation, readStoredLocation, writeStoredLocation,
  weatherEndpointUrl, resolveEndpointUrl, SEARCH_ENDPOINT, LOCATE_ENDPOINT,
} from './weather-place.js';

const READY_EVENT = 'new-cottage-ready';
const ACTION_EVENT = 'cottage:action';
const POLL_MS = 120;
const BRIDGE_TIMEOUT_MS = 60000;
/** 旧接口没有 utcOffsetSeconds 时 validAt 的兜底偏移（东八区）；新宿主都会给实际偏移。 */
const LEGACY_OFFSET_MS = 8 * 3600 * 1000;
/** 宿主 locate 内部最多 3×2.5s；前端再留 12 秒兜底。 */
const LOCATE_TIMEOUT_MS = 12000;
const CLICK_TOLERANCE = 5;
/** fallback 打开后，多久内把迟到的同一次点击 action 当作重复而不是「再点一次」去关。 */
const SAME_CLICK_ACTION_MS = 700;
/** fallback 前等主页面 watchClicks / hotspot 的同步处理跑完。 */
const FALLBACK_DELAY_MS = 70;

const state = {
  win: null,
  doc: null,
  api: null,
  bridge: null,
  panel: null,
  feed: null,
  feedGen: 0,
  source: null,
  feedState: 'idle',
  /** 当前地点 {name,label,latitude,longitude,admin1,country,source,timezone?}；null = 还没有地点（暂无天气）。 */
  location: null,
  /** idle | locating | ready | unavailable */
  locationState: 'idle',
  locatePromise: null,
  lastActionAt: -Infinity,
  fallbackOpenedAt: -Infinity,
  clickSeq: 0,
  down: null,
  anchorTimer: 0,
  anchorRaf: 0,
  anchorUntil: 0,
  booted: false,
  attached: false,
};

/* ------------------------------------------------------------------ *
 * 纯映射：host current → 新 weatherBoard 的 weatherSource
 * ------------------------------------------------------------------ */

const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Open-Meteo 的 `time` 是该地点当地的墙上时间（宿主用了 timezone=auto，没有偏移后缀）。
 * 返回绝对毫秒时间戳：有 `utcOffsetSeconds`（宿主按 Open-Meteo 的 utc_offset_seconds 带回）就用它，
 * 老接口/老夹具没有时退回东八区 +8；坏值回退到 now。
 */
export function validAtFrom(time, now = Date.now(), utcOffsetSeconds) {
  const p = parseLocal(time);
  if (!p) return now;
  const offsetMs = isNum(utcOffsetSeconds) ? utcOffsetSeconds * 1000 : LEGACY_OFFSET_MS;
  const ms = Date.UTC(p.y, p.mo - 1, p.d, p.hh, p.mm) - offsetMs;
  return Number.isFinite(ms) ? ms : now;
}

/**
 * host payload 的 current（readCurrent 校验过）→ weatherBoard.content() 读的结构。
 * `meta` 是这次的地点、时区和缓存状态：{ place, label, timezone, utcOffsetSeconds, stale }。
 * 宿主风速用 km/h。保留原有 windSpeed 的 m/s 单位，viewModel 直接使用原始读数。
 */
export function buildWeatherSource(current, now = Date.now(), meta = {}) {
  if (!current || typeof current !== 'object') return null;
  const { temperature_2m, relative_humidity_2m, wind_speed_10m, wind_direction_10m } = current;
  if (!isNum(temperature_2m) || !isNum(relative_humidity_2m) || !isNum(wind_speed_10m) || !isNum(wind_direction_10m)) return null;
  const info = meta && typeof meta === 'object' ? meta : {};
  const place = typeof info.place === 'string' ? info.place.trim() : '';
  const source = {
    mode: 'city',
    status: 'forecast',
    city: place,
    sample: false,
    error: info.stale === true,
    sampleTime: now,
    current: {
      temperature: temperature_2m,
      humidity: relative_humidity_2m,
      windSpeed: wind_speed_10m / 3.6,
      windDirection: wind_direction_10m,
      validAt: validAtFrom(current.time, now, info.utcOffsetSeconds),
    },
  };
  // 旧样例只有温湿度和风，不能用小屋的晴雨、时区或昼夜补齐城市实况。
  if (readCurrent({ current })) source.current.observation = viewModel(current, { place });
  if (typeof info.label === 'string' && info.label.trim()) source.cityLabel = info.label.trim();
  if (typeof info.timezone === 'string' && info.timezone.trim()) source.timezone = info.timezone.trim();
  if (isNum(info.utcOffsetSeconds)) source.utcOffsetSeconds = info.utcOffsetSeconds;
  return source;
}

/**
 * 没有地点 / 还没有过任何一次成功实况时的 source：牌面与手记据此显示「暂无天气」（lead 在牌面 builder 读
 * mode/status），不是“模拟天气”。`reason`: locating | no-location | loading | weather-unavailable。
 */
export function unavailableSource(reason = 'no-location', now = Date.now()) {
  return {
    mode: 'unavailable',
    status: 'unavailable',
    city: '',
    sample: false,
    error: true,
    reason: typeof reason === 'string' ? reason : 'unavailable',
    sampleTime: now,
  };
}

/** 和主页面 present() 一样的小时：固定 hour（?hour= / demo）优先，否则按世界时区取本地小时。 */
function hourFor(bridge, timeZone, now) {
  try {
    const fixed = bridge.getHour?.();
    if (typeof fixed === 'number' && Number.isFinite(fixed)) return fixed;
  } catch { /* fall through to the clock */ }
  try {
    // No default city: use the world's zone when the snapshot has one, else the browser's own zone.
    const parts = new Intl.DateTimeFormat('en-GB', {
      ...(timeZone ? { timeZone } : {}), hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(now));
    const hour = Number((parts.find((p) => p.type === 'hour') || {}).value);
    if (Number.isFinite(hour)) return hour;
  } catch { /* fall through to the browser clock */ }
  return new Date(now).getHours();
}

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

function errorText(error) {
  try { return String((error && error.message) || error); } catch { return 'unknown error'; }
}

function recordError(api, label, error) {
  try {
    if (api && Array.isArray(api.errors) && api.errors.length < 30) api.errors.push(label + ': ' + errorText(error));
  } catch { /* never throw from bookkeeping */ }
}

function installApi(w) {
  let box = null;
  try { box = w.__dshWeatherLive; } catch { /* ignore */ }
  if (!box || typeof box !== 'object') {
    box = {};
    try { w.__dshWeatherLive = box; } catch { /* frozen window: still works, just not exposed */ }
  }
  try {
    if (!Array.isArray(box.errors)) box.errors = [];
    if (typeof box.__booted !== 'boolean') box.__booted = false;
    if (typeof box.__booting !== 'boolean') box.__booting = false;
    if (!('panel' in box)) box.panel = null;
    if (!('feed' in box)) box.feed = null;
    if (!('source' in box)) box.source = null;
    if (!('location' in box)) box.location = null;
    if (!('locationState' in box)) box.locationState = 'idle';
    if (!('feedState' in box)) box.feedState = 'idle';
    if (typeof box.attached !== 'boolean') box.attached = false;
    if (typeof box.bridgeReady !== 'boolean') box.bridgeReady = false;
  } catch { /* ignore */ }
  return box;
}

function waitForBridge(w) {
  try {
    const now = w.__newCottage;
    if (now && now.ready) return Promise.resolve(now);
  } catch { /* ignore */ }
  return new Promise((resolve) => {
    let done = false;
    let timer = 0;
    let deadline = 0;
    const cleanup = () => {
      try { w.removeEventListener(READY_EVENT, check); } catch { /* ignore */ }
      if (timer) { clearInterval(timer); timer = 0; }
      if (deadline) { clearTimeout(deadline); deadline = 0; }
    };
    const finish = (value) => {
      if (done) return;
      done = true;
      cleanup();
      resolve(value);
    };
    const check = () => {
      try {
        const bridge = w.__newCottage;
        if (bridge && bridge.ready) finish(bridge);
      } catch { /* ignore */ }
    };
    try { w.addEventListener(READY_EVENT, check); } catch { /* ignore */ }
    timer = setInterval(check, POLL_MS);
    deadline = setTimeout(() => finish(null), BRIDGE_TIMEOUT_MS);
    check();
  });
}

/* ------------------------------------------------------------------ *
 * 把投影出来的 3D 天气牌锚到屏幕上（面板 / 透明热键）
 * ------------------------------------------------------------------ */

/** 屏幕上的兜底位置：右缘对齐、贴顶的「安全盒」；place() 会把它夹在视口里。 */
function safeBox(win) {
  const vw = win.innerWidth || win.document?.documentElement?.clientWidth || 1280;
  return { minX: Math.max(12, vw - 360), minY: 12, maxX: Math.max(24, vw - 12), maxY: 12 };
}

/**
 * 用 face 自己的世界矩阵投影四个角（bridge.project 是 scene 坐标，天气牌在 Z-up 的 world 里，
 * 直接传 [7.98,-4.24,0.58] 会偏到屏外；所以这里不依赖它）。只在牌可见、在屋外、且区域在视口内时返回。
 */
function projectedFaceRect(bridge) {
  try {
    const board = bridge && bridge.weatherBoard;
    const face = board && board.face;
    const camera = bridge.stage && bridge.stage.camera;
    const canvas = bridge.canvas;
    if (!face || !camera || !canvas) return null;
    if (board.board && board.board.visible === false) return null;
    if (typeof bridge.indoor === 'function' && bridge.indoor()) return null; // 室内视角：牌在屋外，不挂热键
    const box = canvas.getBoundingClientRect();
    if (!box || !(box.width > 0) || !(box.height > 0)) return null;
    face.updateWorldMatrix(true, false);
    if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
    const params = (face.geometry && face.geometry.parameters) || {};
    const w = isNum(params.width) ? params.width : 1.35;
    const h = isNum(params.height) ? params.height : 1.35 * 464 / 768;
    const v = face.position.clone();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const sx of [-0.5, 0.5]) {
      for (const sy of [-0.5, 0.5]) {
        v.set(sx * w, sy * h, 0);
        face.localToWorld(v);
        v.project(camera);
        if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z) || v.z < -1 || v.z > 1) return null;
        const x = box.left + (v.x + 1) / 2 * box.width;
        const y = box.top + (1 - v.y) / 2 * box.height;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!(maxX > minX) || !(maxY > minY)) return null;
    const vw = window.innerWidth || box.right || 1280;
    const vh = window.innerHeight || box.bottom || 800;
    // 至少一半落在视口里才拿来当锚点，避免面板追着屏外的牌跑。
    const visW = Math.max(0, Math.min(maxX, vw) - Math.max(minX, 0));
    const visH = Math.max(0, Math.min(maxY, vh) - Math.max(minY, 0));
    if (visW < (maxX - minX) * 0.5 || visH < (maxY - minY) * 0.5) return null;
    return {
      minX: Math.max(0, minX), minY: Math.max(0, minY),
      maxX: Math.min(vw, maxX), maxY: Math.min(vh, maxY),
    };
  } catch {
    return null;
  }
}

/** 面板打开期间跟着相机滑行（focus.to('weather') 是 450ms 的动画）重新锚定。 */
function trackAnchor(ms = 950) {
  const win = state.win;
  if (!win || !state.panel) return;
  state.anchorUntil = performance.now() + ms;
  if (state.anchorRaf) return;
  const step = () => {
    state.anchorRaf = 0;
    try {
      if (!state.panel || !state.panel.isOpen) return;
      const rect = projectedFaceRect(state.bridge);
      if (rect) {
        state.panel.place(rect);
      } else {
        state.panel.place(safeBox(state.win));
        if (state.panel.hotkey) state.panel.hotkey.hidden = true;
      }
    } catch (error) {
      recordError(state.api, 'anchor', error);
    }
    if (state.win && performance.now() < state.anchorUntil) {
      state.anchorRaf = state.win.requestAnimationFrame(step);
    }
  };
  state.anchorRaf = win.requestAnimationFrame(step);
}

/**
 * 保险丝：main 每 10 秒用新快照重建 state.life。若 merge hook 没生效（旧构建/其它接入方式），
 * 新 life 会丢掉 weatherSource，牌面又变回模拟天气。这里在发现丢失时把上次成功的 source 补回去并重画。
 * 正常（hook 生效）时 life.weatherSource === state.source，本函数每 700ms 只做一次引用比较，不触发任何绘制。
 */
function ensureSource() {
  const src = state.source;
  if (!src || !state.bridge) return;
  let snapshot = null;
  try { snapshot = state.bridge.getSnapshot?.(); } catch { snapshot = null; }
  const life = snapshot && snapshot.state && snapshot.state.life;
  if (!life || typeof life !== 'object' || life.weatherSource === src) return;
  life.weatherSource = src;
  try { state.api.source = src; } catch { /* ignore */ }
  if (state.bridge.weatherBoard && typeof state.bridge.weatherBoard.update === 'function') {
    try {
      state.bridge.weatherBoard.update(life, snapshot.timeZone, Date.now(), hourFor(state.bridge, snapshot.timeZone, Date.now()));
    } catch (error) { recordError(state.api, 'board-ensure', error); }
  }
  try { state.bridge.present?.(); } catch (error) { recordError(state.api, 'present-ensure', error); }
  try { state.bridge.redraw?.(); } catch { /* ignore */ }
}

/** 面板没开时，让透明热键（Tab 到牌位、Enter 开笺）跟着天气牌；牌不在屏上就隐藏它。 */
function syncHotkey() {
  const panel = state.panel;
  if (!panel || panel.isOpen) return;
  try {
    const rect = projectedFaceRect(state.bridge);
    if (rect) panel.place(rect);
    else if (panel.hotkey) panel.hotkey.hidden = true;
  } catch (error) {
    recordError(state.api, 'hotkey', error);
  }
}

/* ------------------------------------------------------------------ *
 * 面板开合 / focus / Esc
 * ------------------------------------------------------------------ */

function focusCanvas() {
  try {
    const canvas = state.bridge && state.bridge.canvas;
    if (!canvas || typeof canvas.focus !== 'function') return;
    if (!canvas.hasAttribute('tabindex')) canvas.setAttribute('tabindex', '0');
    canvas.focus({ preventScroll: true });
  } catch { /* ignore */ }
}

function handlePanelClose() {
  // 面板 close() 已把焦点还给打开前的那一个元素；只有它本来就是 body（点画布打开的情形）时才补到 canvas。
  try {
    const doc = state.doc || document;
    const active = doc.activeElement;
    const weak = !active || active === doc.body || active === doc.documentElement || active.isConnected === false;
    if (weak) focusCanvas();
  } catch { /* ignore */ }
  syncHotkey();
}

function openPanel({ anchor = true } = {}) {
  const { panel } = state;
  if (!panel || panel.isOpen) return false;
  try {
    panel.open();
  } catch (error) {
    recordError(state.api, 'open', error);
    return false;
  }
  // 天气木牌点击只开七日笺：绝不切镜头、推近或 focus 天气牌。
  if (anchor !== false) trackAnchor();
  return true;
}

function closePanel() {
  try { state.panel?.close(); } catch (error) { recordError(state.api, 'close', error); }
}

/** hotspot 的 `cottage:action`：第一次点开、再点关。同一个事件只绑定一次（见 attach）。 */
function onCottageAction(event) {
  try {
    let detail = null;
    try { detail = event && typeof event === 'object' ? event.detail : null; } catch { detail = null; }
    if (!detail || typeof detail !== 'object' || detail.kind !== 'weather') return;
    const now = performance.now();
    state.lastActionAt = now;
    const panel = state.panel;
    if (!panel) return;
    if (panel.isOpen) {
      // 若这次 action 只是同一击在 fallback 已开笺之后才到，不算「再点一下」。
      if (now - state.fallbackOpenedAt < SAME_CLICK_ACTION_MS) return;
      closePanel();
      return;
    }
    openPanel();
  } catch (error) {
    recordError(state.api, 'action', error);
  }
}

function onKeydown(event) {
  try {
    if (!state.panel || !state.panel.isOpen) return;
    if (event.key !== 'Escape' && event.key !== 'Esc') return;
    // 全屏时 Esc 归浏览器（退出全屏），绝不抢。
    if (state.doc.fullscreenElement) return;
    event.preventDefault();
    event.stopPropagation();
    closePanel();
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * 点击兜底：hotspot 没截到天气牌、主页面 watchClicks 自己切了 focus
 * ------------------------------------------------------------------ */

function onPointerDown(event) {
  try {
    const c = state.bridge && state.bridge.canvas;
    if (!c || event.target !== c) { state.down = null; return; }
    state.down = {
      x: event.clientX, y: event.clientY, button: event.button,
      focus: state.bridge.getFocus?.(),
      panelOpen: !!(state.panel && state.panel.isOpen),
    };
  } catch { state.down = null; }
}

function onPointerUp(event) {
  try {
    const down = state.down;
    state.down = null;
    const c = state.bridge && state.bridge.canvas;
    if (!down || !c || event.target !== c) return;
    if (down.button !== 0 || event.button !== 0) return;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_TOLERANCE) return;
    // 在主页面的 pointerup 处理之前（window capture）先 raycast，此时相机还没开始滑行。
    let hitBoard = false;
    try {
      const hits = state.bridge.raycastAt?.(event.clientX, event.clientY) || [];
      hitBoard = hits.some((hit) => hit && hit.group === 'weatherBoard');
    } catch { hitBoard = false; }
    state.clickSeq += 1;
    const seq = state.clickSeq;
    setTimeout(() => fallbackCheck(seq, hitBoard, down, 0), FALLBACK_DELAY_MS);
  } catch { /* ignore */ }
}

function fallbackCheck(seq, hitBoard, down, attempt) {
  try {
    const { bridge, panel } = state;
    if (!bridge || !panel) return;
    if (state.clickSeq !== seq) return;                      // 后面又点了一次，交给新点击
    const now = performance.now();
    if (now - state.lastActionAt < 420) return;              // hotspot 刚处理过这一击
    if (panel.isOpen) {
      // 面板本来就开着、这一击点在天气牌上，但没有 action 到达：兜底关掉。
      if (hitBoard && down.panelOpen) closePanel();
      return;
    }
    if (hitBoard) {
      // 兜底也只在原视角打开七日笺，不切镜头、不 focus 天气牌。
      state.fallbackOpenedAt = now;
      openPanel();
      return;
    }
    if (attempt < 3) setTimeout(() => fallbackCheck(seq, hitBoard, down, attempt + 1), 90);
  } catch (error) {
    recordError(state.api, 'fallback', error);
  }
}

/* ------------------------------------------------------------------ *
 * 取数 → 天气牌 / 手记
 * ------------------------------------------------------------------ */

/**
 * 把一份 source 同时写给 window.__dshWeatherSource、api.source、snapshot.state.life.weatherSource，并重画牌/手记。
 * 有地点且成功 → mode:'city'/status:'forecast'；没有地点/还没有成功实况 → mode:'unavailable'/status:'unavailable'
 * （lead 的牌面 builder 读它显示「暂无天气」）。若此刻还没有 snapshot/life（main 仍在首次取快照），source 已挂在
 * window.__dshWeatherSource 上，main 的 snapshot 合并会把它拼进 state.life，随后的 follow()/present() 就会画出来。
 */
function applySource(source) {
  state.source = source;
  try { state.api.source = source; } catch { /* ignore */ }
  try { state.win.__dshWeatherSource = source; } catch { /* ignore */ }

  const bridge = state.bridge;
  let snapshot = null;
  try { snapshot = bridge.getSnapshot?.(); } catch { snapshot = null; }
  const life = snapshot && snapshot.state && snapshot.state.life;
  if (life && typeof life === 'object') life.weatherSource = source;

  if (life && bridge.weatherBoard && typeof bridge.weatherBoard.update === 'function') {
    const now = Date.now();
    try {
      bridge.weatherBoard.update(life, snapshot.timeZone, now, hourFor(bridge, snapshot.timeZone, now));
    } catch (error) { recordError(state.api, 'board', error); }
    // 同步手记的城市实况。下一次 snapshot 由 main 的 merge hook 沿用 __dshWeatherSource。
    try { bridge.present?.(); } catch (error) { recordError(state.api, 'present', error); }
    try { bridge.redraw?.(); } catch { /* ignore */ }
  }
  return true;
}

/** 成功实况 → source：地点取当前 location 的短名（牌面 title）/全名（cityLabel），时区偏移用宿主带回的实际值。 */
function applyCurrent(current, meta) {
  const now = Date.now();
  const loc = state.location;
  const place = (loc && (loc.name || loc.label || '')) || (meta && typeof meta.place === 'string' ? meta.place : '');
  if (!place) return false;
  let source = null;
  try {
    source = buildWeatherSource(current, now, {
      place,
      label: loc && loc.label,
      timezone: (meta && meta.timezone) || (loc && loc.timezone),
      utcOffsetSeconds: meta && meta.utcOffsetSeconds,
      stale: meta && meta.stale,
    });
  } catch { source = null; }
  if (!source) return false;
  return applySource(source);
}

/** 没有地点 / 首次取数失败：写 unavailable（牌面显示暂无天气），不保留“模拟天气”的假 source。 */
function applyUnavailable(reason) {
  return applySource(unavailableSource(reason, Date.now()));
}

/* ------------------------------------------------------------------ *
 * 地点：本机保存 → 首次自动定位 → 面板改地址
 * ------------------------------------------------------------------ */

/** 带超时的同源 JSON GET（用于 /weather/locate 与 /weather/search）；失败 throw，由调用方静默处理。 */
async function fetchJson(url, timeoutMs) {
  const doFetch = (typeof window !== 'undefined' && typeof window.fetch === 'function') ? window.fetch.bind(window) : globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('fetch unavailable');
  let controller = null;
  try { controller = typeof AbortController === 'function' ? new AbortController() : null; } catch { controller = null; }
  let timer = 0;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { controller?.abort?.(); } catch { /* ignore */ }
        reject(new Error('request timed out'));
      }, Math.max(1, timeoutMs));
    });
    const response = await Promise.race([
      doFetch(url, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json' }, ...(controller ? { signal: controller.signal } : {}),
      }),
      timeout,
    ]);
    if (!response || !response.ok) throw new Error('request failed');
    return await Promise.race([response.json(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 请宿主粗定位：成功 → 规整后的 location（source:'ip'|'system'）；found:false / 失败 → null。 */
async function requestHostLocation() {
  try {
    const payload = await fetchJson(resolveEndpointUrl(LOCATE_ENDPOINT), LOCATE_TIMEOUT_MS);
    if (!payload || payload.found !== true) return null;
    return normalizeLocation({ ...payload, source: payload.source === 'system' ? 'system' : 'ip' });
  } catch { return null; }
}

/** 通过宿主代理搜索城市（供 API/测试；面板自己也是请求同一个 ./weather/search）。失败/空 → []。 */
export async function searchWeatherPlaces(query) {
  const q = typeof query === 'string' ? query.trim() : '';
  if (!q) return [];
  try {
    const url = new URL(resolveEndpointUrl(SEARCH_ENDPOINT));
    url.searchParams.set('q', q);
    const payload = await fetchJson(url.toString(), LOCATE_TIMEOUT_MS);
    if (!payload || !Array.isArray(payload.results)) return [];
    return payload.results
      .map((entry) => normalizeLocation(entry && typeof entry === 'object' ? { ...entry, source: 'search' } : entry))
      .filter(Boolean).slice(0, 6);
  } catch { return []; }
}

function markLocationState(locationState) {
  state.locationState = locationState;
  try { state.api.locationState = locationState; } catch { /* ignore */ }
}

/**
 * 采用一个地点：state.location + api.location + 本机 localStorage（只用于天气）+ 面板地点 + 启动新 feed。
 * 面板开着时 setLocation 会保留打开状态并把七日换成新地点的；牌面随后由 feed 拉到的实况更新。
 */
function establishLocation(location, { persist = true } = {}) {
  const loc = normalizeLocation(location);
  if (!loc) return false;
  const previous = state.location;
  state.location = loc;
  markLocationState('ready');
  try { state.api.location = loc; } catch { /* ignore */ }
  if (!previous || previous.latitude !== loc.latitude || previous.longitude !== loc.longitude || previous.name !== loc.name) {
    applyUnavailable('loading');
  }
  if (persist) writeStoredLocation(undefined, loc);
  try { state.panel?.setLocation?.(loc); } catch (error) { recordError(state.api, 'panel-location', error); }
  startFeed();
  return true;
}

/** 首次自动定位（没有本机保存时）：宿主 IP 粗定位 → 系统时区兜底；都拿不到 → 暂无天气 + 面板搜地点。 */
async function locateFromHost() {
  if (state.locatePromise) return state.locatePromise;
  markLocationState('locating');
  const gen = state.feedGen;
  state.locatePromise = (async () => {
    const loc = await requestHostLocation();
    if (gen !== state.feedGen) return false; // 等待定位时已经选了地点。
    if (loc) return establishLocation(loc, { persist: true });
    markLocationState('unavailable');
    try { state.api.location = null; } catch { /* ignore */ }
    state.feedState = 'unavailable';
    try { state.api.feedState = 'unavailable'; } catch { /* ignore */ }
    applyUnavailable('no-location');
    try { state.panel?.setLocation?.(null); } catch { /* ignore */ }
    return false;
  })();
  try { return await state.locatePromise; } finally { state.locatePromise = null; }
}

/** 改地址（面板搜索选中）或外部直接调：校验 → 存本机 → 更新面板 → 按新地点重拉实况 + 七日并重画牌。 */
async function selectLocation(candidate, source = 'search') {
  const raw = candidate && typeof candidate === 'object' ? { ...candidate, source: candidate.source || source } : candidate;
  const loc = normalizeLocation(raw);
  if (!loc) return false;
  return establishLocation(loc, { persist: true });
}

/**
 * 当前地点的 feed：每次换地点都新建一个（旧的先停、旧 generation 的迟到响应直接丢弃，防止把牌刷回旧地点）。
 * URL 用函数延迟取 `weatherEndpointUrl(state.location)`；5 分钟刷新 / 隐藏不刷 / 回来补取仍由 createWeatherFeed 负责。
 */
function startFeed() {
  try { state.feed?.stop?.(); } catch { /* ignore */ }
  const gen = ++state.feedGen;
  let feed = null;
  try {
    feed = createWeatherFeed({
      url: () => weatherEndpointUrl(state.location),
      onUpdate: (current, meta) => {
        if (gen !== state.feedGen) return false;
        return applyCurrent(current, meta);
      },
      onState: (info) => {
        if (gen !== state.feedGen) return;
        try {
          state.feedState = info && info.state;
          state.api.feedState = state.feedState;
          if (state.feedState === 'unavailable' || state.feedState === 'stale') {
            const source = state.source;
            if (source?.mode !== 'city') applyUnavailable('weather-unavailable');
            else if (!source.error) applySource({ ...source, error: true });
          }
        } catch { /* ignore */ }
      },
    });
  } catch (error) {
    recordError(state.api, 'feed-init', error);
    feed = null;
  }
  state.feed = feed;
  try { state.api.feed = feed; } catch { /* ignore */ }
  if (feed) { try { feed.start(); } catch (error) { recordError(state.api, 'feed-start', error); } }
  return feed;
}

/** api.refreshWeather：有地点 → 面板（开着时）与 feed 都按当前地点重取；没地点 → 再试一次自动定位。 */
async function refreshWeather() {
  if (!state.location) return locateFromHost();
  try { state.panel?.refresh?.(); } catch { /* ignore */ }
  return state.feed ? state.feed.refresh() : startFeed()?.refresh?.();
}

function attach() {
  if (state.attached) return;
  const { win, doc } = state;
  try {
    win.addEventListener(ACTION_EVENT, onCottageAction);
    win.addEventListener('keydown', onKeydown, true);
    win.addEventListener('pointerdown', onPointerDown, true);
    win.addEventListener('pointerup', onPointerUp, true);
    win.addEventListener('resize', () => {
      try {
        if (state.panel && state.panel.isOpen) {
          const rect = projectedFaceRect(state.bridge);
          if (rect) state.panel.place(rect); else state.panel.place(safeBox(win));
        }
        syncHotkey();
      } catch { /* ignore */ }
    });
    doc.addEventListener('visibilitychange', () => { if (!doc.hidden) setTimeout(() => { syncHotkey(); }, 60); });
  } catch (error) {
    recordError(state.api, 'listen', error);
    return;
  }
  state.attached = true;
  try { state.api.attached = true; state.api.bridgeReady = true; } catch { /* ignore */ }
  // 周期同步热键位置（只在面板关着时）+ 给可能丢 source 的新快照补线；开销很小。
  try {
    state.anchorTimer = setInterval(() => {
      if (doc.hidden) return;
      try { ensureSource(); } catch { /* ignore */ }
      syncHotkey();
    }, 500);
  } catch { /* ignore */ }
}

const bootPromise = (async () => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const w = window, d = document;
  state.win = w; state.doc = d;

  // 同一页面只启动一份（模块被异常重复 import 时也不会双开 / 双监听）。
  const existing = w.__dshWeatherLive;
  if (existing && (existing.__booting || existing.__booted)) return;
  const api = installApi(w);
  state.api = api;
  try { api.__booting = true; } catch { /* ignore */ }

  try {
    const bridge = await waitForBridge(w);
    if (!bridge) { recordError(api, 'bridge', 'window.__newCottage not ready'); return; }
    state.bridge = bridge;
    api.bridge = bridge;
    try { state.api.bridgeReady = true; } catch { /* ignore */ }

    // 让 canvas 能接住关闭面板后的焦点（不改变布局、不抢初始焦点）。
    try {
      const canvas = bridge.canvas;
      if (canvas && !canvas.hasAttribute('tabindex')) canvas.setAttribute('tabindex', '0');
    } catch { /* ignore */ }

    // 1) 七日笺（动态地址 + 改地址搜索；没有地点时显示暂无天气 + 搜索区，不请求默认城市）
    try {
      state.panel = createWeatherForecastPanel({
        getUrl: () => weatherEndpointUrl(state.location),
        searchUrl: SEARCH_ENDPOINT,
        onClose: handlePanelClose,
        onSelectLocation: (candidate) => selectLocation(candidate, 'search'),
      });
      api.panel = state.panel;
    } catch (error) {
      recordError(api, 'panel-init', error);
      state.panel = null;
    }

    // 2) 列表/热键/事件（只挂一次）
    attach();

    // 3) 地点：先读本机存的（只存本机、只给天气用）；没有就请宿主粗定位（IP 优先、系统时区兜底）；
    //    都拿不到 → 暂无天气（不请求任何默认城市）。feed 由 establishLocation() 按当前地点启动。
    const stored = readStoredLocation();
    if (stored) {
      establishLocation(stored, { persist: false });
    } else {
      applyUnavailable('locating');
      state.feedState = 'locating';
      try { api.feedState = 'locating'; } catch { /* ignore */ }
      await locateFromHost();
    }

    // focus/相机就绪后同步一次热键位置（首帧渲染完成前 projection 可能不可用，延迟再补）。
    syncHotkey();
    setTimeout(syncHotkey, 400);
    setTimeout(syncHotkey, 1500);
  } catch (error) {
    recordError(api, 'boot', error);
  } finally {
    state.booted = true;
    try { api.__booted = true; api.__booting = false; } catch { /* ignore */ }
  }
})();

/** 供 lead / 探针等待（不抛错）。 */
export const weatherLiveReady = bootPromise.catch(() => undefined);

// 让 lead 可以直接调；window.__dshWeatherLive 上另有 panel / feed / source / location / locationState / feedState / errors。
try {
  if (typeof window !== 'undefined') {
    const api = installApi(window);
    if (typeof api.openWeather !== 'function') api.openWeather = () => openPanel();
    if (typeof api.closeWeather !== 'function') api.closeWeather = () => closePanel();
    if (typeof api.refreshWeather !== 'function') api.refreshWeather = () => refreshWeather();
    if (typeof api.setLocation !== 'function') api.setLocation = (location) => selectLocation(location, 'search');
    if (typeof api.searchLocation !== 'function') api.searchLocation = (query) => searchWeatherPlaces(query);
    if (typeof api.relocateWeather !== 'function') api.relocateWeather = () => locateFromHost();
  }
} catch { /* ignore */ }
