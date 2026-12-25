import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCfcSdk } from 'dsh-world-core/internal/cfc/sdk';

const start = '2026-12-14T15:00:00+08:00';
const followup = '2026-12-14T15:25:00+08:00';

test('factory CfC SDK keeps each world’s event anchor and sleep gate independent', () => {
  const awake = createCfcSdk(['00:00', '07:00']);
  const sleeping = createCfcSdk(['14:00', '17:00']);
  awake.engine.onEvent({ type: 'self_emotional_hook', ts: start });
  assert.equal(awake.engine.probe(followup).action, 'expression');
  assert.equal(sleeping.engine.probe(followup).blocked_by, 'sleep_window');
  assert.equal(sleeping.engine.dumpState().lastEventTs, null);
  assert.equal(awake.weightsId, sleeping.weightsId);
  assert.match(awake.weightsId, /^[a-f0-9]{64}$/);
});
