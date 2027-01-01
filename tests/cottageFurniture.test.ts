import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCottageModule, loadLayout } from '../src/cottage/index.ts';
import { act, doable, goTo, newCottage, parseCottage, type CottageState, type Layout } from '../src/cottage/life.ts';
// @ts-expect-error plain browser module, no types
import { roomState } from '../packages/dsh-world-room/js/state.js';
// @ts-expect-error plain browser module, no types
import { furnishing } from '../packages/dsh-world-room/js/furniture.js';

const layout = await loadLayout(fileURLToPath(new URL('../packages/dsh-world-room/', import.meta.url)));
const now = Date.parse('2026-12-30T08:00:00Z');

function world(t: TestContext) {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-furnishing-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  return (places: Layout = layout) => {
    const room = createCottageModule({ worldDir, layout: places, timeZone: 'UTC', partner: () => '阿明', isHome: () => true, now: () => now });
    const [tool] = room.tools();
    const run = (input: Record<string, string>) => (tool as unknown as { execute(input: Record<string, string>): Promise<string> }).execute(input);
    return {
      room, note: tool!.description, file: join(worldDir, 'cottage.json'),
      go: (place: string) => run({ action: 'go', place }), look: () => run({ action: 'look' }),
      change: (name: string, what: string) => run({ action: 'do', do: name, what }),
    };
  };
}

test('the same room package shows each world its own table and remembers the picture when put away', async t => {
  const open = world(t);
  const { room, note, look, go, change } = open();
  const other = world(t)();
  assert.match(note, /换桌子.*圆餐桌.*方餐桌.*画桌.*换画.*鲸海.*春樱.*月夜/);
  assert.match(await look(), /圆餐桌/);
  assert.match(await change(' 换桌子 ', '画桌'), /画桌.*吃饭去厨房.*换画/);
  assert.equal(room.view().artPreset, 'whale');
  assert.doesNotMatch(await look(), /小圆桌|圆餐桌|方餐桌/);
  assert.match(room.alarmFacts(new Date(now)), /画桌/);
  await assert.rejects(change('换画', '月夜'), /先去画桌/);
  await assert.rejects(go('餐桌'), /没有/);
  assert.match(await go('画桌'), /到画桌了.*鲸海.*换画/);
  for (const [key, title] of Object.entries(layout.FURNITURE!.pictures)) {
    await change('换画', title);
    assert.equal(room.view().artPreset, key);
    const snapshot = JSON.parse(JSON.stringify({ running: true, life: { status: 'idle' }, room: { life: room.view() } }));
    assert.equal(furnishing(roomState(snapshot).life).label, `画桌 · ${title}`);
    assert.ok(room.alarmFacts(new Date(now)).includes(title));
  }
  await change('换画', '月夜');
  await change('换桌子', '方餐桌');
  assert.equal(room.view().at, 'table');
  assert.equal(room.view().tablePreset, 'linen');
  assert.ok(!('artPreset' in room.view()));
  assert.match(await look(), /我在餐桌.*蓝格桌旗/);
  await assert.rejects(go('圆餐桌'), /没有/);
  await assert.rejects(go('画桌'), /没有/);
  assert.match(await go('方餐桌'), /已经在餐桌/);
  assert.match(await go('电脑桌'), /到书桌/);
  const again = open();
  assert.equal(again.room.view().tablePreset, 'linen');
  await again.change('换桌子', 'studio');
  assert.equal(again.room.view().artPreset, 'moon');
  assert.match(await other.look(), /圆餐桌/);
  assert.equal(layout.PLACES.table!.name, '餐桌');
});

test('changing the table keeps the dish and position, and eating needs a dining table or the kitchen', () => {
  const start = newCottage(42, layout, now);
  assert.equal(act(start, layout, '换桌子', '圆餐桌', now).state, start);
  const kitchen = goTo(start, layout, '厨房', now).state;
  const cooking = act(kitchen, layout, '做饭', '粥', now).state;
  const table = goTo(cooking, layout, '餐桌', now).state;
  const studio = act(table, layout, '换桌子', '画桌', now + 1000).state;
  assert.deepEqual(studio, { ...table, tablePreset: 'studio' });
  const ready = Date.parse(studio.pot!.readyAt);
  assert.ok(!doable(studio, layout).includes('吃饭'));
  assert.throws(() => act(studio, layout, '吃饭', '', ready), /吃饭要先去厨房$/);
  assert.equal(act(goTo(studio, layout, '厨房', ready).state, layout, '吃饭', '', ready).state.pot, undefined);
  for (const choice of ['圆餐桌', '方餐桌']) {
    const restored: CottageState = act(studio, layout, '换桌子', choice, ready).state;
    assert.ok(doable(restored, layout).includes('吃饭'));
    assert.equal(act(restored, layout, '吃饭', '', ready).state.pot, undefined);
  }
});

test('only catalogue choices made in the right place can change a save', async t => {
  const open = world(t);
  const { file, change, go } = open();
  await go('前院');
  await assert.rejects(change('换桌子', '画桌'), /回屋|屋内/);
  await go('餐桌');
  await assert.rejects(change('换画', '春樱'), /画桌/);
  await change('换桌子', 'studio');
  const saved = readFileSync(file, 'utf8');
  for (const value of ['', 'constructor', '__proto__', '电脑桌', 'https://invalid.test/art', '{"x":1}']) {
    for (const name of ['换桌子', '换画']) await assert.rejects(change(name, value), /只能选/);
  }
  assert.equal(readFileSync(file, 'utf8'), saved);
  assert.throws(() => parseCottage({ ...JSON.parse(saved), tablePreset: 'constructor' }, layout), /桌子/);
  const broken = JSON.stringify({ ...JSON.parse(saved), artPreset: {} });
  writeFileSync(file, broken);
  assert.throws(() => open(), /画作/);
  assert.equal(readFileSync(file, 'utf8'), broken);
});

test('opening an old save is read-only and a package without a catalogue keeps its original tools', async t => {
  const open = world(t);
  const { file } = open();
  const original = JSON.stringify(newCottage(42, layout, now));
  writeFileSync(file, original);
  const older = open({ ...layout, FURNITURE: undefined });
  assert.doesNotMatch(older.note, /换桌子|换画/);
  await assert.rejects(older.change('换桌子', '画桌'));
  assert.match(await open().look(), /圆餐桌/);
  assert.equal(readFileSync(file, 'utf8'), original);
  await open().change('换桌子', '画桌');
  const fallback = open({ ...layout, FURNITURE: undefined });
  assert.match(await fallback.go('餐桌'), /吃饭/);
  await assert.rejects(fallback.change('换画', '春樱'));
  assert.equal(open().room.view().tablePreset, 'studio');
});
