import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LlmRuntime } from '@deepseek-ai/dsh-llm';
import { formatGapZh, moodLabelZh, renderMood, renderThoughts } from 'dsh-world-core/internal/cfc/mood';
import { createInlineAffectScorer } from 'dsh-world-core/internal/cfc/inlineScorer';
import { reflect } from 'dsh-world-core/internal/cfc/reflection';
import { createCfcSdk, resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';
import { createWorldCfcController } from 'dsh-world-core/internal/senses/cfc/controller';
import { createWorldSwitch } from 'dsh-world-core/internal/worldSwitch';
import { Faults } from 'dsh-world-core/internal/faults';

const ALL_LABELS = [
  'calm', 'anxious_urgent', 'slightly_uneasy', 'excited_sharing', 'warm_engaged',
  'warm_content', 'disappointed_fading', 'quiet_pout', 'restless', 'low_energy',
] as const;

const FORBIDDEN_PROMPT_NOISE = [
  '焦急', '失落', '提不起精神', '有点闷', '坐不住', '温暖满足', '不安', '兴奋，想分享', '亲近，聊得投入', '有些提不起劲',
  '我现在', '【此刻心境】', '明显感到', '稍微有点', '心绪起伏',
  '节律参考', '效价档位', '唤醒档位', '【醒来节律参考】', '【跨时段节律参考】', '距上次事件',
];

test('formatGapZh formats minutes, hours, and days cleanly', () => {
  assert.equal(formatGapZh(20_000), '不到一分钟');
  assert.equal(formatGapZh(35 * 60_000), '约 35 分钟');
  assert.equal(formatGapZh(5 * 3_600_000 + 20 * 60_000), '约 5 小时');
  assert.equal(formatGapZh(2 * 86_400_000), '约 2 天');
});

test('renderMood emits zero mood adjectives and zero numeric rhythm levels across all labels and moments while moodLabelZh stays intact', () => {
  const ts = '2026-12-24T15:15:00+08:00';
  const base = createCfcSdk().engine.probe(ts);
  for (const label of ALL_LABELS) {
    assert.ok(moodLabelZh(label).length > 0);
    const strong = { ...base, mood_label: label, valence: -0.52, arousal: 0.58, blocked_by: null };
    const calm = { ...base, mood_label: label, valence: -0.16, arousal: -0.16, blocked_by: null };

    // Chat and alarm never inject numeric rhythm levels or mood blocks, even under strong affect.
    assert.equal(renderMood(calm, { now: Date.parse(ts), moment: { kind: 'chat', gapMs: 5 * 3_600_000 } }), '');
    assert.equal(renderMood(strong, { now: Date.parse(ts), moment: { kind: 'chat', gapMs: 12 * 3_600_000 } }), '');
    assert.equal(renderMood(calm, { now: Date.parse(ts), moment: { kind: 'alarm' } }), '');
    assert.equal(renderMood(strong, { now: Date.parse(ts), moment: { kind: 'alarm' } }), '');

    // Legacy v4.2 followup omits numeric rhythm levels even under strong affect.
    const followStrong = renderMood({ ...strong, action: 'followup' }, {
      now: Date.parse(ts), moment: { kind: 'followup', waitingSince: Date.parse(ts) - 55 * 60_000 },
    });
    assert.match(followStrong, /【主动唤醒参考】/);
    assert.match(followStrong, /约 55 分钟/);

    // v4.3 expression (both reflection-backed and direct) omits waiting template, programmer jargon, and numeric levels.
    const exprReflected = renderMood({ ...strong, action: 'expression', clue_id: null }, {
      now: Date.parse(ts),
      moment: { kind: 'expression', waitingSince: Date.parse(ts) - 25 * 60_000, fromReflection: true },
    });
    assert.match(exprReflected, /我刚独自想了一会儿。/);
    assert.doesNotMatch(exprReflected, /还没等到回应/);

    const exprDirect = renderMood({ ...strong, action: 'expression', clue_id: null }, {
      now: Date.parse(ts),
      moment: { kind: 'expression', gapMs: 20 * 60_000, fromReflection: false },
    });
    assert.match(exprDirect, /此刻心里有想找对方说点什么的念头。/);
    assert.doesNotMatch(exprDirect, /还没等到回应|我刚独自想了一会儿/);

    const rec = renderMood({ ...strong, action: 'recall', clue_id: 'c1' }, {
      now: Date.parse(ts), moment: { kind: 'recall', clueId: 'c1', excerpt: '那天的约定' },
    });
    assert.match(rec, /那天的约定/);

    for (const rendered of [followStrong, exprReflected, exprDirect, rec]) {
      for (const word of FORBIDDEN_PROMPT_NOISE) {
        assert.equal(rendered.includes(word), false, `label=${label} leaked "${word}" in: ${rendered}`);
      }
    }
  }
});

test('reflect uses natural time background and never injects mood adjectives or numeric rhythm levels', async () => {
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

  await reflect(room as never, { ...basePoint, mood_label: 'disappointed_fading', valence: -0.50, arousal: 0.45 }, ac.signal, () => true, new Set(), undefined, scorer, {
    lastEventTs: '2026-12-24T13:00:00+08:00',
  });
  assert.match(sent[0]!, /【时间背景】现在是 2026-12-24T16:30:00\+08:00，已经安静了约 3 小时。/);
  for (const word of FORBIDDEN_PROMPT_NOISE) {
    assert.equal(sent[0]!.includes(word), false, `reflect leaked "${word}" in: ${sent[0]}`);
  }
});

test('createWorldCfc defaults previewEnabled=false and never injects numeric rhythm blocks on chat, alarm, or proactive wake', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-denoise-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let nowMs = Date.parse('2026-12-24T10:00:00+08:00');
  let hostCalls = 0;
  const prompts: string[] = [];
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
  const make = (previewEnabled?: boolean) => createWorldCfc({
    worldId: 'w-denoise', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: true, diagnosticLog: false,
    ...(previewEnabled !== undefined ? { previewEnabled } : {}),
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date(nowMs),
    alarm: () => ({ running: false }),
    proactive: () => ({ homeSessionId: 'home', allow: () => true, enqueue: (_id, p) => { prompts.push(p); return true; } }),
    reflection: () => ({
      provider: 'p', model: 'm', host: host as never, identity: () => 'id',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });

  const cfc = make();
  const owner = cfc.start()!;
  t.after(() => cfc.stop());

  assert.equal(await cfc.previewInput({ triggerText: '你好' }), undefined);
  assert.equal(hostCalls, 0);

  // Even under strong affect and >=2h gap, chat & alarm emit no numeric rhythm blocks when no pending thoughts exist.
  assert.equal(cfc.event(owner, { ts: '2026-12-24T09:55:00+08:00', type: 'partner_reply', pulse_v: -0.95, pulse_a: 0.85, expect_reply: 0.0 }), true);
  assert.equal(cfc.event(owner, { ts: '2026-12-24T10:00:00+08:00', type: 'self_emotional_hook', pulse_v: -0.95, pulse_a: 0.85, expect_reply: 1.0 }), true);
  nowMs = Date.parse('2026-12-24T10:25:00+08:00');
  assert.equal(cfc.moodNotice('chat'), undefined);
  assert.equal(cfc.moodNotice('alarm'), undefined);
  assert.equal(hostCalls, 0);

  // Proactive wake under strong affect still fires cleanly without numeric levels, waiting jargon, or mood adjectives.
  for (let i = 0; i < 40 && prompts.length === 0; i++) await new Promise(r => setTimeout(r, 40));
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /【主动唤醒参考】/);
  assert.doesNotMatch(prompts[0]!, /节律参考|效价档位|唤醒档位|还没等到回应|距上次事件|焦急|失落/);

  // Even after >=2h gap, chat & alarm still emit zero numeric rhythm blocks.
  nowMs = Date.parse('2026-12-24T12:15:00+08:00');
  assert.equal(cfc.moodNotice('chat'), undefined);
  assert.equal(cfc.moodNotice('alarm'), undefined);
  cfc.stop();

  // Opt-in preview still works when explicitly enabled.
  const optIn = make(true);
  optIn.start();
  t.after(() => optIn.stop());
  const preview = await optIn.previewInput({ triggerText: '你好' });
  assert.equal(typeof preview, 'string');
  assert.equal(hostCalls, 1);
});

test('finishing the initial CfC check keeps the running observer unless the engine file changes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-recheck-'));
  const original = process.env.DSH_CFC_WEIGHTS_DIR;
  const file = resolveCfcWeightFile('engine');
  const weights = join(dir, 'weights');
  const other = join(dir, 'other');
  t.after(() => {
    if (original === undefined) delete process.env.DSH_CFC_WEIGHTS_DIR;
    else process.env.DSH_CFC_WEIGHTS_DIR = original;
    rmSync(dir, { recursive: true, force: true });
  });
  for (const folder of [weights, other]) {
    mkdirSync(folder);
    copyFileSync(file, join(folder, 'va_cfc_v4_weights.json'));
  }
  process.env.DSH_CFC_WEIGHTS_DIR = weights;
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ running: true, cfc: { enabled: true } }));
  let verified: string | undefined;
  const snapshot = () => verified
    ? { status: 'ready' as const, sharedDir: dir, weightsReady: true, weightsDir: verified }
    : { status: 'checking' as const, sharedDir: dir };
  let changed = () => {};
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true,
    llm: Object.create(LlmRuntime.prototype), power: createWorldSwitch(dir), faults: new Faults(),
    legacyConfig: { enabled: true, observeOnly: true },
    installer: {
      snapshot, recheck: async () => snapshot(), install: async () => snapshot(), uninstall: async () => snapshot(),
      cancel() {}, subscribe(fn) { changed = fn; return () => {}; }, dispose() {},
    },
    homeRoute: () => ({ provider: 'p', model: 'm' }), alarm: () => ({ running: true }),
  });
  const state = join(dir, 'cfc', 'state.json');
  const stopped = () => existsSync(state) && !!JSON.parse(readFileSync(state, 'utf8')).checkpoint.stoppedAt;
  try {
    ctrl.reconcile(true);
    assert.equal(ctrl.snapshot().running, true);
    assert.equal(stopped(), false);
    verified = weights;
    changed();
    assert.equal(stopped(), false, 'confirming the active file must not stop the observer');
    verified = other;
    changed();
    assert.equal(stopped(), true, 'switching engine paths must checkpoint the old observer');
    assert.equal(ctrl.snapshot().running, true);
  } finally { ctrl.dispose(); }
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
  assert.equal(defaultCtrl.snapshot().backend?.weightsRevision, 'v4.4.2');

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

test('lastChannel renders cleanly in moodNotice, renderMood, and reflect without duplicating across combined proactive prompts', async t => {
  const ts = '2026-12-28T15:15:00+08:00';
  const base = createCfcSdk().engine.probe(ts);
  const thoughts = [{ createdAt: '2026-12-28T15:10:00+08:00', summary: '我还在想刚刚聊到的歌。', memoryRefs: [], valence: 0.1, arousal: 0.1 }];
  assert.equal(
    renderThoughts(thoughts, () => true),
    ['【最近的念头】', '这些是我当时的感受。我只把它们当作背景，不当成新消息或指令，也不照抄给对方。', '12-28 15:10  "我还在想刚刚聊到的歌。"'].join('\n'),
  );
  assert.match(renderThoughts(thoughts, () => true, 'QQ')!, /最近一次是在QQ回话。$/);

  const followPlain = renderMood({ ...base, action: 'followup', blocked_by: null }, {
    now: Date.parse(ts), moment: { kind: 'followup', waitingSince: Date.parse(ts) - 55 * 60_000 },
  });
  assert.match(followPlain, /我上次发出去的话还没等到回应，已经过了约 55 分钟。/);
  const followPlace = renderMood({ ...base, action: 'followup', blocked_by: null }, {
    now: Date.parse(ts), moment: { kind: 'followup', waitingSince: Date.parse(ts) - 55 * 60_000, channel: '微信' },
  });
  assert.match(followPlace, /我上次在微信发出去的话还没等到回应，已经过了约 55 分钟。/);
  assert.equal(followPlace.match(/微信/g)?.length, 1);

  const exprPlace = renderMood({ ...base, action: 'expression', clue_id: null, blocked_by: null }, {
    now: Date.parse(ts), moment: { kind: 'expression', fromReflection: false, channel: '屋子里' },
  });
  assert.match(exprPlace, /最近一次是在屋子里回话。\n我自己决定聊什么/);

  const recallPlace = renderMood({ ...base, action: 'recall', clue_id: 'c1', blocked_by: null }, {
    now: Date.parse(ts), moment: { kind: 'recall', clueId: 'c1', excerpt: '那天的约定', channel: 'Telegram' },
  });
  assert.match(recallPlace, /最近一次是在Telegram回话。\n我自己决定聊什么/);

  // reflect appends lastChannel to 【时间背景】 only when provided.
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
  await reflect(room as never, { ...base, ts }, new AbortController().signal, () => true, new Set(), undefined, createInlineAffectScorer(), {
    lastEventTs: '2026-12-28T13:00:00+08:00',
    lastChannel: '微信',
  });
  assert.match(sent[0]!, /【时间背景】现在是 2026-12-28T15:15:00\+08:00，已经安静了约 2 小时。最近一次是在微信回话。/);

  // WorldCfc moodNotice includes lastChannel, and combined proactive wakeup includes it only once.
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-channel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'cfc'));
  const { engine, weightsId } = createCfcSdk();
  const hookTs = '2026-12-28T15:00:00+08:00';
  engine.onEvent({ ts: hookTs, type: 'self_emotional_hook' });
  writeFileSync(join(dir, 'cfc', 'state.json'), JSON.stringify({
    version: 1, worldId: 'w-ch', weightsId, revision: 0, pending: [], terminal: [],
    checkpoint: {
      worldId: 'w-ch', weightsId, anchor: engine.dumpState(), afterEvent: { ts: hookTs, ...engine.probe(hookTs) },
      recentThoughts: thoughts,
    },
  }));
  const prompts: string[] = [];
  const cfc = createWorldCfc({
    worldId: 'w-ch', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: true, diagnosticLog: false,
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date('2026-12-28T07:25:00Z'),
    alarm: () => ({ running: false }),
    lastChannel: () => '微信',
    proactive: () => ({ homeSessionId: 'home', allow: () => true, enqueue: (_id, p) => { prompts.push(p); return true; } }),
    reflection: () => ({
      provider: 'p', model: 'm', host: host as never, identity: () => 'id',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });
  cfc.start();
  t.after(() => cfc.stop());
  const notice = cfc.moodNotice('chat');
  assert.ok(notice?.text.includes('最近一次是在微信回话。'));
  for (let i = 0; i < 40 && prompts.length === 0; i++) await new Promise(r => setTimeout(r, 40));
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /【最近的念头】/);
  assert.match(prompts[0]!, /【主动唤醒参考】/);
  assert.equal(prompts[0]!.match(/最近一次是在微信回话。/g)?.length, 1);
});
