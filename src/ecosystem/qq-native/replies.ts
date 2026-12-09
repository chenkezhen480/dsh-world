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
const ACTION_MARK = /\[\[(sticker|qzone):([^[\]]+)\]\]/g;
const FORWARD_MARK = /\[\[forward:([^[\]]*)\]\]/g;
const SILENT_MARK = /\[\[(?:silent|noreply|不回|留空)\]\]/gi;
const INVISIBLE_ONLY = /^[\s\u200B-\u200D\u2060\uFEFF]*$/;

/**
 * Lines the host injects into a turn that must never reach QQ: the time sample, the browser time-zone note and the
 * elapsed-time note. Matched by line prefix only, so a sentence of hers that merely mentions 时间 is left alone.
 */
const HOST_LINE = /^\s*(?:Time sampled|Browser time zone|Elapsed since|Elapsed from)\b/;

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
  const lines = stripToolMarkup(text.replace(/\r\n/g, '\n')).replace(HOST_FRAGMENT, '').split('\n');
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
 * 读她的回答。先摘出单独发送的 `[[sticker:…]]` 与 `[[qzone:…]]`，再按空行拆段；
 * 每段里的 `[[reply:id]]`、`[[img:路径]]`、`[[face:id]]`、`[[at:qq]]`、`[[voice:路径]]`、`[[video:路径]]`、`[[file:路径]]`
 * 成为该条消息的段（每段至多保留首个 `reply` 且置段首）；纯文本段保持字符串。双中括号不会误伤 markdown 链接。
 */
export const MAX_MESSAGE_CHARS = 1_500;

/**
 * Splits an overlong plain-text reply into chunks within `limit` Unicode code points,
 * preferring newline boundaries, then sentence punctuation/whitespace.
 */
export function splitLongText(text: string, limit = MAX_MESSAGE_CHARS): string[] {
  const chars = Array.from(text);
  if (chars.length <= limit) return [text];
  const chunks: string[] = [];
  let current = '';
  let currentLen = 0;
  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push(trimmed);
    current = '';
    currentLen = 0;
  };
  for (const line of text.split('\n')) {
    const lineChars = Array.from(line);
    const sepLen = current ? 1 : 0;
    if (currentLen + sepLen + lineChars.length <= limit) {
      current = current ? `${current}\n${line}` : line;
      currentLen += sepLen + lineChars.length;
      continue;
    }
    if (current) pushCurrent();
    if (lineChars.length <= limit) {
      current = line;
      currentLen = lineChars.length;
      continue;
    }
    let pos = 0;
    while (pos < lineChars.length) {
      const remaining = lineChars.length - pos;
      if (remaining <= limit) {
        current = lineChars.slice(pos).join('');
        currentLen = remaining;
        break;
      }
      const floor = pos + Math.floor(limit * 0.6);
      let cut = pos + limit;
      for (let i = pos + limit; i >= floor; i--) {
        const ch = lineChars[i - 1]!;
        if ('。！？!?；;\n '.includes(ch)) {
          cut = i;
          break;
        }
      }
      const piece = lineChars.slice(pos, cut).join('').trim();
      if (piece) chunks.push(piece);
      pos = cut;
      while (pos < lineChars.length && lineChars[pos] === ' ') pos += 1;
    }
  }
  pushCurrent();
  return chunks.length ? chunks : [text];
}

export function planReply(raw: string): ReplyPlan {
  const code = shieldFencedCode(raw);
  const masked = stripHostNoise(code.text).replace(SILENT_MARK, '').trim();
  const stickers: string[] = [], qzone: string[] = [];
  const body = masked.replace(ACTION_MARK, (_full, kind: string, value: string) => {
    const trimmed = value.trim();
    if (trimmed) {
      if (kind === 'sticker') stickers.push(trimmed);
      else qzone.push(trimmed);
    }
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
  const restoredMessages: ReplyPlan['messages'] = [];
  for (const message of messages) {
    if (typeof message === 'string') {
      const restored = code.restore(message);
      for (const piece of splitLongText(restored)) restoredMessages.push(piece);
    } else {
      restoredMessages.push(message.map(part => part.type === 'text' ? { ...part, text: code.restore(part.text) } : part));
    }
  }
  return {
    messages: restoredMessages,
    stickers, qzone,
    forwards: forwards.map(forward => ({ ...forward, content: code.restore(forward.content) })),
  };
}
