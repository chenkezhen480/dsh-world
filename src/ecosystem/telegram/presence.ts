/**
 * Telegram 的未读模型（M2）：仿 qq-native/presence.ts。
 *
 * 只在内存里：她没看到的群聊/私聊各有几条、最后是谁说的、多久前 —— 只报事实，不带正文。
 * ElsewhereSource.news 从这里取（别处的动静）。
 */
import { ago, type ElsewhereNews, type ElsewhereSource } from 'dsh-world-core/internal/elsewhere';

export type TelegramPresenceKind = 'group' | 'private';
interface Activity { name: string; speaker: string; at: number; self?: boolean }
interface Row {
  kind: TelegramPresenceKind;
  id: string;
  conversationKey?: string;
  last: Activity;
  received: number;
  read: number;
  lastMissed?: { speaker: string; at: number; mark: number };
}
export interface TelegramPresenceRecord extends Activity {
  kind: TelegramPresenceKind;
  id: string;
  conversationKey?: string;
  unread?: boolean;
}

/** ElsewhereSource.look 的占位文案：telegram_history 工具 M5 才注册。 */
export const TELEGRAM_ELSEWHERE_LOOK = 'Telegram 用 telegram_history 看';

const clean = (value: string) => [...value.replace(/[\r\n\u0000-\u001f「」]/g, ' ')].slice(0, 40).join('');

export function createTelegramPresence() {
  const rows = new Map<string, Row>();
  const keyOf = (kind: TelegramPresenceKind, id: string) => `${kind}:${id}`;
  const unreadCount = (row: Row) => row.received - row.read;
  let mark = 0;

  function record(entry: TelegramPresenceRecord): void {
    const key = keyOf(entry.kind, entry.id);
    const previous = rows.get(key);
    const sameChat = !entry.conversationKey || !previous?.conversationKey || entry.conversationKey === previous.conversationKey;
    const last: Activity = {
      name: clean(entry.name || entry.id), speaker: clean(entry.speaker || '某人'), at: entry.at, self: entry.self,
    };
    const row: Row = sameChat && previous ? previous : { kind: entry.kind, id: entry.id, last, received: 0, read: 0 };
    row.last = last;
    row.conversationKey = entry.conversationKey ?? row.conversationKey;
    if (entry.unread) {
      row.received += 1;
      row.lastMissed = { speaker: last.speaker, at: last.at, mark: ++mark };
    }
    rows.set(key, row);
  }

  function news(now: Date, currentKey?: string): ElsewhereNews[] {
    return [...rows.values()]
      .flatMap(row => {
        const last = row.lastMissed;
        const count = unreadCount(row);
        if (!last || !count || (currentKey && currentKey === row.conversationKey)) return [];
        const item: ElsewhereNews = {
          key: `telegram:${row.kind}:${row.id}`,
          mark: `${count}:${last.mark}`,
          text: `${row.kind === 'group' ? 'Telegram 群' : 'Telegram 私聊'}「${row.last.name}」${count > 99 ? '99+' : count} 条我还没看到，最后是${last.speaker}（${ago(now.getTime() - last.at)}）`,
        };
        return [{ at: last.at, news: item }];
      })
      .sort((a, b) => b.at - a.at)
      .map(row => row.news);
  }

  return {
    clear(): void { rows.clear(); },

    record,

    markRead(kind: TelegramPresenceKind, id: string, info?: Activity): void {
      if (info) record({ kind, id, ...info });
      const row = rows.get(keyOf(kind, id));
      if (row) row.read = row.received;
    },

    /** Only acknowledge the messages already present when the turn starts. */
    acknowledge(kind: TelegramPresenceKind, id: string): () => void {
      const key = keyOf(kind, id);
      const row = rows.get(key);
      const through = row?.received ?? 0;
      return () => { if (row && rows.get(key) === row) row.read = Math.max(row.read, through); };
    },

    unreadCount(kind: TelegramPresenceKind, id: string): number {
      const row = rows.get(keyOf(kind, id));
      return row ? unreadCount(row) : 0;
    },

    /** 聊天显示用的名字（最后一次 record 里的 name）；没记录过就是 undefined。 */
    chatName(kind: TelegramPresenceKind, id: string): string | undefined {
      return rows.get(keyOf(kind, id))?.last.name;
    },

    totalUnread(): number {
      return [...rows.values()].reduce((total, row) => total + unreadCount(row), 0);
    },

    unread: news,
    news,
  };
}

export type TelegramPresence = ReturnType<typeof createTelegramPresence>;

/** ElsewhereSource 兼容的 Telegram 来源：look 是占位文案，news 取未读。 */
export function telegramElsewhereSource(presence: TelegramPresence, sessionKey?: (sessionId: string) => string | undefined): ElsewhereSource {
  return {
    look: TELEGRAM_ELSEWHERE_LOOK,
    news: (now, session) => presence.news(now, sessionKey?.(session.id)),
  };
}
