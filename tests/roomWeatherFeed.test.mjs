import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWeatherSource } from '../packages/dsh-world-room/js/weather-live.js';

const current = {
  time: '2027-01-01T23:15', temperature_2m: 3, relative_humidity_2m: 83, is_day: 0,
  weather_code: 61, wind_speed_10m: 18, wind_direction_10m: 225,
};

test('city observations keep local time, condition and daylight together', () => {
  const source = buildWeatherSource(current, 0, { place: '甲城', utcOffsetSeconds: -18000 });
  const { observation, validAt, windSpeed } = source.current;
  assert.equal(validAt, Date.parse('2027-01-02T04:15Z'));
  assert.equal(windSpeed, 5);
  assert.equal(observation.timeText, '23:15');
  assert.match(observation.dateText, /^1·1 /);
  assert.equal(observation.cond, '雨');
  assert.equal(observation.tod, 'night');
  for (const key of ['time', 'weather_code', 'is_day']) {
    const old = buildWeatherSource({ ...current, [key]: undefined });
    assert.equal(old.current.temperature, 3);
    assert.equal(old.current.observation, undefined);
  }
});

test('only the selected city can supply the live board, including cached readings', async t => {
  const a = { name: '甲城', latitude: 1, longitude: 2 };
  const b = { name: '乙城', latitude: 3, longitude: 4 };
  const life = { weather: { kind: 'sunny' } };
  const element = () => Object.assign(new EventTarget(), {
    dataset: {}, classList: { remove() {} }, append() {}, setAttribute() {},
  });
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: () => null, createElement: element, head: element(), body: element(),
  });
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage: { getItem: () => JSON.stringify(a), setItem() {} },
    __newCottage: { ready: true, getSnapshot: () => ({ state: { life }, timeZone: 'Asia/Shanghai' }) },
  });
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  t.mock.method(globalThis, 'setInterval', () => 0);
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const response = cache => ({ ok: true, json: async () => ({ current }), headers: new Headers({ 'x-weather-cache': cache }) });
  const first = Promise.withResolvers();
  let reply = first.promise;
  t.mock.method(globalThis, 'fetch', async () => reply);
  const { weatherLiveReady } = await import('../packages/dsh-world-room/js/weather-live.js?test');
  await weatherLiveReady;
  const api = window.__dshWeatherLive;
  const started = api.feed.refresh();
  first.resolve(response('stale'));
  await started;
  assert.equal(api.source.city, a.name);
  assert.equal(api.source.error, true);
  reply = response('hit');
  await api.feed.refresh();
  const fresh = api.source;
  assert.equal(fresh.error, false);
  reply = { ok: false };
  await api.feed.refresh();
  assert.deepEqual(api.source, { ...fresh, error: true });
  assert.equal(life.weatherSource, api.source);

  const late = Promise.withResolvers();
  reply = late.promise;
  const old = api.feed.refresh();
  const location = Promise.withResolvers();
  reply = location.promise;
  const locating = api.relocateWeather();
  reply = { ok: false };
  await api.setLocation(b);
  assert.equal(life.weatherSource.mode, 'unavailable');
  await api.feed.refresh();
  late.resolve(response('miss'));
  location.resolve({ ok: true, json: async () => ({ found: true, ...a }) });
  await Promise.all([old, locating]);
  assert.equal(api.location.name, b.name);
  assert.equal(api.source.reason, 'weather-unavailable');
  assert.equal(api.source.city, '');
  reply = response('miss');
  await api.feed.refresh();
  assert.equal(api.source.city, b.name);
  assert.equal(api.source.error, false);
  assert.equal(life.weather.kind, 'sunny');
  assert.deepEqual(api.errors, []);
});
