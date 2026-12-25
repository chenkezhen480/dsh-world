import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createLockedDshPrivateHost } from 'dsh-world-core/internal/cfc/privateOutput';
import { moodLabelZh, renderMood, renderThoughts } from 'dsh-world-core/internal/cfc/mood';
import { createCfcSdk } from 'dsh-world-core/internal/cfc/sdk';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';
import { createLifeRuntime } from 'dsh-world-core/internal/life/runtime';
import { createLifeStore } from 'dsh-world-core/internal/life/lifeStore';
import { isTimeContextSource } from 'dsh-world-core/internal/timeContext';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Seoul' };
const thought = '【最近的念头】\n我想起了昨天的雨。';
const moods = (request: GenerateOptions) => request.messages.filter(message => message.source?.kind === 'dsh-world-cfc-mood');
const content = (text: string) => [{ type: 'text' as const, text }];
const native = (text: string) => createUserMessage({ source: { kind: 'user' }, content: content(text) });

test('deadzone valence emits nothing and strong valence emits symmetric level without mood adjectives', () => {
  const ts = '2026-12-16T14:15:00+08:00';
  const base = createCfcSdk().engine.probe(ts);
  assert.equal(renderMood({ ...base, mood_label: 'quiet_pout', valence: -.23, arousal: -.02 }, { now: Date.parse(ts), moment: { kind: 'chat', gapMs: 5 * 3_600_000 } }), '');
  const probe = { ...base, mood_label: 'quiet_pout', valence: -.50, arousal: -.02 };
  const text = renderMood(probe, { now: Date.parse(ts), moment: { kind: 'chat', gapMs: 5 * 3_600_000 } });
  assert.ok(moodLabelZh(probe.mood_label).length > 0);
  assert.doesNotMatch(text, /委屈|想安静一会儿|难受|有点闷|【此刻心境】/);
  assert.match(text, /效价档位 -2/);
});

test('a scheduled wake keeps the entire original notice and tools, injects dsh-world-cfc-mood once, and consumes pending thoughts', async t => {
  const notice = '这条通知触发了本轮回复。\n\n【我的时间】周三 22:30\n上次留的念头：「不早了，收拾一下准备睡」。\n\n【TA这边】\n距上次收到TA的话过了 14 小时，前面发的话还没回音，屋里挺安静的。';
  const summary = '我还记得傍晚看到的那朵云。';
  const createdAt = '2026-12-16T22:25:00+09:00';
  const recent = renderThoughts([{ createdAt, summary, memoryRefs: [], valence: .1, arousal: .2 }], () => true);
  const alarmMood = renderMood(
    { ...createCfcSdk().engine.probe(createdAt), valence: -.50, arousal: -.10 },
    { now: Date.parse(createdAt), moment: { kind: 'alarm' } },
  );
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length !== 1) { yield* textResponse('好'); return; }
    const block = { type: 'tool-call' as const, id: ToolCallId('alarm-tool'), name: 'wait', arguments: '{}' };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  });
  let tools = 0;
  ctx.tools.register(defineTool({ name: 'wait', description: 'test', parameters: {}, output: {
    schema: { type: 'string' }, render: (_args, text) => content(text),
  }, execute: async () => { tools++; return 'ok'; } }));
  const store = createArchiveStore({ ...config, root });
  let pendingSummary: string | undefined = recent;
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home',
    cfcHost: createLockedDshPrivateHost(ctx.llm, () => true),
    cfc: {
      moodNotice: kind => {
        const text = [pendingSummary, kind === 'alarm' ? alarmMood : undefined].filter(Boolean).join('\n\n');
        if (!text) return;
        return { text, ...(pendingSummary ? { consume: () => { pendingSummary = undefined; } } : {}) };
      },
    },
  });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  const alarm = createUserMessage({ source: { kind: 'dsh-world-life', alarmWake: true }, content: content(notice) });
  agent.followup(alarm); await agent.whenIdle();
  assert.equal(tools, 1);
  assert.equal(requests.length, 2);
  const messages = requests[0]!.messages;
  const original = messages.filter(m => m.id === alarm.id);
  assert.equal(original.length, 1);
  assert.deepEqual(original[0]!.content, content(notice));
  const injected = moods(requests[0]!);
  assert.equal(injected.length, 1);
  assert.deepEqual(injected[0]!.content, content([recent, alarmMood].join('\n\n')));
  const timeIdx = messages.findLastIndex(m => isTimeContextSource(m.source));
  assert.ok(messages.indexOf(original[0]!) < messages.indexOf(injected[0]!) && messages.indexOf(injected[0]!) < timeIdx,
    'dsh-world-cfc-mood sits after the alarm notice and before the time block');
  assert.match(alarmMood, /【醒来节律参考】/);
  assert.doesNotMatch(alarmMood, /新消息|你|【此刻心境】/);
  // Step 2 (tool follow-up) keeps the exact same mood block without duplicating it.
  assert.equal(moods(requests[1]!).length, 1);
  assert.equal(moods(requests[1]!)[0]!.id, injected[0]!.id);
  // The next chat keeps the consumed alarm mood in place so the prefix cache holds, without adding or re-consuming it (#196).
  assert.equal(pendingSummary, undefined);
  agent.followup(native('早上好')); await agent.whenIdle();
  const chatReq = requests.at(-1)!;
  assert.deepEqual(chatReq.messages.slice(0, requests[1]!.messages.length), requests[1]!.messages, 'previous prefix stays intact (#196)');
  assert.equal(moods(chatReq).length, 1);
  assert.equal(moods(chatReq)[0]!.id, injected[0]!.id);
  agent.followup(chat('qq:stranger', 'private')); await agent.whenIdle();
  assert.deepEqual(moods(requests.at(-1)!), []);
  assert.equal(errors.length, 0);
});

test('real temporary alarms and daily schedule wakes inject alarm mood without thoughts and preserve the full notice', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => {
    requests.push(request);
    return textResponse('嗯，我知道了。');
  });
  const worldDir = join(root, 'world');
  await mkdir(worldDir, { recursive: true });
  let now = new Date('2026-12-16T01:00:00.000Z'); // 2026-12-16 10:00 Asia/Seoul
  let pendingTimers: { fn: () => void; at: number }[] = [];
  const timers = {
    set(fn: () => void, ms: number) { const entry = { fn, at: now.getTime() + ms }; pendingTimers.push(entry); return entry; },
    clear(handle: unknown) { pendingTimers = pendingTimers.filter(entry => entry !== handle); },
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
      const due = pendingTimers.filter(entry => entry.at <= now.getTime());
      pendingTimers = pendingTimers.filter(entry => !due.includes(entry));
      for (const entry of due) entry.fn();
    },
  };
  let homeId: string | undefined;
  const sessionIds: string[] = [];
  const ws = { id: 'ws-1', title: 'room', sessionIds, attachSession: async (id: string) => { if (!sessionIds.includes(id)) sessionIds.unshift(id); } };
  const lifeHost = {
    createSession: async (_cwd: string, agentPreset: string) => {
      homeId = (await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent.id;
      sessionIds.unshift(homeId);
      return homeId;
    },
    workspace: async () => ws,
    resolveAgent: async (id: string) => ctx.agents.get(SessionId(id)),
    isArchived: () => false,
    rename: async () => {},
    origin: () => 'http://127.0.0.1:0',
  };
  const partnerFactText = '【TA这边】\n距上次收到TA的话过了 14 小时，前面发的话还没回音，屋里挺安静的。';
  const lifeStore = createLifeStore(worldDir, config.timeZone);
  const cfcFaults: string[] = [];
  const cfc = createWorldCfc({
    worldId: config.worldId, worldDir, timeZone: config.timeZone,
    observeOnly: false, moodPrompt: true, now: () => now,
    alarm: () => life.cfcAlarm(),
    fault: code => cfcFaults.push(code),
  });
  const life = createLifeRuntime({
    ctx, config: { ...config, companionName: '鱼' },
    options: {
      worldDir, roomDir: join(worldDir, 'room'), diaryDir: join(worldDir, 'diary'),
      wikiDir: join(worldDir, 'room', '认识'), noteFile: join(worldDir, 'room', 'note.md'),
      selfFile: join(worldDir, 'room', 'self.md'), schedule: () => ({ review: '23:00', wake: '09:00' }),
      timeZone: config.timeZone, alarmFile: join(worldDir, 'alarm.md'),
    },
    store: lifeStore, host: lifeHost, clock: () => now, timers, cfc,
    alarmJitter: () => 0,
    alarmContext: () => ({ text: '', quiet: true, partnerFact: () => partnerFactText }),
    reviewHasConversations: () => false,
  });
  const store = createArchiveStore({ ...config, root });
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: 'TA' } },
    isHome: id => life.isHome(id),
    cfcHost: createLockedDshPrivateHost(ctx.llm, () => true),
    cfc,
  });
  await world.start();
  cleanup.push(() => { life.stop(); return world.stop().finally(() => store.close()); });
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await life.settled();
      if (homeId) await ctx.agents.get(SessionId(homeId))?.whenIdle();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  await life.start(); timers.advance(0); await settle();
  const afterGreeting = requests.length;

  // 0) Calm fresh state inside deadzone: alarm wake injects zero redundant dsh-world-cfc-mood blocks.
  assert.equal(cfc.moodNotice('alarm'), undefined);

  // Seed a strong emotional event so both alarm wakes sit outside the deadzone and verify prefix-cache preservation.
  const owner = cfc.start()!;
  assert.equal(cfc.event(owner, { ts: '2026-12-16T09:55:00+09:00', type: 'partner_reply', pulse_v: -0.95, pulse_a: 0.85, expect_reply: 0.0 }), true);
  assert.equal(cfc.event(owner, { ts: '2026-12-16T10:00:00+09:00', type: 'self_emotional_hook', pulse_v: -0.95, pulse_a: 0.85, expect_reply: 1.0 }), true);

  // 1) Temporary alarm (planNext) without any prior thoughts: only 【醒来节律参考】 is injected as dsh-world-cfc-mood.
  life.planNext({ after_minutes: 5 }, '不早了，收拾一下准备睡');
  timers.advance(5 * 60_000); await settle();
  const planReq = requests[afterGreeting]!;
  const planOriginal = planReq.messages.find(m => m.source?.kind === 'dsh-world-life' && m.source.alarmWake);
  const planMoods = moods(planReq);
  assert.ok(planOriginal, 'temporary alarm keeps its original life message');
  assert.equal(planMoods.length, 1, 'temporary alarm injects dsh-world-cfc-mood when outside deadzone');
  const planBg = planMoods[0]!;
  const planTime = planReq.messages.findLastIndex(m => isTimeContextSource(m.source));
  assert.ok(planReq.messages.indexOf(planOriginal) < planReq.messages.indexOf(planBg) && planReq.messages.indexOf(planBg) < planTime,
    'injected mood sits after the temporary alarm notice and before the time block');
  const planOriginalText = planOriginal.content.map(b => b.type === 'text' ? b.text : '').join('');
  const planBgText = planBg.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.match(planOriginalText, /【我的时间】/);
  assert.match(planOriginalText, /上次留的念头：「不早了，收拾一下准备睡」。/);
  assert.ok(planOriginalText.includes(partnerFactText));
  assert.match(planBgText, /^【醒来节律参考】/);
  assert.match(planBgText, /不必为此专门发消息。/);
  assert.doesNotMatch(planBgText, /【最近的念头】|【此刻心境】/);
  assert.equal(cfc.moodNotice('chat'), undefined);

  // 2) Daily schedule wake (planDay) keeps the prior mood in place and appends a fresh one (#196).
  const beforeDay = requests.length;
  life.planDay([{ at: '12:00', note: '午间看会儿书' }]);
  timers.advance(115 * 60_000); await settle();
  const dayReq = requests[beforeDay]!;
  const dayOriginal = dayReq.messages.findLast(m => m.source?.kind === 'dsh-world-life' && m.source.alarmWake);
  const dayMoods = moods(dayReq);
  assert.ok(dayOriginal, 'daily schedule wake keeps its original life message');
  assert.deepEqual(dayReq.messages.slice(0, planReq.messages.length), planReq.messages, 'prior alarm mood stays intact for prefix cache (#196)');
  assert.equal(dayMoods.length, 2, 'daily schedule wake appends one fresh dsh-world-cfc-mood');
  const dayBg = dayMoods.at(-1)!;
  assert.notEqual(dayBg.id, planBg.id);
  const dayTime = dayReq.messages.findLastIndex(m => isTimeContextSource(m.source));
  assert.ok(dayReq.messages.indexOf(dayOriginal) < dayReq.messages.indexOf(dayBg) && dayReq.messages.indexOf(dayBg) < dayTime,
    'injected mood sits after the daily schedule notice and before the time block');
  const dayOriginalText = dayOriginal.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.match(dayOriginalText, /上次留的念头：「午间看会儿书」。/);
  assert.ok(dayOriginalText.includes(partnerFactText));
  assert.deepEqual(cfcFaults, []);
  assert.deepEqual(errors, []);
});
const chat = (speakerId: string, conversationType: 'private' | 'group') => createUserMessage({
  source: { kind: 'user', identity: { channel: 'qq', accountId: 'bot', conversationId: speakerId, speakerId, conversationType } },
  content: content('你好'),
});

test('a pending thought precedes the partner, is consumed once and stays appended for prefix cache (#196)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length !== 1) { yield* textResponse('好'); return; }
    const block = { type: 'tool-call' as const, id: ToolCallId('call'), name: 'wait', arguments: '{}' };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  });
  ctx.tools.register(defineTool({ name: 'wait', description: 'test', parameters: {}, output: {
    schema: { type: 'string' }, render: (_args, value) => content(value),
  }, execute: async () => 'ok' }));
  const store = createArchiveStore({ ...config, root });
  let consumed = 0;
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home',
    cfc: { moodNotice: () => consumed ? undefined : { text: thought, consume: () => { consumed++; } } },
  });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(native('进行两步')); await agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.equal(consumed, 1);
  for (const request of requests) assert.deepEqual(moods(request).map(message => message.content), [content(thought)]);
  const [first, second] = requests;
  assert.equal(moods(first!)[0]?.id, moods(second!)[0]?.id, 'the tool step does not append another mood');
  const firstUserIdx = first!.messages.findIndex(message => message.source?.kind === 'user');
  const firstMoodIdx = first!.messages.findIndex(message => message.source?.kind === 'dsh-world-cfc-mood');
  const firstTimeIdx = first!.messages.findLastIndex(message => isTimeContextSource(message.source));
  assert.ok(firstMoodIdx >= 0 && firstMoodIdx < firstUserIdx && firstUserIdx < firstTimeIdx, 'the partner speaks after the private background');
  agent.followup(native('是邻居家的猫，我只是帮忙找。')); await agent.whenIdle();
  const nextReq = requests.at(-1)!;
  assert.deepEqual(nextReq.messages.slice(0, second!.messages.length), second!.messages, 'prior mood stays intact for prefix cache (#196)');
  assert.equal(moods(nextReq).length, 1);
  assert.equal(moods(nextReq)[0]!.id, moods(first!)[0]!.id);
  assert.equal(consumed, 1);
  assert.deepEqual(errors, []);
});

test('the CfC model context is restricted to the home and verified private partner identities', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => {
    requests.push(request); return textResponse('好');
  });
  const store = createArchiveStore({ ...config, root });
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home',
    cfc: { moodNotice: () => ({ text: thought }) }, partnerAccounts: () => new Set(['qq:partner']),
  });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent: home } = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  const { agent: other } = await ctx.agents.create({ sessionId: SessionId('other'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  for (const [agent, message, expected] of [
    [home, native('家内对话'), true],
    [home, chat('qq:partner', 'group'), false],
    [other, native('普通会话'), false],
    [other, chat('qq:stranger', 'private'), false],
    [other, chat('qq:partner', 'private'), true],
    [other, chat('qq:partner', 'group'), false],
  ] as const) {
    agent.followup(message); await agent.whenIdle();
    assert.equal(moods(requests.at(-1)!).length, Number(expected));
    if (agent === home && message.source.kind === 'user' && 'identity' in message.source && message.source.identity.conversationType === 'group') {
      const retirements = home.session.snapshotEvents().flatMap(event => event.type === 'system/message' && event.data.message.content.length === 0 ? [event.data.message] : []);
      assert.ok(retirements.length >= 1, 'crossing from private into group retires the private mood');
      for (const node of retirements) {
        assert.deepEqual((node.source as { sections?: unknown }).sections, [], 'retiring a user notice must carry sections: [] so DSH 0.3 does not rebuild the system prompt (#168)');
      }
    }
  }
  assert.deepEqual(errors, []);
});
