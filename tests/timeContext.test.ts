import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import TokenMeter from '@deepseek-ai/dsh-token-meter';
import ToolFreeCompaction from '../src/compaction.ts';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createTimeNotice, formatTimeContext, isTimeContextSource, isTimeNotice, parseHostTimeSample } from 'dsh-world-core/internal/timeContext';
import { hostFixture, textResponse } from './hostFixture.ts';

test('request time is exactly two lines in the configured zone', () => {
  assert.equal(formatTimeContext(new Date('2026-10-23T12:30:00Z'), 'Asia/Seoul'), '当前时间：2026-10-23T21:30:00+09:00\n时区：Asia/Seoul');
});
test('UTC, fractional offsets and daylight saving follow the named zone', () => {
  for (const [input, zone, expected] of [
    ['2026-10-23T12:30:00Z', 'UTC', '2026-10-23T12:30:00+00:00'],
    ['2026-10-23T12:30:00Z', 'Asia/Kathmandu', '2026-10-23T18:15:00+05:45'],
    ['2026-01-23T12:30:00Z', 'America/New_York', '2026-01-23T07:30:00-05:00'],
    ['2026-07-23T12:30:00Z', 'America/New_York', '2026-07-23T08:30:00-04:00'],
  ]) assert.equal(formatTimeContext(new Date(input), zone), `当前时间：${expected}\n时区：${zone}`);
});

test('the sampled time is converted to config.timeZone and rewritten in place with weekday, holidays, and notice disclaimer', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('好'); });
  const sample = (stamp: string, zone?: string) => `Time sampled while preparing turn 1, step 1: ${stamp}${zone ? `[${zone}]` : ''}\nBrowser time zone: ${zone ?? 'unknown'}.`;
  let text = sample('2026-11-30T07:11:51+08:00', 'Asia/Taipei');
  let sourceKind: 'time-context' | 'plugin' = 'time-context';
  const hostTime = () => ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    if (decision.kind === 'reject') return decision;
    const source = sourceKind === 'plugin'
      ? { kind: 'plugin', plugin: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text }] }
      : { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text }] };
    return { ...decision, messages: [...decision.messages, createUserMessage({ source: source as never, content: [{ type: 'text', text }] })] };
  }, { prepend: true });
  const removeHostTime = hostTime();

  const laConfig = { worldId: 'fish', agentPreset: 'companion', timeZone: 'America/Los_Angeles' };
  const laStore = createArchiveStore({ ...laConfig, root });
  const workspace = new Set<string>();
  const laWorld = createWorldRuntime(ctx, laConfig, laStore, {
    prompt: { names: { companion: '她', partner: '伙伴' } }, isHome: () => false, inWorkspace: id => workspace.has(id),
  });
  await laWorld.start();

  async function ask(id: string, inside = true) {
    const sessionId = SessionId(id);
    const agent = ctx.agents.get(sessionId) ?? (await ctx.agents.create({ sessionId, meta: { agentPreset: laConfig.agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
    if (inside) workspace.add(agent.id);
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }));
    await agent.whenIdle();
    return requests.at(-1)!.messages.at(-1)!;
  }

  // +08:00 Monday 07:11 converts across date line to Sunday 15:11 in America/Los_Angeles.
  const converted = await ask('ordinary');
  const expectedLa = '现在是 2026-11-29T15:11:51-08:00（America/Los_Angeles）。今天是星期日。这是当前时间，不是消息的发送时间。我的时间没有限制，不用着急做什么。';
  assert.deepEqual(converted.content, [{ type: 'text', text: expectedLa }]);
  assert.deepEqual(converted.source, { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text: expectedLa }] });

  removeHostTime();
  hostTime(); // A later preset can load the host clock after the world runtime.
  sourceKind = 'plugin';
  text = 'Time sampled: 2026-11-30T15:11:51.456Z'; // Short form without [zone] and with fractional seconds.
  const pluginMsg = await ask('ordinary');
  assert.deepEqual(pluginMsg.content, [{ type: 'text', text: '现在是 2026-11-30T07:11:51-08:00（America/Los_Angeles）。今天是星期一。这是当前时间，不是消息的发送时间。我的时间没有限制，不用着急做什么。' }]);
  assert.deepEqual((await ask('outside', false)).content, [{ type: 'text', text }]);
  await laWorld.stop();
  await laStore.close();
  assert.deepEqual((await ask('ordinary')).content, [{ type: 'text', text }]);

  // Holidays follow the configured world zone even when the host sample arrives in UTC or another zone.
  const shConfig = { worldId: 'sh', agentPreset: 'companion', timeZone: 'Asia/Shanghai' };
  const shStore = createArchiveStore({ ...shConfig, root });
  const shWorkspace = new Set<string>();
  const shWorld = createWorldRuntime(ctx, shConfig, shStore, {
    prompt: { names: { companion: '她', partner: '伙伴' } }, isHome: () => false, inWorkspace: id => shWorkspace.has(id),
  });
  await shWorld.start(); cleanup.push(() => shWorld.stop().finally(() => shStore.close()));
  async function askSh(id: string) {
    const sessionId = SessionId(id);
    const agent = ctx.agents.get(sessionId) ?? (await ctx.agents.create({ sessionId, meta: { agentPreset: shConfig.agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
    shWorkspace.add(agent.id);
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }));
    await agent.whenIdle();
    return requests.at(-1)!.messages.at(-1)!;
  }

  sourceKind = 'time-context';
  text = sample('2026-12-31T20:00:00-08:00', 'America/Los_Angeles');
  assert.match(JSON.stringify((await askSh('sh-session')).content), /现在是 2027-01-01T12:00:00\+08:00（Asia\/Shanghai）。今天是星期五。今天还是个特殊的日子，是.*。这是当前时间，不是消息的发送时间。我的时间没有限制，不用着急做什么。/);
  text = sample('2026-01-05T12:00:00+08:00', 'Asia/Shanghai');
  assert.deepEqual((await askSh('sh-session')).content, [{ type: 'text', text: '现在是 2026-01-05T12:00:00+08:00（Asia/Shanghai）。今天是星期一。这是当前时间，不是消息的发送时间。我的时间没有限制，不用着急做什么。' }]);
  text = sample('2026-03-03T12:00:00+08:00', 'Asia/Shanghai');
  assert.match(JSON.stringify((await askSh('sh-session')).content), /今天还是个特殊的日子，是元宵节。/);
});

test('time helpers detect sources, parse host samples, and match legacy and new notices', () => {
  assert.equal(isTimeContextSource({ kind: 'time-context' }), true);
  assert.equal(isTimeContextSource({ kind: 'plugin', plugin: 'time-context' }), true);
  assert.equal(isTimeContextSource({ kind: 'plugin', plugin: 'other' }), false);
  assert.equal(isTimeContextSource({ kind: 'user' }), false);

  assert.equal(isTimeNotice('现在是 2026-11-30 23:11:51。我的时间没有限制，不用着急做什么。今天是星期一。'), true);
  assert.equal(isTimeNotice('现在是 2026-11-30T23:11:51+08:00（Asia/Shanghai）。今天是星期一。今天还是个特殊的日子，是元宵节。这是当前时间，不是消息的发送时间。我的时间没有限制，不用着急做什么。'), true);
  assert.equal(isTimeNotice('现在是 2026-11-30 23:11:51。该睡了。'), false);

  const parsedFull = parseHostTimeSample('Time sampled while preparing turn 2, step 3: 2026-11-30T23:11:51.789+08:00[Asia/Taipei]\nMore');
  assert.ok(parsedFull);
  assert.equal(parsedFull.zone, 'Asia/Taipei');
  assert.equal(parsedFull.now.toISOString(), '2026-11-30T15:11:51.789Z');
  const parsedShort = parseHostTimeSample('Time sampled: 2026-11-30T15:11:51Z');
  assert.ok(parsedShort);
  assert.equal(parsedShort.zone, undefined);
  assert.equal(parseHostTimeSample('hello world'), undefined);

});

test('a wrapped DSH time sample is localized without losing its reminder envelope', () => {
  const input = 'Time sampled: 2026-11-30T15:11:51Z[UTC]';
  const source = { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text: input }] };
  const message = createUserMessage({ source: source as never, content: [{ type: 'text', text: `<system-reminder>\n${input}\n</system-reminder>` }] });
  const rewritten = createTimeNotice('Asia/Seoul')(message);
  const notice = '现在是 2026-12-01T00:11:51+09:00（Asia/Seoul）。今天是星期二。这是当前时间，不是消息的发送时间。我的时间没有限制，不用着急做什么。';
  assert.equal(rewritten.id, message.id);
  assert.deepEqual(rewritten.content, [{ type: 'text', text: `<system-reminder>\n${notice}\n</system-reminder>` }]);
  assert.deepEqual(rewritten.source, { ...source, sections: [{ name: 'time-context', text: notice }] });
});

test('runtime injects fallback time only at the start of a request, including alarms', async t => {
  const requests: GenerateOptions[] = [];
  let clockMs = Date.parse('2026-11-30T10:10:00+08:00');
  let emitTool = false;
  let toolAdvanceMs = 0;
  let triggerCompaction = false;
  let callSeq = 0;

  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('已记录。'); return; }
    requests.push(request);
    if (emitTool) {
      emitTool = false;
      const block = { type: 'tool-call' as const, id: ToolCallId(`call-${++callSeq}`), name: 'wait_work', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield* textResponse('好');
  });

  ctx.tools.register(defineTool({
    name: 'wait_work', description: 'test tool', parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    execute: async () => {
      clockMs += toolAdvanceMs;
      return triggerCompaction ? 'done ' + 'context '.repeat(350) : 'ok';
    },
  }));
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: true, timeZone: 'Asia/Shanghai', headroomTokens: 0, thresholdRatio: 0.0002, maxTokens: 128 }).await();

  const config = { worldId: 'fallback', agentPreset: 'companion', timeZone: 'Asia/Shanghai' };
  const store = createArchiveStore({ ...config, root });
  const workspace = new Set<string>();
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '她', partner: '伙伴' } }, isHome: () => false, inWorkspace: id => workspace.has(id),
  }, undefined, undefined, () => clockMs);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));

  const modelSelection = { provider: 'test', model: 'test' };
  const agent = (await ctx.agents.create({ sessionId: SessionId('inside'), meta: { agentPreset: config.agentPreset }, agentOptions: modelSelection })).agent;
  workspace.add(agent.id);
  const timeEvents = () => agent.session.snapshotEvents().filter(event => event.type === 'user/message' && isTimeContextSource(event.data.source));

  // Empty first step must not inject time-context or issue a request.
  const emptyStep = { agent, turn: 1, step: 1, messages: [], signal: new AbortController().signal, modelSelection };
  const emptyDecision = await ctx.waterfall('agent/pre-step', emptyStep, async () => ({ kind: 'enter' as const, messages: [] }));
  assert.equal(emptyDecision.kind, 'enter');
  assert.equal(emptyDecision.messages.length, 0);

  agent.followup(createUserMessage({ source: { kind: 'dsh-world-life' }, content: [{ type: 'text', text: '闹钟响了' }] }));
  await agent.whenIdle();
  assert.equal(requests[0]!.messages.at(-1)?.source?.kind, 'time-context');
  requests.length = 0;

  // The first user message gets fallback time.
  emitTool = true;
  toolAdvanceMs = 5_000;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '开始干活' }] }));
  await agent.whenIdle();
  assert.equal(requests.length, 2);
  const tail1 = requests[0].messages.at(-1)!;
  assert.equal(tail1.source?.kind, 'time-context');
  assert.match(JSON.stringify(tail1.content), /2026-11-30T10:10:00\+08:00（Asia\/Shanghai）/);
  assert.equal(timeEvents().length, 2, 'the alarm and first chat request added one time block each');

  // A tool can run ten minutes without adding another clock block.
  clockMs = Date.parse('2026-11-30T10:30:00+08:00');
  emitTool = true;
  toolAdvanceMs = 10 * 60_000;
  requests.length = 0;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '再等十分钟' }] }));
  await agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[0].messages.at(-1)!.content), /2026-11-30T10:30:00\+08:00/);
  assert.equal(timeEvents().length, 3, 'waiting ten minutes added no continuation time block');

  // Crossing an hour boundary follows the same rule.
  clockMs = Date.parse('2026-11-30T10:58:00+08:00');
  emitTool = true;
  toolAdvanceMs = 4 * 60_000;
  requests.length = 0;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '跨整点了' }] }));
  await agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[0].messages.at(-1)!.content), /2026-11-30T10:58:00\+08:00/);
  assert.equal(timeEvents().length, 4, 'crossing the hour added no continuation time block');

  // A compaction in the same request does not inject a new time block.
  clockMs = Date.parse('2026-11-30T11:15:00+08:00');
  emitTool = true;
  toolAdvanceMs = 1_000;
  triggerCompaction = true;
  requests.length = 0;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '压缩测试 ' + 'detail '.repeat(350) }] }));
  await agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'compaction/end' && event.data.error === undefined));
  assert.equal(timeEvents().length, 5, 'one per request even when a later step compacts');
});
