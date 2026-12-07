import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { capOwn } from '../self.ts';
import { DEFAULT_WIKI_CATALOG_MAX_CHARS, WIKI_INDEX } from '../wiki.ts';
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
const normalizeNewlines = (text: string) => text.replace(/\r\n?/g, '\n');

/** Preview the resulting text of the host's full write or literal edit. The host still checks edit matches and file versions. */
function nextFileText(tool: string, args: unknown, file: string): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const input = args as Record<string, unknown>;
  if (tool === 'write') return typeof input.content === 'string' ? input.content : undefined;
  const oldString = input.old_string ?? input.oldString, newString = input.new_string ?? input.newString;
  if (typeof oldString !== 'string' || !oldString || typeof newString !== 'string' || !existsSync(file)) return undefined;
  const text = normalizeNewlines(readFileSync(file, 'utf8'));
  const old = normalizeNewlines(oldString), replacement = normalizeNewlines(newString);
  const pieces = text.split(old);
  if (input.replace_all === true || input.replaceAll === true) return pieces.length > 1 ? pieces.join(replacement) : undefined;
  return pieces.length === 2 ? pieces.join(replacement) : undefined;
}

function fileLengthRefusal(tool: string, args: unknown, file: string, label: string, maxChars: number): string | undefined {
  const text = nextFileText(tool, args, file);
  if (text === undefined) return undefined;
  const { rest } = capOwn(normalizeNewlines(text), maxChars);
  if (!rest) return undefined;
  // A file already over the limit can still be corrected or shortened in several edits.
  const previousRest = existsSync(file) ? capOwn(normalizeNewlines(readFileSync(file, 'utf8')), maxChars).rest : 0;
  if (rest <= previousRest) return undefined;
  return previousRest
    ? `「${label}」已超过 ${maxChars} 字，可以维持原长度或缩短。`
    : `「${label}」最多写 ${maxChars} 字，这次写完有 ${maxChars + rest} 字。`;
}

export function selfWriteRefusal(tool: string, args: unknown, selfFile: string, cwd: string, maxChars: number): string | undefined {
  const file = writtenFiles(tool, args, cwd).find(path => relative(resolve(selfFile), path) === '');
  return file ? fileLengthRefusal(tool, args, file, '我', maxChars) : undefined;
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
export function wikiRefusal(tool: string, args: unknown, wikiDir: string, cwd: string, home: boolean, maxChars = DEFAULT_WIKI_CATALOG_MAX_CHARS): string | undefined {
  const files = writtenFiles(tool, args, cwd).filter(file => directlyIn(wikiDir, file));
  if (!files.length) return undefined;
  if (!home) return '认识页只在家里整理（每晚回顾时）。现在想到的，先记进今天的日记，回顾时再改那一页。';
  const index = files.find(file => basename(file) === `${WIKI_INDEX}.md`);
  return index ? fileLengthRefusal(tool, args, index, WIKI_INDEX, maxChars) : undefined;
}
