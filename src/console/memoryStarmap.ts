import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { knownHost, sendJson } from 'dsh-world-core/internal/http';
import type { MemoryService } from 'dsh-world-core/internal/memory';
import { MemoryError, sha, type MemoryItem, type MemoryKind } from 'dsh-world-core/internal/memoryStore';
import { PERSONA_LAYERS, type Persona } from 'dsh-world-core/internal/persona';
import { byteRange } from './room.ts';
import { privateMemoryAccess, type MemoryAccess, type MemoryPeer } from 'dsh-world-core/internal/console/memoryAccess';

type Node = { id: string; date: string; title: string; text: string; ref?: string };
interface MemoryStarmapDeps {
  name(): string;
  readPersona?(): Partial<Persona>;
  find?: MemoryService['find'];
  notes?(): Promise<string[]>;
}
const LIMITS = { conversation: 24, diary: 16, wiki: 16 } as const;
const NOTE_LIMIT = 24;
const trim = (value: string | undefined, max: number) => (value ?? '').trim().slice(0, max);
function mapRecord(item: MemoryItem): Node {
  return { id: `${item.kind}-${sha(item.ref).slice(0, 20)}`, date: item.time.slice(0, 10), title: trim(item.title, 80), text: trim(item.excerpt, 320), ref: item.ref };
}

/** Project the same world-scoped archive the existing console does. No raw origin metadata or fake nodes. */
export function createMemoryStarmap(deps: MemoryStarmapDeps) {
  async function load(kind: MemoryKind) {
    const result = await deps.find?.({ kinds: [kind], limit: LIMITS[kind], order: 'newest' });
    const nodes = [...new Map(result?.items.filter(item => item.kind === kind).map(item => [item.ref, item])).values()]
      .slice(0, LIMITS[kind]).map(mapRecord);
    return { nodes, partial: result?.coverage.state === 'partial' };
  }
  return async () => {
    const p = deps.readPersona?.() ?? {};
    const [memory, diary, wiki, lines] = await Promise.all([load('conversation'), load('diary'), load('wiki'), deps.notes?.().catch(() => null) ?? []]);
    const notes = (lines ?? []).filter(line => line.trim()).slice(-NOTE_LIMIT).map((line, i) => {
      const [, date = '', raw = line] = /^\s*-?\s*(\d{4}-\d{2}-\d{2})(?:[T ]\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)?)?\s+(.*)$/.exec(line) ?? [];
      const text = trim(raw, 400);
      return { id: `note-${sha(`${i}\0${line}`).slice(0, 20)}`, date, title: trim(text, 38), text };
    });
    return {
      persona: { name: trim(p.名字 || deps.name(), 80), role: '世界人设', summary: trim(p.我是谁, 700), traits: PERSONA_LAYERS.flatMap(key => {
        const value = trim(p[key], 350);
        return key !== '名字' && key !== '我是谁' && value ? [[key, value]] : [];
      }) },
      memory: memory.nodes, diary: diary.nodes, wiki: wiki.nodes, notes, tools: [],
      coverage: (memory.partial || diary.partial || wiki.partial || lines === null ? 'partial' : 'ready') as 'partial' | 'ready',
    };
  };
}

const ASSETS = fileURLToPath(new URL('../../assets/memory-starmap/', import.meta.url));
const TYPES = new Map([
  ['starmap.html', 'text/html; charset=utf-8'], ['starmap.css', 'text/css; charset=utf-8'],
  ['starmap.js', 'text/javascript; charset=utf-8'], ['starmap-background.webm', 'video/webm'],
]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
export function memoryStarmapRoute(worldPrefix: string, allowedHosts: readonly string[], data: ReturnType<typeof createMemoryStarmap>, assets = ASSETS, memoryAccess: MemoryAccess = privateMemoryAccess()) {
  const path = worldPrefix + '/memory-starmap';
  return { kind: 'prefix' as const, path, async handler(req: IncomingMessage, res: ServerResponse, peer?: MemoryPeer) {
    if (req.headers['sec-fetch-site'] === 'cross-site' || !knownHost(req.headers.host, allowedHosts)) {
      return sendJson(res, { status: 403, body: { error: 'forbidden' } });
    }
    if (req.method !== 'GET') return sendJson(res, { status: 405, body: { error: 'method not allowed' }, headers: { allow: 'GET' } });
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === path) { res.writeHead(308, { location: path + '/' }); res.end(); return; }
    if (!pathname.startsWith(path + '/')) return sendJson(res, { status: 404, body: { error: 'not found' } });
    const name = pathname.slice(path.length + 1) || 'starmap.html';
    if (name === 'data.json') {
      try {
        const refused = memoryAccess(req, peer);
        if (refused) return sendJson(res, refused);
        return sendJson(res, { status: 200, body: await data() });
      }
      catch (error) {
        const changed = error instanceof MemoryError && ['scopeChanged', 'cursorExpired', 'sourceChanged'].includes(error.code);
        return sendJson(res, { status: changed ? 409 : 500, body: { error: changed ? '记忆范围或内容刚发生变化，请刷新。' : '读取记忆失败，请刷新。' } });
      }
    }
    const type = TYPES.get(name);
    if (!type) return sendJson(res, { status: 404, body: { error: 'not found' } });
    const file = join(assets, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return sendJson(res, { status: 404, body: { error: '星图资源不存在' } });
    const part = byteRange(req.headers.range, info.size);
    if (part === 'unsatisfiable') { res.writeHead(416, { 'content-range': `bytes */${info.size}` }); res.end(); return; }
    res.writeHead(part ? 206 : 200, {
      'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
      'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'content-length': part ? part.end - part.start + 1 : info.size,
      ...(part ? { 'content-range': `bytes ${part.start}-${part.end}/${info.size}` } : {}),
    });
    await pipeline(createReadStream(file, part), res).catch(() => res.destroy());
  } };
}
