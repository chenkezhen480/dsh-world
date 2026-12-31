import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { worldPath } from 'dsh-world-core/internal/worldRoutes';
import { galleryFile, roomRoute, type RoomShelfWorld } from '../src/console/room.ts';
import {
  readShelfText, resolveShelfAudio, resolveShelfText, shelfByteRange, SHELF_AUDIO_EXTS,
  SHELF_AUDIO_TYPES, SHELF_TEXT_BOOK_IDS, SHELF_TEXT_BOOKS, SHELF_TEXT_MAX_BYTES, type ShelfTextFile,
} from '../src/console/shelfContent.ts';

const WORLD = worldPath('fish');
const ROOM = `${WORLD}/room`;
const OTHER_WORLD = worldPath('otter');
const OTHER_ROOM = `${OTHER_WORLD}/room`;
const SHELF: RoomShelfWorld = { worldId: 'fish', timeZone: 'UTC' };
const IS_WINDOWS = process.platform === 'win32';

/** A fresh temporary world folder; `room` is `<world>/room`. */
function makeWorld(t: TestContext): { dir: string; worldRoom: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-shelf-content-'));
  const worldRoom = join(dir, 'room');
  mkdirSync(worldRoom, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, worldRoom };
}

/** A fresh temporary folder that is not inside any world's `room`. */
function makeScratch(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-shelf-scratch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Write a fixture file, creating its folders, and optionally set an exact mtime (UTC). */
function put(path: string, content: string | Buffer = 'x', mtimeUtc?: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mtimeUtc) {
    const seconds = Date.parse(mtimeUtc) / 1000;
    utimesSync(path, seconds, seconds);
  }
}

function linkDir(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, IS_WINDOWS ? 'junction' : 'dir');
}

/** File symlinks need an extra privilege on some Windows machines; callers skip that assertion when this is false. */
function tryLinkFile(target: string, path: string): boolean {
  mkdirSync(dirname(path), { recursive: true });
  try {
    symlinkSync(target, path, 'file');
    return true;
  } catch {
    return false;
  }
}

function listing(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).map(String).sort();
}

/** A minimal `ServerResponse` that captures status, headers and streamed bytes. */
class TestResponse extends Writable {
  status = 0;
  headers: Record<string, string | number> = {};
  headersSent = false;
  chunks: Buffer[] = [];

  writeHead(status: number, headers: Record<string, string | number> = {}): this {
    this.status = status;
    this.headers = { ...headers };
    this.headersSent = true;
    return this;
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    callback();
  }

  body(): Buffer {
    return Buffer.concat(this.chunks);
  }

  text(): string {
    return this.body().toString('utf8');
  }
}

interface RouteOptions {
  method?: string;
  headers?: Record<string, string>;
  allowed?: string[];
  room?: () => string | undefined;
  worldRoom?: () => string | undefined;
  shelf?: RoomShelfWorld;
  world?: string;
}

async function request(url: string, init: RouteOptions = {}): Promise<TestResponse> {
  const res = new TestResponse();
  const route = roomRoute(init.world ? worldPath(init.world) : WORLD, init.allowed ?? [], init.room ?? (() => undefined), init.worldRoom ?? (() => undefined), init.shelf);
  await route.handler({ method: init.method ?? 'GET', url, headers: { host: 'localhost:3080', ...init.headers } } as never, res as never);
  return res;
}

function textUrl(book: string | null, path: string | null, base = ROOM): string {
  const query = new URLSearchParams();
  if (book !== null) query.set('book', book);
  if (path !== null) query.set('path', path);
  const suffix = query.toString();
  return `${base}/shelf-text${suffix ? `?${suffix}` : ''}`;
}

function audioUrl(path: string | null, base = ROOM): string {
  const query = new URLSearchParams();
  if (path !== null) query.set('path', path);
  const suffix = query.toString();
  return `${base}/shelf-audio${suffix ? `?${suffix}` : ''}`;
}

/** The way a client addresses a gallery item: the index `item.path` (relative to `room/画`) URI-encoded as one value. */
function galleryUrl(rel: string, base = ROOM): string {
  return `${base}/画/${encodeURIComponent(rel)}`;
}

function json(text: string): unknown {
  return JSON.parse(text);
}

test('shelfByteRange understands single ranges and treats malformed or multi-range headers as "whole file"', () => {
  assert.equal(shelfByteRange(undefined, 10), undefined);
  assert.equal(shelfByteRange('', 10), undefined);
  assert.equal(shelfByteRange('items=0-1', 10), undefined);
  assert.equal(shelfByteRange('bytes=0-2,4-5', 10), undefined);
  assert.equal(shelfByteRange('bytes=abc', 10), undefined);
  assert.equal(shelfByteRange('bytes=-', 10), undefined);
  assert.equal(shelfByteRange('bytes=', 10), undefined);
  assert.deepEqual(shelfByteRange('bytes=0-0', 10), { start: 0, end: 0 });
  assert.deepEqual(shelfByteRange('bytes=2-5', 10), { start: 2, end: 5 });
  assert.deepEqual(shelfByteRange('bytes=6-', 10), { start: 6, end: 9 });
  assert.deepEqual(shelfByteRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.deepEqual(shelfByteRange('bytes=0-100', 10), { start: 0, end: 9 });
  assert.deepEqual(shelfByteRange('bytes=-100', 10), { start: 0, end: 9 });
  assert.deepEqual(shelfByteRange('bytes=9-20', 10), { start: 9, end: 9 });
  assert.equal(shelfByteRange('bytes=10-', 10), 'unsatisfiable');
  assert.equal(shelfByteRange('bytes=5-3', 10), 'unsatisfiable');
  assert.equal(shelfByteRange('bytes=-0', 10), 'unsatisfiable');
  assert.equal(shelfByteRange('bytes=99999999999999999999-', 10), 'unsatisfiable');
  assert.equal(shelfByteRange('bytes=0-', 0), 'unsatisfiable');
  assert.equal(shelfByteRange('bytes=-1', 0), 'unsatisfiable');
});

test('shelf-text serves wiki, notes and reading Markdown as JSON with path, text, size and mtime', async (t) => {
  const { dir, worldRoom } = makeWorld(t);
  const wikiRaw = '\uFEFF# 人物\n\n这是认识页的正文。';
  put(join(worldRoom, '认识', '人物.md'), wikiRaw, '2026-01-02T03:04:05Z');
  put(join(worldRoom, '笔记', 'sub', '深.md'), '# 深\n嵌套笔记');
  put(join(worldRoom, '书架', '书.md'), '# 书\n读书笔记');
  put(join(worldRoom, '认识', 'nested', 'deep.md'), 'nested wiki');
  put(join(worldRoom, '书架', 'nested', 'deep.md'), 'nested reading');
  put(join(dir, 'diary', '2026-01-02.md'), 'SECRET-DIARY-BODY');

  const wiki = await request(textUrl('wiki', '人物.md'), { worldRoom: () => worldRoom });
  assert.equal(wiki.status, 200);
  assert.equal(wiki.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(wiki.headers['cache-control'], 'no-store');
  assert.equal(wiki.headers['x-content-type-options'], 'nosniff');
  assert.equal(wiki.headers['access-control-allow-origin'], undefined);
  const body = json(wiki.text()) as ShelfTextFile;
  assert.deepEqual(Object.keys(body).sort(), ['mtime', 'path', 'size', 'text']);
  assert.equal(body.path, '人物.md');
  assert.equal(body.text, '# 人物\n\n这是认识页的正文。');
  assert.equal(body.size, Buffer.byteLength(wikiRaw), 'size counts the bytes read, including the BOM that is stripped from text');
  assert.equal(new Date(body.mtime).toISOString(), body.mtime);
  assert.equal(Date.parse(body.mtime), Date.parse('2026-01-02T03:04:05Z'));
  assert.ok(!wiki.text().includes('SECRET-DIARY-BODY'));

  const notes = await request(textUrl('notes', 'sub/深.md'), { worldRoom: () => worldRoom });
  assert.equal(notes.status, 200, 'notes may be nested');
  const noteBody = json(notes.text()) as ShelfTextFile;
  assert.equal(noteBody.path, 'sub/深.md');
  assert.equal(noteBody.text, '# 深\n嵌套笔记');
  assert.equal(noteBody.size, Buffer.byteLength('# 深\n嵌套笔记'));

  const reading = await request(textUrl('reading', '书.md'), { worldRoom: () => worldRoom });
  assert.equal(reading.status, 200);
  assert.equal((json(reading.text()) as ShelfTextFile).text, '# 书\n读书笔记');

  for (const book of ['wiki', 'reading'] as const) {
    const nested = await request(textUrl(book, 'nested/deep.md'), { worldRoom: () => worldRoom });
    assert.equal(nested.status, 400, `${book} is top-level only`);
  }

  for (const book of ['diary', 'gallery', 'audio', '', 'WIKI', '__proto__', 'constructor', 'wiki ']) {
    const denied = await request(textUrl(book, '人物.md'), { worldRoom: () => worldRoom });
    assert.equal(denied.status, 400, `book ${JSON.stringify(book)} is not a text book`);
  }
  assert.equal((await request(textUrl(null, '人物.md'), { worldRoom: () => worldRoom })).status, 400, 'book is required');
  assert.equal((await request(textUrl('wiki', null), { worldRoom: () => worldRoom })).status, 400, 'path is required');
  assert.equal((await request(`${ROOM}/shelf-text?book=wiki`, { worldRoom: () => worldRoom })).status, 400);
  assert.equal((await request(textUrl('wiki', '不存在.md'), { worldRoom: () => worldRoom })).status, 404);
});

test('shelf-text refuses traversal, absolute paths, backslashes, NUL and non-Markdown names', async (t) => {
  const { dir, worldRoom } = makeWorld(t);
  put(join(dir, 'secret.md'), 'OUTSIDE-SECRET');
  put(join(worldRoom, '笔记', 'keep.md'), 'keep');
  put(join(worldRoom, '笔记', 'sub', 'page.md'), 'page');
  put(join(worldRoom, '笔记', 'page.txt'), 'not markdown');
  put(join(worldRoom, '笔记', 'page.md.bak'), 'backup');
  put(join(worldRoom, '笔记', 'page.markdown'), 'other extension');
  put(join(worldRoom, '笔记', 'UPPER.MD'), 'upper');
  put(join(worldRoom, '笔记', 'Mixed.Md'), 'mixed');

  const bad = [
    '../secret.md', '../../secret.md', 'sub/../../secret.md', 'sub/../keep.md',
    '/etc/passwd', '/keep.md', 'C:/Windows/win.ini', 'C:\\Windows\\win.ini', '\\\\server\\share\\x.md', 'C:secret.md',
    '..\\secret.md', 'sub\\page.md', 'sub//page.md', 'a//b.md', './keep.md', 'sub/./page.md',
    'keep.md/', '', '.', '..', 'a\0.md', 'sub/..\\secret.md', 'keep.md ',
  ];
  for (const path of bad) {
    const out = await request(textUrl('notes', path), { worldRoom: () => worldRoom });
    assert.equal(out.status, 400, `path ${JSON.stringify(path)}`);
    assert.ok(!out.text().includes('OUTSIDE-SECRET'), `path ${JSON.stringify(path)} leaked the file outside`);
  }

  for (const path of ['page.txt', 'page.md.bak', 'page.markdown', 'keep', 'sub']) {
    assert.equal((await request(textUrl('notes', path), { worldRoom: () => worldRoom })).status, 400, path);
  }
  assert.equal((await request(textUrl('notes', 'UPPER.MD'), { worldRoom: () => worldRoom })).status, 200);
  assert.equal((await request(textUrl('notes', 'Mixed.Md'), { worldRoom: () => worldRoom })).status, 200);
});

test('shelf-text serves a file at the 8 MB limit and refuses one byte more with 413', async (t) => {
  const { worldRoom } = makeWorld(t);
  assert.equal(SHELF_TEXT_MAX_BYTES, 8 * 1024 * 1024);
  put(join(worldRoom, '笔记', 'exact.md'), Buffer.alloc(SHELF_TEXT_MAX_BYTES, 0x61));
  put(join(worldRoom, '笔记', 'too-big.md'), Buffer.alloc(SHELF_TEXT_MAX_BYTES + 1, 0x61));

  const exact = await request(textUrl('notes', 'exact.md'), { worldRoom: () => worldRoom });
  assert.equal(exact.status, 200);
  const body = json(exact.text()) as ShelfTextFile;
  assert.equal(body.size, SHELF_TEXT_MAX_BYTES);
  assert.equal(body.text.length, SHELF_TEXT_MAX_BYTES);

  const denied = await request(textUrl('notes', 'too-big.md'), { worldRoom: () => worldRoom });
  assert.equal(denied.status, 413);
  const error = json(denied.text()) as { error: string };
  assert.match(error.error, /8 MB/);
  assert.ok(!denied.text().includes('aaaaaaaaaa'), 'the oversized body is not sent');

  await assert.rejects(
    () => readShelfText(worldRoom, 'notes', 'too-big.md'),
    (caught: unknown) => caught instanceof Error && (caught as { status?: number }).status === 413,
  );
});

test('shelf-text and shelf-audio are quiet 404s on an empty world and create no folders', async (t) => {
  const dir = makeScratch(t);
  const worldRoom = join(dir, 'room');
  const before = listing(dir);
  for (const [book, path] of [['wiki', 'x.md'], ['notes', 'sub/x.md'], ['reading', 'x.md']] as const) {
    const out = await request(textUrl(book, path), { worldRoom: () => worldRoom });
    assert.equal(out.status, 404, `${book}/${path}`);
    assert.match((json(out.text()) as { error: string }).error, /还没有内容/);
  }
  const audio = await request(audioUrl('a.wav'), { worldRoom: () => worldRoom });
  assert.equal(audio.status, 404);
  assert.match((json(audio.text()) as { error: string }).error, /还没有内容/);
  assert.ok(!existsSync(worldRoom), 'a missing room stays missing');
  assert.deepEqual(listing(dir), before, 'nothing is created for a read');

  // A room that exists but has none of the books is the same empty state.
  mkdirSync(worldRoom, { recursive: true });
  assert.equal((await request(textUrl('wiki', 'x.md'), { worldRoom: () => worldRoom })).status, 404);
  assert.equal((await request(audioUrl('a.wav'), { worldRoom: () => worldRoom })).status, 404);
  const installed = join(dir, 'installed-room');
  put(join(installed, 'index.html'), '<html></html>');
  assert.equal((await request(galleryUrl('absent.png'), { room: () => installed, worldRoom: () => worldRoom })).status, 404, 'no 画 folder is an empty gallery');

  // Missing world configuration is a 503 for valid requests; an unknown category is still a 400.
  assert.equal((await request(textUrl('wiki', 'x.md'), { worldRoom: () => undefined })).status, 503);
  assert.equal((await request(textUrl('diary', 'x.md'), { worldRoom: () => undefined })).status, 400);
  assert.equal((await request(audioUrl('a.wav'), { worldRoom: () => undefined })).status, 503);
  assert.equal((await request(audioUrl('a.wav'), { worldRoom: () => '' })).status, 503);
});

test('shelf-text and shelf-audio refuse links inside a book, escaping book roots and an escaping room', async (t) => {
  const { dir, worldRoom } = makeWorld(t);
  const base = makeScratch(t);
  const outside = join(base, 'outside');
  put(join(outside, 'notes', 'secret.md'), 'OUTSIDE-NOTES');
  put(join(outside, 'audio', 'secret.mp3'), 'OUTSIDE-AUDIO');
  put(join(worldRoom, '笔记', 'keep.md'), 'keep');
  put(join(worldRoom, '笔记', 'real', 'inner.md'), 'inner');
  put(join(worldRoom, '声音', 'real.mp3'), 'REAL-AUDIO');
  linkDir(join(outside, 'notes'), join(worldRoom, '笔记', 'escape'));
  linkDir(join(worldRoom, '笔记', 'real'), join(worldRoom, '笔记', 'alias'));
  linkDir(join(outside, 'audio'), join(worldRoom, '声音', 'escape'));

  const nested = await request(textUrl('notes', 'escape/secret.md'), { worldRoom: () => worldRoom });
  assert.equal(nested.status, 400, 'a linked folder inside the book is not followed');
  assert.ok(!nested.text().includes('OUTSIDE-NOTES'));
  assert.equal((await request(textUrl('notes', 'alias/inner.md'), { worldRoom: () => worldRoom })).status, 400, 'in-root links are refused too');
  assert.equal((await request(textUrl('notes', 'keep.md'), { worldRoom: () => worldRoom })).status, 200);

  const audioEscape = await request(audioUrl('escape/secret.mp3'), { worldRoom: () => worldRoom });
  assert.equal(audioEscape.status, 400);
  assert.ok(!audioEscape.text().includes('OUTSIDE-AUDIO'));
  assert.equal((await request(audioUrl('real.mp3'), { worldRoom: () => worldRoom })).status, 200);

  const linkedFile = tryLinkFile(join(outside, 'notes', 'secret.md'), join(worldRoom, '笔记', 'file-link.md'));
  if (linkedFile) {
    const out = await request(textUrl('notes', 'file-link.md'), { worldRoom: () => worldRoom });
    assert.equal(out.status, 400, 'a file symlink is refused even when its target is outside the room');
    assert.ok(!out.text().includes('OUTSIDE-NOTES'));
  }
  const linkedAudio = tryLinkFile(join(outside, 'audio', 'secret.mp3'), join(worldRoom, '声音', 'file-link.mp3'));
  if (linkedAudio) {
    assert.equal((await request(audioUrl('file-link.mp3'), { worldRoom: () => worldRoom })).status, 400);
  }

  // A book root that points outside the room is unavailable even if the link would resolve to readable files.
  const world2 = join(dir, 'world2');
  const room2 = join(world2, 'room');
  mkdirSync(room2, { recursive: true });
  linkDir(join(outside, 'notes'), join(room2, '笔记'));
  linkDir(join(outside, 'audio'), join(room2, '声音'));
  assert.equal((await request(textUrl('notes', 'secret.md'), { worldRoom: () => room2 })).status, 404);
  assert.equal((await request(audioUrl('secret.mp3'), { worldRoom: () => room2 })).status, 404);

  // A room that is itself a link outside its world is not a valid world room.
  const world3 = join(dir, 'world3');
  mkdirSync(world3, { recursive: true });
  linkDir(room2, join(world3, 'room'));
  assert.equal((await request(textUrl('notes', 'secret.md'), { worldRoom: () => join(world3, 'room') })).status, 404);
  assert.equal((await request(audioUrl('secret.mp3'), { worldRoom: () => join(world3, 'room') })).status, 404);
});

test('shelf-text and shelf-audio match file names case-insensitively on Windows', async (t) => {
  const { worldRoom } = makeWorld(t);
  put(join(worldRoom, '笔记', 'Keep.MD'), 'case-note');
  put(join(worldRoom, '声音', 'Tone.WAV'), 'case-audio');

  const text = await request(textUrl('notes', 'keep.md'), { worldRoom: () => worldRoom });
  const audio = await request(audioUrl('tone.wav'), { worldRoom: () => worldRoom });
  const caseInsensitive = existsSync(join(worldRoom, '笔记', 'keep.md')) && existsSync(join(worldRoom, '声音', 'tone.wav'));
  if (caseInsensitive) {
    assert.equal(text.status, 200);
    assert.equal((json(text.text()) as ShelfTextFile).text, 'case-note');
    assert.equal(text.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(audio.status, 200);
    assert.equal(audio.text(), 'case-audio');
    assert.equal(audio.headers['content-type'], 'audio/wav');
  } else {
    assert.equal(text.status, 404, 'on a case-sensitive volume the on-disk case is exact');
    assert.equal(audio.status, 404);
  }
  // The category itself is always an exact key.
  assert.equal((await request(textUrl('Notes', 'keep.md'), { worldRoom: () => worldRoom })).status, 400);
});

test('shelf-audio streams every whitelisted extension with the right content type and allows nested folders', async (t) => {
  const { worldRoom } = makeWorld(t);
  const expected: Record<string, string> = {
    '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4',
    '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aac': 'audio/aac',
  };
  assert.deepEqual([...SHELF_AUDIO_EXTS].sort(), Object.keys(expected).sort());
  assert.deepEqual({ ...SHELF_AUDIO_TYPES }, expected);
  for (const ext of SHELF_AUDIO_EXTS) {
    const bytes = Buffer.from(`sound${ext}`);
    put(join(worldRoom, '声音', 'formats', `sample${ext}`), bytes);
    const out = await request(audioUrl(`formats/sample${ext}`), { worldRoom: () => worldRoom });
    assert.equal(out.status, 200, ext);
    assert.equal(out.headers['content-type'], expected[ext], ext);
    assert.equal(out.headers['accept-ranges'], 'bytes', ext);
    assert.equal(out.headers['cache-control'], 'private, max-age=0, must-revalidate', ext);
    assert.equal(out.headers['x-content-type-options'], 'nosniff', ext);
    assert.equal(out.headers['content-length'], bytes.byteLength, ext);
    assert.deepEqual(out.body(), bytes, ext);
  }
  put(join(worldRoom, '声音', 'LOUD.WAV'), 'upper-audio');
  const upper = await request(audioUrl('LOUD.WAV'), { worldRoom: () => worldRoom });
  assert.equal(upper.status, 200);
  assert.equal(upper.headers['content-type'], 'audio/wav');

  for (const path of ['tone.wma', 'tone.mp4', 'tone.txt', 'tone', 'tone.mp3.bak', 'tone.mp3.bak-1', 'sub']) {
    const out = await request(audioUrl(path), { worldRoom: () => worldRoom });
    assert.equal(out.status, 400, path);
  }
  assert.equal((await request(audioUrl(null), { worldRoom: () => worldRoom })).status, 400);
  assert.equal((await request(`${ROOM}/shelf-audio`, { worldRoom: () => worldRoom })).status, 400);
  assert.equal((await request(audioUrl('absent.wav'), { worldRoom: () => worldRoom })).status, 404);
});

test('shelf-audio answers ranges with 206, 416 and a whole file for malformed or multi-range headers', async (t) => {
  const { worldRoom } = makeWorld(t);
  const bytes = Buffer.from('0123456789');
  put(join(worldRoom, '声音', 'tone.wav'), bytes);

  type Case = { range?: string; status: number; body: string; contentRange?: string };
  const cases: Case[] = [
    { status: 200, body: '0123456789' },
    { range: 'bytes=2-5', status: 206, body: '2345', contentRange: 'bytes 2-5/10' },
    { range: 'bytes=6-', status: 206, body: '6789', contentRange: 'bytes 6-9/10' },
    { range: 'bytes=-3', status: 206, body: '789', contentRange: 'bytes 7-9/10' },
    { range: 'bytes=0-100', status: 206, body: '0123456789', contentRange: 'bytes 0-9/10' },
    { range: 'bytes=-100', status: 206, body: '0123456789', contentRange: 'bytes 0-9/10' },
    { range: 'bytes=9-20', status: 206, body: '9', contentRange: 'bytes 9-9/10' },
    { range: 'bytes=0-0', status: 206, body: '0', contentRange: 'bytes 0-0/10' },
    { range: 'bytes=10-', status: 416, body: '', contentRange: 'bytes */10' },
    { range: 'bytes=5-3', status: 416, body: '', contentRange: 'bytes */10' },
    { range: 'bytes=-0', status: 416, body: '', contentRange: 'bytes */10' },
    { range: 'bytes=99999999999999999999-', status: 416, body: '', contentRange: 'bytes */10' },
    { range: 'bytes=', status: 200, body: '0123456789' },
    { range: 'bytes=-', status: 200, body: '0123456789' },
    { range: 'bytes=abc', status: 200, body: '0123456789' },
    { range: 'items=0-1', status: 200, body: '0123456789' },
    { range: 'bytes=0-1,3-4', status: 200, body: '0123456789' },
    { range: 'BYTES=0-1', status: 200, body: '0123456789' },
    { range: 'bytes=0-1 ', status: 206, body: '01', contentRange: 'bytes 0-1/10' },
  ];
  for (const entry of cases) {
    const out = await request(audioUrl('tone.wav'), {
      worldRoom: () => worldRoom,
      headers: entry.range === undefined ? {} : { range: entry.range },
    });
    assert.equal(out.status, entry.status, `range ${JSON.stringify(entry.range)}`);
    assert.equal(out.text(), entry.body, `body for range ${JSON.stringify(entry.range)}`);
    assert.equal(out.headers['accept-ranges'], 'bytes', `accept-ranges for ${JSON.stringify(entry.range)}`);
    if (entry.status === 416) {
      assert.equal(out.headers['content-range'], entry.contentRange);
      assert.equal(out.headers['x-content-type-options'], 'nosniff');
      assert.equal(out.headers['content-type'], undefined, '416 has no body and no content type');
    } else if (entry.contentRange) {
      assert.equal(out.headers['content-type'], 'audio/wav', `content-type for ${JSON.stringify(entry.range)}`);
      assert.equal(out.headers['content-range'], entry.contentRange);
      assert.equal(out.headers['content-length'], Buffer.byteLength(entry.body));
      assert.equal(out.headers['cache-control'], 'private, max-age=0, must-revalidate');
    } else {
      assert.equal(out.headers['content-type'], 'audio/wav', `content-type for ${JSON.stringify(entry.range)}`);
      assert.equal(out.headers['content-range'], undefined);
      assert.equal(out.headers['content-length'], 10);
    }
  }
});

test('shelf-audio validates paths and extensions before touching the file system', async (t) => {
  const { dir, worldRoom } = makeWorld(t);
  put(join(dir, 'secret.mp3'), 'OUTSIDE-AUDIO');
  put(join(worldRoom, '声音', 'keep.mp3'), 'keep');
  put(join(worldRoom, '声音', 'sub', 'page.mp3'), 'page');
  const bad = [
    '../secret.mp3', '../../secret.mp3', 'sub/../../secret.mp3', 'sub/../keep.mp3', '/etc/passwd', '/keep.mp3',
    'C:/x.mp3', 'C:secret.mp3', '\\\\server\\share\\x.mp3', '..\\secret.mp3', 'sub\\page.mp3', 'a//b.mp3',
    './keep.mp3', 'keep.mp3/', '', '.', '..', 'a\0.mp3',
  ];
  for (const path of bad) {
    const out = await request(audioUrl(path), { worldRoom: () => worldRoom });
    assert.equal(out.status, 400, `path ${JSON.stringify(path)}`);
    assert.ok(!out.text().includes('OUTSIDE-AUDIO'), `path ${JSON.stringify(path)} leaked the file outside`);
  }
  assert.equal((await request(audioUrl('sub/page.mp3'), { worldRoom: () => worldRoom })).status, 200);
});

test('the route answers HEAD for shelf-audio (200/206/416, headers only) while other routes stay GET only', async (t) => {
  const { worldRoom } = makeWorld(t);
  put(join(worldRoom, '声音', 'tone.wav'), '0123456789');
  const audio = (range?: string) => request(audioUrl('tone.wav'), {
    method: 'HEAD', worldRoom: () => worldRoom, room: () => undefined, ...(range ? { headers: { range } } : {}),
  });

  const whole = await audio();
  assert.equal(whole.status, 200);
  assert.equal(whole.headers['content-type'], 'audio/wav');
  assert.equal(whole.headers['content-length'], 10);
  assert.equal(whole.headers['accept-ranges'], 'bytes');
  assert.equal(whole.headers['content-range'], undefined);
  assert.equal(whole.headers['cache-control'], 'private, max-age=0, must-revalidate');
  assert.equal(whole.headers['x-content-type-options'], 'nosniff');
  assert.equal(whole.body().byteLength, 0, 'HEAD sends headers but no body');

  const part = await audio('bytes=2-5');
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-type'], 'audio/wav');
  assert.equal(part.headers['content-length'], 4);
  assert.equal(part.headers['content-range'], 'bytes 2-5/10');
  assert.equal(part.body().byteLength, 0, 'HEAD sends headers but no body');

  const unsatisfiable = await audio('bytes=10-');
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers['content-range'], 'bytes */10');
  assert.equal(unsatisfiable.headers['accept-ranges'], 'bytes');
  assert.equal(unsatisfiable.headers['content-type'], undefined);
  assert.equal(unsatisfiable.body().byteLength, 0, '416 has no body');

  // HEAD is opened for the audio stream only; the other content routes keep refusing it.
  for (const path of [textUrl('wiki', 'x.md'), galleryUrl('x.png'), `${ROOM}/shelf-thumb?path=x.png`]) {
    const out = await request(path, { method: 'HEAD', worldRoom: () => worldRoom, room: () => undefined });
    assert.equal(out.status, 405, path);
    assert.equal(out.headers.allow, 'GET', path);
    assert.equal(out.headers['content-type'], 'application/json; charset=utf-8', path);
  }
});

test('galleryFile serves world room/画 images as a fallback after the installed room\'s own files', async (t) => {
  const { worldRoom } = makeWorld(t);
  const roomDir = join(makeScratch(t), 'installed-room');
  put(join(roomDir, 'index.html'), '<html>installed room</html>');
  put(join(roomDir, 'js', 'app.js'), 'console.log("room")');
  put(join(roomDir, '画', 'shared.png'), 'ROOM-SHARED');
  put(join(worldRoom, '画', 'shared.png'), 'WORLD-SHARED');
  put(join(worldRoom, '画', 'only.png'), 'WORLD-ONLY');

  const shared = await request(galleryUrl('shared.png'), { room: () => roomDir, worldRoom: () => worldRoom });
  assert.equal(shared.status, 200);
  assert.equal(shared.text(), 'ROOM-SHARED', 'the installed room package wins over the world gallery');
  assert.equal(shared.headers['content-type'], 'image/png');

  const only = await request(galleryUrl('only.png'), { room: () => roomDir, worldRoom: () => worldRoom });
  assert.equal(only.status, 200);
  assert.equal(only.text(), 'WORLD-ONLY');
  assert.equal(only.headers['content-type'], 'image/png');
  assert.equal(only.headers['cache-control'], 'no-cache');
  assert.equal(only.headers['x-content-type-options'], 'nosniff');
  assert.equal(only.headers['accept-ranges'], 'bytes');
  assert.equal(only.headers['content-length'], Buffer.byteLength('WORLD-ONLY'));
  assert.match(String(only.headers['content-security-policy']), /frame-ancestors 'self'/);
  assert.equal(only.headers['access-control-allow-origin'], undefined);

  // The static room page and its scripts are untouched.
  const page = await request(`${ROOM}/index.html`, { room: () => roomDir, worldRoom: () => worldRoom });
  assert.equal(page.status, 200);
  assert.equal(page.text(), '<html>installed room</html>');
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  const script = await request(`${ROOM}/js/app.js`, { room: () => roomDir, worldRoom: () => worldRoom });
  assert.equal(script.status, 200);
  assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8');

  // A world-only image still needs the room package installed, as the rest of the room route does.
  const noRoom = await request(galleryUrl('only.png'), { worldRoom: () => worldRoom });
  assert.equal(noRoom.status, 404);
  assert.match((json(noRoom.text()) as { error: string }).error, /小屋还没安装/);
  assert.equal((await request(galleryUrl('only.png'), { room: () => roomDir })).status, 404, 'no world room means no fallback');
});

test('gallery fallback accepts png, jpg, jpeg, webp and gif and is case-insensitive on Windows', async (t) => {
  const { worldRoom } = makeWorld(t);
  const roomDir = join(makeScratch(t), 'installed-room');
  put(join(roomDir, 'index.html'), '<html></html>');
  const expected: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  };
  for (const [ext, type] of Object.entries(expected)) {
    put(join(worldRoom, '画', `pic${ext}`), `image${ext}`);
    const out = await request(galleryUrl(`pic${ext}`), { room: () => roomDir, worldRoom: () => worldRoom });
    assert.equal(out.status, 200, ext);
    assert.equal(out.headers['content-type'], type, ext);
    assert.equal(out.text(), `image${ext}`, ext);
  }

  // A nested picture addressed the same way the index reports it; encodeURIComponent(path) works because the marker
  // is decoded once as a whole.
  put(join(worldRoom, '画', 'sub', 'deep.JPG'), 'nested-jpeg');
  const nested = await request(galleryUrl('sub/deep.JPG'), { room: () => roomDir, worldRoom: () => worldRoom });
  assert.equal(nested.status, 200);
  assert.equal(nested.headers['content-type'], 'image/jpeg');
  assert.equal(nested.text(), 'nested-jpeg');

  put(join(worldRoom, '画', 'Case', 'Mixed.PNG'), 'case-image');
  const caseOut = await request(galleryUrl('case/mixed.png'), { room: () => roomDir, worldRoom: () => worldRoom });
  const caseInsensitive = existsSync(join(worldRoom, '画', 'case', 'mixed.png'));
  if (caseInsensitive) {
    assert.equal(caseOut.status, 200);
    assert.equal(caseOut.headers['content-type'], 'image/png');
    assert.equal(caseOut.text(), 'case-image');
  } else {
    assert.equal(caseOut.status, 404, 'the on-disk case must match on a case-sensitive volume');
  }

  for (const rel of ['note.txt', 'picture.svg', 'picture.bmp', 'pic.png.bak', 'sub', 'sub/', 'missing.png']) {
    assert.equal((await request(galleryUrl(rel), { room: () => roomDir, worldRoom: () => worldRoom })).status, 404, rel);
  }
  assert.equal((await request(`${ROOM}/画/pic.png`, { room: () => roomDir, worldRoom: () => worldRoom })).status, 200, 'raw unencoded Chinese marker works');
});

test('gallery refuses traversal, absolute paths, backslashes, NUL and malformed escapes', async (t) => {
  const { dir, worldRoom } = makeWorld(t);
  const roomDir = join(makeScratch(t), 'installed-room');
  put(join(roomDir, 'index.html'), '<html></html>');
  put(join(dir, 'secret.png'), 'OUTSIDE-IMAGE');
  put(join(worldRoom, '画', 'keep.png'), 'keep');
  put(join(worldRoom, '画', 'sub', 'page.png'), 'page');

  const bad = [
    `${ROOM}/画/%2e%2e/secret.png`,
    `${ROOM}/画/%2e%2e%2fsecret.png`,
    `${ROOM}/画/sub/%2e%2e/%2e%2e/secret.png`,
    `${ROOM}/画/sub/..%2f..%2fsecret.png`,
    `${ROOM}/画/..%5csecret.png`,
    `${ROOM}/画/sub%5cpage.png`,
    `${ROOM}/画/%2fetc%2fpasswd.png`,
    `${ROOM}/画//etc/passwd`,
    `${ROOM}/画//keep.png`,
    `${ROOM}/画/a%00.png`,
    `${ROOM}/画/%ZZ.png`,
    `${ROOM}/画/%252e%252e/secret.png`,
    `${ROOM}/画/keep.png/`,
    `${ROOM}/画/`,
  ];
  for (const url of bad) {
    const out = await request(url, { room: () => roomDir, worldRoom: () => worldRoom });
    assert.equal(out.status, 404, url);
    assert.ok(!out.text().includes('OUTSIDE-IMAGE'), `${url} leaked the file outside`);
  }
  assert.equal((await request(galleryUrl('sub/page.png'), { room: () => roomDir, worldRoom: () => worldRoom })).status, 200);
});

test('gallery refuses linked components, linked roots and a linked room', async (t) => {
  const { dir, worldRoom } = makeWorld(t);
  const roomDir = join(makeScratch(t), 'installed-room');
  put(join(roomDir, 'index.html'), '<html></html>');
  const base = makeScratch(t);
  const outside = join(base, 'outside');
  put(join(outside, 'secret.png'), 'OUTSIDE-IMAGE');
  put(join(outside, 'sub', 'secret.png'), 'OUTSIDE-IMAGE-2');
  put(join(worldRoom, '画', 'keep.png'), 'keep');
  put(join(worldRoom, '画', 'real', 'inner.png'), 'inner');
  linkDir(outside, join(worldRoom, '画', 'escape'));
  linkDir(join(worldRoom, '画', 'real'), join(worldRoom, '画', 'alias'));

  assert.equal((await request(galleryUrl('escape/secret.png'), { room: () => roomDir, worldRoom: () => worldRoom })).status, 404);
  assert.equal((await request(galleryUrl('alias/inner.png'), { room: () => roomDir, worldRoom: () => worldRoom })).status, 404, 'in-root links are refused too');
  assert.equal((await request(galleryUrl('keep.png'), { room: () => roomDir, worldRoom: () => worldRoom })).status, 200);
  const linkedFile = tryLinkFile(join(outside, 'secret.png'), join(worldRoom, '画', 'file-link.png'));
  if (linkedFile) {
    assert.equal((await request(galleryUrl('file-link.png'), { room: () => roomDir, worldRoom: () => worldRoom })).status, 404);
  }

  // The gallery root itself is a link leaving the room.
  const world2 = join(dir, 'world2');
  const room2 = join(world2, 'room');
  mkdirSync(room2, { recursive: true });
  linkDir(outside, join(room2, '画'));
  assert.equal((await request(galleryUrl('secret.png'), { room: () => roomDir, worldRoom: () => room2 })).status, 404);

  // The room itself is a link leaving its world.
  const world3 = join(dir, 'world3');
  mkdirSync(world3, { recursive: true });
  linkDir(room2, join(world3, 'room'));
  assert.equal((await request(galleryUrl('secret.png'), { room: () => roomDir, worldRoom: () => join(world3, 'room') })).status, 404);
});

test('gallery is isolated per world prefix and cannot reach another world\'s pictures', async (t) => {
  const fish = makeWorld(t);
  const otter = makeWorld(t);
  const roomDir = join(makeScratch(t), 'installed-room');
  put(join(roomDir, 'index.html'), '<html></html>');
  put(join(fish.worldRoom, '画', 'fish.png'), 'FISH-IMAGE');
  put(join(otter.worldRoom, '画', 'otter.png'), 'OTTER-IMAGE');
  put(join(fish.worldRoom, '声音', 'fish.mp3'), 'FISH-AUDIO');
  put(join(otter.worldRoom, '声音', 'otter.mp3'), 'OTTER-AUDIO');
  put(join(fish.worldRoom, '笔记', 'fish.md'), 'FISH-NOTE');
  put(join(otter.worldRoom, '笔记', 'otter.md'), 'OTTER-NOTE');

  const fishGallery = await request(galleryUrl('fish.png'), { room: () => roomDir, worldRoom: () => fish.worldRoom });
  assert.equal(fishGallery.status, 200);
  assert.equal(fishGallery.text(), 'FISH-IMAGE');
  const otterGallery = await request(galleryUrl('otter.png', OTHER_ROOM), { room: () => roomDir, worldRoom: () => otter.worldRoom, world: 'otter' });
  assert.equal(otterGallery.status, 200);
  assert.equal(otterGallery.text(), 'OTTER-IMAGE');

  // Same installed room, but a request addressed to another world's prefix is not answered by this world's route.
  const crossed = await request(`${OTHER_ROOM}/画/fish.png`, { room: () => roomDir, worldRoom: () => fish.worldRoom });
  assert.equal(crossed.status, 404);
  assert.equal((await request(`${ROOM}/画/otter.png`, { room: () => roomDir, worldRoom: () => otter.worldRoom, world: 'otter' })).status, 404);

  const fishText = await request(textUrl('notes', 'fish.md'), { worldRoom: () => fish.worldRoom });
  assert.equal(fishText.status, 200);
  assert.equal((json(fishText.text()) as ShelfTextFile).text, 'FISH-NOTE');
  const otterText = await request(textUrl('notes', 'otter.md', OTHER_ROOM), { worldRoom: () => otter.worldRoom, world: 'otter' });
  assert.equal(otterText.status, 200);
  assert.equal((json(otterText.text()) as ShelfTextFile).text, 'OTTER-NOTE');
  assert.equal((await request(textUrl('notes', 'otter.md'), { worldRoom: () => fish.worldRoom })).status, 404);
  assert.equal((await request(textUrl('notes', 'fish.md', OTHER_ROOM), { worldRoom: () => fish.worldRoom })).status, 404);

  const fishAudio = await request(audioUrl('fish.mp3'), { worldRoom: () => fish.worldRoom });
  assert.equal(fishAudio.status, 200);
  assert.equal(fishAudio.text(), 'FISH-AUDIO');
  assert.equal((await request(audioUrl('otter.mp3', OTHER_ROOM), { worldRoom: () => otter.worldRoom, world: 'otter' })).status, 200);
  assert.equal((await request(audioUrl('otter.mp3'), { worldRoom: () => fish.worldRoom })).status, 404);
  assert.equal((await request(audioUrl('fish.mp3', OTHER_ROOM), { worldRoom: () => fish.worldRoom })).status, 404);

  // A link inside one world's book pointing at another world's gallery is not followed.
  linkDir(join(otter.worldRoom, '画'), join(fish.worldRoom, '画', 'other-world'));
  assert.equal((await request(galleryUrl('other-world/otter.png'), { room: () => roomDir, worldRoom: () => fish.worldRoom })).status, 404);

  // Direct calls keep the prefix check too.
  assert.equal(galleryFile(fish.worldRoom, ROOM, `${OTHER_ROOM}/画/fish.png`), undefined);
  assert.ok(galleryFile(fish.worldRoom, ROOM, `${ROOM}/画/fish.png`));
});

test('shelf-thumb is never served, pre-rendered thumbnail folders are ignored, and the module exports no thumbnail route', async (t) => {
  const module = await import('../src/console/shelfContent.ts');
  assert.ok(!('handleShelfThumb' in module));
  assert.ok(!('shelfThumbKey' in module));
  assert.ok(!('handleShelfContent' in module));

  const { worldRoom } = makeWorld(t);
  const roomDir = join(makeScratch(t), 'installed-room');
  const hash = 'a'.repeat(40);
  // Build the cache-folder name at runtime so no pre-rendered asset path is baked into this repository.
  const cacheDir = ['thumb', 's'].join('');
  put(join(roomDir, 'index.html'), '<html></html>');
  put(join(roomDir, cacheDir, `${hash}.jpg`), 'PRIVATE-PRE-RENDERED');
  put(join(worldRoom, '画', 'pic.png'), 'REAL-IMAGE');
  put(join(worldRoom, cacheDir, 'other.jpg'), 'WORLD-PRE-RENDERED');

  const thumbRoute = await request(`${ROOM}/shelf-thumb?path=${encodeURIComponent('pic.png')}`, { room: () => roomDir, worldRoom: () => worldRoom });
  assert.equal(thumbRoute.status, 404);
  assert.ok(!thumbRoute.text().includes('PRIVATE-PRE-RENDERED'));
  assert.equal((await request(`${ROOM}/${cacheDir}/${hash}.jpg`, { room: () => roomDir, worldRoom: () => worldRoom })).status, 404);
  assert.equal((await request(`${ROOM}/${cacheDir}/other.jpg`, { room: () => roomDir, worldRoom: () => worldRoom })).status, 404);

  // The original picture is served, without any pre-rendered thumbnail existing for it.
  const original = await request(galleryUrl('pic.png'), { room: () => roomDir, worldRoom: () => worldRoom });
  assert.equal(original.status, 200);
  assert.equal(original.text(), 'REAL-IMAGE');
});

test('shelf-text and shelf-audio are same-origin, host-checked GET routes that work without the room package', async (t) => {
  const { worldRoom } = makeWorld(t);
  put(join(worldRoom, '笔记', 'keep.md'), 'keep');
  put(join(worldRoom, '声音', 'keep.mp3'), 'audio');
  const worldRoomFn = () => worldRoom;
  let roomReads = 0;
  const room = () => { roomReads++; return undefined; };

  for (const [url, allow] of [[textUrl('notes', 'keep.md'), 'GET'], [audioUrl('keep.mp3'), 'GET, HEAD']] as const) {
    const ok = await request(url, { room, worldRoom: worldRoomFn, shelf: SHELF });
    assert.equal(ok.status, 200, url);
    assert.equal((await request(url, { room, worldRoom: worldRoomFn, shelf: SHELF, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, url);
    assert.equal((await request(url, { room, worldRoom: worldRoomFn, shelf: SHELF, headers: { host: 'rebind.example' } })).status, 403, url);
    assert.equal((await request(url, { room, worldRoom: worldRoomFn, shelf: SHELF, headers: { host: 'DSH.lan:8443' }, allowed: ['dsh.lan'] })).status, 200, url);
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const denied = await request(url, { room, worldRoom: worldRoomFn, shelf: SHELF, method });
      assert.equal(denied.status, 405, `${method} ${url}`);
      assert.equal(denied.headers.allow, allow, `${method} ${url}`);
      assert.match((json(denied.text()) as { error: string }).error, /method not allowed/);
    }
  }
  assert.equal(roomReads, 0, 'the content routes never need or read the installed room package');

  // A missing world room configuration is a JSON error, not a crash.
  const missing = await request(textUrl('notes', 'keep.md'), { room, worldRoom: () => undefined, shelf: SHELF });
  assert.equal(missing.status, 503);
  assert.equal(missing.headers['content-type'], 'application/json; charset=utf-8');
  assert.match((json(missing.text()) as { error: string }).error, /数据目录/);

  // The index and content routes still validate host and origin on the same route.
  assert.equal((await request(`${ROOM}/shelf-index`, { worldRoom: worldRoomFn, shelf: SHELF, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await request(`${ROOM}/shelf-index`, { worldRoom: worldRoomFn, shelf: SHELF, headers: { host: 'rebind.example' } })).status, 403);
});

test('the text book definitions match the index folders and expose no diary text book', () => {
  assert.deepEqual([...SHELF_TEXT_BOOK_IDS].sort(), ['notes', 'reading', 'wiki']);
  assert.equal(SHELF_TEXT_BOOKS.wiki.folder, '认识');
  assert.equal(SHELF_TEXT_BOOKS.notes.folder, '笔记');
  assert.equal(SHELF_TEXT_BOOKS.reading.folder, '书架');
  assert.equal(SHELF_TEXT_BOOKS.wiki.topLevel, true);
  assert.equal(SHELF_TEXT_BOOKS.notes.topLevel, false);
  assert.equal(SHELF_TEXT_BOOKS.reading.topLevel, true);
  assert.equal('diary' in SHELF_TEXT_BOOKS, false);

  // Pure resolvers return the real path and reject bad requests rather than guessing.
  const root = mkdtempSync(join(tmpdir(), 'dsh-shelf-resolve-'));
  try {
    const worldRoom = join(root, 'world', 'room');
    put(join(worldRoom, '笔记', 'a.md'), 'a');
    put(join(worldRoom, '声音', 'b.mp3'), 'b');
    const text = resolveShelfText(worldRoom, 'notes', 'a.md');
    assert.equal(text.rel, 'a.md');
    assert.equal(text.stat.size, 1);
    assert.ok(text.real.endsWith('a.md'));
    assert.equal(resolveShelfAudio(worldRoom, 'b.mp3').ext, '.mp3');
    assert.throws(() => resolveShelfText(worldRoom, 'notes', '../a.md'), (error: unknown) => (error as { status?: number }).status === 400);
    assert.throws(() => resolveShelfAudio(worldRoom, 'b.txt'), (error: unknown) => (error as { status?: number }).status === 400);
    assert.throws(() => resolveShelfText(worldRoom, 'diary', 'a.md'), (error: unknown) => (error as { status?: number }).status === 400);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
