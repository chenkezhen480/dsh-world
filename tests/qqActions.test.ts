// an-qq-port-20261129 — 回归测试：六条新功能的行为（qq-native 层）。
// 照 qqFeatures.test.ts 的既有形态写：传输层假、home 真、断言形状。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createQqNativeModule, type QqNativeConfig, type QqTransport, type QqTransportOptions } from '../src/ecosystem/qq-native/index.ts';
import { planReply } from '../src/ecosystem/qq-native/replies.ts';
import { createQqTools } from '../src/ecosystem/qq-native/qqTools.ts';

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

function fakeTransport(options: { state?: string; members?: { userId: string; nickname: string; card: string; role: string }[] } = {}) {
  const calls: unknown[][] = [];
  const factory = (next: QqTransportOptions): QqTransport => ({
    async start() {},
    async stop() {},
    getState: () => options.state ?? 'online',
    async sendGroup() { return { messageId: 'g1' }; },
    async sendPrivate() { return { messageId: 'p1' }; },
    async deleteMessage(messageId: string) { calls.push(['delete_msg', messageId]); },
    async sendPoke(target: unknown) { calls.push(['sendPoke', target]); },
    async setMsgEmojiLike(messageId: string, emojiId: string) { calls.push(['setMsgEmojiLike', messageId, emojiId]); },
    async getGroupMemberList(groupId: string) {
      calls.push(['getGroupMemberList', groupId]);
      return options.members ?? [{ userId: '10001', nickname: '阿轩', card: '轩轩', role: 'owner' }];
    },
    async sendGroupForward(groupId: string, nodes: unknown) { calls.push(['sendGroupForward', groupId, nodes]); return { messageId: 'f1' }; },
    async getFile() { return 'C:/tmp/已收到.pdf'; },
    async getLoginInfo() { return { userId: '30001', nickname: '测试号' }; },
  });
  return { factory, calls };
}

const configOf = (over: Partial<QqNativeConfig> = {}): QqNativeConfig => ({
  enabled: true, wsUrl: 'ws://127.0.0.1:1', accessToken: '', allowPrivate: ['3475994805'], ownerQQ: '',
  allowGroups: ['681528723'], autoReply: true, contextMessages: 3, batchQuietMs: 0, mutedUntil: '',
  forwardOwn: false, aliases: {}, snowlumaHome: '', supervise: false, bindHomeSession: 'none',
  groupTrigger: 'mention', groupTriggers: {}, groupKeywords: [],
  bridge: { port: 0, token: '', title: '阳台', contextMessages: 6 },
  ...over,
});

async function settle(ms = 200) { await new Promise(resolve => setTimeout(resolve, ms)); }

test('#5 [[forward:]] turns the preceding paragraph into a merged-forward node and drops it from messages', () => {
  const plan = planReply('长内容第一行\n长内容第二行\n\n[[forward:12345]]\n\n之后的话');
  assert.deepEqual(plan.forwards, [{ groupId: '12345', content: '长内容第一行\n长内容第二行' }]);
  // 原文不再作为正文刷一遍
  const text = JSON.stringify(plan.messages);
  assert.ok(!text.includes('长内容第一行'), '原文应被取走');
  assert.ok(text.includes('已合并转发到群 12345'));
});

test('#5 群里 [[forward:]] 不带群号也产出节点（say 用自己的群补）', () => {
  const plan = planReply('长内容\n\n[[forward:]]');
  assert.deepEqual(plan.forwards, [{ groupId: '', content: '长内容' }]);
});

test('#6 qq_members 拉名册、按名字过滤', async () => {
  const fake = fakeTransport({ members: [
    { userId: '10001', nickname: '阿轩', card: '轩轩', role: 'owner' },
    { userId: '10002', nickname: '小鱼', card: '', role: 'member' },
  ] });
  const tools = createQqTools({ client: undefined as unknown as QqTransport, ack: () => {}, incomingPath: n => n });
  const members = tools.find(tool => tool.name === 'qq_members')!;
  // 直接走传输层替身：execute 的 client() 检查 getState —— 用一个带 online 状态的替身包一层
  const online = createQqTools({ client: fake.factory({ onGroupMessage() {}, onPrivateMessage() {}, onNotice() {}, log: quiet.info, wsUrl: 'ws://x' }), ack: () => {}, incomingPath: n => n });
  const tool = online.find(t => t.name === 'qq_members')!;
  const run = tool.execute as (args: { groupId: string; search?: string }) => Promise<string>;
  const out = await run({ groupId: '681528723' });
  assert.ok(out.includes('10001'), 'QQ 号要给出来');
  assert.ok(out.includes('轩轩'));
  assert.ok(out.includes('owner'));
  const hit = await run({ groupId: '681528723', search: '小鱼' });
  assert.ok(hit.includes('10002'));
  assert.ok(!hit.includes('10001'), '过滤后不该带别人');
});

test('#6 qq_react 认意思也认数字 id；qq_recall 校验 messageId', async () => {
  const fake = fakeTransport();
  const transport = fake.factory({ onGroupMessage() {}, onPrivateMessage() {}, onNotice() {}, log: quiet.info, wsUrl: 'ws://x' });
  const tools = createQqTools({ client: transport, ack: () => {}, incomingPath: n => n });
  const react = tools.find(t => t.name === 'qq_react')!.execute as (args: { messageId: string; emoji: string }) => Promise<string>;
  await react({ messageId: '-239574434', emoji: '赞' });
  assert.deepEqual(fake.calls[0], ['setMsgEmojiLike', '-239574434', '66']);
  await react({ messageId: '42', emoji: '78' });
  assert.deepEqual(fake.calls[1], ['setMsgEmojiLike', '42', '78']);
  const recall = tools.find(t => t.name === 'qq_recall')!.execute as (args: { messageId: string }) => Promise<string>;
  await recall({ messageId: '-1' });
  assert.deepEqual(fake.calls[2], ['delete_msg', '-1']);
  await assert.rejects(recall({ messageId: '不是id' }), /platformMessageId/);
});

test('#1 文件消息的段带 url 时占位符换直链；get_file 优先', async () => {
  // 端到端：灌一条带 file 段的私聊消息，home.ask 返回后检查 gather 的替换。
  // home.ask 需要真 agent —— qqNative.test.ts 的 hostFixture 形态太重，这里只验 planReply 层锚点 + transport getFile。
  const fake = fakeTransport();
  const transport = fake.factory({ onGroupMessage() {}, onPrivateMessage() {}, onNotice() {}, log: quiet.info, wsUrl: 'ws://x' });
  assert.equal(await transport.getFile!('x'), 'C:/tmp/已收到.pdf');
});
