import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCfcDeliveryLedger } from 'dsh-world-core/internal/cfc/delivery';
import { createInlineAffectScorer, DEFAULT_V4_CALIBRATION } from 'dsh-world-core/internal/cfc/inlineScorer';
import { renderMood } from 'dsh-world-core/internal/cfc/mood';

test('v4.2 inline scorer emits 4-tier expectLevel, maps 0..3, accepts legacy expectsReply, and degrades malformed expectLevel without dropping reply', () => {
  assert.deepEqual(DEFAULT_V4_CALIBRATION.expectLevels, [0, 0.3, 0.65, 1]);
  const scorer = createInlineAffectScorer();
  assert.ok(scorer.roleContract.schema.required.includes('expectLevel'));
  assert.ok(scorer.observeContract('chat').schema.required.includes('expectLevel'));

  const parsed2 = scorer.roleContract.parse({ reply: '明天几点见？', innerVoice: '想早点定下来。', expectLevel: 2, vLevel: 1, aLevel: 1 });
  assert.equal(parsed2.expectReply, 0.65);
  assert.equal(parsed2.expectsReply, true);
  assert.equal(parsed2.pulseDegraded, false);

  const parsed0 = scorer.roleContract.parse({ reply: '晚安呀', innerVoice: '准备休息。', expectLevel: 0, vLevel: 1, aLevel: -1 });
  assert.equal(parsed0.expectReply, 0);
  assert.equal(parsed0.expectsReply, false);

  // Graceful legacy boolean fallback (Review Focus #1)
  const legacyTrue = scorer.roleContract.parse({ reply: '你到了吗？', innerVoice: '有点惦记。', expectsReply: true, vLevel: 0, aLevel: 1 });
  assert.equal(legacyTrue.reply, '你到了吗？');
  assert.equal(legacyTrue.expectReply, 0.65);
  assert.equal(legacyTrue.expectsReply, true);

  // Out-of-range expectLevel must degrade to 0 without dropping valid reply
  const badExpect = scorer.roleContract.parse({ reply: '今天天气不错', innerVoice: '心情还行。', expectLevel: 9, vLevel: 1, aLevel: 0 });
  assert.equal(badExpect.reply, '今天天气不错');
  assert.equal(badExpect.expectReply, 0);
  assert.equal(badExpect.pulseDegraded, true);
});

test('v4.2 delivery ledger and mood renderer allow followup without waitingSince and free expression without reflection_ts', () => {
  let disk;
  const ts = '2026-12-24T15:00:00+08:00';
  const ledger = createCfcDeliveryLedger({
    worldId: 'w', weightsId: 'v42', now: () => ts,
    load: () => disk, save: (n) => { disk = structuredClone(n); },
    canWake: () => true, authorizeClue: () => false,
    authorizeExpression: (pt) => pt.clue_id === null,
    authorizeRoute: () => true,
  });
  const signal = new AbortController().signal;
  const binding = { homeSessionId: 'home', conversationId: 'home', turnId: 't1' };

  // v4.2 followup with no waitingSince (Review Focus #2)
  const fuOrigin = {
    ts, action: 'followup', clue_id: null, blocked_by: null,
    valence: -0.1, arousal: 0.2, mood_label: 'slightly_uneasy',
    expression_urge: 0.72, reflection_urge: 0.05, reply_expectation: 0.68,
    followup_urge: 0.72, recall_urge: 0.05,
  };
  const fuClaim = ledger.claim(fuOrigin, binding, signal);
  assert.ok(fuClaim, 'v4.2 followup must be authorized even when waitingSince is undefined');
  const moodText = renderMood(fuOrigin, { now: Date.parse(ts), moment: { kind: 'followup' } });
  assert.match(moodText, /【此刻心境】/);
  assert.doesNotMatch(moodText, /已经过了/);

  // Clear pending, then test v4.2 free expression with no reflection_ts and clue_id=null
  ledger.cancelBeforeDispatch(fuClaim.id, signal);
  const freeOrigin = {
    ts, action: 'expression', clue_id: null, blocked_by: null,
    valence: 0.35, arousal: 0.3, mood_label: 'warm_engaged',
    expression_urge: 0.65, reflection_urge: 0.1, reply_expectation: 0.15,
    followup_urge: 0.65, recall_urge: 0.1,
  };
  const freeClaim = ledger.claim(freeOrigin, { ...binding, turnId: 't2' }, signal);
  assert.ok(freeClaim, 'v4.2 free expression without reflection_ts must be allowed');
});
