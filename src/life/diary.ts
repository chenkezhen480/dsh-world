import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { capOwn } from '../self.ts';
import { WIKI_INDEX } from '../wiki.ts';
import { collectPaths } from './activity.ts';

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const diaryName = /^(\d{4}-\d{2}-\d{2})\.md$/;
const DIARY_PAGE_SIZE = 14;
export const isDiaryDate = (value: string): boolean => datePattern.test(value);
export interface DiaryDatePage { dates: string[]; nextCursor: string | null }

export function createDiaryReader(diaryDir: string) {
  function datePage(before?: string): DiaryDatePage {
    if (!existsSync(diaryDir)) return { dates: [], nextCursor: null };
    const matching = readdirSync(diaryDir).filter(name => diaryName.test(name)).map(name => name.slice(0, 10))
      .filter(date => before === undefined || date < before).sort().reverse();
    const dates = matching.slice(0, DIARY_PAGE_SIZE);
    return { dates, nextCursor: matching.length > DIARY_PAGE_SIZE ? dates[DIARY_PAGE_SIZE - 1]! : null };
  }
  /** Only YYYY-MM-DD names are accepted, so a date can never escape the diary directory. */
  const read = (date: string) => { const file = join(diaryDir, `${date}.md`); return isDiaryDate(date) && existsSync(file) ? readFileSync(file, 'utf8') : undefined; };
  return { datePage, read };
}

/** The host's file tools that change a file; reading tools and the shell are not judged. */
const FILE_WRITERS = new Set(['write', 'edit']);
/** The files a call of the host's file tools would change; relative paths resolve against `cwd`. */
const writtenFiles = (tool: string, args: unknown, cwd: string) => FILE_WRITERS.has(tool) ? collectPaths(args, false, []).map(path => resolve(cwd, path)) : [];
const directlyIn = (dir: string, file: string) => relative(resolve(dir), dirname(file)) === '';

/** Preview the resulting text of the host's full write or literal edit. The host still checks edit matches and file versions. */
function nextFileText(tool: string, args: unknown, file: string): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const input = args as Record<string, unknown>;
  if (tool === 'write') return typeof input.content === 'string' ? input.content : undefined;
  const oldString = input.old_string ?? input.oldString, newString = input.new_string ?? input.newString;
  if (typeof oldString !== 'string' || !oldString || typeof newString !== 'string' || !existsSync(file)) return undefined;
  const lf = (value: string) => value.replace(/\r\n?/g, '\n');
  const text = lf(readFileSync(file, 'utf8')), old = lf(oldString), replacement = lf(newString);
  const pieces = text.split(old);
  if (input.replace_all === true || input.replaceAll === true) return pieces.length > 1 ? pieces.join(replacement) : undefined;
  return pieces.length === 2 ? pieces.join(replacement) : undefined;
}

export function selfWriteRefusal(tool: string, args: unknown, selfFile: string, cwd: string, partner: string, maxChars: number): string | undefined {
  const file = writtenFiles(tool, args, cwd).find(path => relative(resolve(selfFile), path) === '');
  if (!file) return undefined;
  const text = nextFileText(tool, args, file)?.replace(/\r\n?/g, '\n').trim();
  if (text === undefined) return undefined;
  if (capOwn(text, maxChars).rest) return `「我」最多写 ${maxChars} 字，挑最想留下的写。`;
  const titles = ['性子', '喜欢和不喜欢', '说话方式', '生活方式', `和${partner}的关系`, '自我描述'];
  const headings = [...text.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*$/gm)];
  if (headings.length !== titles.length || !titles.every((title, index) => headings[index]?.[1] === title)) {
    return `「我」按这六个标题写：${titles.map(title => `「${title}」`).join('、')}。`;
  }
  for (const [index, heading] of headings.entries()) {
    const body = text.slice(heading.index + heading[0].length, headings[index + 1]?.index).trim();
    if (capOwn(body, 800).rest) return `「${heading[1]}」最多写 800 字。`;
  }
  return undefined;
}
/**
 * Why a file tool call may not run: it changes the diary of a day already closed. A wrong or outgrown entry is
 * corrected in today's diary, so what she wrote then stays as she wrote it. Only `YYYY-MM-DD.md` files directly in the
 * diary directory are dated diaries; any other file there is left to her.
 */
export function closedDiaryRefusal(tool: string, args: unknown, diaryDir: string, cwd: string, open: ReadonlySet<string>, today: string): string | undefined {
  for (const file of writtenFiles(tool, args, cwd)) {
    const day = diaryName.exec(basename(file))?.[1];
    if (!day || open.has(day) || !directlyIn(diaryDir, file)) continue;
    return `${day} 的日记已经合上了，不能再改。写错了或者现在想法不一样了，就写进今天（${today}）的日记：哪里记错了、现在怎么看。`;
  }
  return undefined;
}
/** Why a file tool call may not run: it changes her notes, which only grow, a line at a time, through note_add. */
export function noteRefusal(tool: string, args: unknown, noteFile: string, cwd: string): string | undefined {
  return writtenFiles(tool, args, cwd).some(file => relative(resolve(noteFile), file) === '')
    ? '笔记只用 note_add 往后加，不直接改 note.md：事情变了就记一条新的，写明以新的为准。' : undefined;
}
/**
 * Why a file tool call may not run: it changes her wiki from a session other than her home. Her sessions run side by
 * side, and two writers of one page overwrite each other; her home's turns come one after another.
 */
export function wikiRefusal(tool: string, args: unknown, wikiDir: string, cwd: string, home: boolean): string | undefined {
  const files = writtenFiles(tool, args, cwd).filter(file => directlyIn(wikiDir, file));
  if (!files.length) return undefined;
  if (!home) return '认识页只在家里整理（每晚回顾时）。现在想到的，先记进今天的日记，回顾时再改那一页。';
  const index = files.find(file => basename(file) === `${WIKI_INDEX}.md`);
  if (!index) return undefined;
  const text = nextFileText(tool, args, index);
  if (text === undefined) return undefined;
  const rows = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (/^#{1,6}\s+目录$/.test(rows[0] ?? '')) rows.shift();
  const titles = new Set<string>();
  for (const row of rows) {
    const title = /^(?:[-*+]\s+)?\[\[([^\[\]]+)\]\]\s*[:：|｜]\s*\S/.exec(row)?.[1]?.trim();
    if (!title) return '目录每页一行，写成「[[标题]]：这一页讲什么」。';
    if (titles.has(title.toLowerCase())) return `目录里的「${title}」写了两次，留一行就好。`;
    titles.add(title.toLowerCase());
  }
  return undefined;
}
