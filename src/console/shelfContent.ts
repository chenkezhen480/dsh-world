// Read-only content endpoints for the cottage hand-account (手账).
//
// `/shelf-index` lists the books with names and sizes but carries neither full text nor media bytes. These two routes
// close that gap without widening the static room route: `认识` / `笔记` / `书架` Markdown is returned as JSON text, and
// audio under `声音/**` is streamed with Range support. Thumbnails are deliberately not part of this module.
//
// Every path is checked against the same whitelist roots the index uses. Only regular files below the real root are
// accepted; absolute paths, `..`, NUL, backslashes, every extension outside the per-book allowlist, and links (which
// could escape the root) are refused before touching the file. Nothing is written.
import { createReadStream, lstatSync, realpathSync, statSync, type Stats } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { sendJson } from 'dsh-world-core/internal/http';
import { insideDir } from 'dsh-world-core/internal/worldScope';

/** The largest single Markdown page this route will read into memory. */
export const SHELF_TEXT_MAX_BYTES = 8 * 1024 * 1024;
export const SHELF_AUDIO_EXTS: readonly string[] = Object.freeze(['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.opus', '.aac']);
export const SHELF_AUDIO_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aac': 'audio/aac',
});

export const SHELF_TEXT_BOOK_IDS = ['wiki', 'notes', 'reading'] as const;
export type ShelfTextBook = (typeof SHELF_TEXT_BOOK_IDS)[number];

export interface ShelfTextBookDef {
  /** The folder below the world's `room` that holds the pages. */
  folder: string;
  /** Whether only files directly in that folder are readable. */
  topLevel: boolean;
  label: string;
}

export const SHELF_TEXT_BOOKS: Readonly<Record<ShelfTextBook, ShelfTextBookDef>> = Object.freeze({
  wiki: { folder: '认识', topLevel: true, label: '认识' },
  notes: { folder: '笔记', topLevel: false, label: '笔记' },
  reading: { folder: '书架', topLevel: true, label: '书架' },
});

export class ShelfError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ShelfError';
    this.status = status;
  }
}

function fail(status: number, message: string): never {
  throw new ShelfError(status, message);
}

export interface ResolvedShelfFile {
  /** The real path of the regular file that will be read. */
  real: string;
  stat: Stats;
  /** The real whitelist root the file was found under. */
  rootReal: string;
}

export interface ResolvedShelfText extends ResolvedShelfFile {
  /** The requested path, relative to the book's folder, with forward slashes. */
  rel: string;
}

export interface ResolvedShelfAudio extends ResolvedShelfFile {
  /** The requested path, relative to `声音`, with forward slashes. */
  rel: string;
  /** Lower-cased extension, one of `SHELF_AUDIO_EXTS`. */
  ext: string;
}

export interface ShelfTextFile {
  path: string;
  text: string;
  size: number;
  mtime: string;
}

const NO_STORE = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
} as const;

const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EISDIR';
}

/**
 * A relative path without drive letters, absolute roots, `..`, NUL or backslashes, with forward slashes only.
 * Leading/trailing slashes are refused rather than trimmed: a client that sends an absolute path made a mistake.
 */
export function cleanRelative(raw: unknown): { rel: string; parts: string[] } {
  if (typeof raw !== 'string') fail(400, '文件路径不合法');
  const rel = raw;
  if (!rel || rel.length > 4096) fail(400, '文件路径不合法');
  if (rel.startsWith('/') || rel.endsWith('/') || rel.includes('\0') || rel.includes('\\') || /^[A-Za-z]:/.test(rel)) {
    fail(400, '文件路径不合法');
  }
  const parts = rel.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') fail(400, '文件路径不合法');
    // Windows would silently drop trailing dots/spaces, treat `name:stream` as an alternate data stream and open
    // device names even below a root; none of those is a plain file name below the book folder.
    if (process.platform === 'win32' && (part.includes(':') || /[ .]$/.test(part) || WINDOWS_DEVICE.test(part))) {
      fail(400, '文件路径不合法');
    }
  }
  return { rel, parts };
}

/** A directory's real path, or undefined when it is missing, not a directory or unreadable. */
function realDir(path: string): string | undefined {
  if (!path) return undefined;
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

/** The configured world room, which must exist and live inside its world folder. */
function locateRoom(worldRoom: string): string | undefined {
  const roomReal = realDir(worldRoom);
  if (!roomReal) return undefined;
  const worldReal = realDir(dirname(resolve(worldRoom)));
  return worldReal && insideDir(worldReal, roomReal) ? roomReal : undefined;
}

/** One whitelisted book folder below the world's real `room`, or a 404 when it is absent or escapes. */
function locateBookRoot(worldRoom: string | undefined, folder: string, missingMessage: string): string {
  const raw = worldRoomOf(worldRoom);
  const roomReal = locateRoom(raw);
  const rootReal = roomReal ? realDir(join(roomReal, folder)) : undefined;
  if (!roomReal || !rootReal || !insideDir(roomReal, rootReal)) fail(404, missingMessage);
  return rootReal;
}

function worldRoomOf(worldRoom: string | undefined): string {
  if (typeof worldRoom !== 'string' || !worldRoom) fail(503, '小屋数据目录暂时不可用');
  return worldRoom;
}

/**
 * Resolve a real regular file below `rootReal`. Each component is `lstat`ed so a link inside the book is refused,
 * and the final real path must still sit inside the root; a root that is itself a link elsewhere is refused earlier.
 */
function realShelfFile(rootReal: string, rel: string, parts: readonly string[], allowedExts: readonly string[]): ResolvedShelfFile {
  const ext = extname(rel).toLowerCase();
  if (!allowedExts.includes(ext)) fail(400, '这一类文件不在手账的可读范围内');
  let current = rootReal;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    const path = join(current, part);
    let stat: Stats;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (isMissing(error)) fail(404, '手账里找不到这个文件');
      throw error;
    }
    if (stat.isSymbolicLink()) fail(400, '文件路径不合法');
    if (index === parts.length - 1) {
      if (!stat.isFile()) fail(404, '手账里找不到这个文件');
      let real: string;
      let realStat: Stats;
      try {
        real = realpathSync(path);
        realStat = statSync(real);
      } catch (error) {
        if (isMissing(error)) fail(404, '手账里找不到这个文件');
        throw error;
      }
      if (!insideDir(rootReal, real)) fail(400, '文件路径不合法');
      if (!realStat.isFile()) fail(404, '手账里找不到这个文件');
      const realExt = extname(real).toLowerCase();
      if (realExt !== ext || !allowedExts.includes(realExt)) fail(400, '这一类文件不在手账的可读范围内');
      return { real, stat, rootReal };
    }
    if (!stat.isDirectory()) fail(404, '手账里找不到这个文件');
    current = path;
  }
  fail(404, '手账里找不到这个文件');
}

/** Resolve one wiki / notes / reading Markdown file according to the same roots as the shelf index. */
export function resolveShelfText(worldRoom: string | undefined, book: string | null | undefined, relRaw: string | null | undefined): ResolvedShelfText {
  const key = String(book ?? '');
  const def = Object.prototype.hasOwnProperty.call(SHELF_TEXT_BOOKS, key) ? SHELF_TEXT_BOOKS[key as ShelfTextBook] : undefined;
  if (!def) fail(400, '不支持的手账类别');
  worldRoomOf(worldRoom);
  const { rel, parts } = cleanRelative(relRaw);
  if (extname(rel).toLowerCase() !== '.md') fail(400, '只读 Markdown 文稿');
  if (def.topLevel && parts.length !== 1) fail(400, '这一册只开放顶层文稿');
  const rootReal = locateBookRoot(worldRoom, def.folder, '这一册手账还没有内容');
  const file = realShelfFile(rootReal, rel, parts, ['.md']);
  return { ...file, rel };
}

/** Read one text file. Returns `{path,text,size,mtime}`; refuses files larger than `SHELF_TEXT_MAX_BYTES`. */
export async function readShelfText(worldRoom: string | undefined, book: string | null | undefined, relRaw: string | null | undefined): Promise<ShelfTextFile> {
  const file = resolveShelfText(worldRoom, book, relRaw);
  if (file.stat.size > SHELF_TEXT_MAX_BYTES) {
    fail(413, `这份手账有 ${(file.stat.size / 1024 / 1024).toFixed(1)} MB，超过单篇 ${SHELF_TEXT_MAX_BYTES / 1024 / 1024} MB 的读取上限`);
  }
  let raw: Buffer;
  try {
    raw = await readFile(file.real);
  } catch (error) {
    if (isMissing(error)) fail(404, '手账里找不到这个文件');
    throw error;
  }
  if (raw.byteLength > SHELF_TEXT_MAX_BYTES) {
    fail(413, `这份手账有 ${(raw.byteLength / 1024 / 1024).toFixed(1)} MB，超过单篇 ${SHELF_TEXT_MAX_BYTES / 1024 / 1024} MB 的读取上限`);
  }
  const text = raw.toString('utf8').replace(/^\uFEFF/, '');
  return { path: file.rel, text, size: raw.byteLength, mtime: file.stat.mtime.toISOString() };
}

/** Resolve one audio file below `声音/**`. */
export function resolveShelfAudio(worldRoom: string | undefined, relRaw: string | null | undefined): ResolvedShelfAudio {
  worldRoomOf(worldRoom);
  const { rel, parts } = cleanRelative(relRaw);
  const ext = extname(rel).toLowerCase();
  if (!SHELF_AUDIO_EXTS.includes(ext)) fail(400, '这不是可播放的音频文件');
  const rootReal = locateBookRoot(worldRoom, '声音', '声音这一册还没有内容');
  const file = realShelfFile(rootReal, rel, parts, SHELF_AUDIO_EXTS);
  return { ...file, rel, ext };
}

/** `bytes=a-b`, `bytes=a-` or `bytes=-n`; other / malformed headers mean "send the whole file". */
export function shelfByteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!match || (match[1] === '' && match[2] === '')) return undefined;
  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) return 'unsatisfiable';
  return { start, end };
}

function sendShelfError(res: ServerResponse, error: unknown, fallback: string): void {
  if (error instanceof ShelfError) sendJson(res, { status: error.status, body: { error: error.message }, headers: NO_STORE });
  else sendJson(res, { status: 500, body: { error: fallback }, headers: NO_STORE });
}

/** GET `<room>/shelf-text?book=wiki|notes|reading&path=<relative .md>`. */
export async function handleShelfText(req: IncomingMessage, res: ServerResponse, searchParams: URLSearchParams, worldRoom: string | undefined): Promise<void> {
  try {
    const body = await readShelfText(worldRoom, searchParams.get('book'), searchParams.get('path'));
    sendJson(res, { status: 200, body, headers: NO_STORE });
  } catch (error) {
    sendShelfError(res, error, '手账正文暂时读不出来');
  }
}

/** GET `<room>/shelf-audio?path=<relative audio>` — streams audio with Range/206 and a real content type. */
export async function handleShelfAudio(req: IncomingMessage, res: ServerResponse, searchParams: URLSearchParams, worldRoom: string | undefined): Promise<void> {
  let file: ResolvedShelfAudio;
  try {
    file = resolveShelfAudio(worldRoom, searchParams.get('path'));
  } catch (error) {
    sendShelfError(res, error, '声音暂时读不出来');
    return;
  }
  const size = file.stat.size;
  const range = shelfByteRange(req.headers.range, size);
  if (range === 'unsatisfiable') {
    res.writeHead(416, { ...NO_STORE, 'accept-ranges': 'bytes', 'content-range': `bytes */${size}` });
    res.end();
    return;
  }
  const headers = {
    ...NO_STORE,
    'content-type': SHELF_AUDIO_TYPES[file.ext] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=0, must-revalidate',
  };
  const head = req.method === 'HEAD';
  if (!range) {
    res.writeHead(200, { ...headers, 'content-length': size });
    if (head) { res.end(); return; }
    try {
      await pipeline(createReadStream(file.real), res);
    } catch {
      try { res.destroy(); } catch { /* the client went away */ }
    }
    return;
  }
  res.writeHead(206, {
    ...headers,
    'content-length': range.end - range.start + 1,
    'content-range': `bytes ${range.start}-${range.end}/${size}`,
  });
  if (head) { res.end(); return; }
  try {
    await pipeline(createReadStream(file.real, { start: range.start, end: range.end }), res);
  } catch {
    try { res.destroy(); } catch { /* the client went away */ }
  }
}

export const __testing = { ShelfError, cleanRelative, realShelfFile };
