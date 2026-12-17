import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { writePrivateJsonState } from '../shared/privateJson.ts';

export interface AnAccess { enabled: boolean; management: boolean }
export interface AnPatch extends AnAccess { port: number }
interface AnWorld {
  access(): AnAccess;
  setAccess(next: AnAccess): void;
  ready(): boolean;
  homeSessionId(): string | undefined;
  origin(): string;
  name(): string;
  say(text: string): Promise<{ id: string }>;
  changed(): void;
}
interface AnService {
  ready: Promise<void>;
  listening(): boolean;
  revoke(id: string): void;
  stop(): Promise<void>;
}
interface ServiceAccess {
  dshHome: string;
  settingsFile: string;
  worldIds(): string[];
  canManage(id: string): boolean;
  ready(id: string): boolean;
  homeSessionId(id: string): string | undefined;
  door(id: string): { origin: string; sayPath: string; name: string } | undefined;
  hand(id: string, text: string): Promise<{ id: string }>;
}
type Start = (ctx: Context, config: { worldId: string; host: string; port: number; secret: string }, access: ServiceAccess) => AnService | Promise<AnService>;
const defaultPort = 8899;
function validPort(port: unknown): port is number { return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535; }
async function startService(ctx: Context, config: Parameters<Start>[1], access: ServiceAccess): Promise<AnService> {
  // JS and web sources are shipped explicitly; no public package export or second plugin entry.
  const url = new URL('../../../src/ecosystem/an/index.js', import.meta.url);
  const module = await import(url.href) as { startManagedAn: Start };
  return module.startManagedAn(ctx, config, access);
}

/** One listener per profile. Each world owns its authorization, including when the life line is stopped. */
export function createAnManager(ctx: Context, dshHome: string, profileDir: string, start: Start = startService) {
  const file = join(profileDir, '.world-an-access.json');
  const worlds = new Map<string, AnWorld>();
  let port = defaultPort, secret = '', service: AnService | undefined, lastError: string | undefined;
  let work: Promise<unknown> = Promise.resolve();
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { port?: unknown; secret?: unknown };
    if (validPort(saved.port)) port = saved.port;
    if (typeof saved.secret === 'string' && /^[a-f0-9]{64}$/.test(saved.secret)) secret = saved.secret;
  } catch { /* No credential file is created until explicitly enabled. */ }
  const enabled = () => [...worlds].filter(([, world]) => world.access().enabled).map(([id]) => id);
  const allowed = (id: string) => { const world = worlds.get(id); return world?.access().enabled ? world : undefined; };
  const changed = () => { for (const world of worlds.values()) world.changed(); };
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = work.then(fn, fn); work = result.catch(() => {}); return result;
  };
  function persist(nextPort: number) {
    const nextSecret = secret || randomBytes(32).toString('hex');
    writePrivateJsonState(file, { port: nextPort, secret: nextSecret });
    port = nextPort; secret = nextSecret;
  }
  const access: ServiceAccess = {
    dshHome, settingsFile: join(profileDir, '.world-an-prefs.json'),
    worldIds: enabled,
    canManage: id => allowed(id)?.access().management === true,
    ready: id => allowed(id)?.ready() === true,
    homeSessionId: id => allowed(id)?.homeSessionId(),
    door(id) {
      const world = allowed(id);
      if (!world) return undefined;
      return { origin: world.origin(), sayPath: '/dsh-world/worlds/' + encodeURIComponent(id) + '/bridge/say', name: world.name() };
    },
    async hand(id, text) {
      const world = allowed(id);
      if (!world?.ready()) throw new Error('她的世界生活线未运行或手机入口已关闭');
      return world.say(text);
    },
  };
  async function reconcileNow(): Promise<void> {
    const ids = enabled();
    if (!ids.length) {
      const old = service; service = undefined;
      await old?.stop();
      lastError = undefined; changed(); return;
    }
    if (service?.listening()) { changed(); return; }
    if (service) { await service.stop(); service = undefined; }
    let next: AnService | undefined;
    try {
      if (!secret) persist(port);
      next = await start(ctx, { worldId: ids[0]!, host: '0.0.0.0', port, secret }, access);
      await next.ready;
      if (!enabled().length) { await next.stop(); return; }
      service = next;
      lastError = undefined;
    } catch (error) {
      await next?.stop();
      lastError = error instanceof Error ? error.message : String(error);
      ctx.logger.warn('潮生手机端启动失败：' + lastError);
    } finally { changed(); }
  }
  const status = (id: string) => {
    const world = worlds.get(id);
    return { enabled: world?.access().enabled === true, management: world?.access().management === true, port,
      activeWorlds: enabled().length, listening: allowed(id) !== undefined && service?.listening() === true,
      ready: allowed(id)?.ready() === true, error: world?.access().enabled ? lastError ?? null : null };
  };
  return {
    register(id: string, world: AnWorld): () => void {
      worlds.set(id, world);
      return () => {
        if (worlds.get(id) !== world) return;
        worlds.delete(id);
        service?.revoke(id);
        void run(reconcileNow).catch(error => ctx.logger.warn(String(error)));
      };
    },
    reconcile: () => run(reconcileNow),
    status,
    configure(id: string, patch: AnPatch) {
      return run(async () => {
        const world = worlds.get(id);
        if (!world) throw new Error('世界已卸载');
        if (!validPort(patch.port)) throw new Error('端口必须是 1 至 65535');
        if (patch.enabled) {
          if (patch.port !== port && enabled().length) throw new Error('请先关闭所有世界的潮生入口，再修改共享端口');
          if (patch.port !== port || !secret) persist(patch.port);
        }
        world.setAccess({ enabled: patch.enabled, management: patch.management });
        if (!patch.enabled) service?.revoke(id);
        await reconcileNow();
        return status(id);
      });
    },
    address(id: string): string[] {
      if (!allowed(id) || !service?.listening() || !secret) throw new Error('请先开启本世界的潮生手机入口');
      const ips = Object.values(networkInterfaces()).flatMap(list => list ?? []).filter(item => item.family === 'IPv4' && !item.internal).map(item => item.address);
      return [...new Set([...ips, '127.0.0.1'])].map(ip => 'http://' + ip + ':' + port + '/an/' + secret + '/chat?world=' + encodeURIComponent(id));
    },
  };
}
