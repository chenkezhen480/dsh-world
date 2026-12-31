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

  // 自定义 CSS 外移到独立文件后，构建产物仍然自包含；外观开关与宿主骨架一起随包发出。
  assert.match(core, /var CONSOLE_THEME_CSS = "/);
  assert.match(core, /var CONSOLE_SETTINGS_SKIN_CSS = "/);
  assert.match(core, /var CONSOLE_HOST_CSS = "/);
  assert.match(core, /dsh-world-console-theme-style/);
  assert.match(core, /dsh-world-console-host-style/);
  assert.match(core, /data-dsh-world-appearance/);
  assert.match(core, /prefers-color-scheme/);
  assert.match(core, /ConsoleAppearance/);
  assert.match(core, /手账纸面/);
  assert.match(core, /跟随宿主/);

  // a440481 的记忆系统总开关、连续性压缩、家卡开关与档案/相册入口都在五组结构里。
  assert.ok(core.includes('记忆系统'), 'MemorySwitch copy stays');
  assert.ok(core.includes('连续性压缩'), 'ContinuityCompaction copy stays');
  assert.ok(core.includes('ov:memory-switch') && core.includes('ov:continuity-compaction'), 'home-card switches are itemized');
  assert.match(core, /\['archive', '档案'\], \['photos', '相册'\]/);
  assert.match(core, /renderTab === 'archive' \? h\(MemorySearch/);
  assert.match(core, /renderTab === 'photos' \? h\(PhotoAlbum/);

  // #249 手机端一键下载电脑端依赖与 a440481 的说明不能回退。
  assert.ok(source.includes('一键下载电脑端依赖（Windows）'), '#249 one-click desktop dependency bundle stays');
  assert.ok(source.includes('shoreHost: true'), '#249 shoreHost config stays');
  assert.ok(source.includes('记忆系统') && source.includes('连续性压缩'), 'a440481 switches stay in the world bundle');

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

test('custom console/ecosystem CSS lives in readable source files with no process markers or giant single-line strings', async () => {
  const coreCss = ['console-theme.css', 'console-pages.css', 'console-pink-columns.css', 'console-settings-skin.css', 'console-settings-layout.css', 'console-host.css'];
  const ecoCss = ['ecosystem-cottage-theme.css', 'ecosystem-room-theme.css'];
  const production: Array<[string, string]> = [
    ['packages/core/client/core.js', await readFile('packages/core/client/core.js', 'utf8')],
    ['client/ecosystem.js', await readFile('client/ecosystem.js', 'utf8')],
  ];
  for (const file of coreCss) production.push([`packages/core/client/${file}`, await readFile(`packages/core/client/${file}`, 'utf8')]);
  for (const file of ecoCss) production.push([`client/${file}`, await readFile(`client/${file}`, 'utf8')]);

  for (const [label, text] of production) {
    assert.ok(text.length > 1000, `${label} is populated`);
    const longest = Math.max(...text.split('\n').map(line => line.length));
    assert.ok(longest < 1000, `${label} keeps no giant single-line CSS (longest line ${longest})`);
  }
  for (const file of [...coreCss.map(name => `packages/core/client/${name}`), ...ecoCss.map(name => `client/${name}`)]) {
    const text = production.find(([label]) => label === file)![1];
    assert.ok(text.split('\n').length > 40, `${file} is formatted across lines`);
  }
  const coreSource = production.find(([label]) => label === 'packages/core/client/core.js')![1];
  const ecoSource = production.find(([label]) => label === 'client/ecosystem.js')![1];
  assert.match(coreSource, /\/\*@css:console-theme\.css\*\/''/, 'core.js reads the hand-journal theme from its CSS file at build time');
  assert.match(coreSource, /\/\*@css:console-host\.css\*\/''/, 'core.js reads the host-follow skeleton from its CSS file at build time');
  assert.match(ecoSource, /\/\*@css:ecosystem-cottage-theme\.css\*\/''/, 'ecosystem.js reads its cottage CSS from a file at build time');
  assert.match(ecoSource, /\/\*@css:ecosystem-room-theme\.css\*\/''/, 'ecosystem.js reads its room CSS from a file at build time');

  const processMarkers: Array<[string, RegExp]> = [
    ['[LEAD FIX', /\[LEAD FIX/i],
    ['PROBE-ONLY', /PROBE-ONLY/i],
    ['19:52', /19:52/],
    ['2026-12-30', /2026-12-30/],
    ['lead', /\blead\b/i],
    ['F agent', /\bF agent/i],
    ['草稿', /草稿/],
    ['现装', /现装/],
    ['R3', /\bR3\b/],
    ['H3', /\bH3\b/],
  ];
  for (const [label, text] of production) {
    for (const [name, re] of processMarkers) assert.doesNotMatch(text, re, `${label} keeps no process marker ${name}`);
  }
});
