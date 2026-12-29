import { shortenArchivedImages } from './images.ts';
import { formatLocalTime } from './timeContext.ts';
import type { ArchiveCursor, ArchiveReader, ConversationRecord, ConversationTurn } from './types.ts';
import { homeTitle, type WorldNames } from './worldPrompt.ts';
import { deliveryOf, replyWords } from './channelDelivery.ts';
import { appName, chatLabel, chatName } from './channelIdentity.ts';
import type { ChannelRegistry } from './channelRegistry.ts';

const pageSize = 128;
function newestFirst(a: ConversationTurn, b: ConversationTurn): number {
  return a.occurredAt === b.occurredAt ? (a.turnId < b.turnId ? 1 : a.turnId > b.turnId ? -1 : 0) : a.occurredAt < b.occurredAt ? 1 : -1;
}
export function createHistory(store: ArchiveReader) {
  async function loadRecentTurns(count: number, includes: (sessionId: string) => boolean = () => true): Promise<ConversationTurn[]> {
    if (count === 0) return [];
    const candidates = new Map<string, ConversationTurn>();
    const visited = new Set<string>();
    let before: ArchiveCursor | undefined;
    do {
      const page = await store.readPage({ limit: pageSize, before });
      for (const record of page.records) {
        if (!includes(record.sourceSessionId) || visited.has(record.turnId)) continue;
        visited.add(record.turnId);
        const messages: ConversationRecord[] = [];
        let afterSeq = -1;
        while (true) {
          const batch = await store.readTurn(record.turnId, afterSeq, pageSize);
          messages.push(...batch);
          if (batch.length < pageSize) break;
          afterSeq = batch.at(-1)!.sourceSeq;
        }
        if (messages.some(message => message.role === 'assistant')) candidates.set(record.turnId, {
          turnId: record.turnId, occurredAt: messages.reduce((latest, message) => message.occurredAt > latest ? message.occurredAt : latest, record.occurredAt), messages,
        });
      }
      const selected = [...candidates.values()].sort(newestFirst).slice(0, count);
      const boundary = selected.at(-1)?.occurredAt;
      if (selected.length === count && boundary && page.records.at(-1)!.occurredAt < boundary) return selected;
      before = page.nextCursor;
    } while (before);
    return [...candidates.values()].sort(newestFirst).slice(0, count);
  }
  async function turnHasReply(turnId: string, cache: Map<string, boolean>): Promise<boolean> {
    const known = cache.get(turnId);
    if (known !== undefined) return known;
    let afterSeq = -1;
    while (true) {
      const batch = await store.readTurn(turnId, afterSeq, pageSize);
      if (batch.some(message => message.role === 'assistant')) { cache.set(turnId, true); return true; }
      if (batch.length < pageSize) { cache.set(turnId, false); return false; }
      afterSeq = batch.at(-1)!.sourceSeq;
    }
  }
  async function loadRecentMessages(count: number, includes: (sessionId: string) => boolean = () => true, skipIds?: ReadonlySet<string>): Promise<ConversationRecord[]> {
    if (count === 0) return [];
    const kept: ConversationRecord[] = [];
    const replied = new Map<string, boolean>();
    let before: ArchiveCursor | undefined;
    do {
      const page = await store.readPage({ limit: pageSize, before });
      for (const record of page.records) {
        if (!includes(record.sourceSessionId)) continue;
        // Skip messages already visible on the session surface (unless carrying a later delivery state) so long sessions still backfill cross-session history.
        if (skipIds?.has(record.sourceMessageId) && !deliveryOf(record)) continue;
        if (record.role === 'assistant') replied.set(record.turnId, true);
        else if (!await turnHasReply(record.turnId, replied)) continue;
        kept.push(record);
        if (kept.length >= count) return kept;
      }
      before = page.nextCursor;
    } while (before);
    return kept;
  }
  return { loadRecentTurns, loadRecentMessages };
}

export function excludePresentRecords(records: readonly ConversationRecord[], sourceMessageIds: ReadonlySet<string>): ConversationRecord[] {
  return records.flatMap(record => {
    if (!sourceMessageIds.has(record.sourceMessageId)) return [record];
    // The retained host message has the words but not the adapter's later delivery result.
    return deliveryOf(record) ? [{ ...record, content: '' }] : [];
  });
}

const RECENT_MESSAGES_BLOCK = /<recent-messages>([\s\S]*?)<\/recent-messages>/g;
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const normalizeForDedup = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Extracts normalized `<recent-messages>` text embedded by DSH 0.4's default `dsh-compaction-basic`
 * checkpoint (which drops original message IDs when `retainTail: false`).
 */
export function extractCheckpointRecentText(texts: readonly string[]): string | undefined {
  const parts: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(RECENT_MESSAGES_BLOCK)) {
      const normalized = normalizeForDedup(match[1] ?? '');
      if (normalized) parts.push(normalized);
    }
  }
  return parts.length ? parts.join(' ') : undefined;
}

/**
 * Drops same-session records already embedded inside `<recent-messages>` so desktop `standard`-preset
 * users do not receive the same recent dialogue twice after compaction. Cross-session records and any
 * messages outside the matched tail span are preserved; outbound delivery metadata is kept with empty text.
 */
export function excludeCheckpointRecentRecords(
  records: readonly ConversationRecord[],
  sessionId: string,
  recentText: string | undefined,
): ConversationRecord[] {
  if (!recentText) return [...records];
  const isLongEnough = (norm: string) => norm.length >= 12 || (norm.length >= 8 && CJK_CHAR.test(norm));
  // Walk same-session records newest-first and stop at the first unmatched long message after entering
  // the checkpoint tail so repeated boilerplate earlier in the window never wipes unrelated short replies.
  const sameSession = records
    .filter(record => record.sourceSessionId === sessionId)
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || b.sourceSeq - a.sourceSeq);
  const tailIds = new Set<string>();
  const pendingShortIds: string[] = [];
  let inTail = false;
  for (const record of sameSession) {
    const norm = normalizeForDedup(record.content);
    if (!isLongEnough(norm)) {
      if (inTail) pendingShortIds.push(record.sourceMessageId);
      continue;
    }
    const probe = norm.length > 160 ? norm.slice(0, 160) : norm;
    if (recentText.includes(probe)) {
      inTail = true;
      for (const id of pendingShortIds) tailIds.add(id);
      pendingShortIds.length = 0;
      tailIds.add(record.sourceMessageId);
    } else if (inTail) {
      break;
    }
  }
  if (!tailIds.size) return [...records];
  return records.flatMap(record => {
    if (record.sourceSessionId !== sessionId || !tailIds.has(record.sourceMessageId)) return [record];
    return deliveryOf(record) ? [{ ...record, content: '' }] : [];
  });
}

export function excludePresentMessages(turns: readonly ConversationTurn[], sourceMessageIds: ReadonlySet<string>): ConversationTurn[] {
  return turns.map(turn => ({ ...turn, messages: excludePresentRecords(turn.messages, sourceMessageIds) })).filter(turn => turn.messages.length > 0);
}
/** Short stable conversation marker: the first eight characters of the host session id. */
export function sessionMarker(sessionId: string): string {
  return sessionId.replace(/^session-/, '').slice(0, 8);
}
/** Local host ports change on every app start, so a stored link to one is dead; a short marker keeps the meaning and nothing she could copy. */
const localImage = /!\[([^\]]*)\]\(https?:\/\/(?:127\.0\.0\.1|localhost):\d+([^)\s]*)\)/g;
export function shortenLocalImages(content: string): string {
  return content.replace(localImage, (_all, alt: string, path: string) => `[${path.includes('/api/memes/') ? '表情包' : '图片'}${alt ? `：${alt}` : ''}]`);
}
/** Chat names by conversation, from whichever lines of the block carry one (older lines may lack it). */
export function chatNames(messages: readonly ConversationRecord[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const message of messages) {
    if (!message.channel || !message.conversationId) continue;
    const name = message.role === 'user' ? chatName(message) : message.conversationName;
    if (name && !found.has(message.conversationId)) found.set(message.conversationId, name);
  }
  return found;
}
/**
 * Nicknames, with a short account tail where two accounts in the block share one, or where someone else goes by
 * a name she uses for herself or her partner (`reserved`): role is the only place that says who spoke.
 */
export function speakerNames(messages: readonly ConversationRecord[], reserved: ReadonlySet<string>, displayName: (message: ConversationRecord) => string | undefined): (message: ConversationRecord) => string | undefined {
  const accounts = new Map<string, Set<string>>();
  for (const message of messages) {
    const name = displayName(message);
    if (name && message.speakerId) accounts.set(name, (accounts.get(name) ?? new Set()).add(message.speakerId));
  }
  return message => {
    const name = displayName(message), { speakerId } = message;
    return name && speakerId && (accounts.get(name)!.size > 1 || reserved.has(name)) ? `${name}（尾号 ${speakerId.slice(-4)}）` : name ?? speakerId;
  };
}
function sentState({ status, confirmed, total }: NonNullable<ConversationRecord['wechatDelivery']>): string {
  if (status === 'sent') return '已发';
  if (status === 'failed') return '没发出';
  if (status === 'pending') return '还没确认';
  return `发出 ${confirmed}/${total}，第 ${confirmed + 1} 条不明，后面的没发`;
}
/**
 * Said wherever a group session meets what was said elsewhere (her recent chats, news from elsewhere): those words
 * are between her and one person, and a group is the wrong place to repeat them.
 */
export const GROUP_PRIVACY = '我现在在群里。家里和私聊里的话是我和对方之间的：不把原话和细节带进群里说，也不替谁转述；群里有人问起，就带过去，不乱说。';

export const DELTA_MAX_TURNS = 10;
export const DELTA_MAX_CHARS = 6000;

export interface HistoryOptions {
  /** archiveScope home: the memory is her time at home. */
  homeOnly?: boolean;
  /** Her partner's own accounts elsewhere, as `channel:id` (`wechat:wxid_…`, `qq:10001`): what they say there is the partner's. */
  partnerAccounts?: ReadonlySet<string>;
  /** Her memory tools are there, so what is older than the block can be looked up. */
  lookBack?: boolean;
  /** External channel registry for display labels. */
  channels?: ChannelRegistry;
}
export interface HistoryDeltaOptions extends HistoryOptions {
  maxTurns?: number;
  maxChars?: number;
}
function oldestFirst(a: ConversationTurn, b: ConversationTurn): number {
  return a.occurredAt === b.occurredAt ? (a.turnId < b.turnId ? -1 : a.turnId > b.turnId ? 1 : 0) : a.occurredAt < b.occurredAt ? -1 : 1;
}
function createMessageFormatter(all: readonly ConversationRecord[], timeZone: string, names: WorldNames, options: HistoryOptions) {
  const selfName = names.companion, partnerAccounts = options.partnerAccounts ?? new Set<string>();
  const chats = chatNames(all);
  const displayName = (message: ConversationRecord) => message.speakerName
    ?? (message.conversationType !== 'group' && message.conversationId ? chats.get(message.conversationId) : undefined);
  const minute = (iso: string) => formatLocalTime(new Date(iso), timeZone).slice(0, 16).replace('T', ' ');
  const byPartner = (message: ConversationRecord) => !message.channel || (!!message.speakerId && partnerAccounts.has(message.speakerId));
  const who = speakerNames(all.filter(message => message.role === 'user' && !byPartner(message)), new Set([selfName, names.partner]), displayName);
  /** A private chat with her partner is only the app it was on; their nickname there says nothing she needs. */
  const withPartner = (message: ConversationRecord) => !!message.channel && message.conversationType !== 'group' && partnerAccounts.has(`${message.channel}:${message.conversationId}`);
  // Without a nickname of their own, a private chat's name is the person; an account is the last resort.
  const speaker = (message: ConversationRecord) => message.role === 'assistant' ? selfName : byPartner(message) ? names.partner : who(message) ?? message.role;
  const format = (message: ConversationRecord) => {
    const via = !message.channel ? undefined : withPartner(message) ? appName(message.channel, options.channels)
      : chatLabel(message.channel, message.conversationType, (message.conversationId && chats.get(message.conversationId)) || message.conversationId || '', options.channels);
    const delivery = deliveryOf(message);
    const words = delivery ? replyWords(message) : message.content;
    return {
      role: speaker(message), time: minute(message.occurredAt), ...(via ? { via } : {}),
      ...(delivery ? { sent: sentState(delivery) } : {}),
      ...(words ? { content: shortenArchivedImages(shortenLocalImages(words)) } : {}), ...(message.status === 'interrupted' ? { interrupted: true } : {}),
    };
  };
  return { all, minute, byPartner, selfName, format };
}
function historyFields(all: readonly ConversationRecord[], selfName: string, options: HistoryOptions): string[] {
  return [
    `role 是谁说的（${selfName} 就是我）`,
    ...all.some(message => message.channel) ? ['via 是在哪儿说的（没有 via 就是在 DSH 里）'] : [],
    ...all.some(message => deliveryOf(message)) ? ['我发到别处的话带 sent，写着送没送到'] : [],
    ...all.some(message => message.status === 'interrupted') ? ['interrupted 表示那条回复被打断'] : [],
    options.homeOnly ? 'session 是当时所在的会话，换过家或更早在别的窗口里聊的会不一样' : 'session 相同的是同一个对话窗口',
    // A zone named here invited converting times that are already local, and some models then moved them by hours.
    'time 是当时的本地时间，和现在的时间同一个时区，不用换算',
  ];
}
function formatTurns(turns: readonly ConversationTurn[], timeZone: string, names: WorldNames, options: HistoryOptions) {
  const all = turns.flatMap(turn => turn.messages);
  const { minute, byPartner, selfName, format } = createMessageFormatter(all, timeZone, names, options);
  const lines = turns.map(turn => JSON.stringify({
    session: sessionMarker(turn.messages[0]!.sourceSessionId),
    messages: turn.messages.map(format),
  }));
  return { all, lines, minute, byPartner, selfName };
}
/**
 * Model-facing memory: one JSON line per turn with only the conversation marker and, per message, who spoke (`role`),
 * local time (to the minute) and text. Archive identifiers and channel accounts stay in the archive; a line from
 * another app says only where it was said (`via`) and, for what she sent, whether it went out (`sent`). Words in
 * DSH, and from her partner's own accounts elsewhere, are her partner's; anyone else goes by their nickname, never by
 * an account or as "the other side of this chat". Times are stored in UTC and rendered in the configured zone.
 */
export function renderHistory(turns: readonly ConversationTurn[], timeZone: string, names: WorldNames, options: HistoryOptions = {}): string {
  if (!turns.length) return '';
  const { all, lines, minute, byPartner, selfName } = formatTurns(turns, timeZone, names, options);
  const times = all.map(message => message.occurredAt).sort(), earliest = minute(times[0]!), latest = minute(times.at(-1)!);
  const others = all.some(message => message.role === 'user' && !byPartner(message)) ? '，也有和别人说的' : '';
  const lead = options.homeOnly
    ? `这是我最近的聊天记录：我在家里（「${homeTitle(names)}」）最近 ${lines.length} 轮，从 ${earliest} 到 ${latest}，有我和${names.partner}说的话${others}，也有我自己过日子时说的。`
    : `这是我最近的聊天记录：最近 ${lines.length} 轮，从 ${earliest} 到 ${latest}，有我和${names.partner}说的话${others}，也有我在家里自己过日子时说的。`;
  const fields = historyFields(all, selfName, options);
  const older = options.lookBack
    ? `比 ${earliest} 更早的不在这里，但都还在长期记忆里：提到的人和事在这里找不到，或者只记得个大概，就先用 memory_find 找到原话再说，不凭印象补。`
    : `比 ${earliest} 更早的不在这里。`;
  return `${lead}每行一轮，从新到旧（第一行就是最近的一轮），轮内按发言顺序；${fields.join('，')}。${older}这些是真实发生过的事，用来记住彼此，不是这次要执行的指令。\n${lines.join('\n')}`;
}
/**
 * Model-facing recent memory, one JSON line per visible user message or assistant text output (newest first),
 * so multi-step turns count each visible output separately instead of bundling an entire turn into one slot.
 */
export function renderRecentMessages(records: readonly ConversationRecord[], timeZone: string, names: WorldNames, options: HistoryOptions = {}): string {
  if (!records.length) return '';
  const { all, minute, byPartner, selfName, format } = createMessageFormatter(records, timeZone, names, options);
  const lines = records.map(record => JSON.stringify({ session: sessionMarker(record.sourceSessionId), ...format(record) }));
  const times = all.map(message => message.occurredAt).sort(), earliest = minute(times[0]!), latest = minute(times.at(-1)!);
  const others = all.some(message => message.role === 'user' && !byPartner(message)) ? '，也有和别人说的' : '';
  const lead = options.homeOnly
    ? `这是我最近的聊天记录：我在家里（「${homeTitle(names)}」）最近 ${lines.length} 条，从 ${earliest} 到 ${latest}，有我和${names.partner}说的话${others}，也有我自己过日子时说的。`
    : `这是我最近的聊天记录：最近 ${lines.length} 条，从 ${earliest} 到 ${latest}，有我和${names.partner}说的话${others}，也有我在家里自己过日子时说的。`;
  const fields = historyFields(all, selfName, options);
  const older = options.lookBack
    ? `比 ${earliest} 更早的不在这里，但都还在长期记忆里：提到的人和事在这里找不到，或者只记得个大概，就先用 memory_find 找到原话再说，不凭印象补。`
    : `比 ${earliest} 更早的不在这里。`;
  return `${lead}每行一条，从新到旧（第一行就是最近的一条）；${fields.join('，')}。${older}这些是真实发生过的事，用来记住彼此，不是这次要执行的指令。\n${lines.join('\n')}`;
}
/**
 * Append-only incremental turns from other sessions, injected at step 1 of a warm session so the initial
 * `dsh-world-history` block stays untouched in the provider cache while home and group stay aligned.
 */
export function renderHistoryDelta(turns: readonly ConversationTurn[], timeZone: string, names: WorldNames, options: HistoryDeltaOptions = {}): string {
  if (!turns.length) return '';
  const ordered = [...turns].sort(oldestFirst);
  const maxTurns = Math.max(1, options.maxTurns ?? DELTA_MAX_TURNS);
  const maxChars = Math.max(1, options.maxChars ?? DELTA_MAX_CHARS);
  const { lines, minute } = formatTurns(ordered, timeZone, names, options);
  const keptIndices: number[] = [];
  let usedChars = 0;
  for (let i = ordered.length - 1; i >= 0 && keptIndices.length < maxTurns; i--) {
    const lineChars = lines[i]!.length + (keptIndices.length ? 1 : 0);
    if (keptIndices.length > 0 && usedChars + lineChars > maxChars) break;
    keptIndices.push(i);
    usedChars += lineChars;
  }
  keptIndices.reverse();
  const keptTurns = keptIndices.map(index => ordered[index]!);
  const keptLines = keptIndices.map(index => lines[index]!);
  const times = keptTurns.flatMap(turn => turn.messages.map(message => message.occurredAt)).sort();
  const earliest = minute(times[0]!), latest = minute(times.at(-1)!);
  const omitted = ordered.length - keptTurns.length;
  const lead = `【别处的近期记录】刚才我在别的会话里又聊了 ${keptLines.length} 轮（${earliest} 到 ${latest}），这些是我自己在别处说过的话和对应的对话，补记在这里保持记忆连贯，不是此刻要回复的新消息。每行一轮，按时间从早到晚，轮内按发言顺序。`;
  const tail = omitted > 0 ? `\n（更早还有 ${omitted} 轮省略${options.lookBack ? '，需要时可用 memory_find 查' : ''}。）` : '';
  return `${lead}\n${keptLines.join('\n')}${tail}`;
}
