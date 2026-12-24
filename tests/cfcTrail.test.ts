import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCfcTrail, readTrailSeed } from 'dsh-world-core/internal/cfc/trail';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 21, 1, 0) + minute * 60_000).toISOString();
const sample = (minute: number, v = 0, a = 0) => ({ ts: at(minute), valence: v, arousal: a });

test('trail keeps one drift point per minute, every event, and only the last 24 hours', () => {
  const trail = createCfcTrail();
  trail.tick(sample(0, .1));
  trail.tick({ ...sample(0, .2), ts: new Date(Date.parse(at(0)) + 30_000).toISOString() });
  trail.event({ ...sample(0, .3), ts: new Date(Date.parse(at(0)) + 40_000).toISOString() }, 'chat');
  trail.tick(sample(1, .4));
  assert.deepEqual(trail.list(Date.parse(at(1))).map(p => [p.v, p.k]), [[.1, undefined], [.3, 'chat'], [.4, undefined]]);
  assert.deepEqual(trail.list(Date.parse(at(24 * 60 + 1))).map(p => p.v), [.4]);
});

test('trail prunes on tick so an unopened console does not grow memory without bound', () => {
  const trail = createCfcTrail();
  for (let minute = 0; minute < 3 * 24 * 60; minute++) trail.tick(sample(minute));
  assert.equal(trail.list(Date.parse(at(3 * 24 * 60 - 1))).length, 24 * 60 + 1);
});

test('seeded points merge in time order and list returns copies', () => {
  const trail = createCfcTrail();
  trail.tick(sample(10, .5));
  trail.seed([{ t: at(5), v: -.5, a: .2, k: 'reflection' }]);
  const listed = trail.list(Date.parse(at(10)));
  assert.deepEqual(listed.map(p => p.t), [at(5), at(10)]);
  listed[0].v = 9;
  assert.equal(trail.list(Date.parse(at(10)))[0].v, -.5);
});

test('readTrailSeed reads only committed V/A facts in the window and never inner voice', t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-trail-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  assert.deepEqual(readTrailSeed(worldDir, Date.parse(at(0))), []);
  mkdirSync(join(worldDir, 'cfc'));
  const marker = 'DO-NOT-LEAK-INNER-VOICE';
  const row = (over: Record<string, unknown>) => JSON.stringify({ schemaVersion: 1, stage: 'committed', kind: 'chat', ts: at(0), valence: .2, arousal: -.1, innerVoice: marker, ...over });
  writeFileSync(join(worldDir, 'cfc', 'inner-voice.jsonl'), [
    row({ ts: at(-25 * 60) }),            // outside the 24h window
    row({ stage: 'preview' }),            // not committed
    row({ kind: 'decision' }),            // unknown kind
    row({ valence: 'x' }),                // not a number
    '{broken',                            // half-written or corrupt
    row({ ts: at(10) }),                  // later than now (clock rollback)
    row({ ts: at(-1), kind: 'reflection', valence: -.3, arousal: .4 }),
    row({}),
    '{"stage":"committed","kind":"chat","ts":"' + at(0),  // trailing half line
  ].join('\n'));
  const seeded = readTrailSeed(worldDir, Date.parse(at(0)));
  assert.deepEqual(seeded, [
    { t: at(-1), v: -.3, a: .4, k: 'reflection' },
    { t: at(0), v: .2, a: -.1, k: 'chat' },
  ]);
  assert.ok(!JSON.stringify(seeded).includes(marker));
});

test('readTrailSeed reads at most the last megabyte and drops the cut first line', t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-trail-big-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  mkdirSync(join(worldDir, 'cfc'));
  const filler = JSON.stringify({ stage: 'committed', kind: 'chat', ts: at(-2), valence: .9, arousal: .9, innerVoice: 'x'.repeat(2 * 1024 * 1024) });
  const last = JSON.stringify({ stage: 'committed', kind: 'alarm', ts: at(0), valence: .1, arousal: .1 });
  writeFileSync(join(worldDir, 'cfc', 'inner-voice.jsonl'), filler + '\n' + last + '\n');
  assert.deepEqual(readTrailSeed(worldDir, Date.parse(at(0))), [{ t: at(0), v: .1, a: .1, k: 'alarm' }]);
});
