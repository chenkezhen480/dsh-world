import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/ecosystem/an/web/journal.js', import.meta.url), 'utf8');
const create = runInNewContext(source + '\ncreateJournal', { crypto: globalThis.crypto });
function store() {
  const items = new Map();
  return { getItem: k => items.get(k) ?? null, setItem: (k, v) => items.set(k, v) };
}
test('an journal isolates connection and world, preserves drafts and counts Unicode code points', () => {
  const storage = store(), a = create(storage, 'home', 'a');
  const text = '🌊'.repeat(3000);
  a.read();
  a.commit([a.create('draft', text)]);
  const [item] = create(storage, 'home', 'a').read();
  assert.equal(item.text, text);
  assert.throws(() => a.create('draft', text + '！'));
  assert.equal(a.invitation(item).ready, false);
  const { limit } = a.invitation(item);
  const short = a.invitation(item, '🌊'.repeat(limit));
  assert.equal(short.ready, true);
  assert.equal(a.length(short.text), 2000);
  assert.equal(a.invitation(item, '🌊'.repeat(limit + 1)).ready, false);
  assert.equal(item.text, text);
  assert.equal(create(storage, 'home', 'b').read().length, 0);
  assert.equal(create(storage, 'other', 'a').read().length, 0);
});
test('an journal uses calendar days and preserves the appointment offset in a shared message', () => {
  const now = +new Date(2026, 11, 16, 20, 0);
  const a = create(store(), 'home', 'a', () => now);
  const late = a.create('date', '看海', '2026-12-16T22:00');
  assert.equal(a.relative(late.at), '今天');
  assert.equal(a.relative(+new Date(2026, 11, 17, 0, 1)), '明天');
  assert.equal(a.relative(+new Date(2026, 11, 15, 23, 59)), '昨天');
  const at = Date.parse('2026-12-16T20:00:00+08:00');
  assert.match(a.invitation({ ...late, at, offset: 480 }).text, /2026-12-16 20:00 UTC\+08:00/);
  assert.equal(a.timestamp(at, -210), '2026-12-16 08:30 UTC-03:30');
  assert.throws(() => a.create('date', 'test', '2026-02-30T12:00'));
});
test('an capsules cannot be shared early and open without scheduling a message', () => {
  let now = +new Date(2026, 11, 16, 20, 0);
  const a = create(store(), 'home', 'a', () => now);
  assert.throws(() => a.create('capsule', 'past', '2026-12-16T18:00'));
  const item = a.create('capsule', 'later', '2026-12-16T20:01');
  assert.ok(a.hidden(item));
  assert.throws(() => a.invitation(item));
  now = item.at;
  assert.equal(a.hidden(item), false);
  assert.ok(a.invitation(item).ready);
});
test('an journal import is selective, rejects invalid or wrong-world data and protects concurrent edits', () => {
  const storage = store(), first = create(storage, 'home', 'a'), second = create(storage, 'home', 'a');
  first.read(); second.read();
  const item = first.create('post', 'only my text');
  const old = JSON.stringify({ decor: {}, entries: [{ ...item, comments: [{ text: 'private' }] }, { kind: 'star' }] });
  const merged = first.merge([], old);
  assert.equal(merged.added, 1);
  assert.equal(merged.skipped, 1);
  assert.equal(merged.entries[0].comments, undefined);
  first.commit(merged.entries);
  assert.throws(() => second.commit([]));
  assert.equal(first.merge(first.read(), old).added, 0);
  const raw = first.encode(first.read());
  assert.throws(() => create(storage, 'home', 'b').merge([], raw));
  assert.throws(() => first.merge([], raw.replace('"post"', '"__proto__"')));
  assert.equal(storage.getItem(first.key), raw);
  storage.setItem(first.key, '{');
  assert.throws(() => first.read());
  assert.equal(storage.getItem(first.key), '{');
});
