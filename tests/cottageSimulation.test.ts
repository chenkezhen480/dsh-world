import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCottageModule, loadLayout } from '../src/cottage/index.ts';
import { changeWeather, newCottage, weatherAt, type CottageState } from '../src/cottage/life.ts';

const layout = await loadLayout(fileURLToPath(new URL('../packages/dsh-world-room/', import.meta.url)));
// For this seed the first three UTC slots are clear, rainy, then clear again.
const hour = (n: number) => Date.parse('2026-12-01T00:00:00Z') + n * 3_600_000;
const iso = (n: number) => new Date(hour(n)).toISOString();
const start = () => newCottage(9, layout, hour(0));

function cottage(t: TestContext, initial = start()) {
  const worldDir = mkdtempSync(join(tmpdir(), 'cottage-weather-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const file = join(worldDir, 'cottage.json'), faults: (string | undefined)[] = [];
  writeFileSync(file, JSON.stringify(initial));
  let time = hour(0);
  function open() {
    const room = createCottageModule({
      worldDir, layout, timeZone: 'UTC', partner: () => '阿明', isHome: id => id === 'home',
      now: () => time, onWeatherError: error => faults.push(error),
    });
    const tool = room.tools()[0] as unknown as { execute(input: Record<string, string>): Promise<string> };
    return {
      ...room, look: () => tool.execute({ action: 'look' }), go: (place: string) => tool.execute({ action: 'go', place }),
      do: (name: string, what = '') => tool.execute({ action: 'do', do: name, what }),
      news: (id = 'home') => room.elsewhere.news(new Date(time), { id } as never),
    };
  }
  const read = (): CottageState => JSON.parse(readFileSync(file, 'utf8'));
  return { open, file, read, faults, at: (n: number) => { time = hour(n); } };
}

test('old saves stay manual until opted in, and a matching manual choice also stops simulation', t => {
  for (const initial of [start(), changeWeather(start(), 'cloudy', hour(0))]) {
    const fx = cottage(t, initial);
    fx.at(7);
    const room = fx.open();
    assert.equal(room.view().weather.kind, initial.weather?.kind ?? 'sunny');
    assert.equal('weatherMode' in room.view(), false);
    assert.equal(readFileSync(fx.file, 'utf8'), JSON.stringify(initial));
    room.setWeather('simulated');
    assert.equal(room.view().weatherMode, 'simulated');
    assert.deepEqual(room.view().weather, { kind: 'rain', since: iso(7) }, 'rain never starts before opting in');
    room.setWeather('rain');
    assert.equal('simulationFrom' in fx.read(), false);
    fx.at(13);
    assert.deepEqual(fx.open().view().weather, { kind: 'rain', since: iso(7) });
  }
});

test('choosing sunny during simulated sunshine locks just that world to sunny', t => {
  const a = cottage(t), b = cottage(t);
  const manual = a.open(), simulated = b.open();
  manual.setWeather('simulated');
  simulated.setWeather('simulated');
  assert.deepEqual(manual.view().weather, { kind: 'sunny', since: null });
  manual.setWeather('sunny');
  a.at(7);
  b.at(7);
  assert.equal(a.open().view().weather.kind, 'sunny');
  assert.equal(simulated.view().weather.kind, 'rain');
  assert.deepEqual(a.read(), start());
});

test('reopening after a missed shower counts the rain for laundry and the garden without replaying old news', async t => {
  const fx = cottage(t);
  const room = fx.open();
  room.setWeather('simulated');
  await room.go('菜圃');
  await room.do('种菜', '白菜');
  fx.at(5);
  await room.go('晾衣绳');
  await room.do('晾衣服');
  const before = fx.read();
  fx.at(13);
  const reopened = fx.open();
  assert.deepEqual(reopened.news('other'), []);
  assert.deepEqual(fx.read(), before);
  assert.deepEqual(reopened.news().map(n => n.mark), [iso(12)]);
  assert.deepEqual(reopened.view().laundry, { dry: false, dryAt: iso(15) });
  assert.equal(fx.read().crop!.wateredUntil, iso(36));
  let hourly = before;
  for (let i = 6; i <= 13; i++) hourly = weatherAt(hourly, hour(i));
  assert.deepEqual(fx.read(), hourly);
  assert.equal(weatherAt(hourly, hour(13)), hourly, 'reading twice needs no new save');
  await assert.rejects(reopened.do('收衣服'), /还潮/);
  fx.at(15);
  assert.match(await reopened.do('收衣服'), /干衣服/);
});

test('the tool, alarm, snapshot and manual override can each be the first to notice rain', async t => {
  for (const entry of ['tool', 'alarm', 'snapshot', 'manual']) {
    const fx = cottage(t);
    const room = fx.open();
    room.setWeather('simulated');
    await room.go('晾衣绳');
    fx.at(7);
    if (entry === 'tool') await assert.rejects(room.do('晾衣服'), /下雨/);
    if (entry === 'alarm') assert.match(room.alarmFacts(new Date(hour(7))), /下雨/);
    if (entry === 'snapshot') assert.equal(room.view().weather.kind, 'rain');
    if (entry === 'manual') room.setWeather('rain');
    assert.equal(fx.read().weather!.since, iso(6));
    fx.at(4);
    assert.match(await room.look(), /下雨/);
    assert.deepEqual(room.view().weather, { kind: 'rain', since: iso(6) });
  }
});

test('a failed weather save leaves the snapshot readable and prevents a deed until the next successful save', async t => {
  const fx = cottage(t);
  const room = fx.open();
  room.setWeather('simulated');
  await room.go('厨房');
  fx.at(7);
  renameSync(fx.file, fx.file + '.saved');
  mkdirSync(fx.file);
  assert.equal(room.view().weather.kind, 'rain');
  assert.match(fx.faults[0]!, /存档失败/);
  await assert.rejects(room.do('做饭', '粥'), /存档失败/);
  assert.throws(() => room.setWeather('sunny'), /存档失败/);
  rmdirSync(fx.file);
  renameSync(fx.file + '.saved', fx.file);
  assert.equal(fx.read().simulationFrom, hour(0));
  assert.equal(room.view().pot, null);
  assert.deepEqual(fx.faults, ['小屋天气存档失败', undefined]);
  assert.equal(fx.read().simulationFrom, hour(6));
  assert.match(await room.do('做饭', '粥'), /下锅/);
});

test('an invalid simulation time cannot overwrite a current save', t => {
  const fx = cottage(t);
  for (const simulationFrom of [null, -1, 0.5, 'yesterday', Number.MAX_SAFE_INTEGER]) {
    const raw = JSON.stringify({ ...start(), simulationFrom });
    writeFileSync(fx.file, raw);
    assert.throws(fx.open, /模拟天气/);
    assert.equal(readFileSync(fx.file, 'utf8'), raw);
  }
});
