import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createWorldRuntime } from '../src/runtime.ts';
import { createArchiveStore } from '../src/store.ts';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Seoul' };
const mood = '【此刻心境】有些安静。';
const moods = (request: GenerateOptions) => request.messages.filter(message => message.source?.kind === 'dsh-world-cfc-mood');
const content = (text: string) => [{ type: 'text' as const, text }];
const native = (text: string) => createUserMessage({ source: { kind: 'user' }, content: content(text) });
const chat = (speakerId: string, conversationType: 'private' | 'group') => createUserMessage({
  source: { kind: 'user', identity: { channel: 'qq', accountId: 'bot', conversationId: speakerId, speakerId, conversationType } },
  content: content('你好'),
});

test('home chat receives a single CfC mood across tool steps, but a disabled mood is never replayed', async t => {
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
  let moodOn = true;
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home',
    cfc: { chatMood: () => moodOn ? mood : undefined },
  });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(native('进行两步')); await agent.whenIdle();
  assert.equal(requests.length, 2);
  for (const request of requests) assert.deepEqual(moods(request).map(message => message.content), [content(mood)]);
  const [first, second] = requests;
  assert.equal(moods(first!)[0]?.id, moods(second!)[0]?.id, 'the tool step does not append another mood');
  assert.ok(first!.messages.findIndex(message => message.source?.kind === 'dsh-world-cfc-mood') <
    first!.messages.findIndex(message => message.source?.kind === 'user'), 'the existing mood leads this partner input');
  moodOn = false;
  agent.followup(native('暂停此功能')); await agent.whenIdle();
  assert.deepEqual(moods(requests.at(-1)!), [], 'observe-only/disabled does not expose the previous turn mood');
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
    cfc: { chatMood: () => mood }, partnerAccounts: () => new Set(['qq:partner']),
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
  }
  assert.deepEqual(errors, []);
});
