import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { channelOutgoingMessage } from 'dsh-world-core/internal/channelDelivery';
import { chatLabel, speakerIdentity, conversationKey, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { quotedText, type ChannelContextMessage, type ChannelReference } from '../shared/context.ts';
import { createBridge, OneBotApiError, OneBotDeliveryUnknownError, OneBotTimeoutError } from './onebot.ts';
import { createQqHome, MAX_QQ_REPLY_TIMEOUT_MS, MIN_QQ_REPLY_TIMEOUT_MS, QQ_REPLY_TIMEOUT_MS } from './home.ts';
import { admitQqImages, MAX_KEPT_IMAGES, type QqImageSegment } from './images.ts';
import { createBatcher } from './batch.ts';
import { createOutbox } from './outbox.ts';
import { isSilentReply, planReply, stripHostNoise, type QqPart } from './replies.ts';
import { quoteBelongsToConversation, type QqQuotedMessage } from './routing.ts';
import type { NativePatch } from '../qq/route.ts';
import { insideDir, reassembleOnChange, type InWorld } from 'dsh-world-core/internal/worldScope';
import { offerToolGroup, type ToolCatalog } from 'dsh-world-core/internal/toolCatalog';
import type { ElsewhereSource } from 'dsh-world-core/internal/elsewhere';
import { createQzoneWatch, type QzoneSnapshot } from './qzone.ts';
import { readJsonState, writeJsonState } from './jsonFile.ts';
import { createQqDirectory } from './directory.ts';
import { createQqPresence } from './presence.ts';
import { createQqTools, type QqHistoryRow } from './tools.ts';

export type { QqPart } from './replies.ts';

/** The largest single message we accept from QQ; anything longer is cut before it reaches her. */
const MAX_INCOMING = 2_000;
/** How many distinct messages we remember to drop repeats of. */
const SEEN_LIMIT = 500;
/** The pause between the messages one answer is split into. */
const SPLIT_PAUSE_MS = 600;
/** OneBot 串行发送在每次调用后的固定延时（onebot.ts 的 DEFAULT_SEND_DELAY_MS）。 */
const TRANSPORT_SEND_DELAY_MS = 500;
/**
 * 带图片/语音/视频/文件的那几段之间多等一会儿，降低连发被限频或吞图的概率。传输层自己已经串行等了
 * TRANSPORT_SEND_DELAY_MS，这里只补差额，「相邻两条媒体消息」实际仍是约 1.2 秒，不会叠成 1.7 秒。
 */
const MEDIA_SPLIT_PAUSE_MS = 1_200 - TRANSPORT_SEND_DELAY_MS;
/** 一条群文件只落一次盘：group_upload 通知和普通 file 消息段说的是同一次上传。 */
const GROUP_FILE_TTL_MS = 60_000;
/** How `segmentsToText` writes a voice clip and a quote; QQ ids can be negative. */
const VOICE_MARK = /\[语音(?: file=[^\]]*)?\]/;
const QUOTE_MARK = /\[引用消息 id=(-?\d+)\]/;
const QUOTE_ANY = /\[引用消息 id=-?\d+\]/g;
const FORWARD_MARK = /\[转发消息 id=([^\]]+)\]/;
const MAX_FORWARD_CHARS = 1_500;
/** How much of a quoted message she reads. */
const MAX_QUOTED = 300;
const RESTORE_OUTBOX_TTL_MS = 90_000;
/** OneBot `get_file` 交回的本机路径形状（Windows/Linux 各一种）。 */
const LOCAL_FILE_PATH = /^([a-zA-Z]:[\\/].+|\/.+)/;
const FILE_MARK = /\[文件\s*([^\]]+)\]/g;
/** 入站附件落盘大小上限（25 MB）；超限保留直链不落盘，避免拖死内存。 */
const MAX_INBOUND_FILE_BYTES = 25 * 1024 * 1024;
/** 入站附件下载超时（30 秒），避免慢链卡住整轮。 */
const INBOUND_FILE_TIMEOUT_MS = 30_000;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** The file an image, voice, video or file part carries out of this computer; web/base64 addresses leave nothing behind. */
function carriedFile(part: QqPart): string | undefined {
  const path = part.type === 'file' ? part.path : (part.type === 'record' || part.type === 'video' || part.type === 'image') ? part.file : undefined;
  return path === undefined || /^(?:https?|base64):/i.test(path) ? undefined : path;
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
/** 一条消息里有没有图片/语音/视频/文件：有的那几条之间要隔久一点，连发容易被吞。 */
const hasMediaPart = (parts: string | QqPart[]): boolean => Array.isArray(parts)
  && parts.some(part => part.type === 'image' || part.type === 'record' || part.type === 'video' || part.type === 'file');
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Truncates incoming QQ text by Unicode code points, leaving an explicit remainder count when cut. */
export function truncateIncoming(raw: string, limit = MAX_INCOMING): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const chars = Array.from(trimmed);
  if (chars.length <= limit) return trimmed;
  const note = (omitted: number) => `…（后面还有 ${omitted} 字没显示）`;
  const kept = limit - note(chars.length).length;
  if (kept <= 0) return chars.slice(0, limit).join('');
  return chars.slice(0, kept).join('') + note(chars.length - kept);
}

function safeInboundFileName(rawName: string, messageId: string): string {
  const leaf = rawName.replace(/\\/g, '/').split('/').pop() ?? '';
  let cleaned = leaf
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const fallbackBase = () => {
    const safeId = messageId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    return `file-${safeId || Date.now()}`;
  };
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallbackBase();
  if (WINDOWS_RESERVED_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  const ext = extname(cleaned);
  const safeExt = ext.length <= 20 ? ext : '';
  const stem = safeExt ? cleaned.slice(0, -safeExt.length) : cleaned;
  const trimmedStem = Array.from(stem).slice(0, 120).join('').replace(/[\s.]+$/g, '');
  if (!trimmedStem) return `${fallbackBase()}${safeExt}`;
  return `${trimmedStem}${safeExt}`;
}

/**
 * What we actually read off an incoming message.
 *
 * The transport (`onebot.ts`) hands over its own normalized shape; this is the part of it the
 * module depends on, written out here so the wiring does not lean on that file's type names.
 */
interface QqIncoming {
  /** A notice, not a platform message that can be quoted. */
  notice?: true;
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
  /** 单轮回复等待超时（毫秒，1–60 分钟，默认 10 分钟）。 */
  replyTimeoutMs?: number;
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
  /** 群里主人（显式配置的 ownerQQ）说话时不用 @ 也必接。默认关。 */
  ownerAlwaysReply?: boolean;
  /** 回复按句末标点拆成多条短消息发（屏蔽代码块与 URL，短句合并，上限 12 条）。默认关。 */
  splitSentences?: boolean;
  /** 白名单号码的备注，只影响面板显示，不参与任何判定。 */
  aliases: Readonly<Record<string, string>>;
  /** Who shares her home session: `owner` keeps it for the owner's private chat, `none` gives every
   *  conversation its own, empty follows whatever the bridge's own setting says. */
  bindHomeSession: 'owner' | 'all' | 'none' | '';
  /** OneBot 客户端本地启动路径（可选，供控制台按钮拉起）。 */
  clientPath?: string;
  /** OneBot 客户端 WebUI 地址（可选，供控制台一键打开）。 */
  webuiUrl?: string;
}

export interface QqNativeStatus {
  qzoneWatch: boolean;
  qzoneStatus: string;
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
  /** 群里主人（ownerQQ）说话时不用 @ 也必接。 */
  ownerAlwaysReply: boolean;
  /** 回复按句末标点拆成多条短消息发。 */
  splitSentences: boolean;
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
  /** 上一次放弃是因为什么：ttl 等太久，stop 通道关掉，cancelled 开关变化取消。 */
  lastDroppedReason: 'ttl' | 'stop' | 'cancelled' | null;
  /** 发不出去、在队里等重试的条数。 */
  outbox: number;
  /** 到了通道、但不在白名单里被挡下的条数。 */
  blocked: number;
  /** 最近一次被白名单挡下的时刻。 */
  lastBlockedAt: string | null;
  /** 没有开启对话、也尚未查阅的 QQ 消息总数。 */
  unanswered: number;
  /** 最近被白名单拦下的账号/群明细（最多 15 条，供面板一键放行）。 */
  recentBlocked: Array<{ kind: 'group' | 'private'; id: string; name: string; at: string }>;
  ownerQQ: string;
  hasAccessToken: boolean;
  clientPath: string;
  webuiUrl: string;
  clientRunning: boolean;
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
  /** 单轮回复等待超时（毫秒）。 */
  replyTimeoutMs: number;
}

/** 传输层交给通道的那几件（默认是 onebot.js 的 createBridge，测试可以换掉）。 */
export interface QqTransport {
  qzoneSnapshot?(active: () => boolean): Promise<QzoneSnapshot>;
  start(): Promise<void>;
  stop(): Promise<void>;
  getState(): string;
  sendGroup(groupId: string, parts: string | QqPart[]): Promise<{ messageId: string }>;
  sendPrivate(userId: string, parts: string | QqPart[]): Promise<{ messageId: string }>;
  getImage?(file: string): Promise<string>;
  /** 取一条消息的原文和是谁发的（引用用）；测试替身可以不实现，取不到就写明取不到。 */
  getMessage?(messageId: string): Promise<QqQuotedMessage>;
  /** 语音转写（QQ 侧识别）；测试替身可以不实现，转不出就标「未识别」。 */
  getRecordText?(messageId: string): Promise<string>;
  /** 发账号收藏表情（不是消息段，单发一条）；测试替身可以不实现。 */
  sendCustomFace?(emojiId: string, target: { groupId?: string; userId?: string }): Promise<{ messageId: string }>;
  /** 发一条 QQ 空间说说；测试替身可以不实现。 */
  publishQzone?(content: string): Promise<{ tid: string }>;
  /** 展开合并转发消息；测试替身可以不实现。 */
  getForwardMsg?(id: string): Promise<Array<{ name: string; userId: string; text: string }>>;
  /** 发送合并转发；测试替身可以不实现。 */
  sendGroupForward?(groupId: string, nodes: Array<{ userId?: string; nickname?: string; content: unknown }>): Promise<{ messageId: string }>;
  /** 取收到的文件本机路径或链接；测试替身可以不实现。 */
  getFile?(fileId: string): Promise<string>;
  /** 取群文件链接；`busid` 是群文件所属的文件夹（OneBot v11 的 `get_group_file_url` 认这个参数）。 */
  getGroupFileUrl?(groupId: string, fileId: string, busid?: number | string): Promise<string>;
  /** 取私聊离线文件链接；`fileHash` 是 QQ 侧给的 `file_hash`，有的实现认它。 */
  getPrivateFileUrl?(userId: string, fileId: string, fileHash?: string): Promise<string>;
  getLoginInfo?(): Promise<{ userId: string; nickname: string }>;
  /** 获取群资料（群名）；测试替身可以不实现。 */
  getGroupInfo?(groupId: string): Promise<{ name: string }>;
  /** 获取群成员资料（群名片/昵称）；测试替身可以不实现。 */
  getGroupMemberInfo?(groupId: string, userId: string): Promise<{ card: string; nickname: string }>;
  /** 拉取群历史消息；测试替身可以不实现。 */
  getGroupHistory?(groupId: string, count?: number, messageSeq?: string): Promise<QqHistoryRow[]>;
  /** 发送戳一戳；测试替身可以不实现。 */
  sendPoke?(target: { groupId?: string; userId: string }): Promise<void>;
  /** 撤回一条消息；测试替身可以不实现。 */
  deleteMessage?(messageId: string): Promise<void>;
  /** 给一条消息贴表情回应；测试替身可以不实现。 */
  setMsgEmojiLike?(messageId: string, emojiId: string): Promise<void>;
  /** 拉取群成员名册；测试替身可以不实现。 */
  getGroupMemberList?(groupId: string): Promise<Array<{ userId: string; nickname: string; card: string; role: string }>>;
}

/** createBridge 认的那几个选项，通道只用到这几个。 */
export interface QqTransportOptions {
  wsUrl: string;
  accessToken?: string;
  log(level: string, message: string): void;
  onGroupMessage?(message: unknown): void;
  onPrivateMessage?(message: unknown): void;
  onNotice?(type: string, notice?: unknown): void;
  onRequest?(request: unknown): void;
}

/** One message to send, kept as it was so a retry sends exactly the same. */
type DeliverySource = 'reply' | 'own' | 'tool';
interface DeliveryTarget { kind: 'group' | 'private'; target: string; source?: DeliverySource }
interface Outgoing extends DeliveryTarget { parts: string | QqPart[] }
/** What one conversation said while its words were gathering. */
interface Gathered {
  text: string;
  identity: SpeakerIdentity;
  who: string;
  images: QqImageSegment[];
  messageId: string;
  quoteId?: string;
  quoted?: true;
  sentAt?: number;
  files?: Array<{ name: string; fileId: string; data?: Record<string, unknown> }>;
  segments?: Array<{ type?: string; data?: Record<string, unknown> }>;
}

/**
 * QQ as another way into the same home, without a bridge process in between.
 *
 * One OneBot connection in, the same `home` the WeChat channel uses in the middle, and a reply sent
 * back out. There is no separate session store: a conversation's identity key is the whole mapping,
 * so a group keeps talking to the same conversation she already has for it.
 */
export function createQqNativeModule(deps: {
  ctx: Context;
  toolCatalog?: ToolCatalog;
  worldId?: string;
  /** Her world's zone, for the times she reads in a group's earlier messages. */
  timeZone?: string;
  home(identity: SpeakerIdentity): Promise<Agent>;
  inWorld?: InWorld;
  /** Whether the session is her home now: what she says there on her own goes to the owner too. */
  isHome?(sessionId: string): boolean;
  wakeForQzone?(): Promise<boolean>;
  /** Conversation bound to the current session, used to omit its own QQ news. */
  sessionKey?(sessionId: string): string | undefined;
  partnerMessage?(identity: SpeakerIdentity, text: string, sentAt: number): void;
  partnerSent?(text: string, sentAt: number, proactive: boolean): void;
  config(): QqNativeConfig;
  /** 她的房间：语音、视频、文件只从这里发。不给就一个都不发。 */
  roomDir?: string;
  /** 面板拨的开关存这儿；不给就只在内存里活到下一次重载。 */
  stateFile?: string;
  logger: { info(...args: unknown[]): void; warn(...args: unknown[]): void; error(...args: unknown[]): void };
  /** 传输层；不给就用默认实现（onebot.js 那条线）。测试靠它把合成事件灌进来。 */
  transport?(options: QqTransportOptions): QqTransport;
  /** 入站附件下载上限与超时；默认 25MB / 30 秒，测试可覆写。 */
  inboundFileLimits?: { maxBytes?: number; timeoutMs?: number };
}) {
  const directory = createQqDirectory({
    getGroupInfo: id => client?.getGroupInfo ? client.getGroupInfo(id) : Promise.reject(new Error('unsupported')),
    getGroupMemberInfo: (gid, uid) => client?.getGroupMemberInfo ? client.getGroupMemberInfo(gid, uid) : Promise.reject(new Error('unsupported')),
  });
  const presence = createQqPresence();
  let lastSelfId = '';
  let lastGroupInput = -Infinity;
  const attached = new Map<Agent, () => void>();
  const inside = (agent: Agent) => !deps.inWorld || deps.inWorld(agent.session);
  const home = createQqHome({
    ctx: deps.ctx,
    worldId: deps.worldId,
    home: async identity => { const agent = await deps.home(identity); attach(agent); return agent; },
    inWorld: deps.inWorld,
    timeZone: deps.timeZone,
    replyTimeoutMs: () => settings().replyTimeoutMs ?? QQ_REPLY_TIMEOUT_MS,
    logger: deps.logger,
  });
  const seen = recentIds(SEEN_LIMIT);
  // 她说出去的消息 id。有人引用她的话，引用的就是这个 id。
  const sentIds = recentIds(SEEN_LIMIT);
  const contextsFile = deps.stateFile ? join(dirname(deps.stateFile), 'qq-native-contexts.json') : undefined;
  const contexts = new Map<string, ChannelContextMessage[]>();
  if (contextsFile && existsSync(contextsFile)) {
    try {
      const saved = JSON.parse(readFileSync(contextsFile, 'utf8'));
      if (Array.isArray(saved)) {
        for (const row of saved) {
          if (Array.isArray(row) && typeof row[0] === 'string' && Array.isArray(row[1])) {
            contexts.set(row[0], row[1] as ChannelContextMessage[]);
          }
        }
      }
    } catch { /* ignore corrupt contexts cache */ }
  }
  let contextsSaveTimer: ReturnType<typeof setTimeout> | undefined;
  function writeContextsNow(): void {
    if (contextsSaveTimer) { clearTimeout(contextsSaveTimer); contextsSaveTimer = undefined; }
    if (!contextsFile) return;
    try { writeJsonState(contextsFile, [...contexts.entries()]); } catch { /* best-effort */ }
  }
  function scheduleContextsSave(): void {
    if (!contextsFile || contextsSaveTimer) return;
    contextsSaveTimer = setTimeout(() => { contextsSaveTimer = undefined; writeContextsNow(); }, 500);
    contextsSaveTimer.unref?.();
  }
  const answering = new Set<string>();
  /** 上一个会话正在回话时又到的几句，等那一轮结束再排（不能并进正在跑的那轮，也不能丢）。 */
  const deferred = new Map<string, Gathered[]>();
  const recentBlocked: Array<{ kind: 'group' | 'private'; id: string; name: string; at: string }> = [];
  let client: QqTransport | undefined;
  let started = false;
  let stopped = false;
  /** 每次 `say` 一个号，只用来把同一条回复的几段日志串起来。 */
  let deliverySeq = 0;
  const disposers: (() => void)[] = [];

  function resolveIncomingFile(given: string): string {
    if (!deps.roomDir) throw new Error('当前世界没有配置附件目录');
    const trimmed = given.trim();
    const abs = resolve(trimmed);
    const incomingDir = resolve(deps.roomDir, 'qq收到的文件');
    const isBareName = !/[\\/]/.test(trimmed) && !trimmed.includes('..');
    const isIncomingRel = /^qq收到的文件[\\/][^\\/]+$/.test(trimmed) && !trimmed.includes('..');
    const target = isAbsolute(trimmed) ? abs : isBareName ? resolve(incomingDir, trimmed) : isIncomingRel ? resolve(deps.roomDir, trimmed) : undefined;
    if (target && insideDir(incomingDir, target) && target !== incomingDir) {
      const room = realpathSync(deps.roomDir);
      const directory = realpathSync(incomingDir);
      const file = realpathSync(target);
      if (insideDir(room, directory) && insideDir(directory, file) && file !== directory) return file;
    }
    throw new Error('路径要用收到的附件行里「已存到」的本机路径，或只给文件名');
  }

  function contextFor(kind: 'group' | 'private', id: string): ChannelContextMessage[] {
    for (const list of contexts.values()) {
      const sample = list[0]?.identity;
      if (sample && sample.conversationType === kind && sample.conversationId === id) return list;
    }
    return [];
  }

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
    const tools = createQqTools({
      timeZone: deps.timeZone,
      isStopped: () => stopped,
      chats: () => {
        const c = settings();
        return { allowPrivate: c.allowPrivate, allowGroups: c.allowGroups, ownerQQ: c.ownerQQ, aliases: c.aliases, groupTrigger: c.groupTrigger, groupTriggers: c.groupTriggers };
      },
      unreadCount: (kind, id) => presence.unreadCount(kind, id),
      markRead: (kind, id) => presence.markRead(kind, id),
      getGroupHistory: async (groupId, count, beforeSeq) => {
        if (!client?.getGroupHistory) throw new Error('当前传输层不支持拉取群历史');
        return client.getGroupHistory(groupId, count, beforeSeq);
      },
      getContext: contextFor,
      sendMessage: async (kind, targetId, text) => {
        if (!await say(kind, targetId, text, 'tool')) return false;
        const c = settings();
        const at = Date.now();
        if (kind === 'private' && targetId === c.ownerQQ) deps.partnerSent?.(text, at, true);
        const name = c.aliases?.[targetId] || (kind === 'group' ? `群 ${targetId}` : targetId);
        presence.markRead(kind, targetId, { name, speaker: '我自己', at, self: true });
        return true;
      },
      recordOutgoing: (kind, targetId, text, confirmed, context) => {
        if (!context?.deferContext) return;
        const c = settings();
        const accountId = lastSelfId || '0';
        const conversationName = c.aliases?.[targetId] || (kind === 'group' ? `群 ${targetId}` : undefined);
        const identity = speakerIdentity({
          channel: 'qq', accountId, conversationType: kind, conversationId: targetId,
          speakerId: `qq:${accountId}`, ...(conversationName ? { conversationName } : {}),
        });
        const delivery = confirmed
          ? { status: 'sent' as const, confirmed: 1, total: 1 }
          : { status: 'uncertain' as const, confirmed: 0, total: 1 };
        const target = chatLabel('qq', kind, conversationName ?? targetId);
        context.deferContext(channelOutgoingMessage({
          worldId: deps.worldId,
          identity,
          messages: [{ type: 'text', text }],
          delivery,
          note: confirmed ? `（已发往${target}。）` : `（发往${target}的结果尚未确认，请勿盲目重发。）`,
        }));
      },
      sendPoke: target => {
        if (!client?.sendPoke) throw new Error('当前传输层不支持戳一戳');
        return client.sendPoke(target);
      },
      publishQzone: content => {
        if (!client?.publishQzone) throw new Error('当前传输层不支持发 QQ 空间说说');
        return client.publishQzone(content);
      },
      deleteMessage: messageId => {
        if (!client || client.getState() !== 'online' || !client.deleteMessage) throw new Error('QQ 通道未连上或不支持撤回消息');
        return client.deleteMessage(messageId);
      },
      setMsgEmojiLike: (messageId, emojiId) => {
        if (!client || client.getState() !== 'online' || !client.setMsgEmojiLike) throw new Error('QQ 通道未连上或不支持贴表情回应');
        return client.setMsgEmojiLike(messageId, emojiId);
      },
      getGroupMemberList: async groupId => {
        if (!client || client.getState() !== 'online' || !client.getGroupMemberList) throw new Error('QQ 通道未连上或不支持拉取群成员名册');
        return client.getGroupMemberList(groupId);
      },
      resolveIncomingFile,
      activeReplyTarget: () => home.replyTarget(agent),
    });
    attached.set(agent, offerToolGroup(deps.toolCatalog, agent, 'qq', tools, () => !stopped && inside(agent), () => detach(agent)));
    return true;
  }

  disposers.push(
    deps.ctx.on('agent/disposed', ({ agent }) => { attached.delete(agent); }),
    ...(deps.inWorld ? [
      deps.ctx.on('agent/created', ({ agent }) => { attach(agent); return undefined; }),
      deps.ctx.on('agent/inbox/inserted', ({ agent }) => { attach(agent); }),
      reassembleOnChange(deps.ctx, attach),
    ] : []),
  );
  // 面板要的那几个数自己记：传输层只交出一个 getState()，不带计数。
  const stats: {
    sent: number; failed: number; rejected: number; dropped: number; blocked: number;
    lastEventAt: string | null; lastBlockedAt: string | null; lastError: string | null;
    lastDroppedReason: 'ttl' | 'stop' | 'cancelled' | null;
  } = {
    sent: 0, failed: 0, rejected: 0, dropped: 0, blocked: 0,
    lastEventAt: null, lastBlockedAt: null, lastError: null, lastDroppedReason: null,
  };

  /**
   * 同一次上传的两种事件共享一次落盘。后到的事件可能补齐 busid 或直链；
   * 若正在跑的旧查询失败，先用补齐后的数据重试，再把结果交给两个事件。
   */
  type GroupFileResult = { note: string; obtained: boolean };
  type GroupFileLookup = { busid?: string | number; inlineUrl: string };
  type PendingGroupFile = { lookup: GroupFileLookup; pending: Promise<GroupFileResult> };
  const groupFiles = new Map<string, { at: number; note: string }>();
  const pendingGroupFiles = new Map<string, PendingGroupFile>();
  const groupFileKey = (groupId: string, fileId: string): string => groupId && fileId ? `${groupId}\u0000${fileId}` : '';
  function pruneGroupFiles(now: number): void {
    for (const [key, entry] of groupFiles) if (now - entry.at > GROUP_FILE_TTL_MS) groupFiles.delete(key);
    // 缓存只留最近 200 份成功结果；不淘汰仍在取的文件，避免并发重复下载。
    while (groupFiles.size > 200) groupFiles.delete(groupFiles.keys().next().value!);
  }
  function groupFileNote(groupId: string, fileId: string, lookup: GroupFileLookup, load: (lookup: GroupFileLookup) => Promise<GroupFileResult>): Promise<string> {
    const key = groupFileKey(groupId, fileId);
    if (!key) return load(lookup).then(result => result.note);
    const now = Date.now();
    pruneGroupFiles(now);
    const done = groupFiles.get(key);
    if (done) return Promise.resolve(done.note);
    const active = pendingGroupFiles.get(key);
    if (active) {
      const busid = active.lookup.busid ?? lookup.busid;
      const inlineUrl = active.lookup.inlineUrl || lookup.inlineUrl;
      if (busid !== active.lookup.busid || inlineUrl !== active.lookup.inlineUrl) active.lookup = { busid, inlineUrl };
      return active.pending.then(result => result.note);
    }
    const entry: PendingGroupFile = {
      lookup,
      pending: Promise.resolve().then(async () => {
        try {
          let attempted: GroupFileLookup, result: GroupFileResult;
          do {
            attempted = entry.lookup;
            result = await load(attempted);
          } while (!result.obtained && attempted !== entry.lookup);
          if (result.obtained) groupFiles.set(key, { at: Date.now(), note: result.note });
          return result;
        } finally { pendingGroupFiles.delete(key); }
      }),
    };
    pendingGroupFiles.set(key, entry);
    return entry.pending.then(result => result.note);
  }

  // 拨过的开关写在 stateFile 里，重载不丢；配置里那个是出厂默认。
  type Overrides = {
    qzoneWatch?: boolean;
    autoReply?: boolean; bridge?: { port?: number }; mutedUntil?: string | null;
    allowPrivate?: string[]; allowGroups?: string[]; batchQuietMs?: number; replyTimeoutMs?: number;
    groupTrigger?: 'mention' | 'all'; groupTriggers?: Record<string, 'mention' | 'all'>;
    groupKeywords?: string[]; forwardOwn?: boolean; ownerAlwaysReply?: boolean; splitSentences?: boolean; aliases?: Record<string, string>;
    wsUrl?: string; accessToken?: string; ownerQQ?: string; clientPath?: string; webuiUrl?: string;
  };
  let overridesReadOnly = false;
  const overrides = ((): Overrides => {
    if (!deps.stateFile) return {};
    const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
    const loaded = readJsonState(deps.stateFile, (value): value is Overrides => {
      if (!record(value)) return false;
      const { mutedUntil, batchQuietMs, replyTimeoutMs, groupTrigger, groupTriggers, aliases, bridge } = value;
      const validTrigger = (trigger: unknown) => trigger === 'mention' || trigger === 'all';
      return ['autoReply', 'qzoneWatch', 'forwardOwn', 'ownerAlwaysReply', 'splitSentences'].every(key => value[key] === undefined || typeof value[key] === 'boolean')
        && ['wsUrl', 'accessToken', 'ownerQQ', 'clientPath', 'webuiUrl'].every(key => value[key] === undefined || typeof value[key] === 'string')
        && ['allowPrivate', 'allowGroups', 'groupKeywords'].every(key => value[key] === undefined || (Array.isArray(value[key]) && value[key].every(item => typeof item === 'string')))
        && (mutedUntil == null || typeof mutedUntil === 'string')
        && (batchQuietMs === undefined || Number.isFinite(batchQuietMs))
        && (replyTimeoutMs === undefined || (typeof replyTimeoutMs === 'number' && Number.isInteger(replyTimeoutMs) && replyTimeoutMs >= MIN_QQ_REPLY_TIMEOUT_MS && replyTimeoutMs <= MAX_QQ_REPLY_TIMEOUT_MS))
        && (groupTrigger === undefined || validTrigger(groupTrigger))
        && (groupTriggers === undefined || (record(groupTriggers) && Object.values(groupTriggers).every(validTrigger)))
        && (aliases === undefined || (record(aliases) && Object.values(aliases).every(alias => typeof alias === 'string')))
        && (bridge === undefined || (record(bridge) && (bridge.port === undefined || Number.isInteger(bridge.port))));
    });
    if (!loaded.ok) {
      overridesReadOnly = true;
      deps.logger.warn(`QQ 原生通道：状态覆盖文件损坏，已降级只读并保留原文件（${deps.stateFile}）：${loaded.error}`);
      return {};
    }
    return loaded.found ? loaded.data : {};
  })();
  function writeOverrides(): void {
    const file = deps.stateFile;
    if (!file || overridesReadOnly) return;
    try { writeJsonState(file, overrides, true); } catch (error) { deps.logger.warn('QQ 原生通道：开关没存下来', error); }
  }
  type QqCfcProofRecord = {
    transportId: string;
    target: string;
    selfId?: string;
    messageId?: string;
    bodyDigest?: string;
    ts: string;
    status: 'sent' | 'failed' | 'unknown';
  };
  const cfcProofFile = deps.stateFile ? join(dirname(deps.stateFile), 'qq-cfc-proofs.json') : undefined;
  const cfcProofs = new Map<string, QqCfcProofRecord>();
  if (cfcProofFile) {
    const loaded = readJsonState(cfcProofFile, (value): value is QqCfcProofRecord[] =>
      Array.isArray(value) && value.every(item => !!item && typeof item === 'object'
        && typeof (item as Record<string, unknown>).transportId === 'string'
        && typeof (item as Record<string, unknown>).target === 'string'
        && ['sent', 'failed', 'unknown'].includes(String((item as Record<string, unknown>).status))));
    if (loaded.ok && loaded.found) {
      for (const item of loaded.data.slice(-256)) cfcProofs.set(item.transportId, item);
    }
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
      ...(overrides.replyTimeoutMs === undefined ? {} : { replyTimeoutMs: overrides.replyTimeoutMs }),
      ...(overrides.groupTriggers === undefined ? {} : { groupTriggers: overrides.groupTriggers }),
      ...(overrides.groupKeywords === undefined ? {} : { groupKeywords: overrides.groupKeywords }),
      ...(overrides.forwardOwn === undefined ? {} : { forwardOwn: overrides.forwardOwn }),
      ownerAlwaysReply: overrides.ownerAlwaysReply ?? base.ownerAlwaysReply ?? false,
      splitSentences: overrides.splitSentences ?? base.splitSentences ?? false,
      ...(overrides.aliases === undefined ? {} : { aliases: overrides.aliases }),
      ...(overrides.wsUrl === undefined ? {} : { wsUrl: overrides.wsUrl }),
      ...(overrides.accessToken === undefined ? {} : { accessToken: overrides.accessToken }),
      ...(overrides.ownerQQ === undefined ? {} : { ownerQQ: overrides.ownerQQ }),
      ...(overrides.groupTrigger === undefined ? {} : { groupTrigger: overrides.groupTrigger }),
      clientPath: overrides.clientPath ?? base.clientPath ?? '',
      webuiUrl: overrides.webuiUrl ?? base.webuiUrl ?? '',
    };
  };
  const mutedUntil = (config: QqNativeConfig): string | null => {
    const until = config.mutedUntil.trim();
    return until && Date.now() < Date.parse(until) ? until : null;
  };

  const qzone = createQzoneWatch({
    online() {
      const config = settings();
      return !stopped && !!overrides.qzoneWatch && config.enabled && !mutedUntil(config) && client?.getState() === 'online';
    },
    async read(active) {
      if (!client?.qzoneSnapshot) throw new OneBotApiError({ status: 'failed', retcode: 1404 });
      return client.qzoneSnapshot(active);
    },
    wake: async () => await deps.wakeForQzone?.() ?? false,
    warn: message => deps.logger.warn(message),
  });

  async function sendNow({ kind, target, parts }: Outgoing): Promise<string> {
    if (!client) throw new Error('QQ 通道没连上');
    const sent = await (kind === 'group' ? client.sendGroup(target, parts) : client.sendPrivate(target, parts));
    const messageId = sent?.messageId ? String(sent.messageId) : '';
    if (messageId) sentIds.add(messageId);
    stats.sent += 1;
    return messageId;
  }

  const ownRecipient = (config: QqNativeConfig) => config.ownerQQ || config.allowPrivate[0];

  function canDeliver({ kind, target, source }: DeliveryTarget): boolean {
    const config = settings();
    if (stopped || !config.enabled || mutedUntil(config)) return false;
    if (source === 'own') return config.forwardOwn && kind === 'private' && ownRecipient(config) === target;
    const allowed = kind === 'group' ? config.allowGroups : config.allowPrivate;
    return allowed.includes(target) && (source === 'tool' || config.autoReply);
  }

  // 放弃一条不是「发失败」：前者是话已经生成、只是没递出去，后者是这一轮本身没跑成。
  // 混在一个数里，面板上只看到失败往上走，分不清是排队排爆了还是模型炸了。
  const outbox = createOutbox<Outgoing>({
    send: sendNow,
    // A timeout or a closed socket awaiting an acknowledgement can mean the message already went out.
    retryable: error => !(error instanceof OneBotTimeoutError || error instanceof OneBotDeliveryUnknownError || error instanceof OneBotApiError),
    ...(deps.stateFile ? { file: join(dirname(deps.stateFile), 'qq-native-outbox.json') } : {}),
    restoreTtlMs: RESTORE_OUTBOX_TTL_MS,
    stillAllowed: canDeliver,
    onPersistError: error => {
      stats.lastError = `QQ 待发队列落盘失败，暂不重发（避免重复发送）：${errorText(error)}`;
      deps.logger.warn(stats.lastError);
    },
    dropped: (_item, reason, error) => {
      if (reason === 'error') {
        stats.failed += 1;
        stats.lastError = error ? errorText(error) : 'QQ 发送超时或接口报错';
        deps.logger.warn(`QQ 发送未重试（避免重复或无效重发）：${stats.lastError}`);
        return;
      }
      stats.dropped += 1;
      stats.lastDroppedReason = reason === 'stop' ? 'stop' : reason === 'cancelled' ? 'cancelled' : 'ttl';
      stats.lastError = reason === 'stop'
        ? 'QQ 通道关掉时还有话没发出去'
        : reason === 'cancelled'
          ? '等待重发期间白名单、静默或回复开关已变化，已取消发送'
          : '排在队里太久，放弃了';
    },
  });

  /** Sends one of her answers: its paragraphs a pause apart (queued if they fail), then stickers, posts and forwards. */
  async function say(kind: 'group' | 'private', target: string, text: string, source: DeliverySource, quoteId = ''): Promise<boolean> {
    const destination = { kind, target, source };
    const config = settings();
    const plan = planReply(text, { splitSentences: Boolean(config.splitSentences) });
    let confirmed = true;
    let attempted = false;
    // [[quote]] 到这一步才知道要引用哪一条：她回的是这一批里最后那句。空 id 的 reply 段在这里补上，
    // 那一轮没有来源消息（比如她自己开口）就把这个段去掉，不发一张只有引用的空消息。
    const quote = String(quoteId ?? '').trim();
    const resolveQuotes = (parts: QqPart[]): QqPart[] => parts.flatMap(part =>
      part.type !== 'reply' || part.id
        ? [part]
        : quote ? [{ type: 'reply' as const, id: quote }] : [],
    );
    const messages = plan.messages
      .map(m => (Array.isArray(m) ? resolveQuotes(m.map(p => ({ ...p }))) : m))
      .filter(m => typeof m === 'string' || m.length > 0);
    const replacePlaceholder = (needle: string, replacement: string): boolean => {
      for (let i = 0; i < messages.length; i++) {
        const m = messages[i]!;
        if (typeof m === 'string') {
          if (m.includes(needle)) {
            messages[i] = m.replace(needle, () => replacement);
            return true;
          }
        } else {
          for (const part of m) {
            if (part.type === 'text' && part.text.includes(needle)) {
              part.text = part.text.replace(needle, () => replacement);
              return true;
            }
          }
        }
      }
      return false;
    };
    const activeForwards: Array<{ group: string; content: string }> = [];
    const allowGroups = settings().allowGroups;
    for (const forward of plan.forwards) {
      if (kind === 'private' && !forward.groupId) {
        deps.logger.warn('QQ 私聊合并转发未指定群号，退回按普通文本发送');
        if (!replacePlaceholder('（以下内容已合并转发）', forward.content)) messages.push(forward.content);
        continue;
      }
      const group = forward.groupId || target;
      if (!allowGroups.includes(group)) {
        confirmed = false;
        deps.logger.warn(`QQ 合并转发被拒绝：群 ${group} 不在白名单`);
        replacePlaceholder(
          forward.groupId ? `（以下内容已合并转发到群 ${forward.groupId}）` : '（以下内容已合并转发）',
          `（未能合并转发：群 ${group} 不在白名单）`,
        );
        continue;
      }
      activeForwards.push({ group, content: forward.content });
    }
    for (const forward of activeForwards) {
      if (!canDeliver(destination)) { confirmed = false; break; }
      attempted = true;
      try {
        if (!settings().allowGroups.includes(forward.group)) throw new Error(`群 ${forward.group} 已移出白名单`);
        if (!client?.sendGroupForward) throw new Error('当前传输层不支持合并转发');
        const result = await client.sendGroupForward(forward.group, [{ content: forward.content }]);
        if (result.messageId) sentIds.add(String(result.messageId));
      } catch (error) {
        confirmed = false;
        const note = '（合并转发的结果未确认）';
        replacePlaceholder(`（以下内容已合并转发到群 ${forward.group}）`, note) || replacePlaceholder('（以下内容已合并转发）', note);
        deps.logger.warn(`QQ 合并转发没能确认：${errorText(error)}`);
      }
    }
    const deliveryId = `dlv-${++deliverySeq}`;
    const deliveredIds: string[] = [];
    let queuedCount = 0;
    let failedCount = 0;
    let prevHasMedia = false;
    for (const [index, planned] of messages.entries()) {
      const { parts, refused } = roomFilesOnly(planned, deps.roomDir);
      if (refused.length) {
        confirmed = false;
        failedCount += 1;
        stats.lastError = `只能发她房间里的文件，这些没发：${refused.join('、')}`;
        deps.logger.warn(`QQ ${stats.lastError}`);
      }
      if (!parts.length) continue;
      attempted = true;
      const currentHasMedia = hasMediaPart(parts);
      if (index) await pause((prevHasMedia || currentHasMedia) ? MEDIA_SPLIT_PAUSE_MS : SPLIT_PAUSE_MS);
      prevHasMedia = currentHasMedia;
      const queuedBefore = outbox.size;
      // 这一条的结果只认这一次调用：排队重发、她的主动发言都会另起一次发送，不能再拿一个共享变量对账。
      let messageId = '';
      if (await outbox.send({ ...destination, parts }, result => { messageId = String(result ?? ''); })) {
        deliveredIds.push(messageId || '(接口没给 messageId)');
      } else {
        confirmed = false;
        if (outbox.size > queuedBefore) {
          queuedCount += 1;
          deps.logger.warn(`QQ 这条没发出去，先排队（${outbox.size} 条待发）`);
        } else {
          failedCount += 1;
        }
      }
    }
    if (messages.length > 1 || !confirmed || messages.some(hasMediaPart)) {
      if (confirmed) {
        // OneBot 说成功只代表接口收下了、QQ 侧已投递，不代表对方已经读到。
        deps.logger.info(`QQ 出站 [${deliveryId}] ${kind}:${target} 共 ${messages.length} 段，接口均已确认（messageIds=[${deliveredIds.join(', ')}]）`);
      } else if (attempted) {
        deps.logger.warn(`QQ 出站未完全确认 [${deliveryId}] ${kind}:${target} 接口确认 ${deliveredIds.length}/${messages.length} 段（排队 ${queuedCount}，失败或跳过 ${failedCount}，lastError=${stats.lastError ?? '无'}）`);
      }
    }
    for (const sticker of plan.stickers) {
      if (!canDeliver(destination)) { confirmed = false; break; }
      attempted = true;
      try {
        if (!client?.sendCustomFace) throw new Error('当前传输层不支持发送收藏表情');
        await client.sendCustomFace(sticker, kind === 'group' ? { groupId: target } : { userId: target });
      } catch (error) { confirmed = false; deps.logger.warn(`QQ 收藏表情没发出去：${errorText(error)}`); }
    }
    for (const content of plan.qzone) {
      if (!canDeliver(destination)) { confirmed = false; break; }
      attempted = true;
      try {
        if (!client?.publishQzone) throw new Error('当前传输层不支持发布说说');
        await client.publishQzone(content);
      } catch (error) { confirmed = false; deps.logger.warn(`QQ 空间那条没发出去：${errorText(error)}`); }
    }
    return attempted && confirmed;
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
    const owner = config.ownerQQ.trim();
    if (config.ownerAlwaysReply && owner && String(message.userId ?? '') === owner) return true;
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
    scheduleContextsSave();
  }

  // Close messages of one conversation are asked together; each keeps who said it (a group has several voices).
  const batches = createBatcher<Gathered>({ quietMs: () => settings().batchQuietMs, sentAt: item => item.sentAt, flush: (key, items) => { void answer(key, items); } });

  function deliver(message: QqIncoming) {
    if (stopped) return;
    const config = settings();
    if (!config.enabled) return;
    const messageId = message.messageId;
    const selfId = message.selfId;
    if (selfId) lastSelfId = selfId;
    const userId = message.userId;
    // Her own words come back through the same socket; answering them would be talking to herself.
    if (!userId || userId === selfId) return;
    const text = truncateIncoming(message.text);
    if (!text) return;
    // 去重：有 id 就按 id，没 id 就按「谁、什么时候、说了什么」拼一个指纹。原来只认 id，
    // 没 id 的事件整段跳过去重，同一条会被处理两遍，她会连着答两次。
    if (!seen.add(messageId ? `id:${messageId}` : `fp:${userId}|${message.time ?? 0}|${text}`)) return;
    const isGroup = message.kind === 'group';
    const conversationId = isGroup ? message.groupId ?? '' : userId;
    if (!conversationId) return;
    stats.lastEventAt = new Date().toISOString();
    const speakerName = message.sender?.card || message.sender?.nickname || '';
    if (isGroup && speakerName) directory.rememberMember(conversationId, userId, speakerName);
    const mentionIds: string[] = [];
    for (const seg of message.segments ?? []) {
      if (seg?.type !== 'at') continue;
      const qq = String(seg.data?.qq ?? '');
      if (qq && qq !== 'all' && !mentionIds.includes(`qq:${qq}`) && mentionIds.length < 64) mentionIds.push(`qq:${qq}`);
    }
    const groupTitle = isGroup ? (config.aliases?.[conversationId] || directory.cachedGroupName(conversationId) || `群 ${conversationId}`) : '';
    let identity: SpeakerIdentity;
    try {
      identity = speakerIdentity({
        channel: 'qq',
        accountId: selfId || '0',
        speakerId: `qq:${userId}`,
        ...(speakerName ? { speakerName } : {}),
        conversationId,
        conversationType: isGroup ? 'group' : 'private',
        ...(isGroup ? { conversationName: groupTitle } : {}),
        ...(messageId ? { platformMessageId: messageId } : {}),
        ...(mentionIds.length ? { mentionIds } : {}),
      });
    } catch (error) { deps.logger.warn('QQ 消息身份不合法:', error); return; }
    // 不在白名单也算「到过」：不然分不清「消息根本没送到」和「送到了但被白名单挡下」。
    if (!allowed(identity, config)) {
      stats.blocked += 1;
      stats.lastBlockedAt = new Date().toISOString();
      const idx = recentBlocked.findIndex(item => item.kind === (isGroup ? 'group' : 'private') && item.id === conversationId);
      if (idx >= 0) recentBlocked.splice(idx, 1);
      recentBlocked.unshift({ kind: isGroup ? 'group' : 'private', id: conversationId, name: isGroup ? `群 ${conversationId}` : (speakerName || conversationId), at: stats.lastBlockedAt });
      if (recentBlocked.length > 15) recentBlocked.length = 15;
      return;
    }
    if (isGroup && !config.aliases?.[conversationId] && !directory.cachedGroupName(conversationId) && client?.getState() === 'online') {
      void directory.groupName(conversationId);
    }
    const key = conversationKey(identity);
    const sentAt = new Date((message.time ?? 0) * 1000).getTime();
    const occurredAt = sentAt > 0 ? sentAt : Date.now();
    if (isGroup) lastGroupInput = Math.max(lastGroupInput, occurredAt);
    deps.partnerMessage?.(identity, text, occurredAt);
    // 群里没叫她的话、静默中的话、自动回复关着时的话，都只进上下文：不开口、也不花一轮（关掉自动回复就是
    // 「别理它」，连问都不问；静默到点自己醒）。等她真被叫到，就知道刚才在说什么。私聊不看叫没叫她。
    const directed = !isGroup || directedAtHer(message, config);
    if (!directed || mutedUntil(config) || !config.autoReply) {
      rememberWithoutTurn(key, { text, identity, who: speakerName, messageId, sentAt }, config, directed);
      return;
    }
    const images = (message.segments ?? []).filter(segment => segment?.type === 'image')
      .slice(0, MAX_KEPT_IMAGES + 1).map(segment => ({ file: segment.data?.file, url: segment.data?.url }));
    const files = (message.segments ?? []).filter(segment => segment?.type === 'file')
      .map(segment => ({
        name: String(segment.data?.name ?? segment.data?.file ?? ''),
        fileId: String(segment.data?.file_id ?? segment.data?.file ?? ''),
        ...(segment.data ? { data: segment.data } : {}),
      }));
    batches.add(key, {
      text, identity, who: speakerName, images, messageId,
      ...(!message.notice && messageId ? { quoteId: messageId } : {}),
      ...(files.length ? { files } : {}),
      ...(sentAt > 0 ? { sentAt } : {}),
      ...(message.segments ? { segments: message.segments } : {}),
    });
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
   * 的上下文去）。只从原始结构化 segments 解析 reply id 并校验归属当前会话，绝不从纯文本正则提取，防止跨会话套取（H-08）。
   */
  async function resolveQuote(item: Gathered): Promise<void> {
    const seg = item.segments?.find(s => s?.type === 'reply' && s.data?.id != null && String(s.data.id).trim() !== '');
    if (!seg) return;
    const id = String(seg.data!.id).trim();
    const mark = QUOTE_MARK.exec(item.text);
    let reference: ChannelReference;
    try {
      const quoted = await client?.getMessage?.(id);
      if (!quoted) throw new Error('这条通道取不了被引用的消息');
      if (!quoteBelongsToConversation(quoted, item.identity)) throw new Error('被引用的消息不属于当前会话');
      const text = Array.from(quoted.text.replace(QUOTE_ANY, '[引用消息]')).slice(0, MAX_QUOTED).join('');
      reference = { id, type: 'text', text: text || '（没有文字）', ...(quoted.userId ? { speakerId: `qq:${quoted.userId}` } : {}), ...(quoted.name ? { speakerName: quoted.name } : {}) };
    } catch (error) {
      deps.logger.warn(`QQ 取被引用消息失败: ${errorText(error)}`);
      reference = { id, type: 'other', text: '（取不到原文）', error: errorText(error) };
    }
    const baseText = mark ? item.text.replace(mark[0], '').trim() : item.text;
    item.text = quotedText(baseText, reference);
    item.quoted = true;
  }

  /** 仅从原始结构化 segments 提取转发 id 并展开，绝不从用户纯文本正则匹配（H-08）。 */
  async function resolveForward(item: Gathered): Promise<void> {
    const seg = item.segments?.find(s => s?.type === 'forward' && (s.data?.id != null || s.data?.resid != null));
    if (!seg || !client?.getForwardMsg) return;
    const id = String(seg.data!.id ?? seg.data!.resid ?? '').trim();
    if (!id) return;
    const mark = FORWARD_MARK.exec(item.text);
    let expansion: string;
    try {
      const nodes = await client.getForwardMsg(id);
      if (!nodes.length) {
        expansion = '[转发消息（内容为空）]';
      } else {
        const lines = nodes.map(node => {
          const who = node.name || (node.userId ? `QQ ${node.userId}` : '某人');
          const snippet = Array.from(node.text).slice(0, 200).join('');
          return `- ${who}: ${snippet || '（空消息）'}`;
        });
        const joined = `【合并转发（共 ${nodes.length} 条）】\n${lines.join('\n')}`;
        expansion = Array.from(joined).slice(0, MAX_FORWARD_CHARS).join('');
      }
    } catch (error) {
      deps.logger.warn(`QQ 展开合并转发失败: ${errorText(error)}`);
      expansion = `[转发消息（展开失败：${errorText(error)}）]`;
    }
    item.text = mark ? item.text.replace(mark[0], () => expansion).trim() : `${expansion}\n${item.text}`.trim();
  }

  async function downloadInboundFile(url: string, rawName: string, messageId: string): Promise<string> {
    if (!deps.roomDir) throw new Error('未配置房间目录');
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('不支持的文件链接协议');
    const maxBytes = deps.inboundFileLimits?.maxBytes ?? MAX_INBOUND_FILE_BYTES;
    const timeoutMs = deps.inboundFileLimits?.timeoutMs ?? INBOUND_FILE_TIMEOUT_MS;
    const maxLabel = maxBytes >= 1024 * 1024
      ? `${Math.round((maxBytes / (1024 * 1024)) * 10) / 10}MB`
      : `${maxBytes} 字节`;
    const controller = new AbortController();
    let data: Buffer;
    try {
      const response = await fetch(parsed, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new Error(`超过 ${maxLabel} 上限`);
      }
      if (!response.body) {
        const arr = Buffer.from(await response.arrayBuffer());
        if (arr.byteLength > maxBytes) throw new Error(`超过 ${maxLabel} 上限`);
        data = arr;
      } else {
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > maxBytes) throw new Error(`超过 ${maxLabel} 上限`);
          chunks.push(chunk);
        }
        data = Buffer.concat(chunks, bytes);
      }
    } finally {
      controller.abort();
    }
    const incomingDir = resolve(deps.roomDir, 'qq收到的文件');
    await mkdir(incomingDir, { recursive: true });
    const safe = safeInboundFileName(rawName, messageId);
    const ext = extname(safe);
    const stem = ext ? safe.slice(0, -ext.length) : safe;
    for (let attempt = 0; attempt < 1000; attempt++) {
      const candidateName = attempt === 0 ? safe : `${stem}-${attempt + 1}${ext}`;
      const target = resolve(incomingDir, candidateName);
      if (!insideDir(incomingDir, target)) throw new Error('非法文件名');
      try {
        await writeFile(target, data, { flag: 'wx' });
        return target;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') continue;
        throw error;
      }
    }
    throw new Error('同名文件过多，未能分配文件名');
  }

  /**
   * 收到的附件换成她读得到的：`get_file` 优先，失败时按会话类型换 `get_group_file_url` / `get_private_file_url`，
   * 再不行用段自带的直链。拿到链接且配有房间目录时直接落盘到 `qq收到的文件/`，拿不到或落盘失败时如实标注。
   */
  async function admitIncomingFiles(item: Gathered): Promise<void> {
    const matches = [...item.text.matchAll(FILE_MARK)];
    if (!matches.length) return;
    let position = 0;
    let replaced = '';
    const taken = new Set<number>();
    for (const match of matches) {
      replaced += item.text.slice(position, match.index);
      position = match.index + match[0].length;
      const name = match[1]!.trim();
      // 一段话里两份同名文件（不同 id）要各认各的：认过的段不再参与后面的匹配。
      const at = (item.files ?? []).findIndex((file, index) => !taken.has(index)
        && (file.name.trim() === name || basename(file.fileId) === name));
      if (at >= 0) taken.add(at);
      const segment = at >= 0 ? item.files![at] : undefined;
      const fileId = segment?.fileId ?? '';
      // QQ 的离线文件要 `file_hash`，群文件要 `busid`；两个字段各家的叫法不一样，认到的就往下传，认不到就不传。
      const fileHash = typeof segment?.data?.file_hash === 'string'
        ? segment.data.file_hash
        : (typeof segment?.data?.hash === 'string' ? segment.data.hash : '');
      const rawBusid = segment?.data?.busid ?? segment?.data?.bus_id;
      const busid = (typeof rawBusid === 'number' || (typeof rawBusid === 'string' && rawBusid.trim())) ? rawBusid : undefined;
      const inlineUrl = typeof segment?.data?.url === 'string' && /^https?:\/\//i.test(segment.data.url) ? segment.data.url : '';
      const group = item.identity.conversationType === 'group' ? item.identity.conversationId : '';
      const from = item.identity.speakerId.slice('qq:'.length);
      const load = async ({ busid, inlineUrl }: GroupFileLookup): Promise<GroupFileResult> => {
        let localPath = '';
        let fileUrl = '';
        let fetchError = '';
        if (fileId) {
          try {
            let returned = '';
            try {
              if (client?.getFile) returned = String((await client.getFile(fileId)) || '');
            } catch {
              returned = '';
            }
            if (!returned) {
              if (group && client?.getGroupFileUrl) returned = String((await client.getGroupFileUrl(group, fileId, busid)) || '');
              else if (!group && client?.getPrivateFileUrl) returned = String((await client.getPrivateFileUrl(from, fileId, fileHash || undefined)) || '');
            }
            if (returned && LOCAL_FILE_PATH.test(returned)) localPath = returned;
            else if (returned && /^https?:\/\//i.test(returned)) fileUrl = returned;
            else if (inlineUrl) fileUrl = inlineUrl;
          } catch (error) {
            if (inlineUrl) fileUrl = inlineUrl;
            else fetchError = errorText(error);
          }
        } else if (inlineUrl) {
          fileUrl = inlineUrl;
        }

        if (localPath) return { note: `[文件 ${name}]（已存到 ${localPath}，可用文件工具或脚本读）`, obtained: true };
        if (fileUrl) {
          if (!deps.roomDir) return { note: `[文件 ${name}]（直链：${fileUrl}）`, obtained: true };
          try {
            const savedPath = await downloadInboundFile(fileUrl, name, item.messageId);
            return { note: `[文件 ${name}]（已存到 ${savedPath}，可用文件工具或脚本读）`, obtained: true };
          } catch (error) {
            return { note: `[文件 ${name}]（直链：${fileUrl}；落盘失败：${errorText(error)}）`, obtained: false };
          }
        }
        if (fileId) {
          return { note: fetchError ? `[文件 ${name}]（取文件失败：${fetchError}）` : `[文件 ${name}]（QQ 侧没给出文件）`, obtained: false };
        }
        return { note: `[文件 ${name}]（这条通道取不了文件）`, obtained: false };
      };
      const note = await groupFileNote(group, fileId, { busid, inlineUrl }, load);
      deps.logger.info(`QQ 附件 ${name}: ${note}`);
      replaced += note;
    }
    replaced += item.text.slice(position);
    item.text = replaced;
  }

  function rememberWithoutTurn(key: string, item: Pick<Gathered, 'text' | 'identity' | 'who' | 'messageId' | 'sentAt'>, config: QqNativeConfig, unread: boolean): void {
    const { identity, text, who, messageId, sentAt } = item;
    const kind = identity.conversationType ?? 'private';
    const id = identity.conversationId;
    const at = sentAt && sentAt > 0 ? sentAt : Date.now();
    pushContext(key, { id: messageId || String(Date.now()), occurredAt: new Date(at).toISOString(), text, identity }, config.contextMessages);
    presence.record({
      kind, id, conversationKey: key,
      name: config.aliases?.[id] || identity.conversationName || who || id,
      speaker: who || identity.speakerId.slice(3),
      at, unread,
    });
  }

  function holdBatch(key: string, gathered: Gathered[], config: QqNativeConfig): boolean {
    if (stopped || !config.enabled || !allowed(gathered[0]!.identity, config)) return true;
    if (config.autoReply && !mutedUntil(config)) return false;
    for (const item of gathered) {
      if (allowed(item.identity, config)) rememberWithoutTurn(key, item, config, true);
    }
    return true;
  }

  async function answer(key: string, gathered: Gathered[]): Promise<void> {
    const config = settings();
    // 攒着的这几秒里开关可能被关掉，或者开始静默：那就别问了。
    if (holdBatch(key, gathered, config)) return;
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
    let asked = false;
    try {
      // 语音、引用、合并转发与附件先换成能读的文字再拼：一批最多几条，挨个查就够。
      for (const item of gathered) {
        await transcribeVoices(item);
        await resolveQuote(item);
        await resolveForward(item);
        await admitIncomingFiles(item);
        if (isGroup) item.text = await directory.resolveAtText(identity.conversationId, item.text, item.segments);
      }
      let askIdentity = identity;
      if (isGroup && !config.aliases?.[identity.conversationId] && identity.conversationName === `群 ${identity.conversationId}`) {
        const realGroupName = await directory.groupName(identity.conversationId);
        if (realGroupName) askIdentity = { ...identity, conversationName: realGroupName };
      }
      const text = gathered.length === 1 ? gathered[0]!.text : gathered.map(item => isGroup && item.who ? `${item.who}: ${item.text}` : item.text).join('\n');
      const images = gathered.flatMap(item => item.images.map(image => ({ ...image, identity: item.identity })));
      const sentAt = gathered.findLast(item => item.sentAt !== undefined)?.sentAt;
      if (holdBatch(key, gathered, settings())) return;
      const kind = isGroup ? 'group' : 'private';
      const acknowledge = presence.acknowledge(kind, identity.conversationId);
      const quoteSource = gathered.findLast(item => item.quoteId)?.quoteId;
      const reply = await home.ask(text, askIdentity, contexts.get(key) ?? [], images.length
        ? () => admitQqImages(deps.ctx, images, client?.getImage?.bind(client), message => deps.logger.warn(message))
        : undefined, gathered.some(item => item.quoted), sentAt === undefined ? undefined : new Date(sentAt).toISOString(), Boolean(quoteSource));
      asked = true;
      acknowledge();
      const words = stripHostNoise(reply.text);
      if (isSilentReply(words)) {
        deps.logger.info(`QQ 回复 ${key} 主动静默收尾（[[silent]]），不投递文字消息`);
        return;
      }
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
      // 她这一轮在回的是这一批里最后那句：[[quote]] 引用的就是它。
      if (await say(kind, identity.conversationId, words, 'reply', quoteSource ?? '') && kind === 'private' && identity.conversationId === settings().ownerQQ) {
        deps.partnerSent?.(words, Date.now(), false);
      }
      presence.record({
        kind, id: identity.conversationId, conversationKey: key,
        name: config.aliases?.[identity.conversationId] || (isGroup ? `群 ${identity.conversationId}` : identity.conversationId),
        speaker: '我自己',
        at: Date.now(),
        self: true,
      });
    } catch (error) {
      const message = errorText(error);
      // 排队排满被拒是「这一轮根本没跑起来」，不是「跑了但没成」：分开记，面板上才分得清该等一会儿还是该看模型。
      if (message.includes('request queue is full')) stats.rejected += 1; else stats.failed += 1;
      stats.lastError = message;
      deps.logger.warn(`QQ 回复 ${key} 失败: ${stats.lastError}`);
      if (!stopped && !asked) {
        for (const item of gathered) {
          pushContext(key, {
            id: item.messageId || String(Date.now()),
            occurredAt: new Date(item.sentAt ?? Date.now()).toISOString(),
            text: item.text,
            identity: item.identity,
          }, config.contextMessages);
        }
      }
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
   * DSH 的排程执行结果可按设置推给 QQ 主人。生活线里的随口话留在家里，QQ 来信原路回复。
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
      const config = settings();
      const owner = ownRecipient(config);
      // 「歇着」「收工」这种也是话：面板上有开关，她歇着的时候可以不吵人。
      if (!turn.own || !turn.said || isSilentReply(turn.said) || !owner || !client || !config.forwardOwn || mutedUntil(config)) return;
      void say('private', owner, turn.said, 'own').catch(error => deps.logger.warn(`她自己的话没能推给主人：${errorText(error)}`));
    });
  }

  let launchedPid = 0;
  let lastLaunchAt = 0;
  function isLaunchedClientRunning(): boolean {
    if (!launchedPid) return false;
    try {
      process.kill(launchedPid, 0);
      return true;
    } catch {
      launchedPid = 0;
      return false;
    }
  }
  async function launchClient(rawPath?: unknown): Promise<{ ok?: true; error?: string; alreadyConnected?: boolean; alreadyRunning?: boolean; throttled?: boolean; pid?: number; clientPath?: string; message?: string }> {
    const target = String(rawPath ?? settings().clientPath ?? '').trim().replace(/^"(.*)"$/, '$1');
    if (!target) return { error: '请先填写 OneBot 客户端启动路径' };
    if (!existsSync(target)) return { error: `找不到客户端文件：${target}` };
    try {
      if (!statSync(target).isFile()) return { error: `启动路径不是文件：${target}` };
    } catch {
      return { error: `无法读取客户端文件：${target}` };
    }
    if (client?.getState() === 'online') {
      return { ok: true, alreadyConnected: true, clientPath: target, message: 'OneBot 通道已经连上了，不用重复启动' };
    }
    if (isLaunchedClientRunning()) {
      return { ok: true, alreadyRunning: true, pid: launchedPid, clientPath: target, message: `OneBot 客户端已在运行中（PID ${launchedPid}）` };
    }
    if (Date.now() - lastLaunchAt < 3000) {
      return { ok: true, throttled: true, clientPath: target, message: '刚刚已经点过启动了，请稍等几秒看它连上' };
    }
    lastLaunchAt = Date.now();
    const ext = extname(target).toLowerCase();
    const viaCmd = process.platform === 'win32' && (ext === '.bat' || ext === '.cmd' || ext === '.lnk');
    const child = viaCmd
      ? spawn('cmd.exe', ['/d', '/c', 'start', '""', target], { cwd: dirname(target), detached: true, stdio: 'ignore', windowsHide: false })
      : spawn(target, [], { cwd: dirname(target), detached: true, stdio: 'ignore', windowsHide: false });
    return await new Promise((resolveLaunch) => {
      const requested = () => {
        deps.logger.info('QQ 原生通道：已请求启动 OneBot 客户端', target);
        resolveLaunch({ ok: true, ...(launchedPid ? { pid: launchedPid } : {}), clientPath: target, message: '已请求启动 OneBot 客户端，等待通道连接…' });
      };
      const failed = (detail: string) => {
        lastLaunchAt = 0;
        deps.logger.warn('QQ 原生通道：启动 OneBot 客户端失败', detail);
        resolveLaunch({ error: '启动失败：' + detail });
      };
      child.once('error', error => failed(errorText(error)));
      if (viaCmd) {
        child.once('exit', (code, signal) => {
          if (code === 0) requested();
          else failed('启动器退出（' + (code ?? signal) + '）');
        });
      } else {
        child.once('spawn', () => {
          if (child.pid) launchedPid = child.pid;
          child.unref();
          requested();
        });
      }
    });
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
      qzoneWatch: !!overrides.qzoneWatch,
      qzoneStatus: qzone.status(),
      ownerAlwaysReply: Boolean(config.ownerAlwaysReply),
      splitSentences: Boolean(config.splitSentences),
      aliases: { ...(config.aliases ?? {}) },
      bindHomeSession: config.bindHomeSession,
      groupTrigger: config.groupTrigger,
      groupTriggers: { ...(config.groupTriggers ?? {}) },
      groupKeywords: [...(config.groupKeywords ?? [])],
      conversations: contexts.size,
      answering: answering.size + batches.size,
      lastEventAt: stats.lastEventAt,
      blocked: stats.blocked,
      lastBlockedAt: stats.lastBlockedAt,
      unanswered: presence.totalUnread(),
      recentBlocked: recentBlocked.map(item => ({ ...item })),
      ownerQQ: config.ownerQQ,
      hasAccessToken: Boolean(config.accessToken),
      clientPath: config.clientPath ?? '',
      webuiUrl: config.webuiUrl ?? '',
      clientRunning: isLaunchedClientRunning(),
      lastError: stats.lastError,
      sent: stats.sent,
      failed: stats.failed,
      rejected: stats.rejected,
      dropped: stats.dropped,
      lastDroppedReason: stats.lastDroppedReason,
      outbox: outbox.size,
      mutedUntil: mutedUntil(config),
      batchQuietMs: config.batchQuietMs,
      replyTimeoutMs: config.replyTimeoutMs ?? QQ_REPLY_TIMEOUT_MS,
    };
  }

  function startClient(config: QqNativeConfig): void {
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
      onNotice: handleNotice,
      onRequest: (raw: unknown) => {
        const request = raw as { requestType?: string; userId?: string };
        deps.logger.info(`QQ 收到请求（${request.requestType ?? '未知'}），来自 ${request.userId ?? '未知'}`);
      },
    });
    client.start().catch((error: unknown) => {
      if (stopped) return;
      stats.lastError = errorText(error);
      deps.logger.warn('QQ 原生通道首次连接失败：', stats.lastError);
    });
  }

  function handleNotice(type: string, raw: unknown): void {
    if (type === 'bot_offline') { stats.lastError = 'QQ 账号离线'; return; }
    if (type === 'bot_online') { stats.lastError = null; return; }
    if (stopped) return;
    const config = settings();
    if (!config.enabled) return;
    const notice = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
    const groupId = notice.groupId != null ? String(notice.groupId) : '';
    const userId = notice.userId != null ? String(notice.userId) : '';
    const targetId = notice.targetId != null ? String(notice.targetId) : '';
    const operatorId = notice.operatorId != null ? String(notice.operatorId) : '';
    const messageId = notice.messageId != null ? String(notice.messageId) : '';
    const selfId = String(notice.selfId ?? '');
    const subType = notice.subType != null ? String(notice.subType) : '';
    const time = typeof notice.time === 'number' ? notice.time : 0;
    const isGroup = Boolean(groupId);
    const conversationId = isGroup ? groupId : userId;
    if (!conversationId) return;
    const actorId = userId || operatorId || '0';
    let identity: SpeakerIdentity;
    try {
      identity = speakerIdentity({
        channel: 'qq',
        accountId: selfId || '0',
        speakerId: `qq:${actorId}`,
        conversationId,
        conversationType: isGroup ? 'group' : 'private',
        ...(isGroup ? { conversationName: `群 ${conversationId}` } : {}),
      });
    } catch { return; }
    if (!allowed(identity, config)) return;
    const key = conversationKey(identity);
    const occurredAt = new Date().toISOString();

    if (type === 'poke') {
      if (!userId || userId === selfId) return;
      if (targetId && selfId && targetId === selfId) {
        deliver({
          kind: isGroup ? 'group' : 'private',
          groupId: isGroup ? groupId : null,
          userId,
          messageId: messageId || `poke:${time || Date.now()}:${userId}`,
          notice: true,
          selfId,
          time,
          text: '[戳了戳你]',
          segments: [{ type: 'at', data: { qq: selfId } }],
        });
      } else if (isGroup) {
        pushContext(key, {
          id: messageId || `poke:${time || Date.now()}:${userId}`,
          occurredAt,
          text: `[QQ ${userId} 戳了戳 ${targetId ? `QQ ${targetId}` : '别人'}]`,
          identity,
        }, config.contextMessages);
      }
      return;
    }

    if (type === 'group_recall' || type === 'friend_recall') {
      if (messageId) {
        const list = contexts.get(key);
        const hit = list?.find(entry => entry.id === messageId);
        if (hit && !hit.text.endsWith('（已撤回）')) hit.text = `${hit.text}（已撤回）`;
      }
      const opNote = operatorId && operatorId !== userId ? `，操作者=${operatorId}` : '';
      pushContext(key, {
        id: `recall:${messageId || Date.now()}`,
        occurredAt,
        text: `【通知】QQ ${userId || '有人'} 撤回了一条消息（id=${messageId || '未知'}${opNote}）`,
        identity,
      }, config.contextMessages);
      return;
    }

    // 群文件上传：`group_upload` 是通知，不是有人对她说话。文件照样接进来（记进这个群的上下文），但不额外
    // 开一轮——同一次上传通常还会作为一条带 file 段的普通群消息到达，那一句才是她该回的话。取文件那一步按
    // groupId:fileId 合并（见 groupFileNote）：后到的可补齐信息，但两边共享结果，不重复下载。
    if (type === 'group_upload') {
      if (!isGroup) return;
      const rawObj = (notice.raw && typeof notice.raw === 'object') ? notice.raw as Record<string, unknown> : {};
      const fileObj = (rawObj.file && typeof rawObj.file === 'object') ? rawObj.file as Record<string, unknown> : undefined;
      if (!fileObj) return;
      const fileId = String(fileObj.id ?? fileObj.file_id ?? '').trim();
      const name = String(fileObj.name ?? fileId ?? '未命名文件').trim() || '未命名文件';
      const busid = fileObj.busid ?? fileObj.bus_id;
      const url = typeof fileObj.url === 'string' ? fileObj.url : undefined;
      if (!fileId && !url) return;
      const msgId = messageId || `upload:${time || Date.now()}:${fileId || name}`;
      // 同一条通知重投（或者客户端连发两次）不再往上下文里插第二句。
      if (contexts.get(key)?.some(entry => entry.id === msgId)) return;
      const segData: Record<string, unknown> = {
        file_id: fileId,
        name,
        ...(busid != null ? { busid } : {}),
        ...(url ? { url } : {}),
      };
      const uploadItem: Gathered = {
        text: `[文件 ${name}]`,
        identity,
        who: `QQ ${actorId}`,
        images: [],
        messageId: msgId,
        files: [{ name, fileId, data: segData }],
      };
      // 静默或者关掉自动回复时，这条通道的规矩是「别理它」：只留一句上下文，不去拉文件、不落盘。
      if (!config.autoReply || mutedUntil(config)) {
        pushContext(key, {
          id: msgId,
          occurredAt,
          text: `【通知】QQ ${actorId} 上传了群文件：${uploadItem.text}`,
          identity,
        }, config.contextMessages);
        return;
      }
      void admitIncomingFiles(uploadItem).then(() => {
        if (stopped) return;
        pushContext(key, {
          id: msgId,
          occurredAt,
          text: `【通知】QQ ${actorId} 上传了群文件：${uploadItem.text}`,
          identity,
        }, config.contextMessages);
      }).catch((error: unknown) => {
        deps.logger.warn(`QQ 群文件通知落盘失败: ${errorText(error)}`);
      });
      return;
    }

    if (type === 'group_increase' || type === 'group_decrease' || type === 'group_admin') {
      const label = type === 'group_increase'
        ? `加入了群聊${subType ? `（${subType}）` : ''}`
        : type === 'group_decrease'
          ? `离开了群聊${subType ? `（${subType}）` : ''}`
          : `群管理员身份变动（${subType || '变更'}）`;
      pushContext(key, {
        id: `${type}:${time || Date.now()}:${actorId}`,
        occurredAt,
        text: `【通知】QQ ${actorId} ${label}`,
        identity,
      }, config.contextMessages);
    }
  }

  return {
    status,
    launchClient,
    currentOwner: () => settings().ownerQQ,
    cfcAvailable(target: string) {
      const config = settings();
      return !!target && target === config.ownerQQ && config.allowPrivate.includes(target)
        && canDeliver({ kind: 'private', target, source: 'own' }) && client?.getState() === 'online';
    },
    async cfcSend(
      targetOrRoute: string | { target: string; transportId?: string; bodyDigest?: string },
      text: string,
      signal: AbortSignal,
    ): Promise<'sent' | 'failed' | 'unknown' | 'cancelled'> {
      const target = typeof targetOrRoute === 'string' ? targetOrRoute : targetOrRoute.target;
      const transportId = typeof targetOrRoute === 'string' ? undefined : targetOrRoute.transportId;
      const bodyDigest = typeof targetOrRoute === 'string' ? undefined : targetOrRoute.bodyDigest;
      const config = settings();
      if (signal.aborted) return 'cancelled';
      if (!target || target !== config.ownerQQ || !config.allowPrivate.includes(target) || !canDeliver({ kind: 'private', target, source: 'own' })
        || client?.getState() !== 'online' || !text.trim() || [...text].length > 1800) return 'failed';
      // This route is text-only; ambiguous OneBot outcomes must not reach the ordinary retry queue.
      const recordProof = (outcome: 'sent' | 'failed' | 'unknown', messageId?: string) => {
        if (!transportId) return;
        const entry: QqCfcProofRecord = {
          transportId, target, ...(messageId ? { messageId } : {}),
          ...(bodyDigest ? { bodyDigest } : {}), ts: new Date().toISOString(), status: outcome,
        };
        cfcProofs.set(transportId, entry);
        if (cfcProofs.size > 256) cfcProofs.delete(cfcProofs.keys().next().value!);
        if (cfcProofFile) {
          try { writeJsonState(cfcProofFile, [...cfcProofs.values()], true); }
          catch (err) { deps.logger.warn(`QQ CfC 投递证明落盘失败: ${errorText(err)}`); }
        }
      };
      try {
        const result = await sendNow({ kind: 'private', target, source: 'own', parts: [{ type: 'text', text }] });
        const status = result ? 'sent' : 'unknown';
        recordProof(status, result || undefined);
        return status;
      } catch (error) {
        const status = error instanceof OneBotApiError ? 'failed' : 'unknown';
        recordProof(status);
        return status;
      }
    },
    cfcProof(transportId: string, target: string): 'sent' | 'failed' | 'unknown' | undefined {
      const found = cfcProofs.get(transportId);
      if (!found || found.target !== target) return undefined;
      return found.status;
    },
    cfcProofDetail(transportId: string, target: string): { status: 'sent' | 'failed' | 'unknown'; ts: string; messageId?: string } | undefined {
      const found = cfcProofs.get(transportId);
      if (!found || found.target !== target) return undefined;
      return { status: found.status, ts: found.ts, ...(found.messageId ? { messageId: found.messageId } : {}) };
    },
    groupSpokeSince: (now: Date, since: number) => lastGroupInput >= since && lastGroupInput <= now.getTime(),
    elsewhere: {
      look: session => `${deps.toolCatalog && !deps.toolCatalog.isOpen(session, 'qq') ? '先用 open_tool_group 打开 qq。' : ''}QQ 群或私聊用 qq_history 看；想主动发往别的会话时用 qq_send，被当前 QQ 会话叫醒时直接写回复即可`,
      news: (now, session) => {
        if (stopped || client?.getState() !== 'online') return [];
        const news = presence.unread(now, deps.sessionKey?.(session.id));
        if (deps.isHome?.(session.id) && (!deps.inWorld || deps.inWorld(session))) news.push(...qzone.news());
        return news;
      },
    } satisfies ElsewhereSource,
    /**
     * 面板上拨的那些：会不会自己回、静默到几点（null 立刻恢复）、白名单（整组换掉，空数组谁都不收）
     * 以及连接配置热更新。一次请求里给的几项一起生效。
     */
    update(patch: NativePatch): QqNativeStatus {
      if (patch.qzoneWatch !== undefined) {
        if (overridesReadOnly) throw new Error('QQ 设置文件损坏，已保留原件');
        const next = { ...overrides, qzoneWatch: patch.qzoneWatch };
        try { if (deps.stateFile) writeJsonState(deps.stateFile, next, true); }
        catch { throw new Error('QQ 空间监听设置保存失败'); }
        overrides.qzoneWatch = patch.qzoneWatch;
        qzone.restart(started && !stopped && patch.qzoneWatch);
        return status();
      }
      if (patch.autoReply !== undefined) overrides.autoReply = patch.autoReply;
      if (patch.mutedUntil !== undefined) overrides.mutedUntil = patch.mutedUntil;
      if (patch.allowPrivate !== undefined) overrides.allowPrivate = patch.allowPrivate;
      if (patch.allowGroups !== undefined) overrides.allowGroups = patch.allowGroups;
      if (patch.batchQuietMs !== undefined) overrides.batchQuietMs = patch.batchQuietMs;
      if (patch.replyTimeoutMs !== undefined) overrides.replyTimeoutMs = patch.replyTimeoutMs;
      if (patch.groupTrigger !== undefined) overrides.groupTrigger = patch.groupTrigger;
      // 整组换掉，不是逐个合：面板那边是把每个群的下拉一起交上来的，合进去的话，某个群被删掉的行会一直留着。
      // 给空对象就是全部回到全局默认。
      if (patch.groupTriggers !== undefined) overrides.groupTriggers = patch.groupTriggers;
      // 唤醒词整组换掉：面板一次交来全部词，空数组就是清空，回到只认 @ 和引用。
      if (patch.groupKeywords !== undefined) overrides.groupKeywords = patch.groupKeywords;
      if (patch.forwardOwn !== undefined) overrides.forwardOwn = patch.forwardOwn;
      if (patch.ownerAlwaysReply !== undefined) overrides.ownerAlwaysReply = patch.ownerAlwaysReply;
      if (patch.splitSentences !== undefined) overrides.splitSentences = patch.splitSentences;
      if (patch.aliases !== undefined) overrides.aliases = patch.aliases;
      if (patch.wsUrl !== undefined) overrides.wsUrl = patch.wsUrl;
      if (patch.accessToken !== undefined) overrides.accessToken = patch.accessToken;
      if (patch.ownerQQ !== undefined) overrides.ownerQQ = patch.ownerQQ;
      if (patch.clientPath !== undefined) overrides.clientPath = patch.clientPath;
      if (patch.webuiUrl !== undefined) overrides.webuiUrl = patch.webuiUrl;
      writeOverrides();
      const next = settings();
      for (let i = recentBlocked.length - 1; i >= 0; i--) {
        const b = recentBlocked[i]!;
        const nowAllowed = b.kind === 'group' ? next.allowGroups.includes(b.id) : next.allowPrivate.includes(b.id);
        if (nowAllowed) recentBlocked.splice(i, 1);
      }
      if (started && !stopped && (patch.wsUrl !== undefined || patch.accessToken !== undefined)) {
        void client?.stop();
        client = undefined;
        startClient(next);
        qzone.restart(!!overrides.qzoneWatch);
      }
      return status();
    },
    start() {
      if (stopped || started) return;
      const config = settings();
      if (!config.enabled) return;
      started = true;
      startClient(config);
      outbox.start();
      qzone.restart(!!overrides.qzoneWatch);
      disposers.push(forwardOwnTurns());
      if (deps.inWorld) for (const agent of deps.ctx.agents.list()) attach(agent);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      started = false;
      for (const dispose of disposers.splice(0)) dispose();
      directory.clear();
      for (const agent of attached.keys()) detach(agent);
      presence.clear();
      batches.clear();
      qzone.restart(false);
      outbox.stop();
      home.stop();
      void client?.stop();
      client = undefined;
      writeContextsNow();
      contexts.clear();
      seen.clear(); sentIds.clear();
      deferred.clear();
    },
  };
}

export type QqNativeModule = ReturnType<typeof createQqNativeModule>;
