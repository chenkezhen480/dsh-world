import { forwardId, segmentsToText, type OneBotSegment } from './onebot-codec.ts';

const MAX_FORWARD_SEGMENTS = 4;
const MAX_FORWARD_NODE_CHARS = 200;
const MAX_FORWARD_CHARS = 1_500;

export interface ForwardNode { name: string; userId: string; text: string }

function preview(nodes: ForwardNode[], limit: number): string {
  if (!nodes.length) return '[转发消息（内容为空）]';
  const lines = nodes.map(node => {
    const who = node.name || (node.userId ? `QQ ${node.userId}` : '某人');
    const chars = Array.from(node.text);
    const snippet = chars.length > MAX_FORWARD_NODE_CHARS
      ? `${chars.slice(0, MAX_FORWARD_NODE_CHARS).join('')}…（已截断，原文共 ${chars.length} 字）`
      : node.text;
    return `- ${who}: ${snippet || '（空消息）'}`;
  });
  const head = `【合并转发（共 ${nodes.length} 条）】\n`;
  const tail = '\n【合并转发结束】';
  const joined = `${head}${lines.join('\n')}${tail}`;
  const chars = Array.from(joined);
  if (chars.length <= limit) return joined;
  const notice = `\n…（合并转发已截断，展开后共 ${chars.length} 字）${tail}`;
  return chars.slice(0, limit - Array.from(notice).length).join('') + notice;
}

/** 只从协议段读取资源 ID。先定位再拼接，避免把节点里的占位符当成下一份转发。 */
function forwardSlots(text: string, segments: readonly Partial<OneBotSegment>[]) {
  const slots: Array<{ id: string; start: number; end: number }> = [];
  let cursor = 0;
  for (const segment of segments) {
    // 手打的同名占位符也要留在原位。
    if (segment?.type === 'text' || segment?.type === 'markdown') {
      const literal = segmentsToText([segment]);
      const at = text.indexOf(literal, cursor);
      if (at >= 0) cursor = at + literal.length;
    }
    if (segment?.type !== 'forward') continue;
    const id = forwardId(segment.data);
    if (!id) continue;
    const mark = segmentsToText([segment]);
    const start = text.indexOf(mark, cursor);
    // 传输层只给了结构段、没写占位时，插入预览并保留原文。
    if (start < 0) {
      slots.push({ id, start: cursor, end: cursor });
      continue;
    }
    cursor = start + mark.length;
    slots.push({ id, start, end: cursor });
  }
  return slots;
}

export async function expandForwards(
  text: string,
  segments: readonly Partial<OneBotSegment>[],
  read: (id: string) => Promise<ForwardNode[]>,
  warn: (error: unknown) => void,
): Promise<string> {
  const slots = forwardSlots(text, segments);
  if (!slots.length) return text;
  const selected = slots.slice(0, MAX_FORWARD_SEGMENTS);
  const limit = Math.floor(MAX_FORWARD_CHARS / selected.length);
  const previews = new Map<string, string>();
  await Promise.all([...new Set(selected.map(slot => slot.id))].map(async id => {
    try {
      previews.set(id, preview(await read(id), limit));
    } catch (error) {
      warn(error);
      previews.set(id, '[转发消息（展开失败）]');
    }
  }));

  let result = '';
  let cursor = 0;
  for (const [index, slot] of slots.entries()) {
    result += text.slice(cursor, slot.start);
    if (index < selected.length) result += previews.get(slot.id)! + (slot.start === slot.end ? '\n' : '');
    else if (index === selected.length) result += `[另有 ${slots.length - selected.length} 段合并转发未展开]`;
    cursor = slot.end;
  }
  return (result + text.slice(cursor)).trim();
}
