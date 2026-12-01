import { ago, type ElsewhereNews } from '../../elsewhere.ts';

type Kind = 'group' | 'private';
interface Activity { name: string; speaker: string; at: number; self?: boolean }
interface Row {
  kind: Kind;
  id: string;
  conversationKey?: string;
  last: Activity;
  received: number;
  read: number;
  lastMissed?: { speaker: string; at: number; mark: number };
}

const clean = (value: string) => [...value.replace(/[\r\n\u0000-\u001f「」]/g, ' ')].slice(0, 40).join('');
const QUIET_WINDOW_MS = 24 * 60 * 60_000;

/** Ephemeral presence tracker for QQ chats: unread counts feed `elsewhere`, quiet chats feed alarm `presence`. */
export function createQqPresence() {
  const rows = new Map<string, Row>();
  const keyOf = (kind: Kind, id: string) => `${kind}:${id}`;
  const unreadCount = (row: Row) => row.received - row.read;
  let mark = 0;

  function record(entry: Activity & { kind: Kind; id: string; conversationKey?: string; unread?: boolean }): void {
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

  return {
    clear(): void { rows.clear(); },

    record,

    markRead(kind: Kind, id: string, info?: Activity): void {
      if (info) record({ kind, id, ...info });
      const row = rows.get(keyOf(kind, id));
      if (row) row.read = row.received;
    },

    /** Only acknowledge the messages already present when the turn starts. */
    acknowledge(kind: Kind, id: string): () => void {
      const key = keyOf(kind, id);
      const row = rows.get(key);
      const through = row?.received ?? 0;
      return () => { if (row && rows.get(key) === row) row.read = Math.max(row.read, through); };
    },

    unreadCount(kind: Kind, id: string): number {
      const row = rows.get(keyOf(kind, id));
      return row ? unreadCount(row) : 0;
    },

    totalUnread(): number {
      return [...rows.values()].reduce((total, row) => total + unreadCount(row), 0);
    },

    unread(now: Date, currentKey?: string): ElsewhereNews[] {
      return [...rows.values()]
        .flatMap(row => {
          const last = row.lastMissed;
          const count = unreadCount(row);
          if (!last || !count || (currentKey && currentKey === row.conversationKey)) return [];
          const news: ElsewhereNews = {
            key: `qq:${row.kind}:${row.id}`,
            mark: `${count}:${last.mark}`,
            text: `${row.kind === 'group' ? 'QQ 群' : 'QQ 私聊'}「${row.last.name}」${count > 99 ? '99+' : count} 条我还没看到，最后是${last.speaker}（${ago(now.getTime() - last.at)}）`,
          };
          return [{ at: last.at, news }];
        })
        .sort((a, b) => b.at - a.at)
        .map(row => row.news);
    },

    quiet(now: Date): string | undefined {
      const nowMs = now.getTime();
      const quietRows = [...rows.values()]
        .filter(row => unreadCount(row) === 0 && nowMs - row.last.at >= -60_000 && nowMs - row.last.at <= QUIET_WINDOW_MS)
        .sort((a, b) => b.last.at - a.last.at);
      if (!quietRows.length) return undefined;
      const entries = quietRows.slice(0, 8).map(({ last }) => {
        const elapsed = ago(nowMs - last.at);
        const who = last.self ? '我自己' : last.speaker;
        return `「${last.name}」${elapsed.endsWith('前') ? elapsed.slice(0, -1) + '没人说话' : '刚刚有发言'}，最后是${who}`;
      });
      if (quietRows.length > entries.length) entries.push(`另有 ${quietRows.length - entries.length} 个会话`);
      return 'QQ：' + entries.join('；');
    },
  };
}
