/**
 * Telegram 的一轮（M2「世界集成」）：全局单队列串行 + askTurn。
 *
 * 同 qq-native/home.ts 的 createQqHome：一条入站消息 → 一条带 identity 的 user message → 等这一轮说完 →
 * 返回她的话。入站轮询、拆气泡、发送都在 M3+ 的 index 里接线，这里只做世界这一侧。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { WORLD_CHANNEL_REGISTRY } from '../../channels.ts';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import type { InWorld } from 'dsh-world-core/internal/worldScope';
import { createChannelHome, type ChannelAskOptions } from '../shared/home.ts';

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
export type TelegramAskOptions = ChannelAskOptions;

export interface TelegramHome {
  ask(text: string, suppliedIdentity: SpeakerIdentity, options?: TelegramAskOptions): Promise<{ id: string; text: string }>;
  stop(): Promise<unknown>;
}

export function createTelegramHome(deps: TelegramHomeDeps): TelegramHome {
  const shared = createChannelHome({
    ctx: deps.ctx,
    label: 'Telegram',
    channels: WORLD_CHANNEL_REGISTRY,
    worldId: deps.worldId,
    limit: TELEGRAM_QUEUE_LIMIT,
    timeoutMs: TELEGRAM_REPLY_TIMEOUT_MS,
    home: deps.home,
    inWorld: deps.inWorld,
    timers: deps.timers,
    timeZone: deps.timeZone,
  });

  async function ask(text: string, suppliedIdentity: SpeakerIdentity, options: TelegramAskOptions = {}): Promise<{ id: string; text: string }> {
    return shared.run(text, suppliedIdentity, options, async ({ words, recall, alive, defaultTurn }) => {
      const reply = await defaultTurn(words, recall);
      alive();
      return { id: words.id, text: reply };
    });
  }

  return { ask, stop: shared.stop };
}
