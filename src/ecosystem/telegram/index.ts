/**
 * Telegram 文本竖线：M1 私聊 → M3 群 / 频道帖 / 引用 / 话题。
 *
 * getMe → getUpdates → 白名单 → 群触发 → identity → 引用 → reply → 拆气泡 → sendMessage → offset。
 * 只做文本：媒体、相册、batchQuietMs、工具等在 M4/M5 再接。
 */
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { conversationKey, speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { isVoicePlaceholder } from 'dsh-world-core/internal/voice';
import type { ChannelContextMessage, ChannelReference } from '../shared/context.ts';
import { createBatcher } from '../shared/batch.ts';
import { formatTelegramText } from './format.ts';
import { TelegramApiError, type TelegramApi, type TelegramMessage, type TelegramUpdate, type TelegramUser } from './api.ts';
import { isGroupAllowed, isUserAllowed, type TelegramAccessConfig } from './directory.ts';
import { telegramIdentity, telegramMessageText } from './identity.ts';
import { checkTelegramOutboundFile, telegramMediaText, type TelegramMedia } from './media.ts';
import { telegramQuote } from './quote.ts';
import { bubbleDelayMs, extractReplyQuote, planBubbleSends, splitReplyBubbles, type ReplySendStep } from './replies.ts';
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
  /** 会不会自动回：false = 收到但不理（不调模型，照记未读/上下文）。默认 true。 */
  autoReply?: boolean;
  /** 静默到这个时间（ISO）之前：照收照记，但不自动回。 */
  mutedUntil?: string;
  /** 同一会话攒几句一起问的窗口（毫秒，0/未给 = 每条单独回；上限 30 秒）。 */
  batchQuietMs?: number;
  /** 群聊里随消息带上的前几条聊天记录（0-8，默认 6）。 */
  contextMessages?: number;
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
  /** 群聊里这条消息之前的聊天记录（contextMessages 条）。 */
  context?: ChannelContextMessage[];
}

/** 每条白名单内消息的到站通知（不管有没有触发回复）：未读 presence 与 groupSpokeSince 用。 */
export interface TelegramInboundNotice {
  identity: SpeakerIdentity;
  message: TelegramMessage;
  /** 这条消息的正文（源文本，非引用拼接）。 */
  text: string;
  /** 这条消息有没有进回复流程（触发了、没静默、autoReply 开）。 */
  replied: boolean;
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
  /** 每条白名单内消息都会报到（含群里没叫她的）：presence 未读与 groupSpokeSince 用。 */
  onInbound?(notice: TelegramInboundNotice): void;
  /** 登记正在处理的回复目标；返回的释放函数须在完成或异常时调用，可安全重复调用。 */
  onReplyTarget?(target: string): () => void;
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

  /** 一个发送步骤：quote 只给整条回复的第一条；thread 每条都带。出站文件走 roomFilesOnly + 大小/格式校验。 */
  async function sendStep(step: ReplySendStep, message: TelegramMessage, quote: boolean): Promise<void> {
    const base = {
      chat_id: message.chat.id,
      ...(message.message_thread_id === undefined ? {} : { message_thread_id: message.message_thread_id }),
      ...(quote ? { reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } } : {}),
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
    const extracted = extractReplyQuote(answer);
    // 格式处理放在拆气泡前，避免方括号表情把气泡边界切坏；仅在投递时改字，不改房间归档原文。
    const bubbles = splitReplyBubbles(formatTelegramText(extracted.text));
    let sent = 0;
    let quote = extracted.quote;
    for (let index = 0; index < bubbles.length; index++) {
      if (index > 0) await sleep(bubbleDelayMs(random));
      for (const step of planBubbleSends(bubbles[index]!)) {
        try {
          await sendStep(step, message, quote);
        } catch (firstError) {
          // v6 §3.2：中途失败重试一次，仍失败告知；已发的保留（sent 计数已记）。
          deps.logger?.warn?.(`Telegram 第 ${index + 1}/${bubbles.length} 条气泡发送失败，重试一次：`, firstError);
          await sleep(BUBBLE_RETRY_DELAY_MS);
          try {
            await sendStep(step, message, quote);
          } catch (secondError) {
            const detail = secondError instanceof Error ? secondError.message : String(secondError);
            throw new Error(`Telegram 回复第 ${index + 1}/${bubbles.length} 条气泡发送失败（已发 ${sent} 条）：${detail}`, { cause: secondError });
          }
        }
        quote = false;
        deps.state.bump('sent');
        sent += 1;
      }
    }
    return sent;
  }

  interface TelegramPending {
    message: TelegramMessage;
    identity: SpeakerIdentity;
    text: string;
    quoted: boolean;
    reference?: ChannelReference;
    images?: ContentBlock[];
    /** 相册在 batch 模式下先不 admit，留给 answerPending 的 admitAlbum（避免双 admit）。 */
    mediaDeferred?: boolean;
    trigger?: TelegramTriggerReason | 'private';
    at: number;
  }

  const contexts = new Map<string, ChannelContextMessage[]>();
  const contextLimit = () => Math.max(0, Math.min(deps.config.contextMessages ?? 6, 8));
  function contextFor(key: string): ChannelContextMessage[] {
    const list = [...(contexts.get(key) ?? [])];
    while (list.length && Buffer.byteLength(JSON.stringify(list)) > 12_000) list.shift();
    return list;
  }
  function remember(key: string, entry: ChannelContextMessage): void {
    const limit = contextLimit();
    if (limit === 0) return;
    const list = contexts.get(key) ?? [];
    list.push(entry);
    if (list.length > limit) list.splice(0, list.length - limit);
    contexts.set(key, list);
  }
  function contextEntry(message: TelegramMessage, identity: SpeakerIdentity, text: string): ChannelContextMessage {
    const at = Number.isFinite(message.date) && message.date > 0 ? new Date(message.date * 1000).toISOString() : new Date().toISOString();
    return { id: String(message.message_id), occurredAt: at, text: Array.from(text).slice(0, 2000).join(''), identity };
  }
  function muted(): boolean {
    const until = (deps.config.mutedUntil ?? '').trim();
    if (!until) return false;
    const at = Date.parse(until);
    return Number.isFinite(at) && Date.now() < at;
  }
  function autoReplyAllowed(): boolean { return deps.config.autoReply !== false && !muted(); }
  function herIdentityOf(identity: SpeakerIdentity): SpeakerIdentity {
    return speakerIdentity({
      channel: 'telegram', accountId: identity.accountId,
      speakerId: `telegram:${identity.accountId}`,
      conversationId: identity.conversationId,
      conversationType: identity.conversationType ?? 'private',
      ...(identity.conversationName === undefined ? {} : { conversationName: identity.conversationName }),
    });
  }

  /** 合批后的整批一次回复：合并正文（群里带发言人）、拼图片、带上下文，发完记上下文。 */
  async function answerPending(items: TelegramPending[]): Promise<number> {
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const key = conversationKey(first.identity);
    const isGroup = first.identity.conversationType === 'group';
    const context = isGroup ? contextFor(key) : [];
    // 相册（同一 media_group_id 的几条）合成一条问：caption 作正文、admitAlbum 的 blocks（v6 §8）。
    const albums = new Map<string, TelegramPending[]>();
    for (const item of items) {
      const albumId = item.message.media_group_id;
      if (albumId !== undefined) albums.set(albumId, [...(albums.get(albumId) ?? []), item]);
    }
    const handledAlbums = new Set<string>();
    const units: Array<{ speakerName?: string; text: string; images: ContentBlock[] }> = [];
    for (const item of items) {
      const albumId = item.message.media_group_id;
      if (albumId !== undefined && deps.media) {
        if (handledAlbums.has(albumId)) continue;
        const group = albums.get(albumId)!;
        if (group.length >= 2) {
          handledAlbums.add(albumId);
          let albumText = '[图片]';
          let albumImages: ContentBlock[] = [];
          try {
            const admitted = await deps.media.admitAlbum(group.map(entry => entry.message));
            albumImages = admitted.blocks;
            const caption = group.find(entry => (entry.message.caption ?? '').trim() !== '')?.message.caption?.trim();
            if (caption) albumText = caption;
          } catch (error) { deps.logger?.warn?.('Telegram 相册合并失败：', error); }
          units.push({
            ...(item.identity.speakerName === undefined ? {} : { speakerName: item.identity.speakerName }),
            text: albumText, images: albumImages,
          });
          continue;
        }
        if (item.mediaDeferred) {
          // 同一 media_group_id 没凑成一组（或同组别的没进这一批）：回退单条 admit。
          handledAlbums.add(albumId);
          let singleImages: ContentBlock[] = [];
          try { singleImages = (await deps.media.admit(item.message)).blocks; }
          catch (error) { deps.logger?.warn?.('Telegram 相册单条回退失败：', error); }
          units.push({
            ...(item.identity.speakerName === undefined ? {} : { speakerName: item.identity.speakerName }),
            text: item.text, images: singleImages,
          });
          continue;
        }
      }
      units.push({
        ...(item.identity.speakerName === undefined ? {} : { speakerName: item.identity.speakerName }),
        text: item.text, images: item.images ?? [],
      });
    }
    const text = units.length === 1
      ? units[0]!.text
      : units.map(unit => isGroup ? `${unit.speakerName ?? '某人'}：${unit.text}` : unit.text).join('\n');
    const images = units.flatMap(unit => unit.images);
    const quoted = items.some(item => item.quoted);
    const reference = items.findLast(item => item.reference !== undefined)?.reference;
    const trigger = items.findLast(item => item.trigger !== undefined)?.trigger;
    const target = `${isGroup ? 'group' : 'private'}:${first.identity.conversationId}`;
    const releaseReplyTarget = deps.onReplyTarget?.(target);
    let answer: string;
    let sent: number;
    try {
      answer = await deps.reply({
        identity: first.identity,
        text,
        message: last.message,
        quoted,
        ...(reference === undefined ? {} : { reference }),
        ...(trigger === undefined ? {} : { trigger }),
        ...(images.length ? { images } : {}),
        ...(context.length ? { context } : {}),
      });
      sent = await sendBubbles(last.message, answer);
    } finally {
      releaseReplyTarget?.();
    }
    deps.state.bump('received', items.length);
    for (const item of items) remember(key, contextEntry(item.message, item.identity, item.text));
    const said = Array.from(extractReplyQuote(answer).text).slice(0, 2000).join('');
    if (said.trim()) remember(key, { id: `assistant:${Date.now()}`, occurredAt: new Date().toISOString(), text: said, identity: herIdentityOf(first.identity) });
    return sent;
  }

  const batches = createBatcher<TelegramPending>({
    quietMs: () => Math.min(deps.config.batchQuietMs ?? 0, 30_000),
    sentAt: item => item.at,
    flush: (_key, items) => {
      void answerPending(items).catch(error => {
        deps.state.bump('errors');
        deps.logger?.warn?.('Telegram 合批回复失败：', error);
        deps.state.save();
      });
    },
  });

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
    const identity = telegramIdentity(message, { botId: me.id, ...(me.username === undefined ? {} : { botUsername: me.username }) });
    const key = conversationKey(identity);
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
      if (!decision.handle) {
        remember(key, contextEntry(message, identity, text));
        deps.onInbound?.({ identity, message, text, replied: false });
        return { handled: false, sent: 0, reason: 'ignored' };
      }
      trigger = decision.reason;
    }
    if (!autoReplyAllowed()) {
      remember(key, contextEntry(message, identity, text));
      deps.onInbound?.({ identity, message, text, replied: false });
      return { handled: false, sent: 0, reason: 'ignored' };
    }
    const batchMode = (deps.config.batchQuietMs ?? 0) > 0;
    // batch 模式下的相册：每条先不 admit，留给 answerPending 的 admitAlbum 一次做完（否则每张图会被 admit 两次）。
    const mediaDeferred = deps.media !== undefined && batchMode && message.media_group_id !== undefined;
    const admitted = deps.media && !mediaDeferred ? await deps.media.admit(message) : undefined;
    const effectiveText = admitted?.voiceText && isVoicePlaceholder(text) ? admitted.voiceText : text;
    const quote = telegramQuote(effectiveText, message.reply_to_message);
    const images = admitted?.blocks ?? [];
    const pending: TelegramPending = {
      message, identity, text: quote.text, quoted: quote.quoted,
      ...(quote.reference === undefined ? {} : { reference: quote.reference }),
      ...(images.length ? { images } : {}),
      ...(mediaDeferred ? { mediaDeferred: true } : {}),
      trigger,
      at: Number.isFinite(message.date) && message.date > 0 ? message.date * 1000 : Date.now(),
    };
    deps.onInbound?.({ identity, message, text: effectiveText, replied: true });
    if (batchMode) {
      batches.add(key, pending);
      return { handled: true, sent: 0, reason: trigger };
    }
    const sent = await answerPending([pending]);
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
    stop() { stopped = true; batches.clear(); contexts.clear(); },
    get stopped() { return stopped; },
    get fault() { return fault; },
  };
}
