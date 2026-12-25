/**
 * Telegram 的会话接线（M2）：conversationKey → 一个持久 session（核心的 createChannelSessions），
 * 并且 home.ask 走同一条路 —— 同一会话只建一次，重开还在原会话里。
 */
import type { Context } from '@deepseek-ai/cordis';
import { createChannelSessions } from 'dsh-world-core/internal/channelSessions';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import type { LifeHost } from 'dsh-world-core/internal/life/host';
import type { ArchiveStore } from 'dsh-world-core/internal/store';
import type { InWorld } from 'dsh-world-core/internal/worldScope';
import { createTelegramHome } from './home.ts';

export interface TelegramChannelDeps {
  ctx: Context;
  host: LifeHost;
  store: Pick<ArchiveStore, 'channelSession' | 'bindChannelSession'>;
  roomDir: string;
  roomTitle: string;
  agentPreset: string;
  worldId?: string;
  inWorld?: InWorld;
  timers?: LifeTimers;
  timeZone?: string;
}

export function createTelegramChannel(deps: TelegramChannelDeps) {
  const sessions = createChannelSessions({
    ctx: deps.ctx,
    host: deps.host,
    store: deps.store,
    roomDir: deps.roomDir,
    roomTitle: deps.roomTitle,
    agentPreset: deps.agentPreset,
  });
  const home = createTelegramHome({
    ctx: deps.ctx,
    home: identity => sessions.open(identity),
    ...(deps.worldId === undefined ? {} : { worldId: deps.worldId }),
    ...(deps.inWorld === undefined ? {} : { inWorld: deps.inWorld }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.timeZone === undefined ? {} : { timeZone: deps.timeZone }),
  });
  return {
    ask: home.ask,
    open: sessions.open,
    stop: async () => { await home.stop(); sessions.stop(); },
  };
}
