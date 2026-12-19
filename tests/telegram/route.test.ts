import assert from 'node:assert/strict';
import test from 'node:test';
import { telegramRoute } from '../../src/ecosystem/telegram/route.ts';

function call(route: ReturnType<typeof telegramRoute>, method: string, url: string, headers: Record<string, string> = { host: 'localhost:3080' }) {
  const out: { status?: number; headers?: Record<string, string>; body?: string } = {};
  const res = {
    writeHead: (status: number, h: Record<string, string>) => { out.status = status; out.headers = h; },
    end: (body: string) => { out.body = body; },
  };
  return Promise.resolve(route.handler({ method, url, headers } as never, res as never)).then(() => out);
}

test('telegram 路由：GET 返回 status + messages，host 校验与 405/404', async () => {
  const view = { status: { running: true, counters: { received: 1 } }, messages: [{ text: 'hi' }] };
  const route = telegramRoute('/dsh-world/worlds/fish', [], () => view);
  assert.equal(route.kind, 'prefix');
  assert.equal(route.path, '/dsh-world/worlds/fish/telegram');

  const got = await call(route, 'GET', '/dsh-world/worlds/fish/telegram');
  assert.equal(got.status, 200);
  assert.deepEqual(JSON.parse(got.body!), view);

  const none = await call(telegramRoute('/dsh-world/worlds/fish', [], () => null), 'GET', '/dsh-world/worlds/fish/telegram');
  assert.deepEqual(JSON.parse(none.body!), { status: null, messages: [] });

  assert.equal((await call(route, 'GET', '/dsh-world/worlds/fish/telegram', { host: 'evil.example' })).status, 403);
  assert.equal((await call(route, 'GET', '/dsh-world/worlds/fish/telegram', { host: 'localhost:3080', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call(route, 'GET', '/dsh-world/worlds/fish/telegram', { host: 'dsh.lan:8443' })).status, 403);
  assert.equal((await call(telegramRoute('/dsh-world/worlds/fish', ['dsh.lan'], () => view), 'GET', '/dsh-world/worlds/fish/telegram', { host: 'dsh.lan:8443' })).status, 200);

  const post = await call(route, 'POST', '/dsh-world/worlds/fish/telegram');
  assert.equal(post.status, 405);
  assert.deepEqual(post.headers?.allow, 'GET');
  assert.equal((await call(route, 'GET', '/dsh-world/worlds/fish/telegram/nope')).status, 404);
});
