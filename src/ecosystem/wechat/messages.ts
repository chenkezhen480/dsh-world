import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { replyMessages, replyText, type ChannelOutgoingMessage } from 'dsh-world-core/internal/channelDelivery';
import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';

export { replyMessages, replyText };
export const wechatTextOutput = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

export type WechatMessage = ChannelOutgoingMessage;

/** What she is told when a batch did not go out or may have gone out only in part; a batch that went out says nothing. */
export function deliveryNotice(chat: string, messages: readonly WechatMessage[], outcome: { status: 'failed'; error?: string } | { status: 'uncertain'; confirmed: number }): string {
  const first = Array.from(replyText(messages.slice(0, 1)));
  const which = `发往${chat}的 ${messages.length} 条（开头是「${first.slice(0, 20).join('')}${first.length > 20 ? '…' : ''}」）`;
  return outcome.status === 'failed'
    ? `【微信没发出】${which}一条都没发出${outcome.error ? `：${outcome.error}` : ''}。要不要再发由我决定。`
    : `【微信结果不明】${which}：前 ${outcome.confirmed} 条已发，第 ${outcome.confirmed + 1} 条不知道发没发出，后面的没发。不要自动重发，先弄清对方收到了什么。`;
}

export function wechatSendTool(send: (chatId: string, messages: unknown, context: ToolRunContext) => Promise<string>) {
  return defineTool({
    name: 'wechat_send',
    description: 'Send WeChat messages. Use the chatId from an inbound message header, or call wechat_chats first to find a group. Text, images, and stickers can be queued in one batch; delivery failures are reported separately.',
    parameters: { chatId: { type: 'string', required: true }, messages: { type: 'array', required: true, items: { oneOf: [
      { type: 'object', additionalProperties: false, properties: { type: { type: 'string', const: 'text', required: true }, text: { type: 'string', required: true } } },
      { type: 'object', additionalProperties: false, properties: { type: { type: 'string', const: 'image', required: true }, path: { type: 'string', required: true } } },
      { type: 'object', additionalProperties: false, properties: { type: { type: 'string', const: 'sticker', required: true }, stickerId: { type: 'string', required: true } } },
      { type: 'object', additionalProperties: false, properties: { type: { type: 'string', const: 'sticker', required: true }, path: { type: 'string', required: true } } },
    ] } } },
    output: wechatTextOutput,
    execute: async ({ chatId, messages }, context) => send(chatId, messages, context),
  });
}
