import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCottage, newCottage, parseCottage, describe, type CottageState } from '../src/cottage/life.ts';
import { createCottageModule, loadLayout } from '../src/cottage/index.ts';
// @ts-expect-error plain browser module, no types
import { GENERATOR, createWorld, chunkKey, chunkOf } from '../packages/dsh-world-room/js/world.js';
// @ts-expect-error plain browser module, no types
import { PLACES, route } from '../packages/dsh-world-room/js/places.js';

const PACKAGE_DIR = fileURLToPath(new URL('../packages/dsh-world-room/', import.meta.url));
const layout = await loadLayout(PACKAGE_DIR);
const T0 = Date.parse('2026-12-30T08:00:00Z'), MIN = 60_000, HOUR = 60 * MIN;
const iso = (time: number) => new Date(time).toISOString();
const legacyChange = { '-1,0': { removed: ['yard:bed'], added: [{ id: 'her:garden:1', kind: 'flowers', at: [-3, 3, 0] }] } };

function legacy(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seed: 42, generator: 1, at: 'garden', since: iso(T0 - 5 * HOUR),
    pot: { dish: '番茄蛋汤', readyAt: iso(T0 + 10 * MIN) },
    laundry: { dryAt: iso(T0 + 2 * HOUR) },
    crop: { name: '小番茄', sownAt: iso(T0 - 2 * HOUR), wateredUntil: iso(T0 + 3 * HOUR), growth: 3.5, countedAt: iso(T0 - 30 * MIN) },
    weather: { kind: 'rain', since: iso(T0 - HOUR) },
    changes: legacyChange,
    ...extra,
  };
}

test('the room layout and its loadLayout interface are the v2 generator', () => {
  assert.equal(layout.GENERATOR, 2);
  assert.equal(GENERATOR, 2);
  assert.equal(PLACES.room.name, '屋子中间');
  assert.equal(PLACES.garden.name, '菜圃');
  assert.equal(typeof layout.chunkOf, 'function');
  assert.equal(typeof layout.chunkKey, 'function');
  assert.deepEqual(chunkKey(...chunkOf(3.12, -3.44)), '0,-1');
  assert.equal(typeof route, 'function');
  assert.ok(route('room', 'garden').length > 1);
  // The land is remade for the new layout and its generator tag matches what dsh-world stores.
  const world = createWorld({ seed: 42 });
  assert.equal(world.version, 2);
  assert.equal(world.chunk(0, -1).objects.some((thing: { id: string }) => thing.id === 'yard:bed'), true);
});

test('a generator-1 cottage keeps its seed and layout-free life, and is moved onto the new layout', () => {
  const before = legacy();
  const read = readCottage(before, layout, T0);
  assert.equal(read.migrated, true);
  const state = read.state;
  assert.equal(state.generator, 2);
  assert.equal(state.seed, 42, 'the seed and so the same land are kept');
  assert.equal(state.at, 'room', 'the old position is reset to a safe place in the new layout');
  assert.equal(state.since, iso(T0));
  assert.deepEqual(state.changes, {}, 'old chunk changes would remove/move the wrong things in the new yard');
  assert.deepEqual(state.pot, { dish: '番茄蛋汤', readyAt: iso(T0 + 10 * MIN) });
  assert.deepEqual(state.laundry, { dryAt: iso(T0 + 2 * HOUR) });
  assert.deepEqual(state.crop, { name: '小番茄', sownAt: iso(T0 - 2 * HOUR), wateredUntil: iso(T0 + 3 * HOUR), growth: 3.5, countedAt: iso(T0 - 30 * MIN) });
  assert.deepEqual(state.weather, { kind: 'rain', since: iso(T0 - HOUR) });
  assert.deepEqual(parseCottage(JSON.parse(JSON.stringify(state)), layout), state, 'the migrated state is valid under the strict current parser');
  assert.deepEqual(state.changes, {}, 'stored changes are not edited in place');
  assert.deepEqual(before.changes, legacyChange, 'the input object is not mutated');
});

test('a generator-1 cottage with broken optional fields keeps only what can still be read', () => {
  const read = readCottage(legacy({
    pot: { dish: 7, readyAt: 'soon' },
    laundry: { dryAt: 'later' },
    crop: { name: '小番茄', sownAt: 'soon' },
    weather: { kind: 'snow', since: iso(T0) },
  }), layout, T0);
  assert.equal(read.migrated, true);
  const state = read.state;
  assert.equal(state.seed, 42);
  assert.equal(state.generator, 2);
  assert.equal(state.at, 'room');
  assert.equal(state.pot, undefined);
  assert.equal(state.laundry, undefined);
  assert.equal(state.crop, undefined);
  assert.equal(state.weather, undefined);
  assert.deepEqual(state.changes, {});
  assert.deepEqual(parseCottage(state, layout), state);
  // A soaked line ({}) is a valid old state and is kept as-is.
  assert.deepEqual(readCottage(legacy({ laundry: {} }), layout, T0).state.laundry, {});
});

test('a current-generation file is still parsed strictly, and an unknown generator is refused', () => {
  const current = newCottage(42, layout, T0);
  assert.deepEqual(readCottage(current, layout, T0), { state: current, migrated: false });
  assert.throws(() => readCottage({ ...current, at: 'moon' }, layout, T0), /不认识：moon/);
  assert.throws(() => readCottage({ ...legacy(), seed: 'x' }, layout, T0), /seed 和 generator 要是整数/);
  assert.throws(() => readCottage({ ...legacy(), generator: 3 }, layout, T0), /第 3 版的规则长出来的.*第 2 版/);
  assert.throws(() => readCottage({ ...legacy(), generator: 0 }, layout, T0), /第 0 版的规则长出来的/);
  assert.throws(() => readCottage(null, layout, T0), /不是一个对象/);
});

test('the module migrates an old cottage.json in place on startup, then runs on the new layout', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cottage-generator-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'cottage.json');
  writeFileSync(file, JSON.stringify(legacy(), null, 2));
  let clock = T0;
  const module = createCottageModule({ worldDir: dir, layout, timeZone: 'UTC', partner: () => '阿明', isHome: id => id === 'home', now: () => clock });

  const stored = JSON.parse(readFileSync(file, 'utf8')) as CottageState;
  assert.equal(stored.generator, 2, 'the file is written back in the current generation');
  assert.equal(stored.seed, 42);
  assert.equal(stored.at, 'room');
  assert.deepEqual(stored.changes, {});
  assert.equal(stored.pot!.dish, '番茄蛋汤');
  assert.equal(stored.crop!.name, '小番茄');
  assert.equal(module.view().at, 'room');
  assert.equal(module.view().generator, 2);
  assert.equal(module.view().pot!.dish, '番茄蛋汤');

  const [tool] = module.tools();
  const run = (input: Record<string, unknown>) => (tool as unknown as { execute(input: Record<string, unknown>): Promise<string> }).execute(input);
  assert.match(await run({ action: 'look' }), /^我在屋子中间，/);
  assert.match(await run({ action: 'go', place: '菜圃' }), /^到菜圃了/);
  await assert.rejects(run({ action: 'do', do: '收菜' }), /小番茄还没熟/, 'the kept crop is still growing on the new layout');

  // A second module reads the migrated file as current-generation state; nothing is migrated again.
  clock = T0 + MIN;
  const again = createCottageModule({ worldDir: dir, layout, timeZone: 'UTC', partner: () => '阿明', isHome: id => id === 'home', now: () => clock });
  assert.equal(again.view().generator, 2);
  assert.equal(again.view().seed, 42);
  assert.equal(again.view().at, 'garden', 'the new position is stored normally after migration');
});

test('a broken or future-generation cottage.json is refused and left byte-for-byte alone', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cottage-generator-broken-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'cottage.json');
  const timeZone = 'UTC', partner = () => '阿明', isHome = (_id: string) => true;
  const make = () => createCottageModule({ worldDir: dir, layout, timeZone, partner, isHome, now: () => T0 });

  const future = JSON.stringify({ ...legacy(), generator: 99 }, null, 2);
  writeFileSync(file, future);
  assert.throws(make, /第 99 版的规则长出来的.*第 2 版/);
  assert.equal(readFileSync(file, 'utf8'), future, 'a newer file is not overwritten');

  const current = JSON.stringify({ ...newCottage(7, layout, T0), at: 'moon' }, null, 2);
  writeFileSync(file, current);
  assert.throws(make, /不认识：moon/);
  assert.equal(readFileSync(file, 'utf8'), current, 'a broken current file is reported, not patched over');

  writeFileSync(file, '{"seed":1');
  assert.throws(make);
  assert.equal(readFileSync(file, 'utf8'), '{"seed":1');
});

test('an old garden position and old plantings still describe a valid, readable state under the new generator', () => {
  // Old files could be at garden / have old chunk changes. After migration she is in the room and can walk
  // to the new garden; describe() only ever names places that exist in the new PLACES.
  const migrated = readCottage(legacy(), layout, T0).state;
  const text = describe(migrated, layout, T0, 'UTC');
  assert.match(text, /^我在屋子中间，/);
  assert.match(text, /这里没有要做的事。/);
  assert.ok(text.includes('能去：厨房、餐桌'));
  assert.equal(migrated.at, 'room');
  assert.match(text, /菜圃：小番茄刚发芽|菜圃：小番茄正在长/, 'the kept crop is reported as still growing in the new garden bed');
});
