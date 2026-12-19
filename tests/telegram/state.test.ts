import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  TELEGRAM_RECENT_IDS_LIMIT,
  emptyTelegramState,
  openTelegramState,
  parseTelegramState,
} from '../../src/ecosystem/telegram/state.ts';

function tempDir(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('缺失文件 → 空状态；保存后读回 offset / 计数 / recentIds / overrides', t => {
  const file = join(tempDir(t), 'telegram.json');
  const state = openTelegramState(file);
  assert.deepEqual(state.data, emptyTelegramState());
  assert.equal(state.fault, undefined);
  assert.equal(state.readOnly, false);

  state.setOffset(123);
  state.bump('received');
  state.bump('sent', 2);
  assert.equal(state.remember('update:1'), true);
  assert.equal(state.remember('update:1'), false);
  state.setOverride('-100', { groupTrigger: 'all', groupKeywords: ['Kaki'] });
  state.save();

  const reloaded = openTelegramState(file);
  assert.equal(reloaded.data.offset, 123);
  assert.deepEqual(reloaded.data.counters, { received: 1, sent: 2, ignored: 0, errors: 0 });
  assert.deepEqual(reloaded.data.recentIds, ['update:1']);
  assert.deepEqual(reloaded.data.overrides['-100'], { groupTrigger: 'all', groupKeywords: ['Kaki'] });
  reloaded.deleteOverride('-100');
  assert.equal(reloaded.getOverride('-100'), undefined);
  assert.throws(() => reloaded.setOffset(-1), RangeError);
});

test('recentIds 上限 500：旧的先丢，持久化后仍是 500', t => {
  const dir = tempDir(t);
  const file = join(dir, 'telegram.json');
  const state = openTelegramState(file);
  for (let i = 0; i < 520; i++) state.remember(`id:${i}`);
  assert.equal(TELEGRAM_RECENT_IDS_LIMIT, 500);
  assert.equal(state.data.recentIds.length, 500);
  assert.equal(state.data.recentIds[0], 'id:20');
  assert.equal(state.data.recentIds.at(-1), 'id:519');
  state.save();

  assert.equal(openTelegramState(file).data.recentIds.length, 500);
  assert.equal(openTelegramState(file).data.recentIds[0], 'id:20');
});

test('坏文件 → 空状态 + fault，不崩也不覆盖原文件（只读）', t => {
  const file = join(tempDir(t), 'telegram.json');
  writeFileSync(file, '{not json', 'utf8');
  const faults: string[] = [];
  const state = openTelegramState(file, { onFault: message => faults.push(message) });
  assert.ok(state.fault !== undefined);
  assert.ok(state.readOnly);
  assert.deepEqual(state.data, emptyTelegramState());
  assert.equal(faults.length, 1);
  state.setOffset(5);
  state.save();
  assert.equal(readFileSync(file, 'utf8'), '{not json');
});

test('结构不对也算坏文件；缺字段用默认（v6 §8 兼容）', t => {
  const dir = tempDir(t);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, JSON.stringify({ offset: 'x' }), 'utf8');
  assert.ok(openTelegramState(bad).fault !== undefined);
  assert.equal(parseTelegramState({ offset: 'x' }), undefined);

  const partial = join(dir, 'partial.json');
  writeFileSync(partial, JSON.stringify({ offset: 7, counters: { sent: 1 }, recentIds: ['a'] }), 'utf8');
  const state = openTelegramState(partial);
  assert.equal(state.fault, undefined);
  assert.equal(state.data.offset, 7);
  assert.equal(state.data.counters.sent, 1);
  assert.equal(state.data.counters.received, 0);
  assert.deepEqual(state.data.recentIds, ['a']);
  assert.deepEqual(state.data.overrides, {});
});

test('原子写：tmp+rename 不残留临时文件，落盘是格式化 JSON', t => {
  const dir = tempDir(t);
  const file = join(dir, 'telegram.json');
  const state = openTelegramState(file);
  state.setOffset(9);
  state.save();
  assert.deepEqual(readdirSync(dir), ['telegram.json']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).offset, 9);
  assert.ok(readFileSync(file, 'utf8').endsWith('\n'));
});
