import { lstatSync, readdirSync, realpathSync, statSync, type Dirent, type Stats } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { insideDir } from 'dsh-world-core/internal/worldScope';

/**
 * A read-only index of the hand-account folders a world may keep: `diary/*.md` (top level, `YYYY-MM-DD.md` only),
 * `room/认识/*.md` (top level), `room/画/**` images, `room/声音/**` audio, `room/笔记/**` `.md` and
 * `room/书架/*.md` (top level). Only names, sizes and modification times are read: no file contents, no excerpts,
 * no static snapshot. Missing folders are simply empty books; nothing is created or written.
 *
 * Each root must resolve inside the folder that owns it (the world for `diary`, the world's `room` for the rest),
 * links are never followed while walking, and hidden names, `_归档`, dependency/cache folders and backups are skipped.
 * The response mirrors the old static shelf snapshot in one object:
 *   { schema, generatedAt, timezone, world, counts, total, books:[{id,title,kicker,unit,blurb,countLabel,kindLabel,count,range,items}] }
 * Each item carries title/path/folder/date/time/size/ext/mtime, with date and time in the world's own timezone.
 */
export const SHELF_INDEX_SCHEMA = 1;
export const SHELF_BOOK_IDS = ['diary', 'wiki', 'gallery', 'audio', 'notes', 'reading'] as const;
export type ShelfBookId = (typeof SHELF_BOOK_IDS)[number];

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.opus', '.aac']);
const DIARY_NAME = /^(\d{4})-(\d{2})-(\d{2})\.md$/i;
/** Never index these even when they appear below a whitelisted root: they hold archives, dependencies or caches. */
const PROTECTED_DIRS = new Set(['_归档', 'node_modules', '__pycache__']);
const BACKUP_NAME = /\.bak(?:$|[-._])/i;
const FALLBACK_TIMEZONE = 'UTC';

export interface ShelfBookDef {
  id: ShelfBookId;
  title: string;
  kicker: string;
  unit: string;
  blurb: string;
  countLabel: string;
  kindLabel: string;
}

export const SHELF_BOOK_DEFS: readonly ShelfBookDef[] = [
  {
    id: 'diary', title: '日记', kicker: '日子', unit: '篇',
    blurb: '一天一天写下来的日子，按日期倒着排。', countLabel: '篇日记', kindLabel: '日记',
  },
  {
    id: 'wiki', title: '认识', kicker: '认识', unit: '页',
    blurb: '她认识的、想记住的事与人。', countLabel: '页认识', kindLabel: '认识页',
  },
  {
    id: 'gallery', title: '画册', kicker: '画', unit: '张',
    blurb: '自己画的、和 AI 一起画的，按日子新到旧挂好。', countLabel: '张画', kindLabel: '画',
  },
  {
    id: 'audio', title: '声音', kicker: '声音', unit: '段',
    blurb: '翻唱、录音和声音片段。', countLabel: '段声音', kindLabel: '声音',
  },
  {
    id: 'notes', title: '笔记', kicker: '笔记', unit: '篇',
    blurb: '学来的、试过的、还没想明白的，都先记在这里。', countLabel: '篇笔记', kindLabel: '笔记',
  },
  {
    id: 'reading', title: '书架', kicker: '读', unit: '篇',
    blurb: '读过的书，留下的页边与读后。', countLabel: '篇读书笔记', kindLabel: '读书笔记',
  },
];

export interface ShelfItem {
  title: string;
  path: string;
  folder: string;
  date: string;
  time: string;
  size: number;
  ext: string;
  mtime: string;
}

export interface ShelfBook extends ShelfBookDef {
  count: number;
  range: string;
  items: ShelfItem[];
}

export interface ShelfIndex {
  schema: typeof SHELF_INDEX_SCHEMA;
  generatedAt: string;
  timezone: string;
  world: string;
  counts: Record<ShelfBookId, number>;
  total: number;
  books: ShelfBook[];
}

export interface ShelfIndexOptions {
  /** The world's configured IANA timezone; dates and times in the index are shown in it. */
  timeZone: string;
  /** The world's configured id. The name is never guessed from the folder on disk. */
  worldId: string;
  now?: () => number;
}

interface FileRef {
  name: string;
  path: string;
  stat: Stats;
}

interface Clock {
  date(ms: number): string;
  time(ms: number): string;
  dateTime(ms: number): string;
}

function insideRoot(base: string, target: string): boolean {
  return insideDir(base, target);
}

/** A world's configured timezone, or UTC when the configuration names one Intl cannot read. */
function readableTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return FALLBACK_TIMEZONE;
  }
}

function makeClock(timeZone: string): Clock {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const partsAt = (ms: number) => {
    const parts = format.formatToParts(new Date(ms));
    const value = (type: string) => parts.find(part => part.type === type)?.value ?? '';
    return { date: `${value('year')}-${value('month')}-${value('day')}`, time: `${value('hour')}:${value('minute')}`, second: value('second') };
  };
  return {
    date: ms => partsAt(ms).date,
    time: ms => partsAt(ms).time,
    dateTime: ms => { const parts = partsAt(ms); return `${parts.date} ${parts.time}:${parts.second}`; },
  };
}

/** The real path of a directory, or undefined for a missing / non-directory / unreadable path. */
function realDir(path: string): string | undefined {
  if (!path) return undefined;
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

/** A whitelisted root, only when its real path stays inside the folder that owns it. */
function rootDir(parentReal: string, name: string): string | undefined {
  const real = realDir(join(parentReal, name));
  return real && insideRoot(parentReal, real) ? real : undefined;
}

/**
 * The world's real `room` folder and its owning world folder. The room path comes from the world's configuration;
 * a link that places the room outside that world is refused, so the sibling `diary` root can never drift elsewhere.
 */
function locateWorld(worldRoom: string): { roomReal: string; worldReal: string } | undefined {
  const roomReal = realDir(worldRoom);
  if (!roomReal) return undefined;
  const worldReal = realDir(dirname(resolve(worldRoom)));
  if (!worldReal || !insideRoot(worldReal, roomReal)) return undefined;
  return { roomReal, worldReal };
}

/** Names that are never indexed: hidden entries, protected folders and editor/backup copies. */
function skippedName(name: string): boolean {
  return !name || name.startsWith('.') || PROTECTED_DIRS.has(name.toLowerCase()) || BACKUP_NAME.test(name);
}

/** A regular file directly in `rootReal`; links are not followed for names inside a root. */
function topFile(rootReal: string, name: string): FileRef | undefined {
  if (skippedName(name)) return undefined;
  const path = join(rootReal, name);
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? { name, path, stat } : undefined;
  } catch {
    return undefined;
  }
}

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Regular files directly in a root, for the folders that only list their top level. */
function topFiles(rootReal: string): FileRef[] {
  const files: FileRef[] = [];
  for (const entry of entriesOf(rootReal)) {
    const file = topFile(rootReal, entry.name);
    if (file) files.push(file);
  }
  return files;
}

/** Every regular file below a root. Links are skipped entirely: a linked folder can hide cycles or escape the root. */
function walkFiles(rootReal: string): FileRef[] {
  const files: FileRef[] = [];
  const visit = (dir: string) => {
    for (const entry of entriesOf(dir)) {
      if (skippedName(entry.name)) continue;
      const path = join(dir, entry.name);
      let stat: Stats;
      try {
        stat = lstatSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) files.push({ name: entry.name, path, stat });
    }
  };
  visit(rootReal);
  return files;
}

function relPath(file: FileRef, rootReal: string): string {
  return file.path.slice(rootReal.length + 1).split(sep).join('/');
}

function makeItem(file: FileRef, rootReal: string, clock: Clock, known?: { title: string; date: string }): ShelfItem {
  const rel = relPath(file, rootReal);
  const slash = rel.lastIndexOf('/');
  const date = known?.date ?? clock.date(file.stat.mtimeMs);
  const time = clock.time(file.stat.mtimeMs);
  return {
    title: known?.title ?? file.name.replace(/\.[^.]+$/, ''),
    path: rel,
    folder: slash < 0 ? '' : rel.slice(0, slash),
    date,
    time,
    size: file.stat.size,
    ext: extname(file.name).toLowerCase().replace(/^\./, ''),
    mtime: `${date} ${time}`,
  };
}

function byPath(a: FileRef, b: FileRef): number {
  return a.path === b.path ? 0 : a.path < b.path ? -1 : 1;
}

function byMtimeThenPath(a: FileRef, b: FileRef): number {
  if (a.stat.mtimeMs !== b.stat.mtimeMs) return a.stat.mtimeMs > b.stat.mtimeMs ? -1 : 1;
  return byPath(a, b);
}

function validDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function collectDiary(worldReal: string, clock: Clock): ShelfItem[] {
  const rootReal = rootDir(worldReal, 'diary');
  if (!rootReal) return [];
  const entries: { file: FileRef; title: string; date: string }[] = [];
  for (const file of topFiles(rootReal)) {
    const match = DIARY_NAME.exec(file.name);
    if (!match) continue;
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    if (!validDate(year, month, day)) continue;
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    entries.push({ file, title: date, date });
  }
  entries.sort((a, b) => a.date === b.date ? (a.file.path === b.file.path ? 0 : a.file.path < b.file.path ? 1 : -1) : (a.date < b.date ? 1 : -1));
  return entries.map(({ file, title, date }) => makeItem(file, rootReal, clock, { title, date }));
}

function collectWiki(roomReal: string, clock: Clock): ShelfItem[] {
  const rootReal = rootDir(roomReal, '认识');
  if (!rootReal) return [];
  return topFiles(rootReal)
    .filter(file => file.name.toLowerCase().endsWith('.md'))
    .sort(byPath)
    .map(file => makeItem(file, rootReal, clock));
}

function collectMedia(roomReal: string, folder: string, allowedExts: Set<string>, clock: Clock): ShelfItem[] {
  const rootReal = rootDir(roomReal, folder);
  if (!rootReal) return [];
  return walkFiles(rootReal)
    .filter(file => allowedExts.has(extname(file.name).toLowerCase()))
    .sort(byMtimeThenPath)
    .map(file => makeItem(file, rootReal, clock));
}

function collectNotes(roomReal: string, clock: Clock): ShelfItem[] {
  const rootReal = rootDir(roomReal, '笔记');
  if (!rootReal) return [];
  return walkFiles(rootReal)
    .filter(file => file.name.toLowerCase().endsWith('.md'))
    .sort(byMtimeThenPath)
    .map(file => makeItem(file, rootReal, clock));
}

function collectReading(roomReal: string, clock: Clock): ShelfItem[] {
  const rootReal = rootDir(roomReal, '书架');
  if (!rootReal) return [];
  return topFiles(rootReal)
    .filter(file => file.name.toLowerCase().endsWith('.md'))
    .sort(byMtimeThenPath)
    .map(file => makeItem(file, rootReal, clock));
}

function rangeLabel(items: ShelfItem[]): string {
  const dates = items.map(item => item.date).filter(Boolean).sort();
  if (!dates.length) return '';
  return dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} → ${dates[dates.length - 1]}`;
}

/**
 * Read the live index of one world's `room` (with its sibling `diary`). The world id and timezone are the world's
 * configured values, never derived from a folder name or the machine. A missing/unreadable room is an empty index:
 * the route answers 200 with six empty books rather than treating a new or empty world as an error.
 */
export function readShelfIndex(worldRoom: string | undefined, options: ShelfIndexOptions): ShelfIndex {
  const { timeZone, worldId, now = Date.now } = options;
  if (typeof timeZone !== 'string' || typeof worldId !== 'string') throw new TypeError('shelf index needs a world id and timezone');
  const zone = readableTimeZone(timeZone);
  const clock = makeClock(zone);
  const located = typeof worldRoom === 'string' ? locateWorld(worldRoom) : undefined;
  const raw: Record<ShelfBookId, ShelfItem[]> = { diary: [], wiki: [], gallery: [], audio: [], notes: [], reading: [] };
  if (located) {
    raw.diary = collectDiary(located.worldReal, clock);
    raw.wiki = collectWiki(located.roomReal, clock);
    raw.gallery = collectMedia(located.roomReal, '画', IMAGE_EXTS, clock);
    raw.audio = collectMedia(located.roomReal, '声音', AUDIO_EXTS, clock);
    raw.notes = collectNotes(located.roomReal, clock);
    raw.reading = collectReading(located.roomReal, clock);
  }
  const counts = Object.fromEntries(SHELF_BOOK_IDS.map(id => [id, raw[id].length])) as Record<ShelfBookId, number>;
  return {
    schema: SHELF_INDEX_SCHEMA,
    generatedAt: clock.dateTime(now()),
    timezone: zone,
    world: worldId,
    counts,
    total: SHELF_BOOK_IDS.reduce((sum, id) => sum + counts[id], 0),
    books: SHELF_BOOK_DEFS.map(def => ({
      ...def,
      count: raw[def.id].length,
      range: rangeLabel(raw[def.id]),
      items: raw[def.id],
    })),
  };
}
