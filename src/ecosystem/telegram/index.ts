/**
 * M1「纯文本私聊竖线」的临时装配：getMe → getUpdates → 身份 → 桩回复 → 拆气泡 → sendMessage → offset。
 *
 * 只做私聊文本（message.text / caption）；群、媒体、归档、队列等在 M2+ 接入时替换/扩充这里。
 * 这不是 v6 §4.1 的完整 index.ts —— 只是 M1 的可测竖线，入口名 `createTelegramTextLine`。
 */
import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { TelegramApiError, type TelegramApi, type TelegramMessage, type TelegramUpdate, type TelegramUser } from './api.ts';
import { telegramIdentity, telegramMessageText } from './identity.ts';
import { bubbleDelayMs, splitReplyBubbles } from './replies.ts';
import type { TelegramStateStore } from './state.ts';

export interface TelegramTextLineLogger {
  warn(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}

/** 一条气泡 sendMessage 失败后的重试前短停顿（v6 §3.2「中途失败重试一次」）。 */
export const BUBBLE_RETRY_DELAY_MS = 500;

export interface TelegramTextLineDeps {
  api: TelegramApi;
  state: TelegramStateStore;
  /** M1 的桩：给一条私聊文本，返回整段回复文本（由 splitReplyBubbles 拆成气泡）。 */
  reply(input: { identity: SpeakerIdentity; text: string; message: TelegramMessage }): string | Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  logger?: TelegramTextLineLogger;
  /** 默认 ['message']：M1 只处理 message；其它 update 类型的计数留在 ignored。 */
  allowedUpdates?: string[];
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
  const allowedUpdates = deps.allowedUpdates ?? ['message'];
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

  async function sendBubbles(message: TelegramMessage, answer: string): Promise<number> {
    const bubbles = splitReplyBubbles(answer);
    let sent = 0;
    for (let index = 0; index < bubbles.length; index++) {
      if (index > 0) await sleep(bubbleDelayMs(random));
      const params = {
        chat_id: message.chat.id,
        text: bubbles[index]!,
        ...(message.message_thread_id === undefined ? {} : { message_thread_id: message.message_thread_id }),
        ...(index === 0 ? { reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } } : {}),
      };
      try {
        await deps.api.sendMessage(params);
      } catch (firstError) {
        // v6 §3.2：中途失败重试一次，仍失败告知；已发的保留（sent 计数已记）。
        deps.logger?.warn?.(`Telegram 第 ${index + 1}/${bubbles.length} 条气泡发送失败，重试一次：`, firstError);
        await sleep(BUBBLE_RETRY_DELAY_MS);
        try {
          await deps.api.sendMessage(params);
        } catch (secondError) {
          const detail = secondError instanceof Error ? secondError.message : String(secondError);
          throw new Error(`Telegram 回复第 ${index + 1}/${bubbles.length} 条气泡发送失败（已发 ${sent} 条）：${detail}`, { cause: secondError });
        }
      }
      deps.state.bump('sent');
      sent += 1;
    }
    return sent;
  }

  async function handleUpdate(update: TelegramUpdate): Promise<TelegramUpdateResult> {
    const key = `update:${update.update_id}`;
    if (deps.state.hasRecent(key)) return { handled: false, duplicate: true, sent: 0 };
    let handled = false;
    let sent = 0;
    try {
      const message = update.message;
      if (message !== undefined && message.chat.type === 'private') {
        const text = telegramMessageText(message);
        if (text) {
          const me = await getBot();
          const identity = telegramIdentity(message, { botId: me.id, ...(me.username === undefined ? {} : { botUsername: me.username }) });
          const answer = await deps.reply({ identity, text, message });
          sent = await sendBubbles(message, answer);
          deps.state.bump('received');
          handled = true;
        }
      }
      if (!handled) deps.state.bump('ignored');
    } catch (error) {
      deps.state.bump('errors');
      deps.logger?.warn?.('Telegram M1 处理消息失败：', error);
      throw error;
    }
    // 处理完才提交：先 remember，再推进 offset（至少一次）；失败的 update 留给下次 getUpdates 重投。
    deps.state.remember(key);
    if (update.update_id + 1 > deps.state.data.offset) deps.state.setOffset(update.update_id + 1);
    deps.state.save();
    return { handled, duplicate: false, sent };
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
