import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VACfCEngineV3TS } from '../src/cfc/engine.ts';
import { createWorldClock } from '../src/cfc/lifecycle.ts';

const weights = JSON.parse(readFileSync(new URL('../assets/cfc/va_cfc_v3_2_weights.json', import.meta.url)));
const start = '2026-12-14T15:00:00+08:00';
const hook = { ts: start, type: 'self_emotional_hook' };

function fixture() {
  let ts = start;
  let saved;
  let writes = 0;
  let fail = false;
  let alarm = {};
  const queue = new Set();
  const claims = [];
  const make = () => createWorldClock({
    engine: new VACfCEngineV3TS(weights), worldId: 'w', weightsId: 'factory', tickMs: 1000,
    now: () => ts, alarm: () => alarm, load: () => structuredClone(saved),
    save(data) {
      if (fail) throw new Error('disk');
      saved = JSON.parse(JSON.stringify(data));
      writes++;
    },
    timers: { set(fn) { queue.add(fn); return fn; }, clear(fn) { queue.delete(fn); } },
    claim(point, signal) { claims.push({ point, signal }); return true; },
    fault(error) { throw error; },
  });
  return {
    make, queue, claims, saved: () => saved, writes: () => writes,
    fail(value) { fail = value; }, alarm(value) { alarm = value; },
    at(value) { ts = value; },
    tick() { for (const fn of [...queue]) { queue.delete(fn); fn(); } },
  };
}

test('停止时保存当刻视图和原始 h，重建进程后补时与连续推演完全一致', () => {
  const f = fixture();
  const clock = f.make();
  const signal = clock.start();
  assert.equal(clock.start(), signal);
  assert.equal(f.queue.size, 1);
  clock.event(signal, hook);
  const anchor = f.saved().anchor;
  f.at('2026-12-14T15:03:00+08:00');
  f.tick();
  assert.equal(f.writes(), 1);
  f.at('2026-12-14T15:04:00+08:00');
  const before = clock.sample();
  clock.stop();
  clock.stop();
  assert.equal(signal.aborted, true);
  assert.equal(f.queue.size, 0);
  assert.equal(f.writes(), 2);
  assert.deepEqual(f.saved().anchor, anchor);
  assert.deepEqual(f.saved().stoppedAt, before);
  assert.throws(() => clock.sample());
  const resume = '2026-12-14T15:15:00+08:00';
  f.at(resume);
  f.tick();
  assert.equal(f.claims.length, 0);
  const fresh = f.make();
  const next = fresh.start();
  assert.equal(fresh.snapshot().offlineMs, 11 * 60000);
  const uninterrupted = new VACfCEngineV3TS(weights);
  uninterrupted.onEvent(hook);
  const expected = { ...uninterrupted.probe(resume), ts: resume };
  assert.deepEqual(fresh.snapshot().current, expected);
  assert.equal(fresh.event(signal, { type: 'self_followup_sent', ts: resume }), false);
  assert.equal(f.claims.length, 0);
  f.tick(); f.tick();
  assert.equal(f.claims.length, 1);
  assert.deepEqual(f.claims[0].point, expected);
  assert.equal(f.claims[0].signal, next);
  assert.ok(Object.isFrozen(f.claims[0].point));
  fresh.stop();
  const again = f.make();
  again.start(); f.tick();
  assert.equal(f.claims.length, 1);
});

test('重启先复查自定钟，恢复只看当前点，不补发停机期间的触发', () => {
  const f = fixture();
  const c = f.make();
  c.event(c.start(), hook);
  c.stop();
  f.at('2026-12-14T15:30:00+08:00');
  f.alarm({ minutesToAlarm: 10 });
  const signal = c.start();
  f.tick();
  assert.equal(c.snapshot().current.blocked_by, 'near_alarm');
  assert.equal(f.claims.length, 0);
  f.alarm({});
  f.tick();
  assert.equal(f.claims.length, 1);
  c.partnerArrived(signal);
  f.tick();
  assert.equal(c.snapshot().current.action, 'none');
  assert.equal(f.claims.length, 1);
});

test('离线跨夜保留真实投递记录，过期线索和睡眠窗继续生效', () => {
  const f = fixture();
  const c = f.make();
  const s = c.start();
  c.event(s, { ts: start, type: 'clue_handed_off', clue_id: 'sent' });
  c.event(s, { ts: start, type: 'memory_fragment_spark', clue_id: 'A', expires_ts: '2026-12-14T18:00:00+08:00' });
  c.stop();
  f.at('2026-12-15T02:00:00+08:00');
  const next = f.make();
  next.start(); f.tick();
  assert.equal(next.snapshot().current.blocked_by, 'sleep_window');
  f.at('2026-12-15T10:00:00+08:00'); f.tick();
  assert.equal(next.snapshot().current.blocked_by, 'clue_expired');
  assert.deepEqual(f.saved().anchor.deliveredClueIds, ['sent']);
  assert.equal(f.claims.length, 0);
});

test('写盘失败回退内存，权重不符或隐状态损坏时拒绝覆盖', () => {
  const f = fixture();
  const c = f.make();
  const signal = c.start();
  const before = c.sample();
  f.fail(true);
  assert.throws(() => c.event(signal, hook), /disk/);
  assert.deepEqual(c.sample(), before);
  f.fail(false);
  c.event(signal, hook);
  c.stop();
  f.saved().weightsId = 'wrong';
  assert.throws(() => f.make().start(), /版本/);
  f.saved().weightsId = 'factory';
  f.saved().anchor.h = [0];
  assert.throws(() => f.make().start(), /checkpoint/);
  assert.equal(f.queue.size, 0);
});

test('readout publication resets trend but preserves the event anchor and rolls back a failed commit', () => {
  const f = fixture();
  const clock = f.make();
  const signal = clock.start();
  clock.event(signal, hook);
  const original = f.saved().anchor;
  const before = clock.snapshot().afterEvent;
  let biasVersion = 'factory';
  f.fail(true);
  assert.throws(() => clock.rebaseReadout(signal, () => { biasVersion = 'candidate'; }, () => { biasVersion = 'factory'; }), /disk/);
  assert.equal(biasVersion, 'factory');
  assert.equal(clock.snapshot().afterEvent, before);
  f.fail(false);
  assert.equal(clock.rebaseReadout(signal, () => { biasVersion = 'candidate'; }, () => { biasVersion = 'factory'; }), true);
  assert.equal(biasVersion, 'candidate');
  assert.equal(clock.snapshot().afterEvent, undefined);
  assert.deepEqual(f.saved().anchor, original);
  clock.stop();
  assert.equal(clock.rebaseReadout(signal, () => assert.fail('stopped candidate ran'), () => {}), false);
});
