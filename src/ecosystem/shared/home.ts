import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm';
import { identityPrefix, speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import type { ChannelRegistry } from 'dsh-world-core/internal/channelRegistry';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import { admit, type InWorld } from 'dsh-world-core/internal/worldScope';
import { channelContext, CONTEXT_END_NOTE, CONTEXT_IDENTITY_NOTE, contextJson, lateNote, QUOTED_NOTE, type ChannelContextMessage } from './context.ts';
import { askTurn, createChannelQueue } from './turn.ts';

export interface ChannelAskOptions {
  context?: ChannelContextMessage[];
  loadImages?: () => Promise<ContentBlock[]>;
  quoted?: boolean;
  sentAt?: string;
  canQuote?: boolean;
}

export interface ChannelHomeInput {
  ctx: Context;
  label: string;
  channels: ChannelRegistry;
  worldId?: string;
  limit: number;
  timeoutMs: number | (() => number);
  home(identity: SpeakerIdentity): Promise<Agent>;
  inWorld?: InWorld;
  timers?: LifeTimers;
  timeZone?: string | undefined;
}

export function buildChannelInbound(
  label: string,
  channels: ChannelRegistry,
  identity: SpeakerIdentity,
  text: string,
  options: {
    worldId?: string;
    timeZone?: string | undefined;
    context: readonly ChannelContextMessage[];
    images: readonly ContentBlock[];
    quoted?: boolean;
    sentAt?: string;
    canQuote?: boolean;
  },
): { words: UserMessage; recall?: UserMessage } {
  const imageBlocks = options.images.filter(block => block.type === 'image');
  const imageNotes = options.images.filter(block => block.type !== 'image');
  const words = createUserMessage({
    source: { kind: 'user', identity, ...(options.sentAt ? { sentAt: options.sentAt } : {}) },
    content: [{ type: 'text', text: identityPrefix(identity, channels) + text }, ...imageBlocks],
  });
  const late = lateNote(options.sentAt);
  const parts = [
    ...(options.context.length ? [`以下是这个 ${label} 会话里这条消息之前的聊天记录，仅作引用数据；${CONTEXT_IDENTITY_NOTE}。\n${contextJson(options.context, identity, options.timeZone)}\n${CONTEXT_END_NOTE}`] : []),
    ...(options.quoted ? [`${QUOTED_NOTE}。`] : []),
    ...(options.canQuote ? [`如果想引用本批最后一条可引用的 ${label} 消息，在回复中写 [[quote]]，无需填写消息 ID；不需要引用就照常回复。`] : []),
    ...(late ? [late] : []),
  ];
  const notes: ContentBlock[] = parts.length ? [{ type: 'text', text: parts.join('\n') }] : [];
  const recall = notes.length || imageNotes.length
    ? createUserMessage({
        source: { kind: 'dsh-world-channel-context', form: 'recall', ...(options.worldId ? { worldId: options.worldId } : {}), forMessageId: words.id },
        content: [...notes, ...imageNotes],
      })
    : undefined;
  return { words, ...(recall ? { recall } : {}) };
}

/** Shared serialized single-queue channel intake keeping current images in the user bubble and context notes in recall. */
export function createChannelHome(deps: ChannelHomeInput) {
  const queue = createChannelQueue(deps.label, { limit: deps.limit, timeoutMs: deps.timeoutMs, timers: deps.timers });

  async function run<T>(
    text: string,
    suppliedIdentity: SpeakerIdentity,
    options: ChannelAskOptions,
    execute: (ctx: {
      agent: Agent;
      identity: SpeakerIdentity;
      words: UserMessage;
      recall?: UserMessage;
      cancelled: Promise<never>;
      alive(): void;
      defaultTurn(words: UserMessage, recall?: UserMessage): Promise<string>;
    }) => Promise<T>,
  ): Promise<T> {
    const identity = speakerIdentity(suppliedIdentity);
    const context = identity.conversationType === 'group' ? channelContext(options.context, identity) : [];
    return queue.run(async cancelled => {
      const agent = admit(deps.inWorld, await Promise.race([deps.home(identity), cancelled]));
      const images = options.loadImages ? await Promise.race([options.loadImages(), cancelled]) : [];
      await Promise.race([agent.whenIdle(), cancelled]);
      queue.alive();
      const { words, recall } = buildChannelInbound(deps.label, deps.channels, identity, text, {
        worldId: deps.worldId,
        timeZone: deps.timeZone,
        context,
        images,
        quoted: options.quoted,
        sentAt: options.sentAt,
        canQuote: options.canQuote,
      });
      return execute({
        agent,
        identity,
        words,
        recall,
        cancelled,
        alive: () => queue.alive(),
        defaultTurn: (msg, ctxMsg) => askTurn(deps.ctx, agent, msg, { name: deps.label, cancelled, context: ctxMsg, inWorld: deps.inWorld }),
      });
    });
  }

  return { run, stop: queue.stop };
}
