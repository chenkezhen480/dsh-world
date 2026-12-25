import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';
import { renderMood } from 'dsh-world-core/internal/cfc/mood';
import { createCfcDeliveryLedger } from 'dsh-world-core/internal/cfc/delivery';
import { channelOutgoingMessage } from 'dsh-world-core/internal/channelDelivery';

const config = { worldId: 'mo', agentPreset: 'companion', timeZone: 'Asia/Shanghai' };
const content = (text: string) => [{ type: 'text' as const, text }];
const native = (text: string) => createUserMessage({ source: { kind: 'user' }, content: content(text) });
const isObserverCall = (req: GenerateOptions) =>
  req.messages.some(m => m.content.some(b => b.type === 'text' && b.text.includes('innerVoice')));

async function waitFor(fn: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 15));
  }
  assert.fail('Timed out waiting for condition');
}

test('proactive spoken turn runs ONE observation and commits ONE expression_sent without duplicate schedule_reminder', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-unified-proactive-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  const voiceFile = join(worldDir, 'cfc', 'inner-voice.jsonl');
  const observerPrompts: string[] = [];

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (isObserverCall(request)) {
      observerPrompts.push(JSON.stringify(request.messages));
      yield* textResponse(JSON.stringify({ innerVoice: '中午静下来了，顺口问问他吃没吃。', reachLevel: 2, vLevel: 0, aLevel: 1 }));
      return;
    }
    yield* textResponse('中午了，你那边吃了吗？');
  });

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  let now = new Date('2026-12-25T03:06:00.000Z'); // 11:06+08:00
  let homeAgent: any;
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, now: () => now, alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    proactive: () => homeAgent ? {
      homeSessionId: homeAgent.id,
      allow: () => true,
      enqueue(triggerId, prompt) {
        homeAgent.followup(createUserMessage({
          source: { kind: 'dsh-world-cfc-trigger', worldId: config.worldId, sessionId: homeAgent.id, triggerId },
          content: content(prompt),
        }));
        return true;
      },
    } : undefined,
    reflection: () => ({
      provider: 'test', model: 'test', host,
      identity: () => '我是墨，说话直接不绕弯子。',
      lifeContext: () => '15:00 去广场看圣诞树',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: () => {},
  });
  const owner = cfc.start()!;
  t.after(() => cfc.stop());

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '墨', partner: 'TA' } },
    isHome: id => id === 'home',
    cfcHost: host,
    cfcHostActive: () => true,
    cfc,
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  const created = await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  });
  homeAgent = created.agent;

  // Seed a partner turn with reach_impulse=0.65 at 11:06, then advance to 11:36 so v4.3 triggers unified expression
  cfc.event(owner, { ts: '2026-12-25T11:06:00+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 0.65 });
  now = new Date('2026-12-25T03:36:00.000Z'); // 11:36+08:00

  await waitFor(() => existsSync(voiceFile) && readFileSync(voiceFile, 'utf8').trim().split('\n').length === 1);
  await homeAgent.whenIdle();
  // Wait briefly to confirm NO second observer call or duplicate schedule_reminder arrives
  await new Promise(r => setTimeout(r, 120));

  assert.equal(observerPrompts.length, 1, 'proactive turn must invoke observer exactly ONCE');
  assert.ok(observerPrompts[0]!.includes('15:00 去广场看圣诞树'), 'observer must receive lifeContext');
  const entries = readFileSync(voiceFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(entries.length, 1, 'must log exactly ONE voice sample (no duplicate alarm entry)');
  assert.equal(entries[0].kind, 'expression', 'proactive voice sample must record true action kind, not alarm');
  assert.equal(entries[0].expectReply, 0.65, 'proactive turn must preserve real reachImpulse/expectReply');
  const st = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(st.pending.length, 0, 'delivery ledger must have zero pending entries');
  assert.equal(st.terminal.at(-1)?.status, 'sent');
});

test('Review Focus #1: partnerArrived during in-flight proactive observation flushes sent trigger instead of cancelling it', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-unified-race-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  let releaseObserver!: () => void;
  let observerStarted = false;

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (isObserverCall(request)) {
      observerStarted = true;
      await new Promise<void>(resolve => { releaseObserver = resolve; });
      yield* textResponse(JSON.stringify({ innerVoice: '晚一步返回', reachLevel: 1, vLevel: 0, aLevel: 0 }));
      return;
    }
    yield* textResponse('主动问候一句');
  });

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  let now = new Date('2026-12-25T03:06:00.000Z');
  let homeAgent: any;
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, now: () => now, alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    proactive: () => homeAgent ? {
      homeSessionId: homeAgent.id,
      allow: () => true,
      enqueue(triggerId, prompt) {
        homeAgent.followup(createUserMessage({
          source: { kind: 'dsh-world-cfc-trigger', worldId: config.worldId, sessionId: homeAgent.id, triggerId },
          content: content(prompt),
        }));
        return true;
      },
    } : undefined,
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是墨。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: () => {},
  });
  const owner = cfc.start()!;
  t.after(() => { releaseObserver?.(); cfc.stop(); });

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '墨', partner: 'TA' } },
    isHome: id => id === 'home',
    cfcHost: host,
    cfcHostActive: () => true,
    cfc,
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  homeAgent = (await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;

  cfc.event(owner, { ts: '2026-12-25T11:06:00+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 0.65 });
  now = new Date('2026-12-25T03:36:00.000Z');

  await waitFor(() => observerStarted);
  // Partner arrives WHILE the proactive message was already sent and observer is still in flight!
  cfc.partnerArrived();
  releaseObserver();

  const st = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(st.pending.length, 0, 'ledger must have no wedged pending entry');
  assert.equal(st.terminal.at(-1)?.status, 'sent', 'already-sent proactive turn must settle as sent, NOT cancelled');
});

test('Review Focus #2: v4.3 reflection-free expression is allowed by delivery ledger and renders objective time facts', () => {
  let saved: any;
  const ledger = createCfcDeliveryLedger({
    worldId: 'mo', weightsId: 'v43-test',
    load: () => saved, save: next => { saved = next; },
    now: () => '2026-12-25T11:36:00+08:00',
    canWake: () => true,
    authorizeClue: () => false,
    authorizeExpression: point => !point.reflection_ts && point.clue_id === null,
    authorizeRoute: () => true,
  });
  const point = {
    ts: '2026-12-25T11:36:00+08:00',
    valence: 0.1, arousal: 0.1, mood_label: 'calm',
    expression_urge: 0.85, reflection_urge: 0.05,
    followup_urge: 0.85, recall_urge: 0.05,
    action: 'expression' as const, blocked_by: null, clue_id: null,
  };
  // v4.3 has NO reply_expectation and NO reflection_ts; claim must delegate to authorizeExpression and succeed!
  const claimed = ledger.claim(point, { homeSessionId: 'home', conversationId: 'home', turnId: 't1' }, new AbortController().signal);
  assert.ok(claimed, 'v4.3 reflection-free expression without reply_expectation must be claimable');

  // v4.1 without reflection_ts and authorizeExpression returning false must still be blocked.
  const v41Ledger = createCfcDeliveryLedger({
    worldId: 'mo', weightsId: 'v41-test',
    load: () => undefined, save: () => {},
    now: () => '2026-12-25T11:36:00+08:00',
    canWake: () => true,
    authorizeClue: () => false,
    authorizeExpression: () => false,
    authorizeRoute: () => true,
  });
  assert.equal(v41Ledger.claim(point, { homeSessionId: 'home', conversationId: 'home', turnId: 't2' }, new AbortController().signal), undefined, 'v4.1 without reflection_ts must stay blocked');

  const rendered = renderMood(point, {
    now: Date.parse('2026-12-25T11:36:00+08:00'),
    moment: { kind: 'expression', fromReflection: false },
  });
  assert.ok(!rendered.includes('我刚独自想了一会儿'), 'reflection-free proactive wake must not claim she just reflected');
  assert.ok(!rendered.includes('还没等到回应'), 'v4.3 expression wake must not use robotic waiting template');
  assert.ok(!rendered.includes('距上次事件'), 'v4.3 expression wake must not expose internal event jargon');
  assert.ok(!rendered.includes('节律参考') && !rendered.includes('效价档位'), 'proactive wake must not include numeric levels');
  assert.ok(rendered.includes('此刻心里有想找对方说点什么的念头'));
});

test('Review Focus #3 & #4: group turn observes privately with reach=0, yields to in-flight partner observation, and alarm partner send counts as partner turn', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-unified-group-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const voiceFile = join(worldDir, 'cfc', 'inner-voice.jsonl');
  const observedPrompts: string[] = [];
  let holdPartnerObs = false;
  let releasePartnerObs: (() => void) | undefined;
  let partnerObsStarted = false;

  let pendingToolTarget: 'partner' | 'group' | undefined;

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (isObserverCall(request)) {
      const txt = JSON.stringify(request.messages);
      observedPrompts.push(txt);
      if (holdPartnerObs && txt.includes('本轮对方说')) {
        partnerObsStarted = true;
        await new Promise<void>(r => { releasePartnerObs = r; });
      }
      yield* textResponse(JSON.stringify({ innerVoice: '群里聊得还行。', reachLevel: 2, vLevel: 1, aLevel: 0 }));
      return;
    }
    if (pendingToolTarget) {
      const target = pendingToolTarget;
      pendingToolTarget = undefined;
      const id = ToolCallId('qq-' + target);
      const args = JSON.stringify({ target });
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id, name: 'qq_send_test', argumentsDelta: args };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'qq_send_test', arguments: args } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield* textResponse('好的收到。');
  });

  ctx.tools.register(defineTool({
    name: 'qq_send_test', description: 'test send', parameters: { target: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_a, v) => content(v) },
    execute: async ({ target }, toolCtx) => {
      const isPartner = target === 'partner';
      toolCtx.deferContext(channelOutgoingMessage({
        worldId: config.worldId,
        identity: {
          channel: 'qq', accountId: 'bot',
          conversationType: isPartner ? 'private' : 'group',
          conversationId: isPartner ? 'partner-qq' : 'group-200',
          speakerId: 'qq:bot',
        },
        messages: [{ type: 'text', text: isPartner ? '我买好菜了，你几点回来？' : '群里冒泡一下' }],
        delivery: { status: 'sent', confirmed: 1, total: 1 },
        note: isPartner ? '（已发往QQ私聊）' : '（已发往QQ群）',
      }));
      return 'ok';
    },
  }));

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const now = new Date('2026-12-25T04:00:00.000Z');
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, now: () => now, alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    reflection: () => ({
      provider: 'test', model: 'test', host,
      identity: () => '我是墨。',
      lifeContext: () => '私密今日日程不可进群观察',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: () => {},
  });
  cfc.start();
  t.after(() => { releasePartnerObs?.(); cfc.stop(); });

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '墨', partner: 'TA' } },
    isHome: id => id === 'home',
    partnerAccounts: () => new Set(['qq:partner-qq']),
    cfcHost: host,
    cfcHostActive: () => true,
    cfc,
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  // 1. Group session finishes a turn -> observed privately with reach=0 and ZERO lifeContext
  const groupAgent = (await ctx.agents.create({
    sessionId: SessionId('qq-group-100'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;
  groupAgent.followup(createUserMessage({
    source: { kind: 'user', identity: { channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '100', speakerId: 'qq:u2', senderId: 'u2', senderName: '群友' } } as any,
    content: content('群里问一下今晚吃啥'),
  }));
  await groupAgent.whenIdle();
  await waitFor(() => existsSync(voiceFile) && readFileSync(voiceFile, 'utf8').trim().split('\n').length === 1);

  assert.equal(observedPrompts.length, 1);
  assert.ok(!observedPrompts[0]!.includes('私密今日日程不可进群观察'), 'group observation must omit private lifeContext');
  const grpEntry = JSON.parse(readFileSync(voiceFile, 'utf8').trim());
  assert.equal(grpEntry.kind, 'group');
  assert.equal(grpEntry.expectReply, 0, 'group observation must force reach/expectReply = 0');

  // 2. Partner observation in flight ('high') must NOT be aborted by concurrent group observation ('low')
  holdPartnerObs = true;
  const homeAgent = (await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;
  homeAgent.followup(native('晚上一起吃火锅吗'));
  await homeAgent.whenIdle();
  await waitFor(() => partnerObsStarted);

  // Fire a group turn while partner observation is still in flight
  const obsCountBefore = observedPrompts.length;
  groupAgent.followup(createUserMessage({
    source: { kind: 'user', identity: { channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '100', speakerId: 'qq:u3', senderId: 'u3', senderName: '群友2' } } as any,
    content: content('刷屏一条'),
  }));
  await groupAgent.whenIdle();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(observedPrompts.length, obsCountBefore, 'low-priority group observation must yield while partner observation is in flight');

  releasePartnerObs!();
  await waitFor(() => readFileSync(voiceFile, 'utf8').trim().split('\n').length === 2);
  const partnerEntry = JSON.parse(readFileSync(voiceFile, 'utf8').trim().split('\n')[1]!);
  assert.equal(partnerEntry.kind, 'chat', 'partner observation must complete un-aborted');

  // 3. Alarm turn that sends a private outgoing message to partner via tool deferContext counts as partner turn
  holdPartnerObs = false;
  pendingToolTarget = 'partner';
  homeAgent.followup(createUserMessage({
    source: { kind: 'dsh-world-life', alarmWake: true } as any,
    content: content('闹钟醒来'),
  }));
  await homeAgent.whenIdle();
  await waitFor(() => readFileSync(voiceFile, 'utf8').trim().split('\n').length === 3);
  const alarmOutEntry = JSON.parse(readFileSync(voiceFile, 'utf8').trim().split('\n')[2]!);
  assert.equal(alarmOutEntry.kind, 'chat', 'alarm turn speaking privately to partner via channel outgoing must commit as partner turn');
  assert.equal(alarmOutEntry.expectReply, 0.65);
  assert.ok(observedPrompts.at(-1)!.includes('我买好菜了，你几点回来？'), 'observer must see outgoing partner message text');

  // 4. Alarm turn that sends to a GROUP via tool deferContext must NOT promote to partner chat
  pendingToolTarget = 'group';
  homeAgent.followup(createUserMessage({
    source: { kind: 'dsh-world-life', alarmWake: true } as any,
    content: content('闹钟醒来去群里看一眼'),
  }));
  await homeAgent.whenIdle();
  await waitFor(() => readFileSync(voiceFile, 'utf8').trim().split('\n').length === 4);
  const alarmGroupEntry = JSON.parse(readFileSync(voiceFile, 'utf8').trim().split('\n')[3]!);
  assert.equal(alarmGroupEntry.kind, 'alarm', 'alarm turn sending only to a group must remain alarm, not partner chat');
});

test('proactive silent turn settles without observer calls, and observer throw/stop still flushes sent trigger', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-unified-silent-err-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  let obsCalls = 0;
  let mode: 'silent' | 'throw' = 'silent';

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (isObserverCall(request)) {
      obsCalls++;
      yield* textResponse('not-json-at-all');
      return;
    }
    if (mode === 'silent') {
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    yield* textResponse('还是发一句吧');
  });

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  let now = new Date('2026-12-25T03:06:00.000Z');
  let homeAgent: any;
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, now: () => now, alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    proactive: () => homeAgent ? {
      homeSessionId: homeAgent.id,
      allow: () => true,
      enqueue(triggerId, prompt) {
        homeAgent.followup(createUserMessage({
          source: { kind: 'dsh-world-cfc-trigger', worldId: config.worldId, sessionId: homeAgent.id, triggerId },
          content: content(prompt),
        }));
        return true;
      },
    } : undefined,
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是墨。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: () => {},
  });
  const owner = cfc.start()!;
  t.after(() => cfc.stop());

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '墨', partner: 'TA' } },
    isHome: id => id === 'home',
    cfcHost: host,
    cfcHostActive: () => true,
    cfc,
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  homeAgent = (await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;

  // Silent proactive turn -> settles 'silent' with 0 observer calls
  cfc.event(owner, { ts: '2026-12-25T11:06:00+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 0.65 });
  now = new Date('2026-12-25T03:36:00.000Z');
  await waitFor(() => existsSync(stateFile) && JSON.parse(readFileSync(stateFile, 'utf8')).terminal.length === 1);
  assert.equal(obsCalls, 0, 'silent proactive turn must invoke observer 0 times');
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).terminal[0].status, 'silent');
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).pending.length, 0);

  // Spoken proactive turn whose observer throws -> finally flushes sent synchronously, ledger never wedges
  mode = 'throw';
  cfc.partnerArrived();
  now = new Date('2026-12-25T05:00:00.000Z');
  cfc.event(owner, { ts: '2026-12-25T13:00:00+08:00', type: 'self_emotional_hook', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 1.0 });
  now = new Date('2026-12-25T05:30:00.000Z');
  await waitFor(() => JSON.parse(readFileSync(stateFile, 'utf8')).terminal.length === 2);
  const st2 = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(obsCalls, 1);
  assert.equal(st2.terminal[1].status, 'sent', 'observer failure after spoken proactive turn must still commit sent');
  assert.equal(st2.pending.length, 0);
});

test('Review Focus #1b: cfc.stop() during in-flight proactive observation flushes sent trigger synchronously', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-unified-stop-race-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  let releaseObserver!: () => void;
  let observerStarted = false;

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (isObserverCall(request)) {
      observerStarted = true;
      await new Promise<void>(resolve => { releaseObserver = resolve; });
      yield* textResponse(JSON.stringify({ innerVoice: '停机前还没返回', reachLevel: 1, vLevel: 0, aLevel: 0 }));
      return;
    }
    yield* textResponse('停机前发出的一句话');
  });

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  let now = new Date('2026-12-25T03:06:00.000Z');
  let homeAgent: any;
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, now: () => now, alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    proactive: () => homeAgent ? {
      homeSessionId: homeAgent.id,
      allow: () => true,
      enqueue(triggerId, prompt) {
        homeAgent.followup(createUserMessage({
          source: { kind: 'dsh-world-cfc-trigger', worldId: config.worldId, sessionId: homeAgent.id, triggerId },
          content: content(prompt),
        }));
        return true;
      },
    } : undefined,
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是墨。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: () => {},
  });
  const owner = cfc.start()!;
  t.after(() => { releaseObserver?.(); cfc.stop(); });

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '墨', partner: 'TA' } },
    isHome: id => id === 'home',
    cfcHost: host,
    cfcHostActive: () => true,
    cfc,
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  homeAgent = (await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;

  cfc.event(owner, { ts: '2026-12-25T11:06:00+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 0.65 });
  now = new Date('2026-12-25T03:36:00.000Z');
  await waitFor(() => observerStarted);
  cfc.stop();
  releaseObserver();

  const st = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(st.pending.length, 0, 'stop() must flush pendingSentTriggers with zero wedged pending entries');
  assert.equal(st.terminal.at(-1)?.status, 'sent', 'stop() must settle already-sent proactive turn as sent');
});

test('Review Fixes #1, #2, #3: group DM stays group, alarm DM includes recentTurns, and mid-proactive steering after spokeOut settles sent', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-review-fixes-123-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const voiceFile = join(worldDir, 'cfc', 'inner-voice.jsonl');
  const stateFile = join(worldDir, 'cfc', 'state.json');
  const obsPrompts: string[] = [];
  let toolAction: 'dm-partner' | 'proactive-dm-then-steer' | undefined;
  let homeAgent: any;

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (isObserverCall(request)) {
      obsPrompts.push(JSON.stringify(request.messages));
      yield* textResponse(JSON.stringify({ innerVoice: '正常观察。', reachLevel: 2, vLevel: 1, aLevel: 0 }));
      return;
    }
    if (toolAction) {
      const action = toolAction;
      toolAction = undefined;
      const id = ToolCallId('rf-' + action);
      const args = JSON.stringify({ action });
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id, name: 'rf_qq_send', argumentsDelta: args };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'rf_qq_send', arguments: args } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield* textResponse('好了。');
  });

  ctx.tools.register(defineTool({
    name: 'rf_qq_send', description: 'send', parameters: { action: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_a, v) => content(v) },
    execute: async ({ action }, toolCtx) => {
      toolCtx.deferContext(channelOutgoingMessage({
        worldId: config.worldId,
        identity: {
          channel: 'qq', accountId: 'bot',
          conversationType: 'private', conversationId: 'partner-qq', speakerId: 'qq:bot',
        },
        messages: [{ type: 'text', text: '在 QQ 找你说一声' }],
        delivery: { status: 'sent', confirmed: 1, total: 1 },
        note: '（已发往QQ私聊）',
      }));
      if (action === 'proactive-dm-then-steer' && homeAgent) {
        homeAgent.steer(native('我刚好回来了'));
      }
      return 'ok';
    },
  }));

  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  let now = new Date('2026-12-25T04:00:00.000Z');
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, now: () => now, alarm: () => ({}),
    inlineScorer: createInlineAffectScorer(),
    proactive: () => homeAgent ? {
      homeSessionId: homeAgent.id,
      allow: () => true,
      enqueue(triggerId, prompt) {
        homeAgent.followup(createUserMessage({
          source: { kind: 'dsh-world-cfc-trigger', worldId: config.worldId, sessionId: homeAgent.id, triggerId },
          content: content(prompt),
        }));
        return true;
      },
    } : undefined,
    reflection: () => ({
      provider: 'test', model: 'test', host, identity: () => '我是墨。',
      memory: { async find() { throw new Error('unused'); }, async read() { throw new Error('unused'); } },
      excerpt: () => undefined, allowed: () => false, observeAllowed: () => true, spent() {},
    }),
    fault: () => {},
  });
  const owner = cfc.start()!;
  t.after(() => cfc.stop());

  const store = createArchiveStore({ ...config, root });
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '墨', partner: 'TA' } },
    isHome: id => id === 'home',
    partnerAccounts: () => new Set(['qq:partner-qq']),
    cfcHost: host,
    cfcHostActive: () => true,
    cfc,
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  homeAgent = (await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;
  const groupAgent = (await ctx.agents.create({
    sessionId: SessionId('qq-group-200'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;

  // Seed one prior home partner turn so recentTurns has real history and waitingSince is set
  homeAgent.followup(native('先约定今晚看灯'));
  await homeAgent.whenIdle();
  await waitFor(() => existsSync(voiceFile) && readFileSync(voiceFile, 'utf8').trim().split('\n').length === 1);
  assert.ok(JSON.parse(readFileSync(stateFile, 'utf8')).waitingSince, 'partner turn should set waitingSince');

  // Review Fix #1: Group session sending private DM to partner must stay 'group' (reach=0) and NOT wipe waitingSince!
  toolAction = 'dm-partner';
  groupAgent.followup(createUserMessage({
    source: { kind: 'user', identity: { channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '200', speakerId: 'qq:u9', senderId: 'u9', senderName: '群友' } } as any,
    content: content('群里喊一声'),
  }));
  await groupAgent.whenIdle();
  await waitFor(() => readFileSync(voiceFile, 'utf8').trim().split('\n').length === 2);
  const groupDmEntry = JSON.parse(readFileSync(voiceFile, 'utf8').trim().split('\n')[1]!);
  assert.equal(groupDmEntry.kind, 'group', 'group session DMing partner must still commit as group, not chat');
  assert.equal(groupDmEntry.expectReply, 0);
  assert.ok(JSON.parse(readFileSync(stateFile, 'utf8')).waitingSince, 'group session must NOT clear partner waitingSince');

  // Review Fix #2: Home alarm turn sending private DM to partner must observe with partner prompt & recentTurns!
  toolAction = 'dm-partner';
  homeAgent.followup(createUserMessage({
    source: { kind: 'dsh-world-life', alarmWake: true } as any,
    content: content('闹钟醒来'),
  }));
  await homeAgent.whenIdle();
  await waitFor(() => readFileSync(voiceFile, 'utf8').trim().split('\n').length === 3);
  const alarmDmPrompt = obsPrompts.at(-1)!;
  assert.ok(alarmDmPrompt.includes('最近几轮对话') && alarmDmPrompt.includes('先约定今晚看灯'), 'alarm turn DMing partner must receive recentTurns');
  assert.ok(alarmDmPrompt.includes('本轮对方说') || alarmDmPrompt.includes('闹钟醒来'), 'alarm DM must pass trigger context');

  // Review Fix #3: Proactive turn that already called qq_send before steering user input arrives must settle 'sent' (NOT 'cancelled')!
  toolAction = 'proactive-dm-then-steer';
  cfc.event(owner, { ts: '2026-12-25T12:00:00+08:00', type: 'self_emotional_hook', pulse_v: 0.22, pulse_a: 0.25, reach_impulse: 1.0 });
  now = new Date('2026-12-25T04:30:00.000Z');
  await waitFor(() => JSON.parse(readFileSync(stateFile, 'utf8')).terminal.length >= 1);
  const stAfterSteer = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(stAfterSteer.pending.length, 0);
  assert.equal(stAfterSteer.terminal.at(-1)?.status, 'sent', 'proactive turn that already spokeOut before steering must settle sent, NOT cancelled');
});

test('proactive room replyText followed by mid-turn steer settles sent, and outgoing private DM fails closed without partnerAccounts', async t => {
  const events: string[] = [];
  let steerOnFirstText = true;
  let homeAgent: any;
  let sendPrivateDm = false;

  const { ctx, root, cleanup } = await hostFixture(t, async function* () {
    if (sendPrivateDm) {
      sendPrivateDm = false;
      const id = ToolCallId('dm-unverified');
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id, name: 'dm_unverified', argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'dm_unverified', arguments: '{}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (steerOnFirstText) {
      steerOnFirstText = false;
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: '先在屋里跟你说一声。' };
      homeAgent.steer(native('我正好上线了'));
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '先在屋里跟你说一声。' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    yield* textResponse('嗯，看见你来了。');
  });

  ctx.tools.register(defineTool({
    name: 'dm_unverified', description: 'send dm', parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => content(v) },
    execute: async (_args, toolCtx) => {
      toolCtx.deferContext(channelOutgoingMessage({
        worldId: config.worldId,
        identity: {
          channel: 'qq', accountId: 'bot',
          conversationType: 'private', conversationId: 'stranger-999', speakerId: 'qq:bot',
        },
        messages: [{ type: 'text', text: '帮我查一下单号' }],
        delivery: { status: 'sent', confirmed: 1, total: 1 },
        note: '（已发往QQ私聊）',
      }));
      return 'ok';
    },
  }));

  const store = createArchiveStore({ ...config, root });
  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true })!;
  const runtime = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '墨', partner: 'TA' } },
    isHome: id => id === 'home',
    // Intentionally omit partnerAccounts to verify outgoing private DM fails closed!
    cfcHost: host,
    cfcHostActive: () => true,
    cfc: {
      startTrigger: id => { events.push(`start:${id}`); return true; },
      settleTrigger: (id, outcome) => { events.push(`settle:${id}:${outcome}`); },
      cancelTrigger: id => { events.push(`cancel:${id}`); },
      observeOutput: input => { events.push(`observe:${input.channel}:${Boolean(input.toPartner)}`); return true; },
    },
  });
  await runtime.start();
  cleanup.push(() => runtime.stop().finally(() => store.close()));

  homeAgent = (await ctx.agents.create({
    sessionId: SessionId('home'),
    meta: { agentPreset: 'companion' },
    agentOptions: { provider: 'test', model: 'test' },
  })).agent;

  // 1) Proactive turn outputs visible room replyText (no tool spokeOut), then steering user message arrives before turn/end.
  homeAgent.followup(createUserMessage({
    source: { kind: 'dsh-world-cfc-trigger', worldId: config.worldId, sessionId: homeAgent.id, triggerId: 'trig-reply-steer' },
    content: content('此刻心里有想找对方说点什么的念头。'),
  }));
  await homeAgent.whenIdle();
  assert.ok(events.includes('settle:trig-reply-steer:sent'), `expected settle sent after room replyText, got ${JSON.stringify(events)}`);
  assert.ok(!events.includes('cancel:trig-reply-steer'), `must NOT cancel already-spoken proactive replyText: ${JSON.stringify(events)}`);

  // 2) Alarm turn sending a private DM when partnerAccounts is omitted must NOT set toPartner=true.
  events.length = 0;
  sendPrivateDm = true;
  homeAgent.followup(createUserMessage({
    source: { kind: 'dsh-world-life', alarmWake: true } as any,
    content: content('闹钟醒来'),
  }));
  await homeAgent.whenIdle();
  assert.deepEqual(events, ['observe:alarm:false']);
});
