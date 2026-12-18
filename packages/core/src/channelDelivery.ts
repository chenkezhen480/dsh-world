import type { ConversationRecord, DeliveryState } from './types.ts';

export type ChannelOutgoingMessage =
  | { type: 'text'; text: string }
  | { type: 'image' | 'sticker'; path: string }
  | { type: 'sticker'; stickerId: string };

export function replyText(messages: readonly ChannelOutgoingMessage[]): string {
  return messages.map(message => message.type === 'text' ? message.text : 'stickerId' in message
    ? `【表情包 ${message.stickerId}】` : `【${message.type === 'image' ? '图片' : '表情包'} ${message.path}】`).join('\n\n');
}

export function replyMessages(value: unknown): ChannelOutgoingMessage[] {
  if (!Array.isArray(value) || !value.length || value.length > 16) throw new Error('一次需要 1–16 条微信消息');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('无效的微信消息');
    const input = item as Record<string, unknown>;
    if (input.type === 'text' && typeof input.text === 'string' && input.text.trim() && !input.text.includes('\0') && Buffer.byteLength(input.text) < 4095) return { type: 'text', text: input.text };
    if (input.type === 'sticker' && typeof input.stickerId === 'string' && /^st_[A-Za-z0-9_-]+$/.test(input.stickerId)) return { type: 'sticker', stickerId: input.stickerId };
    if ((input.type === 'image' || input.type === 'sticker') && typeof input.path === 'string' && input.path && input.path.length < 1024 && !input.path.includes('\0')) return { type: input.type, path: input.path };
    throw new Error('文字超长，或图片/表情缺少有效路径或表情 ID');
  });
}

/** A stored channel reply is its delivery status line, then the words she sent. */
export const replyWords = (record: Pick<ConversationRecord, 'content'>) => record.content.slice(record.content.indexOf('\n') + 1);

export function wechatDeliveryPatch(record: ConversationRecord, delivery: DeliveryState): Pick<ConversationRecord, 'content' | 'wechatDelivery'> {
  if (delivery.status === 'pending') return { content: record.content, wechatDelivery: delivery };
  const detail = delivery.status === 'sent' ? '整批已确认' : delivery.status === 'failed' ? '整批未发送' : `第 ${delivery.confirmed + 1} 条结果不明，后续未发送`;
  return { content: `微信回复给 ${record.conversationId}（已确认发送 ${delivery.confirmed}/${delivery.total}；${detail}）：\n${replyWords(record)}`, wechatDelivery: delivery };
}
