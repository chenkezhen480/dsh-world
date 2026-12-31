import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, type Stats } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorText } from 'dsh-world-core/internal/faults';
import { knownHost, sendJson } from 'dsh-world-core/internal/http';
import { meetsRange, peerRange, readPackageManifest } from 'dsh-world-core/internal/packageInstall';
import { insideDir } from 'dsh-world-core/internal/worldScope';
import { readShelfIndex } from './shelfIndex.ts';
import { handleShelfAudio, handleShelfText } from './shelfContent.ts';
import { createWeatherService, handleWeather, isWeatherRoutePath, type WeatherService } from './weather.ts';

/**
 * Her cottage: a static page the console shows in a frame, one copy under each world's prefix. It only reads that
 * world's `console/snapshot` (a relative address, so the page itself knows no world), and adds no storage of its own.
 * The longer prefix wins over the console's, as with the QQ doors.
 *
 * The page lives in its own package, installed into the profile only when the partner asks for it from the console,
 * so the plugin itself stays small. It is looked up on every request: an install needs no restart.
 */
const worldPackage = readPackageManifest(new URL('../../package.json', import.meta.url));
export const ROOM_PACKAGE = 'dsh-world-room';
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.webm': 'video/webm' };
/**
 * Its own scripts, pictures and clips, and the snapshot only; framed by the console alone. The room page is one
 * self-contained document: it builds its 3D module bundle and its embedded clips as blob: URLs at runtime (see the
 * page's own meta CSP), so script-src and media-src must allow blob: here as well - a header CSP and the meta CSP
 * both apply and the stricter one wins. The handbook iframe, weather and snapshots all stay same-origin.
 */
const POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self'; frame-ancestors 'self'";

/**
 * The installed room package, or undefined while there is none: in the profile, where the console's install puts it,
 * or else wherever this plugin's own dependencies are found.
 */
export function installedRoom(profileDir?: string): { dir: string; version: string } | undefined {
  const inProfile = profileDir && join(profileDir, 'node_modules', ROOM_PACKAGE, 'package.json');
  let file = inProfile && existsSync(inProfile) ? inProfile : undefined;
  if (!file) {
    try { file = fileURLToPath(import.meta.resolve(`${ROOM_PACKAGE}/package.json`)); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND') return undefined;
      throw error;
    }
  }
  const dir = dirname(file);
  const version = String(JSON.parse(readFileSync(file, 'utf8')).version);
  if (!statSync(join(dir, 'index.html'), { throwIfNoEntry: false })?.isFile()) throw new Error('小屋缺少首页 index.html');
  return { dir, version };
}

export interface RoomStatus { installed: boolean; version?: string; wanted: string; current: boolean; error?: string }
/** What the console shows: whether the room is installed, and whether that version is one this plugin works with. */
export function roomStatus(find: () => ReturnType<typeof installedRoom> = installedRoom): RoomStatus {
  const wanted = peerRange(ROOM_PACKAGE, worldPackage.peerDependencies);
  try {
    const found = find();
    return found ? { installed: true, version: found.version, wanted, current: meetsRange(found.version, wanted) } : { installed: false, wanted, current: false };
  } catch (error) {
    // A broken install shows as one to put right, not as a console that cannot load.
    return { installed: false, wanted, current: false, error: `小屋读不出来：${errorText(error)}` };
  }
}

/** The file a request path under `prefix` names inside `root`, or undefined when it is not a servable file there. */
export function roomFile(root: string, prefix: string, pathname: string): string | undefined {
  let rest: string;
  try { rest = decodeURIComponent(pathname.slice(prefix.length)); } catch { return undefined; }
  if (!rest.startsWith('/') || rest.includes('\0') || rest.includes('\\')) return undefined;
  const file = resolve(root, '.' + (rest.endsWith('/') ? rest + 'index.html' : rest));
  if (!insideDir(root, file) || !TYPES[extname(file)]) return undefined;
  try {
    const base = realpathSync(root);
    const target = realpathSync(file);
    if (insideDir(base, target) && extname(target) === extname(file) && statSync(target).isFile()) return target;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

/** 画册图片：只从这个世界自己的 `room/画/**` 取；不递归到别处，不列目录。 */
const GALLERY_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
};
const GALLERY_DIR = '画';

function missingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EISDIR';
}

/**
 * The file a `/room/画/...` request names inside `worldRoom/画`, only for image extensions and only for regular files
 * below that real folder. The world's room must itself sit inside its world, links found on the way are refused, and
 * the real target must stay inside the gallery root, so a picture can never pull in a file from another folder or
 * another world. Missing, malformed and escaping paths are simply "not found".
 */
export function galleryFile(worldRoom: string | undefined, prefix: string, pathname: string): string | undefined {
  if (typeof worldRoom !== 'string' || !worldRoom) return undefined;
  // Browsers percent-encode the Chinese folder name (`/room/%E7%94%BB/...`): decode exactly once before matching the
  // marker (a double-encoded name stays a literal, and malformed percent-escapes are simply "no such file").
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); } catch { return undefined; }
  const marker = prefix + '/' + GALLERY_DIR + '/';
  if (!decoded.startsWith(marker)) return undefined;
  const rest = decoded.slice(marker.length);
  if (!rest || rest.startsWith('/') || rest.endsWith('/') || rest.includes('\0') || rest.includes('\\')) return undefined;
  const parts = rest.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return undefined;
  if (process.platform === 'win32' && parts.some(part => part.includes(':') || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part))) return undefined;
  let roomReal: string, rootReal: string;
  try {
    roomReal = realpathSync(worldRoom);
    if (!insideDir(realpathSync(dirname(resolve(worldRoom))), roomReal)) return undefined;
    rootReal = realpathSync(join(roomReal, GALLERY_DIR));
    if (!insideDir(roomReal, rootReal)) return undefined;
    if (!statSync(roomReal).isDirectory() || !statSync(rootReal).isDirectory()) return undefined;
  } catch (error) {
    if (missingPath(error)) return undefined;
    throw error;
  }
  let current = rootReal;
  for (let index = 0; index < parts.length; index++) {
    const path = join(current, parts[index]!);
    let stat: Stats;
    try { stat = lstatSync(path); } catch (error) {
      if (missingPath(error)) return undefined;
      throw error;
    }
    if (stat.isSymbolicLink()) return undefined;
    if (index === parts.length - 1) {
      if (!stat.isFile()) return undefined;
      let real: string;
      try { real = realpathSync(path); } catch (error) {
        if (missingPath(error)) return undefined;
        throw error;
      }
      if (!insideDir(rootReal, real) || !statSync(real).isFile()) return undefined;
      const requestedExt = extname(path).toLowerCase();
      const realExt = extname(real).toLowerCase();
      return GALLERY_TYPES[requestedExt] && requestedExt === realExt ? real : undefined;
    }
    if (!stat.isDirectory()) return undefined;
    current = path;
  }
  return undefined;
}

/** What the shelf index takes from the world's own configuration, never from the folder name or the machine. */
export interface RoomShelfWorld {
  worldId: string;
  timeZone: string;
}

/**
 * `room()` is the folder the page is served from; undefined while it is not installed. `worldRoom()` is the world's
 * own `room` folder: the read-only shelf index (together with the sibling `diary` folder), the text and audio routes
 * read it, and an installed room's `画/` falls back to the world's own pictures there. The index and content routes
 * need no installed room package and are empty while that folder has nothing yet.
 *
 * `weather()` is the host-side Open-Meteo proxy behind `<prefix>/weather`, `/weather/search` and `/weather/locate`;
 * one instance is made per route (its per-coordinate cache kept across requests) unless a test passes its own.
 */
export function roomRoute(
  worldPrefix: string,
  allowedHosts: readonly string[] = [],
  room: () => string | undefined = () => installedRoom()?.dir,
  worldRoom: () => string | undefined = () => undefined,
  shelfWorld?: RoomShelfWorld,
  weather: WeatherService = createWeatherService(),
) {
  const prefix = worldPrefix + '/room';
  return {
    kind: 'prefix' as const, path: prefix,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.headers['sec-fetch-site'] === 'cross-site' || !knownHost(req.headers.host, allowedHosts)) { sendJson(res, { status: 403, body: { error: 'cross-site requests are not allowed' } }); return; }
      const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
      // Everything is GET only, except HEAD on the audio stream so a player can read its length/type/ranges without
      // downloading it. Other HEADs (and all writes) keep the old 405 with the allow header naming what is accepted.
      const audioStream = pathname === prefix + '/shelf-audio';
      if (req.method !== 'GET' && !(req.method === 'HEAD' && audioStream)) {
        sendJson(res, { status: 405, body: { error: 'method not allowed' }, headers: { allow: audioStream ? 'GET, HEAD' : 'GET' } });
        return;
      }
      // The page's relative addresses only work from inside the folder.
      if (pathname === prefix) { res.writeHead(308, { location: prefix + '/' }); res.end(); return; }
      // Weather feed: same-origin GET only (checked above); the host fetches Open-Meteo for the reader's own
      // coordinates. No default place: `/weather` needs lat/lon and `/weather/locate` answers `{found:false}`.
      const weatherPath = pathname.startsWith(prefix + '/') ? pathname.slice(prefix.length) : '';
      if (isWeatherRoutePath(weatherPath)) { await handleWeather(res, weatherPath, searchParams, weather); return; }
      // The world's read-only hand-account index: file metadata only, same-origin GET only (checked above), no-store
      // from sendJson. Missing content is a normal empty index, and this works without the room package installed.
      if (pathname === prefix + '/shelf-index') {
        if (!shelfWorld) { sendJson(res, { status: 503, body: { error: '手账索引缺少世界配置' } }); return; }
        try {
          const body = readShelfIndex(worldRoom(), { worldId: shelfWorld.worldId, timeZone: shelfWorld.timeZone });
          sendJson(res, { status: 200, body, headers: { 'x-content-type-options': 'nosniff' } });
        } catch {
          sendJson(res, { status: 500, body: { error: '手账目录暂时读不出来' } });
        }
        return;
      }
      // Hand-account content: the live index lists texts and audio but carries no bytes. These two read-only GETs
      // (same-origin + GET already enforced above) serve wiki/notes/reading Markdown and audio under `声音/**`, both
      // from the world room and without needing the installed room package. They never widen the static file route.
      if (pathname === prefix + '/shelf-text' || pathname === prefix + '/shelf-audio') {
        try {
          if (pathname === prefix + '/shelf-text') await handleShelfText(req, res, searchParams, worldRoom());
          else await handleShelfAudio(req, res, searchParams, worldRoom());
        } catch {
          if (!res.headersSent) sendJson(res, { status: 500, body: { error: '手账文件暂时读不出来' } });
          else { try { res.destroy(); } catch { /* the client went away */ } }
        }
        return;
      }
      let root: string | undefined;
      try { root = room(); } catch (error) { sendJson(res, { status: 500, body: { error: `小屋读不出来：${errorText(error)}` } }); return; }
      if (!root) { sendJson(res, { status: 404, body: { error: '小屋还没安装，请在控制台的「小屋」标签里安装' } }); return; }
      let file: string, data: Buffer;
      try {
        // The installed room's own files win; a world picture is the fallback for `room/画/**` only.
        const world = worldRoom();
        const target = roomFile(root, prefix, pathname) ?? (world ? galleryFile(world, prefix, pathname) : undefined);
        if (!target) { sendJson(res, { status: 404, body: { error: 'not found' } }); return; }
        file = target;
        data = await readFile(target);
      } catch (error) {
        const missing = ['ENOENT', 'EISDIR', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
        sendJson(res, missing ? { status: 404, body: { error: 'not found' } } : { status: 500, body: { error: 'internal error' } });
        return;
      }
      const type = TYPES[extname(file)] ?? GALLERY_TYPES[extname(file).toLowerCase()];
      const headers = { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': POLICY, 'accept-ranges': 'bytes' };
      const part = byteRange(req.headers.range, data.byteLength);
      if (part === 'unsatisfiable') { res.writeHead(416, { 'content-range': `bytes */${data.byteLength}` }); res.end(); return; }
      if (!part) { res.writeHead(200, { ...headers, 'content-length': data.byteLength }); res.end(data); return; }
      res.writeHead(206, { ...headers, 'content-length': part.end - part.start + 1, 'content-range': `bytes ${part.start}-${part.end}/${data.byteLength}` });
      res.end(data.subarray(part.start, part.end + 1));
    },
  };
}

/**
 * One `bytes=a-b`, `bytes=a-` or `bytes=-n` range inside a file of `size` bytes. A browser can only jump about in
 * her clips when ranges are answered. Anything else in the header (several ranges, other units) gets the whole file.
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return undefined;
  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start > end || start >= size ? 'unsatisfiable' : { start, end };
}
