import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCfcDeliveryLedger } from 'dsh-world-core/internal/cfc/delivery';

const worldId = 'world', weightsId = 'w1';
const binding = { homeSessionId: 'home', conversationId: 'private', turnId: 'turn' };
const ts = '2026-12-15T15:06:35+08:00', actual = '2026-12-15T15:06:20+08:00';
const origin = { ts, action: 'recall', clue_id: 'allowed', blocked_by: null, valence: 0.2 };
const visible = { visible: 'sent body', feeling: 'not for persistence', expectsReply: true, pulse: { pulse_v: .25, pulse_a: .3 } };
const route = channel => ({ channel, target: 'private', transportId: channel + ':789' });
const checkpoint = { worldId, weightsId, anchor: { lastEventTs: null } };

function harness(saved) {
  let disk = saved, seq = 0;
  const signal = new AbortController().signal;
  const knobs = { diskError: false, canWake: true, clueAllowed: true };
  const ledger = createCfcDeliveryLedger({
    worldId, weightsId, now: () => ts, id: () => 'id' + ++seq,
    load: () => disk, save: next => { if (knobs.diskError) throw new Error('could not rename'); disk = structuredClone(next); },
    canWake: () => knobs.canWake, authorizeClue: () => knobs.clueAllowed, authorizeRoute: r => r.target === 'private',
  });
  const events = [];
  const apply = event => {
    ledger.saveCheckpoint({ ...checkpoint, anchor: { lastEventTs: event.ts } });
    events.push(event);
    return true;
  };
  const arrive = () => ledger.partnerArrived(signal, () => { ledger.saveCheckpoint(checkpoint); return true; });
  return { ledger, signal, apply, arrive, events, knobs, disk: () => disk };
}
function prepare(h, channel = 'qq', response = visible, clueId = origin.clue_id) {
  const x = h.ledger.claim({ ...origin, clue_id: clueId }, binding, h.signal);
  assert.ok(x);
  const turn = { ...binding, worldId, revision: x.revision, kind: 'recall', clueId, triggerId: x.triggerId, origin: x.origin };
  assert.equal(h.ledger.prepare(turn, response, x.id), x.id);
  const address = route(channel);
  assert.equal(h.ledger.beginDispatch(x.id, address, h.signal), true);
  return { id: x.id, ...address, status: 'sent', ts: actual };
}

test('durable claim freezes its origin, and dispatch rechecks clue authorization', () => {
  const h = harness(), point = { ...origin };
  const x = h.ledger.claim(point, binding, h.signal);
  assert.ok(x && Object.isFrozen(x.origin));
  point.valence = -.4;
  assert.equal(x.origin.valence, .2);
  assert.equal(h.ledger.claim(point, binding, h.signal), undefined);
  const turn = { ...binding, worldId, revision: x.revision, kind: 'recall', clueId: 'allowed', triggerId: x.triggerId, origin: x.origin };
  h.ledger.prepare(turn, visible, x.id);
  h.knobs.clueAllowed = false;
  assert.equal(h.ledger.beginDispatch(x.id, route('qq'), h.signal), false);
  assert.equal(h.ledger.cancelBeforeDispatch(x.id, h.signal, h.apply), 'committed');
  assert.equal(h.events.length, 0);
  assert.doesNotMatch(JSON.stringify(h.disk()), /sent body|not for persistence/);
});

for (const channel of ['room', 'qq', 'wechat']) {
  test(`${channel}: exact ACK only, unknown holds, known receipt commits atomically, duplicate ignored`, () => {
    const h = harness(), ack = prepare(h, channel);
    assert.equal(h.ledger.receive({ ...ack, transportId: 'wrong' }, h.signal, h.apply), 'ignored');
    assert.equal(h.ledger.receive({ ...ack, channel: channel === 'qq' ? 'room' : 'qq' }, h.signal, h.apply), 'ignored');
    assert.equal(h.ledger.receive({ ...ack, status: 'unknown' }, h.signal, h.apply), 'hold');
    assert.equal(h.disk().policyState?.unansweredProactiveCount ?? 0, 0);
    assert.equal(h.events.length, 0);
    assert.equal(h.ledger.claim(origin, binding, h.signal), undefined);
    assert.equal(h.ledger.receive(ack, h.signal, h.apply), 'committed');
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].type, 'clue_handed_off');
    assert.equal(h.events[0].clue_id, 'allowed');
    assert.equal(h.events[0].ts, ts);
    assert.equal(h.disk().terminal.at(-1).ts, actual);
    assert.equal(h.disk().waitingSince, actual);
    assert.equal(h.disk().checkpoint.anchor.lastEventTs, ts);
    assert.equal(h.ledger.receive(ack, h.signal, h.apply), 'ignored');
    assert.equal(h.disk().policyState?.unansweredProactiveCount, 1);
  });
}

test('crash recovery holds original id, and failed atomic write preserves both states', () => {
  const first = harness(), ack = prepare(first, 'wechat');
  const next = harness(first.disk());
  const recovered = next.ledger.recover();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].id, ack.id);
  assert.equal(recovered[0].route.transportId, ack.transportId);
  assert.equal(next.ledger.claim(origin, binding, next.signal), undefined);
  next.knobs.diskError = true;
  assert.throws(() => next.ledger.receive(ack, next.signal, next.apply), /rename/);
  assert.equal(next.events.length, 0);
  assert.equal(next.disk().checkpoint, undefined);
  assert.equal(next.disk().waitingSince, undefined);
  assert.equal(next.ledger.policyState().unansweredProactiveCount, 0);
  assert.equal(next.disk().quarantined.length, 1);
  next.knobs.diskError = false;
  assert.equal(next.ledger.receive(ack, next.signal, next.apply), 'committed');
  assert.equal(next.events.length, 1);
  assert.equal(next.disk().policyState.unansweredProactiveCount, 1);
});

test('only confirmed outreach counts, even without a question, until a real partner message arrives', () => {
  const h = harness();
  const ack = prepare(h, 'qq', { ...visible, expectsReply: false });
  assert.equal(h.ledger.receive(ack, h.signal, h.apply), 'committed');
  assert.equal(h.disk().waitingSince, undefined);
  assert.equal(h.disk().policyState?.unansweredProactiveCount, 1);
  const second = prepare(h, 'wechat', visible, 'second');
  assert.equal(h.ledger.receive(second, h.signal, h.apply), 'committed');
  const failed = prepare(h, 'room', visible, 'third');
  assert.equal(h.ledger.receive({ ...failed, status: 'failed' }, h.signal, h.apply), 'committed');
  const next = harness(h.disk());
  assert.equal(next.ledger.policyState().unansweredProactiveCount, 2);
  next.knobs.diskError = true;
  assert.throws(next.arrive, /rename/);
  assert.equal(next.ledger.policyState().unansweredProactiveCount, 2);
  next.knobs.diskError = false;
  assert.ok(next.arrive());
  assert.equal(next.disk().policyState.unansweredProactiveCount, 0);
  assert.equal(next.disk().waitingSince, undefined);
});

test('the clock samples the new wait in the same transaction and sees the old wait after rollback', () => {
  const h = harness();
  const observe = waiting => h.ledger.recordObservation(h.signal, waiting, () => {
    assert.equal(h.ledger.waitingSince(), waiting);
    return h.apply({ ts });
  });
  assert.ok(observe(ts));
  h.knobs.diskError = true;
  assert.throws(() => observe(undefined), /rename/);
  assert.equal(h.ledger.waitingSince(), ts);
  h.knobs.diskError = false;
  assert.ok(observe(undefined));
  assert.equal(h.ledger.waitingSince(), undefined);
});

test('known receipt after stop is retained; stale real delivery cannot update newer mood', () => {
  const first = harness(), ack = prepare(first, 'room');
  assert.equal(first.ledger.receive(ack), 'hold');
  const next = harness(first.disk());
  assert.equal(next.ledger.recover()[0].receipt.status, 'sent');
  assert.equal(next.arrive(), true);
  assert.equal(next.ledger.receive(ack, next.signal, next.apply), 'stale');
  assert.equal(next.disk().pending.length, 0);
  assert.equal(next.disk().terminal.at(-1).stale, true);
  assert.equal(next.ledger.policyState().unansweredProactiveCount, 0);
  assert.equal(next.events.length, 0);
  assert.equal(next.disk().waitingSince, undefined);
});

test('failed public chat settles only the user stimulus; proactive silence never writes a pulse', () => {
  const h = harness(), x = h.ledger.claim(origin, binding, h.signal);
  const turn = { ...binding, worldId, revision: x.revision, kind: 'recall', clueId: 'allowed', triggerId: x.triggerId, origin: x.origin };
  h.ledger.prepare(turn, { ...visible, visible: null, expectsReply: false }, x.id);
  assert.equal(h.ledger.finishSilent(x.id, h.signal, h.apply), 'committed');
  assert.equal(h.events.length, 0);
  assert.equal(h.arrive(), true);
  const chat = { ...binding, worldId, revision: 1, kind: 'chat', userText: 'must not be saved' };
  const id = h.ledger.prepare(chat, visible);
  assert.equal(h.ledger.cancelBeforeDispatch(id, h.signal, h.apply), 'committed');
  assert.equal(h.events[0].type, 'partner_reply');
  assert.equal(h.disk().waitingSince, undefined);
  assert.doesNotMatch(JSON.stringify(h.disk()), /must not be saved|not for persistence/);
});

test('actual World clock rolls h back when saving the real ACK fails, then commits it once', async () => {
  const { readFileSync } = await import('node:fs');
  const { VACfCEngineV3TS } = await import('dsh-world-core/internal/cfc/engine');
  const { resolveCfcWeightFile } = await import('dsh-world-core/internal/cfc/sdk');
  const { createWorldClock } = await import('dsh-world-core/internal/cfc/lifecycle');
  const weights = JSON.parse(readFileSync(resolveCfcWeightFile('engine'), 'utf8'));
  const engine = new VACfCEngineV3TS(weights);
  const h = harness();
  const { ledger } = h;
  const clock = createWorldClock({
    worldId, weightsId, engine, tickMs: 1000, now: () => ts, alarm: () => ({}),
    load: () => ledger.loadCheckpoint(), save: value => ledger.saveCheckpoint(value),
    timers: { set: () => 1, clear: () => {} }, claim: () => false, fault: assert.fail,
  });

  const signal = clock.start();
  try {
    assert.ok(ledger.partnerArrived(signal, () => clock.partnerArrived(signal)));
    const reservation = ledger.reserveChat(binding, signal);
    const turn = { ...binding, worldId, revision: reservation.revision, kind: 'chat', userText: 'synthetic only' };
    assert.equal(ledger.prepare(turn, visible, reservation.id), reservation.id);
    const room = route('room');
    assert.ok(ledger.beginDispatch(reservation.id, room, signal));

    const ack = { id: reservation.id, ...room, status: 'sent', ts: actual };
    const before = engine.dumpState();
    const commit = event => clock.event(signal, event);
    h.knobs.diskError = true;
    assert.throws(() => ledger.receive(ack, signal, commit), /rename/);
    assert.deepEqual(engine.dumpState(), before);
    assert.equal(h.disk().terminal.length, 0);
    assert.equal(h.disk().pending.length, 1);
    h.knobs.diskError = false;
    assert.equal(ledger.receive(ack, signal, commit), 'committed');
    assert.notDeepEqual(engine.dumpState().h, before.h);
    assert.deepEqual(h.disk().checkpoint.anchor, engine.dumpState());
    assert.equal(ledger.policyState().unansweredProactiveCount, 0);
    assert.equal(ledger.receive(ack, signal, commit), 'ignored');
  } finally {
    h.knobs.diskError = false;
    clock.stop();
  }
});
