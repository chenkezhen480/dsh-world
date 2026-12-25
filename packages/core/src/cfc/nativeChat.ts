import { createHash } from 'node:crypto';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { conversationMessageRef, type ConversationMessageRef } from '../archive.ts';
import { assistantInterrupted } from '../assistantStream.ts';
import type { Prepared, Turn } from './turn.ts';

export const contentDigest = (text: string) => createHash('sha256').update(text).digest('hex');
type SafeTurn = Exclude<Turn, { kind: 'chat' }> | Omit<Extract<Turn, { kind: 'chat' }>, 'userText'>;
type Result = 'sent' | 'silent' | 'failed' | 'cancelled';
interface Entry {
  turn: number;
  signal: AbortSignal;
  check(): boolean;
  ready: boolean;
  digest?: string;
  observed: boolean;
  worldId: string;
  replyMessage?: ConversationMessageRef;
  record?: (reply?: ConversationMessageRef) => void;
  id?: string;
}
interface Options {
  prepare(turn: Turn, role: unknown, signal: AbortSignal): Promise<Prepared>;
  stage(turn: SafeTurn, prepared: Pick<Prepared, 'visible' | 'expectsReply' | 'expectReply' | 'pulse' | 'degraded'>, position: number): string;
  capture?(turn: SafeTurn, position: number, prepared: Prepared): (reply?: ConversationMessageRef) => void;
  finish(deliveryId: string, status: Result, ts: number): void;
}

/** Correlate only this room turn’s actual final assistant event, not streamed deltas or prior tool narration. */
export function createNativeCfcChat(options: Options) {
  const active = new Map<string, Entry>();
  function reserve(turn: Turn, position: number, signal: AbortSignal, check: () => boolean, deliveryId?: string) {
    const session = turn.homeSessionId;
    if (signal.aborted || !check() || active.has(session)) return;
    const entry: Entry = { worldId: turn.worldId, turn: position, signal, check, ready: false, observed: false, id: deliveryId };
    active.set(session, entry);
    const current = () => active.get(session) === entry && !signal.aborted && check();
    return {
      signal, current,
      async onRole(role: unknown, callSignal: AbortSignal) {
        if (!current() || callSignal.aborted) throw new Error('CfC room turn is no longer current');
        const prepared = await options.prepare(turn, role, callSignal);
        const { visible, expectsReply, expectReply, pulse, degraded } = prepared;
        if (!current() || callSignal.aborted || entry.ready) throw new Error('CfC room turn is no longer current');
        const binding: SafeTurn = turn.kind === 'chat' ? (() => {
          const { userText: _privateText, ...scope } = turn;
          return scope;
        })() : turn;
        entry.id = options.stage(binding, { visible, expectsReply, ...(expectReply !== undefined ? { expectReply } : {}), pulse, ...(degraded ? { degraded } : {}) }, position);
        entry.digest = visible === null ? undefined : contentDigest(visible);
        entry.record = options.capture?.(binding, position, prepared);
        entry.ready = true;
      },
    };
  }
  return {
    reserve,
    event(session: string, event: SessionEvent) {
      const e = active.get(session);
      if (!e) return;
      if (event.type === 'assistant/message' && e.turn === event.data.turn && e.ready) {
        const { content } = event.data.message;
        const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
        e.observed = Boolean(e.digest && !assistantInterrupted(event.data) && !content.some(block => block.type === 'tool-call') && contentDigest(text) === e.digest);
        if (e.observed && e.record && event.data.message.id && Number.isFinite(event.time)) {
          e.replyMessage = conversationMessageRef(e.worldId, session, event);
        }
      }
      if (event.type !== 'turn/end' || e.turn !== event.data.turn) return;
      active.delete(session);
      if (!e.id) return;
      const status: Result = e.observed ? 'sent'
        : e.signal.aborted || !e.check() ? 'cancelled'
        : event.data.reason.kind !== 'completed' ? 'failed'
        : e.ready && e.digest === undefined ? 'silent' : 'failed';
      options.finish(e.id, status, event.time);
      if (status === 'sent' || status === 'silent') e.record?.(e.replyMessage);
    },
    clear() { active.clear(); },
    busy(session: string) { return active.has(session); },
  };
}
