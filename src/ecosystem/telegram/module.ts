/**
 * Telegram 模块（M5a）：把 M1–M4 的零件接成一个能启停的通道。
 *
 * 建 api（token → createTelegramApi）、state（telegram.json）、presence、channel（createChannelSessions +
 * createTelegramHome）、textline（createTelegramTextLine + media）、轮询循环与状态计数。
 * 启停语义（v6 §5）：配置 enabled（允许层）&& 控制台 telegramEnabled 才轮询；token 空 = 未配置不崩；
 * 401/409 停并 fault；429 按 retry_after。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { conversationKey } from 'dsh-world-core/internal/channelIdentity';
import { createChannelSessions } from 'dsh-world-core/internal/channelSessions';
import type { ElsewhereSource } from 'dsh-world-core/internal/elsewhere';
import { errorText } from 'dsh-world-core/internal/faults';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import type { LifeHost } from 'dsh-world-core/internal/life/host';
import type { ArchiveStore } from 'dsh-world-core/internal/store';
import type { InWorld } from 'dsh-world-core/internal/worldScope';
import { createTelegramApi, type TelegramApi, type TelegramUser } from './api.ts';
import { usesTelegramHome, type TelegramBindHomeSession, type TelegramConfig, type TelegramGroupTrigger } from './config.ts';
import { createTelegramHome } from './home.ts';
import { createTelegramTextLine, type TelegramPollSummary, type TelegramTextLine, type TelegramTextLineReplyInput } from './index.ts';
import { createTelegramMedia, type TelegramMedia } from './media.ts';
import { createTelegramPresence, telegramElsewhereSource } from './presence.ts';
import { openTelegramState, type TelegramCounters } from './state.ts';

export interface TelegramModuleLogger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}

export interface TelegramModuleDeps {
  ctx: Context;
  worldId?: string;
  timeZone?: string;
  host: LifeHost;
  store: Pick<ArchiveStore, 'channelSession' | 'bindChannelSession' | 'channelKey'>;
  roomDir: string;
  roomTitle: string;
  agentPreset: string;
  /** bindHomeSession=owner 的私聊用的家会话；不给就都走独立会话。 */
  home?: () => Promise<Agent>;
  inWorld?: InWorld;
  timers?: LifeTimers;
  logger: TelegramModuleLogger;
  /** 配置文件里的 telegram 段（zod 默认值已填）。 */
  config(): TelegramConfig;
  /** 控制台运行时开关（world.json 的 telegramEnabled）。 */
  consoleEnabled(): boolean;
  stateFile?: string;
  /** 测试注入：假的 Bot API、假的 sleep、假 apiBase。 */
  api?: TelegramApi;
  apiBase?: string;
  sleep?: (ms: number) => Promise<void>;
  /** getUpdates 长轮询 timeout（秒，默认 30）。 */
  pollTimeoutSec?: number;
  pollLimit?: number;
}

export interface TelegramModuleStatus {
  /** 允许层为真且 token 非空：控制台可以打开。 */
  available: boolean;
  /** 控制台开关（world.json telegramEnabled）。 */
  enabled: boolean;
  running: boolean;
  configured: boolean;
  hasToken: boolean;
  botId: number | null;
  botUsername: string | null;
  counters: TelegramCounters;
  offset: number;
  allowUsers: number;
  allowGroups: number;
  autoReply: boolean;
  forwardOwn: boolean;
  contextMessages: number;
  batchQuietMs: number;
  groupTrigger: TelegramGroupTrigger;
  groupTriggers: Record<string, TelegramGroupTrigger>;
  groupKeywords: string[];
  mutedUntil: string;
  bindHomeSession: TelegramBindHomeSession;
  lastPollAt: string | null;
  lastError: string | null;
  fault: string | null;
  /** 「未配置」的一句人话；配置好了就是 fault 或 null。 */
  message: string | null;
}

export function createTelegramModule(deps: TelegramModuleDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let fault: string | undefined;
  const state = openTelegramState(deps.stateFile, { onFault: message => { fault = message; } });
  const presence = createTelegramPresence();
  const sessions = createChannelSessions({
    ctx: deps.ctx, host: deps.host, store: deps.store,
    roomDir: deps.roomDir, roomTitle: deps.roomTitle, agentPreset: deps.agentPreset,
  });
  const home = createTelegramHome({
    ctx: deps.ctx,
    ...(deps.worldId === undefined ? {} : { worldId: deps.worldId }),
    home: identity => {
      const config = deps.config();
      if (deps.home && usesTelegramHome(identity, config.bindHomeSession, config.ownerTelegramId)) return deps.home();
      return sessions.open(identity);
    },
    ...(deps.inWorld === undefined ? {} : { inWorld: deps.inWorld }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.timeZone === undefined ? {} : { timeZone: deps.timeZone }),
  });

  let api: TelegramApi | undefined;
  let media: TelegramMedia | undefined;
  let line: TelegramTextLine | undefined;
  let bot: TelegramUser | undefined;
  let running = false;
  let stopped = false;
  let lastPollAt: string | null = null;
  let lastError: string | null = null;
  let lastGroupInput = -Infinity;
  let backoffMs = 1_000;

  async function reply(input: TelegramTextLineReplyInput): Promise<string> {
    const { identity, message, text, quoted, images } = input;
    const kind = identity.conversationType === 'group' ? 'group' : 'private';
    const at = message.date ? message.date * 1000 : Date.now();
    if (kind === 'group') lastGroupInput = Math.max(lastGroupInput, Date.now());
    const acknowledge = presence.acknowledge(kind, identity.conversationId);
    presence.record({
      kind, id: identity.conversationId, conversationKey: conversationKey(identity),
      name: identity.conversationName ?? identity.conversationId,
      speaker: identity.speakerName ?? identity.speakerId, at, unread: false,
    });
    const result = await home.ask(text, identity, {
      quoted,
      ...(message.date === undefined ? {} : { sentAt: new Date(message.date * 1000).toISOString() }),
      ...(images && images.length ? { loadImages: async () => images } : {}),
    });
    acknowledge();
    presence.record({
      kind, id: identity.conversationId, conversationKey: conversationKey(identity),
      name: identity.conversationName ?? identity.conversationId, speaker: '我自己', at: Date.now(), self: true,
    });
    return result.text;
  }

  function build(): void {
    const config = deps.config();
    api = deps.api ?? createTelegramApi({ token: config.botToken, ...(deps.apiBase === undefined ? {} : { apiBase: deps.apiBase }) });
    media = createTelegramMedia({ api, ctx: deps.ctx, roomDir: deps.roomDir, logger: deps.logger });
    void media.cleanupTmp().catch(() => undefined);
    line = createTelegramTextLine({
      api, state,
      config: {
        allowUsers: config.allowUsers, allowGroups: config.allowGroups, ownerTelegramId: config.ownerTelegramId,
        groupTrigger: config.groupTrigger, groupTriggers: config.groupTriggers, groupKeywords: config.groupKeywords,
      },
      reply,
      media,
      roomDir: deps.roomDir,
      logger: deps.logger,
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
    });
    void line.getBot().then(user => { bot = user; }).catch(() => undefined);
  }

  async function runLoop(): Promise<void> {
    while (!stopped) {
      try {
        const summary = await line!.pollOnce({
          timeout: deps.pollTimeoutSec ?? 30,
          ...(deps.pollLimit === undefined ? {} : { limit: deps.pollLimit }),
        });
        lastPollAt = new Date().toISOString();
        if (summary.stop) {
          fault = line!.fault ?? (summary.stop === 'unauthorized' ? 'Telegram bot token 无效（401）' : 'Telegram 有另一个 getUpdates 消费者（409）');
          break;
        }
        if (summary.retryAfterMs !== undefined) {
          lastError = summary.errors.at(-1) ?? 'Telegram 限流（429）';
          await sleep(summary.retryAfterMs);
          continue;
        }
        if (summary.errors.length) {
          lastError = summary.errors.at(-1)!;
          await sleep(backoffMs);
          backoffMs = Math.min(backoffMs * 2, 30_000);
          continue;
        }
        backoffMs = 1_000;
      } catch (error) {
        lastError = errorText(error);
        await sleep(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
    }
    running = false;
  }

  /** 跑一次 getUpdates + 处理（单步，测试用；不改变轮询循环）。 */
  async function pollOnce(options: { timeout?: number; limit?: number } = {}): Promise<TelegramPollSummary | undefined> {
    if (!line) return undefined;
    const summary = await line.pollOnce(options);
    lastPollAt = new Date().toISOString();
    if (summary.errors.length) lastError = summary.errors.at(-1)!;
    if (summary.stop) fault = line.fault ?? (summary.stop === 'unauthorized' ? 'Telegram bot token 无效（401）' : 'Telegram 有另一个 getUpdates 消费者（409）');
    return summary;
  }

  function start(): void {
    if (running || stopped) return;
    const config = deps.config();
    if (!config.enabled || !deps.consoleEnabled()) return;
    if (config.botToken === '') { fault = '未配置：telegram.botToken 为空'; return; }
    try {
      if (!line) build();
    } catch (error) {
      fault = `Telegram 模块没能启动：${errorText(error)}`;
      return;
    }
    running = true;
    backoffMs = 1_000;
    void runLoop();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (running) {
      line?.stop();
      running = false;
    }
    void home.stop();
    sessions.stop();
  }

  function status(): TelegramModuleStatus {
    const config = deps.config();
    const hasToken = config.botToken !== '';
    return {
      available: config.enabled && hasToken,
      enabled: deps.consoleEnabled(),
      running,
      configured: config.enabled && hasToken,
      hasToken,
      botId: bot?.id ?? null,
      botUsername: bot?.username ?? null,
      counters: { ...state.data.counters },
      offset: state.data.offset,
      allowUsers: config.allowUsers.length,
      allowGroups: config.allowGroups.length,
      autoReply: config.autoReply,
      forwardOwn: config.forwardOwn,
      contextMessages: config.contextMessages,
      batchQuietMs: config.batchQuietMs,
      groupTrigger: config.groupTrigger,
      groupTriggers: { ...config.groupTriggers },
      groupKeywords: [...config.groupKeywords],
      mutedUntil: config.mutedUntil,
      bindHomeSession: config.bindHomeSession,
      lastPollAt,
      lastError,
      fault: fault ?? null,
      message: !config.enabled ? '未配置：telegram.enabled 为 false'
        : !hasToken ? '未配置：telegram.botToken 为空'
        : fault ?? null,
    };
  }

  const elsewhere: ElsewhereSource = telegramElsewhereSource(presence, sessionId => deps.store.channelKey(sessionId));

  return {
    start,
    stop,
    pollOnce,
    status,
    elsewhere,
    groupSpokeSince: (now: Date, since: number) => lastGroupInput >= since && lastGroupInput <= now.getTime(),
    /** 模块没起时 is 判 false（调用方只需要布尔）。 */
    isRunning: () => running,
  };
}

export type TelegramModule = ReturnType<typeof createTelegramModule>;
