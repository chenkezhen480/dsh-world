/**
 * Telegram message → SpeakerIdentity / ChannelReference（M1）。
 *
 * 映射（v6 §3.1、§1.3、§10.4）：
 * - 私聊 conversationType 'private'，群/超级群 'group'，频道帖按群处理（'group'）。
 * - speakerId：普通消息 `telegram:<from.id>`；频道帖 `telegram:channel:<chat_id>`。
 * - accountId = bot id；conversationId = chat.id（字符串）。
 * - mentionIds：text_mention 有 user id → `telegram:<id>`；mention 只有文字 → 按 UTF-16 offset 切出
 *   `@username`，与 bot username 比对后记 `telegram:<bot id>`。
 * - 引用：reply_to_message → ChannelReference（text / image / sticker / other，文本 ≤2000 码点）。
 * - 频道帖 speakerName：author_signature，缺省回退频道标题。
 */
import { speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { QUOTED_NOTE, quotedText, type ChannelReference } from '../shared/context.ts';
import type { TelegramChat, TelegramMessage, TelegramMessageEntity, TelegramUser } from './api.ts';

export { QUOTED_NOTE, quotedText };

/** 入站正文按 Unicode 码点截断的上限（v6 §3.1）。 */
export const TELEGRAM_INCOMING_TEXT_LIMIT = 2000;
/** 引用文本上限（v6 §10.2）。 */
export const TELEGRAM_QUOTED_TEXT_LIMIT = 2000;

export interface TelegramBotIdentity {
  botId: number;
  botUsername?: string;
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return text.length > 0 ? text : undefined;
}

/** speakerIdentity 字段上限 256 个字符，这里先截断，避免一个超长昵称把整条消息判成非法身份。 */
function safeName(value: unknown): string | undefined {
  const text = cleanText(value);
  if (text === undefined) return undefined;
  const chars = Array.from(text);
  return (chars.length > 256 ? chars.slice(0, 256).join('') : text);
}

function joinName(parts: (string | undefined)[]): string | undefined {
  const name = parts.map(part => cleanText(part)).filter((part): part is string => part !== undefined).join(' ');
  return name.length > 0 ? name : undefined;
}

export function telegramUserName(user: TelegramUser | undefined): string | undefined {
  if (!user) return undefined;
  return joinName([user.first_name, user.last_name]) ?? cleanText(user.username);
}

export function telegramChatName(chat: TelegramChat | undefined): string | undefined {
  if (!chat) return undefined;
  return cleanText(chat.title) ?? joinName([chat.first_name, chat.last_name]) ?? cleanText(chat.username);
}

/** text 优先，其次 caption（v6 §8：caption/caption_entities 作正文）。 */
function telegramContent(message: TelegramMessage): { text: string; entities: TelegramMessageEntity[] } {
  if (typeof message.text === 'string') return { text: message.text, entities: message.entities ?? [] };
  if (typeof message.caption === 'string') return { text: message.caption, entities: message.caption_entities ?? [] };
  return { text: '', entities: [] };
}

function truncateCodePoints(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit).join('');
}

/**
 * 入站正文：text 或 caption，trim 后按 Unicode 码点截断到 2000 字；超长时末尾附剩余字数，整体不超上限。
 */
export function telegramMessageText(message: TelegramMessage, limit = TELEGRAM_INCOMING_TEXT_LIMIT): string {
  const raw = telegramContent(message).text.trim();
  if (!raw) return '';
  const chars = Array.from(raw);
  if (chars.length <= limit) return raw;
  const note = (omitted: number) => `…（后面还有 ${omitted} 字没显示）`;
  let kept = limit;
  for (let attempt = 0; attempt < 4; attempt++) {
    const candidate = limit - Array.from(note(chars.length - kept)).length;
    if (candidate === kept) break;
    kept = candidate;
  }
  if (kept <= 0) return chars.slice(0, limit).join('');
  return chars.slice(0, kept).join('') + note(chars.length - kept);
}

function entitySpan(text: string, entity: TelegramMessageEntity): string | undefined {
  const { offset, length } = entity;
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > text.length) return undefined;
  // JS 的 slice 按 UTF-16 码元，正好就是 Telegram 给的 offset / length 口径。
  return text.slice(offset, offset + length);
}

/**
 * 消息里「叫到她」的 id：text_mention 直接给 user id；mention（只有 @username 文本）按 UTF-16 offset 切出来
 * 跟 bot username 比对。两者都映射成 `telegram:<id>`，最多 64 个、去重。
 */
export function telegramMentionIds(message: TelegramMessage, bot: TelegramBotIdentity): string[] {
  const { text, entities } = telegramContent(message);
  if (!text || entities.length === 0) return [];
  const ids: string[] = [];
  const add = (id: number | string) => {
    const token = `telegram:${id}`;
    if (token.length > 'telegram:'.length && !ids.includes(token) && ids.length < 64) ids.push(token);
  };
  const username = cleanText(bot.botUsername)?.replace(/^@/, '').toLowerCase();
  for (const entity of entities) {
    if (entity.type === 'text_mention' && entity.user !== undefined) {
      add(entity.user.id);
      continue;
    }
    if (entity.type === 'mention' && username) {
      const span = entitySpan(text, entity);
      if (span !== undefined && span.toLowerCase() === `@${username}`) add(bot.botId);
    }
  }
  return ids;
}

/** 这条消息的发言人 id：频道帖固定 telegram:channel:<chat_id>，普通消息 telegram:<from.id>。 */
export function telegramSpeakerId(message: TelegramMessage): string | undefined {
  if (message.chat.type === 'channel') return `telegram:channel:${message.chat.id}`;
  if (message.from !== undefined) return `telegram:${message.from.id}`;
  if (message.sender_chat !== undefined) return `telegram:${message.sender_chat.id}`;
  return undefined;
}

export function telegramSpeakerName(message: TelegramMessage): string | undefined {
  if (message.chat.type === 'channel') return safeName(message.author_signature) ?? safeName(message.chat.title);
  return safeName(telegramUserName(message.from));
}

/** Telegram message → SpeakerIdentity（v6 §3.1 / §1.3）。缺 chat / 发言人时抛 TypeError。 */
export function telegramIdentity(message: TelegramMessage, bot: TelegramBotIdentity): SpeakerIdentity {
  const chat = message.chat;
  if (!chat || typeof chat.id !== 'number' || !Number.isFinite(chat.id)) throw new TypeError('Telegram message 没有 chat.id');
  const speakerId = telegramSpeakerId(message);
  if (speakerId === undefined) throw new TypeError('Telegram 消息没有可用的发言人');
  const conversationType: 'private' | 'group' = chat.type === 'private' ? 'private' : 'group';
  const speakerName = telegramSpeakerName(message);
  const conversationName = chat.type === 'private' ? telegramChatName(chat) : safeName(chat.title);
  const mentionIds = telegramMentionIds(message, bot);
  return speakerIdentity({
    channel: 'telegram',
    accountId: String(bot.botId),
    conversationId: String(chat.id),
    speakerId,
    conversationType,
    ...(speakerName === undefined ? {} : { speakerName }),
    ...(conversationName === undefined ? {} : { conversationName }),
    ...(Number.isFinite(message.message_id) ? { platformMessageId: String(message.message_id) } : {}),
    ...(mentionIds.length === 0 ? {} : { mentionIds }),
  });
}

function telegramFallbackText(message: TelegramMessage): string {
  if (message.document !== undefined) return message.document.file_name ? `[文件 ${message.document.file_name}]` : '[文件]';
  if (message.voice !== undefined) return '[语音]';
  if (message.video !== undefined) return '[视频]';
  if (message.animation !== undefined) return '[动画]';
  if (message.audio !== undefined) return '[音频]';
  if (message.sticker !== undefined) return message.sticker.emoji ? `[贴纸 ${message.sticker.emoji}]` : '[贴纸]';
  if (message.photo !== undefined && message.photo.length > 0) return '[图片]';
  return '[消息]';
}

/**
 * reply_to_message → ChannelReference（v6 §3.1、§10.2）：
 * 图片优先（photo）→ text 取 caption 或占位；sticker → 贴纸；text/caption → text；其余 → other。
 * 文本按 Unicode 码点截到 2000。引用图本身的下载在 M4（§10.4），这里不碰网络。
 */
export function telegramReference(reply: TelegramMessage | undefined): ChannelReference | undefined {
  if (!reply) return undefined;
  const content = telegramContent(reply).text.trim();
  const truncated = truncateCodePoints(content, TELEGRAM_QUOTED_TEXT_LIMIT);
  let type: ChannelReference['type'];
  let text: string;
  if (reply.photo !== undefined && reply.photo.length > 0) {
    type = 'image';
    text = truncated || '[图片]';
  } else if (reply.sticker !== undefined) {
    type = 'sticker';
    text = truncated || (reply.sticker.emoji ? `[贴纸 ${reply.sticker.emoji}]` : '[贴纸]');
  } else if (truncated) {
    type = 'text';
    text = truncated;
  } else {
    type = 'other';
    text = truncateCodePoints(telegramFallbackText(reply), TELEGRAM_QUOTED_TEXT_LIMIT);
  }
  const speakerId = telegramSpeakerId(reply);
  const speakerName = telegramSpeakerName(reply);
  return {
    id: String(reply.message_id),
    type,
    text,
    ...(speakerId === undefined ? {} : { speakerId }),
    ...(speakerName === undefined ? {} : { speakerName }),
  };
}
