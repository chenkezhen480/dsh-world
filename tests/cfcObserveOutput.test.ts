import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createInlineAffectScorer } from 'dsh-world-core/internal/cfc/inlineScorer';
import { createLockedDshPrivateHost } from 'dsh-world-core/internal/cfc/privateOutput';
import { resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';

const expectedHiddenDim = (JSON.parse(readFileSync(resolveCfcWeightFile('engine'), 'utf8')) as { hidden_dim: number }).hidden_dim;

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Shanghai' };
const content = (text: string) => [{ type: 'text' as const, text }];
const native = (text: string) => createUserMessage({ source: { kind: 'user' }, content: content(text) });
const isPostTurnInnerVoice = (req: GenerateOptions) =>
  req.messages.some(m => m.content.some(b => b.type === 'text' && b.text.includes('innerVoice') && !b.text.includes('只输出 reply、innerVoice、expectsReply')));

async function waitFor(fn: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 15));
  }
  assert.fail('Timed out waiting for post-turn CfC observation');
}

test('home private chat keeps all tools and produces private innerVoice + pulse after final output', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-obs-chat-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  const innerSecret = 'UNIQUE-CHAT-INNER-VOICE';
  const publicReqs: GenerateOptions[] = [];
  const privateReqs: GenerateOptions[] = [];
  let toolRuns = 0;

  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (JSON.stringify(request.messages).includes('focus') && isPostTurnInnerVoice(request)) {
      yield* textResponse(JSON.stringify({ innerVoice: '感到一丝牵挂', vLevel: 1, aLevel: 0, focus: '天气笔记' }));
      return;
    }
    if (isPostTurnInnerVoice(request)) {
      privateReqs.push(request);
      assert.equal(request.tools, undefined, 'post-turn innerVoice call must have no tools');
      yield* textResponse(JSON.stringify({ innerVoice: innerSecret, vLevel: 1, aLevel: 0, expectsReply: true }));
      return;
    }
    publicReqs.push(request);
    if (publicReqs.length === 1) {
      assert.ok(request.tools?.some(tool => tool.name === 'check_note'), 'home chat must keep registered tools even with finalOnly host');
      const block = { type: 'tool-call' as const, id: ToolCallId('c1'), name: 'check_note', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield* textResponse('我帮你翻过笔记了，你忙完告诉我一声呀。');
  });

  ctx.tools.register(defineTool({
    name: 'check_note', description: 'test', parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => content(v) },
    execute: async () => {
      toolRuns++;
      agent.steer(native('最近我心里有点烦，等会要去忙了。'));
      return '笔记里写着明天降温';
    },
  }));

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const faults: string[] = [];
  let now = new Date('2026-12-17T03:00:00.000Z'); // 11:00+08:00
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, previewEnabled: true, now: () => now, alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是鱼。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, spent() {},
    }),
    fault: code => faults.push(code),
  });
  cfc.start();
  t.after(() => cfc.stop());

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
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
  cfc.partnerArrived();
  agent.followup(native('帮我看看明天天气笔记'));
  await agent.whenIdle();

  const voiceFile = join(worldDir, 'cfc', 'inner-voice.jsonl');
  await waitFor(() => existsSync(voiceFile) && readFileSync(voiceFile, 'utf8').trim().split('\n').length === 2 && existsSync(stateFile) && Boolean(JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint?.anchor?.lastEventTs));
  assert.equal(toolRuns, 1);
  assert.equal(publicReqs.length, 2);
  for (const req of publicReqs) {
    assert.ok(!req.messages.some(m => m.source?.kind === 'dsh-world-cfc-mood'));
    assert.doesNotMatch(JSON.stringify(req.messages), /【此刻心境】/);
  }
  assert.equal(privateReqs.length, 1);
  assert.ok((privateReqs[0]!.maxTokens ?? 0) >= 1024, 'observeOutput must leave enough maxTokens headroom for reasoning models');
  assert.match(JSON.stringify(publicReqs[0]!.messages), /读到来信后/);
  assert.doesNotMatch(JSON.stringify(publicReqs[1]!.messages), /读到来信后/);

  const rawState = readFileSync(stateFile, 'utf8');
  assert.ok(!rawState.includes(innerSecret), 'innerVoice must never persist in state.json');
  const log = readFileSync(voiceFile, 'utf8');
  const [preview, observed] = log.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(preview.kind, 'preview');
  assert.equal(preview.innerVoice, '感到一丝牵挂');
  assert.equal(preview.inputMessages.length, 1);
  assert.equal(preview.replyMessage, undefined);
  assert.equal(observed.kind, 'chat');
  assert.equal(observed.innerVoice, innerSecret);
  assert.equal(observed.sourceSessionId, agent.id);
  assert.equal(observed.turnId, preview.turnId);
  assert.equal(observed.inputMessages.length, 2);
  assert.deepEqual(preview.inputMessages[0], observed.inputMessages[0]);
  assert.equal(observed.scorer, 'llm-inline');
  assert.equal(observed.recordedAt, now.toISOString());
  assert.doesNotMatch(log, /天气笔记|我帮你翻过笔记|最近我心里有点烦|check_note/);
  await waitFor(() => store.hasRecord(observed.replyMessage.recordId));
  const records = await store.readTurn(observed.turnId, -1, 10);
  for (const ref of [...observed.inputMessages, observed.replyMessage]) {
    const record = records.find(row => row.recordId === ref.recordId);
    assert.ok(record, 'the exact message must be addressable in this turn of archive.sqlite');
    assert.equal(ref.sourceMessageId, record.sourceMessageId);
    assert.equal(ref.sourceSeq, record.sourceSeq);
    assert.equal(ref.occurredAt, record.occurredAt);
  }
  const st = JSON.parse(rawState);
  assert.equal(st.checkpoint.afterEvent.reply_expectation, undefined, 'v4.3 folds expectation into unified expression_urge');
  assert.ok(st.waitingSince, 'expectsReply=true on chat sets waitingSince display timestamp');
  assert.equal(Array.isArray(st.checkpoint.anchor.h) && st.checkpoint.anchor.h.length === expectedHiddenDim, true);
  assert.deepEqual(faults, []);
  assert.deepEqual(errors, []);
});

test('the private observer distinguishes her feeling from the partner’s and sees how long messages end', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-obs-ending-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const privateReqs: GenerateOptions[] = [];
  const { ctx } = await hostFixture(t, async function* (request) {
    privateReqs.push(request);
    yield* textResponse(JSON.stringify({ innerVoice: '我有点心疼，想让他安心休息。', vLevel: -1, aLevel: 0, expectsReply: false }));
  });
  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const stateFile = join(worldDir, 'cfc', 'state.json');
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, alarm: () => ({}), fault: assert.fail,
    inlineScorer: createInlineAffectScorer(),
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是鱼。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, spent() {},
    }),
  });
  cfc.start();
  t.after(() => cfc.stop());
  const middle = '🌟'.repeat(480);
  cfc.partnerArrived();
  cfc.observeOutput({ kind: 'chat', triggerText: '我今天很难过。' + middle + '先去睡了。',
    replyText: '还想说说吗？' + middle + '不用回了，晚安。' });
  await waitFor(() => existsSync(stateFile) && Boolean(JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint?.anchor?.lastEventTs));
  const messages = JSON.stringify(privateReqs[0]!.messages);
  assert.match(messages, /我今天很难过。.*先去睡了。/u);
  assert.match(messages, /还想说说吗？.*不用回了，晚安。/u);
  assert.ok(!messages.includes(middle));
  assert.match(messages, /对方的感受/u);
  assert.match(messages, /收尾/u);
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(state.waitingSince, undefined);
  assert.equal(state.checkpoint.anchor.unansweredHookActive, false);
});

test('alarm wake keeps all tools and produces private innerVoice + schedule_reminder pulse without setting waitingSince', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-obs-alarm-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  const innerSecret = 'UNIQUE-ALARM-INNER-VOICE';
  const publicReqs: GenerateOptions[] = [];
  const privateReqs: GenerateOptions[] = [];
  let toolRuns = 0;

  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (isPostTurnInnerVoice(request)) {
      privateReqs.push(request);
      assert.equal(request.tools, undefined);
      yield* textResponse(JSON.stringify({ innerVoice: innerSecret, reachLevel: 0, vLevel: -1, aLevel: -1 }));
      return;
    }
    publicReqs.push(request);
    if (publicReqs.length === 1) {
      const block = { type: 'tool-call' as const, id: ToolCallId('a1'), name: 'write_diary', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield* textResponse('不早了，该关灯了。今天记了两页东西，晚安。');
  });

  ctx.tools.register(defineTool({
    name: 'write_diary', description: 'test', parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => content(v) },
    execute: async () => { toolRuns++; return '已写完日记'; },
  }));

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const faults: string[] = [];
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, diagnosticLog: false, now: () => new Date('2026-12-17T14:30:00.000Z'), alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是鱼。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, spent() {},
    }),
    fault: code => faults.push(code),
  });
  cfc.start();
  t.after(() => cfc.stop());

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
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
  agent.followup(createUserMessage({
    source: { kind: 'dsh-world-life', alarmWake: true },
    content: content('这条通知触发了本轮回复。\n上次留的念头：「不早了，收拾一下准备睡」。'),
  }));
  await agent.whenIdle();

  await waitFor(() => existsSync(stateFile) && Boolean(JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint?.anchor?.lastEventTs));
  assert.equal(toolRuns, 1);
  assert.equal(publicReqs.length, 2);
  assert.equal(privateReqs.length, 1);
  assert.ok((privateReqs[0]!.maxTokens ?? 0) >= 1024, 'observeOutput must leave enough maxTokens headroom for reasoning models');

  const rawState = readFileSync(stateFile, 'utf8');
  assert.ok(!rawState.includes(innerSecret));
  assert.equal(existsSync(join(worldDir, 'cfc', 'inner-voice.jsonl')), false, 'explicit opt-out must be respected');
  const st = JSON.parse(rawState);
  assert.equal(st.checkpoint.anchor.unansweredHookActive, false, 'alarm self-talk must never create unanswered hook');
  assert.equal(st.waitingSince, undefined, 'alarm self-talk must never set waitingSince');
  assert.equal(st.checkpoint.recentThoughts, undefined, 'alarm innerVoice must not pollute recentThoughts');
  assert.equal(Array.isArray(st.checkpoint.anchor.h) && st.checkpoint.anchor.h.length === expectedHiddenDim, true);
  assert.deepEqual(faults, []);
  assert.deepEqual(errors, []);
});

test('evening review life turn updates CfC and transient observeOutput failure never breaks the chat reply', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-obs-err-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  let failObserve = false;
  let observeCalls = 0;

  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (isPostTurnInnerVoice(request)) {
      observeCalls++;
      if (failObserve) {
        yield* textResponse('not valid json');
        return;
      }
      yield* textResponse(JSON.stringify(observeCalls === 1
        ? { innerVoice: '今晚回顾完觉得踏实多了。', reachLevel: 0, vLevel: 1, aLevel: 0 }
        : { innerVoice: '早安打完招呼心里亮堂了一点。', reachLevel: 0, vLevel: 1, aLevel: 0 }));
      return;
    }
    yield* textResponse('今晚记好了。');
  });

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const faults: string[] = [];
  let healthyCalls = 0;
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, previewEnabled: false, now: () => new Date('2026-12-17T15:00:00.000Z'), alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是鱼。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, spent() {},
    }),
    fault: code => { faults.push(code); },
    healthy: () => { healthyCalls++; },
  });
  cfc.start();
  t.after(() => cfc.stop());

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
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
  agent.followup(createUserMessage({ source: { kind: 'dsh-world-life', reviewWake: true }, content: content('每晚回顾时间到了。') }));
  await agent.whenIdle();
  await waitFor(() => observeCalls === 1 && existsSync(stateFile) && Boolean(JSON.parse(readFileSync(stateFile, 'utf8')).checkpoint?.anchor?.lastEventTs));
  assert.deepEqual(faults, []);

  // Now simulate transient innerVoice failure during a normal chat turn: user reply succeeds and neutral fallback commits.
  failObserve = true;
  cfc.partnerArrived();
  agent.followup(native('晚安'));
  await agent.whenIdle();
  await waitFor(() => observeCalls === 2 && faults.some(f => f === 'event'));
  assert.deepEqual(errors, []);
  const st = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(st.checkpoint.anchor.unansweredHookActive, false);
  assert.equal(st.waitingSince, undefined);

  // Next successful observation invokes healthy() so transient fault banners clear automatically.
  const beforeHealthy = healthyCalls;
  failObserve = false;
  cfc.partnerArrived();
  agent.followup(native('早安'));
  await agent.whenIdle();
  await waitFor(() => observeCalls === 3 && healthyCalls > beforeHealthy);
});

test('diagnosticLog: true explicitly enables inner-voice.jsonl with restricted permissions', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-obs-diag-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const innerSecret = 'DIAGNOSTIC-OPT-IN-VOICE';

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (isPostTurnInnerVoice(request)) {
      yield* textResponse(JSON.stringify({ innerVoice: innerSecret, reachLevel: 0, vLevel: 0, aLevel: 0 }));
      return;
    }
    yield* textResponse('好，记下来了。');
  });

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, diagnosticLog: true,
    now: () => new Date('2026-12-17T14:30:00.000Z'), alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是鱼。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, spent() {},
    }),
    fault() {},
  });
  cfc.start();
  t.after(() => cfc.stop());

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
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
  agent.followup(createUserMessage({
    source: { kind: 'dsh-world-life', alarmWake: true },
    content: content('这条通知触发了本轮回复。'),
  }));
  await agent.whenIdle();

  const logFile = join(worldDir, 'cfc', 'inner-voice.jsonl');
  await waitFor(() => existsSync(logFile));
  const voiceLog = readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(voiceLog.length, 1);
  assert.equal(voiceLog[0].kind, 'alarm');
  assert.equal(voiceLog[0].innerVoice, innerSecret);
  assert.equal(voiceLog[0].expectsReply, false);
  if (process.platform !== 'win32') {
    assert.equal(statSync(logFile).mode & 0o777, 0o600);
  }
});

test('a bad memory_find call after a preview can retry through DSH and execute once', async t => {
  const requests: GenerateOptions[] = [];
  const failure = { code: 'INVALID_TOOL_ARGUMENTS', message: 'memory_find requires JSON', providerRetryAfterMs: 1 };
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length > 2) { yield* textResponse('找到了。'); return; }
    const invalid = requests.length === 1;
    const block = {
      type: 'tool-call' as const, id: ToolCallId('lookup-' + requests.length), name: 'memory_find',
      arguments: invalid ? '{"query": 潮汐}' : '{"query":"潮汐"}',
    };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
    yield { type: 'block-end', index: 0, block };
    // DeepSeek validates the complete argument string after the last block.
    if (invalid) yield { type: 'finish', reason: { kind: 'error', failure }, replayState: { response: 'PRIVATE-REPLAY' } };
    else yield { type: 'finish', reason: { kind: 'tool-calls' } };
  });
  const failures: unknown[] = [];
  ctx.on('agent/request-error', async ({ failure }) => {
    failures.push(failure);
    if (failures.length === 1 && failure.code === 'INVALID_TOOL_ARGUMENTS') return { kind: 'retry' };
  });
  const queries: string[] = [];
  ctx.tools.register(defineTool({
    name: 'memory_find', description: 'test', parameters: { query: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, text) => content(text) },
    execute: async ({ query }) => { queries.push(query); return '退潮'; },
  }));
  const store = createArchiveStore({ ...config, root });
  let previews = 0;
  const observations: string[] = [];
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: 'TA' } }, isHome: id => id === 'home',
    cfcHost: createLockedDshPrivateHost(ctx.llm, () => true),
    cfc: {
      async previewInput() { previews++; return 'PRIVATE-PREVIEW'; },
      observeOutput({ replyText }) { observations.push(replyText); return true; },
    },
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('home'), meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  });
  agent.followup(native('帮我查一下潮汐'));
  await agent.whenIdle();
  assert.deepEqual(failures, [failure]);
  assert.deepEqual(errors, []);
  assert.equal(previews, 1);
  assert.deepEqual(requests.map(req => JSON.stringify(req.messages).includes('PRIVATE-PREVIEW')), [true, true, false]);
  assert.deepEqual(queries, ['潮汐']);
  assert.match(JSON.stringify(requests[2]!.messages), /退潮/);
  assert.deepEqual(observations, ['找到了。']);
  assert.doesNotMatch(JSON.stringify(agent.session.snapshotEvents()), /PRIVATE-PREVIEW|PRIVATE-REPLAY/);
});

test('IMAGE_OFFLOAD_REQUIRED passes through withContext and retry reuses the cached preview without re-running it (#194, #195)', async t => {
  const requests: GenerateOptions[] = [];
  const offloadFailure = { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'too many images', offloadImages: 2 };
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length === 1) {
      yield { type: 'finish', reason: { kind: 'error', failure: offloadFailure }, replayState: { response: 'PRIVATE-REPLAY' } };
      return;
    }
    yield* textResponse('收到新图了。');
  });
  const failures: unknown[] = [];
  ctx.on('agent/request-error', async ({ failure }) => {
    failures.push(failure);
    if (failures.length === 1 && failure.code === 'IMAGE_OFFLOAD_REQUIRED' && Number.isInteger(failure.offloadImages) && failure.offloadImages! > 0) {
      return { kind: 'retry' };
    }
  });
  const store = createArchiveStore({ ...config, root });
  let previews = 0;
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: 'TA' } }, isHome: id => id === 'home',
    cfcHost: createLockedDshPrivateHost(ctx.llm, () => true),
    cfc: {
      async previewInput() { previews++; return 'CACHED-PREVIEW'; },
    },
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('home'), meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  });
  agent.followup(native('看这张新图'));
  await agent.whenIdle();
  assert.deepEqual(failures, [offloadFailure]);
  assert.deepEqual(errors, []);
  assert.equal(previews, 1);
  assert.deepEqual(requests.map(req => JSON.stringify(req.messages).includes('CACHED-PREVIEW')), [true, true]);
  assert.doesNotMatch(JSON.stringify(agent.session.snapshotEvents()), /CACHED-PREVIEW|PRIVATE-REPLAY/);
});

test('an empty preview does not mark step 1 as completed, so a retry can preview again (#195)', async t => {
  const requests: GenerateOptions[] = [];
  const failure = { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'too many images', offloadImages: 2 };
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length === 1) {
      yield { type: 'finish', reason: { kind: 'error', failure } };
      return;
    }
    yield* textResponse('好了。');
  });
  ctx.on('agent/request-error', async ({ failure: f }) =>
    requests.length === 1 && f.code === 'IMAGE_OFFLOAD_REQUIRED' ? { kind: 'retry' } : undefined);
  const store = createArchiveStore({ ...config, root });
  let previews = 0;
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: 'TA' } }, isHome: id => id === 'home',
    cfcHost: createLockedDshPrivateHost(ctx.llm, () => true),
    cfc: {
      async previewInput() { previews++; return previews === 1 ? undefined : 'RETRY-PREVIEW'; },
    },
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('home'), meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  });
  agent.followup(native('试试看'));
  await agent.whenIdle();
  assert.deepEqual(errors, []);
  assert.equal(previews, 2);
  assert.deepEqual(requests.map(req => JSON.stringify(req.messages).includes('RETRY-PREVIEW')), [false, true]);
});

test('a session leaving the workspace during preview cannot submit its assembled home prompt', async t => {
  let admitted = true, previews = 0, requests = 0;
  const { ctx, root, cleanup } = await hostFixture(t, () => { requests++; return textResponse('reply'); });
  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: 'TA' } },
    isHome: id => id === 'home', inWorkspace: () => admitted,
    cfcHost: createLockedDshPrivateHost(ctx.llm, () => true),
    cfc: { async previewInput() { previews++; admitted = false; return 'STALE-PREVIEW'; } },
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('home'), meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  });
  agent.followup(native('我回来啦'));
  await agent.whenIdle();
  assert.equal(previews, 1);
  assert.equal(requests, 0);
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'turn/end'
    && event.data.reason.kind === 'error' && event.data.reason.error.code === 'DSH_WORLD_SCOPE_CHANGED'));
});

test('a step-1 tool call after preview keeps finish.replayState for step 2', async t => {
  const requests: GenerateOptions[] = [];
  const toolReplay = { response: { kind: 'pi-ai', version: 2 }, blocks: [{ type: 'tool-call', thoughtSignature: 'sig-step1-tool' }] };
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length === 1) {
      const block = { type: 'tool-call' as const, id: ToolCallId('call-preview-tool'), name: 'cancel_alarm', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState: toolReplay };
      return;
    }
    yield* textResponse('闹钟已取消。');
  });
  let ran = 0;
  ctx.tools.register(defineTool({
    name: 'cancel_alarm', description: 'test', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, text) => content(text) },
    execute: async () => { ran++; return '已取消'; },
  }));
  const store = createArchiveStore({ ...config, root });
  const observations: string[] = [];
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: 'TA' } }, isHome: id => id === 'home',
    cfcHost: createLockedDshPrivateHost(ctx.llm, () => true),
    cfc: {
      async previewInput() { return 'PRIVATE-PREVIEW'; },
      observeOutput({ replyText }) { observations.push(replyText); return true; },
    },
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('home'), meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  });
  agent.followup(native('帮我取消闹钟'));
  await agent.whenIdle();

  assert.deepEqual(errors, []);
  assert.equal(ran, 1);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(req => JSON.stringify(req.messages).includes('PRIVATE-PREVIEW')), [true, false]);
  const replayedAssistant = requests[1]!.messages.find(m => m.role === 'assistant');
  assert.ok(replayedAssistant && replayedAssistant.role === 'assistant');
  assert.deepEqual(replayedAssistant.source.replayState, toolReplay);
  assert.deepEqual(observations, ['闹钟已取消。']);
  assert.doesNotMatch(JSON.stringify(agent.session.snapshotEvents()), /PRIVATE-PREVIEW/);
});
