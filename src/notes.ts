import { resolve } from 'node:path';
import { durableWrite } from './life/lifeStore.ts';
import { readStable } from './memoryFiles.ts';
import { formatLocalTime } from './timeContext.ts';

/**
 * Her notes, `note.md` in her room: what she wants in front of her the next time she speaks, one line each with the
 * time she wrote it. She adds them with note_add and never rewrites them. The file keeps the newest `NOTE_LINES`, the
 * notes her memory block can show; an older line moves to the archive's notes table, which nothing reads yet.
 */
export const NOTE_FILE = 'note.md', NOTE_LINES = 80, NOTE_CHARS = 200, MAX_NOTES_AT_ONCE = 20;
/** Reserved turns when the block uses a shared capacity. */
export const MIN_BLOCK_TURNS = 20;
/** Said with her notes and before the partner's words each turn: with it she looked things up on 53 of 54 questions (2026-11-29 memory lab). */
export const LOOK_BACK = '笔记中没有的，就通过 memory_find 去更早的记忆里找找。';

export interface MemoryBlockLimits { notes: number; turns: number }
export type MemoryBlockSetting = number | MemoryBlockLimits;

export function validMemoryBlockLimits(value: unknown): value is MemoryBlockLimits {
  if (!value || typeof value !== 'object') return false;
  const { notes, turns } = value as Record<string, unknown>;
  return typeof notes === 'number' && Number.isInteger(notes) && notes >= 0 && notes <= NOTE_LINES
    && typeof turns === 'number' && Number.isSafeInteger(turns) && turns >= 0;
}

/** The largest number of original turns the archive needs to supply. */
export function blockTurnLimit(setting: MemoryBlockSetting): number {
  return typeof setting === 'number' ? setting : setting.turns;
}

/** A saved pair gives each kind its own limit. A single number is the original shared capacity. */
export function blockShares(setting: MemoryBlockSetting, notes: number): MemoryBlockLimits {
  if (typeof setting !== 'number') return { notes: Math.min(notes, setting.notes), turns: setting.turns };
  const shown = Math.min(notes, Math.max(0, setting - MIN_BLOCK_TURNS));
  return { notes: shown, turns: setting - shown };
}
/** Her notes as her block shows them, ahead of the recent turns. */
export function notesSection(lines: readonly string[], file: string): string {
  return `【我记着的事】这是我自己用 note_add 记下的笔记（${file}）最近的 ${lines.length} 条，每条前面是记下的时间。${LOOK_BACK}\n${lines.join('\n')}`;
}

const linesOf = (content: string) => content.split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
/** One note as she meant it: on one line, without the list mark she may have typed out of habit. */
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/^[-*]\s*/, '');
/** The one place what she asked to note is checked. A single string is one note: refused, it would cost her a step for nothing. */
export function normalizeNotes(input: Record<string, unknown>): string[] {
  const given = typeof input.notes === 'string' ? [input.notes] : input.notes;
  if (!Array.isArray(given) || !given.length || given.length > MAX_NOTES_AT_ONCE || given.some(note => typeof note !== 'string')) throw new Error(`notes 写要记的条目：1 到 ${MAX_NOTES_AT_ONCE} 条文字，一条一件事`);
  const notes = (given as string[]).map(tidy);
  const empty = notes.findIndex(note => !note);
  if (empty >= 0) throw new Error(`第 ${empty + 1} 条是空的，这次一条都没记`);
  const long = notes.findIndex(note => Array.from(note).length > NOTE_CHARS);
  if (long >= 0) throw new Error(`第 ${long + 1} 条超过 ${NOTE_CHARS} 字（「${Array.from(notes[long]!).slice(0, 20).join('')}…」），拆成几条再记；这次一条都没记`);
  return notes;
}

export interface NotesDeps {
  file: string; timeZone: string;
  /** Keeps the lines leaving the file; called before the file is rewritten, and again with the same lines if that failed. */
  retire(lines: readonly string[]): void;
  now?: () => Date;
}
/** Only pending writes are kept, shared by owners of the same note file during a runtime reload. */
const noteWrites = new Map<string, Promise<void>>();
/** Owns `note.md`: every session adds through it, one after another, so two notes never overwrite each other. */
export function createNotes(deps: NotesDeps) {
  const now = deps.now ?? (() => new Date());
  const file = resolve(deps.file);
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  /** The file's lines, oldest first; none while it does not exist. A file that cannot be read is a failure, never an empty list. */
  async function lines(): Promise<string[]> {
    const read = await readStable(deps.file);
    if (read.kind === 'failed') throw new Error(`${deps.file}：${read.message}`);
    return read.kind === 'missing' ? [] : linesOf(read.content);
  }
  async function append(notes: readonly string[]): Promise<{ count: number; time: string }> {
    const time = formatLocalTime(now(), deps.timeZone).slice(0, 16).replace('T', ' ');
    const all = [...await lines(), ...notes.map(note => `- ${time} ${note}`)];
    const leaving = all.slice(0, Math.max(0, all.length - NOTE_LINES));
    if (leaving.length) deps.retire(leaving);
    durableWrite(file, all.slice(leaving.length).join('\n') + '\n');
    return { count: notes.length, time };
  }
  /** Adds what she wrote, stamped with the time now; nothing is written when any of it is refused. */
  async function add(input: Record<string, unknown>): Promise<{ count: number; time: string }> {
    const notes = normalizeNotes(input);
    const run = (noteWrites.get(key) ?? Promise.resolve()).then(() => append(notes));
    const settled = run.then(() => {}, () => {});
    noteWrites.set(key, settled);
    try { return await run; }
    finally { if (noteWrites.get(key) === settled) noteWrites.delete(key); }
  }
  return { file: deps.file, lines, add };
}
export type Notes = ReturnType<typeof createNotes>;
