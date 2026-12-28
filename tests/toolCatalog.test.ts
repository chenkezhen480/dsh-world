import assert from 'node:assert/strict';
import test from 'node:test';
import { CompactionId } from '@deepseek-ai/dsh-compaction';
import { createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createWechatHome } from '../src/ecosystem/wechat/home.ts';
import { createToolCatalog, offerToolGroup } from 'dsh-world-core/internal/toolCatalog';
import { registerScopedTool } from 'dsh-world-core/internal/worldScope';
import { hostFixture, mountCompaction, textResponse } from './hostFixture.ts';

const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const textTool = (name: string, result = 'ok') => defineTool({
  name, description: name, parameters: {},
  output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  execute: async () => result,
});
const toolCall = (name: string, id: string, args: Record<string, unknown> = {}) => async function* () {
  const block = { type: 'tool-call' as const, id: ToolCallId(id), name, arguments: JSON.stringify(args) };
  yield { type: 'block-start' as const, index: 0, blockType: 'tool-call' as const };
  yield { type: 'tool-call-delta' as const, index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
  yield { type: 'block-end' as const, index: 0, block };
  yield { type: 'finish' as const, reason: { kind: 'tool-calls' as const } };
};

test('a registered tool leaves the next model request while its scope condition is false', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  if (!('resolve' in ctx.tools) && !('setRoot' in ctx.tools)) return t.skip('host predates conditional tool declarations');
  const { agent } = await ctx.agents.create({ sessionId: SessionId('scope-condition'), agentOptions: { provider: 'test', model: 'test' } });
  let inside = true;
  cleanup.push(registerScopedTool(agent, textTool('world_only'), () => inside));
  agent.followup(user('inside')); await agent.whenIdle();
  inside = false;
  agent.followup(user('outside')); await agent.whenIdle();
  assert.deepEqual(requests.map(request => request.tools?.some(tool => tool.name === 'world_only') ?? false), [true, false]);
});

test('in-turn compaction keeps opened tools working until turn end, re-opening preserves across turns, and failed compaction leaves them open', async t => {
  const requests: GenerateOptions[] = [];
  let compactMidTurn = false;
  let reopenAfterCompact = false;
  let stepScript: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const { ctx, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('summary'); return; }
    requests.push(request);
    const next = stepScript.shift();
    if (next && request.tools?.some(tool => tool.name === next.name)) {
      yield* toolCall(next.name, `${next.name}-${requests.length}`, next.args)();
      return;
    }
    yield* textResponse('done');
  });
  await mountCompaction(ctx, false);
  const catalog = createToolCatalog(ctx);
  const { agent } = await ctx.agents.create({ sessionId: SessionId('catalog-turn'), agentOptions: { provider: 'test', model: 'test' } });
  const disposePhotos = offerToolGroup(catalog, agent, 'photos', [textTool('list_photos', 'album')], () => true);
  cleanup.push(disposePhotos);

  let compactedDone = false;
  ctx.on('agent/pre-step', async ({ agent: active, step }, next) => {
    if (active === agent && compactMidTurn && step === 2 && !compactedDone) {
      compactedDone = true;
      await ctx.compaction.compactRegion(agent.session.surface.nodes[1]!, agent.session.surface.nodes.at(-1)!, agent);
      if (reopenAfterCompact) {
        stepScript.unshift({ name: 'open_tool_group', args: { group: 'photos' } });
      }
    }
    return next();
  });

  const names = (index: number) => requests[index]?.tools?.map(tool => tool.name) ?? [];
  assert.equal(catalog.isOpen(agent.session, 'photos'), false);

  // Turn 1: open photos, confirm re-calling open_tool_group reports already open, keep open on turn 2.
  stepScript = [{ name: 'open_tool_group', args: { group: 'photos' } }, { name: 'open_tool_group', args: { group: 'photos' } }, { name: 'list_photos' }];
  agent.followup(user('打开相册看看')); await agent.whenIdle();
  assert.equal(catalog.isOpen(agent.session, 'photos'), true);
  const secondOpen = requests[2]?.messages.findLast(m => m.role === 'tool' && m.toolCallId === 'open_tool_group-2')?.content[0];
  assert.equal(secondOpen?.type, 'text');
  assert.match(secondOpen.text, /目录已开启/);

  // Turn 2: failed compaction must not close photos.
  agent.session.append('compaction/end', { compactionId: CompactionId('failed-1'), turn: null, error: 'boom' });
  assert.equal(catalog.isOpen(agent.session, 'photos'), true);
  stepScript = [{ name: 'list_photos' }];
  agent.followup(user('直接看相册')); await agent.whenIdle();
  assert.ok(names(requests.length - 2).includes('list_photos'), 'step 1 of turn 2 uses list_photos without re-opening');

  // Turn 3: mid-turn compaction on step 2 keeps list_photos callable for step 2, then closes at turn/end.
  compactMidTurn = true;
  const beforeTurn3 = requests.length;
  stepScript = [{ name: 'list_photos' }, { name: 'list_photos' }];
  agent.followup(user('压缩那一轮里继续用相册')); await agent.whenIdle();
  assert.ok(names(beforeTurn3 + 1).includes('list_photos'), 'step 2 keeps list_photos after pre-step compaction');
  const step2Result = requests[beforeTurn3 + 2]?.messages.findLast(m => m.role === 'tool' && m.toolCallId === `list_photos-${beforeTurn3 + 2}`)?.content[0];
  assert.deepEqual(step2Result, { type: 'text', text: 'album' }, 'tool executes cleanly in the same turn after mid-turn compaction');
  assert.equal(catalog.isOpen(agent.session, 'photos'), false, 'group closes at turn/end after an in-turn compaction');

  // Turn 4: open photos, hit in-turn compaction on step 2, re-open photos during step 2 -> survives turn/end!
  stepScript = [{ name: 'open_tool_group', args: { group: 'photos' } }];
  agent.followup(user('先打开相册')); await agent.whenIdle();
  assert.equal(catalog.isOpen(agent.session, 'photos'), true);
  compactedDone = false; reopenAfterCompact = true;
  stepScript = [{ name: 'list_photos' }];
  agent.followup(user('压缩后再打开')); await agent.whenIdle();
  assert.equal(catalog.isOpen(agent.session, 'photos'), true, 're-opening after an in-turn compaction keeps the group open after turn/end');
  assert.equal(errors.length, 0);
});

test('WeChat home hint appears only while wechat is closed in the catalog', async t => {
  const requests: GenerateOptions[] = [];
  let nextCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const { ctx, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('summary'); return; }
    requests.push(request);
    const next = nextCalls.shift();
    if (next && request.tools?.some(tool => tool.name === next.name)) {
      yield* toolCall(next.name, `${next.name}-${requests.length}`, next.args)();
      return;
    }
    yield* textResponse('好');
  });
  await mountCompaction(ctx, false);
  const catalog = createToolCatalog(ctx);
  const home = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  cleanup.push(offerToolGroup(catalog, home, 'wechat', [textTool('wechat_send', 'sent')], () => true));
  const wechat = createWechatHome({
    ctx,
    openTools: agent => !catalog.isOpen(agent.session, 'wechat'),
    home: async () => home,
  });
  cleanup.push(wechat.stop);
  const sender = { channel: 'wechat', accountId: 'wxid_bot', conversationType: 'private' as const, conversationId: 'wxid_ken', speakerId: 'wechat:wxid_ken', speakerName: 'Ken' };

  nextCalls = [{ name: 'open_tool_group', args: { group: 'wechat' } }];
  const first = await wechat.ask('第一条微信', sender);
  await home.whenIdle();
  const contextFor = (request: GenerateOptions, id: string) => request.messages
    .filter(m => m.source?.kind === 'dsh-world-channel-context' && 'forMessageId' in m.source && m.source.forMessageId === id)
    .map(m => m.content.filter(b => b.type === 'text').map(b => b.text).join(''))
    .join('\n');
  assert.match(contextFor(requests[0]!, first.id), /先用 open_tool_group 打开 wechat/);

  const secondStart = requests.length;
  const second = await wechat.ask('第二条微信', sender);
  await home.whenIdle();
  assert.equal(contextFor(requests[secondStart]!, second.id), '', 'when wechat is already open, no redundant open_tool_group instruction is injected');

  assert.ok(await ctx.compaction.compactNow(home, new AbortController().signal));
  const thirdStart = requests.length;
  const third = await wechat.ask('压缩后的第三条微信', sender);
  await home.whenIdle();
  assert.match(contextFor(requests[thirdStart]!, third.id), /先用 open_tool_group 打开 wechat/, 'hint returns once compaction closes wechat');
  assert.equal(errors.length, 0);
});

test('offerToolGroup uses caller description and runs beforeOpen before registering group tools', async t => {
  const requests: GenerateOptions[] = [];
  let blocked = true;
  let calls = 0;
  const { ctx, cleanup } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (calls++ === 0) {
      yield* toolCall('open_tool_group', 'open-custom', { group: 'custom_ext' })();
      return;
    }
    yield* textResponse('done');
  });
  const catalog = createToolCatalog(ctx);
  const { agent } = await ctx.agents.create({ sessionId: SessionId('custom-group'), agentOptions: { provider: 'test', model: 'test' } });
  cleanup.push(offerToolGroup(catalog, agent, 'custom_ext', [textTool('custom_ping', 'pong')], () => true, {
    description: 'Custom extension tools',
    beforeOpen() { if (blocked) throw new Error('custom conflict'); },
  }));
  agent.followup(user('try custom')); await agent.whenIdle();
  assert.match(requests[0]!.tools!.find(tool => tool.name === 'open_tool_group')!.description, /custom_ext: Custom extension tools/);
  assert.equal(catalog.isOpen(agent.session, 'custom_ext'), false, 'beforeOpen error prevents opening');
  blocked = false;
  calls = 0;
  agent.followup(user('retry custom')); await agent.whenIdle();
  assert.equal(catalog.isOpen(agent.session, 'custom_ext'), true);
});
