// Weather proxy for the cottage. The page only talks to its own origin (`<world>/room/weather*`); the host asks
// Open-Meteo for the coordinates the reader picked. There is no default city: `/weather` without coordinates is a
// 400, and `/weather/locate` deliberately answers `{found:false}` so a first-time reader chooses a place by hand
// instead of the host guessing from an IP address or a timezone table. Nothing is written to disk and no request
// headers, IP addresses or access logs are kept here; only a bounded in-memory cache keyed by rounded coordinates.
import type { ServerResponse } from 'node:http';
import { sendJson } from 'dsh-world-core/internal/http';

export const WEATHER_FORECAST_ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
export const WEATHER_GEOCODING_ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search';
/** The sign and the seven-day paper both expect exactly seven consecutive days. */
export const WEATHER_DAILY_DAYS = 7;
export const WEATHER_SEARCH_LIMIT = 6;
/** Upstream waits: 5 seconds for the forecast and geocoding. */
export const WEATHER_TIMEOUT_MS = 5000;
export const WEATHER_GEOCODE_TIMEOUT_MS = 5000;
/** A good reading stays fresh for ten minutes; after a failed refresh the stale one may answer for one more minute. */
export const WEATHER_TTL_MS = 10 * 60 * 1000;
export const WEATHER_RETRY_MS = 60 * 1000;
/** Different rounded coordinates each get their own entry; the least recently used idle one is dropped when full. */
export const WEATHER_MAX_LOCATIONS = 32;

const COORDINATE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export interface WeatherCurrent {
  time: string;
  temperature_2m: number;
  relative_humidity_2m: number;
  is_day: number;
  weather_code: number;
  wind_speed_10m: number;
  wind_direction_10m: number;
}

export interface WeatherDaily {
  time: string[];
  weather_code: number[];
  temperature_2m_max: number[];
  temperature_2m_min: number[];
}

/** One selectable place from Open-Meteo geocoding; the page adds `source:'search'` itself. */
export interface WeatherSearchPlace {
  name: string;
  admin1: string;
  country: string;
  latitude: number;
  longitude: number;
  timezone: string;
  label: string;
}

export interface WeatherZone {
  timezone?: string;
  utcOffsetSeconds?: number;
}

export type WeatherCacheState = 'hit' | 'miss' | 'stale';

export interface WeatherReading {
  ok: true;
  current: WeatherCurrent;
  daily?: WeatherDaily;
  timezone?: string;
  utcOffsetSeconds?: number;
  cache: WeatherCacheState;
}

export interface WeatherFailure {
  ok: false;
  status: 400 | 502 | 504;
  error: string;
}

export type WeatherAnswer = WeatherReading | WeatherFailure;

export interface WeatherSearchAnswer {
  ok: boolean;
  results: WeatherSearchPlace[];
}

/** Privacy-first on purpose: this host never guesses a location, so the only possible answer is "not found". */
export interface WeatherLocateAnswer {
  found: false;
}

export interface WeatherService {
  get(latitude: number, longitude: number): Promise<WeatherAnswer>;
  search(query: string): Promise<WeatherSearchAnswer>;
  locate(): Promise<WeatherLocateAnswer>;
}

/** Minimal fetch contract so tests can hand in a plain mock without constructing a real `Response`. */
export interface WeatherFetchInit {
  method: 'GET';
  headers: { accept: 'application/json' };
  signal: AbortSignal;
}

export interface WeatherFetchResponse {
  ok: boolean;
  status?: number;
  json(): Promise<unknown>;
}

export type WeatherFetch = (url: string, init: WeatherFetchInit) => Promise<WeatherFetchResponse>;

export interface WeatherServiceOptions {
  forecastUrl?: string;
  geocodeUrl?: string;
  fetchImpl?: WeatherFetch;
  now?: () => number;
  timeoutMs?: number;
  geocodeTimeoutMs?: number;
  ttlMs?: number;
  retryMs?: number;
  maxLocations?: number;
}

/**
 * A latitude/longitude from a query string (or a number in tests): strict decimal, finite and inside `limit`.
 * Empty strings, arrays, exponents, NaN/Infinity and out-of-range values are `undefined` — never silently 0.
 */
export function readWeatherCoordinate(value: unknown, limit = 90): number | undefined {
  let number: number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && COORDINATE.test(value.trim())) number = Number(value.trim());
  else return undefined;
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : undefined;
}

/** The display name the client asked to show (echoed, never used as data): text, no control chars, at most 80 chars. */
export function readWeatherPlace(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
}

/** Coordinates are rounded to 3 decimals (~100 m) so one spot is one cache entry and one upstream request. */
function roundCoordinate(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The Open-Meteo forecast URL for one spot; `timezone=auto` makes `current.time`/`daily.time` that spot's wall clock. */
export function weatherForecastUrl(latitude: number, longitude: number, base = WEATHER_FORECAST_ENDPOINT): string {
  const url = new URL(base);
  url.searchParams.set('latitude', String(latitude));
  url.searchParams.set('longitude', String(longitude));
  url.searchParams.set('current', 'temperature_2m,relative_humidity_2m,is_day,weather_code,wind_speed_10m,wind_direction_10m');
  url.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min');
  url.searchParams.set('forecast_days', String(WEATHER_DAILY_DAYS));
  url.searchParams.set('timezone', 'auto');
  // The page converts wind speed from km/h to m/s; name the unit instead of relying on the upstream default.
  url.searchParams.set('wind_speed_unit', 'kmh');
  return url.toString();
}

/** The Open-Meteo geocoding URL for a place name (Chinese-first labels). */
export function weatherGeocodingUrl(query: string, base = WEATHER_GEOCODING_ENDPOINT): string {
  const url = new URL(base);
  url.searchParams.set('name', query);
  url.searchParams.set('count', String(WEATHER_SEARCH_LIMIT));
  url.searchParams.set('language', 'zh');
  url.searchParams.set('format', 'json');
  return url.toString();
}

/** Trim, collapse whitespace and drop control characters from an upstream string; at most `max` characters. */
function cleanText(value: unknown, max: number): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

/** The timezone name and UTC offset Open-Meteo reports for a spot; both are optional for old fixtures. */
export function readWeatherZone(payload: unknown): WeatherZone {
  if (!isRecord(payload)) return {};
  const timezone = cleanText(payload.timezone, 64);
  const offset = payload.utc_offset_seconds;
  return { ...(timezone ? { timezone } : {}), ...(isFiniteNumber(offset) ? { utcOffsetSeconds: offset } : {}) };
}

/** `name, admin1, country` without repeated words; used as the selectable label in the address panel. */
export function weatherPlaceLabel(name: string, admin1 = '', country = ''): string {
  const parts: string[] = [];
  for (const raw of [name, admin1, country]) {
    const text = cleanText(raw, 80);
    if (text && !parts.includes(text)) parts.push(text);
  }
  return parts.join(', ');
}

/** One Open-Meteo geocoding hit → the fields the address panel needs (malformed rows are dropped, never guessed). */
function weatherSearchResult(entry: unknown): WeatherSearchPlace | undefined {
  if (!isRecord(entry)) return undefined;
  const latitude = readWeatherCoordinate(entry.latitude, 90);
  const longitude = readWeatherCoordinate(entry.longitude, 180);
  const name = cleanText(entry.name, 80);
  if (latitude === undefined || longitude === undefined || !name) return undefined;
  const admin1 = cleanText(entry.admin1, 80);
  const country = cleanText(entry.country, 80);
  const timezone = cleanText(entry.timezone, 64);
  return { name, admin1, country, latitude, longitude, timezone, label: weatherPlaceLabel(name, admin1, country) };
}

/** A real local date/time (`2026-12-27T15:45`), the same shape the sign parses; bad calendar values are rejected. */
function validWeatherTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = TIME.exec(value);
  if (!m) return false;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!, hh = +m[4]!, mm = +m[5]!;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return false;
  const date = new Date(y, mo - 1, d, hh, mm);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

/**
 * Keep only the seven current fields the corner sign uses. Anything missing or malformed means the upstream reply is
 * unusable as a whole: the caller must not show half a sign and the cache must keep the previous good one.
 */
export function readWeatherCurrent(payload: unknown): WeatherCurrent | undefined {
  const current = isRecord(payload) ? payload.current : undefined;
  if (!isRecord(current)) return undefined;
  const { time, temperature_2m, relative_humidity_2m, is_day, weather_code, wind_speed_10m, wind_direction_10m } = current;
  if (!validWeatherTime(time)) return undefined;
  if (!isFiniteNumber(temperature_2m) || !isFiniteNumber(relative_humidity_2m) || !isFiniteNumber(is_day)
    || !isFiniteNumber(weather_code) || !isFiniteNumber(wind_speed_10m) || !isFiniteNumber(wind_direction_10m)) return undefined;
  if (is_day !== 0 && is_day !== 1) return undefined;
  return { time, temperature_2m, relative_humidity_2m, is_day, weather_code, wind_speed_10m, wind_direction_10m };
}

/** A real `YYYY-MM-DD` calendar date as a UTC day number, or undefined for a malformed/nonexistent day. */
function weatherDayNumber(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const m = DATE.exec(value);
  if (!m) return undefined;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(y, mo - 1, d);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return undefined;
  return Math.round(date.getTime() / 86400000);
}

/**
 * Keep only the seven-day daily forecast arrays the cottage draws. All four arrays must be exactly seven long, the
 * seven dates real `YYYY-MM-DD` days and strictly consecutive, and every code/high/low a finite number with
 * high >= low. Anything else makes the whole daily block unusable (undefined) — the current reading can still be
 * served by itself. Any finite WMO code is kept (unknown ones are the frontend's fallback to draw); the first day is
 * not tied to the server's clock, so fixed-date fixtures work too.
 */
export function readWeatherDaily(payload: unknown): WeatherDaily | undefined {
  try {
    const daily = isRecord(payload) ? payload.daily : undefined;
    if (!isRecord(daily)) return undefined;
    const { time, weather_code, temperature_2m_max, temperature_2m_min } = daily;
    const fields = [time, weather_code, temperature_2m_max, temperature_2m_min];
    if (!fields.every(Array.isArray) || !fields.every(list => list.length === WEATHER_DAILY_DAYS)) return undefined;
    let previous: number | undefined;
    for (let i = 0; i < WEATHER_DAILY_DAYS; i++) {
      const day = weatherDayNumber((time as unknown[])[i]);
      if (day === undefined || (previous !== undefined && day !== previous + 1)) return undefined;
      previous = day;
      const code = (weather_code as unknown[])[i];
      const high = (temperature_2m_max as unknown[])[i];
      const low = (temperature_2m_min as unknown[])[i];
      if (!isFiniteNumber(code) || !isFiniteNumber(high) || !isFiniteNumber(low) || high < low) return undefined;
    }
    return {
      time: [...(time as string[])],
      weather_code: [...(weather_code as number[])],
      temperature_2m_max: [...(temperature_2m_max as number[])],
      temperature_2m_min: [...(temperature_2m_min as number[])],
    };
  } catch {
    return undefined;
  }
}

function copyDaily(daily: WeatherDaily): WeatherDaily {
  return {
    time: [...daily.time],
    weather_code: [...daily.weather_code],
    temperature_2m_max: [...daily.temperature_2m_max],
    temperature_2m_min: [...daily.temperature_2m_min],
  };
}

type UpstreamJson = { ok: true; payload: unknown } | { ok: false; timedOut: boolean };

/** GET + JSON with a hard timeout that also covers a slow body; any error or HTTP failure is a quiet failure. */
async function readJsonWithin(doFetch: WeatherFetch, url: string, timeoutMs: number): Promise<UpstreamJson> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error('weather upstream timed out'));
    }, Math.max(1, timeoutMs));
  });
  try {
    const response = await Promise.race([
      doFetch(url, { method: 'GET', headers: { accept: 'application/json' }, signal: controller.signal }),
      timeout,
    ]);
    if (!response || !response.ok) return { ok: false, timedOut: false };
    const payload = await Promise.race([response.json(), timeout]);
    return { ok: true, payload };
  } catch {
    return { ok: false, timedOut };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface CachedReading {
  current: WeatherCurrent;
  daily?: WeatherDaily;
  timezone?: string;
  utcOffsetSeconds?: number;
  expiresAt: number;
  stale: boolean;
}

interface Bucket {
  cache?: CachedReading;
  inflight?: Promise<WeatherAnswer>;
  usedAt: number;
}

/**
 * The host-side weather proxy: no default place. `get(latitude, longitude)` keeps one upstream refresh at a time
 * per rounded coordinate, a hard timeout, a ten-minute memory cache and a short stale fallback; other coordinates
 * have their own entry and never share a reading. A refresh reads the upstream JSON once and returns the current
 * reading plus, when its seven-day block is usable, the daily forecast and the spot's timezone/UTC offset; a bad
 * daily block only drops the forecast, never the current reading. It never throws and never logs upstream errors.
 * `search(query)` proxies Open-Meteo geocoding; `locate()` is privacy-first and always `{ found:false }`.
 * `fetchImpl`, `now` and the endpoint/timeout knobs are injectable for tests.
 */
export function createWeatherService(options: WeatherServiceOptions = {}): WeatherService {
  const doFetch: WeatherFetch = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const now = options.now ?? Date.now;
  const forecastUrl = options.forecastUrl ?? WEATHER_FORECAST_ENDPOINT;
  const geocodeUrl = options.geocodeUrl ?? WEATHER_GEOCODING_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? WEATHER_TIMEOUT_MS;
  const geocodeTimeoutMs = options.geocodeTimeoutMs ?? WEATHER_GEOCODE_TIMEOUT_MS;
  const ttlMs = options.ttlMs ?? WEATHER_TTL_MS;
  const retryMs = options.retryMs ?? WEATHER_RETRY_MS;
  const maxLocations = Math.max(1, options.maxLocations ?? WEATHER_MAX_LOCATIONS);
  const buckets = new Map<string, Bucket>();

  function answerFrom(cache: CachedReading, cacheState: WeatherCacheState): WeatherReading {
    return {
      ok: true,
      current: { ...cache.current },
      ...(cache.daily ? { daily: copyDaily(cache.daily) } : {}),
      ...(cache.timezone ? { timezone: cache.timezone } : {}),
      ...(isFiniteNumber(cache.utcOffsetSeconds) ? { utcOffsetSeconds: cache.utcOffsetSeconds } : {}),
      cache: cacheState,
    };
  }

  async function fetchForecast(qLat: number, qLon: number): Promise<WeatherAnswer> {
    const fetched = await readJsonWithin(doFetch, weatherForecastUrl(qLat, qLon, forecastUrl), timeoutMs);
    if (!fetched.ok) {
      return fetched.timedOut
        ? { ok: false, status: 504, error: 'weather source timed out' }
        : { ok: false, status: 502, error: 'weather source unavailable' };
    }
    try {
      const current = readWeatherCurrent(fetched.payload);
      if (!current) return { ok: false, status: 502, error: 'weather source gave no usable data' };
      const zone = readWeatherZone(fetched.payload);
      const daily = readWeatherDaily(fetched.payload);
      return {
        ok: true,
        current,
        ...(daily ? { daily } : {}),
        ...(zone.timezone ? { timezone: zone.timezone } : {}),
        ...(zone.utcOffsetSeconds !== undefined ? { utcOffsetSeconds: zone.utcOffsetSeconds } : {}),
        cache: 'miss',
      };
    } catch {
      return { ok: false, status: 502, error: 'weather source gave no usable data' };
    }
  }

  /** One bucket per rounded coordinate; evict the least recently used idle one when the map is full. */
  function bucketFor(key: string): Bucket {
    const existing = buckets.get(key);
    if (existing) {
      existing.usedAt = now();
      return existing;
    }
    if (buckets.size >= maxLocations) {
      let oldestKey: string | undefined;
      let oldest = Infinity;
      for (const [candidate, value] of buckets) {
        if (!value.inflight && value.usedAt < oldest) {
          oldest = value.usedAt;
          oldestKey = candidate;
        }
      }
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
    const bucket: Bucket = { usedAt: now() };
    buckets.set(key, bucket);
    return bucket;
  }

  async function refresh(bucket: Bucket, qLat: number, qLon: number): Promise<WeatherAnswer> {
    const result = await fetchForecast(qLat, qLon);
    const at = now();
    if (result.ok) {
      bucket.cache = {
        current: result.current,
        ...(result.daily ? { daily: result.daily } : {}),
        ...(result.timezone ? { timezone: result.timezone } : {}),
        ...(result.utcOffsetSeconds !== undefined ? { utcOffsetSeconds: result.utcOffsetSeconds } : {}),
        expiresAt: at + ttlMs,
        stale: false,
      };
      return answerFrom(bucket.cache, 'miss');
    }
    if (bucket.cache) {
      bucket.cache.expiresAt = at + retryMs;
      bucket.cache.stale = true;
      return answerFrom(bucket.cache, 'stale');
    }
    return result;
  }

  async function get(latitude: number, longitude: number): Promise<WeatherAnswer> {
    if (!isFiniteNumber(latitude) || !isFiniteNumber(longitude)) return { ok: false, status: 400, error: 'location required' };
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return { ok: false, status: 400, error: 'invalid location' };
    const qLat = roundCoordinate(latitude);
    const qLon = roundCoordinate(longitude);
    const bucket = bucketFor(qLat + ',' + qLon);
    if (bucket.cache && now() < bucket.cache.expiresAt) return answerFrom(bucket.cache, bucket.cache.stale ? 'stale' : 'hit');
    if (!bucket.inflight) {
      bucket.inflight = refresh(bucket, qLat, qLon).finally(() => { bucket.inflight = undefined; });
    }
    return bucket.inflight;
  }

  /** Open-Meteo geocoding through the host: `{ ok, results }`; an upstream failure is `{ ok:false, results:[] }`. */
  async function search(query: string): Promise<WeatherSearchAnswer> {
    const text = typeof query === 'string' ? query.trim().slice(0, 80) : '';
    if (!text) return { ok: true, results: [] };
    const fetched = await readJsonWithin(doFetch, weatherGeocodingUrl(text, geocodeUrl), geocodeTimeoutMs);
    const raw = fetched.ok && isRecord(fetched.payload) && Array.isArray(fetched.payload.results) ? fetched.payload.results : undefined;
    if (!raw) return { ok: false, results: [] };
    const results: WeatherSearchPlace[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
      const result = weatherSearchResult(entry);
      if (!result) continue;
      const key = `${result.name}|${result.admin1}|${result.country}|${result.latitude.toFixed(2)},${result.longitude.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(result);
      if (results.length >= WEATHER_SEARCH_LIMIT) break;
    }
    return { ok: true, results };
  }

  async function locate(): Promise<WeatherLocateAnswer> {
    // No IP lookup and no timezone→city table: the caller shows "暂无天气" and asks the reader to search for a place.
    return { found: false };
  }

  return { get, search, locate };
}

export const WEATHER_ROUTE_PATHS = ['/weather', '/weather/search', '/weather/locate'] as const;
export type WeatherRoutePath = (typeof WEATHER_ROUTE_PATHS)[number];

/** Path below `<prefix>/room` for one of the three weather endpoints. */
export function isWeatherRoutePath(pathname: string): pathname is WeatherRoutePath {
  return (WEATHER_ROUTE_PATHS as readonly string[]).includes(pathname);
}

function sendWeather(res: ServerResponse, result: Parameters<typeof sendJson>[1]): void {
  try {
    sendJson(res, result);
  } catch {
    // The page went away while the upstream call was in flight; nothing to send and nothing to log.
  }
}

/**
 * Answer one of the same-origin weather GETs. Origin, host and method checks belong to `roomRoute`, which calls this
 * only for GET requests under its own world prefix. Never throws; a failure is a quiet JSON 400/502/504.
 */
export async function handleWeather(
  res: ServerResponse,
  endpoint: WeatherRoutePath,
  searchParams: URLSearchParams,
  weather: WeatherService,
): Promise<void> {
  if (endpoint === '/weather') {
    const rawLat = searchParams.get('lat');
    const rawLon = searchParams.get('lon');
    const latitude = readWeatherCoordinate(rawLat, 90);
    const longitude = readWeatherCoordinate(rawLon, 180);
    if (latitude === undefined || longitude === undefined) {
      const missing = rawLat === null || rawLon === null || rawLat.trim() === '' || rawLon.trim() === '';
      sendWeather(res, { status: 400, body: { ok: false, error: missing ? 'location required' : 'invalid location' } });
      return;
    }
    const place = readWeatherPlace(searchParams.get('place'));
    let answer: WeatherAnswer;
    try {
      answer = await weather.get(latitude, longitude);
    } catch {
      answer = { ok: false, status: 502, error: 'weather unavailable' };
    }
    if (res.writableEnded || res.destroyed) return;
    if (!answer.ok) {
      sendWeather(res, { status: answer.status === 504 ? 504 : 502, body: { ok: false, error: answer.error || 'weather unavailable' } });
      return;
    }
    const body: Record<string, unknown> = { ok: true, place, current: answer.current };
    if (answer.daily) body.daily = answer.daily;
    if (answer.timezone) body.timezone = answer.timezone;
    if (isFiniteNumber(answer.utcOffsetSeconds)) body.utcOffsetSeconds = answer.utcOffsetSeconds;
    sendWeather(res, { status: 200, body, headers: { 'x-weather-cache': answer.cache, 'x-content-type-options': 'nosniff' } });
    return;
  }

  if (endpoint === '/weather/search') {
    const query = searchParams.get('q') ?? '';
    if (!query.trim()) {
      sendWeather(res, { status: 200, body: { results: [] } });
      return;
    }
    let answer: WeatherSearchAnswer;
    try {
      answer = await weather.search(query);
    } catch {
      answer = { ok: false, results: [] };
    }
    if (res.writableEnded || res.destroyed) return;
    if (!answer || !answer.ok) {
      sendWeather(res, { status: 502, body: { error: 'geocoding unavailable', results: [] } });
      return;
    }
    sendWeather(res, { status: 200, body: { results: Array.isArray(answer.results) ? answer.results : [] } });
    return;
  }

  // /weather/locate: never a guessed city, only the plain "not found" the page already handles.
  let result: WeatherLocateAnswer;
  try {
    result = await weather.locate();
  } catch {
    result = { found: false };
  }
  if (res.writableEnded || res.destroyed) return;
  sendWeather(res, { status: 200, body: result && result.found ? result : { found: false } });
}
