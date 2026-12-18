import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCfcSdk } from 'dsh-world-core/internal/cfc/sdk';

const start = '2026-12-14T15:00:00+08:00';
const followup = '2026-12-14T15:15:00+08:00';

test('factory CfC SDK keeps each world’s event anchor and sleep gate independent', () => {
  const awake = createCfcSdk(['00:00', '07:00']);
  const sleeping = createCfcSdk(['14:00', '17:00']);
  awake.engine.onEvent({ type: 'self_emotional_hook', ts: start });
  assert.equal(awake.engine.probe(followup).action, 'followup');
  assert.equal(sleeping.engine.probe(followup).blocked_by, 'sleep_window');
  assert.equal(sleeping.engine.dumpState().lastEventTs, null);
  assert.equal(awake.weightsId, sleeping.weightsId);
  assert.match(awake.weightsId, /^[a-f0-9]{64}$/);
});

test('factory semantic head packages a 128-dimensional local scorer and one instruction', () => {
  const { head, dimension } = createCfcSdk();
  assert.equal(dimension, 128);
  const pair = head.formatForEmbedding(' 今天还得加班 ', ' 我有点舍不得 ');
  assert.match(pair, /^Instruct: .+\nQuery: Prev: 今天还得加班\nCurr: 我有点舍不得$/);
  const pulse = head.predictVA(Array.from({ length: dimension }, (_, i) => i + 1));
  assert.ok(Number.isFinite(pulse.pulse_v) && Math.abs(pulse.pulse_v) <= 1);
  assert.ok(Number.isFinite(pulse.pulse_a) && Math.abs(pulse.pulse_a) <= 1);
});
