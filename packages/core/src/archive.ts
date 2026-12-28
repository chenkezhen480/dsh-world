import { createHash } from 'node:crypto';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { assistantInterrupted } from './assistantStream.ts';
import { isAppendSurfaceEvent, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session';
import type { ArchiveScope, ConversationRecord } from './types.ts';
import { IDENTITY_HEADER_LINE, identityPrefix, legacyIdentityPrefix, speakerIdentity } from './channelIdentity.ts';
import { channelOutgoingMessages, formatChannelOutgoing, replyMessages, replyText } from './channelDelivery.ts';

export const conversationRecordId = (worldId: string, sessionId: string, messageId: string) =>
  createHash('sha256').update(JSON.stringify([worldId, sessionId, messageId])).digest('hex');

export const conversationTurnId = (sessionId: string, turn: number) => `${sessionId}:${turn}`;

export type ConversationMessageRef = Pick<ConversationRecord,
  'recordId' | 'sourceMessageId' | 'sourceSeq' | 'occurredAt' | 'sentAt'>;

/** Shared by the archive and private training samples. Keep content and speaker details out of the link. */
export function conversationMessageRef(
  worldId: string, sessionId: string, event: Extract<SessionEvent, { type: 'user/message' | 'assistant/message' }>,
): ConversationMessageRef {
  const message = event.type === 'user/message' ? event.data : event.data.message;
  const source = message.source;
  const sentAt = event.type === 'user/message' && 'identity' in source && speakerIdentity(source.identity)
    && 'sentAt' in source && typeof source.sentAt === 'string' ? Date.parse(source.sentAt) : NaN;
  return {
    recordId: conversationRecordId(worldId, sessionId, message.id),
    sourceMessageId: message.id, sourceSeq: event.seq, occurredAt: new Date(event.time).toISOString(),
    ...(Number.isFinite(sentAt) ? { sentAt: new Date(sentAt).toISOString() } : {}),
  };
}

export function visibleText(content: readonly ContentBlock[]): string {
  return content.flatMap(block => {
    if (block.type === 'text') return [block.text];
    if (block.type === 'image' || block.type === 'file') return [JSON.stringify({ type: block.type, attachment: block.attachment })];
    return [];
  }).join('\n');
}

/** A session someone talks in: not a subagent, not delegated. Only these are archived or carry her world. */
export const isOrdinarySession = (header: Pick<SessionHeader, 'origin' | 'delegationDepth'>) => header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0;

export function extractConversationRecords(event: SessionEvent, scope: ArchiveScope): ConversationRecord[] {
  const { header } = scope;
  if (!isOrdinarySession(header) || event.seq < scope.inheritedEventCount) return [];
  if (event.type !== 'user/message' && event.type !== 'assistant/message') return [];
  if (!isAppendSurfaceEvent(event)) return [];
  if (event.type === 'assistant/message' && scope.reviewOnlyTurn) return [];
  const message = event.type === 'user/message' ? event.data : event.data.message;
  const channelOutgoing = event.type === 'user/message' && event.data.source.kind === 'dsh-world-channel-outgoing' ? event.data.source : undefined;
  const legacyWechatOutgoing = event.type === 'user/message' && event.data.source.kind === 'dsh-world-wechat-outgoing' ? event.data.source : undefined;
  const outgoing = channelOutgoing ?? legacyWechatOutgoing;
  if (outgoing && outgoing.worldId !== scope.worldId) return [];
  if (event.type === 'user/message' && message.source.kind !== 'user' && !outgoing) return [];
  const identity = event.type === 'user/message' && 'identity' in message.source ? speakerIdentity(message.source.identity) : undefined;
  const sentMessages = channelOutgoing ? channelOutgoingMessages(channelOutgoing.messages) : legacyWechatOutgoing ? replyMessages(legacyWechatOutgoing.messages) : undefined;
  if (legacyWechatOutgoing && (identity?.channel !== 'wechat' || identity.speakerId !== `wechat:${identity.accountId}`)) throw new Error('Invalid WeChat outgoing identity');
  if (channelOutgoing && !identity) throw new Error('Invalid channel outgoing identity');
  // Channel-inbound images sit inside the user bubble for display, but are never serialized into shared memory.
  const visible = event.type === 'user/message' && !outgoing && identity
    ? visibleText(message.content.filter(block => block.type !== 'image' && block.type !== 'file'))
    : visibleText(message.content);
  const prefix = identity && [identityPrefix(identity, scope.channels), legacyIdentityPrefix(identity)].find(prefix => visible.startsWith(prefix));
  const newline = !prefix && identity ? visible.indexOf('\n') : -1;
  // Also strip headers written by a bundle with a different channel label map (e.g. standalone core reading an existing archive).
  const headerLen = prefix ? prefix.length
    : newline !== -1 && IDENTITY_HEADER_LINE.test(visible.slice(0, newline)) ? newline + 1 : 0;
  const content = channelOutgoing
    ? formatChannelOutgoing(identity!, sentMessages!, channelOutgoing.delivery, scope.channels)
    : legacyWechatOutgoing
      ? `微信待发送给 ${identity!.conversationId}（已生成，发送尚未确认）：\n${replyText(sentMessages!)}`
      : headerLen ? visible.slice(headerLen) : visible;
  if (!content.trim()) return [];
  const turn = event.type === 'assistant/message' ? event.data.turn : scope.turn;
  if (!Number.isSafeInteger(turn) || turn < 1) throw new Error(`dsh-world: no host turn for ${header.id}/${event.seq}`);
  return [{
    schemaVersion: 1, worldId: scope.worldId,
    ...conversationMessageRef(scope.worldId, header.id, event),
    sourceSessionId: header.id, turnId: conversationTurnId(header.id, turn),
    role: event.type === 'user/message' && !outgoing ? 'user' : 'assistant', content, ...identity,
    ...(legacyWechatOutgoing && sentMessages ? { wechatDelivery: { status: 'pending' as const, confirmed: 0, total: sentMessages.length } } : {}),
    ...(channelOutgoing?.delivery ? { delivery: channelOutgoing.delivery } : {}),
    status: event.type === 'assistant/message' && assistantInterrupted(event.data) ? 'interrupted' : 'complete',
  }];
}
