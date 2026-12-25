import type { ArchiveStore } from 'dsh-world-core/internal/store';
import { conversationRecordId } from 'dsh-world-core/internal/archive';
import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import type { WechatMessage } from './messages.ts';
import { channelDeliveryPatch, deliveryOf, formatChannelOutgoing, replyWords, wechatDeliveryPatch } from 'dsh-world-core/internal/channelDelivery';
import { WORLD_CHANNEL_REGISTRY } from '../../channels.ts';
import type { ConversationRecord, DeliveryState } from 'dsh-world-core/internal/types';

export { replyWords, wechatDeliveryPatch };
export interface WechatReceipt { id: string; confirmed: number; status: 'sent' | 'uncertain' | 'failed' }

export interface PreparedReply {
  sessionId: string; messageId: string; seq: number; turn: number; time: number;
  identity: SpeakerIdentity; messages: WechatMessage[];
}

/** Preserve the generated words, not the tool protocol; delivery is confirmed separately by the adapter. */
export function createWechatRecorder(store: Pick<ArchiveStore, 'commitRecords' | 'hasRecord' | 'updateRecord' | 'delivery' | 'registerDelivery' | 'updateDelivery'>, worldId: string, archived: (sessionId: string) => boolean = () => true) {
  async function record(reply: PreparedReply): Promise<string> {
    const sourceMessageId = reply.messageId;
    const recordId = conversationRecordId(worldId, reply.sessionId, sourceMessageId);
    if (!archived(reply.sessionId)) { store.registerDelivery(recordId, reply.messages.length); return recordId; }
    const delivery: DeliveryState = { status: 'pending', confirmed: 0, total: reply.messages.length };
    const content = formatChannelOutgoing(reply.identity, reply.messages, delivery, WORLD_CHANNEL_REGISTRY);
    const projection: ConversationRecord = {
      schemaVersion: 1, worldId, recordId,
      sourceSessionId: reply.sessionId, sourceMessageId, sourceSeq: reply.seq,
      turnId: `${reply.sessionId}:${reply.turn}`, role: 'assistant', occurredAt: new Date(reply.time).toISOString(),
      content, status: 'complete', channel: 'wechat', accountId: reply.identity.accountId,
      conversationId: reply.identity.conversationId, speakerId: `wechat:${reply.identity.accountId}`,
      conversationType: reply.identity.conversationType, conversationName: reply.identity.conversationName,
      delivery,
    };
    await store.commitRecords([projection]);
    // Source archiving may win the insert; enrich the same final message in either order.
    await store.updateRecord(recordId, current => deliveryOf(current)
      ? { content: current.content, ...(current.delivery ? { delivery: current.delivery } : { wechatDelivery: current.wechatDelivery }) }
      : {
        content, delivery: projection.delivery, channel: projection.channel, accountId: projection.accountId,
        conversationId: projection.conversationId, speakerId: projection.speakerId,
        conversationType: projection.conversationType, conversationName: projection.conversationName,
      });
    return recordId;
  }
  function confirmedDelivery(previous: DeliveryState, receipt: WechatReceipt): DeliveryState {
    const { confirmed, status } = receipt;
    if (!Number.isSafeInteger(confirmed) || confirmed < previous.confirmed || confirmed > previous.total
      || !['sent', 'uncertain', 'failed'].includes(status) || (status === 'sent') !== (confirmed === previous.total)
      || (status === 'failed' && confirmed !== 0) || (previous.status === 'sent' && status !== 'sent')) throw new Error('Invalid or stale WeChat receipt');
    return { status, confirmed, total: previous.total };
  }
  async function receipt(receipt: WechatReceipt): Promise<void> {
    if (store.delivery(receipt.id)) {
      if (!store.hasRecord(receipt.id)) { store.updateDelivery(receipt.id, previous => confirmedDelivery(previous, receipt)); return; }
      confirmedDelivery(store.delivery(receipt.id)!, receipt);
    }
    await store.updateRecord(receipt.id, record => {
      const previous = deliveryOf(record);
      if (record.worldId !== worldId || record.channel !== 'wechat' || !previous) throw new Error('Not a WeChat reply');
      return channelDeliveryPatch(record, confirmedDelivery(previous, receipt), WORLD_CHANNEL_REGISTRY);
    });
  }
  return { record, receipt };
}
