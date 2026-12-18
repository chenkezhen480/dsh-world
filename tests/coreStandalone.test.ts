import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import * as corePlugin from 'dsh-world-core';
import * as worldPlugin from '../src/index.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });

interface RegisteredRoute {
  path: string;
  handler: (req: unknown, res: unknown) => Promise<void> | void;
}

function isolateHome(t: test.TestContext, dir: string): void {
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous; });
}

function provideLifeHost(ctx: Context) {
  const routes: RegisteredRoute[] = [];
  const workspaces = new Map<string, { id: string; path: string; sessionIds: string[]; attachSession(id: string): Promise<void> }>();
  let created = 0;
  ctx.provide('workspaceRegistry', {
    list: () => [...workspaces.values()],
    create: async (path: string) => {
      const existing = workspaces.get(path);
      if (existing) return existing;
      const room = { id: path, path, sessionIds: [] as string[], attachSession: async (id: string) => { room.sessionIds.push(id); } };
      workspaces.set(path, room);
      return room;
    },
  });
  ctx.provide('webServer', {
    getOrigin: () => 'http://127.0.0.1:0',
    register: (route: RegisteredRoute) => {
      routes.push(route);
      return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1); };
    },
  });
  ctx.provide('permissionPresets', {
    catalog: () => ({ defaultOptions: [{ value: 'workspace-write', name: '工作区可写' }] }),
    set: () => {},
  });
  ctx.provide('sessionController', {
    create: async ({ agentPreset, cwd, workspaceId }: { agentPreset: string; cwd?: string; workspaceId?: string }) => {
      const workspace = workspaces.get(workspaceId ?? cwd ?? '');
      const { agent } = await ctx.agents.create({ sessionId: SessionId(`core-home-${++created}`), meta: { agentPreset, cwd: cwd ?? workspace?.path }, agentOptions: { provider: 'test', model: 'test' } });
      workspace?.sessionIds.push(agent.id);
      return { sessionId: agent.id };
    },
    resolveAgent: async (id: string) => {
      const agent = ctx.agents.get(SessionId(id));
      return agent ? { agent } : { error: { code: 'session/not-found', message: 'missing' } };
    },
    rename: async () => ({}),
  });
  return { routes, workspaces };
}

async function callConsole(routes: readonly RegisteredRoute[], url: string, method: 'GET' | 'POST' = 'GET', body?: Record<string, unknown>) {
  const matched = [...routes].sort((a, b) => b.path.length - a.path.length).find(route => url === route.path || url.startsWith(route.path + '/'));
  assert.ok(matched, `no route for ${url}`);
  const payload = body !== undefined ? JSON.stringify(body) : method === 'POST' ? '{}' : '';
  const req = Object.assign(Readable.from(payload ? [Buffer.from(payload)] : []), {
    method,
    url,
    headers: {
      host: '127.0.0.1:18913',
      ...(method === 'POST' ? { 'content-type': 'application/json', 'x-dsh-world': '1' } : {}),
    },
  });
  let status = 0;
  let raw = '';
  const res = {
    writeHead(code: number) { status = code; },
    end(chunk?: string | Buffer) { raw += chunk ? String(chunk) : ''; },
  };
  await matched.handler(req, res);
  return { status, body: raw ? JSON.parse(raw) as Record<string, unknown> : undefined };
}

async function until(check: () => Promise<boolean> | boolean, label: string, timeoutMs = 4000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(`timed out waiting for ${label}`);
}

test('dsh-world-core runs standalone with memory, delta sync, persona, life, photos, CfC snapshot, and cleanly refuses ecosystem routes', async t => {
  const requests: { session: string; request: GenerateOptions }[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    requests.push({ session: String((request as { sessionId?: string }).sessionId ?? ''), request });
    yield* textResponse('我在独立内核里。');
  });
  isolateHome(t, root);
  const { routes, workspaces } = provideLifeHost(ctx);
  const plugin = ctx.plugin(corePlugin, { worldId: 'solo', agentPreset: 'standard', timeZone: 'Asia/Shanghai', life: true, updateCheck: false });
  cleanup.push(() => plugin.dispose());
  await plugin.await();

  // Standalone core registers only console + world list (never qq, room, bridge, or wechat).
  await until(() => routes.length === 2, 'core routes');
  assert.deepEqual(routes.map(r => r.path).sort(), ['/dsh-world/worlds', '/dsh-world/worlds/solo']);

  // Save persona & world prompt, then start the world.
  assert.equal((await callConsole(routes, '/dsh-world/worlds/solo/console/persona', 'POST', { 名字: '小核', 我是谁: '独立内核里的鱼。' })).status, 200);
  assert.equal((await callConsole(routes, '/dsh-world/worlds/solo/console/start', 'POST')).status, 200);

  let homeSessionId = '';
  await until(async () => {
    const snap = await callConsole(routes, '/dsh-world/worlds/solo/console/snapshot');
    const life = (snap.body as { life?: { homeSessionId?: string } | null })?.life;
    if (life?.homeSessionId) { homeSessionId = life.homeSessionId; return true; }
    return false;
  }, 'home session boot');

  const home = ctx.agents.get(SessionId(homeSessionId))!;
  await home.whenIdle();

  // Snapshot carries core fields (life, memory, workspace), keeps experimental cfc hidden by default, and omits ecosystem modules.
  const snap = await callConsole(routes, '/dsh-world/worlds/solo/console/snapshot');
  assert.equal(snap.status, 200);
  assert.equal(snap.body?.name, '小核');
  assert.equal(snap.body?.running, true);
  assert.ok(snap.body?.memory && typeof snap.body.memory === 'object');
  assert.equal(snap.body?.cfc ?? null, null);
  assert.equal((await callConsole(routes, '/dsh-world/worlds/solo/console/cfc/toggle', 'POST', { enabled: true })).status, 404);
  assert.equal(snap.body?.wechat, null);
  assert.equal(snap.body?.native, null);
  assert.equal(snap.body?.modules, null);

  // Album (photos) is part of core and responds cleanly.
  const album = await callConsole(routes, '/dsh-world/worlds/solo/console/photos?limit=10&offset=0');
  assert.equal(album.status, 200);
  assert.deepEqual(album.body?.photos, []);

  // Cross-session delta sync works in standalone core.
  const roomWs = [...workspaces.values()][0]!;
  const { agent: other } = await ctx.agents.create({ sessionId: SessionId('solo-other'), meta: { agentPreset: 'standard', cwd: roomWs.path }, agentOptions: { provider: 'test', model: 'test' } });
  await roomWs.attachSession(other.id);
  other.followup(user('另一个窗口说的话'));
  await other.whenIdle();
  await ctx.sessions.flush(other.session);

  home.followup(user('家这边接一下'));
  await home.whenIdle();
  const lastHomeReq = requests.filter(r => r.session === homeSessionId).at(-1)!.request;
  const deltaText = lastHomeReq.messages
    .filter(m => (m.source?.kind as string | undefined) === 'dsh-world-history-delta')
    .flatMap(m => m.content.flatMap(b => b.type === 'text' ? [b.text] : []))
    .join('\n');
  assert.match(deltaText, /另一个窗口说的话/);

  // Ecosystem-only endpoints cleanly return 404 without throwing.
  for (const [path, body] of [
    ['/dsh-world/worlds/solo/console/cottage/weather', { weather: 'rain' }],
    ['/dsh-world/worlds/solo/console/modules', { qq: true }],
    ['/dsh-world/worlds/solo/console/wechat', { contextMessages: 5 }],
    ['/dsh-world/worlds/solo/console/computer/open', {}],
  ] as const) {
    const res = await callConsole(routes, path, 'POST', { ...body });
    assert.equal(res.status, 404, `expected 404 for ${path}`);
  }
  const starmapRes = await callConsole(routes, '/dsh-world/worlds/solo/memory-starmap/', 'GET');
  assert.equal(starmapRes.status, 404, 'memory starmap is not mounted in standalone core');
});

test('enabling both dsh-world-core and dsh-world for the same worldId fails fast with duplicate-world error', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  isolateHome(t, root);
  provideLifeHost(ctx);
  const first = ctx.plugin(corePlugin, { worldId: 'dup', agentPreset: 'standard', timeZone: 'UTC', life: false, updateCheck: false });
  cleanup.push(() => first.dispose());
  await first.await();

  const second = ctx.plugin(worldPlugin, { worldId: 'dup', agentPreset: 'standard', timeZone: 'UTC', life: false, updateCheck: false });
  cleanup.push(() => second.dispose());
  await assert.rejects(() => second.await(), /worldId dup 与已加载的世界重复/);
});
