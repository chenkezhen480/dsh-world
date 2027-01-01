// OneBot v11 纯协议编解码与事件归一化：无网络、无文件 I/O，便于单测。

/** OneBot 消息段对象。 */
export interface OneBotSegment {
  type: string;
  data: Record<string, unknown>;
}

/** 交付物里进出的都是未知形状的 JSON。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const CQ_REGEX = /\[CQ:([a-zA-Z0-9_.-]+)(?:,([^\]]*))?\]/g;

function escapeOutgoingText(value: unknown): string {
  return String(value ?? '').replace(/\[CQ:/gi, '[CQ：');
}

function cqUnescape(text: string): string {
  // Decode &amp; last so literal entity text like &amp;#91; is not decoded twice.
  return text.replaceAll('&#91;', '[').replaceAll('&#93;', ']').replaceAll('&amp;', '&');
}

function cqUnescapeParam(text: string): string {
  return cqUnescape(text.replaceAll('&#44;', ','));
}

function parseCQParams(raw: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (!raw) return params;
  for (const pair of raw.split(',')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    params[pair.slice(0, eq)] = cqUnescapeParam(pair.slice(eq + 1));
  }
  return params;
}

/** CQ 和数组消息共用同一标识，避免显示的占位与 get_forward_msg 读取的资源不一致。 */
export function forwardId(data?: Record<string, unknown>): string {
  for (const value of [data?.id, data?.resid, data?.res_id, data?.forward_id]) {
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
    if (typeof value === 'string' && /^[^\s\[\]\u0000-\u001f\u007f]+$/.test(value.trim())) return value.trim();
  }
  return '';
}

function segmentFromCq(type: string, data: Record<string, string>): OneBotSegment {
  switch (type) {
    case 'text':
      return { type: 'text', data: { text: data.text ?? '' } };
    case 'face': {
      const out: Record<string, unknown> = { id: String(data.id ?? '0') };
      if (data.resultId !== undefined) out.resultId = data.resultId;
      if (data.large === 'true' || data.large === '1') out.large = true;
      else if (data.large === 'false' || data.large === '0') out.large = false;
      return { type: 'face', data: out };
    }
    case 'at': {
      if (data.qq === 'all') return { type: 'at', data: { qq: 'all' } };
      const qq = Number(data.qq);
      if (Number.isFinite(qq) && qq > 0) {
        const out: Record<string, unknown> = { qq: String(qq) };
        if (data.name) out.name = data.name;
        if (data.uid) out.uid = data.uid;
        return { type: 'at', data: out };
      }
      return { type, data };
    }
    case 'reply': {
      const { message, ...metadata } = data;
      if (message !== undefined) return { type: 'reply', data: { ...metadata, message } };
      return { type: 'reply', data: { id: String(data.id ?? '0') } };
    }
    case 'image': {
      const out: Record<string, unknown> = { file: data.file ?? data.url ?? '' };
      if (data.url !== undefined) out.url = data.url;
      if (data.type === 'flash') out.type = 'flash';
      if (data.summary !== undefined) out.summary = data.summary;
      return { type: 'image', data: out };
    }
    case 'record': {
      const out: Record<string, unknown> = { file: data.file ?? data.url ?? '' };
      if (data.url !== undefined) out.url = data.url;
      return { type: 'record', data: out };
    }
    case 'video': {
      const out: Record<string, unknown> = { file: data.file ?? data.url ?? '' };
      if (data.url !== undefined) out.url = data.url;
      if (data.thumb !== undefined) out.thumb = data.thumb;
      return { type: 'video', data: out };
    }
    case 'json':
      return { type: 'json', data: { data: data.data ?? '' } };
    case 'xml':
      return { type: 'xml', data: { data: data.data ?? '', ...(data.id !== undefined ? { id: data.id } : {}) } };
    case 'poke':
      return { type: 'poke', data: { type: data.type ?? data.id ?? '0', ...(data.id !== undefined ? { id: data.id } : {}) } };
    case 'forward': {
      const id = forwardId(data);
      return { type: 'forward', data: { id, res_id: id, forward_id: id } };
    }
    default:
      return { type, data };
  }
}

/** Parse a OneBot CQ-encoded string into normalized message segments. */
export function parseSegments(input: string): OneBotSegment[] {
  const out: OneBotSegment[] = [];
  let lastIndex = 0;
  for (const match of input.matchAll(CQ_REGEX)) {
    const index = match.index ?? 0;
    if (index > lastIndex) out.push({ type: 'text', data: { text: cqUnescape(input.slice(lastIndex, index)) } });
    out.push(segmentFromCq(match[1]!, parseCQParams(match[2] ?? '')));
    lastIndex = index + match[0].length;
  }
  if (lastIndex < input.length) out.push({ type: 'text', data: { text: cqUnescape(input.slice(lastIndex)) } });
  return out;
}

/** Convert incoming OneBot message segments (or CQ string) into readable plain text. */
export function segmentsToText(message: Loose): string {
  const list = toSegmentArray(message);
  const out: string[] = [];
  for (const seg of list) {
    const d: Loose = seg?.data ?? {};
    switch (seg?.type) {
      case 'text': out.push(String(d.text ?? '')); break;
      case 'at': out.push(d.qq === 'all' ? '@全体成员' : `@${d.qq ?? ''}`); break;
      case 'face': out.push(`[表情${d.id ?? ''}]`); break;
      case 'mface': out.push(`[表情${d.summary ? `:${d.summary}` : ''}]`); break;
      case 'image': out.push('[图片]'); break;
      case 'record': out.push(d.file ? `[语音 file=${d.file}]` : '[语音]'); break;
      case 'video': out.push('[视频]'); break;
      case 'file': out.push(`[文件${d.name ?? ''}]`); break;
      case 'reply': out.push(d.id != null ? `[引用消息 id=${String(d.id)}]` : '[引用消息]'); break;
      case 'json': out.push('[卡片消息]'); break;
      case 'markdown': out.push(String(d.text ?? d.content ?? '[Markdown]')); break;
      case 'forward': {
        const fid = forwardId(d);
        out.push(fid ? `[转发消息 id=${fid}]` : '[转发消息]');
        break;
      }
      default: out.push(`[${seg?.type ?? '未知'}]`); break;
    }
  }
  return out.join('').trim();
}

function toSegmentArray(message: Loose): OneBotSegment[] {
  if (Array.isArray(message)) return message;
  if (typeof message === 'string') {
    try { return parseSegments(message); } catch { return []; }
  }
  if (message && typeof message === 'object') return [message];
  return [];
}

/** Normalize an incoming OneBot message event into qq-native's incoming shape. */
export function normalizeMessageEvent(event: Loose) {
  const messageType = event?.message_type;
  if (messageType !== 'group' && messageType !== 'private') return null;
  const sender = (event?.sender && typeof event.sender === 'object') ? event.sender : {};
  const segments = toSegmentArray(event?.message);
  return {
    kind: messageType as 'group' | 'private',
    groupId: messageType === 'group' ? String(event?.group_id ?? '') : null,
    userId: String(event?.user_id ?? sender.user_id ?? ''),
    messageId: String(event?.message_id ?? ''),
    selfId: String(event?.self_id ?? ''),
    time: Number(event?.time ?? 0),
    rawMessage: String(event?.raw_message ?? ''),
    text: segmentsToText(segments),
    segments,
    sender: {
      userId: String(sender.user_id ?? event?.user_id ?? ''),
      nickname: String(sender.nickname ?? ''),
      card: sender.card != null ? String(sender.card) : null,
      role: sender.role != null ? String(sender.role) : null,
    },
  };
}

/** Map OneBot notice_type / sub_type variants into canonical notice types. */
export function normalizeNoticeType(event: Loose): string {
  const noticeType = String(event?.notice_type ?? '');
  const subType = String(event?.sub_type ?? '');
  if (noticeType === 'bot_status') {
    if (subType === 'online') return 'bot_online';
    if (subType === 'offline') return 'bot_offline';
    return 'other';
  }
  if (noticeType === 'poke' || noticeType === 'group_poke' || noticeType === 'friend_poke') return 'poke';
  if (noticeType === 'notify' && subType === 'poke') return 'poke';
  if (noticeType === 'group_increase' || noticeType === 'group_decrease'
    || noticeType === 'group_admin' || noticeType === 'group_recall'
    || noticeType === 'friend_recall' || noticeType === 'group_upload') return noticeType;
  return 'other';
}

/** Normalize an incoming OneBot notice event into qq-native's notice shape. */
export function normalizeNoticeEvent(event: Loose) {
  if (event?.post_type !== 'notice') return null;
  return {
    kind: 'notice' as const,
    type: normalizeNoticeType(event),
    noticeType: String(event?.notice_type ?? ''),
    subType: event?.sub_type != null ? String(event.sub_type) : null,
    groupId: event?.group_id != null ? String(event.group_id) : null,
    userId: event?.user_id != null ? String(event.user_id) : null,
    targetId: event?.target_id != null ? String(event.target_id) : null,
    operatorId: event?.operator_id != null ? String(event.operator_id) : null,
    messageId: event?.message_id != null ? String(event.message_id) : null,
    selfId: String(event?.self_id ?? ''),
    time: Number(event?.time ?? 0),
    raw: event,
  };
}

/** Normalize an incoming OneBot request event (friend/group add or invite). */
export function normalizeRequestEvent(event: Loose) {
  if (event?.post_type !== 'request') return null;
  const requestType = event?.request_type;
  if (requestType !== 'friend' && requestType !== 'group') return null;
  return {
    kind: 'request' as const,
    requestType: requestType as 'friend' | 'group',
    subType: event?.sub_type != null ? String(event.sub_type) : null,
    groupId: event?.group_id != null ? String(event.group_id) : null,
    userId: String(event?.user_id ?? ''),
    comment: String(event?.comment ?? ''),
    flag: String(event?.flag ?? ''),
    selfId: String(event?.self_id ?? ''),
    time: Number(event?.time ?? 0),
    raw: event,
  };
}


/** Read a required field from an outbound part or throw a descriptive error. */
export function requirePartField(part: Loose, field: string, kind: string): unknown {
  const value = part?.[field];
  if (value == null || value === '') throw new Error(`parts[${kind}] 缺少必填字段 "${field}"`);
  return value;
}

/** Build validated OneBot v11 message segments from outbound parts. */
export function buildSegments(parts: Loose): OneBotSegment[] {
  const list = typeof parts === 'string' ? [{ type: 'text', text: parts }] : parts;
  if (!Array.isArray(list)) throw new Error(`parts 必须是数组或字符串，得到 ${typeof parts}`);
  if (list.length === 0) throw new Error('parts 不能为空');
  const segments: OneBotSegment[] = [];
  let hasReply = false;
  for (const part of list) {
    if (typeof part === 'string') {
      if (part) segments.push({ type: 'text', data: { text: escapeOutgoingText(part) } });
      continue;
    }
    if (!part || typeof part !== 'object') {
      throw new Error(`parts 元素必须是对象或字符串，得到 ${typeof part}`);
    }
    switch (part.type) {
      case 'text':
        if (part.text) segments.push({ type: 'text', data: { text: escapeOutgoingText(part.text) } });
        break;
      case 'at':
        segments.push({ type: 'at', data: { qq: String(requirePartField(part, 'qq', 'at')) } });
        break;
      case 'reply':
        if (hasReply) throw new Error('Message segment "reply" can only appear once in a chain');
        hasReply = true;
        segments.push({ type: 'reply', data: { id: String(requirePartField(part, 'id', 'reply')) } });
        break;
      case 'image':
        segments.push({ type: 'image', data: { file: String(requirePartField(part, 'file', 'image')) } });
        break;
      case 'face':
        segments.push({ type: 'face', data: { id: String(requirePartField(part, 'id', 'face')) } });
        break;
      case 'record':
        segments.push({ type: 'record', data: { file: String(requirePartField(part, 'file', 'record')) } });
        break;
      case 'video':
        segments.push({ type: 'video', data: { file: String(requirePartField(part, 'file', 'video')) } });
        break;
      case 'file':
        throw new Error('parts 里的 file 段要先摘出来单独上传（enqueueSend 会自动处理），不能混进消息段');
      default:
        throw new Error(`不支持的 parts 段类型「${part?.type ?? '(空)'}」，支持 text / at / reply / image / face / record / video / file`);
    }
  }
  if (!segments.length) throw new Error('消息段为空（parts 没有产生任何可发送内容）');
  return segments;
}
