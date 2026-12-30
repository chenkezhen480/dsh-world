// R4.1 七日天气笺：点击天气牌打开的非模态 DOM 浮层（奶油纸/木框/手写风），锚在牌上方、右缘对齐。
// 数据只走同源 ./weather?lat&lon&place（宿主代取 Open-Meteo；不直连）。缺 daily / 超时 → “暂时拿不到天气”+再看一次，静默。
// 地点不再写死：面板显示当前地点，顶部「改地址」展开内嵌搜索（宿主代理 ./weather/search）；选中后由 weather-live
// 保存并刷新（面板保留打开状态、按新地点重新拉七日）。没有地点时显示「暂无天气」+ 搜索区，绝不请求默认城市。
// 不绑 Esc（避免与 R3 整窗全屏的 Esc 退出冲突），不压暗、不锁滚屏、不调 dialog/fullscreen → 不挡全屏。
// R4.2：矮视口（如 640×360）面板 max-height + 内部滚动，不再越出视口；另给天气牌一个透明可聚焦按钮
// （Tab 到牌位，Enter/Space 开合；pointer-events:none 不抢鼠标，不改第 7 热区/hover 指针路径）。
// 新小屋适配（第④路）：模块本身不绑任何全局按键；Esc 由 weather-live.js 在 capture 阶段只在本面板打开时处理。
// weather-live.js 通过 place(bbox) 把面板/热键锚到 3D 天气牌投影附近，并在关闭后把焦点还给 canvas（见 onClose）。
import { WEATHER_ENDPOINT, FETCH_TIMEOUT_MS, ICONS, describeCode } from './weather-sign.js';
import { normalizeLocation, weatherEndpointUrl } from './weather-place.js';

export const PANEL_ID = 'weather-forecast';
export const PANEL_STYLE_ID = 'weather-forecast-style';
export const HOTKEY_ID = 'weather-forecast-hotkey';
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const CSS = `
#${PANEL_ID} { position: fixed; z-index: 56; left: 0; top: 0; width: 336px; max-width: calc(100vw - 24px); max-height: calc(100vh - 24px); max-height: calc(100dvh - 24px); overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; display: none; color: #553623; font-family: "KaiTi", "STKaiti", "Kaiti SC", "FangSong", "SimSun", serif; -webkit-user-select: none; user-select: none; }
#${HOTKEY_ID} { position: fixed; z-index: 57; padding: 0; margin: 0; border: 0; border-radius: 12px; background: transparent; pointer-events: none; cursor: default; }
#${HOTKEY_ID}:focus-visible { outline: 3px solid #FFF5DC; outline-offset: 2px; box-shadow: 0 0 0 6px rgba(255,226,168,.45), 0 0 14px rgba(255,226,168,.9); }
#${PANEL_ID}, #${PANEL_ID} * { box-sizing: border-box; }
#${PANEL_ID}.is-open { display: block; }
#${PANEL_ID} .wf-frame { padding: 9px; border-radius: 20px; background: linear-gradient(145deg, #BE8452 0%, #96603A 52%, #724628 100%); box-shadow: 0 20px 38px rgba(44,28,14,.36), 0 2px 0 rgba(255,234,196,.35) inset, 0 0 0 1px #5A371F; }
#${PANEL_ID} .wf-paper { position: relative; padding: 15px 16px 11px; border-radius: 12px; border: 1px solid #D9B884; background-color: #FBF1DD; background-image: radial-gradient(120% 90% at 15% 8%, rgba(255,253,247,.98), rgba(250,240,220,.96) 58%, rgba(242,226,196,.98)), repeating-linear-gradient(0deg, rgba(122,80,56,.035) 0 1px, transparent 1px 31px); box-shadow: inset 0 0 0 1px rgba(255,255,255,.72), inset 0 0 28px rgba(166,118,66,.13); overflow: hidden; }
#${PANEL_ID} .wf-paper::before { content: ""; position: absolute; right: 26px; top: -7px; width: 42px; height: 17px; border-radius: 3px; background: linear-gradient(180deg, rgba(244,212,165,.82), rgba(224,188,132,.78)); transform: rotate(2.5deg); box-shadow: 0 1px 2px rgba(80,50,20,.2); }
#${PANEL_ID} .wf-head { position: relative; padding: 0 82px 8px 2px; border-bottom: 1px solid rgba(151,112,72,.28); }
#${PANEL_ID} .wf-kicker { font-family: "Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,sans-serif; font-size: 9.5px; font-weight: 600; letter-spacing: .18em; color: #A07D56; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#${PANEL_ID} .wf-title { margin: 3px 0 0; font: 700 25px/1.2 "KaiTi","STKaiti","Kaiti SC","FangSong","SimSun",serif; letter-spacing: .06em; color: #5A3A22; }
#${PANEL_ID} .wf-title small { margin-left: 7px; font: 600 11px/1.2 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; letter-spacing: .06em; color: #9B7A57; }
#${PANEL_ID} .wf-close { position: absolute; right: 0; top: 1px; width: 28px; height: 28px; padding: 0; border: 1.5px solid #B99063; border-radius: 50%; background: #FFF9EC; color: #6B4527; font: 500 21px/1 "Microsoft YaHei",system-ui,sans-serif; cursor: pointer; box-shadow: 0 1px 2px rgba(80,50,20,.16); }
#${PANEL_ID} .wf-close:hover, #${PANEL_ID} .wf-close:focus-visible { background: #FFF1D3; border-color: #8E5832; outline: none; }
#${PANEL_ID} .wf-headrow, #${PANEL_ID} .wf-row { display: grid; grid-template-columns: 86px minmax(0,1fr) 46px 42px; align-items: center; column-gap: 4px; }
#${PANEL_ID} .wf-headrow { margin-top: 8px; padding: 0 2px 4px; font-family: "Microsoft YaHei","PingFang SC",system-ui,sans-serif; font-size: 9.5px; font-weight: 600; letter-spacing: .16em; color: #A88662; border-bottom: 1px dashed rgba(151,112,72,.28); }
#${PANEL_ID} .wf-headrow span:nth-child(3), #${PANEL_ID} .wf-headrow span:nth-child(4) { text-align: right; }
#${PANEL_ID} .wf-list { list-style: none; margin: 0; padding: 0; }
#${PANEL_ID} .wf-row { min-height: 35px; padding: 1px 2px; border-bottom: 1px dashed rgba(151,112,72,.24); }
#${PANEL_ID} .wf-row:last-child { border-bottom: 0; }
#${PANEL_ID} .wf-row.today { margin: 0 -6px; padding-left: 8px; padding-right: 8px; border-radius: 8px; background: linear-gradient(90deg, rgba(246,214,150,.42), rgba(246,214,150,.08)); border-bottom-color: rgba(151,112,72,.16); }
#${PANEL_ID} .wf-when { display: flex; flex-direction: column; justify-content: center; line-height: 1.15; min-width: 0; }
#${PANEL_ID} .wf-wd { font: 700 15px/1.15 "KaiTi","STKaiti","Kaiti SC","FangSong",serif; color: #5A3A22; white-space: nowrap; }
#${PANEL_ID} .wf-date { margin-top: 1px; font-family: "Microsoft YaHei","PingFang SC",system-ui,sans-serif; font-size: 10px; font-weight: 600; color: #A07D56; letter-spacing: .02em; }
#${PANEL_ID} .wf-sky { display: flex; align-items: center; gap: 4px; min-width: 0; }
#${PANEL_ID} .wf-ic { display: inline-flex; width: 27px; height: 27px; flex: none; }
#${PANEL_ID} .wf-ic svg { display: block; width: 100%; height: 100%; overflow: visible; }
#${PANEL_ID} .wf-cond { font: 700 14px/1.1 "KaiTi","STKaiti","Kaiti SC","FangSong",serif; color: #6B4527; white-space: nowrap; }
#${PANEL_ID} .wf-hi, #${PANEL_ID} .wf-lo { text-align: right; font-family: "Microsoft YaHei","PingFang SC",system-ui,sans-serif; font-size: 13.5px; font-weight: 700; font-variant-numeric: tabular-nums; }
#${PANEL_ID} .wf-hi { color: #8A3F2C; }
#${PANEL_ID} .wf-lo { color: #4F6A7D; }
#${PANEL_ID} .wf-msg { display: none; padding: 26px 10px 24px; text-align: center; font: 700 19px/1.6 "KaiTi","STKaiti","Kaiti SC","FangSong",serif; color: #6B4A30; }
#${PANEL_ID} .wf-msg.is-on { display: block; }
#${PANEL_ID} .wf-msg .wf-sub { display: block; margin-top: 4px; font: 400 11px/1.6 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; color: #A07D56; }
#${PANEL_ID} .wf-retry { display: inline-block; margin-top: 7px; padding: 4px 14px; border: 1px solid #C5A06E; border-radius: 999px; background: #FFF9EC; color: #6B4527; font: 600 12px/1.4 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; cursor: pointer; }
#${PANEL_ID} .wf-retry:hover, #${PANEL_ID} .wf-retry:focus-visible { background: #FFF0D2; border-color: #8E5832; outline: none; }
#${PANEL_ID} .wf-foot { margin-top: 5px; padding-top: 5px; border-top: 1px solid rgba(151,112,72,.18); text-align: right; font-family: "Microsoft YaHei","PingFang SC",system-ui,sans-serif; font-size: 9px; letter-spacing: .04em; color: #A88A68; }
#${PANEL_ID} .wf-address { position: absolute; right: 34px; top: 1px; height: 26px; padding: 0 9px; border: 1px solid #C5A06E; border-radius: 999px; background: #FFF9EC; color: #6B4527; font: 600 10.5px/1 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; letter-spacing: .02em; cursor: pointer; white-space: nowrap; }
#${PANEL_ID} .wf-address:hover, #${PANEL_ID} .wf-address:focus-visible, #${PANEL_ID} .wf-address[aria-expanded="true"] { background: #FFF0D2; border-color: #8E5832; outline: none; }
#${PANEL_ID} .wf-search { display: none; margin: 8px 0 2px; padding: 8px 9px 9px; border: 1px dashed rgba(151,112,72,.42); border-radius: 10px; background: rgba(255,250,238,.74); }
#${PANEL_ID} .wf-search.is-on { display: block; }
#${PANEL_ID} .wf-searchrow { display: flex; align-items: center; gap: 5px; }
#${PANEL_ID} .wf-input { flex: 1; min-width: 0; height: 29px; padding: 3px 8px; border: 1px solid #C5A06E; border-radius: 8px; background: #FFFDF6; color: #553623; font: 600 12px/1.2 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; outline: none; -webkit-user-select: text; user-select: text; }
#${PANEL_ID} .wf-input::placeholder { color: #B29B7F; font-weight: 400; }
#${PANEL_ID} .wf-input:focus { border-color: #8E5832; box-shadow: 0 0 0 2px rgba(213,166,99,.28); }
#${PANEL_ID} .wf-searchbtn, #${PANEL_ID} .wf-searchcancel { flex: none; height: 29px; padding: 0 9px; border: 1px solid #C5A06E; border-radius: 8px; background: #FFF9EC; color: #6B4527; font: 600 11.5px/1 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; cursor: pointer; }
#${PANEL_ID} .wf-searchbtn:hover, #${PANEL_ID} .wf-searchbtn:focus-visible, #${PANEL_ID} .wf-searchcancel:hover, #${PANEL_ID} .wf-searchcancel:focus-visible { background: #FFF0D2; border-color: #8E5832; outline: none; }
#${PANEL_ID} .wf-searchbtn:disabled { opacity: .55; cursor: default; }
#${PANEL_ID} .wf-searchmsg { margin-top: 5px; font: 500 10.5px/1.5 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; color: #A07D56; }
#${PANEL_ID} .wf-searchmsg:empty { display: none; }
#${PANEL_ID} .wf-results { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; max-height: 137px; overflow-y: auto; }
#${PANEL_ID} .wf-results[hidden] { display: none; }
#${PANEL_ID} .wf-result { display: block; width: 100%; text-align: left; padding: 5px 8px; border: 1px solid rgba(197,160,110,.7); border-radius: 8px; background: #FFFBF1; color: #5A3A22; font: 600 12px/1.35 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; cursor: pointer; }
#${PANEL_ID} .wf-result:hover, #${PANEL_ID} .wf-result:focus-visible { background: #FFF0D2; border-color: #8E5832; outline: none; }
@media (prefers-reduced-motion: reduce) { #${PANEL_ID} * { transition: none !important; animation: none !important; } }
`;

function validYmd(value) {
  if (typeof value !== 'string') return null;
  const m = YMD.exec(value);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  // setUTCFullYear (not Date.UTC) keeps years 0000–0099 literal and rejects rolled-over dates like 2026-02-30.
  const dt = new Date(0);
  dt.setUTCHours(0, 0, 0, 0);
  dt.setUTCFullYear(y, mo - 1, d);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d, serial: dt.getTime() };
}

/** 宿主 daily 的净化校验：四个数组都恰为 7、连续真实日期、数值有限且 max>=min。坏则 null（不抛）。 */
export function readDaily(payload) {
  try {
    const d = payload && typeof payload === 'object' ? payload.daily : null;
    if (!d) return null;
    if (typeof d !== 'object' || Array.isArray(d)) return null;
    const { time, weather_code, temperature_2m_max, temperature_2m_min } = d;
    const fields = [time, weather_code, temperature_2m_max, temperature_2m_min];
    if (!fields.every(Array.isArray)) return null;
    if ([time, weather_code, temperature_2m_max, temperature_2m_min].some((a) => a.length !== 7)) return null;
    let prev = null;
    for (let i = 0; i < 7; i++) {
      const p = validYmd(time[i]);
      if (!p) return null;
      if (prev !== null && p.serial - prev !== 86400000) return null;
      prev = p.serial;
      if (!isNum(weather_code[i]) || !isNum(temperature_2m_max[i]) || !isNum(temperature_2m_min[i])) return null;
      if (temperature_2m_max[i] < temperature_2m_min[i]) return null;
    }
    return {
      time: time.slice(),
      weather_code: weather_code.slice(),
      temperature_2m_max: temperature_2m_max.slice(),
      temperature_2m_min: temperature_2m_min.slice(),
    };
  } catch {
    return null;
  }
}

/** 上海当地“今天”的 YYYY-MM-DD（不依赖浏览器本地时区）。 */
export function shanghaiToday(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const year = get('year'), month = get('month'), day = get('day');
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch { /* fall through to the fixed offset */ }
  // Asia/Shanghai has been UTC+8 (no DST) since 1991; only used when Intl/time-zone data is unavailable.
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

/**
 * 地点当地“今天”的 YYYY-MM-DD：宿主 `timezone=auto` 会带回该地点的 `utcOffsetSeconds`，按它把“现在”换算成
 * 当地日期；没有偏移（旧宿主 / 老夹具）就沿用原来的上海时区兜底。
 */
export function localToday(now = new Date(), utcOffsetSeconds) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) return '';
  if (isNum(utcOffsetSeconds)) {
    try { return new Date(date.getTime() + Math.round(utcOffsetSeconds * 1000)).toISOString().slice(0, 10); }
    catch { /* fall through to the old fixed zone */ }
  }
  return shanghaiToday(date);
}

/** payload → 7 行 {date, dateText, weekday, badge, label, icon, cond, max, min}；daily 坏返回 null。 */
export function forecastDays(payload, { today, utcOffsetSeconds } = {}) {
  const d = readDaily(payload);
  if (!d) return null;
  const offset = isNum(utcOffsetSeconds) ? utcOffsetSeconds : (payload && isNum(payload.utcOffsetSeconds) ? payload.utcOffsetSeconds : undefined);
  const todayStr = today ?? localToday(new Date(), offset);
  const tp = validYmd(todayStr);
  const tSerial = tp ? tp.serial : null;
  // Math.round(-0.4) is -0 in JS; normalise it so the UI never shows "-0°".
  const roundTemp = (n) => { const r = Math.round(n); return r === 0 ? 0 : r; };
  const out = [];
  for (let i = 0; i < 7; i++) {
    const p = validYmd(d.time[i]);
    const weekday = WEEKDAYS[new Date(p.serial).getUTCDay()];
    const badge = tSerial === null ? '' : p.serial === tSerial ? '今天' : p.serial === tSerial + 86400000 ? '明天' : '';
    const max = roundTemp(d.temperature_2m_max[i]);
    const min = roundTemp(d.temperature_2m_min[i]);
    const info = describeCode(d.weather_code[i]);
    out.push({
      date: d.time[i], dateText: `${String(p.mo).padStart(2, '0')}·${String(p.d).padStart(2, '0')}`,
      weekday, badge, label: badge ? `${badge} · ${weekday}` : weekday,
      icon: info.icon, cond: info.label, max, min,
      aria: `${badge ? badge + '，' : ''}${weekday}，${p.mo}月${p.d}日，${info.label}，最高${max}度，最低${min}度`,
    });
  }
  return out;
}

function tempText(n) { return `${n}°`; }

/**
 * @param {object} options { fetchImpl, url, getUrl, location, searchUrl, timeoutMs, today, onClose, onSelectLocation }
 * - `getUrl()` 返回当前地点的实况+7日地址（weather-live 按当前 location 组装）；返回 null 表示还没有地点 → 不请求。
 * - `location` 是当前地点（{name,label,latitude,longitude,...}），用于显示与默认地址组装；`setLocation(loc)` 可更新。
 * - `onSelectLocation(candidate)`：在搜索列表里点中地点后调用（weather-live 负责保存 localStorage 并刷新）；
 *   不传时面板自己 `setLocation(candidate)`。
 * 控制器：open()/close()/toggle()/place(bbox)/refresh()/setLocation()/openSearch()/closeSearch()/isOpen。
 */
export function createWeatherForecastPanel({
  fetchImpl, url = WEATHER_ENDPOINT, getUrl, location = null, searchUrl = './weather/search',
  timeoutMs = FETCH_TIMEOUT_MS, today, onClose, onSelectLocation,
} = {}) {
  const doc = document;
  const oldRoot = doc.getElementById(PANEL_ID);
  if (oldRoot) oldRoot.remove();
  const oldStyle = doc.getElementById(PANEL_STYLE_ID);
  if (oldStyle) oldStyle.remove();
  const oldHotkey = doc.getElementById(HOTKEY_ID);
  if (oldHotkey) oldHotkey.remove();
  const style = doc.createElement('style');
  style.id = PANEL_STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);

  const root = doc.createElement('div');
  root.id = PANEL_ID;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'false');
  root.setAttribute('aria-labelledby', 'wf-title');
  root.setAttribute('aria-hidden', 'true');
  root.setAttribute('aria-busy', 'false');
  root.dataset.state = 'closed';
  root.hidden = true;
  const frame = doc.createElement('div'); frame.className = 'wf-frame';
  const paper = doc.createElement('div'); paper.className = 'wf-paper';
  const head = doc.createElement('div'); head.className = 'wf-head';
  const kicker = doc.createElement('div'); kicker.className = 'wf-kicker'; kicker.textContent = '天气笺';
  const title = doc.createElement('h2'); title.className = 'wf-title'; title.id = 'wf-title'; title.textContent = '未来七日';
  const titleSmall = doc.createElement('small'); titleSmall.textContent = '慢慢看天';
  title.append(titleSmall);
  const addressBtn = doc.createElement('button'); addressBtn.className = 'wf-address'; addressBtn.type = 'button'; addressBtn.textContent = '改地址'; addressBtn.setAttribute('aria-label', '改地址 · 搜索城市'); addressBtn.setAttribute('aria-expanded', 'false'); addressBtn.setAttribute('aria-controls', 'wf-search');
  const closeBtn = doc.createElement('button'); closeBtn.className = 'wf-close'; closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', '关闭七日天气笺'); closeBtn.textContent = '×';
  head.append(kicker, title, addressBtn, closeBtn);
  // 内嵌“改地址”搜索区：原生 input + 搜索按钮 + 结果列表（只走宿主代理的 ./weather/search，不直连外网）。
  const search = doc.createElement('div'); search.className = 'wf-search'; search.id = 'wf-search'; search.hidden = true; search.setAttribute('aria-busy', 'false');
  const searchRow = doc.createElement('div'); searchRow.className = 'wf-searchrow';
  const input = doc.createElement('input'); input.className = 'wf-input'; input.type = 'search'; input.id = 'wf-input'; input.placeholder = '输入城市名，如 苏州 / Changshu'; input.setAttribute('aria-label', '搜索城市名'); input.autocomplete = 'off'; input.spellcheck = false; input.enterKeyHint = 'search';
  const searchBtn = doc.createElement('button'); searchBtn.type = 'button'; searchBtn.className = 'wf-searchbtn'; searchBtn.textContent = '搜索';
  const cancelBtn = doc.createElement('button'); cancelBtn.type = 'button'; cancelBtn.className = 'wf-searchcancel'; cancelBtn.textContent = '收起'; cancelBtn.setAttribute('aria-label', '收起改地址');
  searchRow.append(input, searchBtn, cancelBtn);
  const searchResults = doc.createElement('div'); searchResults.className = 'wf-results'; searchResults.id = 'wf-results'; searchResults.setAttribute('role', 'group'); searchResults.setAttribute('aria-label', '城市搜索结果'); searchResults.hidden = true;
  const searchMsg = doc.createElement('div'); searchMsg.className = 'wf-searchmsg'; searchMsg.setAttribute('role', 'status'); searchMsg.setAttribute('aria-live', 'polite');
  search.append(searchRow, searchResults, searchMsg);
  const headrow = doc.createElement('div'); headrow.className = 'wf-headrow';
  for (const t of ['日子', '天气', '最高', '最低']) { const s = doc.createElement('span'); s.textContent = t; headrow.append(s); }
  const list = doc.createElement('ul'); list.className = 'wf-list'; list.id = 'wf-list';
  const msg = doc.createElement('div'); msg.className = 'wf-msg'; msg.hidden = true; msg.setAttribute('aria-live', 'polite'); msg.setAttribute('aria-atomic', 'true'); msg.setAttribute('role', 'status');
  const foot = doc.createElement('div'); foot.className = 'wf-foot'; foot.textContent = '数据来自 Open-Meteo';
  paper.append(head, search, headrow, list, msg, foot);
  frame.append(paper); root.append(frame);
  doc.body.append(root);

  // R4.2 可访问性：天气牌的键盘入口（透明按钮覆盖牌位；pointer-events:none，鼠标点击仍走 canvas 第 7 热区）。
  const hotkey = doc.createElement('button');
  hotkey.id = HOTKEY_ID; hotkey.type = 'button'; hotkey.className = 'wf-hotkey';
  hotkey.setAttribute('aria-label', '翻开天气笺 · 未来七天（天气牌）');
  hotkey.setAttribute('aria-controls', PANEL_ID);
  hotkey.setAttribute('aria-expanded', 'false');
  hotkey.hidden = true;
  hotkey.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggle(); });
  hotkey.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
  doc.body.append(hotkey);

  const doFetch = fetchImpl || ((input, init) => globalThis.fetch(input, init));
  let isOpen = false;
  let token = 0;
  let controller = null;
  let timer = 0;
  let lastDays = null;
  let lastBBox = null;
  let prevFocus = null;
  let destroyed = false;
  let currentLocation = normalizeLocation(location);
  let searchOpen = false;
  let searchToken = 0;
  let searchAbort = null;
  let choosing = false;

  const numericTimeout = Number(timeoutMs);
  const waitMs = Number.isFinite(numericTimeout) ? Math.max(1, numericTimeout) : FETCH_TIMEOUT_MS;

  /** 当前地点的天气地址：优先 getUrl()（weather-live 按 state.location 组装），否则按 location 自己组。 */
  function targetUrl() {
    try {
      if (typeof getUrl === 'function') { const u = getUrl(); if (u) return u; }
    } catch { /* fall through to the local location */ }
    return currentLocation ? weatherEndpointUrl(currentLocation) : null;
  }

  /** 顶部小字/页脚跟随当前地点；没有地点就不写地名（绝不写死任何城市）。 */
  function updatePlace() {
    const name = currentLocation ? (currentLocation.name || currentLocation.label || '') : '';
    const label = currentLocation ? (currentLocation.label || currentLocation.name || '') : '';
    kicker.textContent = name ? `${name} · 天气笺` : '天气笺';
    foot.textContent = label ? `${label} · 数据来自 Open-Meteo` : '数据来自 Open-Meteo';
  }
  updatePlace();

  let retryBtn = null;
  function renderMessage(text, { retry = false, sub = '', action = '', run = null } = {}) {
    retryBtn = null;
    // 先让 live region 可见、再换内容：读屏才会把「正在看天气… / 暂时拿不到天气」念出来。
    msg.hidden = false;
    msg.classList.add('is-on');
    msg.replaceChildren();
    const line = doc.createElement('div'); line.textContent = text;
    msg.append(line);
    if (sub) { const s = doc.createElement('span'); s.className = 'wf-sub'; s.textContent = sub; msg.append(s); }
    if (retry || action) {
      retryBtn = doc.createElement('button'); retryBtn.type = 'button'; retryBtn.className = 'wf-retry';
      retryBtn.textContent = retry ? '再看一次' : action;
      retryBtn.addEventListener('click', (e) => {
        e.preventDefault();
        if (retry) load();
        else if (typeof run === 'function') run();
      });
      msg.append(retryBtn);
    }
  }
  function setState(state) {
    root.dataset.state = state;
    if (state === 'loading') {
      list.hidden = true;
      renderMessage('正在看天气…');
      root.setAttribute('aria-busy', 'true');
    } else if (state === 'unavailable') {
      list.hidden = true;
      renderMessage('暂时拿不到天气', { retry: true, sub: '晚一点再看，天还在那儿' });
      root.setAttribute('aria-busy', 'false');
    } else if (state === 'no-location') {
      list.hidden = true;
      renderMessage('暂无天气', { action: '设置地点', sub: '点此设置地点', run: () => openSearch({ focus: true }) });
      root.setAttribute('aria-busy', 'false');
      showSearch({ focus: false });
    } else if (state === 'ready') {
      msg.classList.remove('is-on');
      msg.hidden = true;
      msg.replaceChildren();
      retryBtn = null;
      list.hidden = false;
      root.setAttribute('aria-busy', 'false');
    }
    // 内容高度变了：重新按牌上方贴齐，避免从 loading 短卡变成 ready 长卡后压住牌面。
    if (isOpen) place();
  }
  function renderDays(days) {
    list.replaceChildren();
    for (const d of days) {
      const li = doc.createElement('li');
      li.className = 'wf-row' + (d.badge === '今天' ? ' today' : '');
      li.setAttribute('aria-label', d.aria);
      const when = doc.createElement('span'); when.className = 'wf-when';
      const wd = doc.createElement('span'); wd.className = 'wf-wd'; wd.textContent = d.label;
      const date = doc.createElement('span'); date.className = 'wf-date'; date.textContent = d.dateText;
      when.append(wd, date);
      const sky = doc.createElement('span'); sky.className = 'wf-sky';
      const ic = doc.createElement('span'); ic.className = 'wf-ic'; ic.setAttribute('aria-hidden', 'true'); ic.innerHTML = ICONS[d.icon] || ICONS.partly;
      const cond = doc.createElement('span'); cond.className = 'wf-cond'; cond.textContent = d.cond;
      sky.append(ic, cond);
      const hi = doc.createElement('span'); hi.className = 'wf-hi'; hi.textContent = tempText(d.max);
      const lo = doc.createElement('span'); lo.className = 'wf-lo'; lo.textContent = tempText(d.min);
      li.append(when, sky, hi, lo);
      list.append(li);
    }
  }

  /* ---- 改地址：内嵌搜索（只请求宿主代理的同源 ./weather/search，不直连外网） ---- */
  function updateSearchMessage(text) { searchMsg.textContent = text || ''; }
  function setSearchBusy(busy) {
    searchBtn.disabled = !!busy;
    searchBtn.textContent = busy ? '找…' : '搜索';
    search.setAttribute('aria-busy', busy ? 'true' : 'false');
  }
  function cancelSearch() {
    searchToken++;
    try { searchAbort?.abort?.(); } catch { /* ignore */ }
    searchAbort = null;
    setSearchBusy(false);
  }
  function showSearch({ focus = false } = {}) {
    if (destroyed) return;
    searchOpen = true;
    search.hidden = false;
    search.classList.add('is-on');
    addressBtn.setAttribute('aria-expanded', 'true');
    if (focus) { try { input.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
  function hideSearch({ focusAddress = false } = {}) {
    if (!searchOpen) return;
    searchOpen = false;
    search.hidden = true;
    search.classList.remove('is-on');
    addressBtn.setAttribute('aria-expanded', 'false');
    cancelSearch();
    if (focusAddress) { try { addressBtn.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
  function openSearch({ focus = true } = {}) {
    if (destroyed) return;
    if (!searchOpen) showSearch({ focus: false });
    if (focus) { try { input.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
  function renderSearchResults(results) {
    searchResults.replaceChildren();
    const rows = Array.isArray(results) ? results : [];
    searchResults.hidden = rows.length === 0;
    for (const r of rows) {
      const btn = doc.createElement('button');
      btn.type = 'button'; btn.className = 'wf-result';
      btn.textContent = r.label || r.name || '';
      btn.title = btn.textContent;
      btn.addEventListener('click', (e) => { e.preventDefault(); chooseSearchResult(r); });
      searchResults.append(btn);
    }
  }
  function searchEndpointUrl(query) {
    try {
      const base = (typeof document !== 'undefined' && document.baseURI) || 'http://localhost/';
      const target = new URL(searchUrl || './weather/search', base);
      target.searchParams.set('q', query);
      return target.toString();
    } catch { return (searchUrl || './weather/search') + '?q=' + encodeURIComponent(query); }
  }
  function readSearchResults(payload) {
    const raw = payload && Array.isArray(payload.results) ? payload.results : [];
    const out = [];
    const seen = new Set();
    for (const entry of raw) {
      const loc = normalizeLocation(entry && typeof entry === 'object' ? { ...entry, source: 'search' } : entry);
      if (!loc) continue;
      const key = `${loc.name}|${loc.admin1}|${loc.country}|${loc.latitude.toFixed(2)},${loc.longitude.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(loc);
      if (out.length >= 6) break;
    }
    return out;
  }
  async function runSearch() {
    if (destroyed) return;
    const query = String(input.value || '').trim();
    if (!query) {
      cancelSearch();
      renderSearchResults([]);
      updateSearchMessage('先输入城市名，比如 苏州 / Changshu');
      try { input.focus(); } catch { /* ignore */ }
      return;
    }
    cancelSearch();
    const my = ++searchToken;
    let ac = null;
    try { ac = typeof AbortController === 'function' ? new AbortController() : null; } catch { ac = null; }
    searchAbort = ac;
    setSearchBusy(true);
    renderSearchResults([]);
    updateSearchMessage('正在找…');
    let searchTimer = 0;
    try {
      const timeout = new Promise((_, reject) => {
        searchTimer = setTimeout(() => {
          try { ac?.abort?.(); } catch { /* ignore */ }
          reject(new Error('search timeout'));
        }, waitMs);
      });
      const pending = (async () => {
        const response = await doFetch(searchEndpointUrl(query), {
          method: 'GET', credentials: 'same-origin', cache: 'no-store',
          headers: { accept: 'application/json' }, ...(ac ? { signal: ac.signal } : {}),
        });
        if (!response || !response.ok) throw new Error('search failed');
        return response.json();
      })();
      const payload = await Promise.race([pending, timeout]);
      if (my !== searchToken || destroyed) return;
      const results = readSearchResults(payload);
      renderSearchResults(results);
      updateSearchMessage(results.length ? '选一个地点：' : '没找到这个地方。换个词试试，英文/拼音也可以（Changshu、Suzhou）');
    } catch {
      if (my !== searchToken || destroyed) return;
      renderSearchResults([]);
      updateSearchMessage('暂时搜不到，稍后再试');
    } finally {
      if (searchTimer) clearTimeout(searchTimer);
      if (my === searchToken) { searchAbort = null; setSearchBusy(false); }
    }
  }
  async function chooseSearchResult(result) {
    if (choosing || destroyed) return;
    choosing = true;
    setSearchBusy(true);
    updateSearchMessage(`正在换到 ${result.label || result.name}…`);
    let ok = false;
    try {
      ok = typeof onSelectLocation === 'function'
        ? (await onSelectLocation(result)) !== false
        : (await setLocation(result)) !== false;
    } catch { ok = false; }
    choosing = false;
    if (destroyed) return;
    setSearchBusy(false);
    if (ok) {
      updateSearchMessage('');
      hideSearch();
    } else {
      updateSearchMessage('这个地点没换成，再选一个试试');
    }
  }

  function abortInflight() {
    token++;
    if (timer) { clearTimeout(timer); timer = 0; }
    try { controller?.abort?.(); } catch { /* ignore */ }
    controller = null;
  }

  async function load() {
    if (destroyed) return false;
    if (!currentLocation) { abortInflight(); setState('no-location'); return false; }
    const target = targetUrl();
    if (!target) { abortInflight(); setState('unavailable'); return false; }
    abortInflight();
    const my = token;
    setState('loading');
    let ac = null;
    try {
      ac = typeof AbortController === 'function' ? new AbortController() : null;
      controller = ac;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timer = 0;
          try { controller?.abort?.(); } catch { /* ignore */ }
          reject(new Error('forecast timeout'));
        }, waitMs);
      });
      // 整个交换（响应头 + JSON 正文）一起赛跑：body 卡住也会在 timeoutMs 后进入 unavailable，不会永远 loading。
      const pending = (async () => {
        const response = await doFetch(target, {
          method: 'GET', credentials: 'same-origin', cache: 'no-store',
          headers: { accept: 'application/json' }, ...(ac ? { signal: ac.signal } : {}),
        });
        if (!response || !response.ok) throw new Error('forecast failed');
        return response.json();
      })();
      const payload = await Promise.race([Promise.resolve(pending), timeout]);
      if (my !== token) return false;
      const days = forecastDays(payload, { today, utcOffsetSeconds: payload && payload.utcOffsetSeconds });
      if (!days) throw new Error('forecast incomplete');
      lastDays = days;
      renderDays(days);
      setState('ready');
      return true;
    } catch {
      if (my !== token) return false;
      setState('unavailable');
      return false;
    } finally {
      if (my === token) { if (timer) { clearTimeout(timer); timer = 0; } controller = null; }
    }
  }

  function placeHotkey() {
    const b = lastBBox;
    if (!b || !isNum(b.minX) || !isNum(b.minY)) { hotkey.hidden = true; return; }
    const maxX = isNum(b.maxX) ? b.maxX : b.minX + 24;
    const maxY = isNum(b.maxY) ? b.maxY : b.minY + 24;
    hotkey.hidden = false;
    hotkey.style.left = `${Math.round(Math.max(0, b.minX))}px`;
    hotkey.style.top = `${Math.round(Math.max(0, b.minY))}px`;
    hotkey.style.width = `${Math.round(Math.max(24, maxX - b.minX))}px`;
    hotkey.style.height = `${Math.round(Math.max(24, maxY - b.minY))}px`;
  }
  function place(bbox) {
    if (destroyed) return;
    if (bbox && typeof bbox === 'object' && isNum(bbox.maxX) && isNum(bbox.minY)) {
      lastBBox = { ...bbox, maxY: isNum(bbox.maxY) ? bbox.maxY : bbox.minY };
    }
    placeHotkey();
    if (!isOpen) return;
    const b = lastBBox;
    const vw = window.innerWidth || doc.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || doc.documentElement.clientHeight || 800;
    const w = root.offsetWidth || 336, h = root.offsetHeight || 392, m = 12;
    let left, top;
    if (b && isNum(b.maxX) && isNum(b.minY)) {
      left = Math.min(vw - w - m, Math.max(m, b.maxX - w));
      if (left < m) left = m;
      top = b.minY - h - 10;
      if (top < m) top = Math.min(vh - h - m, b.maxY + 10);
      top = Math.max(m, Math.min(vh - h - m, top));
    } else {
      left = vw - w - m; top = Math.max(m, vh - h - 160);
      if (left < m) left = m;
    }
    root.style.left = `${Math.round(left)}px`;
    root.style.top = `${Math.round(top)}px`;
  }
  function onResize() { if (isOpen) place(); }

  function open() {
    if (isOpen || destroyed) return;
    isOpen = true;
    prevFocus = doc.activeElement;
    root.hidden = false;
    root.classList.add('is-open');
    root.setAttribute('aria-hidden', 'false');
    hotkey.setAttribute('aria-expanded', 'true');
    place();
    try { closeBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
    // 没有地点：只显示「暂无天气」+ 搜索区，绝不请求任何默认城市。
    if (!currentLocation) { setState('no-location'); return; }
    load();
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    abortInflight();
    hideSearch();
    root.classList.remove('is-open');
    root.hidden = true;
    root.setAttribute('aria-busy', 'false');
    root.dataset.state = 'closed';
    msg.classList.remove('is-on');
    msg.hidden = true;
    retryBtn = null;
    // 先把焦点移出并让浮层消失，再置 aria-hidden，避免焦点留在 aria-hidden 子树里的警告。
    try { if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    prevFocus = null;
    root.setAttribute('aria-hidden', 'true');
    hotkey.setAttribute('aria-expanded', 'false');
    try { onClose?.(); } catch { /* ignore */ }
  }
  function toggle() { if (isOpen) close(); else open(); }
  function refresh() {
    if (!isOpen || destroyed) return Promise.resolve(false);
    if (!currentLocation) { setState('no-location'); return Promise.resolve(false); }
    return load();
  }
  /** 换地点（weather-live 保存/定位后调用，或搜索选中后自己调用）：更新标题页脚，面板开着就按新地点重拉七日。 */
  function setLocation(next) {
    currentLocation = normalizeLocation(next);
    updatePlace();
    hideSearch();
    if (!isOpen || destroyed) return Promise.resolve(false);
    if (!currentLocation) { abortInflight(); setState('no-location'); return Promise.resolve(false); }
    return load();
  }

  closeBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); close(); });
  addressBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (searchOpen) hideSearch({ focusAddress: true });
    else openSearch({ focus: true });
  });
  cancelBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); hideSearch({ focusAddress: true }); });
  searchBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); runSearch(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); runSearch(); }
  });
  window.addEventListener('resize', onResize);

  return {
    root, frame, paper, closeBtn, list, msg, hotkey, addressBtn, search, searchInput: input, searchBtn, searchResults, searchMsg,
    open, close, toggle, refresh, place, setLocation, openSearch, closeSearch: hideSearch,
    get isOpen() { return isOpen; },
    get state() { return root.dataset.state; },
    get days() { return lastDays; },
    get currentRetry() { return retryBtn; },
    get location() { return currentLocation; },
    get searchOpen() { return searchOpen; },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      close();
      abortInflight();
      window.removeEventListener('resize', onResize);
      msg.hidden = true;
      retryBtn = null;
      prevFocus = null;
      root.remove(); style.remove(); hotkey.remove();
    },
  };
}
