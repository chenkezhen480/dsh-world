import assert from 'node:assert/strict';
import test from 'node:test';
import type { TelegramMessage, TelegramMessageEntity, TelegramUser } from '../../src/ecosystem/telegram/api.ts';
import {
  QUOTED_NOTE,
  quotedText,
  telegramIdentity,
  telegramMessageText,
  telegramMentionIds,
  telegramReference,
} from '../../src/ecosystem/telegram/identity.ts';

const bot = { botId: 777, botUsername: 'Test_Bot' };

function user(id: number, first_name = 'Camden'): TelegramUser {
  return { id, is_bot: false, first_name };
}

function message(over: Partial<TelegramMessage> = {}): TelegramMessage {
  return {
    message_id: 10,
    date: 1_700_000_000,
    chat: { id: 42, type: 'private', first_name: 'Camden' },
    from: { id: 42, is_bot: false, first_name: 'Camden' },
    text: 'hi',
    ...over,
  };
}

test('私聊 message → SpeakerIdentity（channel/accountId/conversationId/speakerId 等）', () => {
  const identity = telegramIdentity(message(), bot);
  assert.deepEqual(identity, {
    channel: 'telegram',
    accountId: '777',
    conversationId: '42',
    speakerId: 'telegram:42',
    conversationType: 'private',
    speakerName: 'Camden',
    conversationName: 'Camden',
    platformMessageId: '10',
  });
  // 经过 speakerIdentity 校验（非法 speakerId 会抛错）
  assert.throws(() => telegramIdentity(message({ from: undefined }), bot), TypeError);
});

test('群聊：conversationType group、conversationName 是群名、speakerName 是发言人', () => {
  const group = message({
    chat: { id: -100123, type: 'supergroup', title: '家人群' },
    from: user(8, '小明'),
  });
  const identity = telegramIdentity(group, bot);
  assert.equal(identity.conversationType, 'group');
  assert.equal(identity.conversationName, '家人群');
  assert.equal(identity.speakerName, '小明');
  assert.equal(identity.speakerId, 'telegram:8');
  assert.equal(identity.conversationId, '-100123');
});

test('mention 按 UTF-16 offset 切 @botusername 比对；text_mention 映射 telegram:<id>', () => {
  // '😀' 占 2 个 UTF-16 码元，'@Test_Bot' 从下标 3 开始、长 9。
  const text = '😀 @Test_Bot hello';
  const mention: TelegramMessageEntity = { type: 'mention', offset: 3, length: 9 };
  assert.deepEqual(telegramMentionIds(message({ text, entities: [mention] }), bot), ['telegram:777']);

  // 别人的 mention 不算
  const otherText = 'hi @other_bot';
  assert.deepEqual(telegramMentionIds(message({ text: otherText, entities: [{ type: 'mention', offset: 3, length: 10 }] }), bot), []);

  // text_mention 带 user id
  const persons: TelegramMessageEntity[] = [
    { type: 'text_mention', offset: 0, length: 6, user: user(99, '阿甲') },
  ];
  const mentionIds = telegramMentionIds(message({ text: '阿甲 你好', entities: persons }), bot);
  assert.deepEqual(mentionIds, ['telegram:99']);

  const identity = telegramIdentity(message({ text, entities: [mention] }), bot);
  assert.deepEqual(identity.mentionIds, ['telegram:777']);
});

test('reply_to_message → ChannelReference：text / image / sticker / other，文本 ≤2000', () => {
  const reply = message({ message_id: 5, from: user(9, '阿甲'), text: '被引用的原话' });
  const ref = telegramReference(reply);
  assert.deepEqual(ref, {
    id: '5', type: 'text', text: '被引用的原话', speakerId: 'telegram:9', speakerName: '阿甲',
  });

  const long = telegramReference(message({ text: 'a'.repeat(2500) }));
  assert.ok(long !== undefined);
  assert.equal(Array.from(long.text).length, 2000);

  const photo = telegramReference(message({
    text: undefined,
    caption: '看这里',
    photo: [{ file_id: 'p', file_unique_id: 'u', width: 1, height: 1 }],
  }));
  assert.ok(photo !== undefined);
  assert.equal(photo.type, 'image');
  assert.equal(photo.text, '看这里');

  const photoNoCaption = telegramReference(message({
    text: undefined,
    photo: [{ file_id: 'p', file_unique_id: 'u', width: 1, height: 1 }],
  }));
  assert.equal(photoNoCaption?.type, 'image');
  assert.equal(photoNoCaption?.text, '[图片]');

  const sticker = telegramReference(message({
    text: undefined,
    sticker: { file_id: 's', file_unique_id: 'su', type: 'regular', width: 1, height: 1, is_animated: false, is_video: false, emoji: '😀' },
  }));
  assert.equal(sticker?.type, 'sticker');
  assert.equal(sticker?.text, '[贴纸 😀]');

  const doc = telegramReference(message({
    text: undefined,
    document: { file_id: 'd', file_unique_id: 'du', file_name: 'report.pdf' },
  }));
  assert.equal(doc?.type, 'other');
  assert.equal(doc?.text, '[文件 report.pdf]');

  assert.equal(telegramReference(undefined), undefined);
  assert.ok(QUOTED_NOTE.includes('引用'));
  const quoted = quotedText('我回你', ref!);
  assert.ok(quoted.includes('【引用') && quoted.includes('被引用的原话'));
});

test('频道帖：speakerId=telegram:channel:<chat_id>，author_signature 回退频道标题，conversationType group', () => {
  const chat = { id: -1009, type: 'channel' as const, title: '测试频道' };
  const post = message({
    message_id: 3,
    chat,
    from: undefined,
    sender_chat: chat,
    author_signature: '小编甲',
    text: '频道帖',
  });
  const identity = telegramIdentity(post, bot);
  assert.equal(identity.speakerId, 'telegram:channel:-1009');
  assert.equal(identity.speakerName, '小编甲');
  assert.equal(identity.conversationType, 'group');
  assert.equal(identity.conversationName, '测试频道');
  assert.equal(identity.conversationId, '-1009');

  const unsigned = telegramIdentity({ ...post, author_signature: undefined }, bot);
  assert.equal(unsigned.speakerName, '测试频道');
});

test('telegramMessageText：text 优先、caption 当正文、按码点截 2000', () => {
  assert.equal(telegramMessageText(message()), 'hi');
  assert.equal(telegramMessageText(message({ text: undefined, caption: '  caption text  ' })), 'caption text');
  assert.equal(telegramMessageText(message({ text: '   ', caption: undefined })), '');

  const cut = telegramMessageText(message({ text: '字'.repeat(2500) }));
  assert.equal(Array.from(cut).length, 2000);
  assert.ok(cut.includes('字没显示'));
});
