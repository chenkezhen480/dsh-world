// Writes a case's history into her archive with the plugin's own store, before DSH starts, at the times it really
// happened: the runner moves the clock instead (faketime.mjs), so dates inside the chats, her notes and "now" agree.
// Sessions get anonymous ids (`lme-<n>`, in time order) so nothing in an id hints at which ones hold the answer; the
// seeded ids are made visible by the lab's patch.
import { join } from 'node:path';

const STORE = '/home/node/.dsh/profiles/web/node_modules/dsh-world/lib/store.js';
const MINUTE = 60_000;
/** LongMemEval writes dates as `2023/04/10 (Mon) 23:07`, local time; the lab's world is in Asia/Shanghai. */
export const localTime = text => {
  const match = /^(\d{4})\/(\d{2})\/(\d{2})(?: \([A-Za-z]+\))? (\d{2}):(\d{2})$/.exec(text.trim());
  if (!match) throw new Error(`看不懂的时间：${text}`);
  return Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:00+08:00`);
};
/** Each session's messages, a minute apart from its start, all before the question. */
export function records(data) {
  const asked = localTime(data.questionDate);
  const sessions = data.sessions.map(session => ({ ...session, at: localTime(session.date) })).sort((a, b) => a.at - b.at);
  return sessions.flatMap((session, s) => {
    let turn = 0;
    const id = `lme-${s + 1}`;
    return session.turns.map((message, i) => {
      if (message.role === 'user') turn++;
      return {
        schemaVersion: 1, worldId: 'lab', recordId: `${id}-${i + 1}`, sourceSessionId: id, sourceMessageId: `${id}-${i + 1}`, sourceSeq: i + 1,
        turnId: `${id}:${Math.max(1, turn)}`, role: message.role === 'user' ? 'user' : 'assistant',
        occurredAt: new Date(Math.min(session.at + i * MINUTE, asked - MINUTE)).toISOString(), content: message.content, status: 'complete',
      };
    });
  });
}
export async function seed(world, data) {
  const { createArchiveStore } = await import(STORE);
  const all = records(data);
  const store = createArchiveStore({ worldId: 'lab', agentPreset: 'standard', timeZone: 'Asia/Shanghai', root: join(world, '..', '..') });
  try { await store.commitRecords(all); } finally { store.close(); }
  return { records: all.length, sessions: data.sessions.length, asked: new Date(localTime(data.questionDate)).toISOString() };
}
