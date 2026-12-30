import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };

function mockReact() {
  return {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
}

function textOf(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node !== 'object') return String(node);
  const el = node as El;
  if (typeof el.type === 'function') return textOf((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
  return textOf(el.children);
}

async function loadWorldClient() {
  const source = await readFile('client/index.js', 'utf8');
  const react = mockReact();
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  runInNewContext(source, {
    fetch: () => Promise.reject(new Error('no fetch')),
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  return { react, source, ui: loaded!.factory(() => react).__test('fish') as Record<string, unknown> };
}

test('client：Telegram 二级页（连接组）+ 「接入」模块行 + Telegram 卡', async () => {
  const { react, source, ui } = await loadWorldClient();
  const h = react.createElement;
  const render = (Component: unknown, props: unknown) => textOf(h(Component as never, props as never));

  // 五组三级导航：Telegram 收在「连接」一级组下（用最小 snap，同 consoleClient 的 手机端 测试）。
  const view = textOf(h(ui.View as never, {
    snap: { worldId: 'fish', timeZone: 'UTC', now: '2026-12-18T00:00:00Z', life: null, health: [], memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 } },
    error: null, tick: 0, refresh: () => {},
  }));
  assert.match(view, /连接/);
  assert.match(source, /\['telegram', 'Telegram'\]/, '连接组必须保留 Telegram 二级页');

  const off = { available: false, enabled: false, running: false };
  const base = { wechat: off, qq: off };
  const modulesText = render(ui.Modules, { modules: { ...base, telegram: { available: true, enabled: true, running: true } }, running: true });
  assert.match(modulesText, /Telegram · 运行中/);
  assert.match(modulesText, /Telegram 页查看/);
  assert.match(render(ui.Modules, { modules: { ...base, telegram: { available: true, enabled: false, running: false } }, running: true }), /Telegram · 已关闭/);
  assert.match(render(ui.Modules, { modules: { ...base, telegram: { available: false, enabled: true, running: false } }, running: true }), /Telegram · 未配置/);

  const status = {
    available: true, enabled: true, running: true, configured: true, hasToken: true,
    botId: 777, botUsername: 'test_bot', counters: { received: 3, sent: 5, ignored: 1, errors: 2 }, offset: 42,
    allowUsers: 2, allowGroups: 1, autoReply: true, forwardOwn: true, contextMessages: 6, batchQuietMs: 10000,
    groupTrigger: 'mention', groupTriggers: {}, groupKeywords: ['小助手'], mutedUntil: '', bindHomeSession: 'owner',
    lastPollAt: null, lastError: null, fault: null, message: null,
  };
  const card = render(ui.Telegram, { telegram: status, zone: 'UTC' });
  assert.match(card, /Telegram/);
  assert.match(card, /@test_bot/);
  assert.match(card, /收到 \/ 发出3 \/ 5/);
  assert.match(card, /私聊白名单2 人/);
  assert.match(card, /群 \/ 频道白名单1 个/);
  assert.match(card, /群关键词小助手/);
  assert.match(card, /静默到未静默/);
  assert.doesNotMatch(card, /未配置/);
});
