import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserMessage, LlmAdapter, ReasoningEffortId, ToolCallId, type GenerateOptions, type Message } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import TokenMeter from '@deepseek-ai/dsh-token-meter';
import { hostFixture, textResponse } from './hostFixture.ts';
import ToolFreeCompaction, { compactionThreshold, extractPriorCheckpoint, foldQuietWakes, hasConversation, normalizeSummaryText, toolFreeMessages, TOOLS_LEAD, toolsUsed } from '../src/compaction.ts';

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
  for (const kept of ['real user request', 'before tool visible text']) assert.ok(text.includes(kept), kept);
  // Same prefix as the last conversation request up to the first removed tool call, so the provider cache applies.
  const last = conversation.at(-1)!.messages;
  const firstTool = last.findIndex(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call'));
  assert.ok(firstTool > 0); assert.deepEqual(request.messages.slice(0, firstTool), last.slice(0, firstTool));
  assert.deepEqual(request.tools, conversation.at(-1)!.tools);
  assert.equal(request.messages.filter(message => message.role === 'assistant').length, 1, 'text around a removed call is rejoined');
  // Structured sections preserve newlines, and the tool is named after the summary without arguments or results.
  assert.deepEqual(result.summary, [{ type: 'text', text: '第一段\n\n第二段\n\n【压缩前用过的工具】work' }]);
  assert.match(JSON.stringify(request.messages.at(-1)), /执行上下文压缩.*当前时间：.*时区：Asia\/Seoul/);
  for (const heading of ['【相处与情绪】', '【已定与已做】', '【未完与约定】', '【最近话头】']) {
    assert.ok(JSON.stringify(request.messages.at(-1)).includes(heading), heading);
  }
  assert.match(JSON.stringify(request.messages.at(-1)), /不要合并、复述或续写此前的旧摘要/);
  assert.match(JSON.stringify(request.messages.at(-1)), /已完成.*未完成/);
  const context = handle.agent.session.deriveMessages();
  assert.ok(!context.some(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call')));
  assert.ok(context.some(message => message.source?.kind === 'compact-checkpoint'), 'checkpoint landed on surface');
  assert.ok(handle.agent.session.snapshotEvents().some(event => event.type === 'tool/result'));
  const audits = handle.agent.session.snapshotEvents().filter(event => event.type === ('plugin:dsh-world/compaction-request' as never));
  assert.equal(audits.length, 1);
  const checkpointText = JSON.stringify(context.find(message => message.source?.kind === 'compact-checkpoint')!.content);
  assert.match(checkpointText, /以下是此前交流的摘要，工具调用过程已省略/);
  assert.doesNotMatch(checkpointText, /<compacted-summary>|<recent-messages>/);
});
test('a later review cannot take the place of a human discussing compression (#256)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { requests.push(request); yield* textResponse('讨论压缩。'); return; }
    yield* textResponse('已读 ' + 'detail '.repeat(100));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC' }).await();
  const { agent } = await ctx.agents.create({ sessionId: SessionId('last-human'), agentOptions: { provider: 'test', model: 'test' } });
  const words = '请解释“现在暂停对话，改为执行上下文压缩”是什么意思？';
  for (const message of [
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'EARLIER' }] }),
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '【引用 {}】\n> NOT_THE_SPEAKER\n' + words }] }),
    createUserMessage({ source: { kind: 'dsh-world-life', reviewWake: true }, content: [{ type: 'text', text: 'REVIEW_TASK' }] }),
  ]) {
    agent.followup(message);
    await agent.whenIdle();
  }
  assert.ok(await ctx.compaction.compactNow(agent, new AbortController().signal));
  assert.equal(requests.length, 1);
  const input = requests[0]!.messages;
  assert.ok(input.slice(0, -1).some(message => JSON.stringify(message.content).includes('REVIEW_TASK')));
  const tail = input.at(-1)!.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');
  assert.match(tail, /^【待整理内容结束】.*不属于用户发言/);
  assert.ok(tail.includes(JSON.stringify(words)));
  assert.doesNotMatch(tail, /EARLIER|NOT_THE_SPEAKER|REVIEW_TASK/);
  const audit = agent.session.snapshotEvents().find(event => event.type === ('plugin:dsh-world/compaction-request' as never));
  assert.ok(audit);
  assert.ok(!JSON.stringify(audit).includes(words), 'no extra copy of the user text in the audit');

  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '【引用 {}】\n> QUOTE_ONLY' }] }));
  await agent.whenIdle();
  assert.ok(await ctx.compaction.compactNow(agent, new AbortController().signal));
  const quoted = JSON.stringify(requests[1]!.messages.at(-1)!.content);
  assert.match(quoted, /没有可引用的正文/);
  assert.doesNotMatch(quoted, /QUOTE_ONLY|EARLIER/);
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
  for (const [index, label] of ['oldest', 'newest'].entries()) {
    const hint = attempts[index + 1]!.split('【待整理内容结束】').at(-1)!;
    assert.ok(hint.includes(JSON.stringify((label + ' ' + '消息内容 '.repeat(650)).slice(0, 80))));
  }
  assert.match(attempts[3]!, /最后一条真人发言在较晚/);
  assert.doesNotMatch(attempts[3]!, /oldest|newest/);
  assert.match(attempts[0]!, /oldest[\s\S]*newest/);
  assert.deepEqual(result?.summary, [{ type: 'text', text: 'combined summary' }]);
  assert.equal(agent.session.surface.replaceGeneration, generation + 1);
});
test('automatic overflow recovery can split one long answered message and retry the next turn', async t => {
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
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'LEFT ' + '消息内容 '.repeat(1300) + ' RIGHT' }] }));
  await agent.whenIdle();
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续聊' }] }));
  await agent.whenIdle();
  assert.equal(conversationAttempts, 3);
  assert.equal(summaryAttempts, 4);
  assert.deepEqual(errors, []);
  assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'compaction/summary').length, 1);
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
test('automatic compaction immediately after a tool result keeps the request valid and omits removed tool arguments', async t => {
  let conversationCalls = 0; const resumed: GenerateOptions[] = [];
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('已记住用户要求，继续完成任务。'); return; }
    if (++conversationCalls === 1) {
      const block = { type: 'tool-call' as const, id: ToolCallId('tail-call'), name: 'work', arguments: '{"secret":"OLD_CALL"}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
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
  assert.ok(resumed[0].messages.some(message => message.source?.kind === 'compact-checkpoint'), 'tool-free engine compacted the turn');
  assert.ok(!resumed[0].messages.some(message => message.role === 'tool' || message.content.some(block => block.type === 'tool-call')), 'no tool call/result tail remains');
});
test('compactionThreshold caps at ratio or contextWindow minus reserved tokens and DSH 0.4 agent/request-finish triggers overflow recovery', async t => {
  assert.equal(compactionThreshold({ contextWindow: 100_000, ratio: 0.75, reserved: 4_000 }), 75_000);
  assert.equal(compactionThreshold({ contextWindow: 100_000, ratio: 0.9, reserved: 20_000 }), 80_000);
  let summaries = 0;
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries++; yield* textResponse('【最近话头】触发溢出恢复。'); return; }
    yield* textResponse('收到');
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: true, timeZone: 'UTC', maxTokens: 128 }).await();
  const { agent } = await ctx.agents.create({ sessionId: SessionId('dsh04-finish'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '需要恢复的对话 ' + '详情 '.repeat(120) }] }));
  await agent.whenIdle();
  const beforeGen = agent.session.surface.replaceGeneration;
  // Simulate DSH 0.4's `agent/request-finish` waterfall event firing inside an open turn.
  agent.session.append('turn/start', { turn: 2 });
  const outcome = await (ctx.waterfall as unknown as (event: string, payload: unknown, fallback: () => Promise<unknown>) => Promise<unknown>)(
    'agent/request-finish',
    {
      agent,
      reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too long' } },
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'passthrough' }),
  );
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } });
  assert.deepEqual(outcome, { kind: 'retry' });
  assert.equal(summaries, 1);
  assert.equal(agent.session.surface.replaceGeneration, beforeGen + 1);
});
test('a later compaction summarizes only the messages since the previous checkpoint without merging prior summaries', async t => {
  const summaries: GenerateOptions[] = [];
  const { ctx } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries.push(request); yield* textResponse(`摘要${summaries.length}`); return; }
    yield* textResponse('reply ' + 'detail '.repeat(100));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('no-merge'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  for (const text of ['first input', 'second input']) {
    handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: text + ' context '.repeat(100) }] })); await handle.agent.whenIdle();
    assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal));
  }
  assert.equal(summaries.length, 2, '1st compaction + 2nd span-only summary (no merge step)');
  const secondInput = JSON.stringify(summaries[1].messages);
  assert.ok(!summaries[1].messages.some(message => message.source?.kind === 'compact-checkpoint'));
  assert.ok(!secondInput.includes('摘要1'), 'earlier checkpoint summary is excluded from summarization input');
  assert.ok(secondInput.includes('second input') && !secondInput.includes('first input'));
  const audits = handle.agent.session.snapshotEvents().filter(event => event.type === ('plugin:dsh-world/compaction-request' as never));
  assert.equal((audits.at(-1) as { data?: { stage?: string } })?.data?.stage, undefined);
  const context = handle.agent.session.deriveMessages().filter(message => message.role !== 'system');
  assert.ok(context.some(message => message.source?.kind === 'compact-checkpoint'));
  assert.match(JSON.stringify(context.find(message => message.source?.kind === 'compact-checkpoint')!.content), /摘要2/);
  assert.doesNotMatch(JSON.stringify(context.find(message => message.source?.kind === 'compact-checkpoint')!.content), /摘要1/);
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
  const checkpoint = JSON.stringify(handle.agent.session.deriveMessages().find(message => message.source?.kind === 'compact-checkpoint')!.content);
  assert.equal(checkpoint.split('以下是此前交流的摘要').length - 1, 1, 'echoed lead is stripped before the Chinese frame adds it once');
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
  assert.match(instruction, /本段没有真人发言/);
  assert.doesNotMatch(instruction, /最后一条用户发言/);
  assert.ok(instruction.includes('以【我的时间】（较早的是【你的时间】）开头的消息是你自己定的闹钟和留给自己的话，不是用户说的话；把它们当作你自己的安排来记，不要算作用户发言。'));
  assert.ok(instruction.includes('以【我的心情值】开头的是已经不用的旧心情快照'), 'mood snapshots left in an older session are not summarized');
  assert.ok(instruction.includes('以【别处的动静】开头的未读计数'), 'news from elsewhere is told again after compaction, so it is not summarized');
});

test('plugin-sourced time-context blocks are excluded from visible conversation during compaction', () => {
  const timeMsg = (source: Record<string, unknown>) => createUserMessage({ source: source as never, content: [{ type: 'text', text: '现在是 2026-11-30T15:11:51+00:00（UTC）。' }] });
  assert.equal(hasConversation([timeMsg({ kind: 'time-context' }), timeMsg({ kind: 'plugin', plugin: 'time-context' })]), false);
  assert.equal(hasConversation([timeMsg({ kind: 'plugin', plugin: 'time-context' }), createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] })]), true);
  assert.equal(hasConversation([createUserMessage({ source: { kind: 'dsh-world-alarm-state', form: 'notice', worldId: 'fish' }, content: [{ type: 'text', text: '【我的闹钟】\n现在没有闹钟。' }] })]), false, 'her alarm state is the plugin telling her the facts, not a conversation');
});

test('normalizeSummaryText keeps structured section newlines and strips echoed legacy lead', () => {
  const normalized = normalizeSummaryText([
    { type: 'text', text: '以下是此前交流的摘要：\n【相处与情绪】轻松。\r\n\r\n\r\n【已定与已做】定了闹钟。  \n' },
  ]);
  assert.equal(normalized, '【相处与情绪】轻松。\n\n【已定与已做】定了闹钟。');
});

test('compaction forwards reasoningEffort only when summarizing on the routed model and the model supports it', async t => {
  const summaries: GenerateOptions[] = [];
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries.push(request); yield* textResponse('摘要内容。'); return; }
    yield* textResponse('收到');
  });
  class EffortAdapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string) {
      return {
        provider, id: model, name: model,
        context: { contextWindow: 1048576 }, defaultMaxTokens: 4096,
        reasoning: { efforts: [{ id: ReasoningEffortId('high'), name: 'High' }] },
      };
    }
    override stream(request: GenerateOptions) {
      return (async function* () {
        if (request.purpose === 'compaction') { summaries.push(request); yield* textResponse('摘要内容。'); return; }
        yield* textResponse('收到');
      })();
    }
  }
  ctx.llm.registerAdapter(['effort'], new EffortAdapter());
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, {
    auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128,
    modelPolicies: [{ provider: 'effort', model: 'other', summarizationProvider: 'test', summarizationModel: 'test' }],
  }).await();

  const supported = await ctx.agents.create({
    sessionId: SessionId('effort-yes'),
    agentOptions: { provider: 'effort', model: 'm1', reasoningEffort: ReasoningEffortId('high') },
  });
  supported.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好 ' + 'context detail '.repeat(120) }] }));
  await supported.agent.whenIdle();
  assert.deepEqual(errors, []);
  assert.ok(await ctx.compaction.compactNow(supported.agent, new AbortController().signal));
  assert.equal(summaries.at(-1)?.reasoningEffort, 'high');

  const rerouted = await ctx.agents.create({
    sessionId: SessionId('effort-rerouted'),
    agentOptions: { provider: 'effort', model: 'other', reasoningEffort: ReasoningEffortId('high') },
  });
  rerouted.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好 ' + 'context detail '.repeat(120) }] }));
  await rerouted.agent.whenIdle();
  assert.deepEqual(errors, []);
  assert.ok(await ctx.compaction.compactNow(rerouted.agent, new AbortController().signal));
  assert.equal(summaries.at(-1)?.reasoningEffort, undefined);
});

test('continuity compaction is off by default, and when enabled passes the latest prior checkpoint separately with 【持续中的状态】 (#250)', async t => {
  const summaries: GenerateOptions[] = [];
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries.push(request); yield* textResponse('【相处与情绪】还好。\n【持续中的状态】还在推进新项目。'); return; }
    yield* textResponse('收到');
  });
  let worldContinuity = false;
  ctx.provide('dshWorldProfile', {
    rooms: new Map([['fish', { path: '/tmp/fish/room', authorize: () => Symbol('ok'), continuityCompaction: () => worldContinuity }]]),
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 256 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('continuity-test'), agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第一轮聊聊项目 ' + 'detail '.repeat(80) }] }));
  await handle.agent.whenIdle();
  assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal));
  assert.equal(summaries.length, 1);
  const offPrompt = summaries[0]!.messages.at(-1)!.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');
  assert.match(offPrompt, /不要合并、复述或续写此前的旧摘要/);
  assert.doesNotMatch(offPrompt, /【持续中的状态】/);

  worldContinuity = true;
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第二轮聊别的 ' + 'detail '.repeat(80) }] }));
  await handle.agent.whenIdle();
  assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal));
  assert.equal(summaries.length, 2);
  const onPrompt = summaries[1]!.messages.at(-1)!.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');
  assert.match(onPrompt, /【持续中的状态】/);
  assert.match(onPrompt, /^【待整理内容结束】.*不属于用户发言/);
  assert.match(onPrompt, /最后一条真人发言.*第二轮聊别的/);
  assert.match(onPrompt, /上一轮摘要[\s\S]*还在推进新项目/);
  assert.doesNotMatch(onPrompt, /不要合并、复述或续写此前的旧摘要/);
  assert.doesNotMatch(onPrompt, /固定使用下面 4 个小节标题/);
  assert.deepEqual(errors, []);
});

test('continuity compaction carries unmentioned commitments across 4 consecutive compactions and preserves 【持续中的状态】 on truncation (#250)', async t => {
  const summaries: GenerateOptions[] = [];
  const rounds = [
    '【未完与约定】周六下午一起看展。\n【持续中的状态】\n- 周六下午和伙伴一起看展。',
    '【最近话头】聊了晚饭。\n【持续中的状态】\n- 周六下午和伙伴一起看展。',
    '【最近话头】聊了天气。\n【持续中的状态】\n- 周六下午和伙伴一起看展。',
    '【最近话头】聊了音乐。\n【持续中的状态】\n- 周六下午和伙伴一起看展。',
  ];
  let idx = 0;
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request);
      yield* textResponse(rounds[Math.min(idx++, rounds.length - 1)]!);
      return;
    }
    yield* textResponse('收到');
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, continuity: true, timeZone: 'UTC', headroomTokens: 0, maxTokens: 256 }).await();
  const handle = await ctx.agents.create({ sessionId: SessionId('continuity-multi'), agentOptions: { provider: 'test', model: 'test' } });

  const topics = ['第1天约定周六下午一起看展 ', '第2天只聊了晚饭 ', '第3天只聊了天气 ', '第4天只聊了音乐 '];
  for (let i = 0; i < topics.length; i++) {
    handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: topics[i]! + 'detail '.repeat(60) }] }));
    await handle.agent.whenIdle();
    assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal));
  }
  assert.equal(summaries.length, 4);
  for (let i = 1; i < 4; i++) {
    const prompt = summaries[i]!.messages.at(-1)!.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');
    assert.match(prompt, /没有再次提及[\s\S]*不要仅因几轮没有新进展就误判为已结束/);
    assert.match(prompt, /上一轮摘要[\s\S]*周六下午和伙伴一起看展/);
    assert.doesNotMatch(prompt, /【压缩前用过的工具】/);
    // Ensure old checkpoints are not duplicated inside the replayed conversation span.
    const priorInSpan = summaries[i]!.messages.slice(0, -1).filter(m => m.source?.kind === 'compact-checkpoint');
    assert.equal(priorInSpan.length, 0);
  }

  const oversized = [
    createUserMessage({
      source: { kind: 'compact-checkpoint' as never },
      content: [{
        type: 'text',
        text: `以下是此前交流的摘要，工具调用过程已省略；请把它当作已知背景，直接接着当前对话继续：\n【已定与已做】${'旧'.repeat(4500)}\n\n【持续中的状态】\n- 周六下午和伙伴一起看展。\n\n【压缩前用过的工具】memory_find`,
      }],
    }),
  ];
  const kept = extractPriorCheckpoint(oversized, 4000);
  assert.ok(Array.from(kept).length <= 4000);
  assert.match(kept, /【持续中的状态】\n- 周六下午和伙伴一起看展。/);
  assert.doesNotMatch(kept, /【压缩前用过的工具】/);
  assert.deepEqual(errors, []);
});
