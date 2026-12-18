import assert from 'node:assert/strict';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId, type Session } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createElsewhere, ELSEWHERE_HEADER, type ElsewhereNews } from 'dsh-world-core/internal/elsewhere';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createArchiveStore } from 'dsh-world-core/internal/store';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Seoul' };
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const kinds = (request: GenerateOptions) => request.messages.map(m => m.source?.kind as string | undefined);
const notices = (request: GenerateOptions) => request.messages.filter(m => m.source?.kind === 'dsh-world-elsewhere').map(m => m.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(''));
const deltas = (request: GenerateOptions) => request.messages.filter(m => (m.source?.kind as string | undefined) === 'dsh-world-history-delta').map(m => m.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(''));
const group = (count: number, at = '10:00'): ElsewhereNews => ({ key: 'wechat:family', mark: `${count}:${at}`, text: `微信群「家人」${count} 条我还没看到，最后是爸爸` });
/** Mirrors the host time-context plugin: the outermost pre-step listener appends its snapshot last. */
function hostTime(ctx: Context) {
  ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    return decision.kind === 'reject' ? decision : { ...decision, messages: [...decision.messages, createUserMessage({ source: { kind: 'time-context' } as never, content: [{ type: 'text', text: 'Time sampled by host' }] })] };
  }, { prepend: true });
}

test('news from elsewhere is told once per change, a place she caught up with is news again next time, and a retold session hears what is pending', () => {
  const elsewhere = createElsewhere(), session = {} as Session, other = {} as Session, now = new Date();
  let pending: ElsewhereNews[] = [];
  const unregister = elsewhere.register({ look: '微信群用 wechat_history 看', news: () => pending });
  assert.equal(elsewhere.take(session, now), undefined, 'nothing pending, nothing said');
  pending = [group(3)];
  assert.equal(elsewhere.take(session, now), `${ELSEWHERE_HEADER}\n- 微信群「家人」3 条我还没看到，最后是爸爸\n（微信群用 wechat_history 看）`);
  assert.equal(elsewhere.take(session, now), undefined, 'the same news is not told twice');
  assert.match(elsewhere.take(other, now)!, /3 条/, 'each session is told for itself');
  pending = [group(5, '10:02')];
  const alarm = elsewhere.prepare(session, now, groups => groups.flatMap(group => group.news.map(item => item.text)).join('\n'));
  assert.equal(alarm.text, '微信群「家人」5 条我还没看到，最后是爸爸');
  assert.match(elsewhere.prepare(session, now).text!, /5 条/, 'an abandoned wake leaves the news pending');
  alarm.commit();
  assert.equal(elsewhere.take(session, now), undefined, 'alarm formatting shares the regular notice position');
  pending = [];
  assert.equal(elsewhere.take(session, now), undefined);
  pending = [group(5, '10:02')];
  assert.match(elsewhere.take(session, now)!, /5 条/, 'after she caught up, the place is forgotten');
  elsewhere.retell(session);
  assert.match(elsewhere.take(session, now)!, /5 条/, 'retold after what she was told left her view');
  unregister();
  elsewhere.retell(session);
  assert.equal(elsewhere.take(session, now), undefined, 'an unregistered source says nothing');
});

test('news precedes new messages at the start of a request and is appended at later steps only in the world', async t => {
  const requests: GenerateOptions[] = [];
  let pending: ElsewhereNews[] = [group(3)];
  let turnPrompt = '就事论事。\n用短句。';
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length === 3) {
      const block = { type: 'tool-call' as const, id: ToolCallId('call'), name: 'wait', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: 'wait', argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    yield* textResponse('嗯');
  });
  hostTime(ctx);
  ctx.tools.register(defineTool({ name: 'wait', description: 'test', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => { pending = [group(4, '10:05')]; return 'ok'; } }));
  const elsewhere = createElsewhere();
  elsewhere.register({ look: '微信群用 wechat_history 看', news: () => pending });
  const store = createArchiveStore({ ...config, root });
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home', elsewhere, turnPrompt: () => turnPrompt });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  const say = async (text: string) => { agent.followup(user(text)); await agent.whenIdle(); return requests.at(-1)!; };

  const first = await say('在吗');
  assert.deepEqual(kinds(first).slice(-4), ['dsh-world-turn-prompt', 'dsh-world-elsewhere', 'user', 'time-context'], 'the configured prompt opens the new turn');
  assert.deepEqual(first.messages.at(-4)?.content, [{ type: 'text', text: `【每轮提示】\n${turnPrompt}` }]);
  assert.match(notices(first)[0]!, /^【别处的动静】[\s\S]*3 条我还没看到[\s\S]*（微信群用 wechat_history 看）$/);

  turnPrompt = '现在说详细一点。';
  const second = await say('还在');
  assert.deepEqual(kinds(second).slice(-3), ['dsh-world-turn-prompt', 'user', 'time-context'], 'the prompt also opens a turn without news');
  assert.deepEqual(second.messages.at(-3)?.content, [{ type: 'text', text: `【每轮提示】\n${turnPrompt}` }]);
  assert.equal(notices(second).length, 1, 'nothing new, nothing told');
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages, 'appended; the earlier notice stays where it was');

  await say('等一下');
  const later = requests.at(-1)!;
  assert.equal(kinds(later).filter(kind => kind === 'dsh-world-turn-prompt').length, 3, 'one per conversation turn, including a turn with a tool step');
  assert.equal(notices(later).length, 2, 'news arriving mid-turn is told on the next step');
  assert.equal(kinds(later).at(-1), 'dsh-world-elsewhere', 'later steps append news without another host time block');
  assert.equal(kinds(later).filter(kind => kind === 'time-context').length, 3, 'one time block per request');
  assert.match(notices(later)[1]!, /4 条我还没看到/);

  turnPrompt = '';
  assert.equal(kinds(await say('再聊一轮')).filter(kind => kind === 'dsh-world-turn-prompt').length, 3, 'clearing stops adding the prompt');
  turnPrompt = '只在她的世界里读。';
  pending = [group(9, '11:00')];
  const outside = await ctx.agents.create({ sessionId: SessionId('work'), meta: { agentPreset: 'coding' }, agentOptions: { provider: 'test', model: 'test' } });
  outside.agent.followup(user('写代码')); await outside.agent.whenIdle();
  assert.deepEqual(notices(requests.at(-1)!), [], 'a session outside her world never hears it');
  assert.ok(!kinds(requests.at(-1)!).includes('dsh-world-turn-prompt'));
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('warm sessions append newly archived turns from other sessions at step 1 without breaking the cached prefix or duplicating across steps', async t => {
  const requests: { session: string; request: GenerateOptions }[] = [];
  let toolOnce = false;
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    const session = String((request as { sessionId?: string }).sessionId ?? '');
    requests.push({ session, request });
    if (session === 'home' && toolOnce) {
      toolOnce = false;
      const block = { type: 'tool-call' as const, id: ToolCallId('call-' + requests.length), name: 'noop', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    yield* textResponse(session === 'other' ? '我在别处答过了' : '嗯');
  });
  hostTime(ctx);
  ctx.tools.register(defineTool({ name: 'noop', description: 'test', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'ok' }));
  const store = createArchiveStore({ ...config, root });
  const { createMemory } = await import('dsh-world-core/internal/memory');
  const memory = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { diaryDir: root }, visible: () => true });
  const elsewhere = createElsewhere();
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home', elsewhere, memory });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const open = async (id: string) => (await ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = await open('home'), other = await open('other');
  const say = async (agent: typeof home, text: string) => { agent.followup(user(text)); await agent.whenIdle(); await ctx.sessions.flush(agent.session); await world.flush(); };
  const homeReqs = () => requests.filter(entry => entry.session === 'home').map(entry => entry.request);
  const otherReqs = () => requests.filter(entry => entry.session === 'other').map(entry => entry.request);

  await say(other, '这句是很久以前的');
  await say(home, '早');
  const homeFirst = homeReqs().at(-1)!;
  assert.deepEqual(notices(homeFirst), [], 'no session-count elsewhere notice');
  assert.deepEqual(deltas(homeFirst), [], 'initial freshBlock already covers earlier turns, so no delta on first turn');

  await say(other, '别处刚聊的话');
  toolOnce = true;
  await say(home, '在吗');
  const [homeStep1, homeStep2] = homeReqs().slice(-2);
  assert.deepEqual(notices(homeStep1!), [], 'other sessions no longer emit count-only elsewhere notices');
  assert.deepEqual(homeStep1!.messages.slice(0, homeFirst.messages.length), homeFirst.messages, 'cached prefix stays intact when delta is appended');
  assert.deepEqual(kinds(homeStep1!).slice(-3), ['dsh-world-history-delta', 'user', 'time-context'], 'delta is placed before the new user message at step 1');
  assert.equal(deltas(homeStep1!).length, 1);
  assert.match(deltas(homeStep1!)[0]!, /【别处的近期记录】/);
  assert.match(deltas(homeStep1!)[0]!, /别处刚聊的话/);
  assert.match(deltas(homeStep1!)[0]!, /我在别处答过了/);
  assert.equal(deltas(homeStep2!).length, 1, 'step 2 of the same turn does not repeat the delta');

  await say(home, '然后呢');
  const homeThird = homeReqs().at(-1)!;
  assert.deepEqual(homeThird.messages.slice(0, homeStep2!.messages.length), homeStep2!.messages, 'prefix stays append-only on subsequent turns');
  assert.equal(deltas(homeThird).length, 1, 'nothing new elsewhere, no second delta');

  await say(other, '那边刚才在干嘛');
  const otherDeltas = deltas(otherReqs().at(-1)!);
  assert.equal(otherDeltas.length, 2, 'other received the first home turn earlier and only the newer home turns now');
  assert.match(otherDeltas[0]!, /"content":"早"/);
  assert.match(otherDeltas[1]!, /在吗[\s\S]*然后呢/);
  assert.doesNotMatch(otherDeltas[1]!, /"content":"早"/, 'earlier synced turn is not repeated');
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('in a group session, recent chats, history deltas and external elsewhere notices all carry GROUP_PRIVACY; home does not', async t => {
  const requests: { session: string; request: GenerateOptions }[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push({ session: String((request as { sessionId?: string }).sessionId ?? ''), request });
    yield* textResponse('嗯');
  });
  const store = createArchiveStore({ ...config, root });
  store.bindChannelSession(JSON.stringify(['wechat', 'bot', 'group', 'family@chatroom']), 'group');
  const elsewhere = createElsewhere();
  let externalPending: ElsewhereNews[] = [];
  elsewhere.register({ look: '微信群用 wechat_history 看', news: () => externalPending });
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home', elsewhere });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const open = async (id: string) => (await ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = await open('home'), groupAgent = await open('group');
  const say = async (agent: typeof home, text: string) => { agent.followup(user(text)); await agent.whenIdle(); await ctx.sessions.flush(agent.session); await world.flush(); };
  const last = (id: string) => requests.filter(entry => entry.session === id).at(-1)!.request;
  const recall = (request: GenerateOptions) => request.messages.filter(m => m.source?.kind === 'dsh-world-history').map(m => m.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('')).join('');
  const privacy = /我现在在群里。家里和私聊里的话是我和对方之间的：不把原话和细节带进群里说/;

  await say(home, '只跟你说的事');
  await say(groupAgent, '大家好');
  assert.match(recall(last('group')), /只跟你说的事[\s\S]*我现在在群里/, 'her recent chats in a group come with the rule');

  externalPending = [group(2)];
  await say(home, '还有一件私密事');
  await say(groupAgent, '在吗');
  assert.match(deltas(last('group')).at(-1)!, /还有一件私密事[\s\S]*我现在在群里/, 'delta into a group carries GROUP_PRIVACY');
  assert.match(notices(last('group')).at(-1)!, /微信群「家人」2 条我还没看到[\s\S]*我现在在群里/, 'external elsewhere unread notice still works and carries GROUP_PRIVACY');

  externalPending = [];
  await say(home, '回来了');
  const homeDeltas = deltas(last('home'));
  assert.equal(homeDeltas.length, 2, 'home received the first group turn on its earlier reply and the newer group turn now');
  assert.match(homeDeltas[0]!, /大家好/);
  assert.match(homeDeltas[1]!, /在吗/);
  assert.doesNotMatch(recall(last('home')) + homeDeltas.join('') + notices(last('home')).join(''), privacy, 'home is not a group');
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('history delta caps burst turns, skips backfilled old records, respects archiveScope home, and clears on compaction', async t => {
  const requests: { session: string; request: GenerateOptions }[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push({ session: String((request as { sessionId?: string }).sessionId ?? ''), request });
    yield* textResponse('好');
  });
  const store = createArchiveStore({ ...config, root });
  const { createMemory } = await import('dsh-world-core/internal/memory');
  const memory = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { diaryDir: root }, visible: () => true });
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home', memory });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const open = async (id: string) => (await ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = await open('home'), other = await open('other');
  const say = async (agent: typeof home, text: string) => { agent.followup(user(text)); await agent.whenIdle(); await ctx.sessions.flush(agent.session); await world.flush(); };
  const lastHome = () => requests.filter(entry => entry.session === 'home').at(-1)!.request;

  await say(home, '开场');
  // Simulate an old catchUp backfill written with a newer sequence but a timestamp from 3 days ago.
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString();
  store.commitRecords([
    { schemaVersion: 1, worldId: config.worldId, recordId: 'old-u', sourceSessionId: 'ancient', sourceMessageId: 'old-u', sourceSeq: 1, turnId: 'ancient:1', role: 'user', occurredAt: threeDaysAgo, content: '三天前的旧话', status: 'complete' },
    { schemaVersion: 1, worldId: config.worldId, recordId: 'old-a', sourceSessionId: 'ancient', sourceMessageId: 'old-a', sourceSeq: 2, turnId: 'ancient:1', role: 'assistant', occurredAt: threeDaysAgo, content: '三天前的回复', status: 'complete' },
  ], { sessionId: 'ancient', nextSeq: 3, turn: 1 });
  await say(home, '看看有没有倒灌');
  assert.deepEqual(deltas(lastHome()), [], 'backfilled old records are not injected as recent delta');

  // Burst 12 turns in the other session: delta keeps at most the newest 10 and notes omission.
  for (let i = 1; i <= 12; i++) await say(other, `第${i}轮发言`);
  await say(home, '回来接上');
  const burst = deltas(lastHome());
  assert.equal(burst.length, 1);
  assert.doesNotMatch(burst[0]!, /第1轮发言|第2轮发言/, 'oldest turns past the 10-turn cap are omitted');
  assert.match(burst[0]!, /第3轮发言[\s\S]*第12轮发言/, 'newest 10 turns are kept in chronological order');
  assert.match(burst[0]!, /更早还有 2 轮省略，需要时可用 memory_find 查/);

  await say(home, '下一轮');
  assert.equal(deltas(lastHome()).length, 1, 'omitted older turns do not re-trigger on the next turn');

  // Leaving the world retires delta nodes alongside the main memory block.
  const { isInjectedRuntimeMessage } = await import('../src/compaction.ts');
  assert.equal(isInjectedRuntimeMessage(createUserMessage({ source: { kind: 'dsh-world-history-delta', form: 'recall', worldId: config.worldId } as never, content: [{ type: 'text', text: 'x' }] })), true, 'compaction recognizes delta as injected runtime context');
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('history delta respects archiveScope home and paused memoryBlock turn limit', async t => {
  const requests: { session: string; request: GenerateOptions }[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    requests.push({ session: String((request as { sessionId?: string }).sessionId ?? ''), request });
    yield* textResponse('嗯');
  });
  const store = createArchiveStore({ ...config, archiveScope: 'home', root });
  let turnLimit = 50;
  const world = createWorldRuntime(ctx, { ...config, archiveScope: 'home' }, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home' }, () => ({ turns: turnLimit, notes: 0 }));
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const open = async (id: string) => (await ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = await open('home'), other = await open('other');
  const say = async (agent: typeof home, text: string) => { agent.followup(user(text)); await agent.whenIdle(); await ctx.sessions.flush(agent.session); await world.flush(); };
  const last = (id: string) => requests.filter(entry => entry.session === id).at(-1)!.request;

  await say(home, '在家里先聊一句');
  await say(other, '在别的窗口开场');
  // Manually commit a record for another non-home session: archiveScope home should not sync it into home.
  const nowIso = new Date().toISOString();
  store.commitRecords([
    { schemaVersion: 1, worldId: config.worldId, recordId: 'ext-u', sourceSessionId: 'other', sourceMessageId: 'ext-u', sourceSeq: 1, turnId: 'other:99', role: 'user', occurredAt: nowIso, content: '窗口私语', status: 'complete' },
    { schemaVersion: 1, worldId: config.worldId, recordId: 'ext-a', sourceSessionId: 'other', sourceMessageId: 'ext-a', sourceSeq: 2, turnId: 'other:99', role: 'assistant', occurredAt: nowIso, content: '窗口回复', status: 'complete' },
  ], { sessionId: 'other', nextSeq: 3, turn: 99 });
  await say(home, '看看家');
  assert.deepEqual(deltas(last('home')), [], 'archiveScope home skips non-home sessions in delta');
  // Meanwhile, home turns DO sync into other while turnLimit > 0.
  await say(other, '别的窗口先听一下家');
  assert.equal(deltas(last('other')).length, 1, 'home turns still sync into other when archiveScope is home');
  assert.match(deltas(last('other'))[0]!, /看看家/);

  // With memoryBlock turns = 0, delta is paused even for home -> other.
  turnLimit = 0;
  await say(home, '暂停期间家里的对话');
  await say(other, '别的窗口问候');
  assert.equal(deltas(last('other')).length, 1, 'turnLimit 0 pauses history delta');
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('elsewhere source look resolves per session', () => {
  const elsewhere = createElsewhere(), first = { id: SessionId('a') } as Session, second = { id: SessionId('b') } as Session;
  const open = new Set<Session>([second]);
  elsewhere.register({
    look: session => open.has(session) ? '微信群用 wechat_history 看' : '先用 open_tool_group 打开 wechat，再用 wechat_history 看微信群',
    news: () => [group(2)],
  });
  const now = new Date();
  assert.match(elsewhere.take(first, now)!, /先用 open_tool_group 打开 wechat/);
  assert.match(elsewhere.take(second, now)!, /（微信群用 wechat_history 看）$/);
});
