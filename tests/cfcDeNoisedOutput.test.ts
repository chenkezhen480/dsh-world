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
    assert.match(chatStrong, /【跨时段节律参考】距上次事件已过约 12 小时。/);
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

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LlmRuntime } from '@deepseek-ai/dsh-llm';
import { reflect } from 'dsh-world-core/internal/cfc/reflection';
import { createInlineAffectScorer } from 'dsh-world-core/internal/cfc/inlineScorer';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';
import { createWorldCfcController } from 'dsh-world-core/internal/senses/cfc/controller';
import { createWorldSwitch } from 'dsh-world-core/internal/worldSwitch';
import { Faults } from 'dsh-world-core/internal/faults';

test('reflect uses objective time background with deadzone gating and never injects mood adjectives (RF#3 & RF#5)', async () => {
  const sent: string[] = [];
  const host = {
    supports: () => true,
    async *dispatch(req: { messages: { content: { type: string; text?: string }[] }[] }) {
      sent.push(req.messages.flatMap(m => m.content.map(c => c.text ?? '')).join('\n'));
      const body = JSON.stringify({ innerVoice: '平静待一会儿', summary: '我安静待着，不急。', vLevel: 0, aLevel: 0, clueVLevel: null, shareLevel: 0 });
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const room = {
    host, provider: 'p', model: 'm', identity: () => 'id',
    memory: { find: () => ({ items: [], more: false }), read: () => undefined },
    excerpt: () => undefined, allowed: () => true, spent() {},
  };
  const basePoint = { ...createCfcSdk().engine.probe('2026-12-24T16:30:00+08:00'), ts: '2026-12-24T16:30:00+08:00' };
  const ac = new AbortController();
  const scorer = createInlineAffectScorer();

  // 1) Deadzone (-0.16, -0.16) even with mood_label='disappointed_fading': pure time fact only!
  await reflect(room as never, { ...basePoint, mood_label: 'disappointed_fading', valence: -0.16, arousal: -0.16 }, ac.signal, () => true, new Set(), undefined, scorer, {
    lastEventTs: '2026-12-24T13:00:00+08:00',
    includeRhythm: true,
  });
  assert.match(sent[0]!, /【时间背景】现在是 2026-12-24T16:30:00\+08:00，距上次事件已过约 3 小时。/);
  assert.doesNotMatch(sent[0]!, /失落|提不起精神|此刻心境|节律参考|效价档位/);

  // 2) Outside deadzone (-0.50, -0.10): adds neutral rhythm line, still zero mood adjectives
  await reflect(room as never, { ...basePoint, mood_label: 'disappointed_fading', valence: -0.50, arousal: -0.10 }, ac.signal, () => true, new Set(), undefined, scorer, {
    lastEventTs: '2026-12-24T13:00:00+08:00',
    includeRhythm: true,
  });
  assert.match(sent[1]!, /节律参考.*效价档位 -2/);
  assert.doesNotMatch(sent[1]!, /失落|提不起精神|此刻心境/);

  // 3) includeRhythm=false suppresses rhythm line even outside deadzone (RF#5)
  await reflect(room as never, { ...basePoint, mood_label: 'disappointed_fading', valence: -0.50, arousal: -0.10 }, ac.signal, () => true, new Set(), undefined, scorer, {
    lastEventTs: '2026-12-24T13:00:00+08:00',
    includeRhythm: false,
  });
  assert.match(sent[2]!, /【时间背景】/);
  assert.doesNotMatch(sent[2]!, /节律参考|效价档位|失落/);
});

test('createWorldCfc defaults previewEnabled=false and emits zero-call >=2h cross-time chat inertia once per gap (RF#4 & RF#5)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-denoise-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let nowMs = Date.parse('2026-12-24T10:00:00+08:00');
  let hostCalls = 0;
  const host = {
    supports: () => true,
    async *dispatch() {
      hostCalls++;
      const body = JSON.stringify({ innerVoice: 'ok', focus: '你好', vLevel: 0, aLevel: 0 });
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const make = (moodPrompt: boolean, previewEnabled?: boolean) => createWorldCfc({
    worldId: 'w-denoise', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt, diagnosticLog: false,
    ...(previewEnabled !== undefined ? { previewEnabled } : {}),
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date(nowMs),
    alarm: () => ({ running: false }),
    reflection: () => ({
      provider: 'p', model: 'm', host: host as never, identity: () => 'id',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => true, observeAllowed: () => true, spent() {},
    }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });

  const cfc = make(true);
  const owner = cfc.start()!;
  t.after(() => cfc.stop());

  // Default previewEnabled is false -> 0 host calls!
  assert.equal(await cfc.previewInput({ triggerText: '你好' }), undefined);
  assert.equal(hostCalls, 0);

  // Seed strong unresolved emotional hook at 10:00 -> after 1h (< 2h), chat notice stays undefined
  assert.equal(cfc.event(owner, { ts: '2026-12-24T10:00:00+08:00', type: 'self_emotional_hook', pulse_v: -0.95, pulse_a: 0.85, expect_reply: 1.0 }), true);
  nowMs = Date.parse('2026-12-24T11:00:00+08:00');
  assert.equal(cfc.moodNotice('chat'), undefined);

  // After 2.5h (>= 2h) and still outside deadzone (V ≈ -0.47 -> vLevel=-2) -> emits zero-call cross-time inertia once
  nowMs = Date.parse('2026-12-24T12:30:00+08:00');
  cfc.partnerArrived();
  const first = cfc.moodNotice('chat');
  assert.ok(first, 'expected cross-time inertia notice after 2.5h gap');
  assert.match(first.text, /【跨时段节律参考】距上次事件已过约 2 小时。/);
  assert.match(first.text, /效价档位 -[23]/);
  assert.equal(hostCalls, 0, 'cross-time inertia must cost zero LLM calls');

  // Consuming marks this lastEventTs notified -> Turn 2 before observeOutput commits does NOT repeat (RF#4)
  first.consume?.();
  nowMs = Date.parse('2026-12-24T12:35:00+08:00');
  assert.equal(cfc.moodNotice('chat'), undefined, 'must not duplicate cross-time notice for same lastEventTs');

  // New strong unresolved sequence at 13:00-13:02 followed by another >=2h gap -> fires cleanly again!
  nowMs = Date.parse('2026-12-24T13:00:00+08:00');
  assert.equal(cfc.event(owner, { ts: '2026-12-24T13:00:00+08:00', type: 'partner_reply', pulse_v: -0.95, pulse_a: 0.75, expect_reply: 0.0 }), true);
  nowMs = Date.parse('2026-12-24T13:02:00+08:00');
  assert.equal(cfc.event(owner, { ts: '2026-12-24T13:02:00+08:00', type: 'self_emotional_hook', pulse_v: -0.95, pulse_a: 0.85, expect_reply: 1.0 }), true);
  nowMs = Date.parse('2026-12-24T15:30:00+08:00');
  const second = cfc.moodNotice('chat');
  assert.ok(second, 'new event + new >=2h gap should emit fresh cross-time notice');
  assert.match(second.text, /效价档位 -[23]/);
  cfc.stop();

  // With moodPrompt=false, even after >=2h strong gap, chat & alarm emit nothing (RF#5)
  const silentCfc = make(false);
  silentCfc.start();
  t.after(() => silentCfc.stop());
  assert.equal(silentCfc.moodNotice('chat'), undefined);
  assert.equal(silentCfc.moodNotice('alarm'), undefined);
  silentCfc.stop();

  // With explicit previewEnabled=true, opt-in preview still works
  const optIn = make(true, true);
  optIn.start();
  t.after(() => optIn.stop());
  const preview = await optIn.previewInput({ triggerText: '你好' });
  assert.equal(typeof preview, 'string');
  assert.equal(hostCalls, 1);
});

test('proactive claim omits rhythm line when moodPrompt=false while preserving objective facts (RF#5)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-proactive-mp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let nowMs = Date.parse('2026-12-24T15:00:00+08:00');
  const prompts: string[] = [];
  const cfc = createWorldCfc({
    worldId: 'w-mp', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: false, diagnosticLog: false,
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date(nowMs),
    alarm: () => ({ running: false }),
    proactive: () => ({ homeSessionId: 'home', allow: () => true, enqueue: (_id, p) => { prompts.push(p); return true; } }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });
  const owner = cfc.start()!;
  t.after(() => cfc.stop());
  assert.equal(cfc.event(owner, { ts: '2026-12-24T15:00:00+08:00', type: 'self_emotional_hook', pulse_v: -0.8, pulse_a: 0.7, expect_reply: 1.0 }), true);
  nowMs = Date.parse('2026-12-24T15:25:00+08:00');
  for (let i = 0; i < 40 && prompts.length === 0; i++) await new Promise(r => setTimeout(r, 40));
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /【主动唤醒参考】/);
  assert.doesNotMatch(prompts[0]!, /节律参考|效价档位|焦急|失落/);
});

test('createWorldCfcController defaults backend.preview to false and honors explicit legacyConfig.llm.preview=true', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-ctrl-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const makeCtrl = (legacyConfig?: { llm?: { preview?: boolean } }) => createWorldCfcController({
    worldId: 'w-prev', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true, bridge: false,
    llm: Object.create(LlmRuntime.prototype),
    power: createWorldSwitch(dir),
    faults: new Faults(),
    installer: {
      snapshot: () => ({ status: 'missing' as const, sharedDir: dir }),
      recheck: async () => ({ status: 'missing' as const, sharedDir: dir }),
      install: async () => ({ status: 'missing' as const, sharedDir: dir }),
      uninstall: async () => ({ status: 'missing' as const, sharedDir: dir }),
      cancel: () => {}, subscribe: () => () => {}, dispose: () => {},
    },
    homeRoute: () => ({ provider: 'p', model: 'm' }),
    alarm: () => ({}),
    ...(legacyConfig ? { legacyConfig } : {}),
  });
  const defaultCtrl = makeCtrl();
  t.after(() => defaultCtrl.dispose());
  assert.equal(defaultCtrl.snapshot().backend?.preview, false);

  const optInCtrl = makeCtrl({ llm: { preview: true } });
  t.after(() => optInCtrl.dispose());
  assert.equal(optInCtrl.snapshot().backend?.preview, true);
});

test('Review Fix #3: CoreConfigSchema cfc.llm.preview description reflects default-off behavior', async () => {
  const { CoreConfigSchema } = await import('dsh-world-core/internal/coreApp');
  const desc = (CoreConfigSchema as { dict?: Record<string, any> }).dict?.cfc?.dict?.llm?.dict?.preview?.meta?.description;
  assert.equal(typeof desc, 'string');
  assert.match(desc, /默认关闭/);
  assert.doesNotMatch(desc, /默认开启/);
});
