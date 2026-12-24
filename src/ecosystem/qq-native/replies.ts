import { INVISIBLE_ONLY, stripHostNoise } from '../shared/replyText.ts';
export { stripHostNoise } from '../shared/replyText.ts';

/** One piece of a QQ message: text, reply, @, an image, a QQ face, a voice clip or a video (the segments `onebot-codec.ts` builds). A `file` part is not a segment: it is uploaded on its own. */
export type QqPart = { type: 'text'; text: string } | { type: 'reply'; id: string } | { type: 'at'; qq: string } | { type: 'image'; file: string } | { type: 'face'; id: string } | { type: 'record'; file: string } | { type: 'video'; file: string } | { type: 'file'; path: string };

/** What one of her answers becomes on QQ. */
export interface ReplyPlan {
  /** Messages to send in order, a pause apart: plain text is split at blank lines, like a person sending a few. */
  messages: (string | QqPart[])[];
  /** Saved stickers (`send_custom_face`): not segments, each goes out on its own. */
  stickers: string[];
  /** QQ Zone posts: not chat at all, published separately. */
  qzone: string[];
  /** Merged forwards (`send_group_forward_msg`): each node is the paragraph right before its `[[forward:群号]]`. */
  forwards: { groupId: string; content: string }[];
}

const MARK = /\[\[(img|face|at|reply|voice|video|file):([^[\]]+)\]\]/g;
const QUOTE_TAG = /\[\[quote\]\]/g;
const ACTION_MARK = /\[\[(sticker|qzone):([^[\]]+)\]\]/g;
const FORWARD_MARK = /\[\[forward:([^[\]]*)\]\]/g;
const SILENT_MARK = /\[\[(?:silent|noreply|不回|留空)\]\]/gi;
/** True when she explicitly asked to end this QQ turn silently without sending a text bubble. */
export function isSilentReply(raw: string): boolean {
  const text = stripHostNoise(raw);
  if (!text) return false;
  const stripped = text.replace(SILENT_MARK, '');
  return stripped !== text && INVISIBLE_ONLY.test(stripped);
}

function shieldFencedCode(input: string) {
  const text = input.replace(/\r\n/g, '\n');
  const blocks: string[] = [];
  let prefix = '\uE000';
  while (text.includes(prefix)) prefix += '\uE000';
  let masked = '';
  let cursor = 0;
  let fence: { marker: string; start: number } | undefined;
  const save = (start: number, end: number) => {
    masked += text.slice(cursor, start) + `${prefix}${blocks.length}\uE001`;
    blocks.push(text.slice(start, end));
    cursor = end;
  };
  for (const match of text.matchAll(/^ {0,3}(\x60{3,}|~{3,})([^\n]*)/gm)) {
    const marker = match[1]!;
    const rest = match[2]!;
    if (!fence) {
      if (marker[0] === '\x60' && rest.includes('\x60')) continue;
      fence = { marker, start: match.index };
    } else if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && !rest.trim()) {
      save(fence.start, match.index + match[0].length);
      fence = undefined;
    }
  }
  if (fence) save(fence.start, text.length);
  const token = new RegExp(`${prefix}(\\d+)\uE001`, 'g');
  return {
    text: masked + text.slice(cursor),
    restore: (value: string) => value.replace(token, (_token, index: string) => blocks[Number(index)]!),
  };
}

/**
 * 一条 QQ 文本消息的字数上限。中文按 UTF-8 三字节算，1500 字约 4.5KB，落在 QQ 单条文本常见的那条线上；
 * 表情这类四字节字符按字数算会低估，所以它是个保守值，不是精确的字节预算。
 */
export const MAX_MESSAGE_CHARS = 1_500;
/** 一条回复最多拆成几条：再长就不一条条排队发下去了，最后一条兜住剩下的全部内容。 */
export const MAX_MESSAGE_CHUNKS = 12;

const CUT_PUNCTUATION = new Set([...'。！？!?；;，,、）)」』】']);
const CUT_FLOOR_RATIO = 0.6;

/**
 * 把一段过长的纯文本拆成几条，按字数（码点）算。优先在换行处断，其次句末标点，再次空格，最后硬切。
 * 拆出来的段按顺序接回去必须逐字等于原句：不 trim、不吞空格和缩进、不吞空行，拆条只改变分几次发，
 * 不改变她说了什么。默认不再强行把余量塞进最后一条，以免单条超长被 QQ 整段拒收；调用方显式传入
 * `maxChunks` 时才限制条数。
 */
export function splitLongText(text: string, limit = MAX_MESSAGE_CHARS, maxChunks = Infinity): string[] {
  const chars = Array.from(text);
  if (chars.length <= limit) return [text];
  const floor = Math.floor(limit * CUT_FLOOR_RATIO);
  const chunks: string[] = [];
  let start = 0;
  while (chars.length - start > limit && chunks.length < maxChunks - 1) {
    const window = chars.slice(start, start + limit);
    let cut = window.lastIndexOf('\n');
    if (cut < floor) {
      for (let i = window.length - 1; i >= floor; i--) {
        if (CUT_PUNCTUATION.has(window[i]!)) { cut = i + 1; break; }
      }
    }
    if (cut < floor) {
      for (let i = window.length - 1; i >= 0; i--) {
        if (window[i] === ' ') { cut = i + 1; break; }
      }
    }
    if (cut <= 0) cut = limit;
    chunks.push(window.slice(0, cut).join(''));
    start += cut;
  }
  chunks.push(chars.slice(start).join(''));
  return chunks;
}

/** 仅当一条带标记消息里的文本合计超过 `limit` 时按字数拆成多条，短图文保持完整不分家。 */
function splitLongParts(parts: QqPart[], limit = MAX_MESSAGE_CHARS): QqPart[][] {
  let total = 0;
  for (const part of parts) if (part.type === 'text') total += Array.from(part.text).length;
  if (total <= limit) return [parts];
  const result: QqPart[][] = [];
  let current: QqPart[] = [];
  let currentChars = 0;
  const flush = () => {
    if (!current.length) return;
    result.push(current);
    current = [];
    currentChars = 0;
  };
  for (const part of parts) {
    if (part.type !== 'text') {
      current.push(part);
      continue;
    }
    const len = Array.from(part.text).length;
    if (currentChars + len <= limit) {
      current.push(part);
      currentChars += len;
      continue;
    }
    if (currentChars > 0) flush();
    const pieces = splitLongText(part.text, limit);
    for (let i = 0; i < pieces.length - 1; i++) {
      current.push({ type: 'text', text: pieces[i]! });
      flush();
    }
    const tail = pieces[pieces.length - 1]!;
    current.push({ type: 'text', text: tail });
    currentChars = Array.from(tail).length;
  }
  flush();
  return result;
}

export interface PlanReplyOptions {
  /** 按句末标点拆成多条短消息（屏蔽代码块与 URL，短句合并，上限 `MAX_MESSAGE_CHUNKS`）。 */
  splitSentences?: boolean;
}

const SENTENCE_PIECE_RE = /[^。！？!?…\n]+(?:[。！？!?…]+[”’」』》】）)"']*|$)/g;

/**
 * 把一段普通文本按换行与句末标点（`。！？!?…`，不切小数点与 URL）拆成多条短消息：
 * - 含围栏代码块占位符时不拆，保持代码完整；
 * - 少于 6 个字符的短句并回上一条，避免「嗯！」「好的。」单独刷屏；
 * - 总条数不超过 `maxChunks`，超出部分用换行合并进最后一条。
 */
export function splitIntoSentences(text: string, maxChunks = MAX_MESSAGE_CHUNKS): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (/\uE000+\d+\uE001/.test(trimmed)) return [trimmed];

  const urls: string[] = [];
  let uPrefix = '\uE002';
  while (trimmed.includes(uPrefix)) uPrefix += '\uE002';
  const masked = trimmed.replace(/https?:\/\/[^\s]+/g, url => {
    const token = `${uPrefix}${urls.length}\uE003`;
    urls.push(url);
    return token;
  });
  const urlTokenRe = new RegExp(`${uPrefix}(\\d+)\uE003`, 'g');
  const restoreUrls = (value: string) => value.replace(urlTokenRe, (_m, idx: string) => urls[Number(idx)]!);

  const rawPieces: string[] = [];
  for (const line of masked.split('\n')) {
    const cleanLine = line.trim();
    if (!cleanLine) continue;
    SENTENCE_PIECE_RE.lastIndex = 0;
    for (const match of cleanLine.matchAll(SENTENCE_PIECE_RE)) {
      const piece = restoreUrls(match[0]).trim();
      if (piece) rawPieces.push(piece);
    }
  }
  if (!rawPieces.length) return [trimmed];

  const merged: string[] = [];
  for (const piece of rawPieces) {
    if (merged.length > 0 && Array.from(piece).length < 6) {
      const prev = merged[merged.length - 1]!;
      const sep = /[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(piece) ? ' ' : '';
      merged[merged.length - 1] = prev + sep + piece;
    } else {
      merged.push(piece);
    }
  }
  if (merged.length <= maxChunks) return merged;
  const head = merged.slice(0, maxChunks - 1);
  head.push(merged.slice(maxChunks - 1).join('\n'));
  return head;
}

/**
 * 读她的回答。先摘出单独发送的 `[[sticker:…]]` 与 `[[qzone:…]]`，再按空行拆段；
 * 每段里的 `[[reply:id]]`、`[[img:路径]]`、`[[face:id]]`、`[[at:qq]]`、`[[voice:路径]]`、`[[video:路径]]`、`[[file:路径]]`
 * 成为该条消息的段（每段至多保留首个 `reply` 且置段首）；纯文本段保持字符串。双中括号不会误伤 markdown 链接。
 */
export function planReply(raw: string, options?: PlanReplyOptions): ReplyPlan {
  const code = shieldFencedCode(raw);
  const masked = stripHostNoise(code.text).replace(SILENT_MARK, '').trim();
  const stickers: string[] = [], qzone: string[] = [];
  let quote = false;
  const body = masked
    .replace(ACTION_MARK, (_full, kind: string, value: string) => {
      const trimmed = value.trim();
      if (trimmed) {
        if (kind === 'sticker') stickers.push(trimmed);
        else qzone.push(trimmed);
      }
      return '';
    })
    .replace(QUOTE_TAG, () => {
      quote = true;
      return '';
    });
  const messages: (string | QqPart[])[] = [];
  const forwards: { groupId: string; content: string }[] = [];
  for (const rawChunk of body.split(/\n{2,}/)) {
    let chunk = rawChunk.trim();
    if (!chunk) continue;
    FORWARD_MARK.lastIndex = 0;
    if (FORWARD_MARK.test(chunk)) {
      FORWARD_MARK.lastIndex = 0;
      let pos = 0;
      let rebuilt = '';
      for (const match of chunk.matchAll(FORWARD_MARK)) {
        const prefix = chunk.slice(pos, match.index);
        pos = match.index + match[0].length;
        const gid = (match[1] ?? '').trim();
        let forwardBody = prefix.trim();
        if (!forwardBody && messages.length > 0) {
          const prev = messages.pop()!;
          if (typeof prev === 'string') {
            forwardBody = prev.trim();
          } else {
            forwardBody = prev.map(p => (p.type === 'text' ? p.text : '')).join('').trim();
          }
          if (!forwardBody) messages.push(prev);
        }
        if (forwardBody) {
          forwards.push({ groupId: gid, content: forwardBody });
          rebuilt += gid ? `（以下内容已合并转发到群 ${gid}）` : '（以下内容已合并转发）';
        }
      }
      rebuilt += chunk.slice(pos);
      chunk = rebuilt.trim();
      if (!chunk) continue;
    }
    const parts: QqPart[] = [];
    let last = 0, marked = false, hasReply = false;
    for (const match of chunk.matchAll(MARK)) {
      if (match.index > last) parts.push({ type: 'text', text: chunk.slice(last, match.index) });
      last = match.index + match[0].length;
      const [, kind, rawVal = ''] = match, value = rawVal.trim();
      marked = true;
      if (kind === 'reply') {
        if (!hasReply && value) {
          hasReply = true;
          parts.unshift({ type: 'reply', id: value });
        }
        continue;
      }
      parts.push(kind === 'img' ? { type: 'image', file: value }
        : kind === 'face' ? { type: 'face', id: value }
          : kind === 'voice' ? { type: 'record', file: value }
            : kind === 'video' ? { type: 'video', file: value }
              : kind === 'file' ? { type: 'file', path: value }
                : { type: 'at', qq: value });
    }
    if (!marked) {
      messages.push(chunk);
      continue;
    }
    if (last < chunk.length) parts.push({ type: 'text', text: chunk.slice(last) });
    const kept = parts.filter(part => part.type !== 'text' || part.text.trim());
    if (kept.length) messages.push(kept);
  }
  // 拆条放在还原代码块之后：读者看到的是最终文本，长度也按最终文本算。
  // 短图文（文本 ≤ MAX_MESSAGE_CHARS）原样保留不分家；长段里的超长 text 同样按上限拆开避免整段被 QQ 拒收。
  const expanded: ReplyPlan['messages'] = [];
  for (const message of messages) {
    if (typeof message === 'string' && options?.splitSentences) {
      const budget = Math.max(1, MAX_MESSAGE_CHUNKS - expanded.length);
      expanded.push(...splitIntoSentences(message, budget));
    } else {
      expanded.push(message);
    }
  }
  const delivered: ReplyPlan['messages'] = [];
  for (const message of expanded) {
    if (typeof message === 'string') {
      delivered.push(...splitLongText(code.restore(message)));
    } else {
      const restored = message.map(part => part.type === 'text' ? { ...part, text: code.restore(part.text) } : part);
      delivered.push(...splitLongParts(restored));
    }
  }
  // [[quote]] 只挂在第一条消息头上：一条消息只能引用一次，放在拆条之后以免超长首段拆出后丢失引用或重排。
  // 不带 id 的空串在这里占位，发送时由 say() 补成她正在回的那一条的消息 id；那一轮没有来源消息就把这个段去掉。
  if (quote && delivered.length) {
    const head: QqPart[] = Array.isArray(delivered[0]) ? delivered[0]! : [{ type: 'text', text: delivered[0]! }];
    if (!head.some(part => part.type === 'reply')) {
      delivered[0] = [{ type: 'reply', id: '' }, ...head];
    }
  }
  return {
    messages: delivered,
    stickers, qzone,
    forwards: forwards.map(forward => ({ ...forward, content: code.restore(forward.content) })),
  };
}
