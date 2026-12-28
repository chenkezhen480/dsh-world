/**
 * Telegram 的一轮（M2「世界集成」）：全局单队列串行 + askTurn。
 *
 * 同 qq-native/home.ts 的 createQqHome：一条入站消息 → 一条带 identity 的 user message → 等这一轮说完 →
 * 返回她的话。入站轮询、拆气泡、发送都在 M3+ 的 index 里接线，这里只做世界这一侧。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { WORLD_CHANNEL_REGISTRY } from '../../channels.ts';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import { admit, type InWorld } from 'dsh-world-core/internal/worldScope';
import { channelContext, type ChannelContextMessage } from '../shared/context.ts';
import { buildChannelInbound } from '../shared/home.ts';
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
  context?: ChannelContextMessage[];
  quoted?: boolean;
  canQuote?: boolean;
  sentAt?: string;
  loadImages?: () => Promise<ContentBlock[]>;
}

export interface TelegramHome {
  ask(text: string, suppliedIdentity: SpeakerIdentity, options?: TelegramAskOptions): Promise<{ id: string; text: string }>;
  stop(): Promise<unknown>;
}

export function createTelegramHome(deps: TelegramHomeDeps): TelegramHome {
  const queue = createChannelQueue('Telegram', { limit: TELEGRAM_QUEUE_LIMIT, timeoutMs: TELEGRAM_REPLY_TIMEOUT_MS, timers: deps.timers });

  async function ask(text: string, suppliedIdentity: SpeakerIdentity, options: TelegramAskOptions = {}): Promise<{ id: string; text: string }> {
    const identity = speakerIdentity(suppliedIdentity);
    const context = identity.conversationType === 'group' ? channelContext(options.context, identity) : [];
    return queue.run(async cancelled => {
      const agent = admit(deps.inWorld, await Promise.race([deps.home(identity), cancelled]));
      const images = options.loadImages ? await Promise.race([options.loadImages(), cancelled]) : [];
      await Promise.race([agent.whenIdle(), cancelled]);
      queue.alive();
      const { words, recall } = buildChannelInbound('Telegram', WORLD_CHANNEL_REGISTRY, identity, text, { worldId: deps.worldId, timeZone: deps.timeZone, context, images, quoted: options.quoted, sentAt: options.sentAt, canQuote: options.canQuote });
      const reply = await askTurn(deps.ctx, agent, words, { name: 'Telegram', cancelled, context: recall, inWorld: deps.inWorld });
      queue.alive();
      return { id: words.id, text: reply };
    });
  }

  return { ask, stop: queue.stop };
}
