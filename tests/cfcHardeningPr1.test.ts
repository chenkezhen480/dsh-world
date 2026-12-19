import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAssistantMessage, createUserMessage, LlmRuntime, markAgentLoopRequest, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import {
  applyAffectPolicy,
  type AffectPolicyConfig,
} from 'dsh-world-core/internal/cfc/backends';
import { createCfcDeliveryLedger, type CfcDeliveryState } from 'dsh-world-core/internal/cfc/delivery';
import { createCfcDream, type DreamEvidence, type DreamState } from 'dsh-world-core/internal/cfc/dream';
import { acquireSharedQwenEmbedding, closeAllSharedQwenEmbeddings, createQwenEmbedding } from 'dsh-world-core/internal/cfc/embedding';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { createWorldClock } from 'dsh-world-core/internal/cfc/lifecycle';
import {
  privateJson,
  projectPrivateRoleMessages,
  resolvePrivateCallControls,
  streamCfcPrivateOutput,
  unwrapPrivateJson,
  type CfcPrivateHost,
} from 'dsh-world-core/internal/cfc/privateOutput';
import {
  createCfcSdk,
  loadEngineWeights,
  OFFICIAL_V4_ENGINE_SHA256,
  OFFICIAL_V4_LEGACY_COMBINED_SHA256,
} from 'dsh-world-core/internal/cfc/sdk';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';
import { foldQuietWakes, toolFreeMessages } from 'dsh-world-core/compaction';
import { Faults } from 'dsh-world-core/internal/faults';
import { priceUsage } from 'dsh-world-core/internal/life/pricing';
import { createWorldCfcController } from 'dsh-world-core/internal/senses/cfc/controller';
import { createCfcInstaller } from 'dsh-world-core/internal/senses/cfc/installer';
import { CoreConfigSchema } from 'dsh-world-core/internal/coreApp';
import { createWorldSwitch } from 'dsh-world-core/internal/worldSwitch';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createQqNativeModule, type QqNativeConfig, type QqTransport, type QqTransportOptions } from '../src/ecosystem/qq-native/index.ts';

const text = (s: string) => [{ type: 'text' as const, text: s }];

test('experimental gate: config-only off state hides/pauses legacy world.json without deleting state.json', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-exp-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'cfc'), { recursive: true });
  const statePath = join(dir, 'cfc', 'state.json');
  const worldJsonPath = join(dir, 'world.json');
  writeFileSync(statePath, JSON.stringify({ sentinel: 'preserve-me' }));
  writeFileSync(worldJsonPath, JSON.stringify({
    running: true,
    cfc: { enabled: true, audited: true, auditedRoutes: ['deepseek/deepseek-chat'] },
  }));
  const beforeWorldJson = readFileSync(worldJsonPath, 'utf8');

  const power = createWorldSwitch(dir);
  const fakeInstaller = {
    snapshot: () => ({ status: 'ready' as const, sharedDir: dir, source: 'shared' as const, modelPath: join(dir, 'm'), pythonPath: 'py' }),
    recheck: async () => fakeInstaller.snapshot(),
    install: async () => fakeInstaller.snapshot(),
    uninstall: async () => fakeInstaller.snapshot(),
    cancel: () => {},
    subscribe: () => () => {},
    dispose: () => {},
  };
  const faults = new Faults();
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true,
    experimental: false,
    llm: Object.create(LlmRuntime.prototype), power, installer: fakeInstaller, faults,
    homeRoute: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    alarm: () => ({}),
  });
  ctrl.reconcile(true);
  assert.equal(ctrl.snapshot(true).experimental, false);
  assert.equal(ctrl.snapshot(true).enabled, false);
  assert.equal(ctrl.snapshot(true).running, false);
  assert.equal(ctrl.hostActive(), false);
  assert.match(ctrl.toggle({ enabled: true, audited: true }, true) ?? '', /experimental/);
  assert.equal(existsSync(statePath), true);
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).sentinel, 'preserve-me');
  assert.equal(readFileSync(worldJsonPath, 'utf8'), beforeWorldJson, 'pausing via experimental=false must not rewrite world.json');
  ctrl.dispose();
});

test('route-bound auditedRoutes invalidates consent on model switch and refuses bare legacy audited boolean', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-routes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'world.json'), JSON.stringify({
    running: true, cfc: { enabled: true, audited: true },
  }));
  const power = createWorldSwitch(dir);
  let route = { provider: 'deepseek', model: 'deepseek-chat' };
  const fakeInstaller = {
    snapshot: () => ({ status: 'ready' as const, sharedDir: dir, source: 'shared' as const, modelPath: join(dir, 'm'), pythonPath: 'py' }),
    recheck: async () => fakeInstaller.snapshot(),
    install: async () => fakeInstaller.snapshot(),
    uninstall: async () => fakeInstaller.snapshot(),
    cancel: () => {},
    subscribe: () => () => {},
    dispose: () => {},
  };
  const faults = new Faults();
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true,
    experimental: true,
    llm: Object.create(LlmRuntime.prototype), power, installer: fakeInstaller, faults,
    homeRoute: () => route,
    alarm: () => ({}),
  });
  ctrl.reconcile(true);
  assert.equal(ctrl.snapshot(true).routeAudited, false, 'bare audited boolean must not auto-authorize a known route');
  assert.equal(ctrl.hostActive(), false);

  assert.equal(ctrl.toggle({ enabled: true, audited: true }, true), undefined);
  assert.equal(ctrl.snapshot(true).routeAudited, true);
  assert.equal(ctrl.hostActive(), true);
  assert.equal(ctrl.host?.supports('deepseek', 'deepseek-chat'), true);
  assert.equal(ctrl.host?.supports('openai', 'gpt-5'), false);

  route = { provider: 'openai', model: 'gpt-5' };
  ctrl.reconcile(true);
  assert.equal(ctrl.snapshot(true).routeAudited, false);
  assert.equal(ctrl.hostActive(), false);
  assert.equal(ctrl.toggle({ enabled: true, audited: true }, true), undefined);
  assert.equal(ctrl.snapshot(true).routeAudited, true);
  assert.equal(ctrl.hostActive(), true);
  ctrl.dispose();
});

test('compaction preserves visible cfc-trigger replies after quiet wakes and strips transient cfc prompts from toolFreeMessages', () => {
  const quietUser = () => createUserMessage({
    source: { kind: 'dsh-world-life', alarmWake: true },
    content: text('闹钟响了'),
  });
  const quietReply = () => createAssistantMessage({
    source: { provider: 'test', model: 'test' },
    content: text('好的，先继续忙。'),
  });
  const cfcTrigger = createUserMessage({
    source: { kind: 'dsh-world-cfc-trigger', worldId: 'fish', sessionId: 'home', triggerId: 't1' },
    content: text('主动发消息提示'),
  });
  const cfcMood = createUserMessage({
    source: { kind: 'dsh-world-cfc-mood', form: 'notice', worldId: 'fish', sessionId: 'home' },
    content: text('【此刻心境】轻松'),
  });
  const visibleProactive = createAssistantMessage({
    source: { provider: 'test', model: 'test' },
    content: text('突然想起你昨晚说的电影，看了吗？'),
  });

  const folded = foldQuietWakes([
    quietUser(), quietReply(),
    quietUser(), quietReply(),
    cfcTrigger, visibleProactive,
  ]);
  const flattened = folded.map(m => m.content.filter(b => b.type === 'text').map(b => b.text).join('')).join('\n');
  assert.ok(flattened.includes('突然想起你昨晚说的电影，看了吗？'), 'visible reply after quiet wakes + cfc trigger must never be folded away');

  const cleaned = toolFreeMessages([
    cfcMood,
    cfcTrigger,
    createUserMessage({ source: { kind: 'user' }, content: text('你好呀') }),
    visibleProactive,
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal((cleaned[0]!.content[0] as { text: string }).text, '你好呀');
  assert.equal((cleaned[1]!.content[0] as { text: string }).text, '突然想起你昨晚说的电影，看了吗？');
});

test('engine handles UTC Z timezone conversion, preserves thought across schedule_reminder, and reloads thought.ts < lastEventTs', () => {
  const { engine: weights } = loadEngineWeights();
  const engine = new VACfCEngineV3TS(weights, ['23:00', '07:30'], undefined, 'Asia/Shanghai');
  engine.onEvent({ type: 'self_emotional_hook', ts: '2026-12-17T14:00:00.000Z', pulse_v: 0.7, pulse_a: 0.7 });
  // 16:30 UTC == 00:30+08:00 (inside Shanghai sleep window [23:00, 07:30]).
  const sleepProbe = engine.probe('2026-12-17T16:30:00.000Z');
  assert.equal(sleepProbe.blocked_by, 'sleep_window');

  engine.setSleepWindow(['02:00', '06:00']);
  const awakeProbe = engine.probe('2026-12-17T16:30:00.000Z');
  assert.notEqual(awakeProbe.blocked_by, 'sleep_window');

  engine.onEvent({ type: 'partner_reply', ts: '2026-12-18T10:00:00+08:00', pulse_v: 0.4, pulse_a: 0.3 });
  engine.onEvent({ type: 'reflected', ts: '2026-12-18T10:30:00+08:00', pulse_v: 0.2, pulse_a: 0.1, clue_id: 'c1', clue_valence: 0.5, clue_urgency: 0.6 });
  assert.ok(engine.dumpState().thought, 'reflection sets active thought');

  engine.onEvent({ type: 'schedule_reminder', ts: '2026-12-18T11:00:00+08:00', pulse_v: 0.1, pulse_a: 0.1 });
  const dumped = engine.dumpState();
  assert.ok(dumped.thought, 'schedule_reminder must preserve active thought');
  assert.equal(dumped.thought!.ts, '2026-12-18T10:30:00+08:00');
  assert.equal(dumped.lastEventTs, '2026-12-18T11:00:00+08:00');

  const reloaded = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
  reloaded.loadState(dumped);
  assert.deepEqual(reloaded.dumpState().thought, dumped.thought);
});

test('lossless weightsId migration preserves hidden state h and waitingSince from legacy combined v4 hash', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-migrate-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const { engine: weights, engineWeightsId } = loadEngineWeights();
  assert.equal(engineWeightsId, OFFICIAL_V4_ENGINE_SHA256);

  const seed = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
  seed.onEvent({ type: 'self_emotional_hook', ts: '2026-12-17T10:00:00+08:00', pulse_v: 0.7, pulse_a: 0.6 });
  const savedAnchor = seed.dumpState();
  const afterEvent = { ...seed.probe('2026-12-17T10:00:00+08:00'), ts: '2026-12-17T10:00:00+08:00' };

  mkdirSync(join(worldDir, 'cfc'), { recursive: true });
  const legacyState: CfcDeliveryState = {
    version: 1,
    worldId: 'fish',
    weightsId: OFFICIAL_V4_LEGACY_COMBINED_SHA256,
    revision: 7,
    waitingSince: '2026-12-17T10:00:00+08:00',
    checkpoint: {
      worldId: 'fish',
      weightsId: OFFICIAL_V4_LEGACY_COMBINED_SHA256,
      anchor: savedAnchor,
      afterEvent,
      stoppedAt: { ...seed.probe('2026-12-17T10:05:00+08:00'), ts: '2026-12-17T10:05:00+08:00' },
    },
    pending: [],
    terminal: [],
    deliveredClues: [],
  };
  const statePath = join(worldDir, 'cfc', 'state.json');
  writeFileSync(statePath, JSON.stringify(legacyState));

  const faults: string[] = [];
  const cfc = createWorldCfc({
    worldId: 'fish', worldDir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: true,
    now: () => new Date('2026-12-17T02:10:00.000Z'), // 10:10+08:00
    alarm: () => ({}),
    fault: code => faults.push(code),
  });
  assert.ok(cfc.start());
  cfc.stop();

  const migrated = JSON.parse(readFileSync(statePath, 'utf8')) as CfcDeliveryState;
  assert.equal(migrated.weightsId, OFFICIAL_V4_ENGINE_SHA256);
  assert.equal(migrated.checkpoint?.weightsId, OFFICIAL_V4_ENGINE_SHA256);
  assert.deepEqual(migrated.checkpoint?.anchor.h, savedAnchor.h, 'hidden state h must survive weightsId split migration');
  assert.equal(migrated.waitingSince, '2026-12-17T10:00:00+08:00');
  assert.equal(migrated.revision, 7);
  assert.deepEqual(faults, []);
});

test('delivery unknown quarantining keeps observations flowing, blocks duplicate claims, and expires as expired_unknown', () => {
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { loadHead: false, timeZone: 'Asia/Shanghai' });
  let clockIso = '2026-12-17T10:00:00+08:00';
  let stored: CfcDeliveryState | undefined;
  const ledger = createCfcDeliveryLedger({
    worldId: 'fish',
    weightsId,
    now: () => clockIso,
    load: () => stored,
    save: next => { stored = structuredClone(next); },
    unknownAckTimeoutMs: 60_000,
    canWake: () => true,
    authorizeClue: () => true,
    authorizeExpression: () => true,
    authorizeRoute: () => true,
  });
  const ac = new AbortController();
  const commitEvent = (ev: Parameters<typeof engine.onEvent>[0]) => {
    engine.onEvent(ev);
    ledger.saveCheckpoint({ worldId: 'fish', weightsId, anchor: engine.dumpState() });
    return true;
  };
  assert.equal(
    ledger.recordObservation(ac.signal, clockIso, () => commitEvent({ type: 'self_emotional_hook', ts: clockIso, pulse_v: 0.5, pulse_a: 0.5 })),
    true,
  );
  const origin = {
    ...engine.probe('2026-12-17T10:30:00+08:00'),
    ts: '2026-12-17T10:30:00+08:00',
    action: 'followup' as const,
  };
  const attempt = ledger.claim(origin, { homeSessionId: 'home', conversationId: 'home', turnId: 't1' }, ac.signal);
  assert.ok(attempt);
  assert.equal(
    ledger.prepare(
      { ...attempt!, kind: 'followup', origin },
      { visible: '在忙吗？', expectsReply: true, pulse: { pulse_v: 0.1, pulse_a: 0.1 } },
      attempt!.id,
    ),
    attempt!.id,
  );
  assert.equal(ledger.beginDispatch(attempt!.id, { channel: 'qq', target: 'u1', transportId: 'tx1', bodyDigest: 'abc' }, ac.signal), true);

  // Unknown receipt moves attempt into quarantine instead of freezing pending().
  const res = ledger.receive(
    { id: attempt!.id, channel: 'qq', target: 'u1', transportId: 'tx1', bodyDigest: 'abc', status: 'unknown', ts: '2026-12-17T10:31:00+08:00' },
    ac.signal,
    ev => commitEvent(ev),
  );
  assert.equal(res, 'hold');
  assert.equal(ledger.pending(), false, 'quarantined unknown must not block pending()');
  assert.equal(ledger.quarantinedCount(), 1);
  // Duplicate proactive claim on same revision stays blocked.
  assert.equal(ledger.claim(origin, { homeSessionId: 'home', conversationId: 'home', turnId: 't2' }, ac.signal), undefined);
  // Observation still commits cleanly!
  let observed = false;
  assert.equal(
    ledger.recordObservation(ac.signal, undefined, () => {
      observed = true;
      return commitEvent({ type: 'schedule_reminder', ts: '2026-12-17T10:32:00+08:00', pulse_v: 0.1, pulse_a: 0.1 });
    }),
    true,
  );
  assert.equal(observed, true);

  // Expiry records terminal 'expired_unknown' — NEVER forged 'sent' or 'failed'.
  clockIso = '2026-12-17T10:35:00+08:00';
  assert.equal(ledger.expireQuarantined(), 1);
  assert.equal(ledger.quarantinedCount(), 0);
  const terminal = stored?.terminal.find(item => item.id === attempt!.id);
  assert.equal(terminal?.status, 'expired_unknown');
  assert.equal(ledger.feedbackEvidence(attempt!.id), undefined, 'expired_unknown must not enter Dream training evidence');
});

test('privateOutput projects tool history, avoids output double-count within 64Ki char cap, strips <think>, detects untruncated leaks, and records usage idempotently', async () => {
  const projected = projectPrivateRoleMessages([
    { role: 'user', content: text('第一句') },
    { role: 'user', content: text('第二句') },
    createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [...text('我查一下'), { type: 'tool-call', id: ToolCallId('tc1'), name: 'search_mem', arguments: '{}' }],
    }),
    { role: 'tool', id: 'm-tool-1' as never, source: { kind: 'tool' } as never, toolCallId: ToolCallId('tc1'), content: text('查到昨天吃了拉面') },
    { role: 'user', content: text('查到了吗') },
  ]);
  assert.equal(projected.length, 3);
  assert.equal(projected[0]!.role, 'user');
  assert.equal(projected[1]!.role, 'assistant');
  assert.ok(projected[1]!.content.some(b => b.type === 'text' && b.text.includes('search_mem')));
  assert.equal(projected[2]!.role, 'user');
  assert.ok(projected[2]!.content.some(b => b.type === 'text' && b.text.includes('查到昨天吃了拉面')));
  assert.ok(projected[2]!.content.some(b => b.type === 'text' && b.text.includes('查到了吗')));

  assert.equal(unwrapPrivateJson('<think>secret reasoning</think>\n```json\n{"a":1}\n```'), '{"a":1}');

  const bigStr = 'x'.repeat(34_000);
  const bigJson = JSON.stringify({ payload: bigStr });
  const spentCalls: Array<{ inputTokens: number; outputTokens: number }> = [];
  const fakeHost = (chunks: StreamChunk[]): CfcPrivateHost => ({
    protocol: 'dsh-world-cfc-private-v1',
    finalOnly: true,
    supports: () => true,
    async resolveModelInfo() {
      return {
        id: 'test-model',
        name: 'test',
        defaultMaxTokens: 4096,
        reasoning: {
          efforts: [
            { id: 'minimal', name: 'Minimal' },
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
          ],
        },
      } as never;
    },
    async *dispatch() {
      for (const c of chunks) yield c;
    },
  });
  const baseReq: GenerateOptions = {
    provider: 'test', model: 'test',
    messages: [{ role: 'user', content: text('hi') }],
    signal: new AbortController().signal,
  };
  const bigResult = await privateJson(
    fakeHost([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: bigJson },
      { type: 'block-end', index: 0, block: { type: 'text', text: bigJson } },
      { type: 'usage', usage: { inputTokens: 100, outputTokens: 200 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    baseReq, 'inst', {}, () => true,
    u => spentCalls.push({ inputTokens: u.inputTokens, outputTokens: u.outputTokens }),
  ) as { payload: string };
  assert.equal(bigResult.payload.length, 34_000);
  assert.equal(spentCalls.length, 1);

  await assert.rejects(() => privateJson(
    fakeHost([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '[1,2,3]' },
      { type: 'block-end', index: 0, block: { type: 'text', text: '[1,2,3]' } },
      { type: 'usage', usage: { inputTokens: 11, outputTokens: 22 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    baseReq, 'inst', {}, () => true,
    u => spentCalls.push({ inputTokens: u.inputTokens, outputTokens: u.outputTokens }),
  ), /object/);
  assert.equal(spentCalls.length, 2);
  assert.deepEqual(spentCalls[1], { inputTokens: 11, outputTokens: 22 });

  const leastControls = await resolvePrivateCallControls(fakeHost([]), 'test', 'test', { preset: 'least' });
  assert.equal(leastControls.reasoningEffort, 'minimal');
  assert.equal(leastControls.maxTokens, 4096);
  const lowControls = await resolvePrivateCallControls(fakeHost([]), 'test', 'test', { preset: 'low' });
  assert.equal(lowControls.reasoningEffort, 'low');

  const faults: string[] = [];
  const leaked = JSON.stringify({ reply: '嗨，其实我心里秘密独白被复制进来了', innerVoice: '其实我心里秘密独白被复制进来了', expectsReply: false });
  const leakHost = fakeHost([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: leaked },
    { type: 'block-end', index: 0, block: { type: 'text', text: leaked } },
    { type: 'usage', usage: { inputTokens: 50, outputTokens: 60 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]);
  const agentReq = markAgentLoopRequest({ ...baseReq });
  const outChunks: StreamChunk[] = [];
  for await (const c of streamCfcPrivateOutput(
    agentReq,
    async function* () { throw new Error('must not fallback'); },
    leakHost,
    () => ({ signal: new AbortController().signal, current: () => true, onRole() {} }),
    code => faults.push(code),
  )) outChunks.push(c);
  assert.deepEqual(faults, ['output']);
  assert.ok(outChunks.some(c => c.type === 'usage'));
  assert.ok(outChunks.some(c => c.type === 'finish' && c.reason.kind === 'error'));
});

test('lifecycle clamps NTP clock rollbacks without throwing and persists lastReflectionAt for policy', () => {
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { loadHead: false, timeZone: 'Asia/Shanghai' });
  let nowIso = '2026-12-17T12:00:00+08:00';
  let saved: unknown;
  const lcFaults: unknown[] = [];
  const lc = createWorldClock({
    worldId: 'fish',
    engine, weightsId,
    now: () => nowIso,
    alarm: () => ({}),
    load: () => saved as never,
    save: next => { saved = structuredClone(next); },
    timers: { set: () => 1, clear() {} },
    claim: () => false,
    fault(err) { lcFaults.push(err); },
    policy: { enabled: true, reflectionMinCooldownMinutes: 30, reflectionRecoveryMinutes: 45 },
    policyState: () => ({ unansweredProactiveCount: 0 }),
    tickMs: 60_000,
  });
  const owner = lc.start();
  lc.event(owner, { type: 'partner_reply', ts: nowIso, pulse_v: 0.3, pulse_a: 0.2 });
  // Simulate NTP clock jumping backwards by 10 minutes.
  nowIso = '2026-12-17T11:50:00+08:00';
  const sampled = lc.sample();
  assert.equal(sampled.ts, '2026-12-17T12:00:00+08:00', 'backward clock must clamp to anchor timestamp');
  assert.ok(lcFaults.length >= 1, 'clock rollback reports diagnostic fault without crashing');
  assert.equal(lc.partnerArrived(owner, false), true);
  lc.stop();
});

test('AffectPolicy enforces reflection cooldown and unanswered decay', () => {
  const policy: AffectPolicyConfig = {
    enabled: true,
    reflectionMinCooldownMinutes: 30,
    reflectionRecoveryMinutes: 45,
    unansweredDecay: 0.72,
    maxUnanswered: 3,
  };
  const raw = { expression_urge: 0.8, reflection_urge: 0.9 };
  const duringCooldown = applyAffectPolicy(
    raw,
    { lastReflectionAt: '2026-12-17T12:00:00+08:00', unansweredProactiveCount: 1 },
    policy,
    Date.parse('2026-12-17T12:20:00+08:00'),
  );
  assert.equal(duringCooldown.reflection_urge, 0);
  assert.ok(Math.abs(duringCooldown.expression_urge - 0.8 * 0.72) < 1e-6);

  const capped = applyAffectPolicy(raw, { unansweredProactiveCount: 3 }, policy, Date.parse('2026-12-17T12:20:00+08:00'));
  assert.equal(capped.expression_urge, 0);

  const recovered = applyAffectPolicy(
    raw,
    { lastReflectionAt: '2026-12-17T12:00:00+08:00', unansweredProactiveCount: 0 },
    policy,
    Date.parse('2026-12-17T13:15:00+08:00'),
  );
  assert.ok(recovered.reflection_urge > 0.5 && recovered.reflection_urge < 0.9);
});

test('dream accepts expression feedback, quarantines poisoned items after 3 rejections, and verifies engineWeightsId', async () => {
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { loadHead: false, timeZone: 'Asia/Shanghai' });
  engine.onEvent({ type: 'partner_reply', ts: '2026-12-17T10:00:00+08:00', pulse_v: 0.3, pulse_a: 0.2 });
  const anchor = engine.dumpState();
  let state: DreamState | undefined;
  let trainCalls = 0;
  const dream = createCfcDream({
    worldId: 'fish',
    engineWeightsId: weightsId,
    load: () => state,
    save: next => { state = structuredClone(next); },
    idle: () => true,
    fault: () => {},
    train: async () => { trainCalls++; return null; },
  });
  const ev: DreamEvidence = {
    worldId: 'fish', conversationId: 'home', deliveryId: 'd-expr',
    status: 'delivered', action: 'expression',
    deliveredAt: '2026-12-17T10:05:00+08:00',
    origin: { ts: '2026-12-17T10:04:00+08:00', anchor },
  };
  assert.equal(dream.recordFeedback({
    worldId: 'fish', conversationId: 'home', deliveryId: 'd-expr',
    source: 'partner', outcome: 'welcomed', at: '2026-12-17T10:06:00+08:00',
  }, ev), true);

  const ac = new AbortController();
  assert.equal(await dream.tick(ac.signal, '2026-12-18T03:00:00+08:00', true, '2026-12-18'), 'rejected');
  assert.equal(state?.pending[0]?.failures, 1);
  assert.equal(await dream.tick(ac.signal, '2026-12-19T03:00:00+08:00', true, '2026-12-19'), 'rejected');
  assert.equal(state?.pending[0]?.failures, 2);
  assert.equal(await dream.tick(ac.signal, '2026-12-20T03:00:00+08:00', true, '2026-12-20'), 'rejected');
  assert.equal(trainCalls, 3);
  assert.equal(state?.pending.length, 0, 'item failing 3 times must be quarantined');
  assert.equal(state?.quarantined?.length, 1);
});

test('embedding keeps warm worker alive across single-request abort and shares pooled workers across worlds', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-embed-pool-'));
  t.after(() => {
    closeAllSharedQwenEmbeddings();
    rmSync(dir, { recursive: true, force: true });
  });
  const fakeScript = join(dir, 'fake_worker.py');
  writeFileSync(fakeScript, [
    'import json, math, os, sys, time',
    'pid = os.getpid()',
    'x = float((pid % 900) + 50) / 1000.0',
    'y = math.sqrt(max(0.0, 1.0 - x * x))',
    'for line in sys.stdin:',
    '  req = json.loads(line)',
    '  if "slow" in req.get("prefix", "") + req.get("suffix", "") + req.get("previous", ""):',
    '    time.sleep(0.15)',
    '  vec = [x, y] + [0.0] * 126',
    '  sys.stdout.write(json.dumps({"id": req.get("id"), "vector": vec}) + "\\n")',
    '  sys.stdout.flush()',
  ].join('\n'));

  const emb = createQwenEmbedding({ modelPath: dir, workerPath: fakeScript, pythonPath: process.platform === 'win32' ? 'python' : 'python3', coldStartTimeoutMs: 5000, timeoutMs: 5000 });
  t.after(() => emb.close());
  const fmt = (_p: string, c: string) => c;
  const v1 = await emb.embedPair('', 'fast1', fmt);
  const abortCtrl = new AbortController();
  const slowPromise = emb.embedPair('', 'slow', fmt, abortCtrl.signal);
  setTimeout(() => abortCtrl.abort(), 30);
  await assert.rejects(slowPromise, /cancelled|abort/i);
  const v2 = await emb.embedPair('', 'fast2', fmt);
  assert.equal(v2[0], v1[0], 'warm worker PID must stay identical after single-request abort');

  const h1 = acquireSharedQwenEmbedding({ modelPath: dir, workerPath: fakeScript, pythonPath: process.platform === 'win32' ? 'python' : 'python3' });
  const h2 = acquireSharedQwenEmbedding({ modelPath: dir, workerPath: fakeScript, pythonPath: process.platform === 'win32' ? 'python' : 'python3' });
  const p1 = await h1.embedPair('', 'a', fmt);
  const p2 = await h2.embedPair('', 'b', fmt);
  assert.equal(p1[0], p2[0], 'shared pool must reuse the same worker across worlds');
  h1.close();
  const p3 = await h2.embedPair('', 'c', fmt);
  assert.equal(p3[0], p1[0], 'closing first handle must keep shared worker alive for second handle');
  h2.close();
});

test('qq-native persists durable cfcSend proofs across restarts', async t => {
  const { ctx, root } = await hostFixture(t, () => textResponse('unused'));
  const sent: Array<{ to: string; text: string }> = [];
  const makeTransport = (_opts: QqTransportOptions): QqTransport => ({
    async start() {},
    async stop() {},
    getState: () => 'online',
    async sendGroup() { return { messageId: 'g1' }; },
    async sendPrivate(userId: string, body: string) { sent.push({ to: userId, text: body }); return { messageId: 'm42' }; },
  });
  const cfg = (): QqNativeConfig => ({
    enabled: true, wsUrl: 'ws://127.0.0.1:1', accessToken: '',
    allowPrivate: ['3475994805'], ownerQQ: '3475994805', allowGroups: [],
    autoReply: true, contextMessages: 3, batchQuietMs: 0, mutedUntil: '',
    forwardOwn: true, aliases: {}, bindHomeSession: 'none',
    groupTrigger: 'mention', groupTriggers: {}, groupKeywords: [],
  });
  const quiet = { info() {}, warn() {}, error() {} };
  const stateFile = join(root, 'qq-native.json');
  const mod1 = createQqNativeModule({
    ctx, stateFile, roomDir: root, config: cfg,
    logger: quiet, transport: makeTransport,
    home: async () => assert.fail('unused'),
  });
  await mod1.start();
  const res = await mod1.cfcSend({ target: '3475994805', transportId: 'cfc-tx-1', bodyDigest: 'hash1' }, '想你了', new AbortController().signal);
  assert.equal(res, 'sent');
  assert.equal(sent.length, 1);
  assert.equal(mod1.cfcProof('cfc-tx-1', '3475994805'), 'sent');
  await mod1.stop();

  const mod2 = createQqNativeModule({
    ctx, stateFile, roomDir: root, config: cfg,
    logger: quiet, transport: makeTransport,
    home: async () => assert.fail('unused'),
  });
  assert.equal(mod2.cfcProof('cfc-tx-1', '3475994805'), 'sent');
  assert.equal(mod2.cfcProof('cfc-tx-1', 'wrong-target'), undefined);
});

test('priceUsage distinguishes DeepSeek, zero-cost local providers, and unknownPrice external models', () => {
  const at = new Date('2026-12-17T04:00:00.000Z');
  const ds = priceUsage('deepseek', 'deepseek-v4-flash', { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0 }, at);
  assert.equal(ds.unknownPrice, false);
  assert.ok(ds.yuan > 0);

  const local = priceUsage('ollama', 'qwen3:8b', { inputTokens: 100_000, outputTokens: 20_000 }, at);
  assert.equal(local.yuan, 0);
  assert.equal(local.unknownPrice, false);

  const ext = priceUsage('anthropic', 'claude-sonnet-4', { inputTokens: 100_000, outputTokens: 20_000, cacheWriteTokens: 5_000 }, at);
  assert.equal(ext.unknownPrice, true);
  assert.equal(ext.tokens.write, 5_000);
});

test('CoreConfigSchema preserves omitted cfc overrides so console toggle activates full features and namespaced routes persist', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-schema-pr1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const validated = await CoreConfigSchema['~standard'].validate({ cfc: { experimental: true } });
  assert.ok(!('issues' in validated) || !validated.issues, 'CoreConfigSchema must accept minimal cfc.experimental=true');
  const parsed = (validated as { value: { cfc?: Record<string, unknown> } }).value;
  assert.equal(parsed.cfc?.experimental, true);
  assert.equal(parsed.cfc?.observeOnly, undefined, 'omitted observeOnly must stay undefined (not coerced to true)');
  assert.equal(parsed.cfc?.innerVoice, undefined, 'omitted innerVoice must stay undefined (not coerced to false)');
  assert.equal(parsed.cfc?.proactive, undefined, 'omitted proactive must stay undefined (not coerced to false)');

  const power = createWorldSwitch(dir, 'workspace', '09:00', { cfc: parsed.cfc as never });
  const fakeInstaller = {
    snapshot: () => ({ status: 'ready' as const, sharedDir: dir, source: 'shared' as const, modelPath: join(dir, 'm'), pythonPath: 'py' }),
    recheck: async () => fakeInstaller.snapshot(),
    install: async () => fakeInstaller.snapshot(),
    uninstall: async () => fakeInstaller.snapshot(),
    cancel: () => {},
    subscribe: () => () => {},
    dispose: () => {},
  };
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true,
    experimental: true,
    legacyConfig: parsed.cfc as never,
    llm: Object.create(LlmRuntime.prototype), power, installer: fakeInstaller, faults: new Faults(),
    homeRoute: () => ({ provider: 'openrouter', model: 'openai/gpt-5' }),
    alarm: () => ({}),
  });
  t.after(() => ctrl.dispose());
  assert.equal(ctrl.toggle({ enabled: true, audited: true }, true), undefined);
  assert.equal(ctrl.snapshot(true).running, true);
  assert.equal(ctrl.hostActive(), true);
  assert.equal(ctrl.features().proactive, true, 'console toggle after CoreConfigSchema validation must enable proactive');
  assert.equal(ctrl.features().dream, true, 'console toggle after CoreConfigSchema validation must enable dream');

  // Reload world.json and verify namespaced model route `openrouter/openai/gpt-5` persists!
  const reloaded = createWorldSwitch(dir);
  assert.equal(reloaded.isCfcRouteAudited('openrouter', 'openai/gpt-5'), true);
});

test('delivery recover() quarantines crashed dispatching entries so pending() unblocks and timeout expires them', () => {
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { loadHead: false, timeZone: 'Asia/Shanghai' });
  let clockIso = '2026-12-17T10:00:00+08:00';
  let stored: CfcDeliveryState | undefined;
  const makeLedger = () => createCfcDeliveryLedger({
    worldId: 'fish', weightsId, now: () => clockIso,
    load: () => stored, save: next => { stored = structuredClone(next); },
    unknownAckTimeoutMs: 60_000,
    canWake: () => true, authorizeClue: () => true, authorizeExpression: () => true, authorizeRoute: () => true,
  });
  const ac = new AbortController();
  const ledger1 = makeLedger();
  const commit = (ev: Parameters<typeof engine.onEvent>[0]) => {
    engine.onEvent(ev);
    ledger1.saveCheckpoint({ worldId: 'fish', weightsId, anchor: engine.dumpState() });
    return true;
  };
  ledger1.recordObservation(ac.signal, clockIso, () => commit({ type: 'self_emotional_hook', ts: clockIso, pulse_v: 0.4, pulse_a: 0.4 }));
  const origin = { ...engine.probe('2026-12-17T10:30:00+08:00'), ts: '2026-12-17T10:30:00+08:00', action: 'followup' as const };
  const attempt = ledger1.claim(origin, { homeSessionId: 'home', conversationId: 'home', turnId: 't-crash' }, ac.signal)!;
  ledger1.prepare({ ...attempt, kind: 'followup', origin }, { visible: '在吗', expectsReply: true, pulse: { pulse_v: 0.1, pulse_a: 0.1 } }, attempt.id);
  ledger1.beginDispatch(attempt.id, { channel: 'qq', target: 'u1', transportId: 'tx-crash', bodyDigest: 'd' }, ac.signal);
  // Process crashes right here while entry phase === 'dispatching'.

  const ledger2 = makeLedger();
  const awaiting = ledger2.recover();
  assert.equal(awaiting.length, 1);
  assert.equal(ledger2.pending(), false, 'crash recovery must leave observations unblocked');
  assert.equal(ledger2.quarantinedCount(), 1, 'recovered dispatching entry is tracked for expiry/manual archival');
  clockIso = '2026-12-17T10:35:00+08:00';
  assert.equal(ledger2.expireQuarantined(), 1, 'unproved recovered dispatching entry must expire as expired_unknown after timeout');
  assert.equal(ledger2.pending(), false, 'expired recovery entry must unblock pending()');
  assert.equal(stored?.terminal.find(item => item.id === attempt.id)?.status, 'expired_unknown');
});

test('installer clears inflight cleanly after queued install short-circuits on ready so later recheck() runs', async t => {
  const sharedDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-inst-queue-'));
  t.after(() => rmSync(sharedDir, { recursive: true, force: true }));
  let verifyCalls = 0;
  const inst = createCfcInstaller({
    sharedDir,
    verifyReady: async () => {
      verifyCalls++;
      await new Promise(r => setTimeout(r, 20));
      return { ready: true as const, modelPath: join(sharedDir, 'm'), pythonPath: 'py', weightsDir: join(sharedDir, 'w'), source: 'shared' as const };
    },
  });
  t.after(() => inst.dispose());
  const p1 = inst.recheck();
  const p2 = inst.install(); // Queued behind recheck(), short-circuits on state.status === 'ready'.
  await Promise.all([p1, p2]);
  assert.equal(verifyCalls, 1);
  await inst.recheck();
  assert.equal(verifyCalls, 2, 'subsequent recheck() must NOT return stale resolved inflight promise');
});

test('privateJson records usage even when cancellation races with the final usage chunk', async () => {
  let active = true;
  const spent: Array<{ inputTokens: number; outputTokens: number }> = [];
  const host: CfcPrivateHost = {
    protocol: 'dsh-world-cfc-private-v1',
    finalOnly: true,
    supports: () => true,
    async *dispatch() {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: '{"a":1}' };
      active = false; // Cancel right as usage arrives
      yield { type: 'usage', usage: { inputTokens: 21, outputTokens: 9 } };
    },
  };
  await assert.rejects(() => privateJson(
    host,
    { provider: 'test', model: 'test', messages: [{ role: 'user', content: text('hi') }], signal: new AbortController().signal },
    'inst', {}, () => active,
    u => spent.push({ inputTokens: u.inputTokens, outputTokens: u.outputTokens }),
  ), /Expired/);
  assert.deepEqual(spent, [{ inputTokens: 21, outputTokens: 9 }]);
});

test('lossless weightsId migration preserves non-empty Dream active version and snapshots', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-mig-dream-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const { dreamVersion } = await import('dsh-world-core/internal/cfc/dreamTrainer');
  const { engine: weights } = loadEngineWeights();
  const aBias = weights.weights['affect_head.3.bias'] as number[];
  const uBias = weights.weights['urge_head.3.bias'] as number[];
  const validDreamVer = dreamVersion(
    [aBias[0]! + 0.01, aBias[1]!, uBias[0]! + 0.01, uBias[1]!],
    OFFICIAL_V4_ENGINE_SHA256,
  );
  const prevDreamVer = dreamVersion(
    [aBias[0]! - 0.01, aBias[1]!, uBias[0]!, uBias[1]! - 0.01],
    OFFICIAL_V4_ENGINE_SHA256,
  );
  const seed = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
  seed.onEvent({ type: 'partner_reply', ts: '2026-12-17T10:00:00+08:00', pulse_v: 0.4, pulse_a: 0.2 });
  mkdirSync(join(worldDir, 'cfc'), { recursive: true });
  const statePath = join(worldDir, 'cfc', 'state.json');
  writeFileSync(statePath, JSON.stringify({
    version: 1, worldId: 'fish', weightsId: OFFICIAL_V4_LEGACY_COMBINED_SHA256, revision: 3,
    checkpoint: { worldId: 'fish', weightsId: OFFICIAL_V4_LEGACY_COMBINED_SHA256, anchor: seed.dumpState() },
    pending: [], terminal: [], deliveredClues: [],
    dream: { active: validDreamVer, snapshots: [null, prevDreamVer], pending: [], seen: [] },
  }));
  const cfc = createWorldCfc({
    worldId: 'fish', worldDir, timeZone: 'Asia/Shanghai', observeOnly: false, moodPrompt: true,
    now: () => new Date('2026-12-17T02:10:00.000Z'), alarm: () => ({}),
    dreamIdle: () => true,
    fault: slot => assert.fail(`unexpected fault: ${slot}`),
  });
  assert.ok(cfc.start());
  cfc.stop();
  const migrated = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(migrated.weightsId, OFFICIAL_V4_ENGINE_SHA256);
  assert.equal(migrated.dream?.active?.id, validDreamVer.id, 'valid Dream active version must survive lossless weightsId migration');
  assert.equal(migrated.dream?.snapshots?.[0], null);
  assert.equal(migrated.dream?.snapshots?.[1]?.id, prevDreamVer.id, 'non-null Dream snapshot version must survive lossless weightsId migration');
  assert.deepEqual(migrated.dream?.snapshots?.[1]?.biases, prevDreamVer.biases);
});

test('legacy privateRoute consent never transfers to a different homeRoute on enable or disable', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-route-transfer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacyCfg = {
    experimental: true,
    enabled: false,
    privateRoute: { provider: 'old', model: 'A', audited: true, finalOnly: true },
  };
  const power = createWorldSwitch(dir, undefined, undefined, { cfc: legacyCfg });
  const fakeInstaller = {
    snapshot: () => ({ status: 'ready' as const, sharedDir: dir, source: 'shared' as const, modelPath: join(dir, 'm'), pythonPath: 'py' }),
    recheck: async () => fakeInstaller.snapshot(),
    install: async () => fakeInstaller.snapshot(),
    uninstall: async () => fakeInstaller.snapshot(),
    cancel: () => {},
    subscribe: () => () => {},
    dispose: () => {},
  };
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true,
    experimental: true,
    legacyConfig: legacyCfg,
    llm: Object.create(LlmRuntime.prototype), power, installer: fakeInstaller, faults: new Faults(),
    homeRoute: () => ({ provider: 'new', model: 'B' }),
    alarm: () => ({}),
  });
  t.after(() => ctrl.dispose());

  // Snapshot for disabled legacy config must display the console target route (new/B) as unaudited, never old/A audited=true.
  const initialSnap = ctrl.snapshot(true);
  assert.deepEqual(initialSnap.route, { provider: 'new', model: 'B' });
  assert.equal(initialSnap.audited, false);
  assert.equal(initialSnap.routeAudited, false);

  // Stale UI sending old/A must be rejected without authorizing new/B.
  assert.match(ctrl.toggle({ enabled: true, audited: true, routes: ['old/A'] }, true) ?? '', /new\/B/);
  assert.equal(power.isCfcRouteAudited('new', 'B'), false);
  assert.equal(power.cfcSettings().enabled, false);

  // Programmatic toggle without explicit routes must also refuse silent transfer from old/A to new/B.
  assert.match(ctrl.toggle({ enabled: true, audited: true }, true) ?? '', /new\/B/);
  assert.equal(power.isCfcRouteAudited('new', 'B'), false);

  // Disabling (even if caller passes audited: true) must NEVER authorize new/B,
  // and even AFTER disabling (configuredOverride=true), omitting routes must STILL refuse silent migration to new/B!
  assert.equal(ctrl.toggle({ enabled: false, audited: true }, true), undefined);
  assert.equal(power.isCfcRouteAudited('new', 'B'), false);
  assert.match(ctrl.toggle({ enabled: true, audited: true }, true) ?? '', /new\/B/);
  assert.equal(power.isCfcRouteAudited('new', 'B'), false);

  // Explicit confirmation of new/B succeeds and authorizes new/B.
  assert.equal(ctrl.toggle({ enabled: true, audited: true, routes: ['new/B'] }, true), undefined);
  assert.equal(power.isCfcRouteAudited('new', 'B'), true);
  assert.equal(ctrl.snapshot(true).enabled, true);
  assert.equal(ctrl.snapshot(true).routeAudited, true);
});
