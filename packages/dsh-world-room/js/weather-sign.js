// 天气 · 方案 B「角落小牌」——独立的小挂牌（不改 3D 光照/天气，也不和 js/weather.js 的雨丝混在一起）。
// 数据只读同源后端：./weather（由 dsh-world 宿主代取 Open-Meteo 并缓存；前端不直连外网）。
// 地点不再写死：由 weather-live.js 定位/改地址后，把坐标与显示名传给取数（`./weather?lat&lon&place`）。
// 任何失败都静默：首次失败没有牌；已经显示过就保留上次成功的数据；不弹错、不写 console、不挡点击。

/** 旧独立小牌没有地点上下文时的空显示名（不是默认城市）；新小屋由 weather-live.js 传入地点。 */
export const PLACE = '';
export const WEATHER_ENDPOINT = './weather';
/** 页面开着时每 5 分钟问一次；宿主那边缓存 10 分钟，所以牌子最多落后约 10 分钟。 */
export const REFRESH_MS = 5 * 60 * 1000;
/** 宿主 5 秒就超时；前端再留 8 秒兜底，避免一次请求永远挂着。 */
export const FETCH_TIMEOUT_MS = 8000;

/* ---------- 1. WMO weather code → 视觉族 + 短词 + 图标 ---------- */
// 短词按需求收敛为 晴 / 多云 / 阴 / 雾 / 雨 / 雪 / 雷雨 / 兜底(多云)；牌面只有 146px 宽，两字刚好，长词会挤出奶油面。
const CODE_TABLE = [
  { codes: [0], family: 'clear', label: '晴', icon: 'sun' },
  { codes: [1, 2], family: 'partly', label: '多云', icon: 'partly' },
  { codes: [3], family: 'overcast', label: '阴', icon: 'cloud' },
  { codes: [45, 48], family: 'fog', label: '雾', icon: 'fog' },
  { codes: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82], family: 'rain', label: '雨', icon: 'rain' },
  { codes: [71, 73, 75, 77, 85, 86], family: 'snow', label: '雪', icon: 'snow' },
  { codes: [95, 96, 99], family: 'thunder', label: '雷雨', icon: 'thunder' },
];
const FAMILY_FALLBACK = { family: 'partly', label: '多云', icon: 'partly' };

/** WMO code → { family, label, icon }；未知/坏值一律当“多云”（兜底），不抛错。 */
export function describeCode(code) {
  const n = typeof code === 'number' ? code : Number(code);
  if (code === null || code === undefined || code === '' || !Number.isFinite(n))
    return { ...FAMILY_FALLBACK };
  for (const row of CODE_TABLE)
    if (row.codes.includes(n))
      return { family: row.family, label: row.label, icon: row.icon };
  // 码表外但落在同一族区间里的 WMO 码也归到该族（兜底仍是多云）。
  if (n >= 51 && n <= 67) return { family: 'rain', label: '雨', icon: 'rain' };
  if (n >= 71 && n <= 77) return { family: 'snow', label: '雪', icon: 'snow' };
  if (n >= 80 && n <= 82) return { family: 'rain', label: '雨', icon: 'rain' };
  if (n >= 85 && n <= 86) return { family: 'snow', label: '雪', icon: 'snow' };
  if (n >= 95 && n <= 99) return { family: 'thunder', label: '雷雨', icon: 'thunder' };
  return { ...FAMILY_FALLBACK };
}

/* ---------- 2. 手绘风图标（48×48，统一棕色描边；无 emoji、无外链字体/图片） ---------- */
const INK = '#6B4527';
const ICON_ATTR = 'viewBox="0 0 48 48" aria-hidden="true" focusable="false" class="wi-svg"';
const SUN_BODY = `
    <g fill="none" stroke="${INK}" stroke-width="2.3" stroke-linecap="round">
      <path d="M24 4.2v4.4M24 39.4v4.4M4.2 24h4.4M39.4 24h4.4M10 10l3.1 3.1M34.9 34.9l3.1 3.1M38 10l-3.1 3.1M13.1 34.9L10 38"/>
    </g>
    <circle cx="24" cy="24" r="9.6" fill="#F8C85C" stroke="${INK}" stroke-width="2.3"/>
    <path d="M19.2 21.2c1.6-2.6 4.5-4 7.6-3.7" fill="none" stroke="#FFEDB8" stroke-width="2.1" stroke-linecap="round"/>
    <circle cx="20.5" cy="24.7" r="1.15" fill="${INK}"/><circle cx="27.5" cy="24.7" r="1.15" fill="${INK}"/>
    <path d="M22 27.4c1.1 1.1 2.9 1.1 4 0" fill="none" stroke="${INK}" stroke-width="1.5" stroke-linecap="round"/>
    <ellipse cx="17.3" cy="26.8" rx="1.9" ry="1.2" fill="#F09B7B" opacity=".72"/><ellipse cx="30.7" cy="26.8" rx="1.9" ry="1.2" fill="#F09B7B" opacity=".72"/>`;
const CLOUD_PATH = 'M12.2 34.8C7.8 34.8 4.5 31.9 4.5 28.1 4.5 24.8 6.9 22 10.3 21.3 11 16.7 14.7 13.4 19.4 13.4 23.7 13.4 27.2 15.7 29 19.2 29.8 18.9 30.7 18.7 31.6 18.7 35.7 18.7 39.1 21.8 39.1 25.7 39.1 30 35.8 33.3 31.4 33.3L31.2 34.8Z';
const CLOUD = `<path d="${CLOUD_PATH}" fill="#FDF6E7" stroke="${INK}" stroke-width="2.3" stroke-linejoin="round"/>
    <path d="M15.2 18.6c1.4-2.1 3.6-3.2 6-3.1" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" opacity=".9"/>`;
const CLOUD_SHADE = '<path d="M9.6 30.6c4.2 2 10.6 2.4 17 1.1 3-.6 5.8-1.6 8.2-3 .2 1.9-.5 3.6-2 4.8-1.1.9-2.5 1.4-4.4 1.4H12.2c-1.4 0-2.6-.7-2.6-2.1z" fill="#DDE9F0" opacity=".85"/>';
const RAIN_DROP = (y) => `<path d="M0 0c2 2.6 3 4.3 3 5.6a3 3 0 1 1-6 0C-3 4.3-2 2.6 0 0z" transform="translate(0 ${y})" fill="#8FB2DE" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>`;
const SNOW_FLAKE = (x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="#6F93BC" stroke-width="1.9" stroke-linecap="round">
      <path d="M0-4.2V4.2M-3.7-2.1L3.7 2.1M-3.7 2.1L3.7-2.1"/></g>`;

export const ICONS = {
  sun: `<svg ${ICON_ATTR}>${SUN_BODY}</svg>`,
  moon: `<svg ${ICON_ATTR}>
      <path d="M31.6 7.4c-8.6 1.7-15 9.3-15 18.4 0 8.3 5.7 15.2 13.4 17.2 1.5.4 3 .2 4.3-.4C27 41 21.3 34.6 21.3 26.9c0-8.5 6.9-15.5 15.2-16.2-1.4-1.9-3-3.2-4.9-3.3z" fill="#F7E3A2" stroke="${INK}" stroke-width="2.3" stroke-linejoin="round"/>
      <path d="M34.8 10.8c-1.9 1-3.5 2.5-4.7 4.3" fill="none" stroke="#FFF3C9" stroke-width="2" stroke-linecap="round"/>
      <path d="M36.6 21.6l1 3.1 3.1 1-3.1 1-1 3.1-1-3.1-3.1-1 3.1-1z" fill="#F8CE63" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>
      <circle cx="12.4" cy="13.2" r="1.3" fill="#F8CE63" stroke="${INK}" stroke-width="1"/>
      <circle cx="40.6" cy="33.2" r="1.1" fill="#F8CE63" stroke="${INK}" stroke-width="1"/></svg>`,
  cloud: `<svg ${ICON_ATTR}>${CLOUD}${CLOUD_SHADE}</svg>`,
  partly: `<svg ${ICON_ATTR}>
      <g fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round">
        <path d="M33 4.6v3.2M42.2 9.2l-2.3 2.3M43.6 18.4h-3.2M40 4l-2.3 2.3"/>
      </g>
      <circle cx="32" cy="15.4" r="6.2" fill="#F8C85C" stroke="${INK}" stroke-width="2.1"/>
      <g transform="translate(-1.5 6.5) scale(.9)">${CLOUD}${CLOUD_SHADE}</g></svg>`,
  'partly-night': `<svg ${ICON_ATTR}>
      <path d="M33.4 5.1c-5 1.1-8.7 5.6-8.7 11 0 4.7 3 8.8 7.2 10.3.9.3 1.9.2 2.8-.1-3.9-2-6.6-6-6.6-10.8 0-4.9 3.8-9 8.5-9.8-.8-1.1-1.9-1.9-3.2-1.9z" fill="#F7E3A2" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>
      <circle cx="39.6" cy="7.8" r="1.2" fill="#F8CE63" stroke="${INK}" stroke-width="1"/>
      <g transform="translate(-1.5 7.5) scale(.9)">${CLOUD}${CLOUD_SHADE}</g></svg>`,
  rain: `<svg ${ICON_ATTR}>${CLOUD}${CLOUD_SHADE}${RAIN_DROP(37.6)}<g transform="translate(18 41.4) scale(.92)">${RAIN_DROP(0)}</g><g transform="translate(33 38.6) scale(.96)">${RAIN_DROP(0)}</g></svg>`,
  snow: `<svg ${ICON_ATTR}>${CLOUD}${CLOUD_SHADE}${SNOW_FLAKE(15.6, 40.6, .86)}${SNOW_FLAKE(25, 42.6, .96)}${SNOW_FLAKE(35, 39.8, .84)}</svg>`,
  fog: `<svg ${ICON_ATTR}>
      <g transform="translate(-1 2) scale(.84)">${CLOUD}</g>
      <g fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round">
        <path d="M8 33.4h25M13.4 38.6h27.2M7.6 43.6h22"/>
      </g></svg>`,
  thunder: `<svg ${ICON_ATTR}>
      <g transform="translate(1 -1) scale(.92)">${CLOUD}${CLOUD_SHADE}</g>
      <path d="M26.6 30.4l-7.2 9.8h5.4l-2.8 7.6 8.4-10.8h-5.5l3.4-6.6z" fill="#F8CB5E" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/></svg>`,
};

/* ---------- 3. 数据校验 / 视图模型 ---------- */
const COMPASS = ['北风', '东北风', '东风', '东南风', '南风', '西南风', '西风', '西北风'];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const BEAUFORT_KMH = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/** 蒲福风级（km/h 分档）；4.2°C 之外的数值都按实数处理，坏值返回 null。 */
export function beaufort(kmh) {
  const v = Number(kmh);
  if (!Number.isFinite(v)) return null;
  for (let i = 0; i < BEAUFORT_KMH.length; i++)
    if (v < BEAUFORT_KMH[i]) return i;
  return 12;
}

/** 风向角度（度，北=0，顺时针）→ 八向中文；坏值返回 ''。 */
export function compass(deg) {
  const v = Number(deg);
  if (!Number.isFinite(v)) return '';
  return COMPASS[Math.round((((v % 360) + 360) % 360) / 45) % 8];
}

/** 'YYYY-MM-DDTHH:mm' 按数据本身的当地时刻解析，不依赖浏览器时区，也不取浏览器当前时间。 */
export function parseLocal(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(value || ''));
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3], hh = +m[4], mm = +m[5];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
  const date = new Date(y, mo - 1, d, hh, mm);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return { y, mo, d, hh, mm, date };
}

/**
 * 宿主返回的是 { place, current }；这里只认牌子要用的七个实况字段。缺一个、类型不对、时间不合法都当整份失败
 * （返回 null），由调用方静默保留上一次成功的数据或继续隐藏，绝不拼半块牌。
 */
export function readCurrent(payload) {
  const c = payload && typeof payload === 'object' ? payload.current : null;
  if (!c || typeof c !== 'object') return null;
  const { time, temperature_2m, relative_humidity_2m, is_day, weather_code, wind_speed_10m, wind_direction_10m } = c;
  if (!isFiniteNumber(temperature_2m) || !isFiniteNumber(relative_humidity_2m) || !isFiniteNumber(weather_code)
    || !isFiniteNumber(wind_speed_10m) || !isFiniteNumber(wind_direction_10m)) return null;
  if (is_day !== 0 && is_day !== 1) return null;
  if (!parseLocal(time)) return null;
  return { time, temperature_2m, relative_humidity_2m, is_day, weather_code, wind_speed_10m, wind_direction_10m };
}

/** 风：八向 + 蒲福风级，如“西南风 3级”。 */
export function windText(kmh, deg) {
  const dir = compass(deg);
  const level = beaufort(kmh);
  if (!dir && level == null) return '';
  return [dir, level == null ? '' : `${level}级`].filter(Boolean).join(' ');
}

/**
 * current（已通过 readCurrent）→ 牌面要显示的一切；纯函数，测试和浏览器共用。
 * options.place 是这次要显示的地名（不写死任何城市）；不传就是空串，绝不冒充某个城市。
 */
export function viewModel(current, options = {}) {
  const place = options && typeof options.place === 'string' ? options.place.trim() : PLACE;
  const info = describeCode(current.weather_code);
  const t = parseLocal(current.time);
  let tod;
  if (current.is_day === 0) tod = 'night';
  else if (t && (t.hh >= 17 || t.hh < 6)) tod = 'dusk';
  else tod = 'day';
  const night = tod === 'night';
  let icon = info.icon;
  if (icon === 'sun') icon = night ? 'moon' : 'sun';
  else if (icon === 'partly') icon = night ? 'partly-night' : 'partly';
  const temp = String(Math.round(current.temperature_2m));
  const wind = windText(current.wind_speed_10m, current.wind_direction_10m);
  const timeText = t ? `${String(t.hh).padStart(2, '0')}:${String(t.mm).padStart(2, '0')}` : '';
  const metaParts = [];
  if (timeText) metaParts.push(timeText);
  metaParts.push(`湿度 ${Math.round(current.relative_humidity_2m)}%`);
  if (wind) metaParts.push(wind);
  return {
    place,
    temp,
    tempRaw: current.temperature_2m,
    cond: info.label,
    family: info.family,
    icon,
    tod,
    weatherCode: current.weather_code,
    dateText: t ? `${t.mo}·${t.d} ${WEEKDAYS[t.date.getDay()]}` : '',
    timeText,
    meta: metaParts.join(' · '),
    wind,
    humidity: Math.round(current.relative_humidity_2m),
    ariaLabel: `${place ? place + ' ' : ''}天气：${info.label}，${String(Math.round(current.temperature_2m))}°C`,
  };
}

/* ---------- 4. 写入 DOM ---------- */
function setText(root, selector, text) {
  for (const el of Array.from(root.querySelectorAll(selector))) el.textContent = text;
}

/**
 * 按“正常 → compact → tight”试到内容不溢出 146px 的奶油面为止。只在真浏览器里量（隐藏/假 DOM 直接跳过）。
 * 极端数据（两位数温度 + “雷雨” + 100% 湿度 + 12级风）靠这几档也放得下，不会跑出牌面。
 */
function fitText(root) {
  const face = root.querySelector('.sign-face');
  const main = root.querySelector('.sign-main');
  const meta = root.querySelector('.sign-meta');
  if (!face || !main || !meta || typeof main.getBoundingClientRect !== 'function' || !main.clientWidth) return;
  const fits = () => {
    const fr = face.getBoundingClientRect();
    return main.scrollWidth <= face.clientWidth + 0.5
      && meta.scrollWidth <= face.clientWidth + 0.5
      && main.getBoundingClientRect().right <= fr.right + 0.5
      && meta.getBoundingClientRect().right <= fr.right + 0.5;
  };
  for (const fit of ['', 'compact', 'tight']) {
    root.dataset.fit = fit;
    if (fits()) return;
  }
}

/**
 * 把一份（已校验的）current 写进牌子：文本全部 textContent、图标只来自本文件的常量 SVG，然后显示牌子。
 * 数据不合法时什么也不动并返回 null；调用方据此保留上次数据/继续隐藏。
 */
export function hydrate(root, current, options = {}) {
  if (!root) return null;
  const data = readCurrent({ current });
  if (!data) return null;
  const vm = viewModel(data, options);
  root.dataset.family = vm.family;
  root.dataset.tod = vm.tod;
  root.dataset.weatherCode = String(vm.weatherCode);
  root.setAttribute('aria-label', vm.ariaLabel);
  setText(root, '[data-place]', vm.place);
  setText(root, '[data-temp]', vm.temp);
  setText(root, '[data-cond]', vm.cond);
  setText(root, '[data-date]', vm.dateText);
  setText(root, '[data-time]', vm.timeText);
  setText(root, '[data-meta]', vm.meta);
  for (const el of Array.from(root.querySelectorAll('[data-icon]'))) {
    el.innerHTML = ICONS[vm.icon] || ICONS.partly;
    el.dataset.iconName = vm.icon;
  }
  root.hidden = false;
  fitText(root);
  return vm;
}

/* ---------- 5. 取数 + 静默失败 ---------- */
/** 宿主响应里除 current/daily 外，还会带回这个地点的显示名、时区和当前 UTC 偏移（旧响应没有就当没有）。 */
function readWeatherMeta(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const timezone = typeof source.timezone === 'string' ? source.timezone : '';
  const offset = isFiniteNumber(source.utcOffsetSeconds) ? source.utcOffsetSeconds : undefined;
  const place = typeof source.place === 'string' ? source.place : '';
  return { place, timezone, ...(offset === undefined ? {} : { utcOffsetSeconds: offset }) };
}

/**
 * 一次同源 GET；8 秒兜底超时；非 200、JSON 坏、字段缺失都 throw 给 refresh 吞掉。
 * 成功时给出 `{ current, place, timezone, utcOffsetSeconds?, stale, url }`：current 是原样给牌子用的七字段，
 * 其余是“这是哪个地点/几点”的元数据（改地址后要用它判断该套哪个地点、按哪个时区算时间）。
 */
function requestWeatherData(doFetch, url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let controller = null;
    try { controller = typeof AbortController === 'function' ? new AbortController() : null; } catch { controller = null; }
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try { controller?.abort(); } catch { /* nothing to abort */ }
      finish(reject, new Error('weather request timed out'));
    }, Math.max(1, timeoutMs));
    let pending;
    try {
      pending = doFetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
    }
    catch (error) {
      finish(reject, error);
      return;
    }
    Promise.resolve(pending).then(async (response) => {
      if (!response || !response.ok) throw new Error('weather request failed');
      const payload = await response.json();
      const current = readCurrent(payload);
      if (!current) throw new Error('weather data incomplete');
      const stale = response.headers?.get?.('x-weather-cache') === 'stale';
      finish(resolve, { current, ...readWeatherMeta(payload), stale, url: typeof url === 'string' ? url : '' });
    }).catch((error) => finish(reject, error));
  });
}

/** The current reading only (older callers/tests). */
function requestWeather(doFetch, url, timeoutMs) {
  return requestWeatherData(doFetch, url, timeoutMs).then((data) => data.current);
}

/**
 * 小牌控制器（可注入 fetchImpl 方便 Node 测试）：
 * - 首次成功才移除 hidden；之前失败保持隐藏（没有牌，没有错误文案）。
 * - 成功后任何失败：保留上一次内容并标 data-state="stale"，不隐藏也不清空。
 * - 永不 throw、不写 console。
 */
export function createWeatherSign(root, options = {}) {
  const url = options.url || WEATHER_ENDPOINT;
  const place = typeof options.place === 'string' ? options.place : PLACE;
  const refreshMs = options.refreshMs ?? REFRESH_MS;
  const timeoutMs = options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
  const doFetch = options.fetchImpl || ((input, init) => globalThis.fetch(input, init));
  let lastCurrent = null;
  let lastAttempt = 0;
  let inflight = null;
  let timer = 0;
  let started = false;
  let onVisibility = null;

  async function refresh() {
    if (!root) return false;
    if (inflight) return inflight;
    lastAttempt = Date.now();
    inflight = (async () => {
      let current = null;
      try { current = await requestWeather(doFetch, url, timeoutMs); }
      catch { current = null; }
      if (current) {
        try {
          const shown = hydrate(root, current, { place });
          if (shown) {
            lastCurrent = current;
            root.dataset.state = 'ready';
            return true;
          }
        }
        catch { /* fall through: an unexpected DOM problem is a failure like any other */ }
      }
      if (lastCurrent) {
        root.hidden = false;
        if (root.dataset) root.dataset.state = 'stale';
        return false;
      }
      root.hidden = true;
      if (root.dataset) root.dataset.state = 'unavailable';
      return false;
    })();
    try { return await inflight; }
    finally { inflight = null; }
  }

  function start() {
    if (started || !root) return;
    started = true;
    refresh();
    if (typeof document === 'undefined') return; // Node 测试自己调 refresh()；不留下定时器
    timer = setInterval(() => { if (!document.hidden) refresh(); }, Math.max(1000, refreshMs));
    if (typeof document.addEventListener === 'function') {
      onVisibility = () => { if (!document.hidden && Date.now() - lastAttempt >= refreshMs) refresh(); };
      document.addEventListener('visibilitychange', onVisibility);
    }
  }

  function stop() {
    started = false;
    if (timer) { clearInterval(timer); timer = 0; }
    if (onVisibility && typeof document !== 'undefined') {
      try { document.removeEventListener('visibilitychange', onVisibility); } catch { /* nothing to remove */ }
    }
    onVisibility = null;
  }

  return {
    refresh,
    start,
    stop,
    get current() { return lastCurrent; },
    get lastAttempt() { return lastAttempt; },
  };
}

/* ---------- 5b. 可复用的取数控制器（R4：3D 牌用；不绑 DOM） ---------- */
/**
 * 与 createWeatherSign 同一套请求/超时/5 分钟刷新/静默降级，但只把成功的 current 交给 onUpdate。
 * `url` 可以是字符串，也可以是 `() => string | null`：每个地点一个动态 URL（由 weather-live 用当前地点组装）；
 * 返回 null 就是“还没有地点”，这次不请求、不默认任何城市。
 * onUpdate(current, meta) 的 meta 带 place / timezone / utcOffsetSeconds / stale / url；返回 false 或抛错按失败处理，
 * 之后保留 lastCurrent 并发出 stale。Node 测试可注入 fetchImpl。
 */
export function createWeatherFeed(options = {}) {
  const url = options.url ?? WEATHER_ENDPOINT;
  const refreshMs = options.refreshMs ?? REFRESH_MS;
  const timeoutMs = options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
  const doFetch = options.fetchImpl || ((input, init) => globalThis.fetch(input, init));
  let lastCurrent = null;
  let lastMeta = null;
  let lastAttempt = 0;
  let inflight = null;
  let timer = 0;
  let started = false;
  let onVisibility = null;
  const resolveUrl = () => {
    try { return typeof url === 'function' ? url() : url; } catch { return null; }
  };
  const notify = (state, current, meta) => {
    if (typeof options.onState === 'function') {
      try {
        const info = { state, current };
        if (meta && typeof meta === 'object') {
          info.place = meta.place;
          info.timezone = meta.timezone;
          if (isFiniteNumber(meta.utcOffsetSeconds)) info.utcOffsetSeconds = meta.utcOffsetSeconds;
        }
        options.onState(info);
      } catch { /* a silent panel must never throw */ }
    }
  };
  async function refresh() {
    if (inflight) return inflight;
    lastAttempt = Date.now();
    inflight = (async () => {
      let data = null;
      const target = resolveUrl();
      try { if (target) data = await requestWeatherData(doFetch, target, timeoutMs); }
      catch { data = null; }
      if (data) {
        let painted = false;
        try { painted = (await (options.onUpdate ? options.onUpdate(data.current, data) : true)) !== false; }
        catch { painted = false; }
        if (painted) {
          lastCurrent = data.current;
          lastMeta = data;
          notify(data.stale ? 'stale' : 'ready', data.current, data);
          return true;
        }
      }
      if (lastCurrent) {
        notify('stale', lastCurrent, lastMeta);
        return false;
      }
      notify('unavailable', null, null);
      return false;
    })();
    try { return await inflight; }
    finally { inflight = null; }
  }
  function start() {
    if (started) return;
    started = true;
    refresh();
    if (typeof document === 'undefined') return;
    timer = setInterval(() => { if (!document.hidden) refresh(); }, Math.max(1000, refreshMs));
    if (typeof document.addEventListener === 'function') {
      onVisibility = () => { if (!document.hidden && Date.now() - lastAttempt >= refreshMs) refresh(); };
      document.addEventListener('visibilitychange', onVisibility);
    }
  }
  function stop() {
    started = false;
    if (timer) { clearInterval(timer); timer = 0; }
    if (onVisibility && typeof document !== 'undefined') {
      try { document.removeEventListener('visibilitychange', onVisibility); } catch { /* nothing to remove */ }
    }
    onVisibility = null;
  }
  return {
    refresh,
    start,
    stop,
    get current() { return lastCurrent; },
    get lastAttempt() { return lastAttempt; },
  };
}

/* ---------- 6. 浏览器里自动挂上（页面里只有一块牌子；Node 里 import 不会启动） ---------- */
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const api = { PLACE, hydrate, viewModel, describeCode, readCurrent, createWeatherSign, ICONS, controller: null };
  api.refresh = () => (api.controller ? api.controller.refresh() : Promise.resolve(false));
  window.WeatherSign = api;
  const boot = () => {
    if (api.controller) return;
    const root = document.getElementById('weather-sign');
    if (!root) return;
    api.controller = createWeatherSign(root);
    api.controller.start();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
}
