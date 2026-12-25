/**
 * Telegram 文本竖线：M1 私聊 → M3 群 / 频道帖 / 引用 / 话题。
 *
 * getMe → getUpdates → 白名单 → 群触发 → identity → 引用 → reply → 拆气泡 → sendMessage → offset。
 * 只做文本：媒体、相册、batchQuietMs、工具等在 M4/M5 再接。
 */
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { conversationKey, speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import type { ChannelContextMessage, ChannelReference } from '../shared/context.ts';
import { createBatcher } from '../shared/batch.ts';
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
/** stop() 最多等已收下的消息收尾多久（已经发出的 sendMessage 请求会等它回完，不会被打断）。 */
export const STOP_DRAIN_MS = 5_000;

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
  /** 气泡间隔 / 重试等待用的定时器；默认全局 setTimeout。stop() 会用它清掉等待中的等待。 */
  timers?: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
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
  /** 停止轮询并收尾已经收下的消息：等已开始的回答/发送结束、攒批中的回完；answerPending 失败不抛。 */
  stop(): Promise<void>;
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
  /** stop() 已开始：不再接新消息（正在跑的 pollOnce 循环会提前 break）。 */
  let stopping = false;
  let fault: string | undefined;
  /** stop() 时用来打断等待中气泡间隔/重试的 abort（clear 不掉的定时器，靠 reject 结束）。 */
  const waitAborts: (() => void)[] = [];
  const waitTimers = deps.timers ?? {
    set: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clear: (handle: unknown) => { clearTimeout(handle as ReturnType<typeof setTimeout>); },
  };
  const stopError = () => new Error('Telegram 模块已停止');
  /** 等 `ms` 毫秒；stop() 用 wakeAllWaits 打断（已发出的 sendMessage 请求不打断）。 */
  function wait(ms: number): Promise<void> {
    if (stopped) return Promise.reject(stopError());
    if (deps.timers === undefined) {
      // 测试注入 sleep（假等待不真等）；仍可被 stop 打断。
      return new Promise<void>((resolve, reject) => {
        let done = false;
        const finish = () => { if (done) return; done = true; resolve(); };
        const p = sleep(ms).then(finish);
        waitAborts.push(() => { if (done) return; done = true; reject(stopError()); });
        return p;
      });
    }
    let abort!: () => void;
    const result = new Promise<void>((resolve, reject) => {
      const handle = waitTimers.set(() => { finish(); resolve(); }, ms);
      abort = () => { finish(); reject(stopError()); };
      function finish() {
        waitTimers.clear(handle);
        const i = waitAborts.indexOf(abort);
        if (i >= 0) waitAborts.splice(i, 1);
      }
    });
    waitAborts.push(abort);
    return result;
  }
  /** stop() 时打断正在等待的气泡间隔/重试（已发出的 sendMessage 不打断）。 */
  function wakeAllWaits(): void { for (const abort of waitAborts.splice(0)) abort(); }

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
      if (index > 0) await wait(bubbleDelayMs(random));
      for (const step of planBubbleSends(bubbles[index]!)) {
        try {
          await sendStep(step, message, first);
        } catch (firstError) {
          // v6 §3.2：中途失败重试一次，仍失败告知；已发的保留（sent 计数已记）。
          deps.logger?.warn?.(`Telegram 第 ${index + 1}/${bubbles.length} 条气泡发送失败，重试一次：`, firstError);
          await wait(BUBBLE_RETRY_DELAY_MS);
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
    /** batch 模式下随这条消息一起延后提交的 update_id；整批回复完成（或永久失败）后才推进 offset。 */
    updateIds?: number[];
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
    if (!items.length) return 0;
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
    const answer = await deps.reply({
      identity: first.identity,
      text,
      message: last.message,
      quoted,
      ...(reference === undefined ? {} : { reference }),
      ...(trigger === undefined ? {} : { trigger }),
      ...(images.length ? { images } : {}),
      ...(context.length ? { context } : {}),
    });
    let sent: number;
    try {
      sent = await sendBubbles(last.message, answer);
    } catch (error) {
      // stop() 打断气泡间隔/重试：已经发的保留；这条算已处理（回调里的状态不再动），不抛错。
      if (stopping || stopped) { deps.state.save(); return 0; }
      throw error;
    }
    deps.state.bump('received', items.length);
    deps.state.save();
    for (const item of items) remember(key, contextEntry(item.message, item.identity, item.text));
    const said = Array.from(answer).slice(0, 2000).join('');
    if (said.trim()) remember(key, { id: `assistant:${Date.now()}`, occurredAt: new Date().toISOString(), text: said, identity: herIdentityOf(first.identity) });
    return sent;
  }

  /** 还在攒批里的 update_id：回复完成前不算提交 —— offset 不能越过它们。 */
  const pendingBatchIds = new Set<number>();
  /** 正在处理（非 batch，回复/发送中、还没提交）的 update_id：offset 同样不能越过它们。 */
  const inFlightUpdateIds = new Set<number>();
  /** 已经在跑着的 batch 收尾（stop 时等它们把 offset 提交完）。 */
  let batchDrains: Promise<unknown> = Promise.resolve();

  /**
   * 提交若干 update：全部 remember；offset 只推进到「连续已提交」的高水位。
   * 连续的含义：从当前 offset 起，id 要么已在 recentIds 里（之前提交过），要么不处于 pending
   * （攒批中 / 处理中）。遇到 pending 就停 —— 乱序到达的非 batch update 不会让 offset 越过仍在
   * 攒批的旧 update；offset=0 冷启动时从本批最小 id 起数（update_id 不一定从 1 开始）。
   */
  function releaseIds(ids: number[]): void {
    for (const id of ids) {
      const key = `update:${id}`;
      if (!deps.state.hasRecent(key)) deps.state.remember(key);
    }
    // 连续水位从当前 offset 起算：offset 指向的 id 若未提交过（冷启动 / update_id 非连续），只从本批最小
    // id 起、并且只能推进到「第一个 pending 或第一个未提交的 id」之前。
    const minPending = [...pendingBatchIds, ...inFlightUpdateIds].reduce((m, x) => Math.min(m, x), Infinity);
    let cursor = deps.state.data.offset;
    if (!deps.state.hasRecent(`update:${cursor}`)) cursor = Math.min(...ids);
    while (cursor < minPending && deps.state.hasRecent(`update:${cursor}`)) cursor += 1;
    if (cursor > deps.state.data.offset && cursor <= minPending) deps.state.setOffset(cursor);
    deps.state.save();
  }

  /** 一条 update 处理完（非 batch，或 batch 已被整批回复）：先 remember 再推进 offset 并落盘。 */
  function commitUpdate(updateId: number): void {
    releaseIds([updateId]);
  }

  const batches = createBatcher<TelegramPending>({
    quietMs: () => Math.min(deps.config.batchQuietMs ?? 0, 30_000),
    sentAt: item => item.at,
    flush: (_key, items) => {
      const updateIds = items.flatMap(item => item.updateIds ?? []);
      for (const id of updateIds) pendingBatchIds.add(id);
      const run = answerPending(items).then(() => {
        for (const id of updateIds) pendingBatchIds.delete(id);
        releaseIds(updateIds);
      }).catch(error => {
        // 回复失败（含 stop 后新来的一点点残余情况）：这批 update 留在 pending 里 —— offset 停在最小未完成
        // 的 update 前面，下次 getUpdates 会重投（它之后的已提交 update 按 recentIds 去重）。不推进 offset。
        deps.state.bump('errors');
        deps.logger?.warn?.('Telegram 合批回复失败：', error);
        deps.state.save();
      });
      batchDrains = batchDrains.then(() => track(run));
    },
  });

  /** 一条 message / channel_post 的判定与处理。白名单外、群里没叫她都不调 reply。 */
  async function handleMessage(message: TelegramMessage, batchUpdateIds?: number[]): Promise<{ handled: boolean; sent: number; reason: TelegramTriggerReason | 'private' | 'blocked' | 'ignored'; deferred?: boolean; aborted?: boolean }> {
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
    const quote = telegramQuote(text, message.reply_to_message);
    const batchMode = (deps.config.batchQuietMs ?? 0) > 0;
    // batch 模式下的相册：每条先不 admit，留给 answerPending 的 admitAlbum 一次做完（否则每张图会被 admit 两次）。
    const mediaDeferred = deps.media !== undefined && batchMode && message.media_group_id !== undefined;
    const admitted = deps.media && !mediaDeferred ? await deps.media.admit(message) : undefined;
    const images = admitted?.blocks ?? [];
    const pending: TelegramPending = {
      message, identity, text: quote.text, quoted: quote.quoted,
      ...(quote.reference === undefined ? {} : { reference: quote.reference }),
      ...(images.length ? { images } : {}),
      ...(mediaDeferred ? { mediaDeferred: true } : {}),
      trigger,
      at: Number.isFinite(message.date) && message.date > 0 ? message.date * 1000 : Date.now(),
      ...(batchUpdateIds && batchUpdateIds.length ? { updateIds: batchUpdateIds } : {}),
    };
    deps.onInbound?.({ identity, message, text, replied: true });
    if (stopping || stopped) {
      // stop() 之后不再开新回复：这条什么都不发，按已处理提交。
      return { handled: true, sent: 0, reason: trigger, aborted: true };
    }
    if (batchMode) {
      batches.add(key, pending);
      return { handled: true, sent: 0, reason: trigger, deferred: true };
    }
    const sent = await track(answerPending([pending]));
    return { handled: true, sent, reason: trigger };
  }

  async function handleUpdate(update: TelegramUpdate): Promise<TelegramUpdateResult> {
    const key = `update:${update.update_id}`;
    if (deps.state.hasRecent(key)) return { handled: false, duplicate: true, sent: 0 };
    let handled = false;
    let sent = 0;
    let reason: TelegramUpdateResult['reason'];
    let deferred = false;
    let aborted = false;
    inFlightUpdateIds.add(update.update_id);
    try {
      if (!isIgnoredUpdate(update)) {
        const result = await handleMessage(update.message ?? update.channel_post!, [update.update_id]);
        handled = result.handled;
        sent = result.sent;
        reason = result.reason;
        deferred = result.deferred === true;
        aborted = result.aborted === true;
      }
      if (!handled) deps.state.bump('ignored');
    } catch (error) {
      inFlightUpdateIds.delete(update.update_id);
      deps.state.bump('errors');
      deps.logger?.warn?.('Telegram 处理消息失败：', error);
      throw error;
    }
    if (aborted) {
      inFlightUpdateIds.delete(update.update_id);
      // stop() 后到达的消息：直接提交，不回复。
      commitUpdate(update.update_id);
      return { handled, duplicate: false, sent, ...(reason === undefined ? {} : { reason }) };
    }
    if (deferred) {
      // 放进 batch 了：改由 pendingBatchIds 记「未提交」（offset 不能越过它），inFlight 里撤掉；
      // 等整批回复完成后由 flush 里的 releaseIds 一起 remember + 推进 offset。
      pendingBatchIds.add(update.update_id);
      inFlightUpdateIds.delete(update.update_id);
      return { handled, duplicate: false, sent, ...(reason === undefined ? {} : { reason }) };
    }
    // 处理完才提交：先 remember，再推进 offset（按高水位，不越过仍在攒批/处理中的）；失败的 update 留给下次 getUpdates 重投。
    inFlightUpdateIds.delete(update.update_id);
    commitUpdate(update.update_id);
    return { handled, duplicate: false, sent, ...(reason === undefined ? {} : { reason }) };
  }

  let pollDrains: Promise<unknown> = Promise.resolve();
  function pollOnce(options: { timeout?: number; limit?: number } = {}): Promise<TelegramPollSummary> {
    const result = pollNow(options);
    pollDrains = pollDrains.then(() => result).catch(() => undefined);
    return result;
  }

  async function pollNow(options: { timeout?: number; limit?: number } = {}): Promise<TelegramPollSummary> {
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
      if (stopped || stopping) break;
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

  /** 正在 answerPending 里（含已发出 sendMessage 等回包的）回答：stop 要等它们结束。 */
  const inFlight = new Set<Promise<unknown>>();
  function track<T>(promise: Promise<T>): Promise<T> {
    const marked = promise.then(() => undefined, () => undefined);
    inFlight.add(promise);
    void marked.finally(() => inFlight.delete(promise));
    return promise;
  }
  /** stop 收尾：等正在跑的 pollOnce、正在收尾的 batch、正在跑的 answerPending。 */
  async function drainAll(): Promise<void> {
    await pollDrains;
    // 攒批已由 stop() 调用 batches.flushAll() 放进 batchDrains 并启动了 answerPending。
    let last: Promise<unknown>;
    do {
      last = batchDrains;
      await last;
    } while (last !== batchDrains);
    await Promise.all([...inFlight].map(p => p.catch(() => undefined)));
  }

  return {
    pollOnce,
    handleUpdate,
    getBot,
    stop() {
      // 先 flush 攒批中的消息（交给 answerPending 开始回答），再把 stopping 置真：新消息此后不再进入。
      // 已经在等气泡间隔/重试的步骤被 wakeAllWaits 打断（不再发后面的气泡）；已经发出的 sendMessage
      // 请求不打断，等它们回来（最多 STOP_DRAIN_MS，再往后不再等）。
      batches.flushAll();
      stopping = true;
      wakeAllWaits();
      let timer: unknown;
      const timeout = new Promise<void>(resolve => { timer = waitTimers.set(() => resolve(), STOP_DRAIN_MS); });
      const done = () => { waitTimers.clear(timer); stopped = true; contexts.clear(); };
      return Promise.race([drainAll().then(done, done), timeout.then(done)]);
    },
    get stopped() { return stopped; },
    get fault() { return fault; },
  };
}
