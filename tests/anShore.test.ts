import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAnShore, type AnShore } from '../src/ecosystem/an/index.js';

/**
 * 岸的 http 面。这里只测「谁能进、进哪个口」，不测聊天本身：
 * 手机拿到口令就等于能聊天，但绝不能等于能改世界的人设、开 QQ、跑任意脚本。
 */

const SECRET = 'testsecret';
const quiet = { info() { }, warn() { }, error() { } };

/** 一个空的世界目录：没有 bridge.json，所以转发生效的请求会停在 503 而非 403。 */
function emptyHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'an-shore-'));
  mkdirSync(join(home, 'worlds', 'default', 'room'), { recursive: true });
  return home;
}

/** 向系统要一个现在空闲的端口，用完就还回去。 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as { port: number }).port;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * 起一个岸的实例。端口向系统要：写死端口的话，CI 里 --test-concurrency=2
 * 同时跑两个测试文件时会撞，表现成「本机过、CI 挂」。
 * 不用 listen(0) 直接跑：插件自己要 listen，端口得先确定才能在 base 里拼出来。
 */
async function boot(home: string, config: Record<string, unknown> = {}): Promise<{ shore: AnShore; base: string }> {
  const port = await freePort();
  const shore = createAnShore({
    ctx: { on: () => () => { } },
    dshHome: home,
    log: quiet,
    config: { port, secret: SECRET, host: '127.0.0.1', worldId: 'default', ...config },
  });
  return { shore, base: `http://127.0.0.1:${port}` };
}

/** 走真实监听发一个请求，只要状态码。 */
async function ask(base: string, path: string, method = 'GET'): Promise<number> {
  const response = await fetch(`${base}${path}`, { method });
  await response.text();
  return response.status;
}

test('手机的口令只给聊天用：控制台的写接口一律挡在 /w 之外', async () => {
  const { shore, base } = await boot(emptyHome());
  await shore.start();
  try {
    // 这些是「拿到口令的人最想要」的：改人设、开 QQ 原生（能起任意脚本）、改世界提示词、给权限。
    const blocked: [string, string][] = [
      ['/an/testsecret/w/console/world-prompt', 'POST'],
      ['/an/testsecret/w/console/qq/native', 'POST'],
      ['/an/testsecret/w/console/qq/console', 'POST'],
      ['/an/testsecret/w/console/workspace-permission', 'POST'],
      ['/an/testsecret/w/console/prompt-merge', 'POST'],
      ['/an/testsecret/w/console/restore-compaction-preset', 'POST'],
      // 白名单看「方法 + 路径」，换个方法混不进来
      ['/an/testsecret/w/console/world-prompt', 'GET'],
      ['/an/testsecret/w/console/snapshot', 'POST'],
    ];
    for (const [path, method] of blocked) {
      assert.equal(await ask(base, path, method), 403, `${method} ${path} 应该被拒绝`);
    }
  } finally { shore.stop(); }
});

test('手机页面真正要用的那几个接口仍然放行', async () => {
  const { shore, base } = await boot(emptyHome());
  await shore.start();
  try {
    // 放行的证据：请求到了转发器（没有 bridge.json → 503），而不是被白名单挡掉（403）。
    const allowed: [string, string][] = [
      ['/an/testsecret/w/console/snapshot', 'GET'],
      ['/an/testsecret/w/console/activity?day=2026-12-02', 'GET'],
      ['/an/testsecret/w/console/prompts', 'GET'],
      ['/an/testsecret/w/console/photos?limit=48', 'GET'],
      ['/an/testsecret/w/room-lite/', 'GET'],
      ['/an/testsecret/w/room/js/main.js', 'GET'],
      ['/an/testsecret/w/console/modules', 'POST'],
      ['/an/testsecret/w/console/cottage/weather', 'POST'],
    ];
    for (const [path, method] of allowed) {
      assert.equal(await ask(base, path, method), 503, `${method} ${path} 应该被放行到转发器`);
    }
  } finally { shore.stop(); }
});

test('没有口令就进不来', async () => {
  const { shore, base } = await boot(emptyHome());
  await shore.start();
  try {
    // 口令不对、或者干脆不带口令段：都当「这个路径不存在」（404），
    // 不用 403 —— 403 等于告诉扫端口的人「这里有个门，只是口令错了」。
    assert.equal(await ask(base, '/an/wrongsecret/chat'), 404);
    assert.equal(await ask(base, '/an/chat'), 404);
    assert.equal(await ask(base, '/an/wrongsecret/w/console/snapshot'), 404);
    // 壳的连接测试要能过（只回名字和端口）
    assert.equal(await ask(base, '/an/testsecret/health'), 200);
  } finally { shore.stop(); }
});

test('缩略图核对原图用 GET，不能用 HEAD', async () => {
  // 上游 console 路由只认 GET，HEAD 回 405。用 HEAD 去核对就会把每张还在的照片
  // 判成「删了」，第二次请求开始 404 —— 这个坑真踩过。
  const { shore, base } = await boot(emptyHome());
  await shore.start();
  try {
    // 这里没有 bridge.json，所以 /thumb 会 503，不会走到缓存分支；
    // 那条分支的行为由一个只读源码的断言挡住：核对必须是 GET。
    const source = readFileSync(new URL('../src/ecosystem/an/index.js', import.meta.url), 'utf8');
    const probe = /const probe = await fetch\([\s\S]{0,400}?\)/.exec(source);
    assert.ok(probe, '应该找得到核对原图的那段代码');
    assert.ok(!/method:\s*'HEAD'/.test(probe[0]), '核对原图不能用 HEAD（上游回 405）');
    // 没装 sharp 时是 501、有 sharp 但没 bridge 时是 503；两种都不是 403（白名单挡掉）
    const thumb = await ask(base, '/an/testsecret/thumb?w=320&id=photo-123');
    assert.ok(thumb === 501 || thumb === 503, `/thumb 应该走到自己的逻辑，实际 ${thumb}`);
  } finally { shore.stop(); }
});

test('中文跨 TCP 分片也不会被切成乱码', async () => {
  const { shore, base } = await boot(emptyHome());
  await shore.start();
  try {
    const said = '（自检）一个汉字的三个字节被切开';
    const body = Buffer.from(JSON.stringify({ text: said }), 'utf8');
    // 故意在每个汉字中间断开：以前 readBody 里 raw += chunk 会把半个字变成替换字符。
    const cut = body.indexOf(Buffer.from('汉', 'utf8')) + 1;
    const port = Number(new URL(base).port);
    const reply = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, path: '/an/testsecret/preview', method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (one) => chunks.push(one));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.write(body.subarray(0, cut));
      // 分两次写，中间让事件循环跑一下，确保是两个独立的 chunk
      setTimeout(() => { req.write(body.subarray(cut)); req.end(); }, 20);
    });
    assert.equal(reply.status, 200, '分片的中文请求应该被正常处理');
    // 光看 200 不够：被切成乱码也照样 200。要比内容——字数和回显都得对得上。
    const parsed = JSON.parse(reply.text) as { plain: string; chars: number };
    assert.equal(parsed.chars, said.length, '收到的字数应该和发出去的一致');
    assert.ok(parsed.plain.includes(said), `回显里应该原样包含这句话，实际：${parsed.plain}`);
    assert.ok(!parsed.plain.includes('\uFFFD'), '不该出现替换字符（那是被切断的半个汉字）');
  } finally { shore.stop(); }
});

test('路径穿越进不来，小屋的多级资源进得来', async () => {
  const { shore, base } = await boot(emptyHome());
  await shore.start();
  try {
    // URL 规范化会把 ../ 和 %2e%2e 收成 /console/world-prompt，再进白名单判定。
    // 这几条钉住「做不到绕过去」：换写法也回到同一个被拒的路径。
    const sneaky = [
      '/an/testsecret/w/room/../console/world-prompt',
      '/an/testsecret/w/room/%2e%2e/console/world-prompt',
      '/an/testsecret/w/room/%2e%2e%2fconsole%2fworld-prompt',
      '/an/testsecret/w/room/./../console/world-prompt',
      '/an/testsecret/w//console/world-prompt',
    ];
    for (const path of sneaky) {
      assert.equal(await ask(base, path), 403, `${path} 不该绕到控制台`);
    }
    // 小屋靠 importmap 取 three.js，路径是多级的；漏了它就白屏。
    const assets = [
      '/an/testsecret/w/room/vendor/three/build/three.module.js',
      '/an/testsecret/w/room/vendor/three/examples/jsm/controls/OrbitControls.js',
      '/an/testsecret/w/room/js/main.js',
    ];
    for (const path of assets) {
      assert.equal(await ask(base, path), 503, `${path} 应该被放行到转发器`);
    }
  } finally { shore.stop(); }
});

test('没设口令时不开公网隧道', () => {
  const home = emptyHome();
  // 隧道真要起得有 cloudflared；这里验证的是「没口令直接拒绝」这条判断，
  // 拒绝发生在找 exe 之前，所以给一个不存在的路径就够。
  // 这条不 start、只读 status，所以不用真端口。
  const shore = createAnShore({
    ctx: { on: () => () => { } },
    dshHome: home,
    log: quiet,
    config: { port: 18990, secret: '', host: '127.0.0.1', tunnel: 'cloudflare', cloudflaredPath: join(home, 'missing') },
  });
  const status = shore.status();
  assert.equal(status.tunnel.on, false);
  assert.equal(status.host, '127.0.0.1');
});

test('默认只绑本机，不默认开到整个网络', () => {
  const shore = createAnShore({ ctx: { on: () => () => { } }, dshHome: emptyHome(), log: quiet });
  assert.equal(shore.status().host, '127.0.0.1');
});

test('口令不进日志：打印手机地址时把口令段遮掉', async () => {
  const spoken: string[] = [];
  const port = await freePort();
  const shore = createAnShore({
    ctx: { on: () => () => { } },
    dshHome: emptyHome(),
    log: { info: (m: string) => spoken.push(m), warn: (m: string) => spoken.push(m), error: (m: string) => spoken.push(m) },
    config: { port, secret: 'verysecret', host: '127.0.0.1' },
  });
  await shore.start();
  try {
    assert.ok(spoken.length > 0, '打开时至少该有一行日志');
    const leaked = spoken.filter(line => line.includes('verysecret'));
    assert.deepEqual(leaked, [], `日志里不该出现口令明文：${leaked.join(' / ')}`);
  } finally { shore.stop(); }
});
