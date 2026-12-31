import assert from 'node:assert/strict';
import test from 'node:test';
import { Writable } from 'node:stream';
import { worldPath } from 'dsh-world-core/internal/worldRoutes';
import { roomRoute } from '../src/console/room.ts';
import {
  WEATHER_DAILY_DAYS, WEATHER_SEARCH_LIMIT,
  createWeatherService, readWeatherCoordinate, readWeatherCurrent, readWeatherDaily, readWeatherPlace,
  weatherForecastUrl, weatherGeocodingUrl,
  type WeatherFetch, type WeatherFetchInit, type WeatherFetchResponse, type WeatherService,
} from '../src/console/weather.ts';

const WORLD = worldPath('fish');
const ROOM = `${WORLD}/room`;
const OTHER_ROOM = `${worldPath('otter')}/room`;

/** A minimal `ServerResponse` that captures status, headers and streamed bytes. */
class TestResponse extends Writable {
  status = 0;
  headers: Record<string, string | number> = {};
  headersSent = false;
  chunks: Buffer[] = [];

  writeHead(status: number, headers: Record<string, string | number> = {}): this {
    this.status = status;
    this.headers = { ...headers };
    this.headersSent = true;
    return this;
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    callback();
  }

  body(): Buffer { return Buffer.concat(this.chunks); }
  text(): string { return this.body().toString('utf8'); }
  json(): unknown { return JSON.parse(this.text()); }
}

interface RouteOptions {
  method?: string;
  headers?: Record<string, string>;
  allowed?: string[];
  weather?: WeatherService;
  room?: () => string | undefined;
  worldRoom?: () => string | undefined;
}

async function request(url: string, init: RouteOptions = {}): Promise<TestResponse> {
  const res = new TestResponse();
  const route = roomRoute(WORLD, init.allowed ?? [], init.room ?? (() => undefined), init.worldRoom ?? (() => undefined), undefined, init.weather);
  await route.handler({ method: init.method ?? 'GET', url, headers: { host: 'localhost:3080', ...init.headers } } as never, res as never);
  return res;
}

function weatherUrl(params: Record<string, string | undefined> = {}, base = ROOM): string {
  const url = new URL(`${base}/weather`, 'http://localhost');
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  return url.pathname + url.search;
}

function searchUrl(q?: string, base = ROOM): string {
  const url = new URL(`${base}/weather/search`, 'http://localhost');
  if (q !== undefined) url.searchParams.set('q', q);
  return url.pathname + url.search;
}

type FetchCall = { url: URL; init: WeatherFetchInit; signal: AbortSignal };

/** A fetch double that records every URL and never touches the network. */
function fakeFetch(answer: (call: FetchCall) => WeatherFetchResponse | Promise<WeatherFetchResponse>): { fetchImpl: WeatherFetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl: WeatherFetch = async (url, init) => {
    const call = { url: new URL(url), init, signal: init.signal };
    calls.push(call);
    return answer(call);
  };
  return { fetchImpl, calls };
}

function jsonResponse(payload: unknown, status = 200): WeatherFetchResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

const CURRENT_CORE = {
  time: '2026-12-31T13:45',
  temperature_2m: 12.3,
  relative_humidity_2m: 61,
  is_day: 1,
  weather_code: 2,
  wind_speed_10m: 8.4,
  wind_direction_10m: 135,
};

const DAILY = {
  time: ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06'],
  weather_code: [2, 3, 61, 0, 1, 45, 71],
  temperature_2m_max: [10.1, 9.2, 8.8, 11.5, 12.4, 10.2, 6.8],
  temperature_2m_min: [1.2, 2.1, 3.3, 0.5, -1.2, 2.2, -0.3],
};

/** An Open-Meteo forecast reply, with extra upstream-only fields that must not be passed through. */
const UPSTREAM_OK = {
  latitude: 31.235, longitude: 121.457, generationtime_ms: 0.2,
  utc_offset_seconds: 28800, timezone: 'Asia/Shanghai', timezone_abbreviation: 'CST', elevation: 4,
  current_units: { time: 'iso8601', temperature_2m: '°C' },
  current: { ...CURRENT_CORE, interval: 900 },
  daily_units: { time: 'iso8601', temperature_2m_max: '°C' },
  daily: DAILY,
};

test('weather URL builders pin the Open-Meteo contract', () => {
  const forecast = new URL(weatherForecastUrl(31.235, 121.457));
  assert.equal(forecast.origin + forecast.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(forecast.searchParams.get('latitude'), '31.235');
  assert.equal(forecast.searchParams.get('longitude'), '121.457');
  assert.deepEqual(forecast.searchParams.get('current')!.split(','), [
    'temperature_2m', 'relative_humidity_2m', 'is_day', 'weather_code', 'wind_speed_10m', 'wind_direction_10m',
  ]);
  assert.deepEqual(forecast.searchParams.get('daily')!.split(','), ['weather_code', 'temperature_2m_max', 'temperature_2m_min']);
  assert.equal(forecast.searchParams.get('forecast_days'), String(WEATHER_DAILY_DAYS));
  assert.equal(forecast.searchParams.get('timezone'), 'auto');
  assert.equal(forecast.searchParams.get('wind_speed_unit'), 'kmh', 'the page converts km/h to m/s');
  assert.equal(forecast.searchParams.get('apikey'), null, 'the free endpoints need no key');

  const geocode = new URL(weatherGeocodingUrl('苏州'));
  assert.equal(geocode.origin + geocode.pathname, 'https://geocoding-api.open-meteo.com/v1/search');
  assert.equal(geocode.searchParams.get('name'), '苏州');
  assert.equal(geocode.searchParams.get('count'), String(WEATHER_SEARCH_LIMIT));
  assert.equal(geocode.searchParams.get('language'), 'zh');
  assert.equal(geocode.searchParams.get('format'), 'json');
});

test('coordinate and place parsing is strict and never guesses', () => {
  assert.equal(readWeatherCoordinate('31.235', 90), 31.235);
  assert.equal(readWeatherCoordinate(' -0.5 ', 90), -0.5);
  assert.equal(readWeatherCoordinate('+90', 90), 90);
  assert.equal(readWeatherCoordinate(-90, 90), -90);
  assert.equal(readWeatherCoordinate('180', 180), 180);
  assert.equal(readWeatherCoordinate(31.235, 90), 31.235);
  for (const value of ['', '   ', 'abc', 'NaN', 'Infinity', '1e2', '31.2x', '31,2', null, undefined, [31], { lat: 31 }]) {
    assert.equal(readWeatherCoordinate(value, 90), undefined, `coordinate ${JSON.stringify(value)}`);
  }
  for (const value of [NaN, Infinity, -Infinity, 91, -91]) {
    assert.equal(readWeatherCoordinate(value, 90), undefined, `latitude ${String(value)}`);
  }
  assert.equal(readWeatherCoordinate('181', 180), undefined);
  assert.equal(readWeatherCoordinate(181, 180), undefined);

  assert.equal(readWeatherPlace('  小\u0000镇\t '), '小镇');
  assert.equal(readWeatherPlace('x'.repeat(100)).length, 80);
  assert.equal(readWeatherPlace('  '), '');
  assert.equal(readWeatherPlace(5), '');
  assert.equal(readWeatherPlace(null), '');
});

test('upstream readers keep only a complete current reading and a real consecutive seven-day block', () => {
  assert.deepEqual(readWeatherCurrent(UPSTREAM_OK), CURRENT_CORE);
  assert.equal(readWeatherCurrent({}), undefined);
  assert.equal(readWeatherCurrent(null), undefined);
  assert.equal(readWeatherCurrent({ current: { ...CURRENT_CORE, is_day: 2 } }), undefined);
  assert.equal(readWeatherCurrent({ current: { ...CURRENT_CORE, temperature_2m: '12' } }), undefined);
  assert.equal(readWeatherCurrent({ current: { ...CURRENT_CORE, time: '2026-02-30T10:00' } }), undefined);
  assert.equal(readWeatherCurrent({ current: { ...CURRENT_CORE, time: 'yesterday' } }), undefined);
  assert.equal(readWeatherCurrent({ current: { ...CURRENT_CORE, wind_speed_10m: null } }), undefined);

  assert.deepEqual(readWeatherDaily(UPSTREAM_OK), DAILY);
  const badDaily: unknown[] = [
    'not an object',
    DAILY.time.slice(0, 6),
    { ...DAILY, time: DAILY.time.slice(0, 6) },
    { ...DAILY, weather_code: DAILY.weather_code.slice(0, 6) },
    { ...DAILY, time: [DAILY.time[0], DAILY.time[2], ...DAILY.time.slice(3)] },
    { ...DAILY, time: ['2026-02-30', ...DAILY.time.slice(1)] },
    { ...DAILY, temperature_2m_max: [0, ...DAILY.temperature_2m_max.slice(1)] },
    { ...DAILY, weather_code: ['2', ...DAILY.weather_code.slice(1)] },
    { ...DAILY, temperature_2m_min: [DAILY.temperature_2m_min[0], null, ...DAILY.temperature_2m_min.slice(2)] },
  ];
  for (const daily of badDaily) assert.equal(readWeatherDaily({ daily }), undefined, JSON.stringify(daily));
  assert.equal(readWeatherDaily({}), undefined);
});

test('GET /weather rejects missing, malformed and out-of-range coordinates without a default city', async () => {
  const { fetchImpl, calls } = fakeFetch(() => { throw new Error('upstream must not be called for invalid coordinates'); });
  const weather = createWeatherService({ fetchImpl });

  for (const suffix of ['', '?place=苏州', '?lat=31.2', '?lon=121.4', '?lat=&lon=121.4', '?lat=31.2&lon=', '?lat=%20&lon=121.4']) {
    const out = await request(`${ROOM}/weather${suffix}`, { weather });
    assert.equal(out.status, 400, suffix || '(no query)');
    assert.deepEqual(out.json(), { ok: false, error: 'location required' }, suffix || '(no query)');
    assert.equal(out.headers['cache-control'], 'no-store', suffix);
    assert.equal(out.headers['content-type'], 'application/json; charset=utf-8', suffix);
    assert.equal(out.headers['access-control-allow-origin'], undefined, suffix);
  }

  for (const suffix of [
    '?lat=abc&lon=121.4', '?lat=31.2&lon=abc', '?lat=91&lon=0', '?lat=0&lon=181', '?lat=-91&lon=0', '?lat=0&lon=-181',
    '?lat=1e2&lon=0', '?lat=NaN&lon=0', '?lat=31.2&lon=Infinity',
  ]) {
    const out = await request(`${ROOM}/weather${suffix}`, { weather });
    assert.equal(out.status, 400, suffix);
    const body = out.json() as { ok: boolean; error: string; current?: unknown };
    assert.equal(body.ok, false, suffix);
    assert.equal(body.error, 'invalid location', suffix);
    assert.equal(body.current, undefined, suffix);
  }
  assert.equal(calls.length, 0, 'invalid coordinates never reach Open-Meteo and never pick a city');

  // The default route (no injected service) behaves the same and still makes no request without coordinates.
  const bare = await request(`${ROOM}/weather`);
  assert.equal(bare.status, 400);
  assert.deepEqual(bare.json(), { ok: false, error: 'location required' });
});

test('GET /weather returns the current reading, seven-day forecast, place, timezone and offset', async () => {
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse(UPSTREAM_OK));
  const weather = createWeatherService({ fetchImpl, now: () => 1_000 });
  const out = await request(weatherUrl({ lat: '31.23456', lon: '121.45678', place: '  测试\u0000镇  ' }), { weather });
  assert.equal(out.status, 200);
  const body = out.json() as Record<string, unknown>;
  assert.equal(body.ok, true);
  assert.equal(body.place, '测试镇');
  assert.deepEqual(body.current, CURRENT_CORE, 'upstream-only fields and interval are dropped');
  assert.deepEqual(body.daily, DAILY);
  assert.equal(body.timezone, 'Asia/Shanghai');
  assert.equal(body.utcOffsetSeconds, 28800);
  assert.equal('cache' in body, false, 'the cache state lives in a header, not in the reading body');
  assert.equal(out.headers['x-weather-cache'], 'miss');
  assert.equal(out.headers['x-content-type-options'], 'nosniff');
  assert.equal(out.headers['cache-control'], 'no-store');
  assert.equal(out.headers['access-control-allow-origin'], undefined);

  assert.equal(calls.length, 1);
  const upstream = calls[0]!;
  assert.equal(upstream.init.method, 'GET');
  assert.equal(upstream.init.headers.accept, 'application/json');
  assert.ok(upstream.signal instanceof AbortSignal);
  assert.equal(upstream.url.origin + upstream.url.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(upstream.url.searchParams.get('latitude'), '31.235', 'coordinates are rounded to 3 decimals');
  assert.equal(upstream.url.searchParams.get('longitude'), '121.457');
  assert.equal(upstream.url.searchParams.get('forecast_days'), '7');
  assert.equal(upstream.url.searchParams.get('timezone'), 'auto');
});

test('GET /weather caches per rounded coordinate: repeats are hits, another spot is a separate reading', async () => {
  const { fetchImpl, calls } = fakeFetch(({ url }) => {
    const latitude = Number(url.searchParams.get('latitude'));
    return jsonResponse({
      ...UPSTREAM_OK,
      current: { ...CURRENT_CORE, temperature_2m: latitude },
      timezone: 'UTC', utc_offset_seconds: 0,
    });
  });
  const weather = createWeatherService({ fetchImpl, now: () => 1_000_000 });

  const first = await request(weatherUrl({ lat: '31.23456', lon: '121.45678', place: '甲地' }), { weather });
  assert.equal(first.status, 200);
  assert.equal(first.headers['x-weather-cache'], 'miss');

  const second = await request(weatherUrl({ lat: '31.2346', lon: '121.4568', place: '乙地' }), { weather });
  assert.equal(second.status, 200);
  assert.equal(second.headers['x-weather-cache'], 'hit');
  assert.equal((second.json() as Record<string, unknown>).place, '乙地', 'the place echo belongs to the request, not the cached reading');
  assert.equal(calls.length, 1, 'the same rounded spot is fetched once');

  const another = await request(weatherUrl({ lat: '30', lon: '120' }), { weather });
  assert.equal(another.status, 200);
  assert.equal(another.headers['x-weather-cache'], 'miss');
  assert.equal(calls.length, 2, 'another spot never shares the first reading');
  const anotherBody = another.json() as { current: { temperature_2m: number }; utcOffsetSeconds: number };
  assert.equal(anotherBody.current.temperature_2m, 30);
  assert.equal(anotherBody.utcOffsetSeconds, 0, 'a zero UTC offset is real data and is kept');
});

test('GET /weather still serves a sound current reading when the daily block or zone is absent', async () => {
  const { fetchImpl } = fakeFetch(() => jsonResponse({ current: CURRENT_CORE }));
  const weather = createWeatherService({ fetchImpl, now: () => 5_000 });
  const out = await request(weatherUrl({ lat: '0', lon: '0' }), { weather });
  assert.equal(out.status, 200);
  const body = out.json() as Record<string, unknown>;
  assert.equal(body.ok, true);
  assert.equal(body.place, '', 'no place was given, so none is invented');
  assert.deepEqual(body.current, CURRENT_CORE);
  assert.equal('daily' in body, false);
  assert.equal('timezone' in body, false);
  assert.equal('utcOffsetSeconds' in body, false);

  const withBrokenDaily = fakeFetch(() => jsonResponse({
    current: CURRENT_CORE, timezone: 'UTC', utc_offset_seconds: 0,
    daily: { ...DAILY, time: [DAILY.time[0], DAILY.time[2], ...DAILY.time.slice(3)] },
  }));
  const weather2 = createWeatherService({ fetchImpl: withBrokenDaily.fetchImpl, now: () => 6_000 });
  const out2 = await request(weatherUrl({ lat: '0', lon: '1' }), { weather: weather2 });
  assert.equal(out2.status, 200);
  const body2 = out2.json() as Record<string, unknown>;
  assert.deepEqual(body2.current, CURRENT_CORE);
  assert.equal('daily' in body2, false, 'a broken forecast block is dropped, not half-served');
  assert.equal(body2.timezone, 'UTC');
  assert.equal(body2.utcOffsetSeconds, 0);
});

test('GET /weather turns upstream HTTP errors, bad JSON and unusable readings into quiet 502s', async () => {
  const cases: Array<[string, () => WeatherFetchResponse | Promise<WeatherFetchResponse>]> = [
    ['HTTP error', () => jsonResponse({ error: true, reason: 'upstream exploded' }, 503)],
    ['network error', () => { throw new Error('connect ECONNREFUSED 10.0.0.1:443'); }],
    ['malformed JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } })],
    ['incomplete current', () => jsonResponse({ current: { ...CURRENT_CORE, temperature_2m: undefined } })],
    ['wrong is_day', () => jsonResponse({ current: { ...CURRENT_CORE, is_day: 2 } })],
    ['non-object payload', () => jsonResponse('not an object')],
    ['empty payload', () => jsonResponse({})],
  ];
  for (const [label, responder] of cases) {
    const { fetchImpl } = fakeFetch(responder);
    const weather = createWeatherService({ fetchImpl, now: () => 10_000 });
    const out = await request(weatherUrl({ lat: '31.2', lon: '121.4' }), { weather });
    assert.equal(out.status, 502, label);
    const body = out.json() as Record<string, unknown>;
    assert.equal(body.ok, false, label);
    assert.equal(typeof body.error, 'string', label);
    assert.equal('current' in body, false, label);
    assert.equal('daily' in body, false, label);
    assert.equal(out.headers['cache-control'], 'no-store', label);
    assert.ok(!out.text().includes('ECONNREFUSED'), `${label}: the upstream network error is not leaked`);
    assert.ok(!out.text().includes('10.0.0.1'), `${label}: an upstream address is not leaked`);
    assert.ok(!out.text().includes('upstream exploded'), `${label}: the upstream error body is not passed through`);
  }
});

test('GET /weather aborts a hanging upstream and answers 504, including when only the body hangs', async () => {
  let aborted = false;
  const hanging = fakeFetch(({ signal }) => new Promise<WeatherFetchResponse>((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('the fake fetch was aborted')); }, { once: true });
  }));
  const weather = createWeatherService({ fetchImpl: hanging.fetchImpl, timeoutMs: 25, now: () => 20_000 });
  const started = Date.now();
  const out = await request(weatherUrl({ lat: '31.2', lon: '121.4' }), { weather });
  assert.equal(out.status, 504);
  assert.deepEqual(out.json(), { ok: false, error: 'weather source timed out' });
  assert.equal(aborted, true, 'the timeout aborts the upstream request');
  assert.equal(hanging.calls.length, 1);
  assert.ok(Date.now() - started < 2000, 'the request did not wait for the real five-second timeout');

  const bodyHang = fakeFetch(() => ({ ok: true, status: 200, json: () => new Promise<unknown>(() => { /* never settles */ }) }));
  const weather2 = createWeatherService({ fetchImpl: bodyHang.fetchImpl, timeoutMs: 25, now: () => 30_000 });
  const out2 = await request(weatherUrl({ lat: '31.2', lon: '121.4' }), { weather: weather2 });
  assert.equal(out2.status, 504);
  assert.deepEqual(out2.json(), { ok: false, error: 'weather source timed out' });
});

test('weather cache expires after its TTL and keeps a stale reading only while a refresh fails', async () => {
  let clock = 100_000;
  let failing = false;
  let upstreamCalls = 0;
  const { fetchImpl } = fakeFetch(() => {
    upstreamCalls += 1;
    if (failing) return jsonResponse({ error: true }, 503);
    return jsonResponse({ ...UPSTREAM_OK, current: { ...CURRENT_CORE, temperature_2m: 10 + upstreamCalls } });
  });
  const weather = createWeatherService({ fetchImpl, now: () => clock, ttlMs: 1_000, retryMs: 200 });
  const ask = () => request(weatherUrl({ lat: '31.2', lon: '121.4' }), { weather });

  const first = await ask();
  assert.equal(first.headers['x-weather-cache'], 'miss');
  assert.equal(((first.json() as { current: { temperature_2m: number } }).current.temperature_2m), 11);
  assert.equal(upstreamCalls, 1);

  clock += 500;
  const hit = await ask();
  assert.equal(hit.headers['x-weather-cache'], 'hit');
  assert.equal(upstreamCalls, 1);

  clock += 600; // past the one-second TTL
  failing = true;
  const stale = await ask();
  assert.equal(stale.status, 200, 'an old reading beats no reading while the refresh fails');
  assert.equal(stale.headers['x-weather-cache'], 'stale');
  assert.equal((stale.json() as { current: { temperature_2m: number } }).current.temperature_2m, 11);
  assert.equal(upstreamCalls, 2);

  clock += 100; // still inside the retry window: no second upstream attempt
  const staleAgain = await ask();
  assert.equal(staleAgain.headers['x-weather-cache'], 'stale');
  assert.equal(upstreamCalls, 2);

  clock += 200; // retry window over; the next attempt succeeds and replaces the stale reading
  failing = false;
  const fresh = await ask();
  assert.equal(fresh.headers['x-weather-cache'], 'miss');
  assert.equal((fresh.json() as { current: { temperature_2m: number } }).current.temperature_2m, 13);
  assert.equal(upstreamCalls, 3);
});

test('GET /weather/search returns an empty list for an empty query without calling upstream', async () => {
  const { fetchImpl, calls } = fakeFetch(() => { throw new Error('empty search must not call upstream'); });
  const weather = createWeatherService({ fetchImpl });
  for (const suffix of ['/weather/search', '/weather/search?q=', '/weather/search?q=%20%20']) {
    const out = await request(`${ROOM}${suffix}`, { weather });
    assert.equal(out.status, 200, suffix);
    assert.deepEqual(out.json(), { results: [] }, suffix);
    assert.equal(out.headers['cache-control'], 'no-store', suffix);
    assert.equal(out.headers['access-control-allow-origin'], undefined, suffix);
  }
  assert.equal(calls.length, 0);
});

test('GET /weather/search maps, cleans, deduplicates and limits Open-Meteo geocoding hits', async () => {
  const upstream = {
    results: [
      { id: 1, name: '苏州', admin1: '江苏省', country: '中国', latitude: 31.30408, longitude: 120.59538, timezone: 'Asia/Shanghai' },
      { id: 2, name: '苏州', admin1: '江苏省', country: '中国', latitude: 31.30408, longitude: 120.59538, timezone: 'Asia/Shanghai' },
      { id: 3, name: '眺望', admin1: '不存在', country: '中国', latitude: 95, longitude: 120 },
      { id: 4, name: ' 昆山\t', admin1: '江苏省', country: '中国', latitude: 31.385, longitude: 120.98, timezone: 'Asia/Shanghai' },
      { id: 5, name: '', admin1: '空名字', country: '中国', latitude: 31, longitude: 120 },
      { id: 6, name: '上海', admin1: '上海', country: '中国', latitude: 31.22222, longitude: 121.45806, timezone: 'Asia/Shanghai' },
      { id: 7, name: '杭州', admin1: '浙江省', country: '中国', latitude: 30.29365, longitude: 120.16142, timezone: 'Asia/Shanghai' },
      { id: 8, name: '南京', admin1: '江苏省', country: '中国', latitude: 32.06167, longitude: 118.77778, timezone: 'Asia/Shanghai' },
      { id: 9, name: '无锡', admin1: '江苏省', country: '中国', latitude: 31.56887, longitude: 120.28857, timezone: 'Asia/Shanghai' },
      { id: 10, name: '常州', admin1: '江苏省', country: '中国', latitude: 31.79167, longitude: 119.95, timezone: 'Asia/Shanghai' },
    ],
  };
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse(upstream));
  const weather = createWeatherService({ fetchImpl });
  const out = await request(searchUrl('  苏州  '), { weather });
  assert.equal(out.status, 200);
  const body = out.json() as { results: Array<Record<string, unknown>> };
  assert.equal(body.results.length, WEATHER_SEARCH_LIMIT, 'at most six hits');
  assert.deepEqual(body.results.map(entry => entry.name), ['苏州', '昆山', '上海', '杭州', '南京', '无锡']);
  assert.deepEqual(body.results[0], {
    name: '苏州', admin1: '江苏省', country: '中国', latitude: 31.30408, longitude: 120.59538,
    timezone: 'Asia/Shanghai', label: '苏州, 江苏省, 中国',
  });
  assert.equal(body.results[1]!.name, '昆山', 'upstream whitespace is cleaned');
  assert.equal(body.results[2]!.label, '上海, 中国', 'repeated words in a label are kept once');
  assert.ok(!out.text().includes('常州'), 'hits after the sixth valid one are dropped');
  assert.ok(!out.text().includes('空名字'), 'malformed rows are dropped, not guessed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url.origin + calls[0]!.url.pathname, 'https://geocoding-api.open-meteo.com/v1/search');
  assert.equal(calls[0]!.url.searchParams.get('name'), '苏州', 'the query is trimmed before it reaches Open-Meteo');
  assert.equal(calls[0]!.url.searchParams.get('count'), '6');
  assert.equal(calls[0]!.url.searchParams.get('language'), 'zh');

  const empty = fakeFetch(() => jsonResponse({ results: [] }));
  const noHits = await request(searchUrl('不存在的地方'), { weather: createWeatherService({ fetchImpl: empty.fetchImpl }) });
  assert.equal(noHits.status, 200);
  assert.deepEqual(noHits.json(), { results: [] });
});

test('GET /weather/search fails quietly: upstream errors and timeouts are 502 with an empty list', async () => {
  const cases: Array<[string, () => WeatherFetchResponse | Promise<WeatherFetchResponse>]> = [
    ['HTTP error', () => jsonResponse({ error: true, reason: 'rate limited' }, 429)],
    ['network error', () => { throw new Error('socket hang up at 10.0.0.2'); }],
    ['malformed JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } })],
    ['missing results', () => jsonResponse({})],
    ['results is not an array', () => jsonResponse({ results: 'nope' })],
  ];
  for (const [label, responder] of cases) {
    const weather = createWeatherService({ fetchImpl: fakeFetch(responder).fetchImpl });
    const out = await request(searchUrl('苏州'), { weather });
    assert.equal(out.status, 502, label);
    assert.deepEqual(out.json(), { error: 'geocoding unavailable', results: [] }, label);
    assert.equal(out.headers['cache-control'], 'no-store', label);
    assert.ok(!out.text().includes('socket hang up'), `${label}: the upstream error is not leaked`);
    assert.ok(!out.text().includes('rate limited'), `${label}: the upstream body is not leaked`);
  }

  const hanging = fakeFetch(({ signal }) => new Promise<WeatherFetchResponse>((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  const weather = createWeatherService({ fetchImpl: hanging.fetchImpl, geocodeTimeoutMs: 25 });
  const started = Date.now();
  const out = await request(searchUrl('苏州'), { weather });
  assert.equal(out.status, 502);
  assert.deepEqual(out.json(), { error: 'geocoding unavailable', results: [] });
  assert.ok(Date.now() - started < 2000);
});

test('GET /weather/locate is privacy-first: always {found:false}, no upstream call and no guessed city', async () => {
  const { fetchImpl, calls } = fakeFetch(() => { throw new Error('locate must never call upstream'); });
  const weather = createWeatherService({ fetchImpl });

  const out = await request(`${ROOM}/weather/locate`, { weather });
  assert.equal(out.status, 200);
  assert.deepEqual(out.json(), { found: false });
  assert.equal(out.headers['cache-control'], 'no-store');
  assert.equal(out.headers['access-control-allow-origin'], undefined);
  assert.equal(calls.length, 0);

  // Even without an injected service the route answers from the built-in service and touches no network.
  const defaults = await request(`${ROOM}/weather/locate`);
  assert.equal(defaults.status, 200);
  assert.deepEqual(defaults.json(), { found: false });

  // Coordinates or a query in the URL never turn locate into an echo or a hint.
  const withQuery = await request(`${ROOM}/weather/locate?lat=31.2&lon=121.4&q=${encodeURIComponent('苏州')}`, { weather });
  assert.deepEqual(withQuery.json(), { found: false });
  assert.deepEqual(await weather.locate(), { found: false });
  assert.equal(calls.length, 0, 'locate never asks an IP service or any other upstream');
});

test('weather routes are same-origin, host-checked, GET-only and scoped to their world prefix', async () => {
  const { fetchImpl, calls } = fakeFetch(({ url }) => {
    if (url.pathname.endsWith('/forecast')) return jsonResponse(UPSTREAM_OK);
    if (url.pathname.endsWith('/search')) {
      return jsonResponse({ results: [{ name: '苏州', admin1: '江苏省', country: '中国', latitude: 31.3, longitude: 120.6, timezone: 'Asia/Shanghai' }] });
    }
    throw new Error(`unexpected upstream ${url}`);
  });
  const weather = createWeatherService({ fetchImpl, now: () => 50_000 });
  const urls = [weatherUrl({ lat: '31.2', lon: '121.4' }), searchUrl('苏州'), `${ROOM}/weather/locate`];

  for (const url of urls) {
    assert.equal((await request(url, { weather, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, `cross-site ${url}`);
    assert.equal((await request(url, { weather, headers: { host: 'rebind.example' } })).status, 403, `rebind ${url}`);
    const allowed = await request(url, { weather, allowed: ['dsh.lan'], headers: { host: 'DSH.lan:8443' } });
    assert.equal(allowed.status, 200, `allowed host ${url}`);
    assert.equal(allowed.headers['cache-control'], 'no-store', url);
    assert.equal(allowed.headers['access-control-allow-origin'], undefined, url);
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
      const denied = await request(url, { weather, method });
      assert.equal(denied.status, 405, `${method} ${url}`);
      assert.equal(denied.headers.allow, 'GET', `${method} ${url}`);
      assert.match((denied.json() as { error: string }).error, /method not allowed/, `${method} ${url}`);
    }
    const other = await request(url.replace(ROOM, OTHER_ROOM), { weather });
    assert.equal(other.status, 404, `another world prefix must not reach this world's weather: ${url}`);
  }

  // Only the three allowed-host GETs reached this route; locate made no upstream call.
  assert.equal(calls.length, 2, 'denied, wrong-method and wrong-world requests never reached Open-Meteo');

  // Only the exact documented subpaths are weather endpoints.
  for (const suffix of ['/weather/', '/weather/extra', '/weatherforecast', '/weather/search/extra']) {
    const out = await request(`${ROOM}${suffix}`, { weather });
    assert.equal(out.status, 404, suffix);
  }
  assert.equal(calls.length, 2);
});
