import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import TokenMeter from '@deepseek-ai/dsh-token-meter';
import { hostFixture, textResponse } from './hostFixture.ts';
import ToolFreeCompaction, { compactionThreshold, foldQuietWakes, hasConversation, toolFreeMessages, TOOLS_LEAD, toolsUsed } from '../src/compaction.ts';

test('compaction replays the conversation prefix minus tool calls and results, then commits one paragraph with no tool tail', async t => {
  const summaries: GenerateOptions[] = []; const conversation: GenerateOptions[] = []; let conversationCalls = 0;
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries.push(request); yield* textResponse('第一段\n\n第二段'); return; }
    conversation.push(request);
    if (++conversationCalls === 1) {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'before tool visible text' } };
      const block = { type: 'tool-call' as const, id: ToolCallId('private-call'), name: 'work', arguments: '{"value":"PRIVATE_TOOL_ARGUMENT"}' };
      yield { type: 'block-start', index: 1, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 1, id: block.id, name: 'work', argumentsDelta: block.arguments };
      yield { type: 'block-end', index: 1, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    yield* textResponse('after tool visible text');
  });
  ctx.tools.register(defineTool({ name: 'work', description: 'PRIVATE_TOOL_SCHEMA', parameters: { value: { type: 'string', required: true } }, output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] }, execute: async () => 'PRIVATE_TOOL_RESULT' }));
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'Asia/Seoul', headroomTokens: 0, maxTokens: 128 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('tool-free'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'real user request ' + 'context detail '.repeat(200) }] })); await handle.agent.whenIdle();
  assert.equal(errors.length, 0); assert.equal(conversationCalls, 2);
  const result = await ctx.compaction.compactNow(handle.agent, new AbortController().signal);
  assert.ok(result); assert.equal(summaries.length, 1);
  const request = summaries[0];
  assert.ok(!request.messages.some(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call')));
  const text = JSON.stringify(request.messages);
  for (const removed of ['PRIVATE_TOOL_ARGUMENT', 'PRIVATE_TOOL_RESULT']) assert.ok(!text.includes(removed));
  for (const kept of ['real user request', 'before tool visible text', 'after tool visible text']) assert.ok(text.includes(kept), kept);
  // Same prefix as the last conversation request up to the first removed tool call, so the provider cache applies.
  const last = conversation.at(-1)!.messages;
  const firstTool = last.findIndex(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call'));
  assert.ok(firstTool > 0); assert.deepEqual(request.messages.slice(0, firstTool), last.slice(0, firstTool));
  assert.deepEqual(request.tools, conversation.at(-1)!.tools);
  assert.equal(request.messages.filter(message => message.role === 'assistant').length, 1, 'text around a removed call is rejoined');
  // The tool is named after the summary, without its arguments or its result.
  assert.deepEqual(result.summary, [{ type: 'text', text: '第一段 第二段\n\n【压缩前用过的工具】work' }]);
  assert.match(JSON.stringify(request.messages.at(-1)), /执行上下文压缩.*当前时间：.*时区：Asia\/Seoul/);
  assert.match(JSON.stringify(request.messages.at(-1)), /已完成.*未完成/);
  const context = handle.agent.session.deriveMessages();
  assert.ok(!context.some(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call')));
  assert.equal(context.filter(message => message.role !== 'system').length, 1);
  assert.ok(handle.agent.session.snapshotEvents().some(event => event.type === 'tool/result'));
  assert.ok(handle.agent.session.snapshotEvents().some(event => event.type === 'plugin:dsh-world/compaction-request' as never));
});
test('an oversized summary falls back to smaller requests and commits just one replacement', async t => {
  const attempts: string[] = [];
  let allowMerge = false;
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose !== 'compaction') { yield* textResponse('收到'); return; }
    const text = request.messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n');
    attempts.push(text);
    if (text.length > 6_000) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'summary window exceeded' } } };
      return;
    }
    if (text.includes('oldest') && !text.includes('newest')) { yield* textResponse('old summary'); return; }
    if (text.includes('newest') && !text.includes('oldest')) { yield* textResponse('new summary'); return; }
    assert.match(text, /old summary[\s\S]*new summary/);
    if (!allowMerge) { yield { type: 'finish', reason: { kind: 'max-tokens' } }; return; }
    yield* textResponse('combined summary');
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', maxTokens: 128 }).await();
  const { agent } = await ctx.agents.create({ sessionId: SessionId('oversized-summary'), agentOptions: { provider: 'test', model: 'test' } });
  for (const label of ['oldest', 'newest']) {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: label + ' ' + '消息内容 '.repeat(650) }] }));
    await agent.whenIdle();
  }
  const generation = agent.session.surface.replaceGeneration;
  const original = agent.session.deriveMessages();
  await assert.rejects(ctx.compaction.compactNow(agent, new AbortController().signal));
  assert.equal(agent.session.surface.replaceGeneration, generation);
  assert.deepEqual(agent.session.deriveMessages(), original);
  assert.equal(attempts.length, 4);

  allowMerge = true;
  const result = await ctx.compaction.compactNow(agent, new AbortController().signal);
  assert.equal(attempts.length, 8);
  assert.match(attempts[0]!, /oldest[\s\S]*newest/);
  assert.deepEqual(result?.summary, [{ type: 'text', text: 'combined summary' }]);
  assert.equal(agent.session.surface.replaceGeneration, generation + 1);
});
test('automatic overflow recovery can split one long message and retry the original turn', async t => {
  let conversationAttempts = 0, summaryAttempts = 0;
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') summaryAttempts++;
    else if (++conversationAttempts === 1) { yield* textResponse('先聊一句'); return; }
    const text = request.messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n');
    if (text.length > 6_000) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'window exceeded' } } };
      return;
    }
    if (request.purpose !== 'compaction') { assert.match(text, /first half.*second half/s); yield* textResponse('接着说'); return; }
    yield* textResponse(text.includes('LEFT') ? 'first half' : text.includes('RIGHT') ? 'second half' : 'first half, then second half');
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: true, timeZone: 'UTC', maxTokens: 128 }).await();
  const { agent } = await ctx.agents.create({ sessionId: SessionId('oversized-turn'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '前面的短消息' }] }));
  await agent.whenIdle();
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'LEFT ' + '消息内容 '.repeat(1300) + ' RIGHT' }] }));
  await agent.whenIdle();
  assert.equal(conversationAttempts, 3);
  assert.equal(summaryAttempts, 4);
  assert.deepEqual(errors, []);
  assert.equal(agent.session.surface.replaceGeneration, 1);
});
test('failed or truncated summaries leave the original model context intact', async t => {
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield { type: 'block-end', index: 0, block: { type: 'text', text: 'incomplete summary' } }; yield { type: 'finish', reason: { kind: 'max-tokens' } }; return; }
    yield* textResponse('complete original response');
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('failed-summary'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'original user input' }] })); await handle.agent.whenIdle();
  const before = handle.agent.session.deriveMessages();
  await assert.rejects(ctx.compaction.compactNow(handle.agent, new AbortController().signal), error => error instanceof Error && String(error.cause).includes('truncated'));
  assert.deepEqual(handle.agent.session.deriveMessages(), before);
});
test('summary recovery cannot retry forever when the hook keeps requesting it', { timeout: 3000 }, async t => {
  let requests = 0, recoveries = 0;
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      requests++;
      yield { type: 'finish', reason: { kind: 'max-tokens' } };
    } else yield* textResponse('done');
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  ctx.on('compaction/summary-error', () => { recoveries++; return true; });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('summary-retries'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '保存原文 '.repeat(150) }] }));
  await agent.whenIdle();
  const before = agent.session.deriveMessages();
  await assert.rejects(ctx.compaction.compactNow(agent, new AbortController().signal));
  assert.deepEqual([requests, recoveries], [3, 2]);
  assert.deepEqual(agent.session.deriveMessages(), before);
});
test('automatic compaction immediately after a tool result removes the entire paired tail', async t => {
  let conversationCalls = 0; const resumed: GenerateOptions[] = [];
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('已记住用户要求，继续完成任务。'); return; }
    if (++conversationCalls === 1) {
      const block = { type: 'tool-call' as const, id: ToolCallId('tail-call'), name: 'work', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    resumed.push(request); yield* textResponse('done');
  });
  ctx.tools.register(defineTool({ name: 'work', description: 'test', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'TAIL_TOOL_RESULT' }));
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: true, timeZone: 'UTC', headroomTokens: 0, thresholdRatio: 0.0002, maxTokens: 128 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('tool-tail'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'user facts '.repeat(300) }] })); await handle.agent.whenIdle();
  assert.equal(errors.length, 0, errors.map(error => String((error as { error: Error }).error)).join('\n'));
  assert.equal(resumed.length, 1);
  assert.ok(!resumed[0].messages.some(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call')));
});
test('compaction starts at 75% of the window, and earlier only when a reply would no longer fit', () => {
  const million = 1_048_576;
  assert.equal(compactionThreshold({ contextWindow: million, ratio: 0.75, reserved: 256_000 }), 786_432, 'the usual case: 75% of the window, however large the reply allowance');
  assert.equal(compactionThreshold({ contextWindow: million, ratio: 0.75, reserved: 32_000 }), 786_432);
  assert.equal(compactionThreshold({ contextWindow: 128_000, ratio: 0.75, reserved: 8_000 }), 96_000, 'no fixed headroom is taken off a small window');
  assert.equal(compactionThreshold({ contextWindow: 128_000, ratio: 0.75, reserved: 64_000 }), 64_000, 'a reply allowance above a quarter of the window pulls the trigger down so prompt and reply still fit');
  assert.equal(compactionThreshold({ contextWindow: million, ratio: 0.5, reserved: 0 }), 524_288, 'the ratio stays the one knob');
  assert.throws(() => compactionThreshold({ contextWindow: 100_000, ratio: 0.75, reserved: 100_000 }), /leaves no room/);
});

test('a model that declares no context window is compacted by an assumed window instead of never', async t => {
  const summaries: GenerateOptions[] = []; const conversation: GenerateOptions[] = [];
  const { ctx, errors } = await hostFixture(t, () => textResponse('the fixture adapter is not used here'));
  class Undeclared extends LlmAdapter {
    override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, defaultMaxTokens: 100 }; }
    override stream(request: GenerateOptions) {
      if (request.purpose === 'compaction') { summaries.push(request); return textResponse('摘要'); }
      conversation.push(request); return textResponse('reply');
    }
  }
  ctx.llm.registerAdapter(['undeclared'], new Undeclared());
  await ctx.plugin(TokenMeter).await();
  // The window is assumed to be 4000 tokens here, so 75% of it is 3000.
  await ctx.plugin(ToolFreeCompaction, { auto: true, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128, defaultContextWindow: 4000 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('undeclared'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'undeclared', model: 'any' } });
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'user facts '.repeat(1500) }] })); await handle.agent.whenIdle();
  assert.equal(summaries.length, 0, 'the first request is below the assumed trigger');
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] })); await handle.agent.whenIdle();
  assert.equal(summaries.length, 1, 'with the conversation past 75% of the assumed window, it was compacted before the next request');
  assert.equal(errors.length, 0, errors.map(error => String((error as { error: Error }).error)).join('\n'));
});
test('a later compaction replays the earlier paragraph for merging instead of the shadowed original', async t => {
  const summaries: GenerateOptions[] = [];
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries.push(request); yield* textResponse(`摘要${summaries.length}`); return; }
    yield* textResponse('reply ' + 'detail '.repeat(100));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('merge'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  for (const text of ['first input', 'second input']) {
    handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: text + ' context '.repeat(100) }] })); await handle.agent.whenIdle();
    assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal));
  }
  const replayed = JSON.stringify(summaries[1].messages);
  assert.ok(summaries[1].messages.some(message => message.source?.kind === 'compact-checkpoint' && JSON.stringify(message.content).includes('摘要1')));
  assert.ok(replayed.includes('second input') && !replayed.includes('first input'));
  const context = handle.agent.session.deriveMessages().filter(message => message.role !== 'system');
  assert.equal(context.length, 1); assert.match(JSON.stringify(context[0].content), /摘要2/);
});
test('the tools she used in the compacted span are named once after the summary, each once, without arguments or results', () => {
  let n = 0;
  const call = (name: string, args: object) => ({ type: 'tool-call' as const, id: ToolCallId(`c${++n}`), name, arguments: JSON.stringify(args) });
  const step = (...calls: ReturnType<typeof call>[]) => ({ id: `s${n}`, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '好' }, ...calls] }) as never;
  const outcome = (of: ReturnType<typeof call>) => ({ id: `r${of.id}`, role: 'tool', toolCallId: of.id, source: { kind: 'tool' }, content: [{ type: 'text', text: 'PRIVATE_RESULT' }] }) as never;
  const sent = call('wechat_send', { text: 'PRIVATE_TEXT' }), again = call('wechat_send', { text: '再说一句' }), diary = call('edit', { file_path: 'PRIVATE_PATH' });
  const line = toolsUsed([step(sent), outcome(sent), step(diary, call('plan_next', {})), outcome(diary), step(again), outcome(again)])!;
  assert.equal(line, `${TOOLS_LEAD}edit、plan_next、wechat_send`);
  assert.doesNotMatch(line, /PRIVATE/);
  assert.equal(toolsUsed([step()]), undefined, 'nothing called, nothing said');
});

test('compaction folds consecutive quiet wakes without swallowing a contact or mutating the originals', () => {
  const fromLife = (text: string, marker: 'quietWake' | 'wakeClosing') => createUserMessage({ source: { kind: 'dsh-world-life', [marker]: true }, content: [{ type: 'text', text }] });
  const wake = (text: string) => fromLife(text, 'quietWake');
  const talk = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  const reach = { id: 'reach', role: 'assistant', source: { kind: 'model' }, content: [
    { type: 'tool-call', id: ToolCallId('reach'), name: 'wechat_send', arguments: '{}' },
  ] } as never;
  const first = wake('第一回'), closing = fromLife('收尾提醒', 'wakeClosing'), second = wake('第二回'), contact = talk('我回来了');
  const third = wake('第三回'), fourth = wake('第四回'), fifth = wake('第五回');
  const messages = [first, closing, second, contact, third, reach, fourth, fifth];
  const folded = foldQuietWakes(messages);
  assert.deepEqual(folded.map(message => message.id), [first.id, contact.id, third.id, 'reach', fourth.id]);
  assert.deepEqual(folded[0]?.content, [{ type: 'text', text: '【我的时间】连续 2 次醒来，没收到新消息，别处也没什么动静。' }]);
  assert.deepEqual(first.content, [{ type: 'text', text: '第一回' }]);
  const news = createUserMessage({ source: { kind: 'dsh-world-elsewhere', form: 'notice', worldId: 'fish' }, content: [{ type: 'text', text: '群里有话' }] });
  assert.deepEqual(foldQuietWakes([first, news, second]), [first, news, second]);
});

test('reasoning-only steps left by a removed tool call are dropped, and an echoed summary lead is not doubled', async t => {
  const call = { type: 'tool-call' as const, id: ToolCallId('c'), name: 'send_sticker', arguments: '{}' };
  const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  const step = (text: string) => ({ id: text, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'reasoning', text }, call] }) as never;
  const result = { id: 'r', role: 'tool', toolCallId: call.id, source: { kind: 'tool' }, content: [{ type: 'text', text: 'sent' }] } as never;
  assert.deepEqual(toolFreeMessages([user('hello'), step('pick a sticker'), result, user('again'), step('another'), result]).map(message => message.role), ['user', 'user']);
  const reply = (text: string) => ({ id: text, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }, call] }) as never;
  const update = (text: string) => ({ id: text, role: 'developer', source: { kind: 'memory' }, content: [{ type: 'text', text }] }) as never;
  // DeepSeek Messages refuses an update that no longer follows a user or tool-result turn once the tool result is gone.
  const hello = user('hello');
  assert.deepEqual(toolFreeMessages([update('first'), hello, update('after user'), reply('looking'), result, update('after tool'), reply('found it')]).map(message => message.id),
    [hello.id, 'after user', 'looking']);
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('以下是此前交流的摘要：用户打了招呼。'); return; }
    yield* textResponse('reply ' + 'detail '.repeat(100));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('lead'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('hi ' + 'context '.repeat(100))); await handle.agent.whenIdle();
  const compacted = await ctx.compaction.compactNow(handle.agent, new AbortController().signal);
  assert.deepEqual(compacted?.summary, [{ type: 'text', text: '用户打了招呼。' }]);
  const checkpoint = JSON.stringify(handle.agent.session.deriveMessages().at(-1)!.content);
  assert.equal(checkpoint.split('以下是此前交流的摘要').length - 1, 1);
});
test('her own alarm messages stay in the summarized input and the instruction says they are hers, not the user\'s', async t => {
  const summaries: GenerateOptions[] = [];
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries.push(request); yield* textResponse('她起床了。'); return; }
    yield* textResponse('reply ' + 'detail '.repeat(100));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(createUserMessage({ source: { kind: 'dsh-world-life' }, content: [{ type: 'text', text: '【我的时间】闹钟响了。ALARM_NOTE ' + 'context '.repeat(100) }] })); await handle.agent.whenIdle();
  assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal));
  const input = summaries[0].messages;
  assert.ok(input.some(message => message.source?.kind === 'dsh-world-life' && JSON.stringify(message.content).includes('ALARM_NOTE')));
  const instruction = JSON.stringify(input.find(message => message.source?.kind === 'dsh-world-summary-input')!.content);
  assert.ok(instruction.includes('以【我的时间】（较早的是【你的时间】）开头的消息是你自己定的闹钟和留给自己的话，不是用户说的话；把它们当作你自己的安排来记，不要算作用户发言。'));
  assert.ok(instruction.includes('以【我的心情值】开头的是已经不用的旧心情快照'), 'mood snapshots left in an older session are not summarized');
  assert.ok(instruction.includes('以【别处的动静】开头的未读计数'), 'news from elsewhere is told again after compaction, so it is not summarized');
});

test('plugin-sourced time-context blocks are excluded from visible conversation during compaction', () => {
  const timeMsg = (source: Record<string, unknown>) => createUserMessage({ source: source as never, content: [{ type: 'text', text: '现在是 2026-11-30T15:11:51+00:00（UTC）。' }] });
  assert.equal(hasConversation([timeMsg({ kind: 'time-context' }), timeMsg({ kind: 'plugin', plugin: 'time-context' })]), false);
  assert.equal(hasConversation([timeMsg({ kind: 'plugin', plugin: 'time-context' }), createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] })]), true);
});

test('compaction strips reflection prompts, ignores lone reflection turns, rejoins corrective replies, and keeps quiet-wake folding intact', () => {
  const talk = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  const reflect = createUserMessage({ source: { kind: 'dsh-world-life', reflection: true }, content: [{ type: 'text', text: '**收尾前的念头**\n刚才说的和实际上发生的是一回事吗？' }] });
  const call = { type: 'tool-call' as const, id: ToolCallId('mem'), name: 'memory_find', arguments: '{}' };
  const stepText = (id: string, text: string) => ({ id, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] }) as never;
  const stepCall = (id: string) => ({ id, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'reasoning', text: '查一下' }, call] }) as never;
  const stepEmpty = (id: string) => ({ id, role: 'assistant', source: { kind: 'model' }, content: [] }) as never;
  const result = { id: 'tool-res', role: 'tool', toolCallId: call.id, source: { kind: 'tool' }, content: [{ type: 'text', text: '之前发过两条' }] } as never;

  assert.equal(hasConversation([reflect]), false);
  assert.equal(hasConversation([reflect, stepText('blank', '  \n')]), false);
  assert.equal(hasConversation([createUserMessage({ source: { kind: 'dsh-world-life', alarmWake: true }, content: [{ type: 'text', text: '【我的时间】闹钟响了' }] })]), true);

  const user = talk('你以前发过这条吗');
  const first = stepText('s1', '没有啊');
  const silent = toolFreeMessages([user, first, reflect, stepCall('s2'), result, stepEmpty('s3')]);
  assert.deepEqual(silent, [user, first]);

  const corrected = toolFreeMessages([user, first, reflect, stepCall('s2'), result, stepText('s3', '诶等等，我翻了一下确实发过')]);
  assert.equal(corrected.length, 2);
  assert.equal(corrected[0]?.id, user.id);
  assert.equal(corrected[1]?.role, 'assistant');
  assert.deepEqual(corrected[1]?.content, [{ type: 'text', text: '没有啊' }, { type: 'text', text: '诶等等，我翻了一下确实发过' }]);

  const quiet = (text: string) => createUserMessage({ source: { kind: 'dsh-world-life', quietWake: true }, content: [{ type: 'text', text }] });
  const q1 = quiet('第一次醒来'), q2 = quiet('第二次醒来');
  const folded = foldQuietWakes([q1, stepEmpty('qe1'), reflect, stepEmpty('qe2'), q2, stepEmpty('qe3')]);
  assert.equal(folded.filter(m => m.role === 'user').length, 1);
  assert.deepEqual(folded[0]?.content, [{ type: 'text', text: '【我的时间】连续 2 次醒来，没收到新消息，别处也没什么动静。' }]);
});
