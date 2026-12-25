import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAssistantMessage, createUserMessage, LlmRuntime, markAgentLoopRequest, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createCfcDeliveryLedger, type CfcDeliveryState } from 'dsh-world-core/internal/cfc/delivery';
import { createCfcDream, type DreamEvidence, type DreamState } from 'dsh-world-core/internal/cfc/dream';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { createWorldClock } from 'dsh-world-core/internal/cfc/lifecycle';
import {
  CFC_PRIVATE_SESSION_ID,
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
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createInlineAffectScorer } from 'dsh-world-core/internal/cfc/inlineScorer';
import { channelOutgoingMessage } from 'dsh-world-core/internal/channelDelivery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, textResponse } from './hostFixture.ts';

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

test('lossless weightsId migration preserves hidden state h and waitingSince from legacy combined v4.1 hash', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-migrate-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const v41Dir = [join('..', 'va-cfc', 'v4_1', 'weights'), join('..', 'VA-CFC', 'v4_1', 'weights')]
    .find(d => existsSync(join(d, 'va_cfc_v4_weights.json')));
  if (!v41Dir) return;
  const { engine: weights, engineWeightsId } = loadEngineWeights(v41Dir);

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
    worldId: 'fish', worldDir, weightsDir: v41Dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: true,
    now: () => new Date('2026-12-17T02:10:00.000Z'), // 10:10+08:00
    alarm: () => ({}),
    fault: code => faults.push(code),
  });
  assert.ok(cfc.start());
  cfc.stop();

  const migrated = JSON.parse(readFileSync(statePath, 'utf8')) as CfcDeliveryState;
  assert.equal(migrated.weightsId, engineWeightsId);
  assert.equal(migrated.checkpoint?.weightsId, engineWeightsId);
  assert.deepEqual(migrated.checkpoint?.anchor.h, savedAnchor.h, 'hidden state h must survive weightsId split migration');
  assert.equal(migrated.waitingSince, '2026-12-17T10:00:00+08:00');
  assert.equal(migrated.revision, 7);
  assert.deepEqual(faults, []);
});

test('delivery unknown quarantining keeps observations flowing, blocks duplicate claims, and expires as expired_unknown', () => {
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { timeZone: 'Asia/Shanghai' });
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

test('lifecycle clamps NTP clock rollbacks without throwing', () => {
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { timeZone: 'Asia/Shanghai' });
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

test('dream accepts expression feedback, quarantines poisoned items after 3 rejections, and verifies engineWeightsId', async () => {
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { timeZone: 'Asia/Shanghai' });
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
  const { engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { timeZone: 'Asia/Shanghai' });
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
    verifyWeights: async () => {
      verifyCalls++;
      await new Promise(r => setTimeout(r, 20));
      return { ready: true as const, weightsDir: join(sharedDir, 'w'), source: 'shared' as const };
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

test('privateJson supplies a fallback sessionId when omitted and preserves an explicit one', async () => {
  const seen: Array<string | undefined> = [];
  const host: CfcPrivateHost = {
    protocol: 'dsh-world-cfc-private-v1',
    finalOnly: true,
    supports: () => true,
    async *dispatch(request) {
      seen.push(request.sessionId);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: '{"ok":true}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  await privateJson(
    host,
    { provider: 'opencode-go', model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: text('hi') }], signal: new AbortController().signal },
    'inst', {}, () => true, () => {},
  );
  await privateJson(
    host,
    { provider: 'opencode-go', model: 'deepseek-v4.1-flash', sessionId: SessionId('home-123'), messages: [{ role: 'user', content: text('hi') }], signal: new AbortController().signal },
    'inst', {}, () => true, () => {},
  );
  assert.deepEqual(seen, [CFC_PRIVATE_SESSION_ID, 'home-123']);
});

test('lossless weightsId migration preserves non-empty Dream active version and snapshots', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-mig-dream-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const v41Dir = [join('..', 'va-cfc', 'v4_1', 'weights'), join('..', 'VA-CFC', 'v4_1', 'weights')]
    .find(d => existsSync(join(d, 'va_cfc_v4_weights.json')));
  if (!v41Dir) return;
  const { dreamVersion } = await import('dsh-world-core/internal/cfc/dreamTrainer');
  const { engine: weights, engineWeightsId } = loadEngineWeights(v41Dir);
  const aBias = weights.weights['affect_head.3.bias'] as number[];
  const uBias = weights.weights['urge_head.3.bias'] as number[];
  const validDreamVer = dreamVersion(
    [aBias[0]! + 0.01, aBias[1]!, uBias[0]! + 0.01, uBias[1]!],
    engineWeightsId,
  );
  const prevDreamVer = dreamVersion(
    [aBias[0]! - 0.01, aBias[1]!, uBias[0]!, uBias[1]! - 0.01],
    engineWeightsId,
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
    worldId: 'fish', worldDir, weightsDir: v41Dir, timeZone: 'Asia/Shanghai', observeOnly: false, moodPrompt: true,
    now: () => new Date('2026-12-17T02:10:00.000Z'), alarm: () => ({}),
    dreamIdle: () => true,
    fault: slot => assert.fail(`unexpected fault: ${slot}`),
  });
  assert.ok(cfc.start());
  cfc.stop();
  const migrated = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(migrated.weightsId, engineWeightsId);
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

test('CfC proactive trigger runs as a normal tool-enabled turn, settles sent before observeOutput, and cancels on partner input', async t => {
  const seenToolNames: string[][] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => {
    seenToolNames.push((request.tools ?? []).map(tool => tool.name));
    return textResponse('我想起来一件事，去 QQ 跟你说。');
  });
  const config = { worldId: 'fish', agentPreset: 'test', timeZone: 'UTC', archiveScope: 'home' as const };
  const store = createArchiveStore({ ...config, root });
  cleanup.push(() => store.close());
  const { agent: home } = await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: config.agentPreset, cwd: root },
    agentOptions: { provider: 'test', model: 'test' },
  });
  home.ctx.tools.register(defineTool({ name: 'qq_send', description: 'send', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'ok' }));
  const events: string[] = [];
  const host: CfcPrivateHost = {
    protocol: 'dsh-world-cfc-private-v1',
    supports: () => true,
    async *dispatch() {},
  };
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: '我' } },
    isHome: id => id === home.id,
    archiveSession: id => id === home.id,
    cfcHost: host,
    cfcHostActive: () => true,
    cfc: {
      startTrigger: id => { events.push(`start:${id}`); return true; },
      settleTrigger: (id, outcome) => { events.push(`settle:${id}:${outcome}`); },
      cancelTrigger: id => { events.push(`cancel:${id}`); },
      observeOutput: input => { events.push(`observe:${input.kind}:${Boolean(input.replyText)}`); return true; },
    },
  });
  cleanup.push(() => runtime.stop());
  await runtime.start();
  home.followup(createUserMessage({
    source: { kind: 'dsh-world-cfc-trigger', worldId: 'fish', sessionId: home.id, triggerId: 'trig-ok' },
    content: text('此刻想找对方说句话。'),
  }));
  await home.whenIdle();
  assert.deepEqual(events, ['start:trig-ok', 'settle:trig-ok:sent', 'observe:alarm:true']);
  assert.deepEqual(seenToolNames, [['qq_send']]);

  events.length = 0;
  home.inject(createUserMessage({
    source: { kind: 'dsh-world-cfc-trigger', worldId: 'fish', sessionId: home.id, triggerId: 'trig-race' },
    content: text('另一条主动念头。'),
  }));
  home.followup(createUserMessage({
    source: { kind: 'user' },
    content: text('我刚回来'),
  }));
  await home.whenIdle();
  assert.equal(events.includes('cancel:trig-race'), true);
  assert.equal(events.includes('settle:trig-race:sent'), false);
});

test('CfC proactive turn that only speaks via channel-outgoing still settles sent and runs observeOutput', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request): AsyncIterable<StreamChunk> {
    const called = request.messages.some(m => m.role === 'tool');
    if (!called) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: ToolCallId('tc-1'), name: 'qq_send', argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('tc-1'), name: 'qq_send', arguments: '{}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const config = { worldId: 'fish', agentPreset: 'test', timeZone: 'UTC', archiveScope: 'home' as const };
  const store = createArchiveStore({ ...config, root });
  cleanup.push(() => store.close());
  const { agent: home } = await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: config.agentPreset, cwd: root },
    agentOptions: { provider: 'test', model: 'test' },
  });
  home.ctx.tools.register(defineTool({
    name: 'qq_send', description: 'send', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (_args, context) => {
      context.deferContext(channelOutgoingMessage({
        worldId: 'fish',
        identity: { channel: 'qq', accountId: 'bot', conversationId: '100', conversationType: 'private', speakerId: 'qq:100' },
        messages: [{ type: 'text', text: '刚想起一件事，在 QQ 告诉你。' }],
        delivery: { status: 'sent', confirmed: 1, total: 1 },
        note: 'QQ 已发送',
      }));
      return 'ok';
    },
  }));
  const events: string[] = [];
  const host: CfcPrivateHost = { protocol: 'dsh-world-cfc-private-v1', supports: () => true, async *dispatch() {} };
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: '我' } },
    isHome: id => id === home.id,
    archiveSession: id => id === home.id,
    cfcHost: host,
    cfcHostActive: () => true,
    cfc: {
      startTrigger: id => { events.push(`start:${id}`); return true; },
      settleTrigger: (id, outcome) => { events.push(`settle:${id}:${outcome}`); },
      observeOutput: input => { events.push(`observe:${input.kind}:${input.replyText}`); return true; },
    },
  });
  cleanup.push(() => runtime.stop());
  await runtime.start();
  home.followup(createUserMessage({
    source: { kind: 'dsh-world-cfc-trigger', worldId: 'fish', sessionId: home.id, triggerId: 'trig-qq' },
    content: text('想跟对方说句话。'),
  }));
  await home.whenIdle();
  assert.deepEqual(events, ['start:trig-qq', 'settle:trig-qq:sent', 'observe:alarm:刚想起一件事，在 QQ 告诉你。']);
});

test('createWorldCfc settleTrigger clears pending on silent, handles post-send allow=false race, and records Dream experiences', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-settle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const weightsDir = join(dir, 'weights');
  mkdirSync(weightsDir, { recursive: true });
  const zeros = (r: number, c: number) => Array.from({ length: r }, () => new Array(c).fill(0));
  const ones = (n: number) => new Array(n).fill(1);
  const vec = (n: number, v = 0) => new Array(n).fill(v);
  // Minimal valid v4.2 weight fixture (hidden_dim=2, backbone_units=2) with high reply_expectation & expression_urge.
  writeFileSync(join(weightsDir, 'va_cfc_v4_weights.json'), JSON.stringify({
    version: 'v4.2-test',
    input_dim: 12,
    hidden_dim: 2,
    backbone_units: 2,
    thr_expression: 0.45,
    thr_reflection: 0.95,
    sleep_window_local: ['00:00', '07:00'],
    weights: {
      'cell.backbone.0.weight': zeros(2, 14),
      'cell.backbone.0.bias': vec(2, 0),
      'cell.backbone.1.weight': ones(2),
      'cell.backbone.1.bias': vec(2, 0),
      'cell.ff1.weight': zeros(2, 2),
      'cell.ff1.bias': vec(2, 0),
      'cell.ff2.weight': zeros(2, 2),
      'cell.ff2.bias': vec(2, 0),
      'cell.time_a.weight': zeros(2, 2),
      'cell.time_a.bias': vec(2, 0),
      'cell.time_b.weight': zeros(2, 2),
      'cell.time_b.bias': vec(2, 0),
      'affect_head.0.weight': zeros(2, 2),
      'affect_head.0.bias': vec(2, 0),
      'affect_head.1.weight': ones(2),
      'affect_head.1.bias': vec(2, 0),
      'affect_head.3.weight': zeros(2, 2),
      'affect_head.3.bias': [0, 0],
      'expect_head.0.weight': zeros(2, 2),
      'expect_head.0.bias': vec(2, 0),
      'expect_head.1.weight': ones(2),
      'expect_head.1.bias': vec(2, 0),
      'expect_head.3.weight': zeros(1, 2),
      'expect_head.3.bias': [2.0],
      'urge_head.0.weight': zeros(2, 8),
      'urge_head.0.bias': vec(2, 0),
      'urge_head.1.weight': ones(2),
      'urge_head.1.bias': vec(2, 0),
      'urge_head.3.weight': zeros(2, 2),
      'urge_head.3.bias': [2.0, -3.0],
    },
  }));
  let clockMs = Date.parse('2026-12-25T10:00:00+08:00');
  let allowWake = true;
  const enqueued: string[] = [];
  const cfc = createWorldCfc({
    worldId: 'w', worldDir: dir, weightsDir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: true,
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date(clockMs),
    alarm: () => ({ running: false }),
    dreamIdle: () => true,
    proactive: () => ({
      homeSessionId: 'home',
      allow: () => allowWake,
      enqueue: id => { enqueued.push(id); return true; },
    }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });
  const owner = cfc.start();
  assert.ok(owner);
  t.after(() => cfc.stop());

  const nextEnqueued = async (): Promise<string> => {
    for (let i = 0; i < 60 && enqueued.length === 0; i++) await new Promise(r => setTimeout(r, 30));
    assert.equal(enqueued.length, 1);
    return enqueued.shift()!;
  };

  // 1. Seed a hook and wait for proactive trigger -> settle as SILENT must clear pending & record proactive-silent.
  assert.equal(cfc.event(owner, { ts: '2026-12-25T10:00:00+08:00', type: 'self_emotional_hook', expect_reply: 0.8 }), true);
  clockMs = Date.parse('2026-12-25T10:30:00+08:00');
  const trig1 = await nextEnqueued();
  assert.equal(cfc.startTrigger(trig1), true);
  cfc.settleTrigger(trig1, 'silent');
  const state1 = JSON.parse(readFileSync(join(dir, 'cfc', 'state.json'), 'utf8'));
  assert.equal(state1.pending.length, 0, 'silent settle must never wedge ledger.pending');
  assert.equal(state1.terminal.at(-1)?.status, 'silent');
  assert.ok(state1.dream?.experiences?.some((e: { source: string; target: { expression?: number; expect?: number } }) =>
    e.source === 'proactive-silent' && e.target.expression === 0.14 && e.target.expect === 0.15));

  // 2. Partner arrives, new hook -> trigger fires -> allow flips false before turn/end -> settle SENT must still commit & record proactive-sent!
  clockMs = Date.parse('2026-12-25T11:00:00+08:00');
  cfc.partnerArrived();
  assert.equal(cfc.event(owner, { ts: '2026-12-25T11:00:00+08:00', type: 'self_emotional_hook', expect_reply: 0.9 }), true);
  clockMs = Date.parse('2026-12-25T11:30:00+08:00');
  const trig2 = await nextEnqueued();
  assert.equal(cfc.startTrigger(trig2), true);
  allowWake = false; // e.g. sleep window / budget / queued input arrived while reply was finishing
  cfc.settleTrigger(trig2, 'sent');
  const state2 = JSON.parse(readFileSync(join(dir, 'cfc', 'state.json'), 'utf8'));
  assert.equal(state2.pending.length, 0);
  assert.equal(state2.terminal.at(-1)?.status, 'sent', 'already-sent reply must settle sent even if allow(true) turned false before turn/end');
  assert.ok(state2.dream?.experiences?.some((e: { source: string; target: { expression?: number } }) =>
    e.source === 'proactive-sent' && e.target.expression === 0.8));
});
