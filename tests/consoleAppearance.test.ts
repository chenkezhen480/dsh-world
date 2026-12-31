import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };

function makeStatefulReact() {
  const slots: unknown[] = [];
  let cursor = 0;
  let stateless = false;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState(init: unknown) {
      const value = typeof init === 'function' ? (init as () => unknown)() : init;
      if (stateless) return [value, () => {}];
      const i = cursor++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next; }];
    },
    useEffect() {},
    useRef(current: unknown) {
      if (stateless) return { current };
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current };
      return slots[i];
    },
  };
  return {
    react,
    begin() { cursor = 0; stateless = false; },
    stateless<T>(fn: () => T): T { stateless = true; try { return fn(); } finally { stateless = false; } },
  };
}
type Runtime = ReturnType<typeof makeStatefulReact>;
type ConsoleEnv = ReturnType<typeof makeConsoleEnv>;

/** 极简 DOM：只实现控制台样式注入与外观切换用到的那几个接口。 */
function makeConsoleEnv(options: { dark?: boolean; hostTheme?: string } = {}) {
  const tags = new Map<string, any>();
  const attrs: Record<string, string> = {};
  if (options.hostTheme) attrs['data-theme'] = options.hostTheme;
  const head = {
    children: [] as any[],
    appendChild(el: any) { this.children.push(el); tags.set(el.id, el); return el; },
  };
  const root = {
    style: {},
    className: '',
    getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
    setAttribute: (name: string, value: string) => { attrs[name] = String(value); },
    removeAttribute: (name: string) => { delete attrs[name]; },
  };
  const document = {
    documentElement: root,
    body: { className: '', getAttribute: () => null },
    head,
    getElementById: (id: string) => tags.get(id) || null,
    createElement: () => ({
      id: '', textContent: '', disabled: false, attrs: {} as Record<string, string>,
      setAttribute(name: string, value: string) { this.attrs[name] = String(value); },
      removeAttribute(name: string) { delete this.attrs[name]; },
    }),
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
  };
  const media = {
    matches: options.dark === true,
    listeners: [] as Array<() => void>,
    addEventListener(_: string, fn: () => void) { this.listeners.push(fn); },
  };
  const window: Record<string, any> = {
    __ModuleLoader__: { load: () => {} },
    localStorage,
    matchMedia: () => media,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return { tags, attrs, root, document, storage, media, window };
}

function bootCore(source: string, env: ConsoleEnv, react: unknown): Record<string, any> {
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (id: string) => Record<string, any> } } | undefined;
  env.window.__ModuleLoader__ = { load: (entry: typeof loaded) => { loaded = entry; } };
  runInNewContext(source, { window: env.window, document: env.document, fetch: async () => { throw new Error('unexpected fetch'); } });
  return loaded!.factory(() => react).__test('solo');
}

/** 不展开函数组件，只走元素树；用于找按钮和读原生文本。 */
function elements(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) { for (const item of node) elements(item, out); return out; }
  if (!node || typeof node !== 'object') return out;
  const el = node as El;
  out.push(el);
  if (Array.isArray(el.children)) for (const child of el.children) elements(child, out);
  return out;
}

function elementText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(elementText).join('');
  if (typeof node !== 'object') return String(node);
  return elementText((node as El).children);
}

/** 展开函数组件（无状态读取）；用于外观卡片里 Card 包着的两个按钮。 */
function expand(node: unknown, runtime: Runtime, out: El[] = []): El[] {
  if (Array.isArray(node)) { for (const item of node) expand(item, runtime, out); return out; }
  if (!node || typeof node !== 'object') return out;
  const el = node as El;
  if (typeof el.type === 'function') {
    const rendered = runtime.stateless(() => (el.type as (p: unknown) => unknown)({ ...(el.props || {}), children: el.children }));
    return expand(rendered, runtime, out);
  }
  out.push(el);
  if (Array.isArray(el.children)) for (const child of el.children) expand(child, runtime, out);
  return out;
}

function renderText(node: unknown, runtime: Runtime): string {
  return runtime.stateless(() => {
    const go = (value: unknown): string => {
      if (value == null || typeof value === 'boolean') return '';
      if (Array.isArray(value)) return value.map(go).join('');
      if (typeof value !== 'object') return String(value);
      const el = value as El;
      if (typeof el.type === 'function') return go((el.type as (p: unknown) => unknown)({ ...(el.props || {}), children: el.children }));
      return go(el.children);
    };
    return go(node);
  });
}

const PAPER_STYLE_IDS = ['dsh-world-console-theme-style', 'dsh-world-console-pages-style', 'dsh-world-pink-columns-style', 'dsh-world-settings-skin', 'dsh-world-settings-layout'];
const HOST_STYLE_ID = 'dsh-world-console-host-style';
const BASE_STYLE_ID = 'dsh-world-console-style';

test('five-group navigation keeps 档案 and 相册 visible and renders MemorySearch / PhotoAlbum on the right', async () => {
  const source = await readFile('packages/core/client/index.js', 'utf8');
  const env = makeConsoleEnv();
  const runtime = makeStatefulReact();
  const api = bootCore(source, env, runtime.react);
  const snap = { worldId: 'solo', timeZone: 'UTC', now: '2026-12-18T00:00:00.000Z', running: false, name: '小核', life: null, health: [], memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 } };

  const groups = api.consoleGroups(snap, { refresh: () => {} }, api.CORE_TABS).groups as Array<{ id: string; items: Array<{ key: string; label: string; node?: unknown; tab?: string }> }>;
  const memory = groups.find(g => g.id === 'memory')!;
  assert.ok(memory.items.some(item => item.key === 'archive' && item.label === '档案'), '记忆与对话组列出档案入口');
  assert.ok(memory.items.some(item => item.key === 'photos' && item.label === '相册'), '记忆与对话组列相册入口');
  const system = groups.find(g => g.id === 'system')!;
  const appearance = system.items.find(item => item.key === 'ov:appearance');
  assert.ok(appearance, '系统组列出界面外观开关');
  assert.match(renderText(appearance!.node, runtime), /界面外观.*手账纸面.*跟随宿主/);

  runtime.begin();
  let tree: unknown = api.View({ snap, error: null, tick: 0, refresh: () => {}, worlds: ['solo'] });
  const groupButton = elements(tree).find(el => el.type === 'button' && String(el.props?.className || '').includes('dw-bigtag') && elementText(el).includes('记忆与对话'));
  assert.ok(groupButton, '一级大标签「记忆与对话」可见');
  groupButton!.props!.onClick();

  const subnav = (root: unknown) => elements(root).filter(el => el.type === 'button' && String(el.props?.className || '').includes('dw-subnav-item'));
  runtime.begin();
  tree = api.View({ snap, error: null, tick: 0, refresh: () => {}, worlds: ['solo'] });
  assert.ok(subnav(tree).some(el => elementText(el).includes('档案')), '二级导航出现「档案」');
  assert.ok(subnav(tree).some(el => elementText(el).includes('相册')), '二级导航出现「相册」');

  subnav(tree).find(el => elementText(el).includes('档案'))!.props!.onClick();
  runtime.begin();
  tree = api.View({ snap, error: null, tick: 0, refresh: () => {}, worlds: ['solo'] });
  let content = elements(tree).find(el => el.props && el.props['data-dw-tab'] === 'archive');
  assert.ok(content, '选中档案后右侧切到 archive 页');
  assert.ok(elements(content).some(el => el.type === api.MemorySearch), 'archive 页渲染既有 MemorySearch 组件');

  subnav(tree).find(el => elementText(el).includes('相册'))!.props!.onClick();
  runtime.begin();
  tree = api.View({ snap, error: null, tick: 0, refresh: () => {}, worlds: ['solo'] });
  content = elements(tree).find(el => el.props && el.props['data-dw-tab'] === 'photos');
  assert.ok(content, '选中相册后右侧切到 photos 页');
  assert.ok(elements(content).some(el => el.type === api.PhotoAlbum), 'photos 页渲染既有 PhotoAlbum 组件');
});

test('console appearance defaults to paper in light hosts and follows dark hosts; forced-light skins are disabled in host mode', async () => {
  const source = await readFile('packages/core/client/index.js', 'utf8');
  const paperIds = PAPER_STYLE_IDS;
  const allIds = [BASE_STYLE_ID, ...paperIds, HOST_STYLE_ID];

  // 浅色环境、没有手动选择：默认手账纸面。
  const light = makeConsoleEnv();
  const lightApi = bootCore(source, light, {});
  assert.equal(lightApi.resolveConsoleAppearance('', false), 'paper');
  assert.equal(lightApi.resolveConsoleAppearance('', true), 'host');
  assert.equal(lightApi.resolveConsoleAppearance('paper', true), 'paper', '手动选择优先于深色环境');
  assert.equal(lightApi.resolveConsoleAppearance('host', false), 'host', '手动选择优先于浅色环境');
  assert.equal(lightApi.resolveConsoleAppearance('unknown', true), 'host');
  assert.equal(lightApi.ensureStyle(), 'paper');
  for (const id of allIds) assert.ok(light.tags.has(id), `样式 ${id} 已注入`);
  assert.equal(light.tags.get(BASE_STYLE_ID)!.disabled, false, '上游基础样式始终启用');
  for (const id of paperIds) assert.equal(light.tags.get(id)!.disabled, false, `纸面模式下 ${id} 启用`);
  assert.equal(light.tags.get(HOST_STYLE_ID)!.disabled, true, '纸面模式不启用宿主骨架');
  assert.equal(light.attrs['data-dsh-world-appearance'], 'paper');
  assert.match(light.tags.get('dsh-world-console-theme-style')!.textContent, /color-scheme:\s*light/);
  assert.match(light.tags.get('dsh-world-console-pages-style')!.textContent, /DW_PAGE_CSS_MERGED/);
  assert.match(light.tags.get(HOST_STYLE_ID)!.textContent, /--dsw-alias-bg-base/);
  assert.match(light.tags.get(HOST_STYLE_ID)!.textContent, /dw-bigtags/);
  assert.match(light.tags.get(HOST_STYLE_ID)!.textContent, /dw-present-tools/);
  assert.match(light.tags.get(HOST_STYLE_ID)!.textContent, /dw-subnav/);

  // 系统深色：默认跟随宿主，强制浅色皮肤全部禁用。
  const dark = makeConsoleEnv({ dark: true });
  const darkApi = bootCore(source, dark, {});
  assert.equal(darkApi.ensureStyle(), 'host');
  for (const id of paperIds) {
    assert.equal(dark.tags.get(id)!.disabled, true, `深色宿主下 ${id} 禁用`);
    assert.equal(dark.tags.get(id)!.attrs.media, 'not all', `${id} 同时用 media 关掉`);
  }
  assert.equal(dark.tags.get(HOST_STYLE_ID)!.disabled, false, '宿主骨架启用');
  assert.equal(dark.attrs['data-dsh-world-appearance'], 'host');

  // 显式切回纸面：覆盖环境并记住选择。
  assert.equal(darkApi.applyConsoleAppearance('paper'), 'paper');
  assert.equal(dark.storage.get('dsh-world.console-appearance'), 'paper');
  for (const id of paperIds) assert.equal(dark.tags.get(id)!.disabled, false);
  assert.equal(dark.tags.get(HOST_STYLE_ID)!.disabled, true);
  assert.equal(dark.tags.get('dsh-world-console-theme-style')!.attrs.media, undefined, '重新启用时清掉 media 限制');
  assert.equal(dark.attrs['data-dsh-world-appearance'], 'paper');
  assert.equal(darkApi.readConsoleAppearance(), 'paper', '已保存的纸面选择压过深色环境');
  assert.equal(darkApi.ensureStyle(), 'paper', '再次进入控制台仍用已保存选择');

  // 再切回跟随宿主。
  assert.equal(darkApi.applyConsoleAppearance('host'), 'host');
  assert.equal(dark.storage.get('dsh-world.console-appearance'), 'host');
  for (const id of paperIds) assert.equal(dark.tags.get(id)!.disabled, true);
  assert.equal(dark.tags.get(HOST_STYLE_ID)!.disabled, false);

  // html 上的 data-theme 是宿主主题，优先于系统 prefers-color-scheme。
  const hostDark = makeConsoleEnv({ dark: false, hostTheme: 'dark' });
  assert.equal(bootCore(source, hostDark, {}).ensureStyle(), 'host', '宿主 data-theme=dark 被采纳');
  const hostLight = makeConsoleEnv({ dark: true, hostTheme: 'light' });
  assert.equal(bootCore(source, hostLight, {}).ensureStyle(), 'paper', '宿主 data-theme=light 压过系统深色');
});

test('the visible 界面外观 switch flips 手账纸面 / 跟随宿主, persists the choice and stays accessible', async () => {
  const source = await readFile('packages/core/client/index.js', 'utf8');
  const env = makeConsoleEnv();
  const runtime = makeStatefulReact();
  const api = bootCore(source, env, runtime.react);
  const changes: string[] = [];

  const mount = () => {
    runtime.begin();
    const output = api.ConsoleAppearance({ onChange: (mode: string) => changes.push(mode) });
    return { output, flat: expand(output, runtime) };
  };
  const buttons = (flat: El[]) => flat.filter(el => el.type === 'button');
  const button = (flat: El[], label: string) => buttons(flat).find(el => elementText(el).trim() === label);

  let view = mount();
  const group = view.flat.find(el => el.props && el.props.role === 'group');
  assert.ok(group, '两个选项包在 role=group 的可访问分组里');
  assert.equal(group!.props!['aria-label'], '界面外观');
  const paperButton = button(view.flat, '手账纸面');
  const hostButton = button(view.flat, '跟随宿主');
  assert.ok(paperButton && hostButton, '两个可见按钮：手账纸面 / 跟随宿主');
  assert.equal(paperButton!.props!.type, 'button');
  assert.equal(paperButton!.props!['aria-pressed'], 'true', '默认选中手账纸面');
  assert.equal(hostButton!.props!['aria-pressed'], 'false');
  assert.match(renderText(view.output, runtime), /界面外观/);

  hostButton!.props!.onClick();
  view = mount();
  assert.equal(env.storage.get('dsh-world.console-appearance'), 'host', '选择写入 localStorage');
  assert.equal(env.attrs['data-dsh-world-appearance'], 'host');
  assert.equal(button(view.flat, '跟随宿主')!.props!['aria-pressed'], 'true', '切换后跟随宿主被选中');
  assert.equal(button(view.flat, '手账纸面')!.props!['aria-pressed'], 'false');
  for (const id of PAPER_STYLE_IDS) assert.equal(env.tags.get(id)!.disabled, true, `切到宿主机后 ${id} 关闭`);
  assert.equal(env.tags.get(HOST_STYLE_ID)!.disabled, false, '切到宿主机后宿主骨架生效');
  assert.match(renderText(view.output, runtime), /已切换到「跟随宿主」/);
  assert.deepEqual(changes, ['host']);

  // 关掉再打开：从 localStorage 恢复。
  const reopened = makeConsoleEnv();
  reopened.storage.set('dsh-world.console-appearance', 'host');
  const reopenedRuntime = makeStatefulReact();
  const reopenedApi = bootCore(source, reopened, reopenedRuntime.react);
  reopenedRuntime.begin();
  const reopenedView = { output: reopenedApi.ConsoleAppearance({}), flat: [] as El[] };
  reopenedView.flat = expand(reopenedView.output, reopenedRuntime);
  assert.equal(button(reopenedView.flat, '跟随宿主')!.props!['aria-pressed'], 'true', '重开仍保持跟随宿主');

  button(view.flat, '手账纸面')!.props!.onClick();
  view = mount();
  assert.equal(env.storage.get('dsh-world.console-appearance'), 'paper');
  assert.equal(env.attrs['data-dsh-world-appearance'], 'paper');
  assert.equal(button(view.flat, '手账纸面')!.props!['aria-pressed'], 'true');
  for (const id of PAPER_STYLE_IDS) assert.equal(env.tags.get(id)!.disabled, false, `切回纸面后 ${id} 恢复`);
  assert.equal(env.tags.get(HOST_STYLE_ID)!.disabled, true);
  assert.deepEqual(changes, ['host', 'paper']);
  assert.match(renderText(view.output, runtime), /已切换到「手账纸面」/);
});
