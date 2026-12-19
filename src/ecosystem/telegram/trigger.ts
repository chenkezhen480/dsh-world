/**
 * Telegram 群触发判定（M3）：群里什么时候该接话。
 *
 * 四类（v6 §3.1）：mention（@botusername，实体会按 UTF-16 offset 切文本比对）、text_mention（有 user id）、
 * 回复 bot 的消息（reply_to_message.from.id === bot.id）、关键词（groupKeywords）。
 * groupTrigger 默认 'mention'，'all' 全接；groupTriggers / state.overrides 是按群覆盖。
 * 频道帖绕过 groupTrigger（§1.3：在 allowGroups 里就收）—— 返回 reason 'channel'。
 */
import type { TelegramMessage, TelegramUpdate } from './api.ts';
import { telegramMentionIds, telegramMessageText } from './identity.ts';
import type { TelegramGroupOverride } from './state.ts';

export type TelegramGroupTrigger = 'mention' | 'all';
export type TelegramTriggerReason = 'all' | 'mention' | 'text_mention' | 'reply' | 'keyword' | 'channel' | 'none';

export interface TelegramTriggerSettings {
  botId: number;
  botUsername?: string;
  /** 全局默认；缺省 mention。 */
  groupTrigger?: TelegramGroupTrigger;
  /** 配置文件里的每群覆盖（chat id → trigger）。 */
  groupTriggers?: Readonly<Record<string, string>>;
  /** 全局关键词。 */
  groupKeywords?: readonly string[];
  /** telegram.json 里这一条的每群覆盖（deps.state.getOverride(chatId)）。 */
  override?: Pick<TelegramGroupOverride, 'groupTrigger' | 'groupKeywords'>;
}

export interface TelegramTriggerDecision {
  handle: boolean;
  reason: TelegramTriggerReason;
  /** 命中的关键词（reason === 'keyword' 时）。 */
  keyword?: string;
}

const isTrigger = (value: unknown): value is TelegramGroupTrigger => value === 'mention' || value === 'all';

/** 只收 `message` 与 `channel_post`；`edited_channel_post` / `edited_message` / callback 等一律忽略（v6 §3.1）。 */
export function isIgnoredUpdate(update: TelegramUpdate): boolean {
  return update.message === undefined && update.channel_post === undefined;
}

/** 这个群用哪条规矩：state 覆盖 → config.groupTriggers → 全局 groupTrigger（默认 mention）；认不出的当没写。 */
export function groupTriggerFor(chatId: string, settings: TelegramTriggerSettings): TelegramGroupTrigger {
  const own = settings.override?.groupTrigger ?? settings.groupTriggers?.[chatId];
  if (isTrigger(own)) return own;
  return settings.groupTrigger === 'all' ? 'all' : 'mention';
}

/** 这个群生效的关键词：state 覆盖（整组换掉） → 全局 groupKeywords。 */
export function groupKeywordsFor(settings: TelegramTriggerSettings): readonly string[] {
  return settings.override?.groupKeywords ?? settings.groupKeywords ?? [];
}

export function shouldHandleGroupMessage(message: TelegramMessage, settings: TelegramTriggerSettings): TelegramTriggerDecision {
  // 频道帖：§1.3 绕过 groupTrigger，进了 allowGroups 就收（白名单在调用方先判）。
  if (message.chat.type === 'channel') return { handle: true, reason: 'channel' };
  if (groupTriggerFor(String(message.chat.id), settings) === 'all') return { handle: true, reason: 'all' };

  // mention 与 text_mention 都由 telegramMentionIds 判（同一套 UTF-16 offset 口径，caption 也算）。
  const mentioned = telegramMentionIds(message, {
    botId: settings.botId,
    ...(settings.botUsername === undefined ? {} : { botUsername: settings.botUsername }),
  }).includes(`telegram:${settings.botId}`);
  if (mentioned) {
    const entities = typeof message.text === 'string' ? message.entities ?? [] : message.caption_entities ?? [];
    const textMention = entities.some(entity => entity.type === 'text_mention' && entity.user?.id === settings.botId);
    return { handle: true, reason: textMention ? 'text_mention' : 'mention' };
  }

  if (message.reply_to_message?.from?.id === settings.botId) return { handle: true, reason: 'reply' };

  const text = telegramMessageText(message);
  for (const word of groupKeywordsFor(settings)) {
    if (word !== '' && text.includes(word)) return { handle: true, reason: 'keyword', keyword: word };
  }
  return { handle: false, reason: 'none' };
}
