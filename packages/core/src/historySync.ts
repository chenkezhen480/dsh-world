import type { Session } from '@deepseek-ai/dsh-session';
import type { ArchiveStore } from './store.ts';
import type { ConversationRecord, ConversationTurn } from './types.ts';

const PAGE_SIZE = 128;
/** Allows minor clock skew / in-flight turns while ignoring historical catchUp backfills from days ago. */
const BACKFILL_SKEW_MS = 5 * 60_000;

interface SyncState {
  syncedSeq: number;
  syncedAt: number;
  seenMessageIds: Set<string>;
}

export interface PreparedHistoryDelta {
  turns: ConversationTurn[];
  syncedSeq: number;
  syncedAt: number;
  commit(): void;
}

/**
 * Tracks per-session archive watermarks so warm sessions receive newly archived turns from other sessions
 * as append-only delta blocks at step 1 without touching the initial `dsh-world-history` cached prefix.
 */
export function createHistorySync(deps: {
  store: Pick<ArchiveStore, 'readSince' | 'lastSequence' | 'readTurn'>;
  worldId: string;
  includes(sessionId: string): boolean;
  now(): number;
}) {
  const states = new WeakMap<Session, SyncState>();

  function surfaceWatermark(session: Session): SyncState {
    const nodes = session.surface.nodes;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const event = session.eventAt(nodes[i]!);
      if (event?.type !== 'user/message') continue;
      const { source } = event.data;
      if ((source.kind === 'dsh-world-history-delta' || source.kind === 'dsh-world-history')
        && (source.worldId === undefined || source.worldId === deps.worldId)
        && typeof source.syncedSeq === 'number') {
        return {
          syncedSeq: source.syncedSeq,
          syncedAt: typeof source.syncedAt === 'number' ? source.syncedAt : deps.now(),
          seenMessageIds: new Set(),
        };
      }
    }
    return { syncedSeq: deps.store.lastSequence(), syncedAt: deps.now(), seenMessageIds: new Set() };
  }

  function stateOf(session: Session): SyncState {
    let state = states.get(session);
    if (!state) {
      state = surfaceWatermark(session);
      states.set(session, state);
    }
    return state;
  }

  async function readFullTurn(turnId: string): Promise<ConversationRecord[]> {
    const messages: ConversationRecord[] = [];
    let afterSeq = -1;
    while (true) {
      const batch = await deps.store.readTurn(turnId, afterSeq, PAGE_SIZE);
      messages.push(...batch);
      if (batch.length < PAGE_SIZE) break;
      afterSeq = batch.at(-1)!.sourceSeq;
    }
    return messages;
  }

  return {
    markSynced(session: Session, syncedSeq: number, syncedAt: number, messageIds: Iterable<string> = []): void {
      states.set(session, { syncedSeq, syncedAt, seenMessageIds: new Set(messageIds) });
    },
    async prepare(session: Session, presentMessageIds: ReadonlySet<string>): Promise<PreparedHistoryDelta> {
      const state = stateOf(session);
      let cursor = state.syncedSeq;
      const floor = state.syncedAt - BACKFILL_SKEW_MS;
      const turnIds = new Set<string>();
      for (let batch = deps.store.readSince(cursor); batch.length; batch = deps.store.readSince(cursor)) {
        for (const { sequence, record } of batch) {
          cursor = sequence;
          if (record.sourceSessionId === session.id || !deps.includes(record.sourceSessionId)) continue;
          const at = Date.parse(record.occurredAt);
          if (!Number.isFinite(at) || at < floor) continue;
          turnIds.add(record.turnId);
        }
      }
      if (cursor === state.syncedSeq) {
        return { turns: [], syncedSeq: state.syncedSeq, syncedAt: state.syncedAt, commit() {} };
      }
      const turns: ConversationTurn[] = [];
      const newlySeen: string[] = [];
      for (const turnId of turnIds) {
        const all = await readFullTurn(turnId);
        if (!all.some(message => message.role === 'assistant')) continue;
        const fresh = all.filter(message => !presentMessageIds.has(message.sourceMessageId) && !state.seenMessageIds.has(message.sourceMessageId));
        if (!fresh.length) continue;
        const occurredAt = fresh.reduce((latest, message) => message.occurredAt > latest ? message.occurredAt : latest, fresh[0]!.occurredAt);
        turns.push({ turnId, occurredAt, messages: fresh });
        for (const message of fresh) newlySeen.push(message.sourceMessageId);
      }
      return {
        turns,
        syncedSeq: cursor,
        syncedAt: state.syncedAt,
        commit(): void {
          if (states.get(session) !== state) return;
          if (cursor > state.syncedSeq) state.syncedSeq = cursor;
          for (const id of newlySeen) state.seenMessageIds.add(id);
        },
      };
    },
  };
}
