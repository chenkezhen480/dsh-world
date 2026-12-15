import { IDENTITY_HEADER_LINE } from '../shared/identity.ts';
import { isTimeNotice } from '../../timeContext.ts';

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
const QUOTE_TAG = /\[\[quote(?::([^[\]]*))?\]\]/g;
const ACTION_MARK = /\[\[(sticker|qzone):([^[\]]+)\]\]/g;
const FORWARD_MARK = /\[\[forward:([^[\]]*)\]\]/g;
const SILENT_MARK = /\[\[(?:silent|noreply|不回|留空)\]\]/gi;
const INVISIBLE_ONLY = /^[\s\u200B-\u200D\u2060\uFEFF]*$/;

/**
 * Lines the host injects into a turn that must never reach QQ: the time sample, the browser time-zone note and the
 * elapsed-time note. Matched by line prefix only, so a sentence of hers that merely mentions 时间 is left alone.
 */
const HOST_LINE = /^\s*(?:Time sampled|Browser time zone|Elapsed since|Elapsed from)\b/;
const HOST_REMINDER = /^[ \t]*<system-reminder>[ \t]*\n([\s\S]*?)^[ \t]*<\/system-reminder>[ \t]*(?:\n|$)/gm;

/** Transport refs that leak into her prose: `text">m00123` anywhere, a bare `m00123` at the end of a line. */
const HOST_FRAGMENT = /[ \t]*text">m\d{5}\b|[ \t]*\bm\d{5}[ \t]*$/gm;

/**
 * A tool call the model wrote out as text instead of calling (DeepSeek's `<｜DSML｜…>` markup, #35).
 * Complete closed blocks, self-closing tags and stray closing tags are removed individually so real prose
 * after a leaked block survives; only an unclosed opening tag cuts through to the end.
 */
const DSML_TAG = /<(\/?)[|｜]+\s*DSML\s*[|｜]+(?:\s*([a-z_][\w-]*)([^<>]*)>)?/gi;

function stripToolMarkup(text: string): string {
  const open: string[] = [];
  const prose: string[] = [];
  let offset = 0;
  for (const match of text.matchAll(DSML_TAG)) {
    if (!open.length) prose.push(text.slice(offset, match.index));
    offset = match.index + match[0].length;
    const [, closing, tag, attributes] = match;
    if (!tag) return prose.join('');
    const name = tag.toLowerCase();
    if (closing) {
      if (open.at(-1) === name) open.pop();
    } else if (!attributes?.trimEnd().endsWith('/')) {
      open.push(name);
    }
  }
  if (!open.length) prose.push(text.slice(offset));
  return prose.join('');
}

/**
 * The plugin's own recalled chat read back aloud (#35): a framing line (each carries 仅作引用数据) or a line that is
 * the recalled JSON (a role or a speakerId inside brackets).
 */
const RECALL_LINE = /仅作引用数据|^\s*[[{].*"(?:role|speakerId)"\s*:.*[}\]]\s*$/;

/**
 * A bare transcript role label. Stripped only when it stands inside a block of recall lines: standing alone, `user` or
 * `assistant` may be something she actually wrote, and dropping a line she meant to say is worse than letting a stray
 * label through (#35 的边界).
 */
const ROLE_LABEL = /^\s*(?:user|assistant)\s*$/;

/**
 * Drops the host's own bookkeeping, any copy of an incoming message's source header, a recalled chat read back, and
 * tool markup from an answer before it is sent. The paragraphs it empties are removed, so a reply that was only
 * plumbing sends nothing instead of a blank message.
 */
export function stripHostNoise(text: string): string {
  const lines = stripToolMarkup(text.replace(/\r\n/g, '\n')).replace(HOST_FRAGMENT, '')
    .replace(HOST_REMINDER, (block, body: string) => {
      const lines = body.trim().split('\n');
      return lines.every(line => HOST_LINE.test(line) || isTimeNotice(line)) ? '' : block;
    }).split('\n');
  const effects = lines.map(line => RECALL_LINE.test(line));
  // 复述出来的那份记录带着来源头（【消息来源 {…}】），它跟记录是一块儿的，算进同一段。
  const recall = lines.map((line, index) => effects[index] || IDENTITY_HEADER_LINE.test(line.trim()));
  const nearRecall = (index: number): boolean => {
    for (let back = index - 1; back >= 0; back--) {
      if (!lines[back]!.trim()) break;
      if (recall[back]) return true;
    }
    for (let ahead = index + 1; ahead < lines.length; ahead++) {
      if (!lines[ahead]!.trim()) break;
      if (recall[ahead]) return true;
    }
    return false;
  };
  const kept = lines.filter((line, index) => {
    if (HOST_LINE.test(line) || isTimeNotice(line) || IDENTITY_HEADER_LINE.test(line.trim()) || recall[index]) return false;
    // 孤零零一行 user / assistant 可能是她自己写的，只有紧挨着复述记录时才当成记录里的角色标签。
    return !ROLE_LABEL.test(line) || !nearRecall(index);
  });
  const cleaned = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return INVISIBLE_ONLY.test(cleaned) ? '' : cleaned;
}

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
 * 不改变她说了什么。超过 `maxChunks` 时最后一条带着剩下的全部内容（宁可让 QQ 拒一条，也不截掉话）。
 */
export function splitLongText(text: string, limit = MAX_MESSAGE_CHARS, maxChunks = MAX_MESSAGE_CHUNKS): string[] {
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

/**
 * 读她的回答。先摘出单独发送的 `[[sticker:…]]` 与 `[[qzone:…]]`，再按空行拆段；
 * 每段里的 `[[reply:id]]`、`[[img:路径]]`、`[[face:id]]`、`[[at:qq]]`、`[[voice:路径]]`、`[[video:路径]]`、`[[file:路径]]`
 * 成为该条消息的段（每段至多保留首个 `reply` 且置段首）；纯文本段保持字符串。双中括号不会误伤 markdown 链接。
 */
export function planReply(raw: string): ReplyPlan {
  const code = shieldFencedCode(raw);
  const masked = stripHostNoise(code.text).replace(SILENT_MARK, '').trim();
  const stickers: string[] = [], qzone: string[] = [], quotes: string[] = [];
  const body = masked
    .replace(ACTION_MARK, (_full, kind: string, value: string) => {
      const trimmed = value.trim();
      if (trimmed) {
        if (kind === 'sticker') stickers.push(trimmed);
        else qzone.push(trimmed);
      }
      return '';
    })
    .replace(QUOTE_TAG, (_full, quoteRaw = '') => {
      quotes.push(String(quoteRaw).trim());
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
  // 拆条放在还原代码块之后：读者看到的是最终文本，长度也按最终文本算。纯文本段才拆，
  // 带图片/语音的段本来就不长，拆开只会把一条消息里的图和字分家。
  const delivered: ReplyPlan['messages'] = [];
  for (const message of messages) {
    if (typeof message === 'string') {
      delivered.push(...splitLongText(code.restore(message)));
    } else {
      delivered.push(message.map(part => part.type === 'text' ? { ...part, text: code.restore(part.text) } : part));
    }
  }
  // [[quote]] 只挂在第一条消息头上：一条消息只能引用一次，放在拆条之后以免超长首段拆出后丢失引用或重排。
  // 不带 id 的空串在这里占位，发送时由 say() 补成她正在回的那一条的消息 id；那一轮没有来源消息就把这个段去掉。
  if (quotes.length && delivered.length) {
    const id = quotes[0]!;
    const head: QqPart[] = Array.isArray(delivered[0]) ? delivered[0]! : [{ type: 'text', text: delivered[0]! }];
    if (!head.some(part => part.type === 'reply')) {
      delivered[0] = [{ type: 'reply', id }, ...head];
    }
  }
  return {
    messages: delivered,
    stickers, qzone,
    forwards: forwards.map(forward => ({ ...forward, content: code.restore(forward.content) })),
  };
}
