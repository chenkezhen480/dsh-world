import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatGapZh,
  moodLabelZh,
  quantizeAxisToLevel,
  renderMood,
  renderRhythmLine,
  rhythmLevels,
} from 'dsh-world-core/internal/cfc/mood';
import { DEFAULT_V4_CALIBRATION, resolveCalibration } from 'dsh-world-core/internal/cfc/inlineScorer';
import { createCfcSdk } from 'dsh-world-core/internal/cfc/sdk';

const ALL_LABELS = [
  'calm', 'anxious_urgent', 'slightly_uneasy', 'excited_sharing', 'warm_engaged',
  'warm_content', 'disappointed_fading', 'quiet_pout', 'restless', 'low_energy',
] as const;

const FORBIDDEN_ADJECTIVES = [
  '焦急', '失落', '提不起精神', '有点闷', '坐不住', '温暖满足', '不安', '兴奋，想分享', '亲近，聊得投入', '有些提不起劲',
  '我现在', '【此刻心境】', '明显感到', '稍微有点', '心绪起伏',
];

test('quantizeAxisToLevel and rhythmLevels mirror DEFAULT_V4_CALIBRATION and break exact midpoint ties toward 0 (RF#1)', () => {
  assert.equal(quantizeAxisToLevel(0, DEFAULT_V4_CALIBRATION.vLevels), 0);
  assert.equal(quantizeAxisToLevel(-0.18, DEFAULT_V4_CALIBRATION.vLevels), -1);
  assert.equal(quantizeAxisToLevel(-0.45, DEFAULT_V4_CALIBRATION.vLevels), -2);
  assert.equal(quantizeAxisToLevel(0.70, DEFAULT_V4_CALIBRATION.vLevels), 3);
  // Exact midpoint between -0.22 (-1) and -0.45 (-2) is -0.335 -> must stay -1 (deadzone)
  assert.equal(quantizeAxisToLevel(-0.335, DEFAULT_V4_CALIBRATION.vLevels), -1);
  assert.equal(quantizeAxisToLevel(0.335, DEFAULT_V4_CALIBRATION.vLevels), 1);
  // Just past midpoint -> ±2
  assert.equal(quantizeAxisToLevel(-0.336, DEFAULT_V4_CALIBRATION.vLevels), -2);
  assert.equal(quantizeAxisToLevel(0.336, DEFAULT_V4_CALIBRATION.vLevels), 2);

  // Deadzone: |vLevel| < 2 && |aLevel| < 2 -> significant = false
  assert.deepEqual(rhythmLevels({ valence: -0.16, arousal: -0.16 }), { vLevel: -1, aLevel: -1, significant: false });
  assert.deepEqual(rhythmLevels({ valence: -0.45, arousal: -0.10 }), { vLevel: -2, aLevel: -1, significant: true });
  assert.deepEqual(rhythmLevels({ valence: -0.22, arousal: 0.36 }), { vLevel: -1, aLevel: 2, significant: true });
});

test('rhythmLevels honors custom AffectCalibration scale and bias symmetrically (RF#2)', () => {
  const cal = resolveCalibration({ scaleV: 0.5, biasV: 0.1 });
  // Effective vLevels[5] (+2) = 0.45 * 0.5 + 0.1 = 0.325; vLevels[4] (+1) = 0.22 * 0.5 + 0.1 = 0.21; midpoint = 0.2675
  assert.equal(rhythmLevels({ valence: 0.26, arousal: 0 }, cal).vLevel, 1);
  assert.equal(rhythmLevels({ valence: 0.26, arousal: 0 }, cal).significant, false);
  assert.equal(rhythmLevels({ valence: 0.30, arousal: 0 }, cal).vLevel, 2);
  assert.equal(rhythmLevels({ valence: 0.30, arousal: 0 }, cal).significant, true);
});

test('formatGapZh formats minutes, hours, and days cleanly', () => {
  assert.equal(formatGapZh(20_000), '不到一分钟');
  assert.equal(formatGapZh(35 * 60_000), '约 35 分钟');
  assert.equal(formatGapZh(5 * 3_600_000 + 20 * 60_000), '约 5 小时');
  assert.equal(formatGapZh(2 * 86_400_000), '约 2 天');
});

test('renderRhythmLine suppresses deadzone and formats neutral levels + trend without mood adjectives', () => {
  assert.equal(renderRhythmLine({ valence: -0.16, arousal: -0.16 }), undefined);
  const line = renderRhythmLine(
    { valence: -0.45, arousal: 0.05 },
    { valence: -0.60, arousal: 0.20 },
  );
  assert.ok(line);
  assert.match(line, /效价档位 -2（较之前回升）/);
  assert.match(line, /唤醒档位 0（较之前缓和）/);
  for (const word of FORBIDDEN_ADJECTIVES) assert.equal(line.includes(word), false, `must not contain ${word}`);
});

test('renderMood emits zero mood adjectives across all 10 labels and all moment kinds while moodLabelZh stays intact (RF#3)', () => {
  const ts = '2026-12-24T15:15:00+08:00';
  const base = createCfcSdk().engine.probe(ts);
  for (const label of ALL_LABELS) {
    assert.ok(moodLabelZh(label).length > 0);
    const strong = { ...base, mood_label: label, valence: -0.52, arousal: 0.58, blocked_by: null };
    const calm = { ...base, mood_label: label, valence: -0.16, arousal: -0.16, blocked_by: null };

    // Deadzone chat & alarm return empty string
    assert.equal(renderMood(calm, { now: Date.parse(ts), moment: { kind: 'chat', gapMs: 5 * 3_600_000 } }), '');
    assert.equal(renderMood(calm, { now: Date.parse(ts), moment: { kind: 'alarm' } }), '');

    // Strong chat & alarm emit neutral rhythm reference only
    const chatStrong = renderMood(strong, { now: Date.parse(ts), moment: { kind: 'chat', gapMs: 12 * 3_600_000 } });
    assert.match(chatStrong, /【跨时段节律参考】距上次对话已过约 12 小时。/);
    assert.match(chatStrong, /效价档位 -2/);

    const alarmStrong = renderMood(strong, { now: Date.parse(ts), moment: { kind: 'alarm' } });
    assert.match(alarmStrong, /【醒来节律参考】/);
    assert.match(alarmStrong, /不必为此专门发消息/);

    // Proactive moments keep objective facts & autonomy, omit rhythm in deadzone, include rhythm when strong
    const followCalm = renderMood({ ...calm, action: 'followup' }, {
      now: Date.parse(ts), moment: { kind: 'followup', waitingSince: Date.parse(ts) - 35 * 60_000 },
    });
    assert.match(followCalm, /【主动唤醒参考】/);
    assert.match(followCalm, /约 35 分钟/);
    assert.doesNotMatch(followCalm, /节律参考|效价档位/);

    const followStrong = renderMood({ ...strong, action: 'followup' }, {
      now: Date.parse(ts), moment: { kind: 'followup', waitingSince: Date.parse(ts) - 55 * 60_000 },
    });
    assert.match(followStrong, /约 55 分钟/);
    assert.match(followStrong, /效价档位 -2/);

    const expr = renderMood({ ...strong, action: 'expression', clue_id: null }, {
      now: Date.parse(ts), moment: { kind: 'expression' },
    });
    const rec = renderMood({ ...strong, action: 'recall', clue_id: 'c1' }, {
      now: Date.parse(ts), moment: { kind: 'recall', clueId: 'c1', excerpt: '那天的约定' },
    });

    for (const rendered of [chatStrong, alarmStrong, followCalm, followStrong, expr, rec]) {
      for (const word of FORBIDDEN_ADJECTIVES) {
        assert.equal(rendered.includes(word), false, `label=${label} leaked "${word}" in: ${rendered}`);
      }
    }
  }
});
