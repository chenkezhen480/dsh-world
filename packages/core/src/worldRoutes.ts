import type { IncomingMessage, ServerResponse } from 'node:http';
import { errorText } from './faults.ts';
import { jsonObject, knownHost, readBody, sendJson } from './http.ts';

export const WORLDS_PATH = '/dsh-world/worlds';
export const validWorldId = (id: string) => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id);
export const worldPath = (id: string) => `${WORLDS_PATH}/${id}`;
/** A write must carry this header; a page on another site cannot add it without a CORS preflight, which is never answered. */
export const WRITE_HEADER = 'x-dsh-world';
const MAX_BODY_BYTES = 4 * 1024;
const MAX_NAME = 40;

export interface SelectedWorldStore {
  get(): string | undefined;
  set(worldId: string): void;
}

/** The worlds this profile has loaded, plus adding/removing another or remembering the active selection on request. */
export function worldListRoute(
  worlds: ReadonlyMap<string, readonly string[]>,
  add?: (worldId: string, companionName: string) => Promise<void>,
  selected?: SelectedWorldStore,
  remove?: (worldId: string) => Promise<void>,
) {
  async function readWriteBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
    const written = req.headers[WRITE_HEADER] === '1' && String(req.headers['content-type'] ?? '').startsWith('application/json');
    return written ? jsonObject(await readBody(req, MAX_BODY_BYTES)) : undefined;
  }
  async function addOne(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readWriteBody(req);
    const worldId = body?.worldId, companionName = body?.companionName ?? '';
    if (typeof worldId !== 'string' || typeof companionName !== 'string' || [...companionName].length > MAX_NAME) {
      sendJson(res, { status: 400, body: { error: '请填世界的名字' } }); return;
    }
    try { await add!(worldId.trim(), companionName.trim()); }
    catch (error) { sendJson(res, { status: 409, body: { error: errorText(error) } }); return; }
    sendJson(res, { status: 200, body: { ok: true, worldId: worldId.trim(), restartRequired: true } });
  }
  async function selectOne(req: IncomingMessage, res: ServerResponse, ids: readonly string[]): Promise<void> {
    const body = await readWriteBody(req);
    const worldId = typeof body?.worldId === 'string' ? body.worldId.trim() : '';
    if (!worldId) { sendJson(res, { status: 400, body: { error: '请填世界的名字' } }); return; }
    if (!ids.includes(worldId)) { sendJson(res, { status: 400, body: { error: '未找到这个世界' } }); return; }
    selected!.set(worldId);
    sendJson(res, { status: 200, body: { ok: true, worldId } });
  }
  async function removeOne(req: IncomingMessage, res: ServerResponse, ids: readonly string[]): Promise<void> {
    const body = await readWriteBody(req);
    const worldId = typeof body?.worldId === 'string' ? body.worldId.trim() : '';
    if (!worldId || !validWorldId(worldId)) { sendJson(res, { status: 400, body: { error: '请填有效的世界名字' } }); return; }
    if (!ids.includes(worldId)) { sendJson(res, { status: 404, body: { error: '未找到这个世界' } }); return; }
    try { await remove!(worldId); }
    catch (error) { sendJson(res, { status: 409, body: { error: errorText(error) } }); return; }
    sendJson(res, { status: 200, body: { ok: true, worldId, restartRequired: true, dataPreserved: true } });
  }
  return {
    kind: 'exact' as const, path: WORLDS_PATH,
    async handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
      const ids = [...worlds].filter(([, hosts]) => knownHost(req.headers.host, hosts)).map(([id]) => id).sort();
      if (!ids.length || req.headers['sec-fetch-site'] === 'cross-site') {
        sendJson(res, { status: 403, body: { error: 'forbidden' } }); return;
      }
      if (req.method === 'POST' && add) return addOne(req, res);
      if (req.method === 'PUT' && selected) return selectOne(req, res, ids);
      if (req.method === 'DELETE' && remove) return removeOne(req, res, ids);
      if (req.method !== 'GET') {
        const allow = ['GET', ...(add ? ['POST'] : []), ...(selected ? ['PUT'] : []), ...(remove ? ['DELETE'] : [])].join(', ');
        sendJson(res, { status: 405, body: { error: 'method not allowed' }, headers: { allow } }); return;
      }
      const { searchParams } = new URL(req.url ?? WORLDS_PATH, 'http://localhost');
      const limit = Number(searchParams.get('limit') ?? 20), offset = Number(searchParams.get('offset') ?? 0);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
        sendJson(res, { status: 400, body: { error: '世界列表分页参数无效' } }); return;
      }
      const worldIds = ids.slice(offset, offset + limit);
      const nextOffset = offset + worldIds.length < ids.length ? offset + worldIds.length : null;
      const saved = selected?.get()?.trim();
      const defaultWorldId = saved && ids.includes(saved) ? saved : undefined;
      sendJson(res, { status: 200, body: { worldIds, nextOffset, ...(defaultWorldId ? { defaultWorldId } : {}) } });
    },
  };
}
