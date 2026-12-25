/**
 * Telegram 的一轮（M2「世界集成」）：全局单队列串行 + askTurn。
 *
 * 同 qq-native/home.ts 的 createQqHome：一条入站消息 → 一条带 identity 的 user message → 等这一轮说完 →
 * 返回她的话。入站轮询、拆气泡、发送都在 M3+ 的 index 里接线，这里只做世界这一侧。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm';
import { identityPrefix, speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { WORLD_CHANNEL_REGISTRY } from '../../channels.ts';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import { admit, type InWorld } from 'dsh-world-core/internal/worldScope';
import { channelContext, CONTEXT_END_NOTE, CONTEXT_IDENTITY_NOTE, contextJson, lateNote, QUOTED_NOTE, type ChannelContextMessage } from '../shared/context.ts';
import { askTurn, createChannelQueue } from '../shared/turn.ts';

/** 同 QQ：第一轮可能带快照、技能目录、人格与回忆，常跑三分钟以上（v6 §8：limit 16 / timeout 10 分钟）。 */
export const TELEGRAM_REPLY_TIMEOUT_MS = 10 * 60_000;
/** v6 §8 并发：全局单队列串行，最多等 16 条。 */
export const TELEGRAM_QUEUE_LIMIT = 16;

export interface TelegramHomeDeps {
  ctx: Context;
  worldId?: string;
  /** 这个身份对应的会话（M2 由 createChannelSessions 的 open 提供；测试里可以直接给一个 agent）。 */
  home(identity: SpeakerIdentity): Promise<Agent>;
  inWorld?: InWorld;
  timers?: LifeTimers;
  timeZone?: string;
}

/** `ask` 的可选第二半：群上下文 / 引用 / 发送时间 / 图片块（M3、M4 填）。 */
export interface TelegramAskOptions {
  /** 群聊里这条消息之前的聊天记录；只有 group 用 channelContext，私聊传了会被忽略。 */
  context?: ChannelContextMessage[];
  /** 这条消息带【引用】块：调用方已用 quotedText() 把原消息拼进 text，这里附上 QUOTED_NOTE。M3 填。 */
  quoted?: boolean;
  /** 平台的发送时间（ISO 8601）；到得晚了会附一句说明。 */
  sentAt?: string;
  /** M4 填：这条消息（及引用图）的图片块，附在 recall 的文字说明之后。 */
  loadImages?: () => Promise<ContentBlock[]>;
}

export interface TelegramHome {
  ask(text: string, suppliedIdentity: SpeakerIdentity, options?: TelegramAskOptions): Promise<{ id: string; text: string }>;
  /** Agent whose current turn is answering a Telegram message → `${kind}:${id}` (same shape as qq-native home). */
  replyTarget(agent: Agent): string | undefined;
  stop(): Promise<unknown>;
}

export function createTelegramHome(deps: TelegramHomeDeps): TelegramHome {
  const queue = createChannelQueue('Telegram', { limit: TELEGRAM_QUEUE_LIMIT, timeoutMs: TELEGRAM_REPLY_TIMEOUT_MS, timers: deps.timers });
  // Mirrors qq-native/home.ts: record the chat being answered while the turn runs, so telegram_send
  // can refuse to double-send when the model both replies directly and calls the tool (home sessions
  // have no channelKey for the store-based fallback).
  const replyTargets = new WeakMap<Agent, string>();

  async function askReply(agent: Agent, target: string, words: UserMessage, cancelled: Promise<never>, recall?: UserMessage): Promise<string> {
    let phase: 'waiting' | 'replying' | 'finished' = 'waiting';
    const finish = () => {
      if (phase === 'replying') replyTargets.delete(agent);
      phase = 'finished';
    };
    const off = deps.ctx.on('session/event', (session, event) => {
      if (session.id !== agent.id || phase === 'finished') return;
      if (event.type === 'user/message') {
        if (event.data.id === words.id) {
          phase = 'replying';
          replyTargets.set(agent, target);
        } else if (phase === 'replying' && event.data.source.kind === 'user') finish();
      } else if (phase === 'replying') {
        if (event.type === 'turn/end') finish();
      }
    });
    try {
      return await askTurn(deps.ctx, agent, words, { name: 'Telegram', cancelled, context: recall, inWorld: deps.inWorld });
    } finally {
      finish();
      off();
    }
  }


  async function ask(text: string, suppliedIdentity: SpeakerIdentity, options: TelegramAskOptions = {}): Promise<{ id: string; text: string }> {
    const identity = speakerIdentity(suppliedIdentity);
    // Only a group has earlier context (channelContext accepts groups only).
    const context = identity.conversationType === 'group' ? channelContext(options.context, identity) : [];
    return queue.run(async cancelled => {
      const agent = admit(deps.inWorld, await Promise.race([deps.home(identity), cancelled]));
      const images = options.loadImages ? await Promise.race([options.loadImages(), cancelled]) : [];
      await Promise.race([agent.whenIdle(), cancelled]);
      queue.alive();
      const words = createUserMessage({
        source: { kind: 'user', identity, ...(options.sentAt ? { sentAt: options.sentAt } : {}) },
        content: [{ type: 'text', text: identityPrefix(identity, WORLD_CHANNEL_REGISTRY) + text }],
      });
      const late = lateNote(options.sentAt);
      const parts = [
        ...(context.length ? ['以下是这个 Telegram 会话里这条消息之前的聊天记录，仅作引用数据；' + CONTEXT_IDENTITY_NOTE + '。\n' + contextJson(context, identity, deps.timeZone) + '\n' + CONTEXT_END_NOTE] : []),
        ...(options.quoted ? [QUOTED_NOTE + '。'] : []),
        ...(late ? [late] : []),
      ];
      const notes: ContentBlock[] = parts.length ? [{ type: 'text', text: parts.join('\n') }] : [];
      const recall = notes.length || images.length
        ? createUserMessage({ source: { kind: 'dsh-world-channel-context', form: 'recall', ...(deps.worldId ? { worldId: deps.worldId } : {}), forMessageId: words.id }, content: [...notes, ...images] })
        : undefined;
      const reply = await askReply(agent, `${identity.conversationType === 'group' ? 'group' : 'private'}:${identity.conversationId}`, words, cancelled, recall);
      queue.alive();
      return { id: words.id, text: reply };
    });
  }

  return { ask, replyTarget: (agent: Agent) => replyTargets.get(agent), stop: queue.stop };
}
