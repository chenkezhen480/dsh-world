/**
 * Telegram 回复的纯函数：拆气泡、切超长、媒体标记解析（M1，不接发送）。
 *
 * v6 §3.2 出站约定：
 * - 按空行分段，一条 ≤4096 字（按 Unicode 码点）。
 * - >8 段时余下并入第 8 条；第 8 条仍超长继续拆（允许总数 >8，不丢内容）。
 * - 单个超长段落无空行也要硬切。
 * - 同一段内连续 2 行及以上 `[[img:路径]]` 合并 sendMediaGroup（≤10 张），单条 sendPhoto；
 *   caption 取第一条行内文本。
 * - 气泡间隔 2500–6000ms（对齐微信 natural 档）。
 */
import { TELEGRAM_CAPTION_LIMIT, TELEGRAM_TEXT_LIMIT } from './api.ts';

/** 空行分段后最多保留的条数；超出的段并入第 8 条（v6 §3.2）。 */
export const MAX_REPLY_BUBBLES = 8;
/** 气泡之间的停顿范围（毫秒）。 */
export const BUBBLE_DELAY_MIN_MS = 2500;
export const BUBBLE_DELAY_MAX_MS = 6000;
/** sendMediaGroup 一组最多几张（v6 §3.2）。 */
export const MAX_MEDIA_GROUP = 10;

/** 把 Markdown 围栏代码块和行内代码暂存成不可命中的占位符，避免把示例里的 `[[quote]]` 当控制标记。 */
function shieldMarkdownCode(input: string): { text: string; restore(value: string): string } {
  let prefix = '\uE000';
  while (input.includes(prefix)) prefix += '\uE000';
  const blocks: string[] = [];
  let masked = '';
  let cursor = 0;
  const save = (start: number, end: number): void => {
    masked += input.slice(cursor, start) + `${prefix}${blocks.length}\uE001`;
    blocks.push(input.slice(start, end));
    cursor = end;
  };

  let fence: { marker: string; start: number } | undefined;
  for (const match of input.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    const marker = match[1]!;
    const rest = match[2]!;
    if (!fence) {
      if (marker[0] === '`' && rest.includes('`')) continue;
      fence = { marker, start: match.index };
    } else if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && !rest.trim()) {
      save(fence.start, match.index + match[0].length);
      fence = undefined;
    }
  }
  if (fence) save(fence.start, input.length);
  masked += input.slice(cursor);

  masked = masked.replace(/(`+)([^`\r\n]*?)\1/g, span => {
    const token = `${prefix}${blocks.length}\uE001`;
    blocks.push(span);
    return token;
  });
  const tokenPattern = new RegExp(`${prefix}(\\d+)\uE001`, 'g');
  return {
    text: masked,
    restore: value => value.replace(tokenPattern, (_token, index: string) => blocks[Number(index)]!),
  };
}

/**
 * 取出模型回复里主动写的 `[[quote]]`：返回去掉控制标记后的正文与是否要求引用。
 * 代码块和行内代码里的写法是示例，原样保留，也不触发引用；没有真正的标记时正文逐字不变。
 */
export function extractReplyQuote(input: string): { text: string; quote: boolean } {
  if (!input.includes('[[quote]]')) return { text: input, quote: false };
  const code = shieldMarkdownCode(input);
  let quote = false;
  const text = code.text.replace(/\[\[quote\]\]/g, () => {
    quote = true;
    return '';
  });
  return quote ? { text: code.restore(text), quote: true } : { text: input, quote: false };
}

/** 2500–6000ms 的随机停顿（对齐微信 natural 档）；注入 random 方便测试。 */
export function bubbleDelayMs(random: () => number = Math.random): number {
  const raw = random();
  const value = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1) : 0;
  return Math.round(BUBBLE_DELAY_MIN_MS + value * (BUBBLE_DELAY_MAX_MS - BUBBLE_DELAY_MIN_MS));
}

const CUT_PUNCTUATION = new Set([...'。！？!?；;，,、）)」』】']);
const CUT_FLOOR_RATIO = 0.6;

/**
 * 把一段超长文本切成 ≤limit 码点的若干条。优先在换行处断，其次句末标点，再次空格，最后硬切。
 * 不 trim、不吞字符，拼回去逐字等于原文。还会避免把 `[[img:…]]` 这类标记从中间切断。
 */
export function cutLongText(text: string, limit = TELEGRAM_TEXT_LIMIT): string[] {
  const chars = Array.from(text);
  if (chars.length <= limit) return [text];
  const floor = Math.floor(limit * CUT_FLOOR_RATIO);
  const chunks: string[] = [];
  let start = 0;
  while (chars.length - start > limit) {
    const window = chars.slice(start, start + limit);
    let cut = -1;
    for (let i = window.length - 1; i >= floor; i--) {
      if (window[i] === '\n') { cut = i + 1; break; }
    }
    if (cut < 0) {
      for (let i = window.length - 1; i >= floor; i--) {
        if (CUT_PUNCTUATION.has(window[i]!)) { cut = i + 1; break; }
      }
    }
    if (cut < 0) {
      for (let i = window.length - 1; i >= 0; i--) {
        if (window[i] === ' ') { cut = i + 1; break; }
      }
    }
    if (cut <= 0) cut = limit;
    cut = avoidMarkerCut(window, cut);
    chunks.push(window.slice(0, cut).join(''));
    start += cut;
  }
  chunks.push(chars.slice(start).join(''));
  return chunks;
}

/** 切点落在一个还没闭合的 `[[` 标记里时，退到该标记开头再切。 */
function avoidMarkerCut(window: string[], cut: number): number {
  if (cut <= 0 || cut >= window.length) return cut;
  const before = window.slice(0, cut).join('');
  const open = before.lastIndexOf('[[');
  if (open < 0) return cut;
  if (before.lastIndexOf(']]') > open) return cut;
  const moveTo = Array.from(before.slice(0, open)).length;
  return moveTo > 0 ? moveTo : cut;
}

/**
 * 拆回复气泡：按空行分段，每段再切成 ≤limit 码点；>8 段时把第 8 段起全部并成第 8 条，
 * 并完还超长就继续切（总数可 >8，不丢内容）。
 */
export function splitReplyBubbles(text: string, limit = TELEGRAM_TEXT_LIMIT): string[] {
  if (typeof text !== 'string') throw new TypeError('text 必须是字符串');
  const normalized = text.replace(/\r\n?/g, '\n');
  const paragraphs = normalized
    .split(/\n[ \t]*\n+/)
    .map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph.length > 0);
  if (paragraphs.length === 0) return [];
  const capped = paragraphs.length > MAX_REPLY_BUBBLES
    ? [...paragraphs.slice(0, MAX_REPLY_BUBBLES - 1), paragraphs.slice(MAX_REPLY_BUBBLES - 1).join('\n\n')]
    : paragraphs;
  return capped.flatMap(paragraph => cutLongText(paragraph, limit));
}

export type ReplyMarkerType = 'img' | 'file' | 'voice' | 'video' | 'sticker';

export interface ReplyMarker {
  type: ReplyMarkerType;
  value: string;
  /** UTF-16 下标，与 String.prototype.slice 一致。 */
  start: number;
  end: number;
}

function markerPattern(): RegExp {
  return /\[\[(img|file|voice|video|sticker):([^\[\]]+)\]\]/g;
}

/** 找出 `[[img:路径]]` / `[[file:路径]]` / `[[voice:路径]]` / `[[video:路径]]` / `[[sticker:名字]]`。 */
export function parseReplyMarkers(text: string): ReplyMarker[] {
  const markers: ReplyMarker[] = [];
  for (const match of text.matchAll(markerPattern())) {
    const value = (match[2] ?? '').trim();
    if (!value) continue;
    const start = match.index ?? 0;
    markers.push({ type: match[1] as ReplyMarkerType, value, start, end: start + match[0].length });
  }
  return markers;
}

export function stripReplyMarkers(text: string): string {
  return text.replace(markerPattern(), '');
}

/** 一条气泡计划要调用的发送动作（纯数据，不碰网络；M4 再接到 api）。 */
export type ReplySendStep =
  | { method: 'sendMessage'; text: string }
  | { method: 'sendPhoto'; path: string; caption?: string }
  | { method: 'sendMediaGroup'; paths: string[]; caption?: string }
  | { method: 'sendDocument'; path: string }
  | { method: 'sendVoice'; path: string }
  | { method: 'sendVideo'; path: string }
  | { method: 'sendSticker'; name: string };

function mediaStep(type: ReplyMarkerType, value: string): ReplySendStep {
  switch (type) {
    case 'img': return { method: 'sendPhoto', path: value };
    case 'file': return { method: 'sendDocument', path: value };
    case 'voice': return { method: 'sendVoice', path: value };
    case 'video': return { method: 'sendVideo', path: value };
    case 'sticker': return { method: 'sendSticker', name: value };
  }
}

/**
 * 一条气泡（已 ≤4096 码点）→ 发送步骤：
 * - 纯文字行累积后成一条 sendMessage；
 * - 连续「只含 [[img:]]」的行合并：≥2 张 → sendMediaGroup（每 10 张一组），1 张 → sendPhoto；
 *   这些行去掉标记后剩下的文字就是 caption（第一条行内文本优先），超过 1024 字就不做 caption、另发文字；
 * - 其他标记（file/voice/video/sticker）各成一步；夹在行里的文字另发 sendMessage，不丢。
 */
export function planBubbleSends(bubble: string): ReplySendStep[] {
  const lines = bubble.split('\n');
  const steps: ReplySendStep[] = [];
  let textLines: string[] = [];
  const flushText = () => {
    const text = textLines.join('\n').trim();
    if (text) steps.push({ method: 'sendMessage', text });
    textLines = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const markers = parseReplyMarkers(line);
    if (markers.length === 0) {
      textLines.push(line);
      i++;
      continue;
    }

    if (markers.every(marker => marker.type === 'img')) {
      let j = i;
      const paths: string[] = [];
      const captionParts: string[] = [];
      while (j < lines.length) {
        const lineMarkers = parseReplyMarkers(lines[j]!);
        if (lineMarkers.length === 0 || !lineMarkers.every(marker => marker.type === 'img')) break;
        for (const marker of lineMarkers) paths.push(marker.value);
        const remainder = stripReplyMarkers(lines[j]!).trim();
        if (remainder) captionParts.push(remainder);
        j++;
      }
      const captionText = (captionParts[0] ?? '').trim(); // caption 取第一条行内文本（v6 §3.2）
      let caption: string | undefined;
      if (captionText) {
        if (Array.from(captionText).length <= TELEGRAM_CAPTION_LIMIT) caption = captionText;
        else textLines.push(captionText); // 超 caption 上限就单发文字，不能悄悄截掉
      }
      flushText();
      if (paths.length === 1) {
        steps.push({ method: 'sendPhoto', path: paths[0]!, ...(caption === undefined ? {} : { caption }) });
      } else {
        for (let k = 0; k < paths.length; k += MAX_MEDIA_GROUP) {
          const chunk = paths.slice(k, k + MAX_MEDIA_GROUP);
          // sendMediaGroup 必须 2–10 张：11 张的尾块只有 1 张时改发 sendPhoto，否则 api 会 RangeError。
          if (chunk.length === 1) steps.push({ method: 'sendPhoto', path: chunk[0]!, ...(k === 0 && caption !== undefined ? { caption } : {}) });
          else steps.push({ method: 'sendMediaGroup', paths: chunk, ...(k === 0 && caption !== undefined ? { caption } : {}) });
        }
      }
      if (captionParts.length > 1) textLines.push(captionParts.slice(1).join('\n')); // 其余行内文字不丢，随后单发
      i = j;
      continue;
    }

    // 同一行里有非图片标记（或混着图片）：按出现顺序逐个成步，夹着的文字另发。
    let cursor = 0;
    for (const marker of markers) {
      const before = line.slice(cursor, marker.start);
      if (before.trim()) textLines.push(before);
      flushText();
      steps.push(mediaStep(marker.type, marker.value));
      cursor = marker.end;
    }
    const after = line.slice(cursor);
    if (after.trim()) textLines.push(after);
    i++;
  }
  flushText();
  return steps;
}

/** 整段回复的发送计划：先拆气泡（splitReplyBubbles），再逐条 planBubbleSends。 */
export function planReplySends(text: string): ReplySendStep[] {
  return splitReplyBubbles(extractReplyQuote(text).text).flatMap(planBubbleSends);
}
