import { cfcWeightsDir } from 'dsh-world-core/internal/cfc/weights';
import { formatLocalTime } from 'dsh-world-core/internal/timeContext';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUserMessage, LlmRuntime, markAgentLoopRequest, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import {
  buildObservePromptText,
  createInlineAffectScorer,
  DEFAULT_V4_CALIBRATION,
  resolveCalibration,
} from 'dsh-world-core/internal/cfc/inlineScorer';
import { createLockedDshPrivateHost, streamCfcPrivateOutput, type CfcPrivateHost } from 'dsh-world-core/internal/cfc/privateOutput';
import { reflect, type ReflectionRoom } from 'dsh-world-core/internal/cfc/reflection';
import { createCfcSdk, resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';
import { Faults } from 'dsh-world-core/internal/faults';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createWorldCfcController, resolveCfcBackend } from 'dsh-world-core/internal/senses/cfc/controller';
import { CoreConfigSchema } from 'dsh-world-core/internal/coreApp';
import { createCfcInstaller } from 'dsh-world-core/internal/senses/cfc/installer';
import { VA_CFC_ENGINE_WEIGHTS_MANIFEST } from 'dsh-world-core/internal/senses/cfc/modelDownload';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createWorldSwitch } from 'dsh-world-core/internal/worldSwitch';
import { hostFixture, textResponse } from './hostFixture.ts';

const text = (s: string) => [{ type: 'text' as const, text: s }];

async function waitFor(fn: () => boolean, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 15));
  }
  assert.fail('Timed out waiting for async CfC inline scorer operation');
}

test('zero-Python boot: llm-inline runs on engine-only weights (no semantic_va_head, no Python) with 3-5 turn context', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-inline-zero-py-'));
  const weightsOnlyDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-engine-only-'));
  t.after(() => {
    rmSync(worldDir, { recursive: true, force: true });
    rmSync(weightsOnlyDir, { recursive: true, force: true });
  });
  // Copy ONLY va_cfc_v4_weights.json — NO semantic_va_head, NO Qwen, NO Python!
  copyFileSync(resolveCfcWeightFile('engine'), join(weightsOnlyDir, 'va_cfc_v4_weights.json'));

  const observePrompts: string[] = [];
  const phases: string[] = [];
  const publicPrompts: string[] = [];
  const previewPrompts: string[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    const prompt = request.messages.flatMap(m => m.content.flatMap(b => b.type === 'text' ? [b.text] : [])).join('\n');
    if (prompt.includes('JSON Schema:') && prompt.includes('focus')) {
      phases.push('preview');
      previewPrompts.push(prompt);
      assert.equal(request.tools, undefined);
      yield* textResponse(JSON.stringify({ innerVoice: 'PREVIEW-SECRET', focus: phases.length === 1 ? '没考好' : '中奖了', vLevel: -1, aLevel: 1 }));
      return;
    }
    if (prompt.includes('vLevel') && prompt.includes('aLevel')) {
      phases.push('after');
      observePrompts.push(prompt);
      const isSecond = observePrompts.length >= 2;
      yield* textResponse(JSON.stringify({
        innerVoice: isSecond ? '听到中奖的好消息瞬间开心起来！' : '听完有点心疼。',
        expectsReply: false,
        vLevel: isSecond ? 2 : -2,
        aLevel: isSecond ? 2 : 0,
      }));
      return;
    }
    phases.push('public');
    publicPrompts.push(prompt);
    yield* textResponse(observePrompts.length === 0 ? '抱抱你，别太难过。' : '太棒啦恭喜你！');
  });

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const scorer = createInlineAffectScorer();
  const faults: string[] = [];
  let now = new Date('2026-12-17T06:00:00.000Z'); // 14:00+08:00
  const cfc = createWorldCfc({
    worldId: 'fish', worldDir, weightsDir: weightsOnlyDir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: true,
    inlineScorer: scorer,
    observeContextTurns: 4,
    now: () => now,
    alarm: () => ({}),
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是鱼。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true,
      reasoningPreset: { observe: 'least', reflect: 'low', proactive: 'inherit' },
      spent() {},
    }),
    fault: code => faults.push(code),
  });
  assert.ok(cfc.start(), 'llm-inline must boot cleanly with engine-only weights and no head/Python');
  t.after(() => cfc.stop());

  const cfg = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Shanghai' };
  const store = createArchiveStore({ ...cfg, root });
  const runtime = createWorldRuntime(ctx, cfg, store, {
    prompt: { names: { companion: '鱼', partner: 'TA' } },
    isHome: id => id === 'home',
    cfcHost: host,
    cfcHostActive: () => true,
    cfc,
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  const { agent } = await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  });

  // Turn 1: negative news
  cfc.partnerArrived();
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: text('刚才考试没考好，好难过') }));
  await agent.whenIdle();
  const stateFile = join(worldDir, 'cfc', 'state.json');
  await waitFor(() => observePrompts.length === 1 && existsSync(stateFile) && Boolean(JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint?.afterEvent));
  const checkpoint = JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint;
  const afterTurn1 = checkpoint.afterEvent;
  assert.deepEqual(phases, ['preview', 'public', 'after']);
  assert.doesNotMatch(previewPrompts[0]!, /"valence"|"arousal"|读信前的效价/u, 'prior affect is applied by CfC, not scored twice');
  assert.match(publicPrompts[0]!, /读到来信后.*没考好/u);
  assert.doesNotMatch(publicPrompts[0]!, /PREVIEW-SECRET|【此刻心境】/);
  const control = createCfcSdk(undefined, undefined, weightsOnlyDir, { loadHead: false }).engine;
  control.onEvent({ ts: afterTurn1.ts, type: 'partner_reply', pulse_v: -.45, pulse_a: 0 });
  assert.deepEqual(checkpoint.anchor.h, control.dumpState().h, 'only the post-turn pulse is committed');
  assert.ok(afterTurn1.valence < -0.2, `expected negative valence after vLevel=-2, got ${afterTurn1.valence}`);

  // Turn 2: topic pivot to good news -> observePrompt must include Turn 1 as recent context!
  now = new Date('2026-12-17T06:05:00.000Z');
  cfc.partnerArrived();
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: text('算了不提了，刚收到好消息我中奖了！') }));
  await agent.whenIdle();
  await waitFor(() => {
    if (observePrompts.length < 2) return false;
    const st = JSON.parse(readFileSync(stateFile, 'utf8'));
    return st.checkpoint?.afterEvent?.ts !== afterTurn1.ts;
  });
  const afterTurn2 = JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint.afterEvent;
  assert.deepEqual(phases, ['preview', 'public', 'after', 'preview', 'public', 'after']);
  assert.ok(previewPrompts[1]!.includes('考试没考好'));
  assert.equal(publicPrompts[1]!.split('读到来信后').length, 2, 'the previous preview must not persist');
  assert.ok(observePrompts[1]!.includes('考试没考好'), 'second turn observation must include prior private context for topic pivot perception');
  assert.ok(afterTurn2.valence > afterTurn1.valence + 0.3, `expected positive swing on pivot, got ${afterTurn1.valence} -> ${afterTurn2.valence}`);
  const voices = () => readFileSync(join(worldDir, 'cfc', 'inner-voice.jsonl'), 'utf8').trim().split('\n').map(row => JSON.parse(row));
  assert.deepEqual(voices().map(row => row.kind), ['preview', 'chat', 'preview', 'chat']);
  assert.equal(voices()[1].scorer, 'llm-inline');
  assert.equal(voices()[1].pulse.pulse_v, -.45);
  assert.equal(voices()[1].scoreStatus, 'ok');
  assert.equal(voices()[1].model, 'test');
  assert.equal(voices()[1].weightsId, checkpoint.weightsId);
  assert.deepEqual(faults, []);

  // The preview repeats a phrase from the previous turn. Only literal current input is allowed.
  now = new Date('2026-12-17T06:10:00.000Z');
  cfc.partnerArrived();
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: text('晚饭吃过了吗？') }));
  await agent.whenIdle();
  await waitFor(() => observePrompts.length === 3
    && JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint.afterEvent.ts !== afterTurn2.ts);
  assert.deepEqual(phases.slice(6), ['preview', 'public', 'after']);
  assert.deepEqual(voices().map(row => row.kind), ['preview', 'chat', 'preview', 'chat', 'chat']);
  assert.doesNotMatch(publicPrompts[2]!, /读到来信后|PREVIEW-SECRET/u);
  assert.deepEqual(faults, ['event']);
  assert.deepEqual(errors, []);
});

test('inline 5-field proactive contract preserves leak checks and gracefully degrades malformed VA without dropping valid reply', async () => {
  const scorer = createInlineAffectScorer();

  // 1. Valid 5-field payload maps calibrated anchors cleanly.
  const ok = scorer.roleContract.parse({
    reply: '刚好路过那家面包店，想起你上次说喜欢吃可颂。',
    innerVoice: '看到橱窗里的可颂就想到他了。',
    expectsReply: true,
    vLevel: 2,
    aLevel: 1,
  });
  assert.equal(ok.pulseDegraded, false);
  assert.deepEqual(ok.pulse, { pulse_v: DEFAULT_V4_CALIBRATION.vLevels[5], pulse_a: DEFAULT_V4_CALIBRATION.aLevels[4] });

  // 2. Malformed/missing VA degrades ONLY pulse to (0,0) and preserves valid reply + expectsReply!
  const degraded = scorer.roleContract.parse({
    reply: '晚风好舒服呀，你忙完了吗？',
    innerVoice: '吹到晚风觉得挺放松的。',
    expectsReply: true,
    vLevel: 99,
    aLevel: 'bad',
  });
  assert.equal(degraded.reply, '晚风好舒服呀，你忙完了吗？');
  assert.equal(degraded.expectsReply, true);
  assert.equal(degraded.pulseDegraded, true);
  assert.deepEqual(degraded.pulse, { pulse_v: 0, pulse_a: 0 });

  // 3. Untruncated innerVoice leak check still rejects copied text!
  assert.throws(() => scorer.roleContract.parse({
    reply: '其实我刚才暗暗想念了你好久才发消息',
    innerVoice: '我刚才暗暗想念了你好久',
    expectsReply: false,
    vLevel: 1,
    aLevel: 0,
  }), /private field copied/);

  // 4. End-to-end through streamCfcPrivateOutput: inherits live proactive reasoningEffort and streams visible reply.
  const seenRequests: GenerateOptions[] = [];
  const fakeHost: CfcPrivateHost = {
    protocol: 'dsh-world-cfc-private-v1',
    finalOnly: true,
    supports: () => true,
    async resolveModelInfo() {
      return {
        id: 'm', name: 'm', defaultMaxTokens: 4096,
        reasoning: { efforts: [{ id: 'minimal', name: 'Min' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      } as never;
    },
    async *dispatch(req) {
      seenRequests.push(req);
      const body = JSON.stringify({
        reply: '今天晚霞特别好看，分享给你。',
        innerVoice: '看到晚霞忍不住想拍给他看。',
        expectsReply: false,
        vLevel: 2,
        aLevel: 1,
      });
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  let capturedRole: unknown;
  const req = markAgentLoopRequest({
    provider: 'test', model: 'test',
    reasoningEffort: 'high' as never,
    messages: [{ role: 'user', content: text('触发主动表达') }],
    signal: new AbortController().signal,
  });
  const chunks: StreamChunk[] = [];
  for await (const c of streamCfcPrivateOutput(
    req,
    async function* () { throw new Error('must not fallback'); },
    fakeHost,
    () => ({ signal: new AbortController().signal, current: () => true, onRole(r) { capturedRole = r; } }),
    code => assert.fail(`unexpected fault: ${code}`),
    undefined,
    { role: scorer.roleContract, reasoningPreset: 'inherit' },
  )) chunks.push(c);

  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0]!.reasoningEffort, 'high', 'proactive preset=inherit must keep live session reasoningEffort');
  assert.ok(chunks.some(c => c.type === 'text-delta' && c.text === '今天晚霞特别好看，分享给你。'));
  assert.deepEqual((capturedRole as { pulse: unknown }).pulse, { pulse_v: 0.45, pulse_a: 0.18 });
});

test('inline reflection uses reflect=low effort, only the audited home route, and independent clueVLevel + shareLevel', async () => {
  const scorer = createInlineAffectScorer();
  const seenRequests: GenerateOptions[] = [];
  const fakeHost: CfcPrivateHost = {
    protocol: 'dsh-world-cfc-private-v1',
    finalOnly: true,
    supports: (p, m) => p === 'home-p' && m === 'home-m',
    async resolveModelInfo() {
      return {
        id: 'home-m', name: 'home-m', defaultMaxTokens: 4096,
        reasoning: { efforts: [{ id: 'minimal', name: 'Min' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      } as never;
    },
    async *dispatch(req) {
      seenRequests.push(req);
      const body = JSON.stringify({
        innerVoice: '突然想起他上次说想看那场展，不知道这周有没有空。',
        summary: '我在挂念他上次提过的展览。',
        vLevel: 1,
        aLevel: 1,
        clueVLevel: 2,
        shareLevel: 3,
      });
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const room: ReflectionRoom = {
    host: fakeHost,
    provider: 'home-p',
    model: 'home-m',
    identity: () => '我是鱼。',
    memory: { async find() { return { items: [], remaining: 0, coverage: { state: 'ready', failures: [] } } as never; }, async read() { throw new Error('unused'); } },
    excerpt: id => id === 'clue-1' ? '他上周说周末想去美术馆看展' : undefined,
    allowed: () => true,
    reasoningPreset: { observe: 'least', reflect: 'low', proactive: 'inherit' },
    spent() {},
  };
  const point = {
    ts: '2026-12-17T15:00:00+08:00',
    valence: 0.1, arousal: 0.05, mood_label: 'calm_neutral',
    expression_urge: 0.1, reflection_urge: 0.7, followup_urge: 0, recall_urge: 0,
    action: 'reflection' as const, blocked_by: null, clue_id: 'clue-1',
  };
  const out = await reflect(room, point, new AbortController().signal, () => true, new Set(), undefined, scorer);
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0]!.provider, 'home-p', 'reflection stays on the audited home route');
  assert.equal(seenRequests[0]!.model, 'home-m');
  assert.equal(seenRequests[0]!.reasoningEffort, 'low', 'reflection must resolve reflect=low to efforts[1].id');
  assert.equal(out.ref, 'clue-1');
  assert.equal(out.pulseDegraded, false);
  assert.deepEqual(out.inlinePulse, {
    pulse_v: DEFAULT_V4_CALIBRATION.vLevels[4], // vLevel = +1 -> 0.22
    pulse_a: DEFAULT_V4_CALIBRATION.aLevels[4], // aLevel = +1 -> 0.18
    clue_valence: DEFAULT_V4_CALIBRATION.clueVLevels[5], // clueVLevel = +2 -> 0.48
    clue_urgency: DEFAULT_V4_CALIBRATION.shareLevels[3],
  });
});

for (const [scale, fields, urgency, action] of [
  ['levels', { vLevel: 0, aLevel: -1, clueVLevel: null, shareLevel: 3 }, .8, 'expression'],
  ['levels', { vLevel: 0, aLevel: -1, clueVLevel: null, shareLevel: 0 }, 0, 'none'],
  ['numeric', { pulseV: 0, pulseA: -.15, clueValence: null, clueUrgency: .8 }, .8, 'expression'],
  ['numeric', { pulseV: 0, pulseA: -.15, clueValence: null, clueUrgency: null }, undefined, 'none'],
] as const) {
  test(`a fresh thought without a memory carries ${scale} sharing intent ${urgency} into CfC`, async () => {
    const { engine } = createCfcSdk(undefined, undefined, undefined, { loadHead: false });
    engine.onEvent({ type: 'partner_reply', ts: '2026-12-17T12:00:00+08:00', pulse_v: 0, pulse_a: 0 });
    const ts = '2026-12-17T12:43:00+08:00';
    const point = { ts, ...engine.probe(ts) };
    assert.equal(point.action, 'reflection');
    const room: ReflectionRoom = {
      host: {
        protocol: 'dsh-world-cfc-private-v1', supports: () => true,
        dispatch: () => textResponse(JSON.stringify({
          innerVoice: '看着窗外云的形状慢慢变了。', summary: '我在窗边看云。', ...fields,
        })),
      },
      provider: 'test', model: 'test', identity: () => '我是鱼。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => true, spent() {},
    };
    const out = await reflect(room, point, new AbortController().signal, () => true, new Set(), undefined,
      createInlineAffectScorer({ scale }));
    assert.equal(out.ref, null);
    assert.deepEqual(out.memoryRefs, []);
    assert.equal(out.pulseDegraded, urgency === undefined);
    assert.equal(out.inlinePulse?.clue_urgency, urgency);
    assert.equal(out.inlinePulse?.clue_valence, undefined);
    engine.onEvent({ ts, type: 'reflected', clue_id: out.ref, ...out.inlinePulse });
    assert.equal(engine.probe(ts).action, action);
  });
}

test('controller defaults experimental scorer to llm-inline with staged reasoning and weights-only installer downloads zero Python', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-pr2-ctrl-'));
  const sharedDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-pr2-shared-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(sharedDir, { recursive: true, force: true });
  });

  // 1. weights-only installer never touches Python/uv/Qwen!
  let downloadedManifestLen = 0;
  const installer = createCfcInstaller({
    sharedDir,
    worldId: 'fish',
    mode: 'weights-only',
    probeSystemPython: async () => { assert.fail('weights-only mode must NEVER probe Python'); },
    ensureUv: async () => { assert.fail('weights-only mode must NEVER download uv'); },
    downloadModel: async () => { assert.fail('weights-only mode must NEVER download Qwen model'); },
    downloadWeights: async ({ weightsDir, manifest }) => {
      downloadedManifestLen = manifest?.length ?? 0;
      mkdirSync(weightsDir, { recursive: true });
      copyFileSync(resolveCfcWeightFile('engine'), join(weightsDir, 'va_cfc_v4_weights.json'));
      copyFileSync(resolveCfcWeightFile('replay'), join(weightsDir, 'dream-replay.jsonl'));
    },
    verifyWeights: async () => {
      const target = join(cfcWeightsDir(sharedDir), 'va_cfc_v4_weights.json');
      return existsSync(target)
        ? { ready: true as const, weightsDir: cfcWeightsDir(sharedDir), source: 'shared' as const }
        : { ready: false as const };
    },
  });
  t.after(() => installer.dispose());
  const installed = await installer.install();
  assert.equal(installed.status, 'ready');
  assert.equal(installed.mode, 'weights-only');
  assert.equal(installed.weightsReady, true);
  assert.equal(downloadedManifestLen, VA_CFC_ENGINE_WEIGHTS_MANIFEST.length);
  assert.equal(installed.pythonPath, undefined);
  assert.equal(installed.modelPath, undefined);

  // 2. Controller defaults scorer to llm-inline, staged reasoning presets, and authorizes only the home route.
  const power = createWorldSwitch(dir);
  const faults = new Faults();
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true,
    experimental: true,
    legacyConfig: {
      experimental: true,
    },
    llm: Object.create(LlmRuntime.prototype), power, installer, faults,
    homeRoute: () => ({ provider: 'deepseek', model: 'deepseek-v4-pro' }),
    alarm: () => ({}),
  });
  t.after(() => ctrl.dispose());
  const preSnap = ctrl.snapshot(true);
  assert.equal(preSnap.backend?.scorer, 'llm-inline');
  assert.equal(preSnap.backend?.engine, 'va-cfc-v4');
  assert.equal(preSnap.backend?.preview, true);
  assert.equal(preSnap.backend?.diagnosticLog, true);
  assert.deepEqual(preSnap.backend?.reasoning, { observe: 'least', reflect: 'low', proactive: 'inherit' });
  assert.equal(preSnap.envReady, true);

  // A consent for an unrelated model cannot unlock the current route.
  assert.match(ctrl.toggle({ enabled: true, audited: true, routes: ['deepseek/deepseek-v4-flash'] }, true) ?? '', /deepseek\/deepseek-v4-pro/);
  assert.equal(ctrl.toggle({ enabled: true, audited: true, routes: ['deepseek/deepseek-v4-pro'] }, true), undefined);
  assert.equal(ctrl.snapshot(true).running, true);
  assert.equal(ctrl.host?.supports('deepseek', 'deepseek-v4-pro'), true);
  assert.equal(ctrl.host?.supports('deepseek', 'deepseek-v4-flash'), false);
  assert.equal(ctrl.host?.supports('other', 'm'), false);
});

test('v4.1 share levels and observe context truncation use the verified settings', () => {
  assert.deepEqual(DEFAULT_V4_CALIBRATION.shareLevels, [0, .30, .48, .80]);
  const prompt = buildObservePromptText({
    kind: 'chat',
    triggerText: '最新一句',
    replyText: '我的回复',
    recentTurns: Array.from({ length: 8 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' as const : 'assistant' as const,
      text: `第${i}轮：` + '话'.repeat(120),
    })),
    maxTurns: 5,
    maxTotalChars: 420,
  });
  assert.ok(prompt.length <= 520, `prompt should stay tightly bounded, got ${prompt.length}`);
  assert.ok(prompt.includes('第7轮'), 'must keep newest history turns first');
  assert.ok(!prompt.includes('第0轮'), 'must drop oldest turns beyond maxTurns/char budget');
});

for (const expectsReply of [false, true]) test(
  '48-hour closed loop keeps both CfC scores intact with expectsReply=' + expectsReply, () => {
  const timeZone = 'Asia/Shanghai';
  const { engine } = createCfcSdk(['23:00', '07:30'], undefined, undefined, { loadHead: false, timeZone });
  const start = Date.parse('2026-12-17T08:00:00+08:00');
  const at = (step: number) => formatLocalTime(new Date(start + step * 15 * 60_000), timeZone);
  engine.onEvent({ type: 'self_emotional_hook', ts: at(0), pulse_v: .45, pulse_a: .40 });
  let reflections = 0, expressions = 0, followups = 0, asleep = 0;
  for (let step = 1; step <= 192; step++) {
    const ts = at(step);
    const raw = engine.evaluateRaw(ts);
    const point = engine.probe(ts);
    assert.equal(point.expression_urge, raw.expression_urge);
    assert.equal(point.reflection_urge, raw.reflection_urge);
    if (point.blocked_by === 'sleep_window') {
      assert.equal(point.action, 'none');
      asleep++;
    } else if (point.action === 'reflection') {
      reflections++;
      engine.onEvent({ type: 'reflected', ts, pulse_v: .1, pulse_a: .05,
        clue_id: 'c-' + step, clue_valence: .3, clue_urgency: .65 });
    } else if (point.action !== 'none') {
      if (point.action === 'followup') followups++;
      else expressions++;
      engine.onEvent({ type: point.action === 'followup' ? 'self_followup_sent' : 'expression_sent',
        ts, expectsReply, pulse_v: .05, pulse_a: .05, clue_id: point.clue_id ?? undefined });
    }
  }
  assert.ok(asleep && followups);
  if (expectsReply) assert.ok(reflections && expressions && followups > 3);
  else assert.equal(followups, 1);
});

test('CoreConfigSchema + resolveCfcBackend defaults minimal experimental config to llm-inline with staged reasoning', async () => {
  const validated = await CoreConfigSchema['~standard'].validate({ cfc: { experimental: true } });
  assert.ok(!('issues' in validated) || !validated.issues);
  const cfg = (validated as { value: { cfc?: Record<string, unknown> } }).value.cfc;
  assert.equal(cfg?.diagnosticLog, true);
  const resolved = resolveCfcBackend(cfg as never);
  assert.equal(resolved.scorerType, 'llm-inline');
  assert.equal(resolved.engineType, 'va-cfc-v4');
  assert.equal(resolved.installerMode, 'weights-only');
  assert.deepEqual(resolved.reasoning, { observe: 'least', reflect: 'low', proactive: 'inherit' });
});

test('mixed-world shared installer keeps weights-only world isolated from full-world install failures and protects shared uninstall', async t => {
  const sharedDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-mixed-shared-'));
  const dirA = mkdtempSync(join(tmpdir(), 'dsh-cfc-mixed-a-'));
  const dirB = mkdtempSync(join(tmpdir(), 'dsh-cfc-mixed-b-'));
  t.after(() => {
    rmSync(sharedDir, { recursive: true, force: true });
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  });
  let pythonProbed = 0;
  const registry = new Map<string, ReturnType<typeof createCfcInstaller>>();
  const instA = createCfcInstaller({
    sharedDir, worldId: 'world-a', mode: 'weights-only', registry,
    probeSystemPython: async () => { pythonProbed++; throw new Error('no python on machine'); },
    ensureUv: async () => { throw new Error('uv download failed'); },
    downloadWeights: async ({ weightsDir }) => {
      mkdirSync(weightsDir, { recursive: true });
      copyFileSync(resolveCfcWeightFile('engine'), join(weightsDir, 'va_cfc_v4_weights.json'));
      copyFileSync(resolveCfcWeightFile('replay'), join(weightsDir, 'dream-replay.jsonl'));
    },
    verifyWeights: async () => existsSync(join(cfcWeightsDir(sharedDir), 'va_cfc_v4_weights.json'))
      ? { ready: true as const, weightsDir: cfcWeightsDir(sharedDir), source: 'shared' as const }
      : { ready: false as const },
    verifyReady: async () => ({ ready: false as const, reason: 'no python' }),
  });
  // World B registers on the SAME shared installer with full mode!
  const instB = createCfcInstaller({ sharedDir, worldId: 'world-b', mode: 'full', registry });
  assert.equal(instA, instB);
  t.after(() => instA.dispose());

  // World A calling install('weights-only') must NEVER probe Python even though World B uses full mode!
  const snapA = await instA.install('weights-only');
  assert.equal(pythonProbed, 0, 'weights-only install must never trigger Python probe for mixed-mode installer');
  assert.equal(snapA.weightsReady, true);
  assert.equal(snapA.fullReady, false);

  // World B attempting full install fails -> weightsReady MUST stay true so World A remains ready!
  const snapB = await instB.install('full');
  assert.equal(snapB.status, 'failed');
  assert.equal(snapB.weightsReady, true, 'full-mode install failure must preserve weightsReady for sibling llm-inline world');
  assert.equal(snapB.fullReady, false);

  // World A attempting scoped uninstall while World B is still registered must refuse non-destructively!
  await assert.rejects(
    () => instA.uninstall({ ownerId: 'world-a', scope: 'weights-only' }),
    /world-b/,
  );
  assert.equal(existsSync(join(cfcWeightsDir(sharedDir), 'va_cfc_v4_weights.json')), true, 'shared weights must stay untouched');
});

test('strict observe char budget and monotonicity hold', () => {
  // Non-monotonic or flat custom vLevels is rejected back to default table.
  const badCal = resolveCalibration({ vLevels: [0.5, -0.5, 0, 0, 0, 0, 0] });
  assert.deepEqual(badCal.vLevels, DEFAULT_V4_CALIBRATION.vLevels);
  const flatCal = resolveCalibration({ vLevels: [0, 0, 0, 0, 0, 0, 0] });
  assert.deepEqual(flatCal.vLevels, DEFAULT_V4_CALIBRATION.vLevels);

  // Strict char budget holds even when maxTotalChars is smaller than 200.
  const tight = buildObservePromptText({
    kind: 'chat',
    triggerText: '甲'.repeat(240),
    replyText: '乙'.repeat(240),
    maxTotalChars: 80,
  });
  assert.ok(tight.length <= 80, `tight budget exceeded: ${tight.length}`);
});

test('shared installer concurrent recheck/install, ready re-install, progress preservation, and uninstall TOCTOU race are airtight', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-inst-race-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // 1. P0-02 A: Promise.all([recheck('full'), recheck('weights-only')]) keeps fullReady=true regardless of order.
  const dir1 = join(root, 's1');
  const inst1 = createCfcInstaller({
    sharedDir: dir1, worldId: 'A', mode: 'full',
    verifyReady: async () => ({ ready: true as const, modelPath: '/m', pythonPath: '/py', weightsDir: '/w', source: 'shared' as const }),
    verifyWeights: async () => ({ ready: true as const, weightsDir: '/w', source: 'shared' as const }),
  });
  t.after(() => inst1.dispose());
  await Promise.all([inst1.recheck('full'), inst1.recheck('weights-only')]);
  assert.equal(inst1.snapshot().weightsReady, true);
  assert.equal(inst1.snapshot().fullReady, true);
  assert.equal(inst1.snapshot().modelPath, '/m');

  // 2. P1-02: re-installing an already-ready weights-only or full environment never sticks in 'installing'.
  const afterReinstallW = await inst1.install('weights-only');
  assert.equal(afterReinstallW.status, 'ready');
  assert.equal(afterReinstallW.weightsReady, true);
  const afterReinstallF = await inst1.install('full');
  assert.equal(afterReinstallF.status, 'ready');
  assert.equal(afterReinstallF.fullReady, true);

  // 3. P0-02 B + P1-03: Promise.all([install('weights-only'), install('full')]) where full fails preserves weightsReady across EVERY progress event.
  const dir2 = join(root, 's2');
  const seenDuringFullInstall: Array<{ status: string; weightsReady?: boolean; weightsDir?: string }> = [];
  let weightsDone = false;
  const inst2 = createCfcInstaller({
    sharedDir: dir2, worldId: 'light', mode: 'weights-only',
    probeSystemPython: async () => { throw new Error('python missing'); },
    downloadWeights: async ({ weightsDir }) => {
      mkdirSync(weightsDir, { recursive: true });
      copyFileSync(resolveCfcWeightFile('engine'), join(weightsDir, 'va_cfc_v4_weights.json'));
      copyFileSync(resolveCfcWeightFile('replay'), join(weightsDir, 'dream-replay.jsonl'));
      weightsDone = true;
    },
    verifyWeights: async () => weightsDone
      ? { ready: true as const, weightsDir: join(dir2, 'weights'), source: 'shared' as const }
      : { ready: false as const },
    verifyReady: async () => ({ ready: false as const, reason: 'no python' }),
  });
  t.after(() => inst2.dispose());
  inst2.subscribe(() => {
    if (weightsDone) {
      const s = inst2.snapshot();
      seenDuringFullInstall.push({ status: s.status, weightsReady: s.weightsReady, weightsDir: s.weightsDir });
    }
  });
  await Promise.all([inst2.install('weights-only'), inst2.install('full')]);
  const final2 = inst2.snapshot();
  assert.equal(final2.status, 'failed');
  assert.equal(final2.weightsReady, true, 'concurrent full failure must preserve sibling weightsReady');
  assert.equal(final2.weightsDir, join(dir2, 'weights'));
  assert.ok(seenDuringFullInstall.length > 0);
  for (const ev of seenDuringFullInstall) {
    assert.equal(ev.weightsReady, true, `intermediate snapshot ${JSON.stringify(ev)} must not clear weightsReady`);
    assert.equal(ev.weightsDir, join(dir2, 'weights'), `intermediate snapshot ${JSON.stringify(ev)} must not clear weightsDir`);
  }

  // 4. P0-03: New world attaching while A's uninstall is pending aborts deletion before removeDir runs (0 rm hits).
  const dir3 = join(root, 's3');
  mkdirSync(dir3, { recursive: true });
  let rmHits = 0;
  const registry = new Map<string, ReturnType<typeof createCfcInstaller>>();
  const instA = createCfcInstaller({
    sharedDir: dir3, worldId: 'A', mode: 'full', registry,
    removeDir: async () => { rmHits++; },
  });
  t.after(() => instA.dispose());
  const removing = instA.uninstall({ ownerId: 'A', scope: 'full' });
  const instB = createCfcInstaller({ sharedDir: dir3, worldId: 'B', mode: 'weights-only', registry });
  assert.equal(instA, instB);
  const res = await removing;
  assert.equal(rmHits, 0, 'uninstall must NEVER call removeDir once world B attaches');
  assert.equal(res.status, 'failed');
  assert.match(res.error ?? '', /B/);

  // 5. Round 3 P1-02: 3-request interleaving [install('weights-only'), install('full'), install('weights-only')]
  // must NEVER return full's failed result to the second weights-only caller!
  const dir4 = join(root, 's4');
  let w4Done = false;
  const inst4 = createCfcInstaller({
    sharedDir: dir4, worldId: 'w4', mode: 'weights-only',
    probeSystemPython: async () => { throw new Error('python unavailable'); },
    downloadWeights: async ({ weightsDir }) => {
      mkdirSync(weightsDir, { recursive: true });
      copyFileSync(resolveCfcWeightFile('engine'), join(weightsDir, 'va_cfc_v4_weights.json'));
      copyFileSync(resolveCfcWeightFile('replay'), join(weightsDir, 'dream-replay.jsonl'));
      w4Done = true;
    },
    verifyWeights: async () => w4Done
      ? { ready: true as const, weightsDir: join(dir4, 'weights'), source: 'shared' as const }
      : { ready: false as const },
    verifyReady: async () => ({ ready: false as const, reason: 'no python' }),
  });
  t.after(() => inst4.dispose());
  const [rW1, rF, rW2] = await Promise.all([
    inst4.install('weights-only'),
    inst4.install('full'),
    inst4.install('weights-only'),
  ]);
  assert.equal(rW1.status, 'ready');
  assert.equal(rW1.mode, 'weights-only');
  assert.equal(rF.status, 'failed');
  assert.equal(rF.mode, 'full');
  assert.equal(rW2.status, 'ready', 'second weights-only caller must get ready weights-only, never full failure');
  assert.equal(rW2.mode, 'weights-only');
  assert.equal(rW2.weightsReady, true);

  // 6. Round 3 P1-01: World B attaching AFTER removeDir() already started lets deletion finish cleanly
  // and publishes real post-delete state (missing, both ready flags false) rather than stale uninstalling/true!
  const dir5 = join(root, 's5');
  mkdirSync(dir5, { recursive: true });
  let releaseRm!: () => void;
  let rmStarted!: () => void;
  const rmStartedP = new Promise<void>(r => { rmStarted = r; });
  const rmGateP = new Promise<void>(r => { releaseRm = r; });
  let deleted5 = false;
  const reg5 = new Map<string, ReturnType<typeof createCfcInstaller>>();
  const inst5A = createCfcInstaller({
    sharedDir: dir5, worldId: 'A', mode: 'full', registry: reg5,
    verifyReady: async () => deleted5
      ? { ready: false as const }
      : { ready: true as const, modelPath: '/m', pythonPath: '/py', weightsDir: '/w', source: 'shared' as const },
    verifyWeights: async () => deleted5
      ? { ready: false as const }
      : { ready: true as const, weightsDir: '/w', source: 'shared' as const },
    removeDir: async () => {
      rmStarted();
      await rmGateP;
      deleted5 = true;
    },
  });
  t.after(() => inst5A.dispose());
  await inst5A.recheck('full');
  assert.equal(inst5A.snapshot().fullReady, true);
  const uninstP = inst5A.uninstall({ ownerId: 'A', scope: 'full' });
  await rmStartedP;
  createCfcInstaller({ sharedDir: dir5, worldId: 'B', mode: 'weights-only', registry: reg5 });
  releaseRm();
  const postDel = await uninstP;
  assert.equal(postDel.status, 'missing');
  assert.equal(postDel.weightsReady, false);
  assert.equal(postDel.fullReady, false);
});

test('ordinary installs expose the switch and leave independent thought to CfC', async () => {
  const parsed = await CoreConfigSchema['~standard'].validate({ cfc: {} });
  assert.ok('value' in parsed);
  assert.notEqual((parsed.value as { cfc?: { experimental?: boolean } }).cfc?.experimental, false);
});

test('inline observer keeps turned-down requests and only includes complete prior pairs', () => {
  const middle = '星'.repeat(500);
  const prompt = buildObservePromptText({ kind: 'chat',
    triggerText: '今天很累' + middle + '先去睡了。', replyText: '能聊聊吗？' + middle + '不用回了，晚安。',
    recentTurns: [{ role: 'user', text: middle }, { role: 'assistant', text: '不能单独出现' },
      { role: 'user', text: middle }, { role: 'assistant', text: middle }],
  });
  assert.match(prompt, /今天很累.*先去睡了。/u);
  assert.match(prompt, /能聊聊吗？.*不用回了，晚安。/u);
  assert.doesNotMatch(prompt, /不能单独出现/u);
  assert.ok(prompt.length <= 900);
});
