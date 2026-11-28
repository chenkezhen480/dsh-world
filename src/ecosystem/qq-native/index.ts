import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { speakerIdentity, conversationKey, type SpeakerIdentity } from '../shared/identity.ts';
import { quotedText, type ChannelContextMessage, type ChannelReference } from '../shared/context.ts';
import { createBridge, segmentsToText, type Loose } from './snowluma.ts';
import { createQqHome } from './home.ts';
import { admitQqImages, MAX_KEPT_IMAGES, type QqImageSegment } from './images.ts';
import { createBatcher } from './batch.ts';
import { createOutbox } from './outbox.ts';
import { planReply, stripHostNoise, type QqPart } from './replies.ts';
import { createSnowlumaSupervisor, type SnowlumaStatus } from '../qq/supervisor.ts';
import { startSnowluma, type StartResult } from '../qq/snowluma-start.ts';
import type { NativePatch } from '../qq/route.ts';
import { insideDir, registerScopedTool, reassembleOnChange, type InWorld } from '../../worldScope.ts';
import { createQqTools } from './qqTools.ts';
import { createNativeBridge, type BridgeStatus, type NativeBridge } from './native-bridge.ts';

export type { QqPart } from './replies.ts';

/** The largest single message we accept from QQ; anything longer is cut before it reaches her. */
const MAX_INCOMING = 2_000;
/** How many distinct messages we remember to drop repeats of. */
const SEEN_LIMIT = 500;
/** The pause between the messages one answer is split into. */
const SPLIT_PAUSE_MS = 600;
/** How `segmentsToText` writes a voice clip and a quote; QQ ids can be negative. */
const VOICE_MARK = /\[语音(?: file=[^\]]*)?\]/;
const QUOTE_MARK = /\[引用消息 id=(-?\d+)\]/;
const QUOTE_ANY = /\[引用消息 id=-?\d+\]/g;
/** How much of a quoted message she reads. */
const MAX_QUOTED = 300;
/** 出站查重：同一句（去噪后全文一致）在这个窗口内再说就整条跳过。 */
const OUTBOUND_DEDUPE_MS = 10_000;
/** 出站查重表的上限：超了裁最旧的，不清空——清空等于给所有老话发一张新通行证。 */
const SENT_TEXTS_LIMIT = 500;
/** 合并转发的取回上限：一次拼进上下文的文字就这么多，再长的让它明说取不全。 */
const MAX_FORWARD_CHARS = 12_000;
/** OneBot `get_file` 交回的路径形状：QQ 侧的落盘（Windows/Linux 各一种），或者一个 http(s) 直链。 */
const LOCAL_FILE_PATH = /^([a-zA-Z]:[\\/].+|\/.+)/;

/** The file a voice, video or file part carries out of this computer; web addresses leave nothing behind. */
function carriedFile(part: QqPart): string | undefined {
  const path = part.type === 'file' ? part.path : part.type === 'record' || part.type === 'video' ? part.file : undefined;
  return path === undefined || /^https?:\/\//i.test(path) ? undefined : path;
}

/**
 * Voice, video and files leave this computer as they are, so only what she put in her own room may go: one line in a
 * chat must not be able to send away whatever sits on the disk. Paths are read for real, so a link in her room cannot
 * point out of it, and a path written from her room is handed on whole. Images keep their old rule.
 */
export function roomFilesOnly(parts: string | QqPart[], roomDir: string | undefined): { parts: string | QqPart[]; refused: string[] } {
  if (typeof parts === 'string') return { parts, refused: [] };
  const refused: string[] = [];
  const kept = parts.flatMap((part): QqPart[] => {
    const path = carriedFile(part);
    if (path === undefined) return [part];
    let real: string | undefined;
    try { if (roomDir) { const room = realpathSync(roomDir); real = realpathSync(resolve(room, path)); if (!insideDir(room, real)) real = undefined; } } catch { real = undefined; }
    if (real === undefined) { refused.push(path); return []; }
    return [part.type === 'file' ? { ...part, path: real } : { ...part, file: real } as QqPart];
  });
  return { parts: kept, refused };
}

/** The newest `limit` ids, oldest dropped first. */
function recentIds(limit: number) {
  const ids = new Set<string>();
  return {
    has: (id: string) => ids.has(id),
    /** False when the id was already there. */
    add(id: string): boolean {
      if (ids.has(id)) return false;
      ids.add(id);
      if (ids.size > limit) ids.delete(ids.values().next().value!);
      return true;
    },
    clear: () => ids.clear(),
  };
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * What we actually read off an incoming message.
 *
 * The transport (`snowluma.ts`) hands over its own normalized shape; this is the part of it the
 * module depends on, written out here so the wiring does not lean on that file's type names.
 */
interface QqIncoming {
  kind: 'group' | 'private';
  groupId: string | null;
  userId: string;
  messageId: string;
  selfId: string;
  text: string;
  /** 秒级时间戳。没有消息 id 的事件要靠它拼指纹去重。 */
  time?: number | undefined;
  sender?: { nickname?: string; card?: string | null } | undefined;
  /** 原始段数组（OneBot 的 message），用于识别群里有没有叫她，以及接收图片。 */
  segments?: Array<{ type?: string; data?: Record<string, unknown> }> | undefined;
}

export interface QqNativeConfig {
  enabled: boolean;
  wsUrl: string;
  accessToken: string;
  /** QQ numbers allowed to talk to her at all; empty means nobody. */
  allowPrivate: readonly string[];
  /** 她自己开口（家里闹钟、世界线那一轮）的话推给谁；空着退回 allowPrivate 的第一个。 */
  ownerQQ: string;
  allowGroups: readonly string[];
  /** 她会不会回。关掉是「收到但不理」——连问都不问，不花调用。 */
  autoReply: boolean;
  /** How many earlier messages of the same conversation are shown to her with each new one. */
  contextMessages: number;
  /** 同一会话这几毫秒内说的话攒成一条再问她；0 = 一条一问。 */
  batchQuietMs: number;
  /** 群里什么时候接话：mention 只接被叫到的（被 @ / 被引用她的消息 / 命中关键词），all 每句都接。 */
  groupTrigger: 'mention' | 'all';
  /** 每个群自己的规矩，键是群号；没写的群照 groupTrigger 走。 */
  groupTriggers: Readonly<Record<string, 'mention' | 'all'>>;
  /** 群里命中这些词也算在叫她。 */
  groupKeywords: readonly string[];
  /** 只停嘴不停耳：这个时间（ISO）之前照收、照记上下文，但不回；到点自己醒。空着就是没静默。 */
  mutedUntil: string;
  /** 她自己在「自己的时间」里开的那轮（闹钟、世界线），说完要不要把那段话推到 ownerQQ。默认推。 */
  forwardOwn: boolean;
  /** 白名单号码的备注，只影响面板显示，不参与任何判定。 */
  aliases: Readonly<Record<string, string>>;
  /** SnowLuma 的家目录；看门狗和「拉起 SnowLuma」都靠它。 */
  snowlumaHome: string;
  /** 看门狗：通道开着时盯住 wsUrl 的端口，不通就拉起 SnowLuma。 */
  supervise: boolean;
  /** Who shares her home session: `owner` keeps it for the owner's private chat, `none` gives every
   *  conversation its own, empty follows whatever the bridge's own setting says. */
  bindHomeSession: 'owner' | 'all' | 'none' | '';
  /** 阳台：让这台机器上别的程序能跟家里说话的那条线。`port` 为 0 就整块不开。 */
  bridge: { port: number; token: string; title: string; contextMessages: number };
}

export interface QqNativeStatus {
  enabled: boolean;
  connected: boolean;
  url: string;
  allowPrivate: number;
  allowGroups: number;
  /** 名单本身，面板拿它填输入框。 */
  allowPrivateIds: string[];
  allowGroupsIds: string[];
  autoReply: boolean;
  /** 她自己时间说的话推不推（false = 她歇着时不吵你）。 */
  forwardOwn: boolean;
  /** 名单上每个人的备注，键是 QQ 号/群号；没备注的不在里头。 */
  aliases: Record<string, string>;
  conversations: number;
  answering: number;
  lastEventAt: string | null;
  lastError: string | null;
  sent: number;
  failed: number;
  /** 排队排满、连问都没问上的次数。和 failed 分开：一个是没排上，一个是排上了没跑成。 */
  rejected: number;
  /** 话生成了、但没递出去的条数（队里等太久，或者通道关掉了）。 */
  dropped: number;
  /** 上一次放弃是因为什么：ttl 等太久，stop 通道关掉。 */
  lastDroppedReason: 'ttl' | 'stop' | null;
  /** 发不出去、在队里等重试的条数。 */
  outbox: number;
  /** 阳台那条线现在什么样（没开就是 null）。 */
  bridge: BridgeStatus | null;
  /** 到了通道、但不在白名单里被挡下的条数。 */
  blocked: number;
  /** 最近一次被白名单挡下的时刻。 */
  lastBlockedAt: string | null;
  bindHomeSession: 'owner' | 'all' | 'none' | '';
  /** 群里接话的规矩。 */
  groupTrigger: 'mention' | 'all';
  /** 每个群自己的规矩（只有写过的群在里面）。 */
  groupTriggers: Record<string, 'mention' | 'all'>;
  groupKeywords: string[];
  /** 静默到什么时候；没在静默就是 null。 */
  mutedUntil: string | null;
  /** 同一个人连发几句合成一次问的窗口（毫秒）。 */
  batchQuietMs: number;
  supervisor: SnowlumaStatus;
  /** 这次请求按下「拉起 SnowLuma」的结果。 */
  launch?: StartResult;
}

/** 传输层交给通道的那几件（真身上是 snowluma.js 的 createBridge，测试可以换掉）。 */
export interface QqTransport {
  start(): Promise<void>;
  stop(): Promise<void>;
  getState(): string;
  sendGroup(groupId: string, parts: string | QqPart[]): Promise<{ messageId: string }>;
  sendPrivate(userId: string, parts: string | QqPart[]): Promise<{ messageId: string }>;
  getImage?(file: string): Promise<string>;
  /** 取一条消息的原文和是谁发的（引用用）；测试替身可以不实现，取不到就写明取不到。 */
  getMessage?(messageId: string): Promise<{ text: string; userId: string; name: string }>;
  /** 语音转写（QQ 侧识别）；测试替身可以不实现，转不出就标「未识别」。 */
  getRecordText?(messageId: string): Promise<string>;
  /** 发账号收藏表情（不是消息段，单发一条）；测试替身可以不实现。 */
  sendCustomFace?(emojiId: string, target: { groupId?: string; userId?: string }): Promise<{ messageId: string }>;
  /** 发一条 QQ 空间说说；测试替身可以不实现。 */
  publishQzone?(content: string): Promise<{ tid: string }>;
  /** 撤回一条消息（OneBot `delete_msg`）；测试替身可以不实现。 */
  deleteMessage?(messageId: string): Promise<void>;
  /** 戳一戳（OneBot `group_poke` / `friend_poke`）；群号和 QQ 号必须且只能给一个。 */
  sendPoke?(target: { groupId?: string; userId?: string }): Promise<void>;
  /** 给一条消息贴表情回应（OneBot `set_msg_emoji_like`）：emojiId 是 QQ 小黄脸的数字 id。 */
  setMsgEmojiLike?(messageId: string, emojiId: string): Promise<void>;
  /** 群成员名册（OneBot `get_group_member_list`）；测试替身可以不实现。 */
  getGroupMemberList?(groupId: string): Promise<{ userId: string; nickname: string; card: string; role: string }[]>;
  /** 合并转发（OneBot `send_group_forward_msg`）；节点 content 是普通 parts。 */
  sendGroupForward?(groupId: string, nodes: { userId?: string; nickname?: string; content: string | QqPart[] }[]): Promise<{ messageId: string }>;
  /** 取收到的文件（OneBot `get_file`）：QQ 侧落盘后交回本机路径或直链。 */
  getFile?(fileId: string): Promise<string>;
  /** 登录信息（`get_login_info`）：她的 QQ 号和昵称，合并转发的节点名义用。 */
  getLoginInfo?(): Promise<{ userId: string; nickname: string }>;
  /** 原始 OneBot action（get_group_file_url / get_private_file_url / get_forward_msg 这类没有封装的）；
   *  失败的回复原样交回不抛错，调用方自己读 status/retcode。 */
  request?(action: string, params: Record<string, unknown>): Promise<Loose>;
}

/** createBridge 认的那几个选项，通道只用到这几个。 */
export interface QqTransportOptions {
  wsUrl: string;
  accessToken?: string;
  log(level: string, message: string): void;
  onGroupMessage?(message: unknown): void;
  onPrivateMessage?(message: unknown): void;
  onNotice?(type: string, notice?: unknown): void;
}

/** One message to send, kept as it was so a retry sends exactly the same. */
interface Outgoing { kind: 'group' | 'private'; target: string; parts: string | QqPart[] }
/** What one conversation said while its words were gathering. */
interface Gathered { text: string; identity: SpeakerIdentity; who: string; images: QqImageSegment[]; messageId: string; quoted?: true; sentAt?: string; files?: { name: string; fileId: string; data?: Record<string, unknown> }[] }

/**
 * QQ as another way into the same home, without a bridge process in between.
 *
 * One OneBot connection in, the same `home` the WeChat channel uses in the middle, and a reply sent
 * back out. There is no separate session store: a conversation's identity key is the whole mapping,
 * so a group keeps talking to the same conversation she already has for it.
 */
export function createQqNativeModule(deps: {
  ctx: Context;
  /** Her world's zone, for the times she reads in a group's earlier messages. */
  timeZone?: string;
  home(identity: SpeakerIdentity): Promise<Agent>;
  inWorld?: InWorld;
  /** Whether the session is her home now: what she says there on her own goes to the owner too. */
  isHome?(sessionId: string): boolean;
  config(): QqNativeConfig;
  /** 她的房间：语音、视频、文件只从这里发。不给就一个都不发。 */
  roomDir?: string;
  /** 面板拨的开关存这儿；不给就只在内存里活到下一次重载。 */
  stateFile?: string;
  logger: { info(...args: unknown[]): void; warn(...args: unknown[]): void; error(...args: unknown[]): void };
  /** 传输层；不给就用真身（snowluma.js 那条线）。测试靠它把合成事件灌进来。 */
  transport?(options: QqTransportOptions): QqTransport;
}) {
  const home = createQqHome({ ctx: deps.ctx, home: deps.home, inWorld: deps.inWorld, timeZone: deps.timeZone });
  const seen = recentIds(SEEN_LIMIT);
  // 她说出去的消息 id。有人引用她的话，引用的就是这个 id。
  const sentIds = recentIds(SEEN_LIMIT);
  const contexts = new Map<string, ChannelContextMessage[]>();
  const answering = new Set<string>();
  // 出站查重（2026-11-29）：key = kind:target:去噪全文，value = 上次发出的时间戳。
  // 十秒内同 key 再来就整条跳过，挡住「连发十四次」这类上游没查清的重复。
  const sentTexts = new Map<string, number>();
  // qq_ack 的回执：工具说「这几条我用轻量回应回过了」，等 answer() 里 home.ask 发起时带过去，
  // askTurn 的 answered 旁路看到就不再催。先记后用（工具在一轮中间跑，home.ask 在轮末才发起）。
  const pendingAcks = new Map<string, string[]>();
  /** 上一个会话正在回话时又到的几句，等那一轮结束再排（不能并进正在跑的那轮，也不能丢）。 */
  const deferred = new Map<string, Gathered[]>();
  let client: QqTransport | undefined;
  let nativeBridge: NativeBridge | undefined;
  let stopped = false;
  const disposers: (() => void)[] = [];
  // 面板要的那几个数自己记：传输层只交出一个 getState()，不带计数。
  const stats: {
    sent: number; failed: number; rejected: number; dropped: number; blocked: number;
    lastEventAt: string | null; lastBlockedAt: string | null; lastError: string | null;
    lastDroppedReason: 'ttl' | 'stop' | null;
  } = {
    sent: 0, failed: 0, rejected: 0, dropped: 0, blocked: 0,
    lastEventAt: null, lastBlockedAt: null, lastError: null, lastDroppedReason: null,
  };

  // 拨过的开关写在 stateFile 里，重载不丢；配置里那个是出厂默认。
  type Overrides = { autoReply?: boolean; bridge?: { port?: number }; mutedUntil?: string | null; allowPrivate?: string[]; allowGroups?: string[]; batchQuietMs?: number; groupTriggers?: Record<string, 'mention' | 'all'>; groupKeywords?: string[]; forwardOwn?: boolean; aliases?: Record<string, string> };
  const overrides = ((): Overrides => {
    try { return deps.stateFile ? JSON.parse(readFileSync(deps.stateFile, 'utf8')) : {}; } catch { return {}; }
  })();
  function writeOverrides(): void {
    const file = deps.stateFile;
    if (!file) return;
    try { writeFileSync(file, JSON.stringify(overrides, null, 2) + '\n', 'utf8'); } catch (error) { deps.logger.warn('QQ 原生通道：开关没存下来', error); }
  }
  /** The configuration with whatever the panel changed laid over it. */
  const settings = (): QqNativeConfig => {
    const base = deps.config();
    return {
      ...base,
      ...(overrides.autoReply === undefined ? {} : { autoReply: overrides.autoReply }),
      ...(overrides.mutedUntil === undefined ? {} : { mutedUntil: overrides.mutedUntil ?? '' }),
      ...(overrides.allowPrivate === undefined ? {} : { allowPrivate: overrides.allowPrivate }),
      ...(overrides.allowGroups === undefined ? {} : { allowGroups: overrides.allowGroups }),
      ...(overrides.batchQuietMs === undefined ? {} : { batchQuietMs: overrides.batchQuietMs }),
      ...(overrides.groupTriggers === undefined ? {} : { groupTriggers: overrides.groupTriggers }),
      ...(overrides.groupKeywords === undefined ? {} : { groupKeywords: overrides.groupKeywords }),
      ...(overrides.forwardOwn === undefined ? {} : { forwardOwn: overrides.forwardOwn }),
      ...(overrides.aliases === undefined ? {} : { aliases: overrides.aliases }),
      bridge: overrides.bridge?.port === undefined ? base.bridge : { ...base.bridge, port: overrides.bridge.port },
    };
  };
  const mutedUntil = (config: QqNativeConfig): string | null => {
    const until = config.mutedUntil.trim();
    return until && Date.now() < Date.parse(until) ? until : null;
  };

  // 端口和家目录都给函数：面板上改过 wsUrl 或 snowlumaHome 之后，下一轮探活用的是新的那份。
  // 写成固定值的话，改完端口看门狗还一直敲旧端口，报「不通」然后一遍遍去拉起一个根本用不上的 SnowLuma。
  const supervisorPort = (): number => {
    try { return Number(new URL(settings().wsUrl).port || 3003); } catch { return 3003; }
  };
  const supervisor = createSnowlumaSupervisor({
    homeDir: () => settings().snowlumaHome, host: '127.0.0.1', port: supervisorPort,
    log: message => deps.logger.info(message),
  });

  async function sendNow({ kind, target, parts }: Outgoing): Promise<void> {
    if (!client) throw new Error('QQ 通道没连上');
    const sent = await (kind === 'group' ? client.sendGroup(target, parts) : client.sendPrivate(target, parts));
    if (sent?.messageId) sentIds.add(String(sent.messageId));
    stats.sent += 1;
  }
  // 放弃一条不是「发失败」：前者是话已经生成、只是没递出去，后者是这一轮本身没跑成。
  // 混在一个数里，面板上只看到失败往上走，分不清是排队排爆了还是模型炸了。
  const outbox = createOutbox<Outgoing>({
    send: sendNow,
    dropped: (_item, reason) => {
      stats.dropped += 1;
      stats.lastDroppedReason = reason === 'stop' ? 'stop' : 'ttl';
      stats.lastError = reason === 'stop' ? 'QQ 通道关掉时还有话没发出去' : '排在队里太久，放弃了';
    },
  });

  /** Sends one of her answers: its paragraphs a pause apart (queued if they fail), then stickers, merged forwards and posts. */
  async function say(kind: 'group' | 'private', target: string, text: string): Promise<void> {
    // 出站查重（2026-11-29）：同一句内容十秒内再说就整条跳过。群里那句连发十四次的事故，
    // 上游根因没找到，但发送侧挡一道就不用等根因——重复的伤害发生在 QQ 那边，这里就能拦。
    // 只在「去噪后全文」一致时算同一条：同一段话多个空行也算；不同 target 各算各的。
    const dedupeWords = stripHostNoise(text);
    if (dedupeWords) {
      const dedupeKey = `${kind}:${target}:${dedupeWords}`;
      const lastAt = sentTexts.get(dedupeKey);
      if (lastAt !== undefined && Date.now() - lastAt < OUTBOUND_DEDUPE_MS) {
        deps.logger.warn(`QQ ${kind}:${target} 十秒内同内容已发过，这次跳过（出站查重）`);
        return;
      }
      sentTexts.set(dedupeKey, Date.now());
      if (sentTexts.size > SENT_TEXTS_LIMIT) sentTexts.delete(sentTexts.keys().next().value!);
    }
    const plan = planReply(text);
    for (const [index, planned] of plan.messages.entries()) {
      const { parts, refused } = roomFilesOnly(planned, deps.roomDir);
      if (refused.length) {
        stats.lastError = `只能发她房间里的文件，这些没发：${refused.join('、')}`;
        deps.logger.warn(`QQ ${stats.lastError}`);
      }
      if (!parts.length) continue;
      if (index) await pause(SPLIT_PAUSE_MS);
      if (!await outbox.send({ kind, target, parts })) deps.logger.warn(`QQ 这条没发出去，先排队（${outbox.size} 条待发）`);
    }
    for (const sticker of plan.stickers) {
      try { await client?.sendCustomFace?.(sticker, kind === 'group' ? { groupId: target } : { userId: target }); }
      catch (error) { deps.logger.warn(`QQ 收藏表情没发出去：${errorText(error)}`); }
    }
    for (const content of plan.qzone) {
      try { await client?.publishQzone?.(content); }
      catch (error) { deps.logger.warn(`QQ 空间那条没发出去：${errorText(error)}`); }
    }
    for (const forward of plan.forwards) {
      try {
        const group = forward.groupId || (kind === 'group' ? target : '');
        if (!group) throw new Error('合并转发要给群号');
        const result = await client?.sendGroupForward?.(group, [{ content: forward.content }]);
        deps.logger.info(`QQ 合并转发到 ${group}：${result?.messageId ?? '没有回执 id'}`);
      } catch (error) { deps.logger.warn(`QQ 合并转发没发出去：${errorText(error)}`); }
    }
  }

  /**
   * 这个群自己那条规矩，没写（或者写得认不出）就照全局那个走。
   * 一个填错的群号不该让那个群从此不开口，所以只认 mention / all，别的一律当没写。
   */
  function triggerForGroup(groupId: string, config: QqNativeConfig): 'mention' | 'all' {
    const own = config.groupTriggers?.[groupId];
    if (own === 'all' || own === 'mention') return own;
    return config.groupTrigger === 'all' ? 'all' : 'mention';
  }

  /**
   * 群里这句是不是在叫她。
   *
   * 量过：不做这个判断时，群里没被叫到的每一句都会让她跑完一整轮、还往群里冒一条——哪怕她自己在话里
   * 写的是「这句不接」，钱和噪声都已经花了。所以只有被 @ 到（@全体 是群公告，不算）、有人引用过她的话、
   * 或者命中配的关键词，才把话递到她跟前；其余只记进那个群的上下文，等她真被叫到时知道刚才在说什么。
   */
  function directedAtHer(message: QqIncoming, config: QqNativeConfig): boolean {
    if (triggerForGroup(message.groupId ?? '', config) === 'all') return true;
    for (const segment of message.segments ?? []) {
      const data = segment?.data ?? {};
      if (segment?.type === 'at' && String(data.qq ?? '') === message.selfId) return true;
      if (segment?.type === 'reply' && data.id != null && sentIds.has(String(data.id))) return true;
    }
    return config.groupKeywords.some(word => word !== '' && message.text.includes(word));
  }

  function allowed(identity: SpeakerIdentity, config: QqNativeConfig): boolean {
    return identity.conversationType === 'group'
      ? config.allowGroups.includes(identity.conversationId)
      : config.allowPrivate.includes(identity.speakerId.slice('qq:'.length));
  }

  function pushContext(key: string, message: ChannelContextMessage, limit: number) {
    const list = contexts.get(key) ?? [];
    list.push(message);
    while (list.length > Math.max(1, Math.min(limit, 20))) list.shift();
    contexts.set(key, list);
  }

  // Close messages of one conversation are asked together; each keeps who said it (a group has several voices).
  const batches = createBatcher<Gathered>({ quietMs: () => settings().batchQuietMs, flush: (key, items) => { void answer(key, items); } });

  function deliver(message: QqIncoming) {
    if (stopped) return;
    const config = settings();
    if (!config.enabled) return;
    const messageId = message.messageId;
    const selfId = message.selfId;
    const userId = message.userId;
    // Her own words come back through the same socket; answering them would be talking to herself.
    if (!userId || userId === selfId) return;
    const text = message.text.trim().slice(0, MAX_INCOMING);
    if (!text) return;
    // 去重：有 id 就按 id，没 id 就按「谁、什么时候、说了什么」拼一个指纹。原来只认 id，
    // 没 id 的事件整段跳过去重，同一条会被处理两遍，她会连着答两次。
    if (!seen.add(messageId ? `id:${messageId}` : `fp:${userId}|${message.time ?? 0}|${text}`)) return;
    const isGroup = message.kind === 'group';
    const conversationId = isGroup ? message.groupId ?? '' : userId;
    if (!conversationId) return;
    stats.lastEventAt = new Date().toISOString();
    const speakerName = message.sender?.card || message.sender?.nickname || '';
    let identity: SpeakerIdentity;
    try {
      identity = speakerIdentity({
        channel: 'qq',
        accountId: selfId || '0',
        speakerId: `qq:${userId}`,
        ...(speakerName ? { speakerName } : {}),
        conversationId,
        conversationType: isGroup ? 'group' : 'private',
        ...(isGroup ? { conversationName: `群 ${conversationId}` } : {}),
        ...(messageId ? { platformMessageId: messageId } : {}),
      });
    } catch (error) { deps.logger.warn('QQ 消息身份不合法:', error); return; }
    // 不在白名单也算「到过」：不然分不清「消息根本没送到」和「送到了但被白名单挡下」。
    if (!allowed(identity, config)) {
      stats.blocked += 1;
      stats.lastBlockedAt = new Date().toISOString();
      return;
    }
    const key = conversationKey(identity);
    // 群里没叫她的话、静默中的话、自动回复关着时的话，都只进上下文：不开口、也不花一轮（关掉自动回复就是
    // 「别理它」，连问都不问；静默到点自己醒）。等她真被叫到，就知道刚才在说什么。私聊不看叫没叫她。
    if ((isGroup && !directedAtHer(message, config)) || mutedUntil(config) || !config.autoReply) {
      pushContext(key, { id: messageId || String(Date.now()), occurredAt: new Date().toISOString(), text, identity }, config.contextMessages);
      return;
    }
    const images = (message.segments ?? []).filter(segment => segment?.type === 'image')
      .slice(0, MAX_KEPT_IMAGES + 1).map(segment => ({ file: segment.data?.file, url: segment.data?.url }));
    const files = (message.segments ?? []).filter(segment => segment?.type === 'file')
      .map(segment => ({ name: String(segment.data?.name ?? ''), fileId: String(segment.data?.file_id ?? segment.data?.file ?? ''), data: segment.data }));
    batches.add(key, { text, identity, who: speakerName, images, messageId, files, ...(message.time ? { sentAt: new Date(message.time * 1000).toISOString() } : {}) });
  }

  /**
   * 收到的附件换成她读得到的：`get_file` 只认图/语音的缓存 id，普通文件按会话类型换
   * `get_group_file_url` / `get_private_file_url`（QQ 侧报错原文写明的），再不行用段自带的直链。
   * 拿不到时如实标注，不装作看过。
   */
  async function admitIncomingFiles(item: Gathered): Promise<void> {
    // segmentsToText 渲染成「[文件名]」（无空格）；带空格的旧形状也认，向后兼容。
    const mark = /\[文件\s*([^\]]+)\]/g;
    if (!mark.test(item.text)) return;
    mark.lastIndex = 0;
    let position = 0;
    let replaced = '';
    for (let match; (match = mark.exec(item.text));) {
      replaced += item.text.slice(position, match.index);
      position = match.index + match[0].length;
      const name = match[1]!;
      let note;
      const segment = (item.files ?? []).find(file => file.name === name || basename(file.fileId) === name);
      const fileId = segment?.fileId ?? '';
      const inlineUrl = typeof segment?.data?.url === 'string' && segment.data.url.startsWith('http') ? segment.data.url : '';
      const group = item.identity.conversationType === 'group' ? item.identity.conversationId : '';
      const from = item.identity.speakerId.slice('qq:'.length);
      if (fileId) {
        try {
          let returned: string | undefined;
          try {
            returned = await client?.getFile?.(fileId);
            if (returned) returned = String(returned);
          } catch (error) {
            if (group) {
              const raw = await client?.request?.('get_group_file_url', { group_id: Number(group), file_id: String(fileId) }) as Loose;
              returned = String(raw?.url ?? '');
            } else {
              const raw = await client?.request?.('get_private_file_url', { user_id: Number(from), file_id: String(fileId) }) as Loose;
              returned = String(raw?.url ?? '');
            }
          }
          if (returned && LOCAL_FILE_PATH.test(returned)) note = `[文件 ${name}]（已存到 ${returned}，用 qq_file 或脚本读）`;
          else if (returned && /^https?:\/\//i.test(returned)) note = `[文件 ${name}]（直链：${returned}）`;
          else if (inlineUrl) note = `[文件 ${name}]（直链：${inlineUrl}）`;
          else note = `[文件 ${name}]（QQ 侧没给出文件）`;
        } catch (error) {
          note = inlineUrl ? `[文件 ${name}]（直链：${inlineUrl}）` : `[文件 ${name}]（取文件失败：${errorText(error)}）`;
        }
      } else {
        note = inlineUrl ? `[文件 ${name}]（直链：${inlineUrl}）` : `[文件 ${name}]（这条通道取不了文件）`;
      }
      deps.logger.info(`QQ 附件 ${name}: ${note}`);
      replaced += note;
    }
    replaced += item.text.slice(position);
    item.text = replaced;
  }

  /**
   * 合并转发里的每条消息原文取回来（OneBot `get_forward_msg`，按第一条的 res_id），拼成可读的样子。
   * 超过上限就截住并明说，不让她以为看全了。
   */
  async function admitIncomingForwards(item: Gathered): Promise<void> {
    const mark = /\[转发消息 id=([^\]]+)\]/g;
    if (!mark.test(item.text)) return;
    mark.lastIndex = 0;
    let said = '';
    const id = mark.exec(item.text)?.[1] ?? '';
    if (id) {
      try {
        const data = await client?.request?.('get_forward_msg', { id }) as Loose;
        const messages = Array.isArray(data?.messages) ? data.messages as Loose[] : [];
        const lines: string[] = [];
        for (const message of messages) {
          const who = message?.sender?.card || message?.sender?.nickname || message?.user_id || '?';
          const text = segmentsToText(message?.content ?? message?.message ?? message?.raw_message ?? '');
          lines.push(`${who}: ${text}`);
          if (lines.join('\n').length > MAX_FORWARD_CHARS) break;
        }
        said = lines.join('\n');
      } catch (error) { deps.logger.warn(`QQ 取合并转发失败: ${errorText(error)}`); }
    }
    const body = said
      ? (said.length > MAX_FORWARD_CHARS ? `${said.slice(0, MAX_FORWARD_CHARS)}\n（内容过长，截断）` : said)
      : '（取不到转发内容）';
    item.text = item.text.replace(new RegExp(mark.source, 'g'), `[合并转发]\n${body}\n[/合并转发]`);
  }

  /**
   * 语音换成 QQ 侧转写的文字（不引入本地语音识别）；转不出来如实标「未识别」：她可以不知道对方说了什么，
   * 但不能装作听过。
   */
  async function transcribeVoices(item: Gathered): Promise<void> {
    if (!VOICE_MARK.test(item.text)) return;
    let said = '';
    if (item.messageId) {
      try { said = (await client?.getRecordText?.(item.messageId))?.trim() ?? ''; }
      catch (error) { deps.logger.warn(`QQ 语音转写失败: ${errorText(error)}`); }
    }
    item.text = item.text.replace(new RegExp(VOICE_MARK.source, 'g'), said ? `[语音：${said}]` : '[语音（未识别）]');
  }

  /**
   * 引用换成被引用那条的原文，按微信的写法写成【引用】块：谁说的、说了什么，标明是引用（QUOTED_NOTE 跟着这一轮
   * 的上下文去）。只取这一层，不顺着引用链往回翻；取不到就写明取不到，让她知道这里少了一块。
   */
  async function resolveQuote(item: Gathered): Promise<void> {
    const mark = QUOTE_MARK.exec(item.text);
    if (!mark) return;
    const id = mark[1]!;
    let reference: ChannelReference;
    try {
      const quoted = await client?.getMessage?.(id);
      if (!quoted) throw new Error('这条通道取不了被引用的消息');
      const text = Array.from(quoted.text.replace(QUOTE_ANY, '[引用消息]')).slice(0, MAX_QUOTED).join('');
      reference = { id, type: 'text', text: text || '（没有文字）', ...(quoted.userId ? { speakerId: `qq:${quoted.userId}` } : {}), ...(quoted.name ? { speakerName: quoted.name } : {}) };
    } catch (error) {
      deps.logger.warn(`QQ 取被引用消息失败: ${errorText(error)}`);
      reference = { id, type: 'other', text: '（取不到原文）', error: errorText(error) };
    }
    item.text = quotedText(item.text.replace(mark[0], '').trim(), reference);
    item.quoted = true;
  }

  async function answer(key: string, gathered: Gathered[]): Promise<void> {
    const config = settings();
    // 攒着的这几秒里开关可能被关掉，或者开始静默：那就别问了。
    if (stopped || !config.autoReply || mutedUntil(config)) return;
    // The first speaker's identity carries the turn; a group's lines keep their names in the text.
    const { identity } = gathered[0]!;
    const isGroup = identity.conversationType === 'group';
    // 同一个会话还在回上一轮的话：这几句先存着，等那一轮说完再排。硬并进去的话，
    // 两轮会同时对着同一段上下文写，她要么重复自己，要么答到一半被人插话。
    if (answering.has(key)) {
      const waiting = deferred.get(key) ?? [];
      waiting.push(...gathered);
      deferred.set(key, waiting);
      deps.logger.info(`QQ ${key} 上一轮还没回完，这 ${gathered.length} 句等它说完`);
      return;
    }
    answering.add(key);
    try {
      // 语音和引用先换成能读的文字再拼：一批最多几条，挨个查就够。
      for (const item of gathered) { await transcribeVoices(item); await resolveQuote(item); await admitIncomingFiles(item); await admitIncomingForwards(item); }
      const text = gathered.length === 1 ? gathered[0]!.text : gathered.map(item => isGroup && item.who ? `${item.who}: ${item.text}` : item.text).join('\n');
      const images = gathered.flatMap(item => item.images.map(image => ({ ...image, identity: item.identity })));
      // 这一轮她的轻量回应回执（qq_ack 记下的）和这批消息自己的平台 id 一起带过去：
      // askTurn 的 answered 旁路看到「回的就是这几条」就不再催文字。
      const ackIds = [...(pendingAcks.get(key) ?? []), ...gathered.map(item => item.messageId).filter(Boolean)];
      pendingAcks.delete(key);
      const reply = await home.ask(text, identity, contexts.get(key) ?? [], images.length
        ? () => admitQqImages(deps.ctx, images, client?.getImage?.bind(client))
        : undefined, gathered.some(item => item.quoted), gathered.at(-1)!.sentAt, { platformMessageIds: ackIds });
      const words = stripHostNoise(reply.text);
      // 提醒过一次还是没有能发的话：不发，但要留下痕迹，分得清「她没说出话」和「路丢了」（#34）；
      // 只剩复述的聊天记录、工具标签这些（#35）也一样。
      if (!words) {
        stats.failed += 1;
        stats.lastError = reply.text.trim()
          ? '回复只有复述的聊天记录、来源头或工具标签，提醒过一次，过滤后仍没有能发的正文'
          : '回复为空：提醒过一次，仍没有说出正文（可能只有思考）';
        deps.logger.warn(`QQ 回复 ${key} ${reply.text.trim() ? '过滤后为空' : '为空'}，提醒过一次，没有投递`);
        return;
      }
      if (reply.nudged) deps.logger.info(`QQ 回复 ${key} 第一次没有能发的话，提醒后说出了`);
      // 她那句话记成她自己说的：不然后面拿这段上下文问她「刚才聊到哪了」时，她说过的会被当成对方说的。
      // 记过滤后的：复述的记录若回到上下文里，下一轮她更容易接着念。
      const herIdentity = speakerIdentity({ channel: 'qq', accountId: identity.accountId, speakerId: `qq:${identity.accountId}`, conversationId: identity.conversationId, conversationType: identity.conversationType });
      pushContext(key, { id: reply.id, occurredAt: new Date().toISOString(), text: words, identity: herIdentity }, config.contextMessages);
      await say(isGroup ? 'group' : 'private', identity.conversationId, words);
    } catch (error) {
      const message = errorText(error);
      // 排队排满被拒是「这一轮根本没跑起来」，不是「跑了但没成」：分开记，面板上才分得清该等一会儿还是该看模型。
      if (message.includes('request queue is full')) stats.rejected += 1; else stats.failed += 1;
      stats.lastError = message;
      deps.logger.warn(`QQ 回复 ${key} 失败: ${stats.lastError}`);
    } finally {
      answering.delete(key);
      // 先放开这个会话，再把等的几句排回去：反过来的话，重排出去的那一轮会在门口被自己挡下。
      const waiting = deferred.get(key);
      if (waiting) {
        deferred.delete(key);
        for (const item of waiting) batches.add(key, item);
      }
    }
  }

  /**
   * 她自己开的一轮（家里的闹钟、世界线）说完的话，也推一份给主人。只看她的家，只看由她自己的时间开起来、
   * 中途没有人说话的那一轮：有人说话的轮次是在回那个人，QQ 进来的话已经由上面那条路原路回过了。
   * DSH 的排程也算：它和闹钟一样是到点投进来的，没有人在等她回话，不推就没人看得到她这一轮说了什么（#64）。
   */
  function forwardOwnTurns(): () => void {
    const turns = new Map<string, { own: boolean; said: string }>();
    return deps.ctx.on('session/event', (session, event) => {
      if (!deps.isHome?.(session.id) || (deps.inWorld && !deps.inWorld(session))) return;
      if (event.type === 'turn/start') { turns.set(session.id, { own: false, said: '' }); return; }
      const turn = turns.get(session.id);
      if (!turn) return;
      if (event.type === 'user/message') {
        // A plain string: `schedule` is only in the types of newer hosts.
        const kind: string = event.data.source.kind;
        if (kind === 'dsh-world-life' || kind === 'schedule') turn.own = true;
        else if (kind === 'user') { turns.delete(session.id); return; }
      }
      if (event.type === 'assistant/message') {
        const text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
        if (text) turn.said = text;
      }
      if (event.type !== 'turn/end') return;
      turns.delete(session.id);
      const config = settings();
      const owner = config.ownerQQ || config.allowPrivate[0];
      // 「歇着」「收工」这种也是话：面板上有开关，她歇着的时候可以不吵人。
      if (!turn.own || !turn.said || !owner || !client || !config.forwardOwn || mutedUntil(config)) return;
      void say('private', owner, turn.said).catch(error => deps.logger.warn(`她自己的话没能推给主人：${errorText(error)}`));
    });
  }

  /**
   * 阳台：给机器上别的程序留的一条线。
   *
   * 和 QQ 那条完全分开 —— 它是外面递话进来，不是 QQ 消息。一条线一间屋子（会话键里带着
   * `qq-bridge`），所以它跟她别的会话互不打扰。口令落在世界目录（qq-bridge.json），
   * 重启 DSH 对面那份配置不用改。
   */
  /**
   * 她的 QQ 动作工具（撤回/戳一戳/表情回应/群名册/读收到的文件），跟着她的世界走：
   * 只要会话还在世界里就挂上（和微信模块同一套挂法），不限于某一个会话——群里对上 id 就能动。
   */
  const toolAttachments = new Map<Agent, (() => void)[]>();
  const qqToolDefs = createQqTools({
    get client() { return client; },
    ack: messageIds => {
      // 回执记到正在等着的会话上；没有等着的就先记在 '*'，answer() 取自己键的那份，取完即删。
      for (const key of answering) pendingAcks.set(key, [...(pendingAcks.get(key) ?? []), ...messageIds]);
      if (!answering.size) pendingAcks.set('*', [...(pendingAcks.get('*') ?? []), ...messageIds]);
    },
    incomingPath: name => join(deps.roomDir ?? '.', 'qq收到的文件', basename(name)),
  });
  function attachTools(agent: Agent): boolean {
    if (stopped) return false;
    const inside = () => !stopped && (!deps.inWorld || deps.inWorld(agent.session));
    if (!inside()) return false;
    if (toolAttachments.has(agent)) return false;
    const done: (() => void)[] = [];
    try {
      for (const tool of qqToolDefs) done.push(registerScopedTool(agent, tool, inside, () => detachTools(agent)));
      toolAttachments.set(agent, done);
    } catch (error) {
      for (const dispose of done.reverse()) { try { dispose(); } catch { /* already gone */ } }
      deps.logger.warn(`QQ 工具没能挂上 ${agent.id}: ${errorText(error)}`);
      return false;
    }
    return true;
  }
  function detachTools(agent: Agent): boolean {
    const done = toolAttachments.get(agent);
    if (!done) return false;
    toolAttachments.delete(agent);
    for (const dispose of done.reverse()) { try { dispose(); } catch { /* agent already disposed */ } }
    return true;
  }
  function startBridge(config: QqNativeConfig): void {
    if (nativeBridge || !config.bridge.port) return;
    nativeBridge = createNativeBridge({
      ctx: deps.ctx,
      session: identity => deps.home(identity),
      inWorld: deps.inWorld,
      config: () => {
        const live = settings().bridge;
        return { port: live.port, token: live.token, title: live.title, contextMessages: live.contextMessages };
      },
      worldDir: deps.stateFile ? dirname(deps.stateFile) : process.cwd(),
      script: join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'qq-line.js'),
      log: (message: string) => deps.logger.info(message),
    });
    void nativeBridge.start().catch((error: unknown) => deps.logger.error('阳台没能开起来', error));
  }

  function status(): QqNativeStatus {
    const config = settings();
    return {
      enabled: config.enabled,
      connected: client?.getState() === 'online',
      url: config.wsUrl,
      allowPrivate: config.allowPrivate.length,
      allowGroups: config.allowGroups.length,
      allowPrivateIds: [...config.allowPrivate],
      allowGroupsIds: [...config.allowGroups],
      autoReply: config.autoReply,
      forwardOwn: config.forwardOwn,
      aliases: { ...(config.aliases ?? {}) },
      bindHomeSession: config.bindHomeSession,
      bridge: nativeBridge?.status() ?? null,
      groupTrigger: config.groupTrigger,
      groupTriggers: { ...(config.groupTriggers ?? {}) },
      groupKeywords: [...(config.groupKeywords ?? [])],
      conversations: contexts.size,
      answering: answering.size + batches.size,
      lastEventAt: stats.lastEventAt,
      blocked: stats.blocked,
      lastBlockedAt: stats.lastBlockedAt,
      lastError: stats.lastError,
      sent: stats.sent,
      failed: stats.failed,
      rejected: stats.rejected,
      dropped: stats.dropped,
      lastDroppedReason: stats.lastDroppedReason,
      outbox: outbox.size,
      mutedUntil: mutedUntil(config),
      batchQuietMs: config.batchQuietMs,
      supervisor: supervisor.status(),
    };
  }

  return {
    status,
    /**
     * 面板上拨的那些：会不会自己回、静默到几点（null 立刻恢复）、白名单（整组换掉，空数组谁都不收）、
     * 阳台端口（当场关掉重开那条线，0 就是关），以及手动拉起 SnowLuma 一次。一次请求里给的几项一起生效。
     */
    update(patch: NativePatch): QqNativeStatus {
      if (patch.autoReply !== undefined) overrides.autoReply = patch.autoReply;
      if (patch.mutedUntil !== undefined) overrides.mutedUntil = patch.mutedUntil;
      if (patch.allowPrivate !== undefined) overrides.allowPrivate = patch.allowPrivate;
      if (patch.allowGroups !== undefined) overrides.allowGroups = patch.allowGroups;
      if (patch.bridge) overrides.bridge = { port: patch.bridge.port };
      if (patch.batchQuietMs !== undefined) overrides.batchQuietMs = patch.batchQuietMs;
      // 整组换掉，不是逐个合：面板那边是把每个群的下拉一起交上来的，合进去的话，某个群被删掉的行会一直留着。
      // 给空对象就是全部回到全局默认。
      if (patch.groupTriggers !== undefined) overrides.groupTriggers = patch.groupTriggers;
      // 唤醒词整组换掉：面板一次交来全部词，空数组就是清空，回到只认 @ 和引用。
      if (patch.groupKeywords !== undefined) overrides.groupKeywords = patch.groupKeywords;
      if (patch.forwardOwn !== undefined) overrides.forwardOwn = patch.forwardOwn;
      if (patch.aliases !== undefined) overrides.aliases = patch.aliases;
      writeOverrides();
      if (patch.bridge) { nativeBridge?.stop(); nativeBridge = undefined; startBridge(settings()); }
      return { ...status(), ...(patch.startSnowluma ? { launch: startSnowluma(settings().snowlumaHome) } : {}) };
    },
    start() {
      if (stopped) return;
      const config = settings();
      if (!config.enabled) return;
      client = (deps.transport ?? createBridge)({
        wsUrl: config.wsUrl,
        ...(config.accessToken ? { accessToken: config.accessToken } : {}),
        log: (level: string, message: string) => {
          const line = `QQ 原生通道：${message}`;
          // 连回来就把上次的报错擦掉（不然面板上挂着一句昨天的错，会让人以为现在还坏着）。
          // 「QQ 账号离线」不是这一层的事，留着。
          if (level === 'info') {
            if (message.startsWith('WS 已连接') && stats.lastError !== 'QQ 账号离线') stats.lastError = null;
            deps.logger.info(line);
          } else if (level === 'warn') deps.logger.warn(line);
          else { stats.lastError = message; deps.logger.error(line); }
        },
        // 传输层只交出一条归一化过的消息，形状见 QqIncoming；两边对不上的字段这里本来也不用。
        onGroupMessage: (message: unknown) => deliver(message as QqIncoming),
        onPrivateMessage: (message: unknown) => deliver(message as QqIncoming),
        // bot_status 是 SnowLuma 的自有扩展：账号掉线时让它显示成「QQ 账号离线」，别和「桥挂了」混在一起。
        onNotice: (type: string) => {
          if (type === 'bot_offline') stats.lastError = 'QQ 账号离线';
          if (type === 'bot_online') stats.lastError = null;
        },
      });
      outbox.start();
      if (config.supervise) supervisor.start();
      startBridge(config);
      disposers.push(forwardOwnTurns());
      // QQ 动作工具跟着她的世界走：新建、进话、组装提示词时都补挂一次（微信模块同一套时机）。
      if (deps.inWorld) {
        disposers.push(
          deps.ctx.on('agent/created', ({ agent }) => { attachTools(agent); return undefined; }),
          deps.ctx.on('agent/inbox/inserted', ({ agent }) => { attachTools(agent); }),
          reassembleOnChange(deps.ctx, attachTools),
        );
        for (const agent of deps.ctx.agents.list()) attachTools(agent);
      }
      client.start().catch((error: unknown) => {
        if (stopped) return;
        stats.lastError = errorText(error);
        deps.logger.warn('QQ 原生通道首次连接失败：', stats.lastError);
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const dispose of disposers.splice(0)) dispose();
      supervisor.stop();
      batches.clear();
      outbox.stop();
      home.stop();
      nativeBridge?.stop(); nativeBridge = undefined;
      for (const agent of [...toolAttachments.keys()]) detachTools(agent);
      toolAttachments.clear();
      pendingAcks.clear();
      void client?.stop();
      client = undefined;
      contexts.clear();
      seen.clear(); sentIds.clear();
      deferred.clear();
      sentTexts.clear();
    },
  };
}

export type QqNativeModule = ReturnType<typeof createQqNativeModule>;
