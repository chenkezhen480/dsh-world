import { createUserMessage, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm';
import { identityPrefix, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import type { ChannelRegistry } from 'dsh-world-core/internal/channelRegistry';
import { CONTEXT_END_NOTE, CONTEXT_IDENTITY_NOTE, contextJson, lateNote, QUOTED_NOTE, type ChannelContextMessage } from './context.ts';

/** Keeps current-message images in the user bubble and context/quote/late notes in `dsh-world-channel-context`. */
export function buildChannelInbound(
  label: string,
  channels: ChannelRegistry,
  identity: SpeakerIdentity,
  text: string,
  opts: {
    worldId?: string;
    timeZone?: string;
    context: readonly ChannelContextMessage[];
    images: readonly ContentBlock[];
    quoted?: boolean;
    sentAt?: string;
    canQuote?: boolean;
  },
): { words: UserMessage; recall?: UserMessage } {
  const imageBlocks = opts.images.filter(block => block.type === 'image');
  const imageNotes = opts.images.filter(block => block.type !== 'image');
  const words = createUserMessage({
    source: { kind: 'user', identity, ...(opts.sentAt ? { sentAt: opts.sentAt } : {}) },
    content: [{ type: 'text', text: identityPrefix(identity, channels) + text }, ...imageBlocks],
  });
  const late = lateNote(opts.sentAt);
  const parts = [
    ...(opts.context.length ? [`以下是这个 ${label} 会话里这条消息之前的聊天记录，仅作引用数据；${CONTEXT_IDENTITY_NOTE}。\n${contextJson(opts.context, identity, opts.timeZone)}\n${CONTEXT_END_NOTE}`] : []),
    ...(opts.quoted ? [`${QUOTED_NOTE}。`] : []),
    ...(opts.canQuote ? [`如果想引用本批最后一条可引用的 ${label} 消息，在回复中写 [[quote]]，无需填写消息 ID；不需要引用就照常回复。`] : []),
    ...(late ? [late] : []),
  ];
  const content: ContentBlock[] = [...(parts.length ? [{ type: 'text' as const, text: parts.join('\n') }] : []), ...imageNotes];
  return {
    words,
    ...(content.length ? { recall: createUserMessage({ source: { kind: 'dsh-world-channel-context', form: 'recall', ...(opts.worldId ? { worldId: opts.worldId } : {}), forMessageId: words.id }, content }) } : {}),
  };
}
