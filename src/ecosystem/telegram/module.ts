/**
 * Telegram 模块（M5a + M5b）：把 M1–M4 的零件接成一个能启停的通道。
 *
 * 建 api（token → createTelegramApi）、state（telegram.json）、presence、channel（createChannelSessions +
 * createTelegramHome）、textline（createTelegramTextLine + media）、轮询循环与状态计数。
 * 启停语义（v6 §5）：配置 enabled（允许层）&& 控制台 telegramEnabled 才轮询；token 空 = 未配置不崩；
 * 401/409 停并 fault；429 按 retry_after。
 * M5b 加上：7 个工具（toolCatalog 的 telegram 组）、未读 presence、forwardOwn、recent 消息。
 */
import { realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { chatLabel, conversationKey, speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import type { ChannelRegistry } from 'dsh-world-core/internal/channelRegistry';
import { WORLD_CHANNEL_REGISTRY } from '../../channels.ts';
import { channelOutgoingMessage } from 'dsh-world-core/internal/channelDelivery';
import { createChannelSessions } from 'dsh-world-core/internal/channelSessions';
import type { ElsewhereSource } from 'dsh-world-core/internal/elsewhere';
import { errorText } from 'dsh-world-core/internal/faults';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import type { LifeHost } from 'dsh-world-core/internal/life/host';
import type { ArchiveStore } from 'dsh-world-core/internal/store';
import { offerToolGroup, type ToolCatalog } from 'dsh-world-core/internal/toolCatalog';
import type { ArchiveCursor } from 'dsh-world-core/internal/types';
import { insideDir, reassembleOnChange, type InWorld } from 'dsh-world-core/internal/worldScope';
import { createTelegramApi, type TelegramApi, type TelegramUser } from './api.ts';
import { usesTelegramHome, type TelegramBindHomeSession, type TelegramConfig, type TelegramGroupTrigger } from './config.ts';
import { createTelegramHome } from './home.ts';
import { createTelegramTextLine, type TelegramInboundNotice, type TelegramPollSummary, type TelegramTextLine, type TelegramTextLineReplyInput } from './index.ts';
import { createTelegramMedia, TELEGRAM_ROOM_FILES_DIR, type TelegramMedia } from './media.ts';
import type { VoiceTranscriber } from 'dsh-world-core/internal/voice';
import { createTelegramPresence, telegramElsewhereSource } from './presence.ts';
import { bubbleDelayMs, extractReplyQuote, splitReplyBubbles } from './replies.ts';
import { formatTelegramText } from './format.ts';
import { openTelegramState, type TelegramCounters } from './state.ts';
import { createTelegramTools, type TelegramChatAdmin, type TelegramHistoryRow, type TelegramSendOutcome } from './tools.ts';
import { INVISIBLE_ONLY, stripHostNoise } from '../shared/replyText.ts';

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
  store: Pick<ArchiveStore, 'channelSession' | 'bindChannelSession' | 'channelKey' | 'readPage' | 'readTurn'>;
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
  /** 7 个工具挂到哪个 toolCatalog（缺省时工具组仍按 agent 注册，只是没有 open_tool_group 目录）。 */
  toolCatalog?: ToolCatalog;
  channels?: ChannelRegistry;
  /** 她的家会话鉴定：forwardOwn 只看家会话里的轮次。 */
  isHome?(sessionId: string): boolean;
  /** fault 变化（core faults 列表用）。 */
  onFault?(message: string | undefined): void;
  /** 统一语音转写管线；传入时自动转写 ogg/opus 语音。 */
  voice?: VoiceTranscriber;
  /** 测试注入：假的 Bot API、假的 sleep、假 apiBase。 */
  api?: TelegramApi;
  apiBase?: string;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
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

export interface TelegramRecentMessage {
  at: string;
  direction: 'in' | 'out';
  kind: 'private' | 'group';
  conversationId: string;
  conversationName?: string;
  speakerName?: string;
  text: string;
}

const RECENT_LIMIT = 20;
const SILENT_MARK = /\[\[(?:silent|noreply|不回|留空)\]\]/gi;

function isSilentReply(raw: string): boolean {
  const text = stripHostNoise(raw);
  if (!text) return false;
  const stripped = text.replace(SILENT_MARK, '');
  return stripped !== text && INVISIBLE_ONLY.test(stripped);
}

export function createTelegramModule(deps: TelegramModuleDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const random = deps.random ?? Math.random;
  // 家会话不是渠道独立会话，store.channelKey 查不到；回话期间按正在处理的私聊/群登记目标。
  // 同一目标可能有多轮回复在排队/生成（合批），按登记令牌释放，避免互相覆盖或提前解除拦截。
  const activeReplyTargets = new Map<string, Set<symbol>>();
  function claimReplyTarget(target: string): () => void {
    const token = Symbol(target);
    const tokens = activeReplyTargets.get(target) ?? new Set<symbol>();
    tokens.add(token);
    activeReplyTargets.set(target, tokens);
    return () => {
      const current = activeReplyTargets.get(target);
      if (!current || !current.delete(token)) return;
      if (current.size === 0) activeReplyTargets.delete(target);
    };
  }
  let fault: string | undefined;
  function setFault(message: string | undefined): void {
    if (fault === message) return;
    fault = message;
    deps.onFault?.(message);
  }
  const state = openTelegramState(deps.stateFile, { onFault: message => setFault(message) });
  const presence = createTelegramPresence();
  const channels = deps.channels ?? WORLD_CHANNEL_REGISTRY;
  const sessions = createChannelSessions({
    ctx: deps.ctx, host: deps.host, store: deps.store,
    roomDir: deps.roomDir, roomTitle: deps.roomTitle, agentPreset: deps.agentPreset, channels,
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
  const recent: TelegramRecentMessage[] = [];
  const disposers: (() => void)[] = [];
  const attached = new Map<Agent, () => void>();

  function pushRecent(entry: TelegramRecentMessage): void {
    recent.push(entry);
    if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT);
  }

  /** 每条白名单内消息（不管有没有触发回复）：未读 presence + groupSpokeSince + 最近消息。 */
  function onInbound(notice: TelegramInboundNotice): void {
    const { identity, message, text } = notice;
    const kind = identity.conversationType === 'group' ? 'group' : 'private';
    const at = Number.isFinite(message.date) && message.date > 0 ? message.date * 1000 : Date.now();
    if (kind === 'group') lastGroupInput = Math.max(lastGroupInput, Date.now());
    presence.record({
      kind, id: identity.conversationId, conversationKey: conversationKey(identity),
      name: identity.conversationName ?? identity.conversationId,
      speaker: identity.speakerName ?? identity.speakerId, at, unread: true,
    });
    pushRecent({
      at: new Date(at).toISOString(), direction: 'in', kind,
      conversationId: identity.conversationId,
      ...(identity.conversationName === undefined ? {} : { conversationName: identity.conversationName }),
      ...(identity.speakerName === undefined ? {} : { speakerName: identity.speakerName }),
      text: Array.from(text).slice(0, 200).join(''),
    });
  }

  async function reply(input: TelegramTextLineReplyInput): Promise<string> {
    const { identity, message, text, quoted, images, context } = input;
    const kind = identity.conversationType === 'group' ? 'group' : 'private';
    const acknowledge = presence.acknowledge(kind, identity.conversationId);
    const result = await home.ask(text, identity, {
      quoted,
      canQuote: true,
      ...(message.date === undefined ? {} : { sentAt: new Date(message.date * 1000).toISOString() }),
      ...(images && images.length ? { loadImages: async () => images } : {}),
      ...(context && context.length ? { context } : {}),
    });
    acknowledge();
    presence.record({
      kind, id: identity.conversationId, conversationKey: conversationKey(identity),
      name: identity.conversationName ?? identity.conversationId, speaker: '我自己', at: Date.now(), self: true,
    });
    pushRecent({
      at: new Date().toISOString(), direction: 'out', kind, conversationId: identity.conversationId,
      ...(identity.conversationName === undefined ? {} : { conversationName: identity.conversationName }),
      speakerName: '我自己',
      text: Array.from(extractReplyQuote(result.text).text).slice(0, 200).join(''),
    });
    return result.text;
  }

  /** 把几个回合读成工具要的历史行：只认 channel === telegram 的同一会话，连带同一轮的助手话。 */
  async function readTelegramHistory(kind: 'group' | 'private', targetId: string, limit: number): Promise<TelegramHistoryRow[]> {
    const rows: TelegramHistoryRow[] = [];
    const seen = new Set<string>();
    let before: ArchiveCursor | undefined;
    for (let pages = 0; pages < 40 && rows.length < limit; pages++) {
      const page = await deps.store.readPage({ limit: 200, ...(before === undefined ? {} : { before }) });
      for (const record of page.records) {
        if (record.channel !== 'telegram' || record.conversationId !== targetId || (record.conversationType ?? 'private') !== kind) continue;
        const turn = await deps.store.readTurn(record.turnId, -1, 200);
        for (const row of turn) {
          if (seen.has(row.recordId)) continue;
          seen.add(row.recordId);
          rows.push({
            role: row.role,
            ...(row.speakerName === undefined ? {} : { speakerName: row.speakerName }),
            occurredAt: row.occurredAt,
            text: row.content,
            ...(row.platformMessageId === undefined ? {} : { id: row.platformMessageId }),
          });
        }
      }
      if (page.nextCursor === undefined) break;
      before = page.nextCursor;
    }
    return rows.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)).slice(-limit);
  }

  async function sendToolMessage(_kind: 'group' | 'private', targetId: string, text: string): Promise<TelegramSendOutcome> {
    if (!api) return 'unavailable';
    try {
      const bubbles = splitReplyBubbles(extractReplyQuote(text).text);
      for (let index = 0; index < bubbles.length; index++) {
        if (index > 0) await sleep(bubbleDelayMs(random));
        await api.sendMessage({ chat_id: targetId, text: formatTelegramText(bubbles[index]!) });
      }
      return 'sent';
    } catch (error) {
      lastError = errorText(error);
      deps.logger.warn('Telegram 工具发消息失败：', error);
      return 'uncertain';
    }
  }

  /** 把 telegram_send 主动发出的话写入统一的渠道出站记录，进入归档与近期记忆块。 */
  async function recordOutgoing(kind: 'group' | 'private', targetId: string, text: string, confirmed: boolean, context: ToolRunContext): Promise<void> {
    if (!context.deferContext || !line) return;
    let accountId: string;
    try {
      accountId = String((await line.getBot()).id);
    } catch {
      return;
    }
    const conversationName = presence.chatName(kind, targetId);
    const identity = speakerIdentity({
      channel: 'telegram', accountId, conversationType: kind, conversationId: targetId,
      speakerId: `telegram:${accountId}`,
      ...(conversationName === undefined ? {} : { conversationName }),
    });
    const delivery = confirmed
      ? { status: 'sent' as const, confirmed: 1, total: 1 }
      : { status: 'uncertain' as const, confirmed: 0, total: 1 };
    const target = chatLabel('telegram', kind, conversationName ?? targetId, channels);
    const storedText = extractReplyQuote(text).text;
    context.deferContext(channelOutgoingMessage({
      worldId: deps.worldId,
      identity,
      messages: [{ type: 'text', text: storedText }],
      delivery,
      note: confirmed ? `（已发往${target}。）` : `（发往${target}的结果尚未确认，请勿盲目重发。）`,
    }));
  }

  async function chatAdmins(groupId: string): Promise<TelegramChatAdmin[]> {
    if (!api) throw new Error('Telegram 通道没启动');
    const list = await api.getChatAdministrators({ chat_id: groupId });
    return list.map(member => ({
      id: String(member.user.id),
      ...(member.user.username ? { name: member.user.username } : {}),
      role: member.status,
    }));
  }

  function resolveIncomingFile(given: string): string {
    const trimmed = given.trim();
    const root = deps.roomDir;
    const incomingDir = resolve(root, TELEGRAM_ROOM_FILES_DIR);
    const bare = !/[\\/]/.test(trimmed) && !trimmed.includes('..');
    const rel = /^telegram收到的文件[\\/][^\\/]+$/.test(trimmed) && !trimmed.includes('..');
    const target = isAbsolute(trimmed) ? resolve(trimmed) : bare ? resolve(incomingDir, trimmed) : rel ? resolve(root, trimmed) : undefined;
    if (target && insideDir(incomingDir, target) && target !== incomingDir) {
      try {
        const room = realpathSync(root);
        const directory = realpathSync(incomingDir);
        const file = realpathSync(target);
        if (insideDir(room, directory) && insideDir(directory, file) && file !== directory) return file;
      } catch { /* 找不到就是下面那句 */ }
    }
    throw new Error('路径要用收到的附件行里「已存到」的本机路径，或只给文件名');
  }

  function replyTargetOf(agent: Agent): string | undefined {
    const key = deps.store.channelKey(agent.id);
    if (!key) return undefined;
    try {
      const parsed = JSON.parse(key) as unknown[];
      if (parsed[0] !== 'telegram') return undefined;
      return `${parsed[2] === 'group' ? 'group' : 'private'}:${String(parsed[3])}`;
    } catch { return undefined; }
  }

  function toolsFor(agent: Agent) {
    return createTelegramTools({
      ...(deps.timeZone === undefined ? {} : { timeZone: deps.timeZone }),
      isStopped: () => stopped,
      chats: () => {
        const config = deps.config();
        return {
          allowUsers: config.allowUsers, allowGroups: config.allowGroups, ownerTelegramId: config.ownerTelegramId,
          groupTrigger: config.groupTrigger, groupTriggers: config.groupTriggers, groupKeywords: config.groupKeywords,
        };
      },
      unreadCount: (kind, id) => presence.unreadCount(kind, id),
      markRead: (kind, id) => presence.markRead(kind, id),
      chatName: (kind, id) => presence.chatName(kind, id),
      readHistory: readTelegramHistory,
      send: sendToolMessage,
      recordOutgoing,
      recall: async (chatId, messageId) => {
        if (!api) throw new Error('Telegram 通道没启动');
        await api.deleteMessage({ chat_id: chatId, message_id: Number(messageId) });
      },
      react: async (chatId, messageId, emoji) => {
        if (!api) throw new Error('Telegram 通道没启动');
        await api.setMessageReaction({ chat_id: chatId, message_id: Number(messageId), reaction: [{ type: 'emoji', emoji }] });
      },
      admins: chatAdmins,
      resolveFile: resolveIncomingFile,
      isReplyTargetActive: (kind, id) => {
        const target = `${kind}:${id}`;
        return activeReplyTargets.has(target) || replyTargetOf(agent) === target;
      },
    });
  }

  const inside = (agent: Agent) => !deps.inWorld || deps.inWorld(agent.session);
  function detach(agent: Agent): boolean {
    const dispose = attached.get(agent);
    if (!dispose) return false;
    attached.delete(agent);
    dispose();
    return true;
  }
  function attach(agent: Agent): boolean {
    if (stopped) return false;
    if (!inside(agent)) return detach(agent);
    if (attached.has(agent)) return false;
    attached.set(agent, offerToolGroup(deps.toolCatalog, agent, 'telegram', toolsFor(agent), () => !stopped && inside(agent), () => detach(agent)));
    return true;
  }

  /** 排程那一轮（user/message.source.kind === 'schedule'）说的话推给 owner；user 与 dsh-world-life 不推。 */
  function forwardOwnTurns(): () => void {
    const turns = new Map<string, { own: boolean; said: string }>();
    return deps.ctx.on('session/event', (session, event) => {
      if (!deps.isHome?.(session.id) || (deps.inWorld && !deps.inWorld(session))) return;
      if (event.type === 'turn/start') { turns.set(session.id, { own: false, said: '' }); return; }
      const turn = turns.get(session.id);
      if (!turn) return;
      if (event.type === 'user/message') {
        const kind: string = event.data.source.kind;
        if (kind === 'schedule') turn.own = true;
        else if (kind === 'user' || kind === 'dsh-world-life') { turns.delete(session.id); return; }
      }
      if (event.type === 'assistant/message') {
        const { content } = event.data.message;
        turn.said = event.data.interrupted || content.some(block => block.type === 'tool-call') ? ''
          : content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
      }
      if (event.type !== 'turn/end') return;
      turns.delete(session.id);
      if (event.data.reason.kind !== 'completed') return;
      const config = deps.config();
      if (!turn.own || !turn.said || isSilentReply(turn.said) || !config.forwardOwn || !config.ownerTelegramId) return;
      const until = config.mutedUntil.trim();
      if (until && Date.now() < Date.parse(until)) return;
      if (!api) return;
      const owner = config.ownerTelegramId;
      void (async () => {
        const bubbles = splitReplyBubbles(extractReplyQuote(turn.said).text);
        for (let index = 0; index < bubbles.length; index++) {
          if (index > 0) await sleep(bubbleDelayMs(random));
          await api!.sendMessage({ chat_id: owner, text: formatTelegramText(bubbles[index]!) });
        }
      })().catch(error => deps.logger.warn('她自己的话没能推给 Telegram owner：', error));
    });
  }

  function build(): void {
    const config = deps.config();
    api = deps.api ?? createTelegramApi({ token: config.botToken, ...(deps.apiBase === undefined ? {} : { apiBase: deps.apiBase }) });
    media = createTelegramMedia({ api, ctx: deps.ctx, roomDir: deps.roomDir, logger: deps.logger, ...(deps.voice ? { voice: deps.voice } : {}) });
    void media.cleanupTmp().catch(() => undefined);
    line = createTelegramTextLine({
      api, state,
      config: {
        allowUsers: config.allowUsers, allowGroups: config.allowGroups, ownerTelegramId: config.ownerTelegramId,
        groupTrigger: config.groupTrigger, groupTriggers: config.groupTriggers, groupKeywords: config.groupKeywords,
        autoReply: config.autoReply, mutedUntil: config.mutedUntil,
        batchQuietMs: config.batchQuietMs, contextMessages: config.contextMessages,
      },
      reply,
      media,
      roomDir: deps.roomDir,
      logger: deps.logger,
      onInbound,
      onReplyTarget: claimReplyTarget,
      sleep: deps.sleep,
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
          setFault(line!.fault ?? (summary.stop === 'unauthorized' ? 'Telegram bot token 无效（401）' : 'Telegram 有另一个 getUpdates 消费者（409）'));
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
    if (summary.stop) setFault(line.fault ?? (summary.stop === 'unauthorized' ? 'Telegram bot token 无效（401）' : 'Telegram 有另一个 getUpdates 消费者（409）'));
    return summary;
  }

  function start(): void {
    if (running || stopped) return;
    const config = deps.config();
    if (!config.enabled || !deps.consoleEnabled()) return;
    if (config.botToken === '') { setFault('未配置：telegram.botToken 为空'); return; }
    try {
      if (!line) build();
    } catch (error) {
      setFault(`Telegram 模块没能启动：${errorText(error)}`);
      return;
    }
    setFault(undefined);
    running = true;
    backoffMs = 1_000;
    if (deps.inWorld) for (const agent of deps.ctx.agents.list()) attach(agent);
    void runLoop();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (running) {
      line?.stop();
      running = false;
    }
    for (const dispose of disposers.splice(0)) dispose();
    for (const agent of [...attached.keys()]) detach(agent);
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

  if (deps.inWorld) {
    disposers.push(
      deps.ctx.on('agent/disposed', ({ agent }) => { attached.delete(agent); }),
      deps.ctx.on('agent/created', ({ agent }) => { attach(agent); return undefined; }),
      deps.ctx.on('agent/inbox/inserted', ({ agent }) => { attach(agent); }),
      reassembleOnChange(deps.ctx, attach),
    );
  }
  disposers.push(forwardOwnTurns());

  return {
    start,
    stop,
    pollOnce,
    status,
    elsewhere,
    recentMessages: () => [...recent],
    groupSpokeSince: (now: Date, since: number) => lastGroupInput >= since && lastGroupInput <= now.getTime(),
    /** 模块没起时 is 判 false（调用方只需要布尔）。 */
    isRunning: () => running,
  };
}

export type TelegramModule = ReturnType<typeof createTelegramModule>;
