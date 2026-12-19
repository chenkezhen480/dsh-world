import assert from 'node:assert/strict';
import test from 'node:test';
import type { TelegramMessage, TelegramMessageEntity, TelegramUpdate } from '../../src/ecosystem/telegram/api.ts';
import {
  groupKeywordsFor,
  groupTriggerFor,
  isIgnoredUpdate,
  shouldHandleGroupMessage,
  type TelegramTriggerSettings,
} from '../../src/ecosystem/telegram/trigger.ts';

const BOT = 777;
const BOT_USERNAME = 'test_bot';

function message(over: Partial<TelegramMessage> = {}): TelegramMessage {
  return {
    message_id: 10,
    date: 1_700_000_000,
    chat: { id: -100123, type: 'supergroup', title: '测试群' },
    from: { id: 7, is_bot: false, first_name: '小明' },
    text: '大家好',
    ...over,
  };
}

const settings = (over: Partial<TelegramTriggerSettings> = {}): TelegramTriggerSettings => ({
  botId: BOT, botUsername: BOT_USERNAME, ...over,
});

test('四类触发：mention / text_mention / reply / keyword；普通消息不触发', () => {
  const mention = message({ text: '@test_bot 在吗', entities: [{ type: 'mention', offset: 0, length: 9 }] });
  assert.deepEqual(shouldHandleGroupMessage(mention, settings()), { handle: true, reason: 'mention' });

  const textMention = message({
    text: '你来看看', entities: [{ type: 'text_mention', offset: 0, length: 2, user: { id: BOT, is_bot: true, first_name: 'TestBot' } }],
  });
  assert.deepEqual(shouldHandleGroupMessage(textMention, settings()), { handle: true, reason: 'text_mention' });

  const reply = message({
    text: '对', reply_to_message: {
      message_id: 5, date: 1_700_000_000, chat: { id: -100123, type: 'supergroup' },
      from: { id: BOT, is_bot: true, first_name: 'TestBot' }, text: '我之前说的',
    },
  });
  assert.deepEqual(shouldHandleGroupMessage(reply, settings()), { handle: true, reason: 'reply' });

  assert.deepEqual(shouldHandleGroupMessage(message({ text: '我想找 Kaki 玩' }), settings({ groupKeywords: ['Kaki', ''] })),
    { handle: true, reason: 'keyword', keyword: 'Kaki' });

  assert.deepEqual(shouldHandleGroupMessage(message(), settings()), { handle: false, reason: 'none' });
});

test('mention 的 UTF-16 offset：emoji 占 2 个码元仍对得上；offset 偏了不算；caption 也算', () => {
  const text = '😀 @test_bot 在吗';
  const good: TelegramMessageEntity[] = [{ type: 'mention', offset: 3, length: 9 }];
  assert.deepEqual(shouldHandleGroupMessage(message({ text, entities: good }), settings()), { handle: true, reason: 'mention' });
  assert.deepEqual(shouldHandleGroupMessage(message({ text, entities: [{ type: 'mention', offset: 2, length: 9 }] }), settings()),
    { handle: false, reason: 'none' }, '按 JS 的 UTF-16 码元，emoji 前移一位就切错');
  assert.deepEqual(shouldHandleGroupMessage(message({ text: undefined, caption: text, caption_entities: good }), settings()),
    { handle: true, reason: 'mention' });

  // 叫的是别人、text_mention 给的 user id 也不是 bot → 都不算
  assert.deepEqual(shouldHandleGroupMessage(message({ text: '@someone 在吗', entities: [{ type: 'mention', offset: 0, length: 8 }] }), settings()),
    { handle: false, reason: 'none' });
  assert.deepEqual(shouldHandleGroupMessage(message({
    text: '你好', entities: [{ type: 'text_mention', offset: 0, length: 2, user: { id: 123, is_bot: false, first_name: '别人' } }],
  }), settings()), { handle: false, reason: 'none' });
  assert.deepEqual(shouldHandleGroupMessage(message({
    text: '你好', reply_to_message: {
      message_id: 4, date: 1, chat: { id: -100123, type: 'supergroup' },
      from: { id: 123, is_bot: false, first_name: '别人' }, text: '话',
    },
  }), settings()), { handle: false, reason: 'none' });
});

test('groupTrigger 默认 mention、all 全接；groupTriggers 每群覆盖；telegram.json 的 override 优先', () => {
  assert.equal(groupTriggerFor('-100123', settings()), 'mention');
  assert.deepEqual(shouldHandleGroupMessage(message(), settings({ groupTrigger: 'all' })), { handle: true, reason: 'all' });

  const perGroup = settings({ groupTriggers: { '-100123': 'all' } });
  assert.equal(groupTriggerFor('-100123', perGroup), 'all');
  assert.equal(groupTriggerFor('-100999', perGroup), 'mention');
  assert.deepEqual(shouldHandleGroupMessage(message(), perGroup), { handle: true, reason: 'all' });

  // 全局 all 也可以被每群改回 mention
  assert.deepEqual(shouldHandleGroupMessage(message(), settings({ groupTrigger: 'all', groupTriggers: { '-100123': 'mention' } })),
    { handle: false, reason: 'none' });

  // state 的每群覆盖优先级最高：能翻回 all，也能整组换掉关键词
  assert.deepEqual(shouldHandleGroupMessage(message(), settings({ override: { groupTrigger: 'all' } })), { handle: true, reason: 'all' });
  assert.deepEqual(shouldHandleGroupMessage(message({ text: '暗号来了' }),
    settings({ groupKeywords: ['Kaki'], override: { groupKeywords: ['暗号'] } })), { handle: true, reason: 'keyword', keyword: '暗号' });
  assert.deepEqual(groupKeywordsFor(settings({ override: { groupKeywords: ['暗号'] } })), ['暗号']);

  // 认不出的 groupTrigger 值当没写
  assert.equal(groupTriggerFor('-100123', settings({ groupTrigger: 'all', groupTriggers: { '-100123': 'wat' } })), 'all');
  assert.equal(groupTriggerFor('-100123', settings({ groupTrigger: 'wat' as never })), 'mention');
});

test('频道帖绕过 groupTrigger（在 allowGroups 里就收），返回 reason channel', () => {
  const channelPost = message({ chat: { id: -100555, type: 'channel', title: '公告板' }, from: undefined, text: '一条公告' });
  assert.deepEqual(shouldHandleGroupMessage(channelPost, settings()), { handle: true, reason: 'channel' });
  assert.deepEqual(shouldHandleGroupMessage(channelPost, settings({ groupTrigger: 'mention' })), { handle: true, reason: 'channel' });
});

test('edited_channel_post / edited_message 一律忽略（isIgnoredUpdate）；message 与 channel_post 不是', () => {
  const edited: TelegramUpdate = { update_id: 1, edited_channel_post: message({ chat: { id: -100555, type: 'channel', title: '公告板' }, text: '改过' }) };
  const editedMessage: TelegramUpdate = { update_id: 2, edited_message: message() };
  const callback: TelegramUpdate = { update_id: 3, callback_query: {} };
  const plain: TelegramUpdate = { update_id: 4, message: message() };
  const post: TelegramUpdate = { update_id: 5, channel_post: message({ chat: { id: -100555, type: 'channel', title: '公告板' }, text: '公告' }) };
  assert.equal(isIgnoredUpdate(edited), true);
  assert.equal(isIgnoredUpdate(editedMessage), true);
  assert.equal(isIgnoredUpdate(callback), true);
  assert.equal(isIgnoredUpdate(plain), false);
  assert.equal(isIgnoredUpdate(post), false);
});
