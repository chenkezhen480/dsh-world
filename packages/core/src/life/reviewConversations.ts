import { chatNames, sessionMarker, shortenLocalImages, speakerNames } from '../history.ts';
import { shortenArchivedImages } from '../images.ts';
import { formatLocalTime } from '../timeContext.ts';
import type { ConversationRecord } from '../types.ts';
import type { WorldNames } from '../worldPrompt.ts';
import { appName, chatLabel, IDENTITY_HEADER_LINE } from '../channelIdentity.ts';
import type { ChannelRegistry } from '../channelRegistry.ts';
import { deliveryOf, replyWords } from '../channelDelivery.ts';
import { ALARM_MARK } from './messages.ts';

export const DEFAULT_REVIEW_CHAT_MAX_CHARS = 18_000;
const GROUP_CONTEXT_RADIUS = 2;
const DIGEST_HEADER = '【今日对话摘录】';
const TRUNCATION_NOTE = '更早的对话还在归档里，需要时再翻。';
const LEGACY_ALARM_MARK = '【你的时间】';

export interface ReviewChannelMeta {
  channel: string;
  accountId?: string;
  conversationId: string;
  conversationType?: 'private' | 'group';
  conversationName?: string;
}

export interface ReviewConversationOptions {
  timeZone: string;
  names: WorldNames;
  homeSessionId?: string;
  partnerAccounts?: ReadonlySet<string>;
  presentMessageIds?: ReadonlySet<string>;
  channelOf?: (sessionId: string) => ReviewChannelMeta | undefined;
  channels?: ChannelRegistry;
  maxChars?: number;
}

type PriorityRank = 0 | 1 | 2;
interface Entry { record: ConversationRecord; meta?: ReviewChannelMeta; text: string }

export function parseChannelKey(key: string | undefined): ReviewChannelMeta | undefined {
  if (!key) return undefined;
  try {
    const parsed = JSON.parse(key) as unknown;
    if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string' || typeof parsed[3] !== 'string') return undefined;
    const conversationType = parsed[2] === 'group' ? 'group' : parsed[2] === 'private' ? 'private' : undefined;
    return { channel: parsed[0], accountId: parsed[1], conversationId: parsed[3], ...(conversationType ? { conversationType } : {}) };
  } catch {
    return undefined;
  }
}

function chronological(a: ConversationRecord, b: ConversationRecord): number {
  const ta = Date.parse(a.occurredAt), tb = Date.parse(b.occurredAt);
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (a.sourceSeq !== b.sourceSeq) return a.sourceSeq - b.sourceSeq;
  return a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0;
}

function metaOf(record: ConversationRecord): ReviewChannelMeta | undefined {
  if (!record.channel || !record.conversationId) return undefined;
  return {
    channel: record.channel,
    ...(record.accountId ? { accountId: record.accountId } : {}),
    conversationId: record.conversationId,
    ...(record.conversationType ? { conversationType: record.conversationType } : {}),
    ...(record.conversationName ? { conversationName: record.conversationName } : {}),
  };
}

function deliveryNote(delivery: ConversationRecord['wechatDelivery']): string {
  if (!delivery) return '';
  if (delivery.status === 'failed') return '（未发出）';
  if (delivery.status === 'uncertain') return '（部分未确认发送）';
  return '';
}

function cleanDialogueText(record: ConversationRecord): string | undefined {
  const delivery = deliveryOf(record);
  const raw = delivery ? replyWords(record) : record.content;
  const trimmed = raw.trimStart();
  if (trimmed.startsWith(ALARM_MARK) || trimmed.startsWith(LEGACY_ALARM_MARK)) return undefined;
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').filter(line => !IDENTITY_HEADER_LINE.test(line));
  const cleaned = shortenArchivedImages(shortenLocalImages(lines.join('\n')))
    .replace(/【引用 (\{[^【】\n]*\})】/g, (whole, json: string) => {
      try {
        const ref = JSON.parse(json) as { speakerName?: unknown; speakerId?: unknown };
        const who = typeof ref.speakerName === 'string' && ref.speakerName ? ref.speakerName : typeof ref.speakerId === 'string' && ref.speakerId ? ref.speakerId : '';
        return who ? `【引用 ${who}】` : whole;
      } catch {
        return whole;
      }
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return undefined;
  return cleaned + deliveryNote(delivery);
}

function isGroupHit(record: ConversationRecord, meta: ReviewChannelMeta, companionName: string): boolean {
  if (record.role === 'assistant') return true;
  const botSpeakerId = meta.accountId ? `${meta.channel}:${meta.accountId}` : undefined;
  if (botSpeakerId && (record.mentionIds?.includes(botSpeakerId) || record.content.includes(`"speakerId":"${botSpeakerId}"`))) return true;
  if (!companionName) return false;
  if (record.content.includes(`@${companionName}`) || record.content.includes(`＠${companionName}`) || record.content.includes(`"speakerName":"${companionName}"`)) return true;
  return Array.from(companionName).length >= 2 && record.content.includes(companionName);
}

function selectGroupIndices(entries: readonly Entry[], companionName: string): Set<number> {
  const groups = new Map<string, number[]>();
  for (const [index, entry] of entries.entries()) {
    if (entry.meta?.conversationType !== 'group') continue;
    const key = `${entry.meta.channel}:${entry.meta.conversationId || entry.record.sourceSessionId}`;
    const list = groups.get(key);
    if (list) list.push(index); else groups.set(key, [index]);
  }
  const kept = new Set<number>();
  for (const indices of groups.values()) {
    const hits: number[] = [];
    for (const [pos, entryIdx] of indices.entries()) {
      const entry = entries[entryIdx]!;
      if (isGroupHit(entry.record, entry.meta!, companionName)) hits.push(pos);
    }
    for (const hit of hits) {
      const start = Math.max(0, hit - GROUP_CONTEXT_RADIUS);
      const end = Math.min(indices.length - 1, hit + GROUP_CONTEXT_RADIUS);
      for (let pos = start; pos <= end; pos++) kept.add(indices[pos]!);
    }
  }
  return kept;
}

/**
 * Formats one day's archived conversations into a clean chronological digest for the evening review:
 * excludes live home messages already in context, keeps private/home dialogue, trims noisy group chats to
 * ±2 messages around interactions with her, and prioritizes partner/private chats if truncated.
 */
export function formatReviewConversations(records: readonly ConversationRecord[], options: ReviewConversationOptions): string | undefined {
  if (!records.length) return undefined;
  const ordered = [...records].sort(chronological);
  const partnerAccounts = options.partnerAccounts ?? new Set<string>();
  const turnMeta = new Map<string, ReviewChannelMeta>();
  const sessionMeta = new Map<string, ReviewChannelMeta>();
  for (const record of ordered) {
    if (options.homeSessionId && record.sourceSessionId === options.homeSessionId) continue;
    const meta = metaOf(record);
    if (!meta) continue;
    if (!turnMeta.has(record.turnId)) turnMeta.set(record.turnId, meta);
    if (!sessionMeta.has(record.sourceSessionId)) sessionMeta.set(record.sourceSessionId, meta);
  }
  const resolveMeta = (record: ConversationRecord): ReviewChannelMeta | undefined => {
    const own = metaOf(record);
    if (own) return own;
    if (options.homeSessionId && record.sourceSessionId === options.homeSessionId) return undefined;
    return turnMeta.get(record.turnId) ?? sessionMeta.get(record.sourceSessionId) ?? options.channelOf?.(record.sourceSessionId);
  };

  let excludedPresent = 0;
  const entries: Entry[] = [];
  for (const record of ordered) {
    const text = cleanDialogueText(record);
    if (!text) continue;
    if (options.presentMessageIds?.has(record.sourceMessageId)) {
      excludedPresent++;
      continue;
    }
    entries.push({ record, meta: resolveMeta(record), text });
  }
  if (!entries.length) {
    return excludedPresent > 0
      ? `${DIGEST_HEADER}\n今天的对话都还在眼前这轮里，没有另外被收起或别的会话里的今日记录。`
      : undefined;
  }

  const keptGroup = selectGroupIndices(entries, options.names.companion);
  const selected = entries.filter((entry, index) => entry.meta?.conversationType !== 'group' || keptGroup.has(index));
  if (!selected.length) {
    return excludedPresent > 0
      ? `${DIGEST_HEADER}\n今天的私聊对话都还在眼前这轮里，群聊里也没有叫到我或我说过话的片段。`
      : `${DIGEST_HEADER}\n今天只有没有叫到我的群聊，没有单独互动的对话。`;
  }

  const chats = chatNames(ordered);
  const byPartner = (record: ConversationRecord, meta?: ReviewChannelMeta) =>
    !meta?.channel || (!!record.speakerId && partnerAccounts.has(record.speakerId));
  const displayName = (record: ConversationRecord) => record.speakerName
    ?? (record.conversationType !== 'group' && record.conversationId ? chats.get(record.conversationId) : undefined);
  const who = speakerNames(
    ordered.filter(record => record.role === 'user' && !byPartner(record, resolveMeta(record))),
    new Set([options.names.companion, options.names.partner]),
    displayName,
  );

  const items = selected.map(({ record, meta, text }) => {
    const time = formatLocalTime(new Date(record.occurredAt), options.timeZone).slice(11, 16);
    const partnerChat = Boolean(meta?.channel && meta.conversationType !== 'group' && (partnerAccounts.has(`${meta.channel}:${meta.conversationId}`) || byPartner(record, meta)));
    const venue = !meta?.channel
      ? (!options.homeSessionId || record.sourceSessionId === options.homeSessionId ? '家里' : `窗口 ${sessionMarker(record.sourceSessionId)}`)
      : meta.conversationType === 'group'
        ? chatLabel(meta.channel, 'group', chats.get(meta.conversationId) || meta.conversationName || meta.conversationId, options.channels)
        : partnerChat
          ? appName(meta.channel, options.channels)
          : chatLabel(meta.channel, 'private', chats.get(meta.conversationId) || meta.conversationName || meta.conversationId, options.channels);
    const speaker = record.role === 'assistant'
      ? options.names.companion
      : byPartner(record, meta)
        ? options.names.partner
        : who(record) ?? record.role;
    const rank: PriorityRank = meta?.conversationType === 'group' ? 0 : (!meta?.channel || partnerChat ? 2 : 1);
    return { line: `[${time} ${venue}] ${speaker}：${text.replace(/\n/g, '\n  ')}`, rank };
  });

  const maxChars = options.maxChars ?? DEFAULT_REVIEW_CHAT_MAX_CHARS;
  const fullBody = items.map(item => item.line).join('\n');
  if (DIGEST_HEADER.length + 1 + fullBody.length <= maxChars) return `${DIGEST_HEADER}\n${fullBody}`;

  const lead = `${DIGEST_HEADER}\n${TRUNCATION_NOTE}`;
  const budget = Math.max(0, maxChars - lead.length - 1);
  let total = fullBody.length;
  const dropped = new Set<number>();
  const dropOrder = ([0, 1, 2] as const).flatMap(rank =>
    items.flatMap((item, index) => item.rank === rank ? [index] : []),
  );
  for (const index of dropOrder) {
    if (total <= budget || items.length - dropped.size <= 1) break;
    dropped.add(index);
    total -= items[index]!.line.length + 1;
  }
  const kept = items.filter((_, index) => !dropped.has(index)).map(item => item.line);
  let body = kept.join('\n');
  if (body.length > budget && kept.length === 1) {
    const chars = Array.from(body);
    body = budget > 1 ? `…${chars.slice(-(budget - 1)).join('')}` : chars.slice(0, budget).join('');
  }
  return body ? `${lead}\n${body}` : lead;
}
