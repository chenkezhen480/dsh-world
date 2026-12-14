import { insideDir } from '../worldScope.ts';

const shells = new Set(['pwsh', 'bash', 'powershell', 'shell']);
const pathKeys = new Set(['path', 'file_path', 'filePath', 'paths', 'cwd', 'directory', 'dir', 'target', 'source', 'destination', 'root', 'folder']);
const clip = (text: string) => Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, 160).join('');

/** Path strings under pathKeys at any depth, so nested operation arrays are covered. */
export function collectPaths(value: unknown, keyed: boolean, out: string[]): string[] {
  if (typeof value === 'string') { if (keyed) out.push(value); }
  else if (Array.isArray(value)) for (const item of value) collectPaths(item, keyed, out);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) collectPaths(item, keyed || pathKeys.has(key), out);
  return out;
}

/** Tools whose arguments mean nothing to a reader, said in words for the activity log. */
const spoken: Record<string, (args: Record<string, unknown>) => string | undefined> = {
  wechat_send: () => '给微信那边发了消息',
  wechat_chats: () => '看了看微信能发给谁',
  wechat_history: () => '翻了翻微信的聊天记录',
  wechat_image: () => '看了一张微信群里的图片',
  sticker_search: () => '翻了翻表情库',
  sticker_save: () => '把一个表情包收进了表情库',
  sticker_edit: () => '改了改表情库里的表情',
  sticker_remove: () => '整理了一下表情库',
  send_sticker: () => '发了个表情',
  web_search: (args) => {
    const queries = args.queries;
    return Array.isArray(queries) && queries.length ? `搜了 ${queries.map(String).slice(0, 2).join('、')}` : undefined;
  },
  web_fetch: (args) => {
    const url = args.url;
    if (typeof url !== 'string') return undefined;
    try { return `读了 ${new URL(url).hostname}`; } catch { return '读了一个网页'; }
  },
  read_image: (args) => {
    const file = args.file_path;
    return typeof file === 'string' ? `看了 ${file.split(/[\\/]/).pop()}` : undefined;
  },
  plan_next: () => '定了个闹钟',
  plan_day: () => '安排了今天的生活',
  check_alarm: () => '看了一眼闹钟',
  cancel_alarm: () => '取消了闹钟',
};

/** Shell commands cannot be reliably scoped, so they always count as outside the room. The path check is lexical: symlinks/junctions, `~` and `%VAR%` are not resolved. */
export function summarizeCall(tool: string, argumentsJson: string, roomDir: string): { summary: string; outside: boolean } {
  let parsed: unknown;
  try { parsed = JSON.parse(argumentsJson); } catch { parsed = undefined; }
  const args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  if (shells.has(tool.toLowerCase())) return { summary: clip(typeof args.command === 'string' ? args.command : argumentsJson), outside: true };
  const sentence = spoken[tool]?.(args);
  if (sentence !== undefined) return { summary: clip(sentence), outside: false };
  const paths = collectPaths(args, false, []);
  return { summary: clip(paths.length ? paths.join(', ') : argumentsJson), outside: paths.some(path => !insideDir(roomDir, path)) };
}
