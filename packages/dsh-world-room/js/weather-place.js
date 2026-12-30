// 天气地点的小工具：只描述“用来查天气的一个地点”（名字 + 经纬度 + 来源），负责校验、本机保存/读取和 URL 组装。
// - 不写死任何默认城市；没有地点就是没有地点（调用方显示“暂无天气”）。
// - 位置只存在本机 localStorage（key 见 LOCATION_STORAGE_KEY），只用于查天气；不发给天气之外的任何东西。
// - 不碰网络、不写 console、所有函数都不抛（localStorage 被禁用 / JSON 坏了都当“没存过”）。
import { WEATHER_ENDPOINT } from './weather-sign.js';

export const LOCATION_STORAGE_KEY = 'dsh.weather.location.v1';
export const SEARCH_ENDPOINT = './weather/search';
export const LOCATE_ENDPOINT = './weather/locate';

const LOCATION_SOURCES = new Set(['ip', 'system', 'search', 'manual']);

/** 去掉控制字符、压掉多余空白、截断长度；非字符串给 ''。 */
export function cleanPlaceText(value, max = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** `name, admin1, country`（重复的词只留一次，空的不留）：搜索结果的 label 和地点兜底 label 都用它。 */
export function buildPlaceLabel(name, admin1 = '', country = '') {
  const parts = [];
  for (const raw of [name, admin1, country]) {
    const text = cleanPlaceText(raw, 80);
    if (text && !parts.includes(text)) parts.push(text);
  }
  return parts.join(', ');
}

/**
 * 校验一份地点（来自 localStorage、/weather/locate、/weather/search 或面板）：经纬度必须有限且在合法范围内，
 * 名字缺了就用坐标当名字；label/admin1/country/source/timezone 规整成安全字符串。
 * 返回全新对象或 null；绝不抛。
 */
export function normalizeLocation(value) {
  if (!value || typeof value !== 'object') return null;
  const latitude = typeof value.latitude === 'number' ? value.latitude : Number(value.latitude);
  const longitude = typeof value.longitude === 'number' ? value.longitude : Number(value.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  const name = cleanPlaceText(value.name, 80) || cleanPlaceText(value.label, 80) || `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
  const admin1 = cleanPlaceText(value.admin1, 80);
  const country = cleanPlaceText(value.country, 80);
  const label = cleanPlaceText(value.label, 160) || buildPlaceLabel(name, admin1, country);
  const sourceText = cleanPlaceText(value.source, 16).toLowerCase();
  const source = LOCATION_SOURCES.has(sourceText) ? sourceText : 'manual';
  const timezone = cleanPlaceText(value.timezone, 64);
  return {
    name, label, latitude, longitude, admin1, country, source,
    ...(timezone ? { timezone } : {}),
  };
}

/** 可用的 localStorage，拿不到（禁用/无 window）返回 null。 */
function defaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch { /* access can throw when storage is blocked */ }
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch { /* ignore */ }
  return null;
}

/** 读本机存的地点：没有 / 坏 JSON / 校验不过 → null（当“首次”处理，去自动定位）。 */
export function readStoredLocation(storage) {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    if (!store || typeof store.getItem !== 'function') return null;
    const raw = store.getItem(LOCATION_STORAGE_KEY);
    if (!raw) return null;
    return normalizeLocation(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 把地点写进本机 localStorage（只用于天气）；写失败返回 false，不抛。 */
export function writeStoredLocation(storage, location) {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    const loc = normalizeLocation(location);
    if (!store || typeof store.setItem !== 'function' || !loc) return false;
    store.setItem(LOCATION_STORAGE_KEY, JSON.stringify(loc));
    return true;
  } catch {
    return false;
  }
}

/** 把同源相对地址（`./weather/search`）按页面地址解析成绝对 URL；没有 document 时用 localhost 占位（测试用）。 */
export function resolveEndpointUrl(path, base) {
  try {
    let href = base;
    if (!href && typeof document !== 'undefined' && document.baseURI) href = document.baseURI;
    if (!href) href = 'http://localhost/';
    return new URL(path, href).toString();
  } catch {
    return path;
  }
}

/**
 * 当前地点的实况 + 7 日 URL：`./weather?lat=..&lon=..&place=..`（searchParams 负责编码，绝不拼字符串）。
 * 没有合法地点返回 null —— 调用方据此不请求任何默认城市。
 */
export function weatherEndpointUrl(location, base) {
  const loc = normalizeLocation(location);
  if (!loc) return null;
  try {
    const url = new URL(resolveEndpointUrl(WEATHER_ENDPOINT, base));
    url.searchParams.set('lat', String(loc.latitude));
    url.searchParams.set('lon', String(loc.longitude));
    url.searchParams.set('place', loc.name);
    return url.toString();
  } catch {
    return null;
  }
}
