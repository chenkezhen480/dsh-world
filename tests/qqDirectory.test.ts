import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createQqNativeModule, type QqNativeConfig, type QqTransport, type QqTransportOptions } from '../src/ecosystem/qq-native/index.ts';
import { createQqDirectory } from '../src/ecosystem/qq-native/directory.ts';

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

test('directory 群名与成员昵称 TTL 缓存，及 @QQ号 还原', async () => {
  let gCalls = 0, mCalls = 0;
  const dir = createQqDirectory({
    async getGroupInfo(gid) { gCalls += 1; return { name: `群-${gid}` }; },
    async getGroupMemberInfo(_gid, uid) { mCalls += 1; return { card: `名片-${uid}`, nickname: `昵称-${uid}` }; },
  });
  assert.equal(await dir.groupName('200'), '群-200');
  assert.equal(await dir.groupName('200'), '群-200');
  assert.equal(gCalls, 1, 'cached groupName must not re-fetch');
  dir.rememberMember('200', '101', '记忆名片');
  const resolved = await dir.resolveAtText('200', '@101 @102 你好', [
    { type: 'at', data: { qq: '101' } },
    { type: 'at', data: { qq: '102' } },
  ]);
  assert.equal(resolved, '@记忆名片 @名片-102 你好');
  assert.equal(mCalls, 1);
});

test('mentionIds 填充、群名解析、@QQ号还原与 qq-native-contexts.json 跨重启持久化', async t => {
  const root = mkdtempSync(join(tmpdir(), 'qq-dir-ctx-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stateFile = join(root, 'qq-native.json');
  const contextsFile = join(root, 'qq-native-contexts.json');

  const asked: string[] = [];
  const recalled: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, req => {
    const ctxMsg = req.messages.find(m => m.role === 'user' && m.source?.kind === 'dsh-world-channel-context');
    if (ctxMsg) recalled.push(JSON.stringify(ctxMsg));
    const u = req.messages.filter(m => m.role === 'user' && m.source?.kind === 'user').at(-1);
    asked.push(JSON.stringify(u));
    return textResponse('收到');
  });
  const homeAgent = (await ctx.agents.create({ sessionId: SessionId('qq-dir-home'), agentOptions: { provider: 'test', model: 'test' } })).agent;

  let opts: QqTransportOptions | undefined;
  const factory = (options: QqTransportOptions): QqTransport => {
    opts = options;
    return {
      async start() {}, async stop() {}, getState: () => 'online',
      async sendGroup() { return { messageId: 'g1' }; },
      async sendPrivate() { return { messageId: 'p1' }; },
      async getGroupInfo(id) { return { name: `真实群名-${id}` }; },
      async getGroupMemberInfo(_gid, uid) { return { card: `群友-${uid}`, nickname: uid }; },
    };
  };

  // Run 1: unmentioned message saved to context -> stop() persists qq-native-contexts.json
  const qq1 = createQqNativeModule({
    ctx, stateFile, home: async () => homeAgent, logger: quiet, transport: factory,
    config: () => configOf(),
  });
  qq1.start();
  opts!.onGroupMessage?.({
    kind: 'group', groupId: '200', userId: '101', messageId: 'c1', selfId: '9',
    text: '垫底上下文消息', sender: { nickname: '甲' }, segments: [{ type: 'text', data: { text: '垫底上下文消息' } }],
  });
  qq1.stop();
  assert.equal(existsSync(contextsFile), true, 'qq-native-contexts.json should be written on stop');
  assert.match(readFileSync(contextsFile, 'utf8'), /垫底上下文消息/);

  // Run 2: restored contexts from disk + mentionIds + group name + @qq resolution
  const qq2 = createQqNativeModule({
    ctx, stateFile, home: async () => homeAgent, logger: quiet, transport: factory,
    config: () => configOf(),
  });
  qq2.start();
  cleanup.push(qq2.stop);
  opts!.onGroupMessage?.({
    kind: 'group', groupId: '200', userId: '102', messageId: 'c2', selfId: '9',
    text: '@9 @101 在吗', sender: { nickname: '乙' },
    segments: [{ type: 'at', data: { qq: '9' } }, { type: 'text', data: { text: ' ' } }, { type: 'at', data: { qq: '101' } }, { type: 'text', data: { text: ' 在吗' } }],
  });
  for (let i = 0; i < 60 && asked.length === 0; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /"mentionIds":\["qq:9","qq:101"\]/);
  assert.match(asked[0]!, /真实群名-200/);
  assert.match(asked[0]!, /@群友-101/);
  assert.equal(recalled.length, 1, 'persisted context from Run 1 should be recalled after restart');
  assert.match(recalled[0]!, /垫底上下文消息/);
});
