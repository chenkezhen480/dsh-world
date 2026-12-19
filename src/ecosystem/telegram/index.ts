/**
 * Telegram 文本竖线：M1 私聊 → M3 群 / 频道帖 / 引用 / 话题。
 *
 * getMe → getUpdates → 白名单 → 群触发 → identity → 引用 → reply → 拆气泡 → sendMessage → offset。
 * 只做文本：媒体、相册、batchQuietMs、工具等在 M4/M5 再接。
 */
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import type { ChannelReference } from '../shared/context.ts';
import { TelegramApiError, type TelegramApi, type TelegramMessage, type TelegramUpdate, type TelegramUser } from './api.ts';
import { isGroupAllowed, isUserAllowed, type TelegramAccessConfig } from './directory.ts';
import { telegramIdentity, telegramMessageText } from './identity.ts';
import { checkTelegramOutboundFile, telegramMediaText, type TelegramMedia } from './media.ts';
import { telegramQuote } from './quote.ts';
import { bubbleDelayMs, planBubbleSends, splitReplyBubbles, type ReplySendStep } from './replies.ts';
import type { TelegramStateStore } from './state.ts';
import { isIgnoredUpdate, shouldHandleGroupMessage, type TelegramGroupTrigger, type TelegramTriggerReason } from './trigger.ts';

export interface TelegramTextLineLogger {
  warn(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}

/** 一条气泡 sendMessage 失败后的重试前短停顿（v6 §3.2「中途失败重试一次」）。 */
export const BUBBLE_RETRY_DELAY_MS = 500;

/** 白名单 + 群触发的本里程碑配置（v6 §5 telegram 段里 M3 用到的字段；M5 的完整 zod 配置再包它）。 */
export interface TelegramTextLineConfig extends TelegramAccessConfig {
  groupTrigger?: TelegramGroupTrigger;
  groupTriggers?: Readonly<Record<string, string>>;
  groupKeywords?: readonly string[];
}

export interface TelegramTextLineReplyInput {
  identity: SpeakerIdentity;
  /** 要回的话；带引用时已经是 quotedText() 拼好的正文（后面跟【引用 …】块）。 */
  text: string;
  message: TelegramMessage;
  /** true：这条带引用 —— 传给 home.ask 时 quoted 传 true（它加 QUOTED_NOTE）。 */
  quoted: boolean;
  /** telegramReference() 的结果；没有引用时没有这个字段（M4 的引用图也拿它）。 */
  reference?: ChannelReference;
  /** 这条消息为什么被接到：私聊 'private'，群触发原因，频道帖 'channel'。 */
  trigger?: TelegramTriggerReason | 'private';
  /** M4：这条消息的媒体 blocks（图片/文件说明），传给 home.ask 的 loadImages。 */
  images?: ContentBlock[];
}

export interface TelegramTextLineDeps {
  api: TelegramApi;
  state: TelegramStateStore;
  reply(input: TelegramTextLineReplyInput): string | Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  logger?: TelegramTextLineLogger;
  /** 默认 ['message', 'channel_post']；其它 update 只计数。 */
  allowedUpdates?: string[];
  /**
   * 白名单与群触发配置（v6 §5）。空 allowUsers / allowGroups = 谁都不收（默认同 v6 配置）。
   */
  config: TelegramTextLineConfig;
  /** M4 入站媒体（照片/文件/引用图）。不给 = 不做媒体。 */
  media?: TelegramMedia;
  /** 她房间目录：出站 [[file:]] 等只许发这里面的文件（roomFilesOnly，v6 §8）。 */
  roomDir?: string;
}

export interface TelegramPollSummary {
  fetched: number;
  handled: number;
  duplicates: number;
  ignored: number;
  sent: number;
  errors: string[];
  retryAfterMs?: number;
  stop?: 'unauthorized' | 'conflict';
}

export interface TelegramUpdateResult {
  handled: boolean;
  duplicate: boolean;
  sent: number;
  /** 判定结果：'private' / 群触发原因 / 'blocked'（白名单外）/ 'ignored'。 */
  reason?: TelegramTriggerReason | 'private' | 'blocked' | 'ignored';
}

export interface TelegramTextLine {
  pollOnce(options?: { timeout?: number; limit?: number }): Promise<TelegramPollSummary>;
  handleUpdate(update: TelegramUpdate): Promise<TelegramUpdateResult>;
  getBot(): Promise<TelegramUser>;
  stop(): void;
  readonly stopped: boolean;
  readonly fault: string | undefined;
}

export function createTelegramTextLine(deps: TelegramTextLineDeps): TelegramTextLine {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const random = deps.random ?? Math.random;
  const allowedUpdates = deps.allowedUpdates ?? ['message', 'channel_post'];
  let botUser: TelegramUser | undefined;
  let botLoading: Promise<TelegramUser> | undefined;
  let stopped = false;
  let fault: string | undefined;

  async function getBot(): Promise<TelegramUser> {
    if (botUser !== undefined) return botUser;
    if (botLoading === undefined) {
      botLoading = deps.api.getMe()
        .then(user => { botUser = user; return user; })
        .finally(() => { botLoading = undefined; });
    }
    return botLoading;
  }

  /** 一个发送步骤：reply 只给整条回复的第一条；thread 每条都带。出站文件走 roomFilesOnly + 大小/格式校验。 */
  async function sendStep(step: ReplySendStep, message: TelegramMessage, reply: boolean): Promise<void> {
    const base = {
      chat_id: message.chat.id,
      ...(message.message_thread_id === undefined ? {} : { message_thread_id: message.message_thread_id }),
      ...(reply ? { reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } } : {}),
    };
    const checked = (path: string, kind: 'photo' | 'file' | 'voice' | 'video'): string => {
      const result = checkTelegramOutboundFile(path, kind, { ...(deps.roomDir === undefined ? {} : { roomDir: deps.roomDir }) });
      if (!result.ok) throw new Error(result.message);
      return result.path;
    };
    switch (step.method) {
      case 'sendMessage':
        await deps.api.sendMessage({ ...base, text: step.text });
        break;
      case 'sendPhoto':
        await deps.api.sendPhoto({ ...base, photo: checked(step.path, 'photo'), ...(step.caption === undefined ? {} : { caption: step.caption }) });
        break;
      case 'sendMediaGroup': {
        const media = step.paths.map((path, index) => ({
          type: 'photo' as const,
          media: checked(path, 'photo'),
          ...(index === 0 && step.caption !== undefined ? { caption: step.caption } : {}),
        }));
        await deps.api.sendMediaGroup({ ...base, media });
        break;
      }
      case 'sendDocument':
        await deps.api.sendDocument({ ...base, document: checked(step.path, 'file') });
        break;
      case 'sendVoice':
        await deps.api.sendVoice({ ...base, voice: checked(step.path, 'voice') });
        break;
      case 'sendVideo':
        await deps.api.sendVideo({ ...base, video: checked(step.path, 'video') });
        break;
      case 'sendSticker':
        await deps.api.sendSticker({ ...base, sticker: step.name });
        break;
    }
  }

  async function sendBubbles(message: TelegramMessage, answer: string): Promise<number> {
    const bubbles = splitReplyBubbles(answer);
    let sent = 0;
    let first = true;
    for (let index = 0; index < bubbles.length; index++) {
      if (index > 0) await sleep(bubbleDelayMs(random));
      for (const step of planBubbleSends(bubbles[index]!)) {
        try {
          await sendStep(step, message, first);
        } catch (firstError) {
          // v6 §3.2：中途失败重试一次，仍失败告知；已发的保留（sent 计数已记）。
          deps.logger?.warn?.(`Telegram 第 ${index + 1}/${bubbles.length} 条气泡发送失败，重试一次：`, firstError);
          await sleep(BUBBLE_RETRY_DELAY_MS);
          try {
            await sendStep(step, message, first);
          } catch (secondError) {
            const detail = secondError instanceof Error ? secondError.message : String(secondError);
            throw new Error(`Telegram 回复第 ${index + 1}/${bubbles.length} 条气泡发送失败（已发 ${sent} 条）：${detail}`, { cause: secondError });
          }
        }
        first = false;
        deps.state.bump('sent');
        sent += 1;
      }
    }
    return sent;
  }

  /** 一条 message / channel_post 的判定与处理。白名单外、群里没叫她都不调 reply。 */
  async function handleMessage(message: TelegramMessage): Promise<{ handled: boolean; sent: number; reason: TelegramTriggerReason | 'private' | 'blocked' | 'ignored' }> {
    const text = telegramMessageText(message) || telegramMediaText(message);
    if (!text) return { handled: false, sent: 0, reason: 'ignored' };
    const isPrivate = message.chat.type === 'private';
    const config = deps.config;
    const allowed = isPrivate
      ? isUserAllowed(message.from?.id ?? message.chat.id, config)
      : isGroupAllowed(message.chat.id, config);
    if (!allowed) return { handled: false, sent: 0, reason: 'blocked' };
    const me = await getBot();
    let trigger: TelegramTriggerReason | 'private';
    if (isPrivate) trigger = 'private';
    else {
      const decision = shouldHandleGroupMessage(message, {
        botId: me.id,
        ...(me.username === undefined ? {} : { botUsername: me.username }),
        ...(config.groupTrigger === undefined ? {} : { groupTrigger: config.groupTrigger }),
        ...(config.groupTriggers === undefined ? {} : { groupTriggers: config.groupTriggers }),
        ...(config.groupKeywords === undefined ? {} : { groupKeywords: config.groupKeywords }),
        override: deps.state.getOverride(String(message.chat.id)),
      });
      if (!decision.handle) return { handled: false, sent: 0, reason: 'ignored' };
      trigger = decision.reason;
    }
    const identity = telegramIdentity(message, { botId: me.id, ...(me.username === undefined ? {} : { botUsername: me.username }) });
    const quote = telegramQuote(text, message.reply_to_message);
    const admitted = deps.media ? await deps.media.admit(message) : undefined;
    const images = admitted?.blocks ?? [];
    const answer = await deps.reply({
      identity,
      text: quote.text,
      message,
      quoted: quote.quoted,
      ...(quote.reference === undefined ? {} : { reference: quote.reference }),
      ...(images.length ? { images } : {}),
      trigger,
    });
    const sent = await sendBubbles(message, answer);
    deps.state.bump('received');
    return { handled: true, sent, reason: trigger };
  }

  async function handleUpdate(update: TelegramUpdate): Promise<TelegramUpdateResult> {
    const key = `update:${update.update_id}`;
    if (deps.state.hasRecent(key)) return { handled: false, duplicate: true, sent: 0 };
    let handled = false;
    let sent = 0;
    let reason: TelegramUpdateResult['reason'];
    try {
      if (!isIgnoredUpdate(update)) {
        const result = await handleMessage(update.message ?? update.channel_post!);
        handled = result.handled;
        sent = result.sent;
        reason = result.reason;
      }
      if (!handled) deps.state.bump('ignored');
    } catch (error) {
      deps.state.bump('errors');
      deps.logger?.warn?.('Telegram 处理消息失败：', error);
      throw error;
    }
    // 处理完才提交：先 remember，再推进 offset（至少一次）；失败的 update 留给下次 getUpdates 重投。
    deps.state.remember(key);
    if (update.update_id + 1 > deps.state.data.offset) deps.state.setOffset(update.update_id + 1);
    deps.state.save();
    return { handled, duplicate: false, sent, ...(reason === undefined ? {} : { reason }) };
  }

  async function pollOnce(options: { timeout?: number; limit?: number } = {}): Promise<TelegramPollSummary> {
    const summary: TelegramPollSummary = { fetched: 0, handled: 0, duplicates: 0, ignored: 0, sent: 0, errors: [] };
    if (stopped) return summary;
    let updates: TelegramUpdate[];
    try {
      updates = await deps.api.getUpdates({
        ...(deps.state.data.offset > 0 ? { offset: deps.state.data.offset } : {}),
        ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        ...(allowedUpdates.length === 0 ? {} : { allowed_updates: allowedUpdates }),
      });
    } catch (error) {
      if (!(error instanceof TelegramApiError)) throw error;
      summary.errors.push(error.message);
      if (error.kind === 'unauthorized') { stopped = true; fault = error.message; summary.stop = 'unauthorized'; }
      else if (error.kind === 'conflict') { stopped = true; fault = error.message; summary.stop = 'conflict'; }
      else if (error.kind === 'rate_limit') summary.retryAfterMs = error.retryAfterMs;
      return summary;
    }
    summary.fetched = updates.length;
    for (const update of updates) {
      if (stopped) break;
      try {
        const result = await handleUpdate(update);
        if (result.duplicate) summary.duplicates += 1;
        else if (result.handled) summary.handled += 1;
        else summary.ignored += 1;
        summary.sent += result.sent;
      } catch (error) {
        summary.errors.push(error instanceof Error ? error.message : String(error));
        // 这条没处理完，offset 不能越过它（也不能接着处理后面的 update，否则成功后会把失败那条跳过）。
        break;
      }
    }
    deps.state.save();
    return summary;
  }

  return {
    pollOnce,
    handleUpdate,
    getBot,
    stop() { stopped = true; },
    get stopped() { return stopped; },
    get fault() { return fault; },
  };
}
