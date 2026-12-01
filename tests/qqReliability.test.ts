import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { hostFixture, textResponse } from './hostFixture.ts';
import {
  createQqNativeModule,
  truncateIncoming,
  type QqNativeConfig,
  type QqTransport,
  type QqTransportOptions,
} from '../src/ecosystem/qq-native/index.ts';

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

const configOf = (over: Partial<QqNativeConfig> = {}): QqNativeConfig => ({
  enabled: true,
  wsUrl: 'ws://127.0.0.1:1',
  accessToken: '',
  allowPrivate: ['100'],
  ownerQQ: '100',
  allowGroups: ['200'],
  autoReply: true,
  contextMessages: 6,
  batchQuietMs: 0,
  groupTrigger: 'mention',
  groupTriggers: {},
  groupKeywords: [],
  mutedUntil: '',
  forwardOwn: true,
  aliases: {},
  snowlumaHome: '',
  supervise: false,
  bindHomeSession: 'none',
  bridge: { port: 0, token: '', title: '阳台', contextMessages: 6 },
  ...over,
});

function wire() {
  const sent: Array<{ kind: string; to: string; parts: unknown }> = [];
  let opts: QqTransportOptions | undefined;
  const factory = (next: QqTransportOptions): QqTransport => {
    opts = next;
    return {
      async start() {},
      async stop() {},
      getState: () => 'online',
      async sendGroup(to, parts) { sent.push({ kind: 'group', to, parts }); return { messageId: 'g1' }; },
      async sendPrivate(to, parts) { sent.push({ kind: 'private', to, parts }); return { messageId: 'p1' }; },
    };
  };
  return {
    factory,
    sent,
    private: (msg: unknown) => opts?.onPrivateMessage?.(msg),
    group: (msg: unknown) => opts?.onGroupMessage?.(msg),
  };
}

test('truncateIncoming 按码点截断并标注剩余字数，不切坏代理对 emoji', async t => {
  assert.equal(truncateIncoming('  你好  '), '你好');
  const emojis = '😀'.repeat(2005);
  const cut = truncateIncoming(emojis, 2000);
  const kept = Array.from(cut.split('…')[0]!).length;
  assert.ok(cut.endsWith(`…（后面还有 ${2005 - kept} 字没显示）`));
  assert.ok(Array.from(cut).length <= 2000, 'the marker fits inside the shared context limit');
  assert.ok(!/[\uD800-\uDFFF]/.test(cut.replace(/\p{Emoji}/gu, '')), 'must not leave lone surrogate');

  const asked: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, req => {
    const u = req.messages.filter(m => m.role === 'user' && m.source?.kind === 'user').at(-1);
    asked.push(JSON.stringify(u));
    return textResponse('收到了');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('qq-trunc'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const tr = wire();
  const qq = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: tr.factory });
  qq.start();
  cleanup.push(qq.stop);

  tr.private({ kind: 'private', groupId: null, userId: '100', messageId: 't1', selfId: '9', text: '字'.repeat(2012) });
  for (let i = 0; i < 60 && asked.length === 0; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(asked.length, 1);
  assert.ok(asked[0]!.includes(truncateIncoming('字'.repeat(2012))));
});

test('qq-native.json 剥离 UTF-8 BOM；读坏或结构异常时降级只读不覆盖原文件', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'qq-json-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { ctx } = await hostFixture(t, () => textResponse('嗯'));

  const bomFile = join(dir, 'bom.json');
  writeFileSync(bomFile, '\uFEFF{"autoReply":false}', 'utf8');
  const modBom = createQqNativeModule({ ctx, home: async () => { throw new Error('unused'); }, config: () => configOf(), stateFile: bomFile, logger: quiet, transport: wire().factory });
  assert.equal(modBom.status().autoReply, false);
  modBom.update({ autoReply: true });
  assert.equal(JSON.parse(readFileSync(bomFile, 'utf8')).autoReply, true);

  const badFile = join(dir, 'corrupt.json');
  const rawCorrupt = '{"autoReply": false, broken';
  writeFileSync(badFile, rawCorrupt, 'utf8');
  const warns: string[] = [];
  const modBad = createQqNativeModule({
    ctx, home: async () => { throw new Error('unused'); }, config: () => configOf({ autoReply: true }),
    stateFile: badFile, logger: { info: () => {}, warn: (...a: unknown[]) => warns.push(a.join(' ')), error: () => {} },
    transport: wire().factory,
  });
  assert.equal(modBad.status().autoReply, true);
  assert.equal(warns.filter(w => w.includes('状态覆盖文件损坏')).length, 1);
  modBad.update({ autoReply: false });
  assert.equal(readFileSync(badFile, 'utf8'), rawCorrupt, 'corrupt qq-native.json must remain untouched on disk');

  const arrayFile = join(dir, 'array.json');
  writeFileSync(arrayFile, '[]', 'utf8');
  const modArr = createQqNativeModule({
    ctx, home: async () => { throw new Error('unused'); }, config: () => configOf({ autoReply: true }),
    stateFile: arrayFile, logger: quiet, transport: wire().factory,
  });
  modArr.update({ autoReply: false });
  assert.equal(readFileSync(arrayFile, 'utf8'), '[]', 'wrong-shape qq-native.json must remain untouched');
});

test('answer() 失败时将合批消息落回 contexts，下一轮不丢上下文', async t => {
  let failTurn = true;
  const seenContexts: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, req => {
    if (failTurn) throw new Error('upstream 500');
    const ctxMsg = req.messages.find(m => m.role === 'user' && m.source?.kind === 'dsh-world-channel-context');
    if (ctxMsg) seenContexts.push(JSON.stringify(ctxMsg));
    return textResponse('这轮恢复了');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('qq-fail-ctx'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const tr = wire();
  const qq = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: tr.factory });
  qq.start();
  cleanup.push(qq.stop);

  tr.group({
    kind: 'group', groupId: '200', userId: '100', messageId: 'f1', selfId: '9',
    text: '@9 失败那轮说的话',
    segments: [{ type: 'at', data: { qq: '9' } }, { type: 'text', data: { text: ' 失败那轮说的话' } }],
  });
  for (let i = 0; i < 60 && qq.status().failed !== 1; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(qq.status().failed, 1);

  failTurn = false;
  tr.group({
    kind: 'group', groupId: '200', userId: '100', messageId: 'f2', selfId: '9',
    text: '@9 下一轮继续问',
    segments: [{ type: 'at', data: { qq: '9' } }, { type: 'text', data: { text: ' 下一轮继续问' } }],
  });
  for (let i = 0; i < 60 && tr.sent.length === 0; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(tr.sent.length, 1);
  assert.equal(seenContexts.length, 1);
  assert.match(seenContexts[0]!, /失败那轮说的话/);
});
