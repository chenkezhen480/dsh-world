import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

/**
 * 控制台重放验收：五组三级设置、手账纸面皮肤、全屏展示、返回小屋/会话桥、聊天收起，
 * 以及清理私人称呼后的中性品牌。这里只读生成后的 client/index.js，不依赖 DSH 宿主。
 */
test('console replay keeps five-group settings, skins, present, bridges and chat collapse without private names', async () => {
  const source = await readFile('client/index.js', 'utf8');
  const core = await readFile('packages/core/client/index.js', 'utf8');

  // 三级导航：五组 + 左二级 + 右三级内容。
  assert.match(core, /var TAB_GROUPS = \[/);
  for (const group of ['概览', '人设', '记忆与对话', '连接', '系统']) assert.ok(core.includes(group), `TAB_GROUPS keeps ${group}`);
  assert.match(source, /className: 'dw-bigtags'/);
  assert.match(source, /className: 'dw-settings-columns'/);
  assert.match(source, /className: 'dw-subnav'/);
  assert.match(source, /className: 'dw-main'/);
  assert.match(source, /className: 'dw-content'/);
  assert.match(source, /'data-dw-tab': renderTab/);
  assert.match(source, /'data-dw-sub': activeSub/);

  // 手账纸面皮肤与页内适配 CSS 全部随客户端发出（不是旧备份）。
  assert.match(core, /var PINK_SETTINGS_CSS = /);
  assert.match(core, /dsh-world-pink-columns-style/);
  assert.match(core, /dsh-world-settings-skin/);
  assert.match(core, /dsh-world-settings-layout/);
  assert.match(core, /DW_PAGE_CSS_MERGED/);
  assert.match(core, /@media \(min-width: 601px\) and \(max-height: 760px\)/);

  // 全屏展示：进入 / 退出 / 原生全屏 / portal / 返回会话 / 返回小屋。
  assert.match(core, /dw-present-tools/);
  assert.match(core, /dw-present-return/);
  assert.match(core, /dw-present-session/);
  assert.match(core, /requestNativeFullscreen/);
  assert.match(core, /dsh-world:console-present/);
  assert.match(core, /consumeConsolePresentRequest/);
  assert.match(source, /dsh-world:return-cottage/);
  assert.match(source, /dsh-world:return-session/);
  assert.match(source, /window\.__dshWorldCottage/);
  assert.match(source, /selectPanel\('world-console'\)/);
  assert.match(source, /selectPanel\(null\)/);

  // 小屋 iframe 宿主桥：返回 / 设置 / 记忆 / 点房间收起聊天。
  for (const type of ['dsh-world:open-memory', 'dsh-world:open-world-settings', 'dsh-world:room-pointer']) {
    assert.ok(source.includes(type), `cottage iframe bridge handles ${type}`);
  }
  assert.match(source, /is-collapsed/);
  assert.match(source, /'aria-expanded'/);
  assert.match(source, /chatExpanded/);
  assert.match(source, /dw-room-left-cleanup-style/);
  assert.match(source, /#dw-room-back/);

  // 品牌/标题中性，不带私人称呼或本机路径。
  const banned: Array<{ label: string; re: RegExp }> = [
    { label: 'private nickname', re: new RegExp(String.fromCharCode(0x516e, 0x516e), 'g') },
    { label: 'family name', re: new RegExp(String.fromCharCode(0x7238, 0x7238), 'g') },
    { label: 'user home path', re: new RegExp('DSH' + '-home', 'gi') },
    { label: 'windows user path', re: new RegExp('C:' + '\\\\Users' + '\\\\', 'gi') },
    { label: 'unix user path', re: /\/Users\//g },
    { label: 'private topic list', re: new RegExp('art' + '-reasons', 'gi') },
    { label: 'private place', re: new RegExp(String.fromCharCode(0x5e38, 0x719f), 'g') },
    { label: 'private count', re: new RegExp('\\b' + String.fromCharCode(51, 49, 51) + '\\b') },
    { label: 'private count', re: new RegExp('\\b' + String.fromCharCode(50, 57, 52) + '\\b') },
  ];
  for (const { label, re } of banned) {
    re.lastIndex = 0;
    assert.doesNotMatch(source, re, `client bundle leaks ${label}`);
  }
  assert.ok(source.includes('世界手账'), 'neutral journal brand stays');
});

test('ecosystem bridge exposes layout-backed world console and return-cottage / return-session actions', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  const listeners: Record<string, Array<() => void>> = {};
  const window: Record<string, unknown> = {
    __ModuleLoader__: { load: () => {} },
    addEventListener: (name: string, fn: () => void) => { (listeners[name] ||= []).push(fn); },
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  let loaded: { factory: (require: (name: string) => unknown) => { apply(ctx: unknown): void; __test(id: string): Record<string, unknown> } } | undefined;
  (window.__ModuleLoader__ as { load: (entry: typeof loaded) => void }).load = (entry) => { loaded = entry; };
  const timers: Array<() => void> = [];
  const document = {
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    fullscreenElement: null,
    documentElement: { style: { overflow: '' } },
    body: { style: { overflow: '' } },
  };
  runInNewContext(source, {
    fetch: async (url: string) => ({ ok: true, json: async () => url.startsWith('/dsh-world/worlds?') ? { worldIds: [], nextOffset: null } : {} }),
    window,
    document,
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
  });
  const plugin = loaded!.factory(name => { assert.equal(name, 'react'); return react; });
  const selected: Array<string | null> = [];
  const layout = { selectPanel: (name: string | null) => { selected.push(name); } };
  const slots = {
    inject: (_name: string, load: () => unknown) => load(),
    register: () => () => {},
  };
  plugin.apply({
    layout,
    get: (name: string) => name === 'layout' ? layout : null,
    inject: (names: string[], fn: (scoped: unknown) => void) => { if (Array.isArray(names) && names[0] === 'layout') fn({ layout }); },
    sessions: {},
    slots,
  });

  const bridge = window.__dshWorldCottage as Record<string, (...args: unknown[]) => unknown>;
  assert.ok(bridge, 'window.__dshWorldCottage is installed');
  for (const name of ['openWorldConsole', 'returnToCottage', 'returnToSession', 'worldConsoleStatus']) {
    assert.equal(typeof bridge[name], 'function', `bridge.${name}`);
  }
  assert.equal(typeof plugin.__test('fish').worldConsoleStatus, 'function', 'extraTest exposes worldConsoleStatus');

  await bridge.openWorldConsole();
  assert.deepEqual(selected, ['world-console']);
  const state = bridge.worldConsoleStatus() as { ok: boolean; via: string; attempts: number };
  assert.equal(state.ok, true);
  assert.equal(state.via, 'layout');
  assert.equal(state.attempts, 1);

  assert.equal(bridge.returnToCottage(), true);
  assert.deepEqual(selected, ['world-console', null]);
  assert.equal(bridge.returnToSession(), true);
  assert.deepEqual(selected, ['world-console', null, null]);

  // 事件兜底桥也在 apply 时挂上。
  assert.equal((listeners['dsh-world:return-cottage'] || []).length, 1);
  assert.equal((listeners['dsh-world:return-session'] || []).length, 1);
});
