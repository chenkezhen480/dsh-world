/**
 * 阳台端口切换的回归。
 *
 * 全部用真实本地监听来验：端口有没有真的放开、旧监听有没有残留、
 * 并发切换会不会漏掉一个监听器。断言 status() 不算数——那只是它自己说的话。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import type { AddressInfo } from 'node:net';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createNativeBridge } from '../src/ecosystem/qq-native/native-bridge.ts';

const quiet = () => {};

/** 拿一个此刻空闲的端口号（拿完就放，别的测试可能抢，所以用前要快）。 */
async function freePort(): Promise<number> {
  const probe = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(probe, 'listening');
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

/** 这个端口现在真的有人在听吗——真去连一下，不看 status()。 */
async function listening(port: number): Promise<boolean> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.close();
    return true;
  } catch {
    return false;
  }
}

/** 等到这个端口真的能连上/真的连不上。 */
async function untilListening(port: number, want: boolean, label: string): Promise<void> {
  for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
    if (await listening(port) === want) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(`${label}：端口 ${port} 期望 ${want ? '在听' : '已释放'}，实际不是`);
}

async function bridgeAt(ctx: Parameters<typeof createNativeBridge>[0]['ctx'], root: string, port: number) {
  return createNativeBridge({
    ctx,
    session: async () => assert.fail('这些用例不该走到会话'),
    config: () => ({ port, token: '', title: '阳台', contextMessages: 4 }),
    worldDir: root,
    script: 'qq-line.js',
    log: quiet,
  });
}

test('换端口：新端口真的听上了，旧端口真的放开了', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const from = await freePort();
  const to = await freePort();
  const bridge = await bridgeAt(ctx, root, from);
  cleanup.push(bridge.stop);

  await bridge.start();
  await untilListening(from, true, '起始');

  await bridge.switchTo(to);
  await untilListening(to, true, '换到新端口');
  // 关键：旧端口必须真的放开，不能只是 status 说没在听。
  await untilListening(from, false, '旧端口释放');

  const file = JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8'));
  assert.equal(file.port, to, 'qq-bridge.json 要报实际在听的那个端口');
});

test('换端口失败：旧端口仍在听，文件里的端口不动', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const from = await freePort();
  const bridge = await bridgeAt(ctx, root, from);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(from, true, '起始');

  const occupied = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(occupied, 'listening');
  const takenPort = (occupied.address() as AddressInfo).port;
  cleanup.push(() => { if (occupied.address()) occupied.close(); });

  await assert.rejects(bridge.switchTo(takenPort), { code: 'EADDRINUSE' });

  // 旧门还在，门外的人没被断掉；文件也没被改成那个没在用的端口。
  await untilListening(from, true, '失败后旧端口仍在听');
  assert.equal(JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8')).port, from);
});

test('并发切换：不会漏下一个还在听的监听器', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const start = await freePort();
  const a = await freePort();
  const b = await freePort();
  const bridge = await bridgeAt(ctx, root, start);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(start, true, '起始');

  // 同时发两次切换：串行化之后应当只有一个赢，另一个要么被跳过、要么在同一个端口上幂等。
  const results = await Promise.allSettled([bridge.switchTo(a), bridge.switchTo(b)]);
  assert.ok(results.some(r => r.status === 'fulfilled'), '至少有一次切换要成功');

  const file = JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8'));
  const live = file.port;
  assert.ok([a, b].includes(live), `文件里的端口应当是两个目标之一，实际 ${live}`);

  // 真正在听的只能是 live 那一个：另一个必须真的放开，不能偷偷留着。
  await untilListening(live, true, '赢的那个端口');
  for (const other of [start, a, b].filter(p => p !== live)) {
    await untilListening(other, false, `非当前端口 ${other} 应当已释放`);
  }
});

test('换端口途中被关掉：关门优先，端口全部释放', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const from = await freePort();
  const to = await freePort();
  const bridge = await bridgeAt(ctx, root, from);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(from, true, '起始');

  // 先关，再切：门已经关了，切换必须被拒绝，不能自己把门重新打开。
  bridge.stop();
  await assert.rejects(bridge.switchTo(to), /阳台已经关了/);

  await untilListening(from, false, '关闭后旧端口');
  await untilListening(to, false, '关闭后目标端口');
  assert.equal(JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8')).port, 0);
});

test('切到一半关门：listen 已经飞出去了，也不能把门重新打开', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const from = await freePort();
  const to = await freePort();
  const bridge = await bridgeAt(ctx, root, from);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(from, true, '起始');

  // 这条守的是「listen 成功但门已关」那个窗口。
  // serial 里 run 排在 queue.then 的微任务里：让出一个微任务周期，run 就开始执行
  // 并挂到 listen 上；此时再 stop，才是真的「过了入口检查、listen 还在飞」。
  // 去掉 switchTo 里 listen 之后那道 stopped 检查，这条会红（门会重新打开）。
  const switching = bridge.switchTo(to);
  await Promise.resolve();
  bridge.stop();
  await assert.rejects(switching, /阳台已经关了/);

  await untilListening(from, false, '原端口释放');
  // 关键断言：目标端口不能留下任何监听，门也不能被重新打开。
  await untilListening(to, false, '目标端口不能留监听');
  assert.equal(JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8')).port, 0);
});

test('换端口后，旧端口上已经连着的线必须被断开', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const from = await freePort();
  const to = await freePort();
  const bridge = await bridgeAt(ctx, root, from);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(from, true, '起始');

  // 先老老实实连一条进来（模拟外面那个程序已经接上了）。
  const old = new WebSocket(`ws://127.0.0.1:${from}/`);
  await new Promise<void>((resolve, reject) => {
    old.once('open', () => resolve());
    old.once('error', reject);
  });
  let disconnected = false;
  old.on('close', () => { disconnected = true; });
  cleanup.push(() => { try { old.close(); } catch { /* 已断 */ } });

  await bridge.switchTo(to);

  // 只断言「新连接连不上旧端口」是不够的——http.Server.close() 本来就会拒绝新连接，
  // 而已经建立的 WebSocket 会一直活着。必须证明这条老的确实被断开了。
  for (let i = 0; i < 100 && !disconnected; i++) await new Promise(r => setTimeout(r, 20));
  assert.ok(disconnected, '换端口后旧连接必须被断开，否则对面永远不知道要重连，还继续占着线数');
});

test('切换还在飞的时候关门：最终两个端口都不留监听', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const from = await freePort();
  const to = await freePort();
  const bridge = await bridgeAt(ctx, root, from);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(from, true, '起始');

  // 发出切换后立刻关门，不等它落地。无论切换走到哪一步，收尾都不能留下监听。
  // 注：本机端口监听太快，「listen 成功但已关门」这个窗口无法稳定复现，
  // 所以这条只保证结果不变（两个端口都不留东西），不声称覆盖了那个中间态。
  const switching = bridge.switchTo(to);
  bridge.stop();
  await switching.catch(() => undefined);

  await untilListening(from, false, '关闭后旧端口');
  await untilListening(to, false, '关闭后目标端口');
  assert.equal(JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8')).port, 0);
});

test('关闭后立刻重开：能重新听上，不留残留', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const port = await freePort();
  const bridge = await bridgeAt(ctx, root, port);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(port, true, '起始');

  bridge.stop();
  await untilListening(port, false, '关闭后');

  // 同一个实例重开：内部 stopped 已经置位，重开应当不起作用，端口保持空闲。
  await bridge.start().catch(() => undefined);
  await untilListening(port, false, '关闭后重开同一实例');
});

test('端口写进 qq-bridge.json，关掉时记 0，口令保持不变', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const port = await freePort();
  const bridge = await bridgeAt(ctx, root, port);
  cleanup.push(bridge.stop);
  await bridge.start();
  await untilListening(port, true, '起始');

  const opened = JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8'));
  assert.equal(opened.port, port);
  assert.equal(typeof opened.token, 'string');
  assert.ok(opened.token.length >= 16, '口令要真的生成了');

  bridge.stop();
  const closed = JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8'));
  assert.equal(closed.port, 0, '关门后不能还报着旧端口');
  assert.equal(closed.token, opened.token, '关门不该换口令，否则对面全要重配');
});

test('文件损坏时仍然能开门（口令重生成，不炸）', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  writeFileSync(join(root, 'qq-bridge.json'), '{ this is not json');
  const port = await freePort();
  const bridge = await bridgeAt(ctx, root, port);
  cleanup.push(bridge.stop);

  await bridge.start();
  await untilListening(port, true, '文件坏了也要能开');

  const file = JSON.parse(readFileSync(join(root, 'qq-bridge.json'), 'utf8'));
  assert.equal(file.port, port);
  assert.ok(typeof file.token === 'string' && file.token.length >= 16);
});
