import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createLockedDshPrivateHost, streamCfcPrivateOutput, type CfcRoleOutput } from 'dsh-world-core/internal/cfc/privateOutput';
import { hostFixture, textResponse } from './hostFixture.ts';

const privateWords = 'UNIQUE-CFC-INNER-VOICE';
const reasoning = 'UNIQUE-PROVIDER-REASONING';
const replay = 'UNIQUE-REPLAY-SECRET';
const accepted = '好，我会留一份。';
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const isolated = (request: GenerateOptions) => request.messages.some(m => m.content.some(block => block.type === 'text' && block.text.includes('只输出 reply、innerVoice、expectsReply')));
const faultText = 'UNIQUE-ERROR-SECRET';
async function jsonl(root: string) {
  const base = join(root, 'sessions');
  const files = (await readdir(base, { recursive: true })).filter(path => path.endsWith('.jsonl'));
  return (await Promise.all(files.map(file => readFile(join(base, file), 'utf8')))).join('\n');
}

test('a real DSH AgentLoop emits only validated reply text across middleware, UI events and persisted sessions', async t => {
  const roles: CfcRoleOutput[] = [], calls: GenerateOptions[] = [];
  const telemetry: StreamChunk[] = [], frames: unknown[] = [];
  const faults: string[] = [];
  const { ctx, root, errors } = await hostFixture(t, async function* (request) {
    calls.push(request);
    assert.equal(isolated(request), true, 'role schema must reach the provider on its single call');
    yield { type: 'reasoning-delta', index: 0, text: reasoning };
    const raw = JSON.stringify({ reply: accepted, innerVoice: privateWords, expectsReply: true });
    yield { type: 'block-start', index: 1, blockType: 'text' };
    yield { type: 'text-delta', index: 1, text: raw.slice(0, 25) };
    assert.equal(telemetry.length, 0, 'not even the first partial fragment reaches middleware');
    yield { type: 'text-delta', index: 1, text: raw.slice(25) };
    yield { type: 'block-end', index: 1, block: { type: 'text', text: raw } };
    yield { type: 'usage', usage: { inputTokens: 4, outputTokens: 6 } };
    yield { type: 'finish', reason: { kind: 'stop' }, replayState: { response: replay } };
  });
  const host = createLockedDshPrivateHost(ctx.llm, (provider, model) => provider === 'test' && model === 'test');
  assert.ok(host);
  let publicRequests = 0;
  const recent = '【最近的念头】我在想周末要不要看海。';
  const world = new AbortController();
  ctx.on('llm/stream', async function* (request, next) {
    publicRequests++;
    assert.equal(isolated(request), false, 'role instruction is not sent through public request hooks');
    for await (const chunk of next()) { telemetry.push(chunk); yield chunk; }
  }, { prepend: true });
  ctx.on('llm/stream', (request, next) => streamCfcPrivateOutput(request, next, host, () => ({
    signal: world.signal, current: () => !world.signal.aborted, onRole: role => { roles.push(role); },
  }), code => { faults.push(code); }, recent));
  ctx.on('agent/assistant-stream', ({ frame }) => { frames.push(frame); });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('private'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('我还要加班')); await agent.whenIdle();
  await ctx.sessionPersistence.flush();
  assert.equal(calls.length, 1);
  assert.ok(JSON.stringify(calls[0]!.messages).includes(recent));
  assert.equal(publicRequests, 1);
  assert.deepEqual(roles, [{ reply: accepted, innerVoice: privateWords, expectsReply: true }]);
  const persisted = await jsonl(root);
  assert.ok(persisted.includes(accepted));
  assert.ok(JSON.stringify(frames).includes(accepted));
  assert.ok(JSON.stringify(telemetry).includes(accepted));
  for (const forbidden of [privateWords, recent, reasoning, replay, 'innerVoice', 'expectsReply']) {
    for (const output of [persisted, JSON.stringify(frames), JSON.stringify(telemetry)]) assert.ok(!output.includes(forbidden), forbidden);
  }
  assert.deepEqual(telemetry.filter(x => x.type === 'usage'), [{ type: 'usage', usage: { inputTokens: 4, outputTokens: 6 } }]);
  assert.deepEqual(faults, []);
  assert.deepEqual(errors, []);
});

test('corrupt private output fails closed without raw faults or ordinary-model fallback', async t => {
  let dispatched = 0;
  const codes: string[] = [];
  const { ctx, root, errors } = await hostFixture(t, async function* () {
    dispatched++;
    yield { type: 'text-delta', index: 0, text: '{"reply":"' + faultText };
    yield { type: 'finish', reason: { kind: 'error', failure: { code: faultText, message: faultText } } };
  });
  const host = createLockedDshPrivateHost(ctx.llm, () => true);
  assert.ok(host);
  const world = new AbortController();
  ctx.on('llm/stream', (request, next) => streamCfcPrivateOutput(request, next, host, () => ({
    signal: world.signal, current: () => true, onRole: () => assert.fail('invalid can never reach private consumer'),
  }), code => { codes.push(code); }));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('private-error'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('嘿')); await agent.whenIdle();
  await ctx.sessionPersistence.flush();
  assert.equal(dispatched, 1);
  assert.equal(codes.length, 1);
  assert.equal(errors.length, 1);
  assert.ok(!errors.some(event => String((event as { error: Error }).error).includes(faultText)));
  assert.ok(!(await jsonl(root)).includes(faultText));
});

test('standard DSH tool requests remain intact even when the private capability is mounted', async t => {
  const seen: GenerateOptions[] = [];
  let ranTool = 0, reservations = 0;
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    seen.push(request);
    assert.equal(isolated(request), false);
    if (seen.length === 1) {
      const block = { type: 'tool-call' as const, id: ToolCallId('call'), name: 'wait', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else yield* textResponse('待完了。');
  });
  ctx.tools.register(defineTool({ name: 'wait', description: 'test', parameters: {}, output: {
    schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }],
  }, execute: async () => { ranTool++; return 'ok'; } }));
  const host = createLockedDshPrivateHost(ctx.llm, () => true);
  assert.ok(host);
  ctx.on('llm/stream', (request, next) => streamCfcPrivateOutput(request, next, host, () => {
    reservations++; return undefined;
  }, () => assert.fail()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('normal-tools'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('请使用工具')); await agent.whenIdle();
  assert.equal(seen.length, 2);
  assert.equal(ranTool, 1);
  assert.equal(reservations, 0);
  assert.deepEqual(errors, []);
});

test('an otherwise valid role cannot be released if the world stops while pending delivery is bound', async t => {
  const telemetry: StreamChunk[] = [];
  const world = new AbortController();
  const { ctx, root, errors } = await hostFixture(t, () => textResponse(JSON.stringify({
    reply: accepted, innerVoice: privateWords, expectsReply: false,
  })));
  const host = createLockedDshPrivateHost(ctx.llm, () => true);
  assert.ok(host);
  let bound = false;
  ctx.on('llm/stream', async function* (_request, next) {
    for await (const chunk of next()) { telemetry.push(chunk); yield chunk; }
  }, { prepend: true });
  ctx.on('llm/stream', (request, next) => streamCfcPrivateOutput(request, next, host, () => ({
    signal: world.signal, current: () => true,
    async onRole(role) {
      assert.equal(role.reply, accepted);
      await Promise.resolve();
      assert.equal(telemetry.length, 0, 'delivery metadata must bind before any visible delta');
      bound = true;
      world.abort();
    },
  }), () => assert.fail('normal lifecycle cancellation is not a provider output failure')));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('private-stop'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('嘿')); await agent.whenIdle();
  await ctx.sessionPersistence.flush();
  assert.equal(bound, true);
  assert.deepEqual(telemetry.map(x => x.type), ['finish']);
  assert.equal(telemetry[0]?.type === 'finish' && telemetry[0].reason.kind, 'aborted');
  const persisted = await jsonl(root);
  assert.ok(!persisted.includes(accepted));
  assert.ok(!persisted.includes(privateWords));
  assert.ok(errors.every(event => !String((event as { error: Error }).error).includes(privateWords)));
});

test('explicit final-only mode removes tools for that call, blocks unexpected tool chunks, and leaves subsequent tool turns intact', async t => {
  let ranTool = 0, calls = 0, reservations = 0;
  const codes: string[] = [];
  const { ctx, errors } = await hostFixture(t, async function* (request) {
    calls++;
    const block = { type: 'tool-call' as const, id: ToolCallId('call-' + calls), name: 'wait', arguments: '{}' };
    if (isolated(request)) {
      assert.equal(request.tools, undefined);
      assert.equal(request.toolHistory, undefined);
      assert.equal(request.messages.some(m => m.role === 'developer'), false);
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: privateWords };
      return;
    }
    assert.ok(request.tools?.some(tool => tool.name === 'wait'), 'normal calls keep registered tools');
    if (calls === 2) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else yield* textResponse('好');
  });
  ctx.tools.register(defineTool({ name: 'wait', description: 'test', parameters: {}, output: {
    schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }],
  }, execute: async () => { ranTool++; return 'ok'; } }));
  const host = createLockedDshPrivateHost(ctx.llm, () => true, { finalOnly: true });
  const world = new AbortController();
  assert.ok(host);
  ctx.on('llm/stream', (request, next) => streamCfcPrivateOutput(request, next, host, () => {
    if (++reservations !== 1) return;
    return { signal: world.signal, current: () => true, onRole: () => assert.fail('tool payload is never a role output') };
  }, code => { codes.push(code); }));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('final-only'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('请只回复')); await agent.whenIdle();
  assert.equal(ranTool, 0);
  assert.equal(errors.length, 1);
  assert.ok(!String((errors[0] as { error: Error }).error).includes(privateWords));
  assert.equal(codes.length, 1);
  agent.followup(user('这轮用工具')); await agent.whenIdle();
  assert.equal(calls, 3);
  assert.equal(ranTool, 1);
});

test('role instruction overrides plain-text chat framing, accepts single markdown JSON fence, and still rejects surrounding prose', async t => {
  let turn = 0;
  const codes: string[] = [];
  const roles: CfcRoleOutput[] = [];
  const { ctx, root, errors } = await hostFixture(t, async function* (request) {
    assert.equal(isolated(request), true);
    assert.equal(request.messages.some(m => m.content.some(b => b.type === 'text' && b.text.includes('以 `{` 开头') && b.text.includes('我不在 JSON 外') && b.text.includes('也不调用或模拟任何工具'))), true);
    turn++;
    if (turn === 1) {
      yield* textResponse('```json\n' + JSON.stringify({ reply: accepted, innerVoice: privateWords, expectsReply: true }) + '\n```');
    } else {
      yield* textResponse('先说一句闲话\n\n' + JSON.stringify({ reply: accepted, innerVoice: privateWords, expectsReply: true }));
    }
  });
  const host = createLockedDshPrivateHost(ctx.llm, () => true);
  assert.ok(host);
  const world = new AbortController();
  ctx.on('llm/stream', (request, next) => streamCfcPrivateOutput(request, next, host, () => ({
    signal: world.signal, current: () => !world.signal.aborted, onRole: role => { roles.push(role); },
  }), code => { codes.push(code); }));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('fence-and-prose'), agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('包裹在代码块里')); await agent.whenIdle();
  agent.followup(user('前面夹带正文')); await agent.whenIdle();
  await ctx.sessionPersistence.flush();
  assert.deepEqual(roles, [{ reply: accepted, innerVoice: privateWords, expectsReply: true }]);
  assert.deepEqual(codes, ['output']);
  assert.equal(errors.length, 1);
  const persisted = await jsonl(root);
  assert.ok(persisted.includes(accepted));
  for (const forbidden of [privateWords, '```', '先说一句闲话']) assert.ok(!persisted.includes(forbidden), forbidden);
});
