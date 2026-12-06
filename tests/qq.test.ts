import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
const QQ_PREFIX = '/dsh-world/worlds/fish/qq';
import { WRITE_HEADER, qqRoute } from '../src/ecosystem/qq/route.ts';

function request(method: string, path: string, options: { body?: unknown; headers?: Record<string, string> } = {}) {
  const text = options.body === undefined ? '' : JSON.stringify(options.body);
  const stream = Readable.from(text ? [Buffer.from(text)] : []);
  return Object.assign(stream, { method, url: QQ_PREFIX + path, headers: { host: '127.0.0.1:1707', ...options.headers } }) as never;
}
async function call(route: ReturnType<typeof qqRoute>, req: never) {
  let status = 0;
  let body = '';
  const res = { writeHead: (code: number) => { status = code; }, end: (text: string) => { body = text; }, setHeader: () => {}, getHeader: () => undefined, headersSent: false } as never;
  await route.handler(req, res);
  return { status, body: body ? JSON.parse(body) : undefined };
}
const native = () => ({ connected: true, url: 'ws://127.0.0.1:3003', autoReply: false, bridge: { serving: true, port: 3210, url: 'ws://127.0.0.1:3210', hasToken: true, line: 'DSH_QQ_BRIDGE_URL=ws://127.0.0.1:3210 DSH_QQ_BRIDGE_TOKEN=<口令见本机或点下方复制>', lines: 0, threads: [], received: 0, relayed: 0, spoken: 0, dropped: 0, lastAt: null, lastError: null, refused: 0, maxLines: 32, quiet: [] } });
const WRITE = { [WRITE_HEADER]: '1' };

test('QQ 前缀下：状态是 GET，已移除的门与未知路径均返回 404/405，GET /native 不暴露原始口令', async () => {
  const route = qqRoute('/dsh-world/worlds/fish', [], native, () => ({ ok: true }), () => 'DSH_QQ_BRIDGE_TOKEN=secret');
  assert.deepEqual({ kind: route.kind, path: route.path }, { kind: 'prefix', path: '/dsh-world/worlds/fish/qq' });
  const answered = await call(route, request('GET', '/native'));
  assert.equal(answered.status, 200);
  assert.equal(answered.body.connected, true);
  assert.equal('token' in answered.body.bridge, false);
  assert.equal(answered.body.bridge.hasToken, true);
  assert.doesNotMatch(JSON.stringify(answered.body), /secret/);

  assert.equal((await call(route, request('POST', '/nope', { headers: WRITE }))).status, 404);
  assert.equal((await call(route, request('GET', '/nope'))).status, 405);
  assert.equal((await call(route, request('GET', '/console'))).status, 405);
  for (const path of ['/start', '/stop', '/halt', '/bind', '/unbind', '/proactive', '/open', '/panel-password']) {
    const gone = await call(route, request('POST', path, { headers: WRITE }));
    assert.ok(gone.status === 404 || gone.status === 405, `${path} 应该是 404 或 405，实际 ${gone.status}`);
  }
});

test('写操作必须带 x-dsh-world 头，跨站来的连读都不给', async () => {
  const route = qqRoute('/dsh-world/worlds/fish', [], native, () => ({ ok: true }));
  assert.equal((await call(route, request('POST', '/native', { body: { autoReply: true } }))).status, 400);
  assert.equal((await call(route, request('POST', '/native', { headers: { ...WRITE, 'sec-fetch-site': 'cross-site' }, body: { autoReply: true } }))).status, 403);
  assert.equal((await call(route, request('POST', '/native', { headers: WRITE, body: { autoReply: true } }))).status, 200);
});

test('复制阳台命令走 POST /bridge-line 且受写头保护', async () => {
  const route = qqRoute('/dsh-world/worlds/fish', [], native, () => ({ ok: true }), () => 'DSH_QQ_BRIDGE_URL=ws://127.0.0.1:3210 DSH_QQ_BRIDGE_TOKEN=secret');
  assert.equal((await call(route, request('GET', '/bridge-line'))).status, 405);
  assert.equal((await call(route, request('POST', '/bridge-line', { body: {} }))).status, 400);
  const res = await call(route, request('POST', '/bridge-line', { headers: WRITE, body: {} }));
  assert.equal(res.status, 200);
  assert.match(String(res.body.line), /DSH_QQ_BRIDGE_TOKEN=secret/);
});

test('阳台端口：换失败要回 400 并说明原因，不合格的端口先拒、不动别的开关', async () => {
  const patches: unknown[] = [];
  const failing = qqRoute('/dsh-world/worlds/fish', [], native, patch => { patches.push(patch); return { ok: false as const, error: '端口 43121 没换成：EADDRINUSE' }; });
  const post = (body: unknown) => call(failing, request('POST', '/native', { headers: WRITE, body }));

  const refused = await post({ bridge: { port: 43121 } });
  assert.equal(refused.status, 400);
  assert.match(String(refused.body.error), /EADDRINUSE/);

  // 端口不合法时整单拒掉，别的开关不会被带进去。
  patches.length = 0;
  for (const bad of [{ port: '43121' }, { port: null }, {}, 43121]) {
    const res = await post({ autoReply: true, bridge: bad });
    assert.equal(res.status, 400, JSON.stringify({ bad, res: res.body }));
  }
  assert.deepEqual(patches, [], 'an invalid bridge must reject the whole request');
});

test('面板的白名单与静默校验后一起交给通道', async () => {
  const patches: unknown[] = [];
  const route = qqRoute('/dsh-world/worlds/fish', [], native, patch => { patches.push(patch); return { ok: true }; });
  const post = (body: unknown) => call(route, request('POST', '/native', { headers: WRITE, body }));
  assert.equal((await post({ allowPrivate: '123' })).status, 400, '名单要是数组');
  assert.match(String((await post({ allowGroups: ['12a'] })).body.error), /不是号码：12a/);
  assert.equal((await post({ mutedUntil: '明天早上' })).status, 400);
  assert.equal((await post({ allowPrivate: [' 123 ', 456, ''], allowGroups: [], mutedUntil: '2026-10-29T08:00:00+08:00' })).status, 200);
  assert.equal((await post({ mutedUntil: '' })).status, 200);
  assert.deepEqual(patches, [
    { allowPrivate: ['123', '456'], allowGroups: [], mutedUntil: '2026-10-29T08:00:00+08:00' },
    { mutedUntil: null },
  ]);
});

test('她自己的话推不推、名单备注：只认真开关和号码键', async () => {
  const patches: unknown[] = [];
  const route = qqRoute('/dsh-world/worlds/fish', [], native, patch => { patches.push(patch); return { ok: true }; });
  const post = (body: unknown) => call(route, request('POST', '/native', { headers: WRITE, body }));
  assert.equal((await post({ forwardOwn: false })).status, 200, '关掉推送');
  assert.equal((await post({ forwardOwn: 'no' })).status, 400, '只认真开关，别的不猜');
  assert.match(String((await post({ aliases: '100100100' })).body.error), /要是一个对象/);
  assert.match(String((await post({ aliases: { abc: '小林' } })).body.error), /不是号码：abc/);
  assert.match(String((await post({ aliases: { '100100100': 5 } })).body.error), /备注要是一段文字/);
  assert.equal((await post({ aliases: { ' 100100100 ': '  小林  ', '700700700': '' } })).status, 200, 'trim、空备注不落');
  assert.equal((await post({ aliases: {} })).status, 200, '空对象清掉全部备注');
  assert.deepEqual(patches, [
    { forwardOwn: false },
    { aliases: { '100100100': '小林' } },
    { aliases: {} },
  ]);
});

test('每个群自己的接话规矩：只认纯数字群号 + mention/all，别的写法一律拒', async () => {
  const patches: unknown[] = [];
  const route = qqRoute('/dsh-world/worlds/fish', [], native, patch => { patches.push(patch); return { ok: true }; });
  const post = (body: unknown) => call(route, request('POST', '/native', { headers: WRITE, body }));
  assert.equal((await post({ groupTriggers: ['681528723'] })).status, 400, '要是对象');
  assert.match(String((await post({ groupTriggers: { abc: 'all' } })).body.error), /不是群号：abc/);
  assert.match(String((await post({ groupTriggers: { '681528723': 'bogus' } })).body.error), /只能是 mention 或 all/);
  assert.equal((await post({ groupTriggers: { ' 681528723 ': 'all', '700700700': 'mention' } })).status, 200);
  assert.equal((await post({ groupTriggers: {} })).status, 200, '空对象就是全部回到全局默认');
  assert.deepEqual(patches, [
    { groupTriggers: { '681528723': 'all', '700700700': 'mention' } },
    { groupTriggers: {} },
  ]);
});

test('唤醒词只收非空、去空格、≤32 字的词；空数组就是清空', async () => {
  const patches: unknown[] = [];
  const route = qqRoute('/dsh-world/worlds/fish', [], native, patch => { patches.push(patch); return { ok: true }; });
  const post = (body: unknown) => call(route, request('POST', '/native', { headers: WRITE, body }));
  assert.equal((await post({ groupKeywords: '大肥鱼' })).status, 400, '要是一个数组');
  assert.match(String((await post({ groupKeywords: [42] })).body.error), /只能是词/);
  assert.match(String((await post({ groupKeywords: ['x'.repeat(33)] })).body.error), /超过 32 个字/);
  assert.equal((await post({ groupKeywords: ['  大肥鱼 ', '', '鱼鱼'] })).status, 200);
  assert.equal((await post({ groupKeywords: [] })).status, 200, '空数组就是清空');
  assert.deepEqual(patches, [
    { groupKeywords: ['大肥鱼', '鱼鱼'] },
    { groupKeywords: [] },
  ]);
});

test('合批窗口只收 0 到 30 秒的整数毫秒：一批从第一句起最多等 30 秒，再长也没用', async () => {
  const patches: unknown[] = [];
  const route = qqRoute('/dsh-world/worlds/fish', [], native, patch => { patches.push(patch); return { ok: true }; });
  const post = (body: unknown) => call(route, request('POST', '/native', { headers: WRITE, body }));
  for (const bad of [-1, 30_001, 1.5, '6000', null]) assert.equal((await post({ batchQuietMs: bad })).status, 400, String(bad));
  assert.equal((await post({ batchQuietMs: 0 })).status, 200);
  assert.equal((await post({ batchQuietMs: 30_000 })).status, 200);
  assert.deepEqual(patches, [{ batchQuietMs: 0 }, { batchQuietMs: 30_000 }]);
});

test('原生通道没有接上时，写接口说清楚，而不是静默成功', async () => {
  const route = qqRoute('/dsh-world/worlds/fish', [], undefined, undefined);
  assert.equal((await call(route, request('GET', '/native'))).status, 200);
  assert.equal((await call(route, request('GET', '/native'))).body, null);
  const welp = await call(route, request('POST', '/native', { headers: WRITE, body: { autoReply: true } }));
  assert.equal(welp.status, 400);
  assert.match(String(welp.body.error), /没有接上/);
});

test('热配置校验：wsUrl / accessToken / ownerQQ / groupTrigger', async () => {
  const patches: unknown[] = [];
  const route = qqRoute('/dsh-world/worlds/fish', [], native, patch => { patches.push(patch); return { ok: true }; });
  const post = (body: unknown) => call(route, request('POST', '/native', { headers: WRITE, body }));
  assert.equal((await post({ wsUrl: 'http://127.0.0.1:3003' })).status, 400);
  assert.equal((await post({ wsUrl: '' })).status, 400);
  assert.equal((await post({ ownerQQ: 'abc' })).status, 400);
  assert.equal((await post({ groupTrigger: 'everyone' })).status, 400);
  assert.equal((await post({
    wsUrl: 'ws://127.0.0.1:3005',
    accessToken: 'tok-1',
    ownerQQ: '123456',
    groupTrigger: 'all',
  })).status, 200);
  assert.deepEqual(patches, [{
    wsUrl: 'ws://127.0.0.1:3005',
    accessToken: 'tok-1',
    ownerQQ: '123456',
    groupTrigger: 'all',
  }]);
});

test('OneBot 客户端路径保存与 POST /launch-client 接口校验', async () => {
  const patches: unknown[] = [];
  const launches: unknown[] = [];
  const route = qqRoute(
    '/dsh-world/worlds/fish',
    [],
    native,
    patch => { patches.push(patch); return { ok: true }; },
    () => 'line',
    rawPath => {
      launches.push(rawPath);
      return rawPath === 'bad' ? { error: '找不到客户端文件：bad' } : { ok: true, message: '已启动 OneBot 客户端' };
    },
  );
  assert.equal((await call(route, request('POST', '/native', { headers: WRITE, body: { clientPath: 123 } }))).status, 400);
  assert.equal((await call(route, request('POST', '/native', { headers: WRITE, body: { webuiUrl: 'ftp://127.0.0.1:5099' } }))).status, 400);
  assert.equal((await call(route, request('POST', '/native', { headers: WRITE, body: { clientPath: '  "D:\\SnowLuma\\launcher.bat"  ', webuiUrl: ' http://127.0.0.1:5099 ' } }))).status, 200);
  assert.deepEqual(patches, [{ clientPath: 'D:\\SnowLuma\\launcher.bat', webuiUrl: 'http://127.0.0.1:5099' }]);
  assert.equal((await call(route, request('POST', '/launch-client', { body: { clientPath: 'x' } }))).status, 400);
  const badRes = await call(route, request('POST', '/launch-client', { headers: WRITE, body: { clientPath: 'bad' } }));
  assert.equal(badRes.status, 400);
  assert.match(String(badRes.body.error), /找不到客户端文件/);
  const okRes = await call(route, request('POST', '/launch-client', { headers: WRITE, body: { clientPath: 'D:\\SnowLuma\\launcher.bat' } }));
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.ok, true);
  assert.deepEqual(launches, ['bad', 'D:\\SnowLuma\\launcher.bat']);
});
