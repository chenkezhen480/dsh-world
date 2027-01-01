import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { buildWeatherSource } from '../packages/dsh-world-room/js/weather-live.js';

// Resolve the same local assets as the room's import map, without a WebGL context.
const hooks = registerHooks({ resolve(specifier, context, next) {
  return next(specifier.startsWith('cottage/')
    ? new URL('../packages/dsh-world-room/' + specifier.slice('cottage/'.length), import.meta.url).href
    : specifier, context);
} });
const [{ createWeatherBoard }, { notebook }] = await Promise.all([
  import('../packages/dsh-world-room/js/weatherBoard.js'),
  import('../packages/dsh-world-room/js/observer.js'),
]).finally(() => hooks.deregister());

const now = Date.parse('2027-01-02T04:15:00Z');
function city(code, day = 0, wind = 10) {
  return buildWeatherSource({
    time: '2027-01-01T23:15', weather_code: code, is_day: day, temperature_2m: 3,
    relative_humidity_2m: 83, wind_speed_10m: wind, wind_direction_10m: 225,
  }, now, { place: '甲城', utcOffsetSeconds: -5 * 3600 });
}

function board(t) {
  const labels = [], option = {};
  const ctx = new Proxy({
    fillText: text => labels.push(text),
    createLinearGradient: () => ({ addColorStop() {} }),
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  t.after(() => { delete globalThis.document; });
  globalThis.document = {
    createElement: () => ({ getContext: () => ctx }), getElementById: () => option,
  };
  const sign = createWeatherBoard({ add() {} });
  return (life) => {
    labels.length = 0;
    sign.update(life, 'Asia/Shanghai', now, 12);
    return { title: option.title, labels: [...labels], color: sign.face.material.color.r };
  };
}

test('a city observation keeps its own date, night and rain when the cottage changes weather', t => {
  const update = board(t);
  const life = { weather: { kind: 'sunny' }, weatherSource: city(61) };
  const night = update(life);
  assert.match(night.title, /甲城.*城市实况.*1·1.*3°C.*雨.*23:15/);
  assert.ok(night.labels.includes('雨'));
  assert.ok(night.color < 1);
  assert.equal(update({ ...life, weather: { kind: 'rain' } }).title, night.title);
  assert.match(notebook(life, 'Asia/Shanghai').source, /甲城.*实况/);
  assert.equal(life.weather.kind, 'sunny');
  assert.match(update({ weatherSource: city(0, 0, 0) }).title, /静风/);
  assert.match(update({ weatherSource: city(0, 0, 180) }).title, /西南风 15 级/);
  life.weatherSource.error = true;
  assert.match(update(life).title, /缓存.*23:15/);
  assert.match(notebook(life, 'Asia/Shanghai').source, /缓存/);
});

test('the board retains city conditions outside the three cottage skies and clears an unavailable location', t => {
  const update = board(t);
  for (const [code, label] of [[0, '晴'], [2, '多云'], [3, '阴'], [45, '雾'], [71, '雪'], [95, '雷雨']]) {
    const result = update({ weather: { kind: 'rain' }, weatherSource: city(code, 1) });
    assert.ok(result.labels.includes(label));
    assert.equal(result.color, 1);
  }
  const empty = update({ weatherSource: { mode: 'unavailable', reason: 'no-location' } });
  assert.ok(empty.labels.includes('暂无天气'));
  assert.doesNotMatch(empty.title, /甲城|3°C/);
  assert.match(empty.title, /设置地点/);
  assert.equal(update(null).title, '');
});
