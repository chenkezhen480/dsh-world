import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createTelegramApi, type TelegramMessage, type TelegramUpdate } from '../../src/ecosystem/telegram/api.ts';
import { createTelegramHome } from '../../src/ecosystem/telegram/home.ts';
import {
  createTelegramTextLine,
  type TelegramTextLineConfig,
  type TelegramTextLineReplyInput,
} from '../../src/ecosystem/telegram/index.ts';
import { openTelegramState, type TelegramStateStore } from '../../src/ecosystem/telegram/state.ts';
import { hostFixture, textResponse } from '../hostFixture.ts';
import { startFakeBotApi } from './fakeBotApi.ts';

const GROUP = -100123;
const CHANNEL = -100555;
const CHAT = { id: GROUP, type: 'supergroup' as const, title: '测试群' };
const FROM = { id: 7, is_bot: false, first_name: '小明' };

function groupUpdate(updateId: number, messageId: number, over: Partial<TelegramMessage> = {}): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: messageId, date: 1_700_000_000 + updateId, chat: CHAT, from: FROM, text: '大家好', ...over,
    },
  };
}

function privateUpdate(updateId: number, fromId: number, text: string, over: Partial<TelegramMessage> = {}): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId + 1000, date: 1_700_000_000 + updateId,
      chat: { id: fromId, type: 'private', first_name: 'Alice' },
      from: { id: fromId, is_bot: false, first_name: 'Alice' }, text, ...over,
    },
  };
}

async function wire(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-group-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  return { fake, state, api };
}

function lineFor(api: ReturnType<typeof createTelegramApi>, state: TelegramStateStore, config: TelegramTextLineConfig, calls: TelegramTextLineReplyInput[], answer = '好的') {
  return createTelegramTextLine({
    api, state, config,
    reply: input => { calls.push(input); return answer; },
    sleep: async () => {},
  });
}

test('M3 群：白名单内的 @mention 用 group identity 走 reply → 发回原群（默认不引用、身份齐）', async t => {
  const { fake, state, api } = await wire(t);
  const calls: TelegramTextLineReplyInput[] = [];
  const line = lineFor(api, state, { allowUsers: ['42'], allowGroups: [String(GROUP)] }, calls, '收到');

  fake.pushUpdate(groupUpdate(200, 51, {
    text: '@test_bot 在吗', entities: [{ type: 'mention', offset: 0, length: 9 }],
  }));
  const summary = await line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 1);
  assert.equal(summary.sent, 1);
  assert.equal(calls.length, 1);

  const input = calls[0]!;
  assert.equal(input.trigger, 'mention');
  assert.equal(input.quoted, false);
  assert.equal(input.identity.channel, 'telegram');
  assert.equal(input.identity.accountId, String(fake.botId));
  assert.equal(input.identity.conversationId, String(GROUP));
  assert.equal(input.identity.conversationType, 'group');
  assert.equal(input.identity.conversationName, '测试群');
  assert.equal(input.identity.speakerId, 'telegram:7');
  assert.equal(input.identity.speakerName, '小明');
  assert.equal(input.identity.platformMessageId, '51');
  assert.deepEqual(input.identity.mentionIds, [`telegram:${fake.botId}`]);

  const sends = fake.requestsFor('sendMessage');
  assert.equal(sends.length, 1);
  assert.equal(sends[0]!.params.chat_id, GROUP);
  assert.equal(sends[0]!.params.text, '收到');
  assert.equal('reply_parameters' in sends[0]!.params, false);
  assert.equal(state.data.counters.received, 1);
  assert.deepEqual(fake.requestsFor('getUpdates')[0]!.params.allowed_updates, ['message', 'channel_post']);
});

test('M3 四类触发都调到 reply；非触发 / 白名单外不调模型，也不发送', async t => {
  const { fake, state, api } = await wire(t);
  const calls: TelegramTextLineReplyInput[] = [];
  const line = lineFor(api, state, {
    allowUsers: ['42'], allowGroups: [String(GROUP)], groupKeywords: ['小助手'],
  }, calls);

  fake.pushUpdate(groupUpdate(300, 61, { text: '小助手 在吗' }));
  fake.pushUpdate(groupUpdate(301, 62, {
    text: '你来', entities: [{ type: 'text_mention', offset: 0, length: 2, user: { id: fake.botId, is_bot: true, first_name: 'TestBot' } }],
  }));
  fake.pushUpdate(groupUpdate(302, 63, {
    text: '对', reply_to_message: {
      message_id: 5, date: 1_700_000_000, chat: CHAT, from: { id: fake.botId, is_bot: true, first_name: 'TestBot' }, text: '我说的',
    },
  }));
  fake.pushUpdate(groupUpdate(303, 64, {
    text: '@test_bot 在吗', entities: [{ type: 'mention', offset: 0, length: 9 }],
  }));
  fake.pushUpdate(groupUpdate(304, 65, { text: '普通的聊天，没叫她' }));

  const summary = await line.pollOnce({ timeout: 0 });
  assert.equal(summary.fetched, 5);
  assert.equal(summary.handled, 4);
  assert.equal(summary.ignored, 1);
  assert.deepEqual(calls.map(call => call.trigger), ['keyword', 'text_mention', 'reply', 'mention']);
  assert.equal(calls[0]!.reference, undefined);
  assert.equal(fake.requestsFor('sendMessage').length, 4);

  // 白名单外的私聊、群：不调 reply，也不发
  const before = calls.length;
  fake.pushUpdate(privateUpdate(310, 43, '我是陌生人'));
  fake.pushUpdate(groupUpdate(311, 66, { chat: { id: -100999, type: 'supergroup', title: '别的群' }, text: '@test_bot 在吗', entities: [{ type: 'mention', offset: 0, length: 9 }] }));
  const blocked = await line.pollOnce({ timeout: 0 });
  assert.equal(blocked.handled, 0);
  assert.equal(blocked.ignored, 2);
  assert.equal(calls.length, before);
  assert.equal(fake.requestsFor('sendMessage').length, 4);

  // 白名单内的私聊照常
  fake.pushUpdate(privateUpdate(320, 42, '在吗'));
  const direct = await line.pollOnce({ timeout: 0 });
  assert.equal(direct.handled, 1);
  assert.equal(calls.at(-1)!.trigger, 'private');
});

test('M3 每群覆盖：config.groupTriggers 与 state.override 都生效（override 优先）', async t => {
  const { fake, state, api } = await wire(t);
  const calls: TelegramTextLineReplyInput[] = [];
  state.setOverride(String(GROUP), { groupTrigger: 'all' });
  const line = lineFor(api, state, { allowGroups: [String(GROUP)] }, calls);

  fake.pushUpdate(groupUpdate(400, 71, { text: '随便说一句' }));
  const overridden = await line.pollOnce({ timeout: 0 });
  assert.equal(overridden.handled, 1);
  assert.equal(calls.at(-1)!.trigger, 'all');

  state.setOverride(String(GROUP), { groupTrigger: 'mention', groupKeywords: ['暗号'] });
  fake.pushUpdate(groupUpdate(401, 72, { text: '这是暗号' }));
  const keyword = await line.pollOnce({ timeout: 0 });
  assert.equal(keyword.handled, 1);
  assert.equal(calls.at(-1)!.trigger, 'keyword');

  fake.pushUpdate(groupUpdate(402, 73, { text: '普通消息' }));
  const ignored = await line.pollOnce({ timeout: 0 });
  assert.equal(ignored.handled, 0);
  assert.equal(ignored.ignored, 1);
});

test('M3 thread：message_thread_id 原样带回；[[quote]] 只让第一条气泡引用，第二条不带', async t => {
  const { fake, state, api } = await wire(t);
  const calls: TelegramTextLineReplyInput[] = [];
  const line = lineFor(api, state, { allowGroups: [String(GROUP)] }, calls, '[[quote]]第一段\n\n第二段');

  fake.pushUpdate(groupUpdate(500, 81, {
    message_thread_id: 77, is_topic_message: true,
    text: '@test_bot 在吗', entities: [{ type: 'mention', offset: 0, length: 9 }],
  }));
  const summary = await line.pollOnce({ timeout: 0 });
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.handled, 1);
  assert.equal(summary.sent, 2);
  const sends = fake.requestsFor('sendMessage');
  assert.equal(sends.length, 2);
  assert.equal(sends[0]!.params.message_thread_id, 77);
  assert.equal(sends[1]!.params.message_thread_id, 77);
  assert.equal(sends[0]!.params.text, '第一段');
  assert.deepEqual(sends[0]!.params.reply_parameters, { message_id: 81, allow_sending_without_reply: true });
  assert.equal(sends[1]!.params.text, '第二段');
  assert.equal('reply_parameters' in sends[1]!.params, false);
});

test('M3 频道帖：allowGroups 里就收（绕过 groupTrigger），speaker 是 telegram:channel:<id>', async t => {
  const { fake, state, api } = await wire(t);
  const calls: TelegramTextLineReplyInput[] = [];
  const line = lineFor(api, state, { allowGroups: [String(CHANNEL)] }, calls);

  fake.pushUpdate({
    update_id: 600,
    channel_post: {
      message_id: 91, date: 1_700_000_600,
      chat: { id: CHANNEL, type: 'channel', title: '公告板' },
      author_signature: '管理员', text: '一条公告',
    },
  });
  const summary = await line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 1);
  const input = calls[0]!;
  assert.equal(input.trigger, 'channel');
  assert.equal(input.identity.conversationType, 'group');
  assert.equal(input.identity.conversationId, String(CHANNEL));
  assert.equal(input.identity.speakerId, `telegram:channel:${CHANNEL}`);
  assert.equal(input.identity.speakerName, '管理员');
  assert.equal(input.identity.conversationName, '公告板');
  assert.equal(fake.requestsFor('sendMessage')[0]!.params.chat_id, CHANNEL);

  // 不在 allowGroups 的频道帖：ignored，不调 reply
  fake.pushUpdate({
    update_id: 601,
    channel_post: { message_id: 92, date: 1, chat: { id: -100556, type: 'channel', title: '别的频道' }, text: '别的公告' },
  });
  const blocked = await line.pollOnce({ timeout: 0 });
  assert.equal(blocked.handled, 0);
  assert.equal(blocked.ignored, 1);
  assert.equal(calls.length, 1);
});

test('M3 edited_channel_post / edited_message 忽略，不调 reply 不发送', async t => {
  const { fake, state, api } = await wire(t);
  const calls: TelegramTextLineReplyInput[] = [];
  const line = lineFor(api, state, { allowGroups: [String(CHANNEL), String(GROUP)] }, calls);

  fake.pushUpdate({
    update_id: 700,
    edited_channel_post: { message_id: 95, date: 1, chat: { id: CHANNEL, type: 'channel', title: '公告板' }, text: '改过的公告' },
  });
  fake.pushUpdate({ update_id: 701, edited_message: { message_id: 96, date: 1, chat: CHAT, from: FROM, text: '@test_bot 改过' } });

  const summary = await line.pollOnce({ timeout: 0 });
  assert.equal(summary.fetched, 2);
  assert.equal(summary.handled, 0);
  assert.equal(summary.ignored, 2);
  assert.equal(calls.length, 0);
  assert.equal(fake.requestsFor('sendMessage').length, 0);
});

test('M3 引用：reply_to_message → 【引用】块 + quoted:true；无引用 quoted:false', async t => {
  const { fake, state, api } = await wire(t);
  const calls: TelegramTextLineReplyInput[] = [];
  const line = lineFor(api, state, { allowUsers: ['42'] }, calls);

  fake.pushUpdate(privateUpdate(800, 42, '你怎么看', {
    reply_to_message: {
      message_id: 88, date: 1_700_000_000, chat: { id: 42, type: 'private', first_name: 'Alice' },
      from: { id: 8, is_bot: false, first_name: '小红' }, text: '原话',
    },
  }));
  await line.pollOnce({ timeout: 0 });
  const quoted = calls[0]!;
  assert.equal(quoted.quoted, true);
  assert.equal(quoted.reference?.type, 'text');
  assert.equal(quoted.reference?.text, '原话');
  assert.equal(quoted.reference?.speakerName, '小红');
  assert.ok(quoted.text.startsWith('你怎么看'));
  assert.match(quoted.text, /【引用 \{[^}]*"type":"text"[^}]*\}】\n> 原话/);

  fake.pushUpdate(privateUpdate(801, 42, '在吗'));
  await line.pollOnce({ timeout: 0 });
  assert.equal(calls[1]!.quoted, false);
  assert.equal(calls[1]!.text, '在吗');
  assert.equal(calls[1]!.reference, undefined);
});

test('M3 引用 + home.ask：quoted 接口让模型看到 QUOTED_NOTE', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('看了'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-quote-line'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);
  const { fake, state, api } = await wire(t);
  const line = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'] },
    reply: input => home.ask(input.text, input.identity, { quoted: input.quoted }).then(result => result.text),
  });

  fake.pushUpdate(privateUpdate(900, 42, '你怎么看', {
    reply_to_message: {
      message_id: 88, date: 1_700_000_000, chat: { id: 42, type: 'private', first_name: 'Alice' },
      from: { id: 8, is_bot: false, first_name: '小红' }, text: '原话',
    },
  }));
  const summary = await line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 1);
  const json = JSON.stringify(requests[0]!.messages);
  assert.match(json, /【引用 \{/);
  assert.match(json, /> 原话/);
  assert.match(json, /本次留言中【引用】标明的内容是原消息/);
});
