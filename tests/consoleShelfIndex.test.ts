import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readShelfIndex, SHELF_BOOK_DEFS, SHELF_BOOK_IDS, SHELF_INDEX_SCHEMA, type ShelfBook, type ShelfBookId, type ShelfIndex, type ShelfIndexOptions } from '../src/console/shelfIndex.ts';
import { roomRoute, type RoomShelfWorld } from '../src/console/room.ts';
import { worldPath } from 'dsh-world-core/internal/worldRoutes';

const WORLD_ID = 'test-world';
const TOKYO = 'Asia/Tokyo';
const NOW = Date.UTC(2026, 0, 2, 18, 30, 0);

/** A fresh temporary world folder; `room` is `<world>/room` and `diary` is its sibling. */
function makeWorld(t: TestContext): { dir: string; worldRoom: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-shelf-'));
  const worldRoom = join(dir, 'room');
  mkdirSync(worldRoom, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, worldRoom };
}

/** Write a fixture file, creating its folders, and optionally set an exact mtime (UTC). */
function put(path: string, content = 'x', mtimeUtc?: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mtimeUtc) {
    const seconds = Date.parse(mtimeUtc) / 1000;
    utimesSync(path, seconds, seconds);
  }
}

function linkDir(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
}

function read(worldRoom: string | undefined, overrides: Partial<ShelfIndexOptions> = {}): ShelfIndex {
  return readShelfIndex(worldRoom, { worldId: WORLD_ID, timeZone: TOKYO, now: () => NOW, ...overrides });
}

function book(index: ShelfIndex, id: ShelfBookId): ShelfBook {
  const found = index.books.find(entry => entry.id === id);
  assert.ok(found, `book ${id} is present`);
  return found;
}

function paths(index: ShelfIndex, id: ShelfBookId): string[] {
  return book(index, id).items.map(item => item.path);
}

test('a world with nothing to index gets six empty books in its own name and timezone', (t) => {
  const { dir, worldRoom } = makeWorld(t);
  const index = read(worldRoom);
  assert.equal(index.schema, SHELF_INDEX_SCHEMA);
  assert.equal(index.timezone, TOKYO);
  assert.equal(index.world, WORLD_ID, 'the world id comes from the configuration, not the folder name');
  assert.equal(index.generatedAt, '2026-01-03 03:30:00');
  assert.deepEqual(index.counts, { diary: 0, wiki: 0, gallery: 0, audio: 0, notes: 0, reading: 0 });
  assert.equal(index.total, 0);
  assert.deepEqual(index.books.map(entry => entry.id), [...SHELF_BOOK_IDS]);
  assert.deepEqual(index.books.map(entry => entry.title), ['日记', '认识', '画册', '声音', '笔记', '书架']);
  for (const entry of index.books) {
    assert.equal(entry.count, 0);
    assert.equal(entry.range, '');
    assert.deepEqual(entry.items, []);
  }
  assert.deepEqual(index.books.map(entry => entry.id), SHELF_BOOK_DEFS.map(def => def.id));

  for (const missing of [join(dir, 'absent-room'), undefined]) {
    const empty = read(missing, { worldId: 'another-world' });
    assert.equal(empty.total, 0, String(missing));
    assert.equal(empty.world, 'another-world');
    assert.equal(empty.timezone, TOKYO);
    assert.equal(empty.books.length, 6);
  }
});

test('the six books list their files with size, extension, path and world-local dates and no file contents', (t) => {
  const { dir, worldRoom } = makeWorld(t);
  const diaryText = '# 2026-01-02\nSECRET-DIARY-TEXT 今天写了很多不能出现在索引里的话。';
  put(join(dir, 'diary', '2026-01-02.md'), diaryText, '2026-01-02T18:30:00Z');
  put(join(dir, 'diary', '2026-01-01.md'), 'yesterday', '2026-01-01T00:00:00Z');
  put(join(worldRoom, '认识', '人物.md'), 'wiki person', '2026-01-03T01:00:00Z');
  put(join(worldRoom, '认识', '世界.md'), 'wiki world', '2026-01-02T15:00:00Z');
  put(join(worldRoom, '画', 'sun.png'), 'sun', '2026-01-02T16:00:00Z');
  put(join(worldRoom, '画', 'sub', 'sea.JPG'), 'sea', '2026-01-02T17:00:00Z');
  put(join(worldRoom, '声音', 'song.mp3'), 'song', '2026-01-01T03:00:00Z');
  put(join(worldRoom, '声音', 'sub', 'clip.wav'), 'clip', '2026-01-01T04:00:00Z');
  put(join(worldRoom, '笔记', 'one.md'), 'note one', '2025-12-31T20:00:00Z');
  put(join(worldRoom, '笔记', 'sub', 'two.md'), 'note two', '2025-12-31T21:00:00Z');
  put(join(worldRoom, '书架', 'book.md'), 'a book', '2026-01-02T10:00:00Z');
  put(join(worldRoom, '书架', 'another.md'), 'another book', '2026-01-02T11:00:00Z');

  const index = read(worldRoom);
  assert.equal(index.generatedAt, '2026-01-03 03:30:00');
  assert.deepEqual(index.counts, { diary: 2, wiki: 2, gallery: 2, audio: 2, notes: 2, reading: 2 });
  assert.equal(index.total, 12);
  assert.equal(index.timezone, TOKYO);
  assert.equal(index.world, WORLD_ID);

  assert.deepEqual(paths(index, 'diary'), ['2026-01-02.md', '2026-01-01.md'], 'newest date first');
  assert.equal(book(index, 'diary').range, '2026-01-01 → 2026-01-02');
  assert.deepEqual(book(index, 'diary').items[0], {
    title: '2026-01-02', path: '2026-01-02.md', folder: '', date: '2026-01-02', time: '03:30',
    size: Buffer.byteLength(diaryText), ext: 'md', mtime: '2026-01-02 03:30',
  });
  assert.deepEqual(Object.keys(book(index, 'diary').items[0]!).sort(), ['date', 'ext', 'folder', 'mtime', 'path', 'size', 'time', 'title']);
  assert.equal(book(index, 'diary').items[1]!.time, '09:00');
  assert.ok(!JSON.stringify(index).includes('SECRET-DIARY-TEXT'), 'diary text is never read into the index');

  assert.deepEqual(paths(index, 'wiki'), ['世界.md', '人物.md'], 'wiki pages sort by name when there is no read order');
  assert.equal(book(index, 'wiki').items[0]!.title, '世界');
  assert.equal(book(index, 'wiki').items[0]!.time, '00:00', 'midnight is 00:00 in the world timezone');
  assert.equal(book(index, 'wiki').items[1]!.time, '10:00');

  assert.deepEqual(paths(index, 'gallery'), ['sub/sea.JPG', 'sun.png'], 'newest image first');
  const sea = book(index, 'gallery').items[0]!;
  assert.deepEqual([sea.title, sea.folder, sea.ext, sea.date, sea.time, sea.mtime], ['sea', 'sub', 'jpg', '2026-01-03', '02:00', '2026-01-03 02:00']);
  assert.equal(sea.size, 3);
  assert.equal(book(index, 'gallery').range, '2026-01-03');

  assert.deepEqual(paths(index, 'audio'), ['sub/clip.wav', 'song.mp3']);
  assert.deepEqual(book(index, 'audio').items.map(item => [item.title, item.folder, item.ext, item.time]), [
    ['clip', 'sub', 'wav', '13:00'], ['song', '', 'mp3', '12:00'],
  ]);

  assert.deepEqual(paths(index, 'notes'), ['sub/two.md', 'one.md']);
  assert.deepEqual(book(index, 'notes').items.map(item => [item.folder, item.date, item.time]), [
    ['sub', '2026-01-01', '06:00'], ['', '2026-01-01', '05:00'],
  ]);

  assert.deepEqual(paths(index, 'reading'), ['another.md', 'book.md']);
  assert.deepEqual(book(index, 'reading').items.map(item => [item.title, item.time]), [['another', '20:00'], ['book', '19:00']]);
  assert.equal(book(index, 'reading').range, '2026-01-02');
});

test('dates and times follow the configured world timezone, and an unreadable zone is shown as UTC instead of throwing', (t) => {
  const { worldRoom } = makeWorld(t);
  put(join(worldRoom, '画', 'fireworks.png'), 'png', '2025-12-31T20:00:00Z');
  const now = () => Date.UTC(2026, 0, 1, 0, 30, 0);

  const tokyo = read(worldRoom, { timeZone: TOKYO, now });
  assert.equal(tokyo.timezone, TOKYO);
  assert.equal(tokyo.generatedAt, '2026-01-01 09:30:00');
  assert.deepEqual([tokyo.books[2]!.items[0]!.date, tokyo.books[2]!.items[0]!.time], ['2026-01-01', '05:00']);

  const newYork = read(worldRoom, { timeZone: 'America/New_York', now });
  assert.equal(newYork.timezone, 'America/New_York');
  assert.equal(newYork.generatedAt, '2025-12-31 19:30:00');
  assert.deepEqual([newYork.books[2]!.items[0]!.date, newYork.books[2]!.items[0]!.time], ['2025-12-31', '15:00']);

  const utc = read(worldRoom, { timeZone: 'UTC', now });
  assert.equal(utc.generatedAt, '2026-01-01 00:30:00');
  assert.deepEqual([utc.books[2]!.items[0]!.date, utc.books[2]!.items[0]!.time], ['2025-12-31', '20:00']);

  const broken = read(worldRoom, { timeZone: 'Not/AZone', now });
  assert.equal(broken.timezone, 'UTC', 'the payload says which zone was actually used');
  assert.equal(broken.generatedAt, '2026-01-01 00:30:00');
  assert.deepEqual([broken.books[2]!.items[0]!.date, broken.books[2]!.items[0]!.time], ['2025-12-31', '20:00']);
});

test('only the top level of diary, 认识 and 书架 is listed; 画, 声音 and 笔记 include nested folders', (t) => {
  const { dir, worldRoom } = makeWorld(t);
  put(join(dir, 'diary', '2026-01-02.md'), 'top');
  put(join(dir, 'diary', 'nested', '2026-01-03.md'), 'nested diary');
  put(join(worldRoom, '认识', 'top.md'), 'top');
  put(join(worldRoom, '认识', 'nested', 'deep.md'), 'nested wiki');
  put(join(worldRoom, '书架', 'top.md'), 'top');
  put(join(worldRoom, '书架', 'nested', 'deep.md'), 'nested reading');
  put(join(worldRoom, '笔记', 'top.md'), 'top');
  put(join(worldRoom, '笔记', 'nested', 'deep.md'), 'nested note');
  put(join(worldRoom, '画', 'top.png'), 'top');
  put(join(worldRoom, '画', 'nested', 'deep.png'), 'nested picture');
  put(join(worldRoom, '声音', 'top.mp3'), 'top');
  put(join(worldRoom, '声音', 'nested', 'deep.mp3'), 'nested sound');

  const index = read(worldRoom);
  assert.deepEqual(paths(index, 'diary'), ['2026-01-02.md']);
  assert.deepEqual(paths(index, 'wiki'), ['top.md']);
  assert.deepEqual(paths(index, 'reading'), ['top.md']);
  assert.deepEqual(paths(index, 'notes').sort(), ['nested/deep.md', 'top.md']);
  assert.deepEqual(paths(index, 'gallery').sort(), ['nested/deep.png', 'top.png']);
  assert.deepEqual(paths(index, 'audio').sort(), ['nested/deep.mp3', 'top.mp3']);
});

test('each book accepts only its own extensions, case-insensitively', (t) => {
  const { dir, worldRoom } = makeWorld(t);
  for (const name of ['a.png', 'b.PNG', 'c.jpg', 'd.JPEG', 'e.gif', 'f.webp']) put(join(worldRoom, '画', name), 'x');
  for (const name of ['no.svg', 'no.bmp', 'no.txt', 'no.png.bak', 'no.png.BAK', 'no.png.bak-1']) put(join(worldRoom, '画', name), 'x');
  for (const name of ['a.wav', 'b.WAV', 'c.mp3', 'd.flac', 'e.m4a', 'f.ogg', 'g.opus', 'h.aac']) put(join(worldRoom, '声音', name), 'x');
  for (const name of ['no.wma', 'no.mp4', 'no.txt', 'no.mp3.bak_1']) put(join(worldRoom, '声音', name), 'x');
  for (const folder of ['认识', '笔记', '书架']) {
    for (const name of ['a.md', 'b.MD', 'c.Md']) put(join(worldRoom, folder, name), 'x');
    for (const name of ['no.txt', 'no.markdown', 'no.mdx']) put(join(worldRoom, folder, name), 'x');
  }
  put(join(worldRoom, '认识', 'skip.bak.md'), 'x');
  put(join(dir, 'diary', '2026-01-02.MD'), 'x');
  put(join(dir, 'diary', '2026-01-03.txt'), 'x');
  put(join(dir, 'diary', '2026-01-04.md.bak'), 'x');

  const index = read(worldRoom);
  assert.equal(index.counts.gallery, 6);
  assert.deepEqual(book(index, 'gallery').items.map(item => item.ext).sort(), ['gif', 'jpeg', 'jpg', 'png', 'png', 'webp']);
  assert.equal(index.counts.audio, 8);
  assert.deepEqual(book(index, 'audio').items.map(item => item.ext).sort(), ['aac', 'flac', 'm4a', 'mp3', 'ogg', 'opus', 'wav', 'wav']);
  for (const folder of ['wiki', 'notes', 'reading'] as const) {
    assert.equal(index.counts[folder], 3, folder);
    assert.deepEqual(book(index, folder).items.map(item => item.ext).sort(), ['md', 'md', 'md']);
  }
  assert.equal(index.counts.diary, 1, 'only a date-named .md is a diary page; .MD is accepted, other extensions are not');
  assert.equal(book(index, 'diary').items[0]!.title, '2026-01-02');
});

test('diary entries are real calendar dates named YYYY-MM-DD.md', (t) => {
  const { dir, worldRoom } = makeWorld(t);
  for (const name of ['2024-02-29.md', '2025-12-31.md', '2026-01-02.md']) put(join(dir, 'diary', name), 'ok');
  for (const name of ['2026-02-29.md', '2026-02-30.md', '2026-13-01.md', '2026-00-10.md', '2026-01-00.md',
    '2026-1-2.md', '2026-01-02-notes.md', 'note-2026-01-02.md', '2026-01-02.md.bak', '2026-01-02.txt', '2026-01-02.md.md']) {
    put(join(dir, 'diary', name), 'not a diary page');
  }

  const index = read(worldRoom);
  assert.deepEqual(book(index, 'diary').items.map(item => item.title), ['2026-01-02', '2025-12-31', '2024-02-29']);
  assert.deepEqual(book(index, 'diary').items.map(item => item.path), ['2026-01-02.md', '2025-12-31.md', '2024-02-29.md']);
  assert.deepEqual(book(index, 'diary').items.map(item => item.date), ['2026-01-02', '2025-12-31', '2024-02-29']);
  assert.equal(book(index, 'diary').range, '2024-02-29 → 2026-01-02');
});

test('hidden entries, protected folders and backups stay out, while ordinary underscore pages stay in', (t) => {
  const { dir, worldRoom } = makeWorld(t);
  put(join(worldRoom, '笔记', 'keep.md'), 'x');
  put(join(worldRoom, '笔记', '_草稿.md'), 'x');
  put(join(worldRoom, '笔记', 'ok', 'inside.md'), 'x');
  for (const name of [
    '笔记/.hidden.md', '笔记/.hidden-dir/x.md', '笔记/_归档/x.md', '笔记/node_modules/x.md', '笔记/NODE_MODULES/x.md',
    '笔记/__pycache__/x.md', '笔记/.git/x.md', '笔记/draft.bak.md', '笔记/draft.bak_1.md', '笔记/draft.md.bak', '笔记/ok/.nested/x.md',
  ]) put(join(worldRoom, name), 'skip');

  put(join(worldRoom, '画', 'pic.png'), 'x');
  put(join(worldRoom, '画', 'ok', 'good.png'), 'x');
  for (const name of ['画/.hidden.png', '画/.cache/t.png', '画/_归档/old.png', '画/node_modules/t.png', '画/__pycache__/t.png']) put(join(worldRoom, name), 'skip');

  put(join(worldRoom, '书架', '_摘录.md'), 'x');
  put(join(worldRoom, '书架', '.hidden.md'), 'x');
  put(join(worldRoom, '认识', '_总览.md'), 'x');
  put(join(worldRoom, '认识', '.hidden.md'), 'x');
  put(join(dir, 'diary', '2026-01-02.md'), 'x');
  put(join(dir, 'diary', '_归档', '2026-01-01.md'), 'x');

  const index = read(worldRoom);
  assert.deepEqual(paths(index, 'notes').sort(), ['_草稿.md', 'keep.md', 'ok/inside.md']);
  assert.deepEqual(paths(index, 'gallery').sort(), ['ok/good.png', 'pic.png']);
  assert.deepEqual(paths(index, 'reading'), ['_摘录.md']);
  assert.deepEqual(paths(index, 'wiki'), ['_总览.md']);
  assert.deepEqual(paths(index, 'diary'), ['2026-01-02.md']);
  assert.equal(index.total, 8);
});

test('links inside a root are never followed, and a root link or room link that leaves the world contributes nothing', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-shelf-links-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  // Links found while walking: an escaping folder, an in-root folder (must not be followed or looped), and a file link.
  const worldRoom = join(base, 'world', 'room');
  mkdirSync(worldRoom, { recursive: true });
  const outside = join(base, 'outside');
  put(join(outside, 'notes', 'secret.md'), 'secret');
  put(join(outside, 'gallery', 'secret.png'), 'secret');
  put(join(worldRoom, '笔记', 'keep.md'), 'x');
  put(join(worldRoom, '笔记', 'real', 'inner.md'), 'x');
  put(join(worldRoom, '画', 'keep.png'), 'x');
  linkDir(join(outside, 'notes'), join(worldRoom, '笔记', 'escape'));
  linkDir(join(worldRoom, '笔记', 'real'), join(worldRoom, '笔记', 'inner'));
  linkDir(join(outside, 'gallery'), join(worldRoom, '画', 'escape'));
  let fileLinkMade = false;
  try {
    symlinkSync(join(outside, 'notes', 'secret.md'), join(worldRoom, '笔记', 'file-link.md'), 'file');
    fileLinkMade = true;
  } catch {
    // File symlinks need an extra privilege on some Windows machines; folder junctions above still cover links.
  }
  let linked = read(worldRoom);
  assert.deepEqual(paths(linked, 'notes').sort(), ['keep.md', 'real/inner.md']);
  assert.deepEqual(paths(linked, 'gallery'), ['keep.png']);
  if (fileLinkMade) assert.ok(!paths(linked, 'notes').includes('file-link.md'));
  assert.equal(linked.total, 3);

  // A root link that points at a neighbouring folder with the same name prefix must be refused for every book.
  const world2 = join(base, 'world2');
  const world2Room = join(world2, 'room');
  mkdirSync(world2Room, { recursive: true });
  const neighbour = join(base, 'world2-other');
  put(join(neighbour, 'diary-out', '2026-01-01.md'), 'x');
  put(join(neighbour, 'wiki-out', 'leak.md'), 'x');
  put(join(neighbour, 'gallery-out', 'leak.png'), 'x');
  put(join(neighbour, 'audio-out', 'leak.mp3'), 'x');
  put(join(neighbour, 'notes-out', 'leak.md'), 'x');
  put(join(neighbour, 'reading-out', 'leak.md'), 'x');
  linkDir(join(neighbour, 'diary-out'), join(world2, 'diary'));
  linkDir(join(neighbour, 'wiki-out'), join(world2Room, '认识'));
  linkDir(join(neighbour, 'gallery-out'), join(world2Room, '画'));
  linkDir(join(neighbour, 'audio-out'), join(world2Room, '声音'));
  linkDir(join(neighbour, 'notes-out'), join(world2Room, '笔记'));
  linkDir(join(neighbour, 'reading-out'), join(world2Room, '书架'));
  linked = read(world2Room);
  assert.deepEqual(linked.counts, { diary: 0, wiki: 0, gallery: 0, audio: 0, notes: 0, reading: 0 }, 'roots must stay inside the world');
  assert.equal(linked.total, 0);

  // A room folder that is itself a link outside its world is not a valid world room at all.
  const world3 = join(base, 'world3');
  mkdirSync(join(world3, 'diary'), { recursive: true });
  put(join(world3, 'diary', '2026-01-02.md'), 'x');
  put(join(base, 'world3-other', 'room-out', '画', 'leak.png'), 'x');
  linkDir(join(base, 'world3-other', 'room-out'), join(world3, 'room'));
  const escaped = read(join(world3, 'room'));
  assert.equal(escaped.total, 0, 'an escaping room link does not leak its diary or pictures');
});

test('README/notes in a nested folder are still found, but a linked folder must not duplicate or hide them', (t) => {
  // A link that points inside the same root is skipped as a link, not followed as a second copy of the folder.
  const base = mkdtempSync(join(tmpdir(), 'dsh-shelf-inner-link-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const worldRoom = join(base, 'world', 'room');
  put(join(worldRoom, '笔记', 'real', 'page.md'), 'x');
  linkDir(join(worldRoom, '笔记', 'real'), join(worldRoom, '笔记', 'alias'));
  const index = read(worldRoom);
  assert.deepEqual(paths(index, 'notes'), ['real/page.md']);
  assert.equal(index.counts.notes, 1);
});

test('Windows matches paths and filenames case-insensitively', (t) => {
  const { dir, worldRoom } = makeWorld(t);
  put(join(dir, 'diary', '2026-01-02.md'), 'x');
  put(join(worldRoom, '画', 'pic.PNG'), 'x');
  put(join(worldRoom, '笔记', 'keep.MD'), 'x');
  put(join(worldRoom, '笔记', 'NODE_MODULES', 'skip.md'), 'x');

  const normal = read(worldRoom);
  assert.deepEqual([normal.counts.diary, normal.counts.gallery, normal.counts.notes], [1, 1, 1]);
  if (process.platform === 'win32') {
    const upper = read(worldRoom.toUpperCase());
    assert.deepEqual([upper.counts.diary, upper.counts.gallery, upper.counts.notes], [1, 1, 1], 'the configured root can be addressed with any case');
    assert.equal(upper.total, 3);
  }
});

const WORLD = worldPath('fish');
const ROOM = `${WORLD}/room`;

type Out = { status?: number; headers?: Record<string, string | number>; body?: Buffer | string };
async function request(url: string, init: {
  method?: string; headers?: Record<string, string>; allowed?: string[];
  room?: () => string | undefined; worldRoom?: () => string | undefined; shelf?: RoomShelfWorld;
} = {}): Promise<Out> {
  const out: Out = {};
  const res = {
    writeHead: (status: number, headers: Record<string, string | number> = {}) => { out.status = status; out.headers = headers; },
    end: (body?: Buffer | string) => { out.body = body; },
  };
  const route = roomRoute(WORLD, init.allowed ?? [], init.room ?? (() => undefined), init.worldRoom ?? (() => undefined), init.shelf);
  await route.handler({ method: init.method ?? 'GET', url, headers: { host: 'localhost:3080', ...init.headers } } as never, res as never);
  return out;
}

function listing(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).map(String).sort();
}

test('GET <world>/room/shelf-index answers JSON from the world room without needing the room package', async (t) => {
  const { dir, worldRoom } = makeWorld(t);
  put(join(dir, 'diary', '2026-01-02.md'), 'diary body that must not be echoed', '2026-01-02T18:30:00Z');
  put(join(worldRoom, '画', 'sun.png'), 'png', '2026-01-02T16:00:00Z');
  const before = listing(dir);
  let roomReads = 0;

  const out = await request(`${ROOM}/shelf-index`, {
    room: () => { roomReads++; return undefined; },
    worldRoom: () => worldRoom,
    shelf: { worldId: 'fish', timeZone: TOKYO },
  });
  assert.equal(out.status, 200);
  assert.equal(out.headers!['content-type'], 'application/json; charset=utf-8');
  assert.equal(out.headers!['cache-control'], 'no-store');
  assert.equal(out.headers!['x-content-type-options'], 'nosniff');
  assert.equal(out.headers!['access-control-allow-origin'], undefined);
  const body = JSON.parse(String(out.body)) as ShelfIndex;
  assert.equal(body.schema, SHELF_INDEX_SCHEMA);
  assert.equal(body.world, 'fish', 'the world id comes from the route configuration');
  assert.equal(body.timezone, TOKYO);
  assert.match(body.generatedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(body.counts.diary, 1);
  assert.equal(body.counts.gallery, 1);
  assert.equal(body.total, 2);
  assert.deepEqual(body.books.find(entry => entry.id === 'diary')!.items.map(item => item.title), ['2026-01-02']);
  assert.ok(!String(out.body).includes('diary body that must not be echoed'));
  assert.equal(roomReads, 0, 'the index does not require or read the installed room package');
  assert.deepEqual(listing(dir), before, 'serving an index writes nothing');
});

test('a world with no room folder is an empty index, not an error, and no folders are created', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-shelf-empty-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const worldRoom = join(dir, 'room');
  const out = await request(`${ROOM}/shelf-index`, {
    worldRoom: () => worldRoom,
    shelf: { worldId: 'fish', timeZone: 'UTC' },
  });
  assert.equal(out.status, 200);
  const body = JSON.parse(String(out.body)) as ShelfIndex;
  assert.equal(body.total, 0);
  assert.equal(body.world, 'fish');
  assert.equal(body.timezone, 'UTC');
  assert.deepEqual(body.books.map(entry => entry.id), [...SHELF_BOOK_IDS]);
  for (const entry of body.books) assert.deepEqual([entry.count, entry.range, entry.items], [0, '', []]);
  assert.ok(!existsSync(worldRoom), 'the index never creates the room or any ledger folder');
  assert.deepEqual(listing(dir), []);
});

test('the shelf index is same-origin, host-checked and GET only, and it does not open unknown shelf routes', async (t) => {
  const { worldRoom } = makeWorld(t);
  put(join(worldRoom, '笔记', 'keep.md'), 'x');
  const worldRoomFn = () => worldRoom;
  const shelf: RoomShelfWorld = { worldId: 'fish', timeZone: TOKYO };

  assert.equal((await request(`${ROOM}/shelf-index`, { worldRoom: worldRoomFn, shelf, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await request(`${ROOM}/shelf-index`, { worldRoom: worldRoomFn, shelf, headers: { host: 'rebind.example' } })).status, 403);
  assert.equal((await request(`${ROOM}/shelf-index`, { worldRoom: worldRoomFn, shelf, headers: { host: 'DSH.lan:8443' }, allowed: ['dsh.lan'] })).status, 200);
  assert.equal((await request(`${ROOM}/shelf-index?refresh=1`, { worldRoom: worldRoomFn, shelf })).status, 200, 'a query string does not change the read');

  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'PATCH']) {
    const denied = await request(`${ROOM}/shelf-index`, { method, worldRoom: worldRoomFn, shelf });
    assert.equal(denied.status, 405, method);
    assert.equal(denied.headers!.allow, 'GET', method);
  }

  const missingWorld = await request(`${ROOM}/shelf-index`, { worldRoom: worldRoomFn });
  assert.equal(missingWorld.status, 503, 'the index refuses to guess a world id or timezone');

  // PR-2 opens shelf-text and shelf-audio as live content GETs; without their parameters they are 400, not 404.
  for (const path of [`${ROOM}/shelf-text`, `${ROOM}/shelf-audio`]) {
    assert.equal((await request(path, { worldRoom: worldRoomFn, shelf })).status, 400, path);
  }
  // Thumbnails stay out of scope: shelf-thumb is not a route in this repository.
  for (const path of [`${ROOM}/shelf-thumb`, `${ROOM}/shelf-index/`, `${ROOM}/shelf-index/extra`, `${ROOM}/shelf-indexx`]) {
    assert.equal((await request(path, { worldRoom: worldRoomFn, shelf })).status, 404, path);
  }
  assert.equal((await request(`${worldPath('other')}/room/shelf-index`, { worldRoom: worldRoomFn, shelf })).status, 404, 'one world prefix does not answer for another world');
});
