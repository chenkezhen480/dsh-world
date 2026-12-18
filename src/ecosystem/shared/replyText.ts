import { IDENTITY_HEADER_LINE } from 'dsh-world-core/internal/channelIdentity';
import { isTimeNotice } from 'dsh-world-core/internal/timeContext';

export const INVISIBLE_ONLY = /^[\s\u200B-\u200D\u2060\uFEFF]*$/;

/**
 * Lines the host injects into a turn that must never reach an external channel: the time sample, the browser time-zone note and the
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

