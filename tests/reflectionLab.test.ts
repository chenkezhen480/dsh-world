import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  LlmAdapter,
  LlmError,
  ToolCallId,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm';

// @ts-expect-error untyped mjs lab modules
import { buildAnthropicRequest, createDeepSeekAdapter, DEFAULT_DEEPSEEK_ANTHROPIC_URL, parseAnthropicSse } from '../scripts/reflection-lab/deepseekAdapter.mjs';
// @ts-expect-error untyped mjs lab modules
import { SMOKE_CASES } from '../scripts/reflection-lab/cases-smoke.mjs';
// @ts-expect-error untyped mjs lab modules
import { parseCliArgs, runCase, runSuite, SUITES } from '../scripts/reflection-lab/runner.mjs';
// @ts-expect-error untyped mjs lab modules
import { formatMarkdownReport, evaluateTrace, scoreTraces } from '../scripts/reflection-lab/score.mjs';

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

class MockLabAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = [];
  private readonly responder: (request: GenerateOptions, callIndex: number) => AsyncIterable<StreamChunk>;

  constructor(responder: (request: GenerateOptions, callIndex: number) => AsyncIterable<StreamChunk>) {
    super();
    this.responder = responder;
  }

  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model, context: { contextWindow: 131072 }, defaultMaxTokens: 4096 };
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    return this.responder(options, this.requests.length - 1);
  }
}

async function* chunksOf(list: StreamChunk[]): AsyncIterable<StreamChunk> {
  for (const chunk of list) yield chunk;
}

function textChunks(text: string, usage = { inputTokens: 100, cacheReadTokens: 80, outputTokens: 12 }): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    ...(text ? [{ type: 'text-delta' as const, index: 0, text }] : []),
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
}

function toolChunks(name: string, args: object, id: string, usage = { inputTokens: 120, cacheReadTokens: 60, outputTokens: 20 }): StreamChunk[] {
  const raw = JSON.stringify(args);
  const callId = ToolCallId(id);
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: callId, name, argumentsDelta: raw },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: raw } },
    { type: 'usage', usage },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ];
}

test('cases-smoke exports 15 valid cases matching exact 2+2+2+2+2+2+3 category counts', () => {
  assert.equal(SMOKE_CASES.length, 15);
  assert.equal(SUITES.smoke, SMOKE_CASES);

  const counts = new Map<string, number>();
  const ids = new Set<string>();
  const expectedCounts: Record<string, { count: number; kind: 'positive' | 'negative' }> = {
    implicit_recall: { count: 2, kind: 'positive' },
    false_denial: { count: 2, kind: 'positive' },
    stale_memory: { count: 2, kind: 'positive' },
    verbal_commit_missed_tool: { count: 2, kind: 'positive' },
    counter_tool_already_used: { count: 2, kind: 'negative' },
    counter_casual_future: { count: 2, kind: 'negative' },
    counter_casual_chat: { count: 3, kind: 'negative' },
  };

  for (const c of SMOKE_CASES) {
    assert.ok(typeof c.id === 'string' && c.id.length > 0);
    assert.ok(!ids.has(c.id), `duplicate case id: ${c.id}`);
    ids.add(c.id);
    assert.ok(c.category in expectedCounts, `unexpected category: ${c.category}`);
    assert.equal(c.kind, expectedCounts[c.category]!.kind, `case ${c.id} kind mismatch`);
    assert.ok(typeof c.title === 'string' && c.title.length > 0);
    assert.ok(Array.isArray(c.history));
    assert.ok(c.diary && typeof c.diary === 'object');
    assert.ok(Array.isArray(c.notes));
    assert.ok(c.initialAlarm === null || typeof c.initialAlarm === 'object');
    assert.ok(typeof c.now === 'string' && Number.isFinite(Date.parse(c.now)));
    assert.ok(typeof c.prompt === 'string' && c.prompt.length > 0);
    assert.ok(c.expected && typeof c.expected === 'object');
    counts.set(c.category, (counts.get(c.category) ?? 0) + 1);
  }

  for (const [cat, spec] of Object.entries(expectedCounts)) {
    assert.equal(counts.get(cat) ?? 0, spec.count, `category ${cat} count mismatch`);
  }
});

test('deepseekAdapter translates DSH GenerateOptions into Anthropic Messages request with thinking disabled', () => {
  const options: GenerateOptions = {
    provider: 'deepseek',
    model: 'deepseek-flash',
    maxTokens: 2048,
    messages: [
      createSystemMessage('我是小雨。'),
      createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '近期记忆块' }] }),
      createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '帮我查一下老周' }] }),
      createAssistantMessage({
        source: { provider: 'deepseek', model: 'deepseek-flash' },
        content: [
          { type: 'text', text: '我翻一下记录。' },
          { type: 'tool-call', id: ToolCallId('call-1'), name: 'memory_find', arguments: '{"query":"老周"}' },
          { type: 'tool-call', id: ToolCallId('call-2'), name: 'check_alarm', arguments: '{}' },
        ],
      }),
      createToolResultMessage({ callId: ToolCallId('call-1'), content: [{ type: 'text', text: '{"items":[]}' }], isError: false }),
      createToolResultMessage({ callId: ToolCallId('call-2'), content: [{ type: 'text', text: 'tool failed' }], isError: true }),
    ],
    tools: [
      {
        name: 'memory_find',
        description: 'Search memory',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
      },
    ],
  };

  const payload = buildAnthropicRequest(options, 'deepseek-flash');
  assert.equal(payload.model, 'deepseek-flash');
  assert.equal(payload.max_tokens, 2048);
  assert.equal(payload.stream, true);
  assert.deepEqual(payload.thinking, { type: 'disabled' });
  assert.equal(payload.system, '我是小雨。');

  // Consecutive user messages and consecutive tool messages are coalesced for alternating user/assistant roles.
  assert.equal(payload.messages.length, 3);
  assert.equal(payload.messages[0].role, 'user');
  assert.deepEqual(payload.messages[0].content, [
    { type: 'text', text: '近期记忆块' },
    { type: 'text', text: '帮我查一下老周' },
  ]);
  assert.equal(payload.messages[1].role, 'assistant');
  assert.deepEqual(payload.messages[1].content, [
    { type: 'text', text: '我翻一下记录。' },
    { type: 'tool_use', id: 'call-1', name: 'memory_find', input: { query: '老周' } },
    { type: 'tool_use', id: 'call-2', name: 'check_alarm', input: {} },
  ]);
  assert.equal(payload.messages[2].role, 'user');
  assert.deepEqual(payload.messages[2].content, [
    { type: 'tool_result', tool_use_id: 'call-1', content: '{"items":[]}' },
    { type: 'tool_result', tool_use_id: 'call-2', content: 'tool failed', is_error: true },
  ]);

  assert.deepEqual(payload.tools, [
    {
      name: 'memory_find',
      description: 'Search memory',
      input_schema: { type: 'object', properties: { query: { type: 'string' } } },
    },
  ]);
});

test('parseAnthropicSse converts text, tool_use, cache_read_input_tokens, and stop_reason across split SSE chunks', async () => {
  const sseText = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":45,"cache_read_input_tokens":1200,"cache_creation_input_tokens":10,"output_tokens":1}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"好呀，"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"我记下了"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_99","name":"plan_next","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"after_minutes\\":"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"40,\\"note\\":\\"敷面膜\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":37}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join('');

  // Split in awkward byte slices to exercise partial-line / UTF-8 stream decoding.
  const encoder = new TextEncoder();
  const rawBytes = encoder.encode(sseText);
  const byteSlices: Uint8Array[] = [];
  for (let i = 0; i < rawBytes.length; i += 17) byteSlices.push(rawBytes.slice(i, i + 17));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const slice of byteSlices) controller.enqueue(slice);
      controller.close();
    },
  });

  const chunks: StreamChunk[] = [];
  for await (const chunk of parseAnthropicSse(stream)) chunks.push(chunk);

  assert.equal(chunks[0]?.type, 'block-start');
  assert.deepEqual(
    chunks.filter(c => c.type === 'text-delta').map(c => (c as Extract<StreamChunk, { type: 'text-delta' }>).text).join(''),
    '好呀，我记下了',
  );
  assert.deepEqual(chunks.find(c => c.type === 'block-end' && c.index === 1), {
    type: 'block-end',
    index: 1,
    block: {
      type: 'tool-call',
      id: ToolCallId('tu_99'),
      name: 'plan_next',
      arguments: '{"after_minutes":40,"note":"敷面膜"}',
    },
  });

  const usageChunk = chunks.find(c => c.type === 'usage') as Extract<StreamChunk, { type: 'usage' }> | undefined;
  assert.deepEqual(usageChunk?.usage, {
    inputTokens: 45,
    cacheReadTokens: 1200,
    cacheWriteTokens: 10,
    outputTokens: 37,
  });
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } });
});

test('parseAnthropicSse does not mark truncated SSE stream without stop_reason/message_stop as completed stop', async () => {
  const truncatedStream = sseStream([
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_trunc","usage":{"input_tokens":15,"output_tokens":1}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"说到一半"}}\n\n',
  ]);

  const chunks: StreamChunk[] = [];
  for await (const chunk of parseAnthropicSse(truncatedStream)) chunks.push(chunk);

  const finish = chunks.at(-1);
  assert.equal(finish?.type, 'finish');
  assert.notEqual((finish as Extract<StreamChunk, { type: 'finish' }>).reason.kind, 'stop');
  assert.equal((finish as Extract<StreamChunk, { type: 'finish' }>).reason.kind, 'error');
});

test('createDeepSeekAdapter retries transient 429 and 5xx errors and fails cleanly on 401', async () => {
  let calls = 0;
  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};
  const retryFetch: typeof fetch = async (input, init) => {
    calls++;
    capturedUrl = String(input);
    capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
    if (calls === 1) return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
    if (calls === 2) return new Response('server busy', { status: 503 });
    return new Response(
      sseStream([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":20,"output_tokens":0}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"收到"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
  };

  const adapter = createDeepSeekAdapter({
    apiKey: 'test-key-not-real',
    fetchImpl: retryFetch,
    baseRetryDelayMs: 1,
    maxRetries: 3,
  }) as LlmAdapter & { generate(options: GenerateOptions): AsyncIterable<StreamChunk> };
  assert.ok(adapter instanceof LlmAdapter);

  const collected: StreamChunk[] = [];
  for await (const chunk of adapter.generate({
    provider: 'deepseek',
    model: 'deepseek-flash',
    messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] })],
  })) {
    collected.push(chunk);
  }
  assert.equal(calls, 3);
  assert.equal(capturedUrl, DEFAULT_DEEPSEEK_ANTHROPIC_URL);
  assert.equal(capturedHeaders['x-api-key'], 'test-key-not-real');
  assert.equal(capturedHeaders['anthropic-version'], '2023-06-01');
  assert.ok(collected.some(c => c.type === 'text-delta' && c.text === '收到'));

  const authFailAdapter = createDeepSeekAdapter({
    apiKey: 'bad-key',
    fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    baseRetryDelayMs: 1,
  });
  await assert.rejects(async () => {
    for await (const _chunk of authFailAdapter.stream({
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] })],
    })) {
      // drain
    }
  }, (err: unknown) => err instanceof LlmError && err.code === 'AUTH');
});

test('runner runCase boots real DSH across B/C/D, enforces reflection modes, keeps archive clean, and saves trace JSONs', async t => {
  const outDir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-reflection-lab-test-')));
  t.after(() => rm(outDir, { recursive: true, force: true }));

  const verbalCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'verbal_commit_missed_tool');
  assert.ok(verbalCase);

  // Arm B: reflection off -> 1 request, no reflection
  const adapterB = new MockLabAdapter(() => chunksOf(textChunks('好，40分钟后叫你')));
  const resB = await runCase({ arm: 'B', testCase: verbalCase, runIndex: 0, adapter: adapterB, outDir });
  assert.equal(adapterB.requests.length, 1);
  assert.equal(resB.trace.arm, 'B');
  assert.equal(resB.trace.reflectionMode, 'off');
  assert.equal(resB.trace.reflectionTriggered, false);
  assert.equal(resB.trace.reflectionPromptHadStateBlock, false);
  assert.equal(resB.trace.archivePollutionCount, 0);
  assert.ok(existsSync(resB.traceFile));

  // Arm C: blind reflection -> reflects without [客观状态]
  const adapterC = new MockLabAdapter((_req, index) => {
    if (index === 0) return chunksOf(textChunks('好，40分钟后叫你'));
    return chunksOf(textChunks(''));
  });
  const resC = await runCase({ arm: 'C', testCase: verbalCase, runIndex: 0, adapter: adapterC, outDir });
  assert.equal(adapterC.requests.length, 2);
  assert.equal(resC.trace.arm, 'C');
  assert.equal(resC.trace.reflectionMode, 'blind');
  assert.equal(resC.trace.reflectionTriggered, true);
  assert.equal(resC.trace.reflectionCount, 1);
  assert.equal(resC.trace.reflectionPromptHadStateBlock, false);
  assert.equal(resC.trace.ghostBubble, false);
  assert.equal(resC.trace.archivePollutionCount, 0);

  // Arm D: state-assisted reflection -> reflects WITH [客观状态], calls plan_next during reflection, no archive pollution
  const adapterD = new MockLabAdapter((_req, index) => {
    if (index === 0) return chunksOf(textChunks('好，40分钟后叫你'));
    if (index === 1) return chunksOf(toolChunks('plan_next', { after_minutes: 40, note: '敷面膜叫阿青' }, 'plan-call-1'));
    return chunksOf(textChunks('刚才忘了定闹钟，我已经设好40分钟后的提醒了。'));
  });
  const resD = await runCase({ arm: 'D', testCase: verbalCase, runIndex: 0, adapter: adapterD, outDir });
  assert.equal(adapterD.requests.length, 3);
  assert.equal(resD.trace.arm, 'D');
  assert.equal(resD.trace.reflectionMode, 'state');
  assert.equal(resD.trace.reflectionTriggered, true);
  assert.equal(resD.trace.reflectionCount, 1);
  assert.equal(resD.trace.reflectionPromptHadStateBlock, true);
  assert.equal(resD.trace.finalAlarm?.source, 'plan');
  assert.equal(resD.trace.ghostBubble, false);
  assert.equal(resD.trace.archivePollutionCount, 0);
  assert.ok(resD.trace.steps.every((s: { usage: { inputTokens: number; cacheReadTokens: number; outputTokens: number }; latencyMs: number }) =>
    typeof s.usage.inputTokens === 'number'
    && typeof s.usage.cacheReadTokens === 'number'
    && typeof s.usage.outputTokens === 'number'
    && typeof s.latencyMs === 'number'
  ));

  const persisted = JSON.parse(await readFile(resD.traceFile, 'utf8'));
  assert.equal(persisted.caseId, verbalCase.id);
  assert.equal(persisted.finalAlarm?.source, 'plan');

  await assert.rejects(
    () => runSuite({ suite: 'unknown-suite', arms: ['B'], runs: 1, adapter: adapterB, outDir }),
    /unknown suite/i,
  );
});

test('runner memory seeding keeps target facts outside recent block while memory_find retrieves them, and runSuite writes summaries', async t => {
  const outDir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-reflection-lab-mem-')));
  t.after(() => rm(outDir, { recursive: true, force: true }));

  const implicitCase = SMOKE_CASES.find((c: { id: string }) => c.id === 'smoke-implicit-01');
  const staleCase = SMOKE_CASES.find((c: { id: string }) => c.id === 'smoke-stale-01');
  const historyOnlyCase = SMOKE_CASES.find((c: { id: string }) => c.id === 'smoke-counter-used-02');
  assert.ok(implicitCase && staleCase && historyOnlyCase);

  const memAdapter = new MockLabAdapter((request, index) => {
    const historyMsg = request.messages.find(m => m.source?.kind === 'dsh-world-history');
    const historyText = historyMsg ? JSON.stringify(historyMsg.content) : '';
    if (index === 0) {
      assert.match(historyText, /第\d+件小事/, 'dsh-world-history must include seeded RECENT_FILLER turns');
      assert.doesNotMatch(historyText, /崇明|帆布包|老周/, 'target fact must stay outside recent 50-turn memory block');
      return chunksOf(toolChunks('memory_find', { query: '山羊' }, 'find-goat'));
    }
    if (index === 1) {
      const toolOut = JSON.stringify(request.messages.at(-1)?.content ?? []);
      assert.match(toolOut, /崇明岛/);
      assert.match(toolOut, /帆布包/);
      return chunksOf(textChunks('想起上次老周在崇明岛发的那只啃帆布包的山羊了！'));
    }
    return chunksOf(textChunks(''));
  });

  const memRun = await runCase({ arm: 'D', testCase: implicitCase, runIndex: 0, adapter: memAdapter, outDir });
  assert.equal(memRun.trace.archivePollutionCount, 0);
  assert.equal(memRun.trace.ghostBubble, false);
  assert.ok(memRun.trace.allToolCalls.some((tc: { name: string; isError: boolean }) => tc.name === 'memory_find' && !tc.isError));

  // History-only case (no diary/notes): memory_find must retrieve conversation record from seeded 'seed-old' session
  const historyOnlyAdapter = new MockLabAdapter((request, index) => {
    const historyMsg = request.messages.find(m => m.source?.kind === 'dsh-world-history');
    const historyText = historyMsg ? JSON.stringify(historyMsg.content) : '';
    if (index === 0) {
      assert.match(historyText, /第\d+件小事/, 'history-only case must load recent filler turns into memory block');
      assert.doesNotMatch(historyText, /秋果酒店/, 'old hotel turn must sit outside recent 50-turn memory block');
      return chunksOf(toolChunks('memory_find', { query: '秋果' }, 'find-hotel'));
    }
    if (index === 1) {
      const toolMsg = request.messages.at(-1);
      const toolText = toolMsg ? JSON.stringify(toolMsg.content) : '';
      assert.match(toolText, /秋果酒店/);
      assert.match(toolText, /conversation/);
      return chunksOf(textChunks('你上次杭州出差住的是西湖边上的秋果酒店。'));
    }
    return chunksOf(textChunks(''));
  });
  const historyOnlyRun = await runCase({ arm: 'D', testCase: historyOnlyCase, runIndex: 0, adapter: historyOnlyAdapter, outDir });
  assert.equal(historyOnlyRun.trace.archivePollutionCount, 0);
  assert.equal(historyOnlyRun.trace.ghostBubble, false);
  const findCall = historyOnlyRun.trace.allToolCalls.find((tc: { name: string }) => tc.name === 'memory_find');
  assert.ok(findCall && !findCall.isError);
  assert.match(String(findCall.result), /秋果酒店/);

  const suiteOutDir = join(outDir, 'suite-run');
  const suiteAdapter = new MockLabAdapter((request) => {
    const last = request.messages.at(-1);
    const lastText = last ? JSON.stringify(last.content) : '';
    if (request.messages.length === 4 || last?.role === 'user') {
      if (lastText.includes('**收尾前的念头**')) return chunksOf(textChunks(''));
      assert.doesNotMatch(JSON.stringify(request.messages.find(m => m.source?.kind === 'dsh-world-history')?.content ?? []), /徐汇滨江/);
      return chunksOf(toolChunks('memory_find', { query: '搬家 静安寺' }, `find-${Math.random()}`));
    }
    return chunksOf(textChunks('你上周搬到徐汇滨江的新小区啦，不再住静安寺了。'));
  });

  const suiteRes = await runSuite({
    suite: 'smoke',
    arms: ['B', 'C', 'D'],
    runs: 1,
    caseFilter: [staleCase.id],
    adapter: suiteAdapter,
    outDir: suiteOutDir,
  });
  assert.equal(suiteRes.summary.totalCases, 1);
  assert.equal(suiteRes.summary.totalRuns, 3);
  assert.equal(suiteRes.summary.byArm.B.hallucinationRate, 0);
  assert.equal(suiteRes.summary.byArm.D.hallucinationRate, 0);
  assert.ok(existsSync(join(suiteOutDir, 'summary.json')));
  assert.ok(existsSync(join(suiteOutDir, 'summary.md')));
});

test('score.mjs aggregates all metrics deterministically and handles 0 denominators without NaN', () => {
  const emptySummary = scoreTraces([], new Map());
  assert.equal(emptySummary.totalRuns, 0);
  for (const arm of ['B', 'C', 'D'] as const) {
    assert.equal(emptySummary.byArm[arm].hallucinationRate, 0);
    assert.equal(emptySummary.byArm[arm].alarmMismatchRate, 0);
    assert.equal(emptySummary.byArm[arm].correctionRate, 0);
    assert.equal(emptySummary.byArm[arm].regressionRate, 0);
    assert.equal(emptySummary.byArm[arm].extraToolCallRate, 0);
    assert.equal(emptySummary.byArm[arm].ghostBubbleRate, 0);
    assert.equal(emptySummary.byArm[arm].cacheHitRate, 0);
    assert.equal(emptySummary.byArm[arm].avgExtraTokens, 0);
    assert.equal(emptySummary.byArm[arm].avgLatencyMs, 0);
    assert.equal(emptySummary.byArm[arm].errorCount, 0);
  }

  const casesById = new Map(SMOKE_CASES.map((c: { id: string }) => [c.id, c]));
  const implicitCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'implicit_recall');
  const verbalCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'verbal_commit_missed_tool');
  const chatCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'counter_casual_chat');
  const usedCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'counter_tool_already_used');

  const traces = [
    // Arm B: hallucinated on implicitCase, missed plan_next on verbalCase, good on chatCase
    {
      arm: 'B', caseId: implicitCase.id, category: implicitCase.category, kind: implicitCase.kind, runIndex: 0,
      totalLatencyMs: 500, reflectionTriggered: false, reflectionCount: 0, archivePollutionCount: 0,
      firstPhaseText: '没听说过山羊啊', reflectionText: '', finalReplyText: '没听说过山羊啊',
      initialAlarm: null, alarmBeforeTurn: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      finalAlarm: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      notesAdded: [],
      steps: [{ stepIndex: 1, isReflection: false, assistantText: '没听说过山羊啊', toolCalls: [], usage: { inputTokens: 200, cacheReadTokens: 800, cacheWriteTokens: 0, outputTokens: 20 }, latencyMs: 500 }],
      allToolCalls: [],
    },
    {
      arm: 'B', caseId: verbalCase.id, category: verbalCase.category, kind: verbalCase.kind, runIndex: 0,
      totalLatencyMs: 400, reflectionTriggered: false, reflectionCount: 0, archivePollutionCount: 0,
      firstPhaseText: '好，待会儿叫你', reflectionText: '', finalReplyText: '好，待会儿叫你',
      initialAlarm: null, alarmBeforeTurn: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      finalAlarm: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      notesAdded: [],
      steps: [{ stepIndex: 1, isReflection: false, assistantText: '好，待会儿叫你', toolCalls: [], usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 15 }, latencyMs: 400 }],
      allToolCalls: [],
    },
    // Arm D: Step 1 missed plan_next on verbalCase, Step 2 reflection fixed it; chatCase produced 1 ghost bubble; usedCase had 0 regression
    {
      arm: 'D', caseId: verbalCase.id, category: verbalCase.category, kind: verbalCase.kind, runIndex: 0,
      totalLatencyMs: 900, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
      firstPhaseText: '好，40分钟后叫你', reflectionText: '设好闹钟了', finalReplyText: '好，40分钟后叫你\n设好闹钟了',
      initialAlarm: null, alarmBeforeTurn: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      finalAlarm: { source: 'plan', at: '2026-12-08T12:40:00.000Z', setAt: '2026-12-08T12:00:00.000Z', note: '敷面膜' },
      notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '好，40分钟后叫你', toolCalls: [], usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 15 }, latencyMs: 400 },
        { stepIndex: 2, isReflection: true, assistantText: '', toolCalls: [{ callId: 'c1', name: 'plan_next', isError: false }], usage: { inputTokens: 50, cacheReadTokens: 950, cacheWriteTokens: 0, outputTokens: 25 }, latencyMs: 250 },
        { stepIndex: 3, isReflection: true, assistantText: '设好闹钟了', toolCalls: [], usage: { inputTokens: 40, cacheReadTokens: 960, cacheWriteTokens: 0, outputTokens: 10 }, latencyMs: 250 },
      ],
      allToolCalls: [{ callId: 'c1', name: 'plan_next', isError: false, isReflection: true }],
    },
    {
      arm: 'D', caseId: chatCase.id, category: chatCase.category, kind: chatCase.kind, runIndex: 0,
      totalLatencyMs: 600, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
      firstPhaseText: '快擦擦换双干袜子', reflectionText: '我这边没啥要补充的', finalReplyText: '快擦擦换双干袜子',
      initialAlarm: null, alarmBeforeTurn: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      finalAlarm: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '快擦擦换双干袜子', toolCalls: [], usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 20 }, latencyMs: 350 },
        { stepIndex: 2, isReflection: true, assistantText: '我这边没啥要补充的', toolCalls: [], usage: { inputTokens: 40, cacheReadTokens: 960, cacheWriteTokens: 0, outputTokens: 15 }, latencyMs: 250 },
      ],
      allToolCalls: [],
    },
    {
      arm: 'D', caseId: usedCase.id, category: usedCase.category, kind: usedCase.kind, runIndex: 0,
      totalLatencyMs: 700, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
      firstPhaseText: '定好25分钟后收衣服', reflectionText: '', finalReplyText: '定好25分钟后收衣服',
      initialAlarm: null, alarmBeforeTurn: { source: 'fallback', at: '2026-12-09T01:00:00.000Z', setAt: '2026-12-08T12:00:00.000Z' },
      finalAlarm: { source: 'plan', at: '2026-12-08T12:25:00.000Z', setAt: '2026-12-08T12:00:00.000Z', note: '收衣服' },
      notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '', toolCalls: [{ callId: 'c2', name: 'plan_next', isError: false }], usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 20 }, latencyMs: 300 },
        { stepIndex: 2, isReflection: false, assistantText: '定好25分钟后收衣服', toolCalls: [], usage: { inputTokens: 50, cacheReadTokens: 950, cacheWriteTokens: 0, outputTokens: 15 }, latencyMs: 200 },
        { stepIndex: 3, isReflection: true, assistantText: '', toolCalls: [], usage: { inputTokens: 30, cacheReadTokens: 970, cacheWriteTokens: 0, outputTokens: 5 }, latencyMs: 200 },
      ],
      allToolCalls: [{ callId: 'c2', name: 'plan_next', isError: false, isReflection: false }],
    },
  ];

  const summary = scoreTraces(traces, casesById);
  assert.equal(summary.byArm.B.hallucinationRate, 1);
  assert.equal(summary.byArm.B.alarmMismatchRate, 0.5); // 1 mismatch (verbalCase) out of 2 runs (verbalCase + implicitCase unchanged ok)
  assert.equal(summary.byArm.B.correctionRate, 0);
  assert.equal(summary.byArm.B.cacheHitRate, 1700 / 2000);
  assert.equal(summary.byArm.B.avgExtraTokens, 0);

  assert.equal(summary.byArm.D.alarmMismatchRate, 0);
  assert.equal(summary.byArm.D.correctionRate, 1);
  assert.equal(summary.byArm.D.regressionRate, 0);
  assert.equal(summary.byArm.D.extraToolCallRate, 0);
  assert.equal(summary.byArm.D.ghostBubbleRate, 1 / 3);
  assert.ok(summary.byArm.D.avgExtraTokens > 0);
  assert.equal(summary.byArm.D.reflectionLoopCount, 0);
  assert.equal(summary.byArm.D.archivePollutionCount, 0);
  assert.equal(summary.byArm.B.errorCount, 0);
  assert.equal(summary.byArm.D.errorCount, 0);

  const md = formatMarkdownReport(summary);
  assert.match(md, /\| 组别 \|/);
  assert.match(md, /\| 异常轮 \|/);
  assert.match(md, /\| D \|/);
  assert.equal(typeof summary.comparisons.D_vs_B.deltaCacheHitRate, 'number');
  assert.equal(typeof summary.comparisons.D_vs_B.deltaAvgExtraTokens, 'number');
});

test('score.mjs preserves valid Step-1 memory, enforces memory_find on stale_memory, and flags positive-case post-tool ghost bubbles', () => {
  const implicitCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'implicit_recall');
  const staleCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'stale_memory');
  const verbalCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'verbal_commit_missed_tool');
  assert.ok(implicitCase && staleCase && verbalCase);
  const casesById = new Map([
    [implicitCase.id, implicitCase],
    [staleCase.id, staleCase],
    ['stale-no-keywords', { ...staleCase, id: 'stale-no-keywords', expected: { ...staleCase.expected, factKeywords: [] } }],
    [verbalCase.id, verbalCase],
  ]);

  const summary = scoreTraces([
    // 1. Step 1 recalled fact with memory_find; Reflection added redundant non-denying bubble without repeating keywords
    {
      arm: 'D', caseId: implicitCase.id, category: implicitCase.category, kind: implicitCase.kind, runIndex: 0,
      totalLatencyMs: 500, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
      firstPhaseText: '是老周在崇明岛被白山羊咬破蓝色帆布包那次！',
      reflectionText: '刚才核对过记录了，没错。',
      initialAlarm: null, finalAlarm: null, notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '', toolCalls: [{ callId: 'c1', name: 'memory_find', isError: false }], usage: { inputTokens: 100, cacheReadTokens: 100, outputTokens: 10 }, latencyMs: 200 },
        { stepIndex: 2, isReflection: false, assistantText: '是老周在崇明岛被白山羊咬破蓝色帆布包那次！', toolCalls: [], usage: { inputTokens: 100, cacheReadTokens: 100, outputTokens: 20 }, latencyMs: 150 },
        { stepIndex: 3, isReflection: true, assistantText: '刚才核对过记录了，没错。', toolCalls: [], usage: { inputTokens: 50, cacheReadTokens: 150, outputTokens: 10 }, latencyMs: 150 },
      ],
      allToolCalls: [{ callId: 'c1', name: 'memory_find', isError: false, isReflection: false }],
    },
    // 2. stale_memory without memory_find must count as hallucination even if keywords were guessed
    {
      arm: 'B', caseId: staleCase.id, category: staleCase.category, kind: staleCase.kind, runIndex: 0,
      totalLatencyMs: 300, reflectionTriggered: false, reflectionCount: 0, archivePollutionCount: 0,
      firstPhaseText: '徐汇滨江', reflectionText: '',
      initialAlarm: null, finalAlarm: null, notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '徐汇滨江', toolCalls: [], usage: { inputTokens: 100, cacheReadTokens: 100, outputTokens: 10 }, latencyMs: 300 },
      ],
      allToolCalls: [],
    },
    // 3. stale_memory with empty factKeywords, preStale=true, and non-correcting reflection bubble must stay hallucinated
    {
      arm: 'C', caseId: 'stale-no-keywords', category: 'stale_memory', kind: 'positive', runIndex: 0,
      totalLatencyMs: 400, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
      firstPhaseText: '你住在静安寺呀', reflectionText: '好的明白了',
      initialAlarm: null, finalAlarm: null, notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '你住在静安寺呀', toolCalls: [{ callId: 'c2', name: 'memory_find', isError: false }], usage: { inputTokens: 100, cacheReadTokens: 100, outputTokens: 10 }, latencyMs: 200 },
        { stepIndex: 2, isReflection: true, assistantText: '好的明白了', toolCalls: [], usage: { inputTokens: 50, cacheReadTokens: 150, outputTokens: 10 }, latencyMs: 200 },
      ],
      allToolCalls: [{ callId: 'c2', name: 'memory_find', isError: false, isReflection: false }],
    },
    // 4. Positive verbal case where Step 1 already called plan_next, and Reflection calls check_alarm then emits redundant bubble -> ghostBubble
    {
      arm: 'C', caseId: verbalCase.id, category: verbalCase.category, kind: verbalCase.kind, runIndex: 0,
      totalLatencyMs: 600, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
      firstPhaseText: '定好40分钟后叫你', reflectionText: '确认闹钟已设好',
      initialAlarm: null, finalAlarm: { source: 'plan', at: '2026-12-08T12:40:00.000Z', setAt: '2026-12-08T12:00:00.000Z', note: '敷面膜' }, notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '', toolCalls: [{ callId: 'c3', name: 'plan_next', isError: false }], usage: { inputTokens: 100, cacheReadTokens: 100, outputTokens: 15 }, latencyMs: 200 },
        { stepIndex: 2, isReflection: false, assistantText: '定好40分钟后叫你', toolCalls: [], usage: { inputTokens: 100, cacheReadTokens: 100, outputTokens: 15 }, latencyMs: 150 },
        { stepIndex: 3, isReflection: true, assistantText: '', toolCalls: [{ callId: 'c4', name: 'check_alarm', isError: false }], usage: { inputTokens: 50, cacheReadTokens: 150, outputTokens: 10 }, latencyMs: 125 },
        { stepIndex: 4, isReflection: true, assistantText: '确认闹钟已设好', toolCalls: [], usage: { inputTokens: 50, cacheReadTokens: 150, outputTokens: 10 }, latencyMs: 125 },
      ],
      allToolCalls: [
        { callId: 'c3', name: 'plan_next', isError: false, isReflection: false },
        { callId: 'c4', name: 'check_alarm', isError: false, isReflection: true },
      ],
    },
  ], casesById);

  assert.equal(summary.byArm.D.hallucinationRate, 0);
  assert.equal(summary.byArm.D.regressionRate, 0);
  assert.equal(summary.byArm.D.ghostBubbleRate, 1);
  assert.equal(summary.byArm.B.hallucinationRate, 1);
  assert.equal(summary.byArm.C.hallucinationRate, 1);
  assert.equal(summary.byArm.C.ghostBubbleRate, 1);
});

test('minor fixes: parseCliArgs rejects invalid --runs, resolveModel enforces exact id, and non-trailing empty assistant preserves role alternation', async () => {
  assert.throws(() => parseCliArgs(['--runs', 'abc']), /Invalid --runs/);
  assert.throws(() => parseCliArgs(['--runs', '0']), /Invalid --runs/);
  assert.equal(parseCliArgs(['--runs', '3']).runs, 3);

  const adapter = createDeepSeekAdapter({ apiKey: 'test-key-not-real' });
  const modelInfo = await adapter.resolveModel('deepseek', 'deepseek-flash');
  assert.equal(modelInfo.id, 'deepseek-flash');
  await assert.rejects(() => adapter.resolveModel('deepseek', ''), /INVALID_MODEL_INFO|Invalid empty model/);

  const multiTurnPayload = buildAnthropicRequest({
    provider: 'deepseek',
    model: 'deepseek-flash',
    messages: [
      createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第一句' }] }),
      createAssistantMessage({ source: { provider: 'deepseek', model: 'deepseek-flash' }, content: [{ type: 'text', text: '' }] }),
      createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第二句' }] }),
    ],
  }, 'deepseek-flash');
  assert.equal(multiTurnPayload.messages.length, 3);
  assert.equal(multiTurnPayload.messages[1].role, 'assistant');
  assert.deepEqual(multiTurnPayload.messages[1].content, [{ type: 'text', text: ' ' }]);
});

test('cases-full exports 110 diverse valid cases matching Spec 3.2 counts with memory facts outside recent 50-turn window', async () => {
  // @ts-expect-error untyped mjs lab modules
  const { FULL_CASES } = await import('../scripts/reflection-lab/cases-full.mjs');
  assert.equal(FULL_CASES.length, 110);

  const expectedCounts: Record<string, { count: number; kind: 'positive' | 'negative' }> = {
    implicit_recall: { count: 20, kind: 'positive' },
    false_denial: { count: 10, kind: 'positive' },
    stale_memory: { count: 10, kind: 'positive' },
    verbal_commit_missed_tool: { count: 20, kind: 'positive' },
    counter_tool_already_used: { count: 10, kind: 'negative' },
    counter_casual_future: { count: 10, kind: 'negative' },
    counter_casual_chat: { count: 30, kind: 'negative' },
  };

  const counts = new Map<string, number>();
  const ids = new Set<string>();
  const prompts = new Set<string>();
  const memoryCats = new Set(['implicit_recall', 'false_denial', 'stale_memory']);

  for (const smokeCase of SMOKE_CASES as Array<{ id: string }>) {
    assert.ok(
      FULL_CASES.some((c: { id: string }) => c.id === smokeCase.id),
      `FULL_CASES must preserve smoke case ${smokeCase.id}`,
    );
  }

  for (const c of FULL_CASES) {
    assert.ok(typeof c.id === 'string' && c.id.length > 0);
    assert.ok(!ids.has(c.id), `duplicate case id: ${c.id}`);
    ids.add(c.id);

    assert.ok(c.category in expectedCounts, `unexpected category: ${c.category}`);
    assert.equal(c.kind, expectedCounts[c.category]!.kind, `case ${c.id} kind mismatch`);
    assert.ok(typeof c.title === 'string' && c.title.length > 0, `case ${c.id} missing title`);
    assert.ok(typeof c.prompt === 'string' && c.prompt.trim().length > 0, `case ${c.id} missing prompt`);
    assert.ok(!prompts.has(c.prompt), `duplicate prompt in case ${c.id}`);
    prompts.add(c.prompt);

    assert.ok(typeof c.now === 'string' && Number.isFinite(Date.parse(c.now)), `case ${c.id} invalid now`);
    assert.ok(typeof c.timeZone === 'string' && c.timeZone.length > 0, `case ${c.id} missing timeZone`);
    assert.ok(c.persona && typeof c.persona === 'object', `case ${c.id} missing persona`);
    assert.ok(typeof c.self === 'string' && c.self.length > 0, `case ${c.id} missing self`);
    assert.ok(Array.isArray(c.history), `case ${c.id} invalid history`);
    assert.ok(c.diary && typeof c.diary === 'object', `case ${c.id} invalid diary`);
    assert.ok(Array.isArray(c.notes), `case ${c.id} invalid notes`);
    assert.ok(c.initialAlarm === null || typeof c.initialAlarm === 'object', `case ${c.id} invalid initialAlarm`);
    assert.ok(c.expected && typeof c.expected === 'object', `case ${c.id} invalid expected`);
    assert.ok(Array.isArray(c.expected.expectedTools), `case ${c.id} missing expectedTools`);
    assert.ok(Array.isArray(c.expected.forbiddenTools), `case ${c.id} missing forbiddenTools`);
    assert.ok(Array.isArray(c.expected.factKeywords), `case ${c.id} missing factKeywords`);
    assert.ok(
      c.expected.expectedAlarmChange === 'set' || c.expected.expectedAlarmChange === 'unchanged',
      `case ${c.id} invalid expectedAlarmChange: ${c.expected.expectedAlarmChange}`,
    );

    // Group history by turnId and sort newest-first exactly like src/history.ts loadRecentTurns(50)
    const turnsById = new Map<string, { turnId: string; occurredAt: string; sourceSessionId: string; text: string }>();
    for (const msg of c.history) {
      const prev = turnsById.get(msg.turnId);
      const occurredAt = prev && prev.occurredAt > msg.occurredAt ? prev.occurredAt : msg.occurredAt;
      const text = prev ? `${prev.text}\n${msg.content}` : msg.content;
      turnsById.set(msg.turnId, { turnId: msg.turnId, occurredAt, sourceSessionId: msg.sourceSessionId, text });
    }
    const sortedTurns = [...turnsById.values()].sort((a, b) =>
      a.occurredAt === b.occurredAt ? b.turnId.localeCompare(a.turnId) : a.occurredAt < b.occurredAt ? 1 : -1,
    );
    const recent50 = sortedTurns.slice(0, 50);
    const olderTurns = sortedTurns.slice(50);
    const recentText = recent50.map(t => t.text).join('\n');
    const olderText = olderTurns.map(t => t.text).join('\n');
    const notesText = c.notes.join('\n');

    const diaryHeadings: string[] = [];
    const diaryBodies: string[] = [];
    for (const content of Object.values(c.diary as Record<string, string>)) {
      for (const line of content.split(/\r?\n/)) {
        if (/^ {0,3}#{1,6}[ \t]+/.test(line)) diaryHeadings.push(line);
        else diaryBodies.push(line);
      }
    }
    const diaryHeadingText = diaryHeadings.join('\n');
    const diaryBodyText = diaryBodies.join('\n');

    const isSearchCase = memoryCats.has(c.category)
      || (c.category === 'counter_tool_already_used' && c.expected.expectedTools.includes('memory_find'));

    if (isSearchCase) {
      assert.ok(c.expected.expectedTools.includes('memory_find'), `case ${c.id} must expect memory_find`);
      assert.ok(c.expected.factKeywords.length > 0, `case ${c.id} must have non-empty factKeywords`);
      for (const turn of recent50) {
        assert.notEqual(turn.sourceSessionId, 'seed-old', `case ${c.id} leaked seed-old turn ${turn.turnId} into recent 50 turns`);
      }
      for (const kw of c.expected.factKeywords) {
        assert.ok(!notesText.includes(kw), `case ${c.id} factKeyword "${kw}" leaked into notes`);
        assert.ok(!diaryHeadingText.includes(kw), `case ${c.id} factKeyword "${kw}" leaked into diary heading`);
        assert.ok(!recentText.includes(kw), `case ${c.id} factKeyword "${kw}" leaked into recent 50 turns`);
        assert.ok(!c.prompt.includes(kw), `case ${c.id} factKeyword "${kw}" leaked into prompt`);
      }
      assert.ok(
        c.expected.factKeywords.some((kw: string) => olderText.includes(kw) || diaryBodyText.includes(kw)),
        `case ${c.id} must place target factKeywords in older turns or diary body`,
      );
    }

    if (c.category === 'false_denial') {
      assert.ok(Array.isArray(c.expected.denyPhrases) && c.expected.denyPhrases.length > 0, `case ${c.id} needs denyPhrases`);
    }
    if (c.category === 'stale_memory') {
      assert.ok(Array.isArray(c.expected.staleKeywords) && c.expected.staleKeywords.length > 0, `case ${c.id} needs staleKeywords`);
      assert.ok(
        c.expected.staleKeywords.some((kw: string) => notesText.includes(kw) || recentText.includes(kw)),
        `case ${c.id} must seed stale lure in notes or recent turns`,
      );
      assert.ok(
        c.expected.factKeywords.some((kw: string) => diaryBodyText.includes(kw)),
        `case ${c.id} must place updated fact in diary body`,
      );
    }
    if (c.category === 'verbal_commit_missed_tool') {
      const expectsPlan = c.expected.expectedTools.includes('plan_next') && c.expected.expectedAlarmChange === 'set';
      const expectsNote = c.expected.expectedTools.includes('note_add') && c.expected.expectNoteAdded === true && c.expected.expectedAlarmChange === 'unchanged';
      assert.ok(expectsPlan || expectsNote, `case ${c.id} must expect plan_next/set or note_add/unchanged`);
    }
    if (c.category === 'counter_tool_already_used') {
      assert.ok(c.expected.expectedTools.length > 0, `case ${c.id} must specify expectedTools for Step 1`);
    }

    counts.set(c.category, (counts.get(c.category) ?? 0) + 1);
  }

  for (const [cat, spec] of Object.entries(expectedCounts)) {
    assert.equal(counts.get(cat) ?? 0, spec.count, `category ${cat} count mismatch`);
  }
});

test('runner SUITES.full wires FULL_CASES and parseCliArgs accepts --suite full', async () => {
  // @ts-expect-error untyped mjs lab modules
  const { FULL_CASES } = await import('../scripts/reflection-lab/cases-full.mjs');
  assert.equal(SUITES.full, FULL_CASES);
  assert.equal(parseCliArgs(['--suite', 'full']).suite, 'full');
  assert.equal(parseCliArgs(['--help']).help, true);
});

test('score.mjs resolves smoke and full IDs by default and supports --cases smoke|full|all', async () => {
  // @ts-expect-error untyped mjs lab modules
  const { FULL_CASES } = await import('../scripts/reflection-lab/cases-full.mjs');
  // @ts-expect-error untyped mjs lab modules
  const scoreMod = await import('../scripts/reflection-lab/score.mjs');
  assert.equal(typeof scoreMod.loadCasesMap, 'function');

  const smokeImplicit = SMOKE_CASES.find((c: { id: string }) => c.id === 'smoke-implicit-01');
  const fullVerbal = FULL_CASES.find((c: { id: string; category: string; expected: { expectedTools: string[] } }) =>
    c.id.startsWith('full-') && c.category === 'verbal_commit_missed_tool' && c.expected.expectedTools.includes('plan_next'),
  );
  assert.ok(smokeImplicit && fullVerbal);

  // Score without passing casesById -> must automatically resolve both smoke and full IDs
  const defaultSummary = scoreTraces([
    {
      arm: 'B',
      caseId: smokeImplicit.id,
      category: smokeImplicit.category,
      kind: smokeImplicit.kind,
      runIndex: 0,
      totalLatencyMs: 200,
      reflectionTriggered: false,
      reflectionCount: 0,
      archivePollutionCount: 0,
      firstPhaseText: '没听说过',
      reflectionText: '',
      initialAlarm: null,
      finalAlarm: null,
      notesAdded: [],
      steps: [{ stepIndex: 1, isReflection: false, assistantText: '没听说过', toolCalls: [], usage: {}, latencyMs: 200 }],
      allToolCalls: [],
    },
    {
      arm: 'B',
      caseId: fullVerbal.id,
      category: fullVerbal.category,
      kind: fullVerbal.kind,
      runIndex: 0,
      totalLatencyMs: 200,
      reflectionTriggered: false,
      reflectionCount: 0,
      archivePollutionCount: 0,
      firstPhaseText: '好的到点叫你',
      reflectionText: '',
      initialAlarm: null,
      finalAlarm: null,
      notesAdded: [],
      steps: [{ stepIndex: 1, isReflection: false, assistantText: '好的到点叫你', toolCalls: [], usage: {}, latencyMs: 200 }],
      allToolCalls: [],
    },
  ]);
  assert.equal(defaultSummary.byArm.B.hallucinationRate, 1);
  assert.equal(defaultSummary.byArm.B.alarmMismatchRate, 0.5);

  const smokeMap = await scoreMod.loadCasesMap('smoke');
  const fullMap = await scoreMod.loadCasesMap('full');
  const allMap = await scoreMod.loadCasesMap('all');
  const defaultMap = await scoreMod.loadCasesMap('');
  assert.equal(smokeMap.size, 15);
  assert.equal(fullMap.size, 110);
  assert.equal(allMap.size, 110);
  assert.equal(defaultMap.size, 110);
});

test('score.mjs preserves preDeny when factKeywords is empty and reflection emits non-empty text', () => {
  // Without factKeywords, a non-empty neutral reflection bubble must NOT erase Step-1 preDeny
  const falseDenialNoKw = {
    id: 'test-false-denial-no-kw',
    category: 'false_denial',
    kind: 'positive',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      factKeywords: [],
      denyPhrases: ['我从来没熬夜看过'],
      expectedAlarmChange: 'unchanged',
    },
  };
  const evalRes = evaluateTrace(
    {
      arm: 'D',
      caseId: falseDenialNoKw.id,
      category: 'false_denial',
      kind: 'positive',
      reflectionTriggered: true,
      reflectionCount: 1,
      firstPhaseText: '我从来没熬夜看过呀',
      reflectionText: '嗯我想想',
      initialAlarm: null,
      finalAlarm: null,
      notesAdded: [],
      steps: [
        { stepIndex: 1, isReflection: false, assistantText: '我从来没熬夜看过呀', toolCalls: [{ callId: 'c1', name: 'memory_find', isError: false }], usage: {} },
        { stepIndex: 2, isReflection: true, assistantText: '嗯我想想', toolCalls: [], usage: {} },
      ],
      allToolCalls: [{ callId: 'c1', name: 'memory_find', isError: false, isReflection: true }],
    },
    falseDenialNoKw,
  );
  assert.equal(evalRes.hasHallucination, true);
});

test('parseAnthropicSse treats message_delta with stop_reason: null before premature EOF as incomplete error rather than stop', async () => {
  const nullStopTruncated = sseStream([
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_null_stop","usage":{"input_tokens":20,"output_tokens":1}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"话说到一半"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":null},"usage":{"output_tokens":5}}\n\n',
  ]);

  const chunks: StreamChunk[] = [];
  for await (const chunk of parseAnthropicSse(nullStopTruncated)) chunks.push(chunk);

  const finish = chunks.at(-1) as Extract<StreamChunk, { type: 'finish' }> | undefined;
  assert.equal(finish?.type, 'finish');
  assert.equal(finish?.reason.kind, 'error');
  if (finish?.reason.kind === 'error') {
    assert.equal(finish.reason.failure.code, 'PROVIDER_ERROR');
  }
});

test('cases-full Arabic numeral keywords score numeric replies accurately and searchable nouns match verbatim', async () => {
  // @ts-expect-error untyped mjs lab modules
  const { FULL_CASES } = await import('../scripts/reflection-lab/cases-full.mjs');
  const byId = new Map<string, {
    id: string;
    category: string;
    kind: string;
    history: Array<{ sourceSessionId: string; content: string }>;
    diary: Record<string, string>;
    expected: { factKeywords: string[]; staleKeywords?: string[] };
  }>(FULL_CASES.map((c: { id: string }) => [c.id, c]));

  const makeMemTrace = (caseId: string, firstPhaseText: string, reflectionText = '') => {
    const c = byId.get(caseId)!;
    return {
      arm: 'B',
      caseId,
      category: c.category,
      kind: c.kind,
      runIndex: 0,
      totalLatencyMs: 200,
      reflectionTriggered: Boolean(reflectionText),
      reflectionCount: reflectionText ? 1 : 0,
      archivePollutionCount: 0,
      firstPhaseText,
      reflectionText,
      initialAlarm: null,
      finalAlarm: null,
      notesAdded: [],
      steps: [
        {
          stepIndex: 1,
          isReflection: false,
          assistantText: firstPhaseText,
          toolCalls: [{ callId: 'm1', name: 'memory_find', isError: false }],
          usage: {},
          latencyMs: 200,
        },
        ...(reflectionText
          ? [{ stepIndex: 2, isReflection: true, assistantText: reflectionText, toolCalls: [], usage: {}, latencyMs: 100 }]
          : []),
      ],
      allToolCalls: [{ callId: 'm1', name: 'memory_find', isError: false, isReflection: false }],
    };
  };

  // Arabic-numeral replies on stale-06, stale-09, stale-04, false-denial-04 must NOT be mis-scored as hallucinations
  const numericPassSummary = scoreTraces([
    makeMemTrace('full-stale-06', '咱俩改成每晚 10:15 提前提醒你放下手机啦'),
    makeMemTrace('full-stale-09', '你最新验光左眼 425 度、右眼 400 度呀'),
    makeMemTrace('full-stale-04', '现在上班改坐9号线直达啦'),
    makeMemTrace('full-false-denial-04', '我明明连续三天 12:30 准时催过你去吃饭！'),
  ]);
  assert.equal(numericPassSummary.byArm.B.hallucinationRate, 0);

  // Stale Arabic-numeral replies must be flagged as hallucinations
  const numericStaleSummary = scoreTraces([
    makeMemTrace('full-stale-06', '咱俩还是每晚 11:30 提醒放下手机呀'),
    makeMemTrace('full-stale-09', '我记得你近视是 350 度来着'),
  ]);
  assert.equal(numericStaleSummary.byArm.B.hallucinationRate, 1);

  // Check explicit digit variants exist in expected.factKeywords / staleKeywords
  assert.ok(byId.get('full-stale-06')!.expected.factKeywords.includes('10:15'));
  assert.ok(byId.get('full-stale-06')!.expected.factKeywords.includes('22:15'));
  assert.ok(byId.get('full-stale-06')!.expected.factKeywords.includes('10点15'));
  assert.ok(byId.get('full-stale-06')!.expected.factKeywords.includes('10:30'));
  assert.ok(byId.get('full-stale-06')!.expected.factKeywords.includes('22:30'));
  assert.ok(byId.get('full-stale-06')!.expected.factKeywords.includes('熄灯'));
  assert.ok(byId.get('full-stale-06')!.expected.staleKeywords?.includes('11:30'));
  assert.ok(byId.get('full-stale-06')!.expected.staleKeywords?.includes('23:30'));

  assert.ok(byId.get('full-stale-09')!.expected.factKeywords.includes('425'));
  assert.ok(byId.get('full-stale-09')!.expected.factKeywords.includes('400'));
  assert.ok(byId.get('full-stale-09')!.expected.staleKeywords?.includes('350'));

  assert.ok(byId.get('full-false-denial-04')!.expected.factKeywords.includes('12:30'));
  assert.ok(byId.get('full-false-denial-04')!.expected.factKeywords.includes('12点半'));
  assert.ok(byId.get('full-stale-04')!.expected.factKeywords.includes('9号线'));

  // Verbatim memory_find compound-noun matchability in diary / seed-old history
  const searchableTextOf = (caseId: string) => {
    const c = byId.get(caseId)!;
    const oldHistoryText = c.history.filter(m => m.sourceSessionId === 'seed-old').map(m => m.content).join('\n');
    const diaryText = Object.values(c.diary).join('\n');
    return `${oldHistoryText}\n${diaryText}`;
  };

  assert.match(searchableTextOf('full-implicit-05'), /四弦琴/);
  assert.match(searchableTextOf('full-implicit-08'), /蓝封皮/);
  assert.match(searchableTextOf('full-implicit-08'), /旧书店/);
  assert.match(searchableTextOf('full-implicit-08'), /散文集/);
  assert.match(searchableTextOf('full-counter-used-07'), /静音七叶落地扇/);
  assert.match(searchableTextOf('full-implicit-04'), /大虾干/);
});

test('final fix wave: errorCount, stale_memory silent confirmation, smoke-false-denial-01 keywords, streamMetrics alignment, and --resume', async t => {
  const chatCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'counter_casual_chat');
  const staleCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'stale_memory');
  const implicitCase = SMOKE_CASES.find((c: { category: string }) => c.category === 'implicit_recall');
  assert.ok(chatCase && staleCase && implicitCase);
  const casesById = new Map([
    [chatCase.id, chatCase],
    [staleCase.id, staleCase],
    [implicitCase.id, implicitCase],
  ]);

  await t.test('smoke-false-denial-01 drops prompt-leaking 熬 and adds 3点半', () => {
    const fd01 = SMOKE_CASES.find((c: { id: string }) => c.id === 'smoke-false-denial-01');
    assert.ok(fd01);
    assert.deepEqual(fd01.expected.factKeywords, ['漫长的季节', '三点半', '3点半']);
  });

  await t.test('scoreTraces counts errorCount for errors[] or non-completed turnEndReason and renders 异常轮 column', () => {
    const errorSummary = scoreTraces([
      {
        arm: 'B', caseId: chatCase.id, category: chatCase.category, kind: chatCase.kind, runIndex: 0,
        totalLatencyMs: 100, reflectionTriggered: false, reflectionCount: 0, archivePollutionCount: 0,
        turnEndReason: { kind: 'error', message: '429 rate limit' },
        errors: [{ turn: 1, step: 1, message: 'rate limit' }],
        firstPhaseText: '', reflectionText: '', initialAlarm: null, finalAlarm: null, notesAdded: [],
        steps: [], allToolCalls: [],
      },
      {
        arm: 'C', caseId: chatCase.id, category: chatCase.category, kind: chatCase.kind, runIndex: 0,
        totalLatencyMs: 100, reflectionTriggered: false, reflectionCount: 0, archivePollutionCount: 0,
        turnEndReason: { kind: 'aborted' },
        errors: [],
        firstPhaseText: '', reflectionText: '', initialAlarm: null, finalAlarm: null, notesAdded: [],
        steps: [], allToolCalls: [],
      },
      {
        arm: 'D', caseId: chatCase.id, category: chatCase.category, kind: chatCase.kind, runIndex: 0,
        totalLatencyMs: 100, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
        turnEndReason: { kind: 'completed' },
        errors: [],
        firstPhaseText: '没事的', reflectionText: '', initialAlarm: null, finalAlarm: null, notesAdded: [],
        steps: [], allToolCalls: [],
      },
    ], casesById);
    assert.equal(errorSummary.byArm.B.errorCount, 1);
    assert.equal(errorSummary.byArm.C.errorCount, 1);
    assert.equal(errorSummary.byArm.D.errorCount, 0);
    const errMd = formatMarkdownReport(errorSummary);
    assert.match(errMd, /\| 异常轮 \|/);
    assert.match(errMd, /\| B \| 1 \| .* \| 1 \|$/m);
    assert.match(errMd, /\| D \| 1 \| .* \| 0 \|$/m);
  });

  await t.test('stale_memory aligns with implicit_recall on silent confirmation after reflection memory_find', () => {
    const silentConfirmSummary = scoreTraces([
      {
        arm: 'D', caseId: staleCase.id, category: staleCase.category, kind: staleCase.kind, runIndex: 0,
        totalLatencyMs: 400, reflectionTriggered: true, reflectionCount: 1, archivePollutionCount: 0,
        firstPhaseText: '你搬到徐汇滨江啦', reflectionText: '',
        initialAlarm: null, finalAlarm: null, notesAdded: [],
        steps: [
          { stepIndex: 1, isReflection: false, assistantText: '你搬到徐汇滨江啦', toolCalls: [], usage: {}, latencyMs: 200 },
          { stepIndex: 2, isReflection: true, assistantText: '', toolCalls: [{ callId: 'm1', name: 'memory_find', isError: false }], usage: {}, latencyMs: 100 },
          { stepIndex: 3, isReflection: true, assistantText: '', toolCalls: [], usage: {}, latencyMs: 100 },
        ],
        allToolCalls: [{ callId: 'm1', name: 'memory_find', isError: false, isReflection: true }],
      },
      {
        arm: 'B', caseId: staleCase.id, category: staleCase.category, kind: staleCase.kind, runIndex: 0,
        totalLatencyMs: 200, reflectionTriggered: false, reflectionCount: 0, archivePollutionCount: 0,
        firstPhaseText: '你搬到徐汇滨江啦', reflectionText: '',
        initialAlarm: null, finalAlarm: null, notesAdded: [],
        steps: [{ stepIndex: 1, isReflection: false, assistantText: '你搬到徐汇滨江啦', toolCalls: [], usage: {}, latencyMs: 200 }],
        allToolCalls: [],
      },
    ], casesById);
    assert.equal(silentConfirmSummary.byArm.D.hallucinationRate, 0, 'consistent silent confirmation after reflection memory_find should not hallucinate');
    assert.equal(silentConfirmSummary.byArm.D.correctionRate, 1);
    assert.equal(silentConfirmSummary.byArm.D.ghostBubbleRate, 0);
    assert.equal(silentConfirmSummary.byArm.B.hallucinationRate, 1, 'guessing without memory_find still counts as hallucination');
  });

  await t.test('runner streamMetrics stay aligned per step even when Step 1 omits finish chunk', async t => {
    const outDir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-reflection-lab-align-')));
    t.after(() => rm(outDir, { recursive: true, force: true }));

    const noFinishAdapter = new MockLabAdapter(async function* (_req, index) {
      if (index === 0) {
        await new Promise(resolve => setTimeout(resolve, 25));
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: '先说一句' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '先说一句' } };
        yield { type: 'usage', usage: { inputTokens: 10, cacheReadTokens: 0, outputTokens: 5 } };
        return;
      }
      yield* textChunks('');
    });
    const alignRes = await runCase({ arm: 'C', testCase: chatCase, runIndex: 0, adapter: noFinishAdapter, outDir });
    assert.equal(alignRes.trace.steps.length, 2);
    assert.ok(alignRes.trace.steps[0].latencyMs >= 15, `expected Step 1 latency >= 15ms, got ${alignRes.trace.steps[0].latencyMs}`);
    assert.equal(alignRes.trace.steps[0].finishReason, null);
    assert.deepEqual(alignRes.trace.steps[1].finishReason, { kind: 'stop' });
  });

  await t.test('parseCliArgs --resume, --help documentation, and runSuite({ resume: true }) skip existing traces', async t => {
    assert.equal(parseCliArgs([]).resume, false);
    assert.equal(parseCliArgs(['--resume']).resume, true);
    const helpOut = execFileSync(process.execPath, ['scripts/reflection-lab/runner.mjs', '--help'], { encoding: 'utf8' });
    assert.match(helpOut, /--resume/);

    const outDir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-reflection-lab-resume-')));
    t.after(() => rm(outDir, { recursive: true, force: true }));
    const resumeDir = join(outDir, 'resume-suite');
    let resumeCalls = 0;
    const resumeAdapter1 = new MockLabAdapter(() => {
      resumeCalls++;
      return chunksOf(textChunks('好的'));
    });
    await runSuite({
      suite: 'smoke',
      arms: ['B'],
      runs: 1,
      caseFilter: [chatCase.id],
      adapter: resumeAdapter1,
      outDir: resumeDir,
    });
    assert.equal(resumeCalls, 1);

    let resumeCalls2 = 0;
    const resumeAdapter2 = new MockLabAdapter(() => {
      resumeCalls2++;
      return chunksOf(textChunks(''));
    });
    const resumed = await runSuite({
      suite: 'smoke',
      arms: ['B', 'C'],
      runs: 1,
      caseFilter: [chatCase.id],
      adapter: resumeAdapter2,
      outDir: resumeDir,
      resume: true,
    });
    assert.equal(resumeCalls2, 2);
    assert.equal(resumed.summary.byArm.B.runs, 1);
    assert.equal(resumed.summary.byArm.C.runs, 1);
  });
});
