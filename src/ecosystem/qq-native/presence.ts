import { ago, type ElsewhereNews } from '../../elsewhere.ts';

interface Row {
  kind: 'group' | 'private';
  id: string;
  name: string;
  unreadCount: number;
  lastSpeaker: string;
  lastAt: number;
  lastSelf: boolean;
}

const clean = (value: string) => [...value.replace(/[\r\n\u0000-\u001f「」]/g, ' ')].slice(0, 40).join('');
const QUIET_WINDOW_MS = 24 * 60 * 60_000;

/** Ephemeral presence tracker for QQ chats: unread counts feed `elsewhere`, quiet chats feed alarm `presence`. */
export function createQqPresence() {
  const rows = new Map<string, Row>();
  const keyOf = (kind: 'group' | 'private', id: string) => `${kind}:${id}`;

  return {
    clear(): void {
      rows.clear();
    },

    record(entry: { kind: 'group' | 'private'; id: string; name: string; speaker: string; at: number; self?: boolean; unread: boolean }): void {
      const key = keyOf(entry.kind, entry.id);
      const prev = rows.get(key);
      const unreadCount = entry.unread ? (prev?.unreadCount ?? 0) + 1 : 0;
      rows.set(key, {
        kind: entry.kind,
        id: entry.id,
        name: clean(entry.name || prev?.name || entry.id),
        unreadCount,
        lastSpeaker: clean(entry.speaker || prev?.lastSpeaker || '某人'),
        lastAt: entry.at,
        lastSelf: entry.self ?? false,
      });
    },

    markRead(kind: 'group' | 'private', id: string, info?: { name?: string; speaker?: string; at?: number; self?: boolean }): void {
      const key = keyOf(kind, id);
      const prev = rows.get(key);
      if (!prev) {
        if (!info?.at) return;
        rows.set(key, {
          kind,
          id,
          name: clean(info.name || id),
          unreadCount: 0,
          lastSpeaker: clean(info.speaker || '某人'),
          lastAt: info.at,
          lastSelf: info.self ?? false,
        });
        return;
      }
      prev.unreadCount = 0;
      if (info?.name) prev.name = clean(info.name);
      if (info?.speaker) prev.lastSpeaker = clean(info.speaker);
      if (info?.at !== undefined) prev.lastAt = info.at;
      if (info?.self !== undefined) prev.lastSelf = info.self;
    },

    unreadCount(kind: 'group' | 'private', id: string): number {
      return rows.get(keyOf(kind, id))?.unreadCount ?? 0;
    },

    unread(now: Date): ElsewhereNews[] {
      return [...rows.values()]
        .filter(row => row.unreadCount > 0)
        .sort((a, b) => b.lastAt - a.lastAt)
        .map(row => ({
          key: `qq:${row.kind}:${row.id}`,
          mark: `${row.unreadCount}:${row.lastAt}`,
          text: `${row.kind === 'group' ? 'QQ 群' : 'QQ 私聊'}「${clean(row.name)}」${row.unreadCount > 99 ? '99+' : row.unreadCount} 条我还没看到，最后是${row.lastSelf ? '我自己' : clean(row.lastSpeaker)}（${ago(now.getTime() - row.lastAt)}）`,
        }));
    },

    quiet(now: Date): string | undefined {
      const nowMs = now.getTime();
      const quietRows = [...rows.values()]
        .filter(row => row.unreadCount === 0 && nowMs - row.lastAt >= -60_000 && nowMs - row.lastAt <= QUIET_WINDOW_MS)
        .sort((a, b) => b.lastAt - a.lastAt);
      if (!quietRows.length) return undefined;
      const entries = quietRows.slice(0, 8).map(row => {
        const elapsed = ago(nowMs - row.lastAt);
        const who = row.lastSelf ? '我自己' : clean(row.lastSpeaker);
        return `「${clean(row.name)}」${elapsed.endsWith('前') ? elapsed.slice(0, -1) + '没人说话' : '刚刚有发言'}，最后是${who}`;
      });
      if (quietRows.length > entries.length) entries.push(`另有 ${quietRows.length - entries.length} 个会话`);
      return 'QQ：' + entries.join('；');
    },
  };
}
