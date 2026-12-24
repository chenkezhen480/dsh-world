// 原生 OneBot v11 传输桥：事件分发、串行出站发送、文件上传与扩展能力。
// 不再依赖外部 @snowluma/sdk，编解码见 ./onebot-codec.ts，WebSocket 客户端见 ./onebot-ws.ts。

import { readQzone } from './qzone.ts';
import { openAsBlob } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  buildSegments,
  normalizeMessageEvent,
  normalizeNoticeEvent,
  normalizeRequestEvent,
  normalizeNoticeType,
  parseSegments,
  requirePartField,
  segmentsToText,
  type OneBotSegment,
} from './onebot-codec.ts';
import {
  OneBotApiError,
  OneBotConnectionError,
  OneBotDeliveryUnknownError,
  OneBotTimeoutError,
  OneBotWsClient,
} from './onebot-ws.ts';
import type { QqHistoryRow } from './tools.ts';
import type { QqQuotedMessage } from './routing.ts';

export type { OneBotSegment };
export {
  buildSegments,
  normalizeMessageEvent,
  normalizeNoticeEvent,
  normalizeRequestEvent,
  normalizeNoticeType,
  parseSegments,
  segmentsToText,
  OneBotApiError,
  OneBotConnectionError,
  OneBotDeliveryUnknownError,
  OneBotTimeoutError,
};

export type BridgeState = 'connecting' | 'online' | 'closed';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const SEND_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_SEND_DELAY_MS = 500;
const DEFAULT_WS_URL = 'ws://127.0.0.1:3003';
const UPLOAD_CHUNK_BYTES = 64 * 1024;

/** 她想的词和收藏表情备注里写的词对不上时，按这张小表再找一次。 */
const FACE_ALIASES: Record<string, string[]> = {
  开心: ['好耶', '成了', '可以', '舒服'], 高兴: ['好耶', '成了'], 生气: ['炸毛', '气'], 不懂: ['问号', '不懂'], 疑问: ['问号'],
  求: ['拜托', '合十'], 拜托: ['合十', '拜托'], 钱: ['钱包', '钱来了'], 累: ['熬夜', '咖啡'], 困: ['睡觉', '抱枕头'], 睡: ['睡觉', '抱枕头'],
  在: ['举手', '我在这'], 同意: ['可以', '比赞'], 赞: ['比赞', '可以'], 思考: ['思考中', '转圈'], 等我: ['思考中'],
};

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OneBotTimeoutError(`操作超时(${ms}ms)：${label}`, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// 优先标准 OneBot `upload_*_file`，若服务端走 SnowLuma 流式上传则自动回退
async function uploadViaStream(bot: OneBotWsClient, filePath: string): Promise<{ file_path: string; file_name: string }> {
  const abs = resolve(filePath);
  const info = await stat(abs);
  if (!info.isFile()) throw new TypeError('local file must be a regular file');
  const blob = await openAsBlob(abs);
  const fileSize = blob.size;
  const filename = basename(abs);
  const streamId = randomUUID();
  const totalChunks = Math.max(1, Math.ceil(fileSize / UPLOAD_CHUNK_BYTES));
  let chunkIndex = 0;
  if (fileSize === 0) {
    await bot.call('upload_file_stream', {
      stream_id: streamId, total_chunks: 1, file_size: 0, filename, chunk_index: 0, chunk_data: '',
    });
  } else {
    for (let offset = 0; offset < fileSize; offset += UPLOAD_CHUNK_BYTES) {
      const slice = Buffer.from(await blob.slice(offset, offset + UPLOAD_CHUNK_BYTES).arrayBuffer());
      await bot.call('upload_file_stream', {
        stream_id: streamId,
        total_chunks: totalChunks,
        file_size: fileSize,
        filename,
        chunk_index: chunkIndex++,
        chunk_data: slice.toString('base64'),
      });
    }
  }
  const done = await bot.call('upload_file_stream', { stream_id: streamId, is_complete: true });
  return { file_path: String(done?.file_path ?? abs), file_name: String(done?.file_name ?? filename) };
}

async function sendLocalFile(bot: OneBotWsClient, kind: 'group' | 'private', targetId: number, filePath: string): Promise<void> {
  const abs = resolve(filePath);
  const info = await stat(abs);
  if (!info.isFile()) throw new TypeError(`文件不存在或不是普通文件: ${filePath}`);
  const name = basename(abs);
  const action = kind === 'group' ? 'upload_group_file' : 'upload_private_file';
  const targetParam = kind === 'group' ? { group_id: targetId } : { user_id: targetId };
  try {
    await bot.call(action, { ...targetParam, file: abs, name });
  } catch (err) {
    // 非 API 错误（断线/超时）不重试流式上传，避免重复上传或隐藏连接故障
    if (!(err instanceof OneBotApiError)) throw err;
    try {
      const uploaded = await uploadViaStream(bot, abs);
      await bot.call(action, { ...targetParam, file: uploaded.file_path, name: uploaded.file_name, upload_file: true });
    } catch (fallbackErr) {
      if (!(fallbackErr instanceof OneBotApiError)) throw fallbackErr;
      throw new OneBotApiError({
        status: err.status,
        retcode: err.retcode,
        wording: `${err.message}（流式上传兜底失败: ${fallbackErr.message}）`,
      });
    }
  }
}

const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_INLINE_RECORD_BYTES = 10 * 1024 * 1024;
/** 一条消息里所有内联媒体的合计上限：base64 还会再涨三分之一，几张图一起转很容易把内存顶穿。 */
const MAX_INLINE_TOTAL_BYTES = 32 * 1024 * 1024;
/** 已经是地址（远程、base64、file://）的不动；虚拟文件 ID 也没有本地路径可读。 */
const REMOTE_OR_DATA_URI = /^(?:https?|base64|file):/i;
/** 看着像本机路径的（盘符或根目录开头）：读不了要说一声，虚拟 ID 读不了是正常的。 */
const LOOKS_LOCAL = /^(?:[a-zA-Z]:[\\/]|\/)/;

/**
 * 本地图片/语音改成 `base64://` 发出去：中文目录（`room\画\xxx.png`）、空格、长路径在 OneBot 客户端那边
 * 常常读不到，整条消息就悄悄丢了。超限、读不了、或者不是普通文件时保持原值，跟改动前一样发。
 */
async function prepareSegments(parts: Loose, log: (level: string, message: string) => void): Promise<OneBotSegment[]> {
  const segments = buildSegments(parts);
  let budget = MAX_INLINE_TOTAL_BYTES;
  for (const seg of segments) {
    if (seg.type !== 'image' && seg.type !== 'record') continue;
    const what = seg.type === 'image' ? '图片' : '语音';
    const rawFile = String(seg.data?.file ?? '').trim();
    if (!rawFile || REMOTE_OR_DATA_URI.test(rawFile)) continue;
    const limit = Math.min(seg.type === 'image' ? MAX_INLINE_IMAGE_BYTES : MAX_INLINE_RECORD_BYTES, budget);
    const abs = resolve(rawFile);
    try {
      const info = await stat(abs);
      if (!info.isFile()) continue;
      if (info.size > limit) {
        log('warn', `本地${what}超过 ${Math.round(limit / (1024 * 1024))}MB 的内联上限，保持原路径发送：${abs}`);
        continue;
      }
      const buf = await readFile(abs);
      // 看过大小和真正读出来之间文件可能长大；按实际字节再拦一次，别把超限内容编码进去。
      if (buf.byteLength > limit) {
        log('warn', `本地${what}读出来超过 ${Math.round(limit / (1024 * 1024))}MB 的内联上限，保持原路径发送：${abs}`);
        continue;
      }
      budget -= buf.byteLength;
      seg.data = { ...seg.data, file: `base64://${buf.toString('base64')}` };
    } catch (error) {
      if (LOOKS_LOCAL.test(rawFile)) log('warn', `本地${what}读不了，按原路径发送：${abs}（${(error as Loose)?.message ?? error}）`);
    }
  }
  return segments;
}

function splitFiles(parts: Loose): { rest: Loose; files: Loose[] } {
  if (!Array.isArray(parts)) return { rest: parts, files: [] };
  const files = parts.filter(part => part && typeof part === 'object' && part.type === 'file');
  if (!files.length) return { rest: parts, files };
  return { rest: parts.filter(part => !files.includes(part)), files };
}

/** Create the native OneBot v11 WebSocket bridge consumed by qq-native. */
export function createBridge(options: Loose) {
  const opts = options ?? {};
  const log: (level: string, message: string) => void = typeof opts.log === 'function' ? opts.log : () => {};

  const sendDelayMs = (Number.isFinite(opts.sendDelayMs) && opts.sendDelayMs >= 0)
    ? opts.sendDelayMs
    : DEFAULT_SEND_DELAY_MS;

  let state: BridgeState = 'closed';
  let client: OneBotWsClient | null = null;
  // 仅用于标准 OneBot heartbeat 的在线态变化去重，避免每次心跳重复刷 notice。
  let lastHeartbeatOnline: boolean | undefined;
  let historyUsesMessageId = false;
  const seqToMsgId = new Map<string, number>();

  const safeInvoke = (label: string, fn: Loose, ...args: unknown[]) => {
    try {
      const result = fn(...args);
      if (result && typeof result.catch === 'function') {
        result.catch((error: Loose) => log('error', `${label} 回调出错: ${(error as Loose)?.message ?? error}`));
      }
    } catch (error) {
      log('error', `${label} 回调出错: ${(error as Loose)?.message ?? error}`);
    }
  };
  const callbackOf = (name: string) => (typeof opts[name] === 'function' ? opts[name] : () => {});

  const setState = (next: BridgeState) => {
    if (state === next) return;
    state = next;
    safeInvoke('onState', callbackOf('onState'), next);
  };

  const handleGroupEvent = (event: Loose) => {
    if (event?.post_type === 'message_sent') return;
    const selfId = String(event?.self_id ?? '');
    if (selfId && (String(event?.user_id ?? '') === selfId || String(event?.sender?.user_id ?? '') === selfId)) return;
    const msg = normalizeMessageEvent(event);
    if (!msg) return;
    log('info', `群消息 group=${msg.groupId} user=${msg.userId} msgid=${msg.messageId} card=${msg.sender.card ?? '-'}: ${msg.rawMessage.slice(0, 120)}`);
    safeInvoke('onGroupMessage', callbackOf('onGroupMessage'), msg);
  };

  const handlePrivateEvent = (event: Loose) => {
    if (event?.post_type === 'message_sent') return;
    const selfId = String(event?.self_id ?? '');
    if (selfId && String(event?.user_id ?? '') === selfId) return;
    const msg = normalizeMessageEvent(event);
    if (!msg) return;
    log('info', `私聊消息 user=${msg.userId} msgid=${msg.messageId}: ${msg.rawMessage.slice(0, 120)}`);
    safeInvoke('onPrivateMessage', callbackOf('onPrivateMessage'), msg);
  };

  const handleNoticeEvent = (event: Loose) => {
    const notice = normalizeNoticeEvent(event);
    if (!notice) return;
    if (notice.type === 'bot_offline') {
      lastHeartbeatOnline = false;
      log('warn', 'OneBot 报告 QQ 账号会话已离线（bot_offline）—— 重新登录之前群里不会有任何消息进来');
    } else if (notice.type === 'bot_online') {
      lastHeartbeatOnline = true;
      log('info', 'OneBot 报告 QQ 账号会话已上线（bot_online）');
    }
    safeInvoke('onNotice', callbackOf('onNotice'), notice.type, notice);
  };

  const handleMetaEvent = (event: Loose) => {
    if (event?.meta_event_type !== 'heartbeat') return;
    const online = event?.status?.online;
    if (typeof online !== 'boolean') return;
    if (lastHeartbeatOnline === online) return;
    lastHeartbeatOnline = online;
    handleNoticeEvent({
      post_type: 'notice',
      notice_type: 'bot_status',
      sub_type: online ? 'online' : 'offline',
      self_id: event?.self_id ?? '',
      time: event?.time ?? 0,
    });
  };

  const dispatchEvent = (event: Loose) => {
    const post = event?.post_type;
    if (post === 'message') {
      if (event?.message_type === 'group') handleGroupEvent(event);
      else if (event?.message_type === 'private') handlePrivateEvent(event);
    } else if (post === 'notice') {
      handleNoticeEvent(event);
    } else if (post === 'request') {
      const request = normalizeRequestEvent(event);
      if (request) safeInvoke('onRequest', callbackOf('onRequest'), request);
    } else if (post === 'meta_event') {
      handleMetaEvent(event);
    }
  };

  let sendChain: Promise<unknown> = Promise.resolve();

  function serial<T>(label: string, work: (bot: OneBotWsClient) => Promise<T>): Promise<T> {
    if (!client) return Promise.reject(new Error(`QQ 桥未启动或已停止，无法${label}`));
    const bot = client;
    const task = sendChain.then(() => {
      if (client !== bot) throw new Error(`QQ 桥未启动或已停止，无法${label}`);
      return withTimeout(work(bot), SEND_TIMEOUT_MS, label);
    });
    sendChain = task.then(
      () => sleep(sendDelayMs),
      error => {
        log('error', `${label}失败: ${(error as Loose)?.message ?? error}`);
        return sleep(sendDelayMs);
      },
    );
    return task;
  }

  function enqueueSend(kind: 'group' | 'private', targetId: number, parts: Loose) {
    return serial(`发送（${kind}:${targetId}）`, async bot => {
      const { rest, files } = splitFiles(parts);
      const resolvedFiles: string[] = [];
      for (const file of files) {
        const filePath = resolve(String(requirePartField(file, 'path', 'file')));
        const info = await stat(filePath);
        if (!info.isFile()) throw new TypeError(`文件不存在或不是普通文件: ${filePath}`);
        resolvedFiles.push(filePath);
      }
      let messageId = '';
      const hasText = Array.isArray(rest) ? rest.length > 0 : Boolean(rest);
      if (hasText) {
        const segments = await prepareSegments(rest, log);
        const result = kind === 'group'
          ? await bot.call('send_group_msg', { group_id: targetId, message: segments }, SEND_TIMEOUT_MS)
          : await bot.call('send_private_msg', { user_id: targetId, message: segments }, SEND_TIMEOUT_MS);
        messageId = String(result?.message_id ?? '');
      }
      for (const filePath of resolvedFiles) {
        await sendLocalFile(bot, kind, targetId, filePath);
      }
      return { messageId };
    });
  }

  let loginCache: { at: number; info: { userId: string; nickname: string } } | undefined;
  async function loginInfo(): Promise<{ userId: string; nickname: string }> {
    if (loginCache && Date.now() - loginCache.at < 5 * 60_000) return loginCache.info;
    if (!client) throw new Error('QQ 桥未启动或已停止，取不到登录信息');
    const data = await withTimeout(client.call('get_login_info', {}), SEND_TIMEOUT_MS, '取登录信息') as Loose;
    const info = { userId: String(data?.user_id ?? ''), nickname: String(data?.nickname ?? '') };
    loginCache = { at: Date.now(), info };
    return info;
  }

  let faces: { at: number; list: { id: string; desc: string }[] } | undefined;
  async function faceList(): Promise<{ id: string; desc: string }[]> {
    if (faces && Date.now() - faces.at < 5 * 60_000) return faces.list;
    if (!client) throw new Error('QQ 桥未启动或已停止，拿不到收藏表情');
    const res = await withTimeout(client.request('fetch_custom_face_detail', { count: 50 }), SEND_TIMEOUT_MS, '拉收藏表情');
    const list = (Array.isArray(res?.data) ? res.data as Loose[] : [])
      .map(face => ({ id: String(face?.emoji_id ?? ''), desc: String(face?.desc ?? '') }))
      .filter(face => face.id);
    faces = { at: Date.now(), list };
    return list;
  }

  async function resolveFace(wanted: Loose): Promise<string> {
    const raw = String(wanted ?? '').trim();
    if (raw.length > 20 || raw.includes('_')) return raw;
    const list = await faceList();
    if (!raw || /^\d{1,3}$/.test(raw)) {
      const hit = list[Number(raw || '1') - 1];
      if (!hit) throw new Error(`没有第 ${raw || 1} 个收藏表情（一共 ${list.length} 个）`);
      return hit.id;
    }
    const key = raw.toLowerCase();
    const hit = list.find(face => face.desc.toLowerCase().includes(key))
      ?? list.find(face => [...key].filter(char => char.trim()).every(char => face.desc.toLowerCase().includes(char)))
      ?? (FACE_ALIASES[raw] ?? []).map(alias => list.find(face => face.desc.includes(alias))).find(Boolean);
    if (!hit) throw new Error(`没有跟「${raw}」对得上的收藏表情；现有：${list.map(face => face.desc).join(' / ')}`);
    return hit.id;
  }

  function buildClient(): OneBotWsClient {
    const bot = new OneBotWsClient({
      url: opts.wsUrl || DEFAULT_WS_URL,
      ...(opts.accessToken ? { accessToken: String(opts.accessToken) } : {}),
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
    });
    bot.onOpen = () => {
      if (client !== bot) return;
      setState('online');
      log('info', `WS 已连接 ${bot.url}`);
    };
    bot.onClose = info => {
      if (client !== bot) return;
      setState('connecting');
      log('warn', `WS 关闭 code=${info?.code ?? '?'} reason=${info?.reason ?? '?'}（将自动重连）`);
    };
    bot.onError = error => {
      if (client === bot) log('error', `WS 错误: ${error?.message ?? String(error)}`);
    };
    bot.onEvent = event => { if (client === bot) dispatchEvent(event); };
    return bot;
  }

  return {
    async start() {
      if (client) return;
      lastHeartbeatOnline = undefined;
      setState('connecting');
      let bot: OneBotWsClient;
      try {
        bot = buildClient();
      } catch (error) {
        setState('closed');
        log('error', `创建 OneBot 客户端失败: ${(error as Loose)?.message ?? error}`);
        throw error;
      }
      client = bot;
      try {
        await bot.connect();
        log('info', '桥已启动');
      } catch (error) {
        if (client === bot) log('error', `首次连接失败: ${(error as Loose)?.message ?? error}（将按退避自动重连）`);
        throw error;
      }
    },

    async stop() {
      lastHeartbeatOnline = undefined;
      loginCache = undefined;
      const bot = client;
      client = null;
      if (bot) {
        try { bot.dispose(); } catch (error) { log('warn', `关闭 WS 时出错: ${(error as Loose)?.message ?? error}`); }
      }
      setState('closed');
    },

    async sendGroup(groupId: Loose, parts: Loose) {
      const id = Number(groupId);
      if (!Number.isFinite(id)) throw new Error(`sendGroup: 无效的群号 ${JSON.stringify(groupId ?? null)}`);
      return enqueueSend('group', id, parts);
    },

    async sendPrivate(userId: Loose, parts: Loose) {
      const id = Number(userId);
      if (!Number.isFinite(id)) throw new Error(`sendPrivate: 无效的 QQ 号 ${JSON.stringify(userId ?? null)}`);
      return enqueueSend('private', id, parts);
    },

    async getMessage(messageId: string): Promise<QqQuotedMessage> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取被引用的消息');
      const data = await withTimeout(client.call('get_msg', { message_id: Number(messageId) }), SEND_TIMEOUT_MS, '取被引用的消息');
      const message = data?.message ?? data?.raw_message ?? '';
      const rawType = data?.message_type;
      const messageType = rawType === 'group' || rawType === 'private' ? rawType : undefined;
      const groupId = data?.group_id != null && String(data.group_id) ? String(data.group_id) : undefined;
      const targetId = data?.target_id != null && String(data.target_id) ? String(data.target_id) : undefined;
      return {
        text: segmentsToText(message).replace(/\s+/g, ' ').trim(),
        userId: String(data?.user_id ?? ''),
        name: String(data?.sender?.card || data?.sender?.nickname || ''),
        ...(messageType ? { messageType } : {}),
        ...(groupId ? { groupId } : {}),
        ...(targetId ? { targetId } : {}),
      };
    },

    async getRecordText(messageId: string): Promise<string> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取语音转写');
      const data = await withTimeout(client.call('get_record_text', { message_id: Number(messageId) }), SEND_TIMEOUT_MS, '取语音转写');
      return String(data?.text ?? '').trim();
    },

    async getImage(file: string): Promise<string> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取图');
      const { url, file_url: fileUrl } = (await withTimeout(client.call('get_image', { file }), SEND_TIMEOUT_MS, '取图')) ?? {};
      if (typeof url === 'string' && url) return url;
      if (typeof fileUrl === 'string' && fileUrl) return fileUrl;
      throw new Error('OneBot 未返回图片直链');
    },

    async sendCustomFace(emojiId: Loose, target: { groupId?: Loose; userId?: Loose }) {
      const { groupId, userId } = target ?? {};
      if ((groupId == null) === (userId == null)) throw new Error('sendCustomFace: 群号和 QQ 号必须且只能给一个');
      const emoji = await resolveFace(emojiId);
      return serial('发收藏表情', async bot => {
        const raw = await bot.request('send_custom_face', groupId != null ? { emoji_id: emoji, group_id: Number(groupId) } : { emoji_id: emoji, user_id: Number(userId) });
        return { messageId: String(raw?.data?.message_id ?? '') };
      });
    },

    async qzoneSnapshot(active: () => boolean) {
      const bot = client;
      return readQzone(async (action, params) => {
        if (!bot || bot !== client || !active()) throw new Error('空间检查已停止');
        return bot.call(action, params, SEND_TIMEOUT_MS);
      });
    },

    async publishQzone(content: string, options?: { images?: string[]; ugcRight?: number }) {
      return serial('发说说', async bot => {
        const raw = await bot.request('send_qzone_msg', { content, ugc_right: options?.ugcRight ?? 1, ...(options?.images?.length ? { images: options.images } : {}) });
        const data = raw?.data ?? raw;
        return { tid: String(data?.tid ?? ''), time: Number(data?.time ?? 0) };
      });
    },

    async getForwardMsg(id: string): Promise<Array<{ name: string; userId: string; text: string }>> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法展开合并转发');
      const data = await withTimeout(client.call('get_forward_msg', { id }), SEND_TIMEOUT_MS, '展开合并转发') as Loose;
      const rawNodes = Array.isArray(data?.messages) ? data.messages
        : Array.isArray(data?.message) ? data.message
          : Array.isArray(data) ? data : [];
      const items: Array<{ name: string; userId: string; text: string }> = [];
      for (const node of (rawNodes as Loose[]).slice(0, 20)) {
        const d = (node?.data && typeof node.data === 'object') ? node.data : node;
        const sender = (d?.sender && typeof d.sender === 'object') ? d.sender : {};
        const name = String(d?.name ?? d?.nickname ?? sender?.card ?? sender?.nickname ?? '');
        const userId = String(d?.uin ?? d?.user_id ?? sender?.user_id ?? '');
        const text = segmentsToText(d?.content ?? d?.message ?? node?.message ?? '').replace(/\s+/g, ' ').trim();
        if (text || name || userId) items.push({ name, userId, text });
      }
      return items;
    },

    async sendGroupForward(groupId: string, nodes: Array<{ userId?: string; nickname?: string; content: Loose }>): Promise<{ messageId: string }> {
      if (!Array.isArray(nodes) || !nodes.length) throw new Error('sendGroupForward: 至少要有一个节点');
      const gid = Number(groupId);
      if (!Number.isFinite(gid)) throw new Error(`sendGroupForward: 无效的群号 ${JSON.stringify(groupId ?? null)}`);
      if (!client) throw new Error('QQ 桥未启动或已停止，无法发合并转发');
      const me = await loginInfo();
      const messages = nodes.map(node => {
        const segments = buildSegments(node.content ?? '');
        const userId = Number(node.userId) || Number(me.userId);
        const nickname = String(node.nickname ?? '') || me.nickname || String(node.userId ?? me.userId);
        return { type: 'node', data: { user_id: userId, nickname, content: segments } };
      });
      return serial('发合并转发', async bot => {
        const data = await bot.call('send_group_forward_msg', { group_id: gid, messages });
        return { messageId: String(data?.message_id ?? '') };
      });
    },

    async getFile(fileId: string): Promise<string> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取文件');
      const data = await withTimeout(client.call('get_file', { file_id: String(fileId) }), 120_000, '取文件') as Loose;
      return String(data?.file ?? data?.base64 ?? data?.url ?? '');
    },

    async getGroupFileUrl(groupId: string, fileId: string, busid?: number | string): Promise<string> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取群文件链接');
      const params: Loose = { group_id: Number(groupId), file_id: String(fileId) };
      // OneBot v11 的群文件按文件夹分组，`busid` 就是那层的编号；缺了它，非根目录的文件取不到链接。
      if (busid !== undefined && busid !== '') {
        const numeric = Number(busid);
        params.busid = Number.isFinite(numeric) ? numeric : String(busid);
      }
      const data = await withTimeout(client.call('get_group_file_url', params), SEND_TIMEOUT_MS, '取群文件链接') as Loose;
      return String(data?.url ?? '');
    },

    async getPrivateFileUrl(userId: string, fileId: string, fileHash?: string): Promise<string> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取私聊文件链接');
      const params: Loose = { user_id: Number(userId), file_id: String(fileId) };
      // 离线文件接口在部分实现里还要 `file_hash`；带了就传，不带就按原样问。
      if (fileHash) params.file_hash = String(fileHash);
      const data = await withTimeout(client.call('get_private_file_url', params), SEND_TIMEOUT_MS, '取私聊文件链接') as Loose;
      return String(data?.url ?? '');
    },

    async getLoginInfo(): Promise<{ userId: string; nickname: string }> {
      return loginInfo();
    },

    async getGroupInfo(groupId: string): Promise<{ name: string }> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取群信息');
      const gid = Number(groupId);
      if (!Number.isFinite(gid)) throw new Error(`getGroupInfo: 无效的群号 ${JSON.stringify(groupId ?? null)}`);
      const data = await withTimeout(client.call('get_group_info', { group_id: gid }), SEND_TIMEOUT_MS, '取群信息') as Loose;
      return { name: String(data?.group_name ?? '').trim() };
    },

    async getGroupMemberInfo(groupId: string, userId: string): Promise<{ card: string; nickname: string }> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取群成员信息');
      const gid = Number(groupId);
      const uid = Number(userId);
      if (!Number.isFinite(gid) || !Number.isFinite(uid)) throw new Error('getGroupMemberInfo: 无效的群号或 QQ 号');
      const data = await withTimeout(client.call('get_group_member_info', { group_id: gid, user_id: uid }), SEND_TIMEOUT_MS, '取群成员信息') as Loose;
      return { card: String(data?.card ?? '').trim(), nickname: String(data?.nickname ?? '').trim() };
    },

    async getGroupHistory(groupId: string, count = 10, messageSeq?: string): Promise<QqHistoryRow[]> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法拉群历史记录');
      const gid = Number(groupId);
      if (!Number.isFinite(gid)) throw new Error(`getGroupHistory: 无效的群号 ${JSON.stringify(groupId ?? null)}`);
      const n = Math.max(1, Math.min(20, Math.trunc(count || 10)));
      const seqNum = messageSeq !== undefined && messageSeq !== '' ? Number(messageSeq) : NaN;
      const mapRows = (data: Loose): QqHistoryRow[] => {
        const list = Array.isArray(data?.messages) ? data.messages as Loose[] : [];
        return list.map(m => {
          const sender = (m?.sender && typeof m.sender === 'object') ? m.sender : {};
          const seq = Number(m?.message_seq ?? m?.seq);
          const id = String(m?.message_id ?? '');
          const idNum = Number(m?.message_id);
          if (Number.isSafeInteger(seq) && seq > 0 && Number.isFinite(idNum) && id) {
            const key = `${gid}:${seq}`;
            if (seqToMsgId.size >= 1000 && !seqToMsgId.has(key)) {
              const first = seqToMsgId.keys().next().value;
              if (first !== undefined) seqToMsgId.delete(first);
            }
            seqToMsgId.set(key, idNum);
          }
          return {
            id,
            ...(Number.isSafeInteger(seq) && seq > 0 ? { seq } : {}),
            userId: String(m?.user_id ?? sender?.user_id ?? ''),
            name: String(sender?.card || sender?.nickname || ''),
            time: Number(m?.time ?? 0),
            text: segmentsToText(m?.message ?? m?.raw_message ?? '').replace(/\s+/g, ' ').trim(),
          };
        });
      };
      const fetchBy = async (anchor?: { key: 'message_seq' | 'message_id'; value: number }): Promise<QqHistoryRow[]> => {
        const params: Record<string, unknown> = { group_id: gid, count: n };
        if (anchor) params[anchor.key] = anchor.value;
        const data = await withTimeout(client!.call('get_group_msg_history', params), SEND_TIMEOUT_MS, '拉群历史记录') as Loose;
        return mapRows(data);
      };
      if (!Number.isFinite(seqNum)) return fetchBy();
      const msgIdAnchor = seqToMsgId.get(`${gid}:${seqNum}`) ?? seqNum;
      if (historyUsesMessageId) return fetchBy({ key: 'message_id', value: msgIdAnchor });
      const rows = await fetchBy({ key: 'message_seq', value: seqNum });
      // Adapters such as SnowLuma 2.4.2 ignore `message_seq` and return the latest page (including rows newer than seqNum);
      // detect that immediately and retry with `message_id` (#168).
      const ignoredSeq = rows.some(row => row.seq !== undefined && row.seq > seqNum);
      if (!ignoredSeq) return rows;
      historyUsesMessageId = true;
      return fetchBy({ key: 'message_id', value: msgIdAnchor });
    },

    async sendPoke(target: { groupId?: string; userId: string }): Promise<void> {
      const uid = Number(target?.userId);
      if (!Number.isFinite(uid)) throw new Error(`sendPoke: 无效的 QQ 号 ${JSON.stringify(target?.userId ?? null)}`);
      if (target?.groupId) {
        const gid = Number(target.groupId);
        if (!Number.isFinite(gid)) throw new Error(`sendPoke: 无效的群号 ${JSON.stringify(target.groupId)}`);
        await serial('群戳一戳', async bot => {
          try {
            await bot.call('group_poke', { group_id: gid, user_id: uid });
          } catch (error) {
            if (!(error instanceof OneBotApiError)) throw error;
            await bot.call('send_poke', { group_id: gid, user_id: uid });
          }
        });
        return;
      }
      await serial('私聊戳一戳', async bot => {
        try {
          await bot.call('friend_poke', { user_id: uid });
        } catch (error) {
          if (!(error instanceof OneBotApiError)) throw error;
          await bot.call('send_poke', { user_id: uid });
        }
      });
    },

    async deleteMessage(messageId: string): Promise<void> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法撤回消息');
      await withTimeout(client.call('delete_msg', { message_id: Number(messageId) }), SEND_TIMEOUT_MS, '撤回消息');
    },

    async setMsgEmojiLike(messageId: string, emojiId: string): Promise<void> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法贴表情回应');
      await withTimeout(client.call('set_msg_emoji_like', { message_id: Number(messageId), emoji_id: String(emojiId), set: true }), SEND_TIMEOUT_MS, '贴表情回应');
    },

    async getGroupMemberList(groupId: string): Promise<Array<{ userId: string; nickname: string; card: string; role: string }>> {
      if (!client) throw new Error('QQ 桥未启动或已停止，无法取群成员');
      const gid = Number(groupId);
      if (!Number.isFinite(gid)) throw new Error(`getGroupMemberList: 无效的群号 ${JSON.stringify(groupId ?? null)}`);
      const list = await withTimeout(client.call('get_group_member_list', { group_id: gid }), SEND_TIMEOUT_MS, '取群成员') as Loose;
      return ((Array.isArray(list) ? list : []) as Loose[]).map(m => ({
        userId: String(m?.user_id ?? ''),
        nickname: String(m?.nickname ?? ''),
        card: String(m?.card ?? ''),
        role: String(m?.role ?? 'member'),
      }));
    },

    getState(): BridgeState {
      return state;
    },

    __emitForTest(event: Loose) {
      dispatchEvent(event);
    },
  };
}
