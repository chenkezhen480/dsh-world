import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { renderPersona } from 'dsh-world-core/internal/persona';

test('the client registers the world console settings section under the bundle id', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { id: string; factory: (require: (name: string) => unknown) => { inject: string[]; apply(ctx: unknown): void } } | undefined;
  const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}], useEffect: () => {}, useRef: (current: unknown) => ({ current }) };
  let reply: () => Promise<unknown> = async () => { throw new Error('no fetch'); };
  const fetched: string[] = [];
  runInNewContext(source, { fetch: (url: string) => { fetched.push(url); return reply(); }, window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } } });
  assert.equal(loaded?.id, 'dsh-world');
  const plugin = loaded!.factory(name => { assert.equal(name, 'react'); return react; });
  assert.deepEqual([...plugin.inject], ['slots', 'sessions']); // spread: the array comes from the vm realm
  const registered: { meta: Record<string, unknown>; render: (props?: unknown) => { type: unknown } }[] = [];
  const active = new Map<string, { meta: Record<string, unknown>; render: (props?: unknown) => { type: unknown } }>();
  plugin.apply({
    slots: {
      inject: (_name: string, register: () => unknown) => register(),
      register: (meta: Record<string, unknown>, render: (props?: unknown) => { type: unknown }) => {
        const key = `${String(meta.name)}:${String(meta.id ?? meta.key ?? '')}`;
        const item = { meta, render };
        registered.push(item);
        active.set(key, item);
        return () => { active.delete(key); };
      },
    },
  });
  assert.deepEqual({ ...active.get('main:world-console')!.meta }, { name: 'main', key: 'world-console' });
  assert.deepEqual({ ...active.get('sidebar.panellist:world-console')!.meta }, { name: 'sidebar.panellist', id: 'world-console', order: 5, label: 'World 控制台' });
  assert.equal(active.has('settings.section:world-console'), false, 'sidebar.panellist host should not duplicate World 控制台 in settings');
  assert.equal(active.get('sidebar.panellist:world-console')!.render({ size: 18 }).type, 'svg');
  assert.equal(typeof active.get('main:world-console')!.render().type, 'function');
  // DSH 0.2.x fallback (without sidebar.panellist): falls back to settings.section with label 'World 控制台'.
  const legacyActive: Record<string, unknown>[] = [];
  plugin.apply({
    slots: {
      inject: (name: string, register: () => unknown) => (name === 'settings.section' ? register() : undefined),
      register: (meta: Record<string, unknown>) => { legacyActive.push({ ...meta }); return () => {}; },
    },
  });
  assert.deepEqual(legacyActive, [{ name: 'settings.section', id: 'world-console', order: 28, label: 'World 控制台' }]);
  // minimal fake renderer: call function components, collect text
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  assert.match(text(active.get('main:world-console')!.render()), /读取中/);
  const forWorld = (plugin as unknown as { __test: (worldId: string) => { Activity: unknown; Qq: unknown; View: unknown; loadSnapshot: () => Promise<unknown>; renderPersona: (p: Record<string, string>) => string; overviewSections: (snap: unknown, props: unknown) => Array<{ key: string; label: string; node: unknown }> } }).__test;
  const tested = forWorld('fish');
  const overviewText = (snap: unknown) => text(tested.overviewSections(snap, { refresh: () => {} }).map(item => item.node));
  assert.doesNotThrow(() => text(react.createElement(tested.Activity, { days: ['2026-10-23'], zone: 'Asia/Tokyo', tick: 1 })));
  assert.match(text(react.createElement(tested.Activity, { days: [], zone: 'UTC', tick: 0 })), /还没有活动记录/);
  const respond = (status: number, json: () => Promise<unknown>) => { reply = async () => ({ ok: status >= 200 && status < 300, status, json }); };
  const load = tested.loadSnapshot;
  respond(404, async () => ({ error: 'not found' })); assert.equal(await load(), null);
  respond(200, async () => { throw new SyntaxError('Unexpected token <'); }); assert.equal(await load(), null, 'a non-JSON page counts as off');
  respond(200, async () => ({ worldId: 'fish' })); assert.equal(await load(), null, 'a snapshot without life counts as off');
  respond(200, async () => ({ worldId: 'fish', life: 'on' })); assert.equal(await load(), null);
  respond(500, async () => ({ error: 'internal error' })); await assert.rejects(load(), /internal error/);
  const degraded = { worldId: 'fish', timeZone: 'UTC', now: '2026-10-23T00:00:00.000Z', life: null, health: ['生活线没能启动：life.json is not valid JSON'], memory: { turns: 0, windowTurns: 200, approxTokens: 0, records: 1, sessions: 1 }, compactions: [], activityDays: [] };
  respond(200, async () => degraded); assert.equal(((await load()) as { life: unknown }).life, null);
  await forWorld('tata').loadSnapshot();
  assert.deepEqual(fetched.slice(-2), ['/dsh-world/worlds/fish/console/snapshot', '/dsh-world/worlds/tata/console/snapshot']);
  // 五组三级导航：概览分段由 overviewSections 统一构造，右侧只渲染当前选中的一项。
  // 全量文本用来断言每个原有卡片与字段都还在；View 本身只验页面壳与默认项。
  const shown = overviewText(degraded);
  assert.match(shown, /生活线没能启动：life\.json is not valid JSON/); assert.match(shown, /1 条/); assert.doesNotMatch(shown, /生活线未开启/);
  assert.doesNotMatch(shown, /工作区权限/, 'old snapshots omit the workspace permission card');
  const preset = overviewText({ ...degraded, compactionPreset: null, turnPrompt: '' });
  assert.match(preset, /会话预设.*每轮开头提示/, 'the editor is available without a compaction override');
  const permissions = overviewText({ ...degraded, workspace: { defaultPermission: 'custom-read-only', options: [{ value: 'custom-read-only', name: '我的只读权限' }] } });
  assert.match(permissions, /工作区权限/); assert.match(permissions, /我的只读权限/);
  assert.doesNotThrow(() => text(react.createElement(tested.View, { snap: { worldId: 'fish', timeZone: 'UTC', life: null }, error: null, tick: 0, refresh: () => {} })), 'missing sections never crash the view');
  const fresh = text(react.createElement(tested.View, { snap: { ...degraded, health: [], running: false, name: 'TA' }, error: null, tick: 0, refresh: () => {} }));
  assert.match(fresh, /我的世界/); assert.match(fresh, /我还没有住进来/); assert.match(fresh, /开始/);
  const running = text(react.createElement(tested.View, { snap: { ...degraded, health: [], running: true, name: '小鱼', life: { homeSessionId: 'session-abcdef12', status: 'idle', alarm: { at: '2026-10-23T01:00:00.000Z', source: 'plan', note: '看书' }, recentWakes: [] } }, error: null, tick: 0, refresh: () => {} }));
  assert.match(running, /小鱼的世界/); assert.match(running, /运行中/); assert.match(running, /停止/); assert.match(running, /看书/); assert.doesNotMatch(running, /还没有住进来/);
  const pendingScope = overviewText({ ...degraded, memory: { ...degraded.memory, archiveScope: 'home', selectedArchiveScope: 'workspace', restartRequired: true } });
  assert.match(pendingScope, /当前归档：仅家会话/);
  assert.match(pendingScope, /家所在工作区/);
  assert.match(pendingScope, /请重启 DSH/);
  assert.doesNotMatch(pendingScope, /所有会话/);
  for (const persona of [{ 名字: '小鱼', 我是谁: '一条鱼。', 性格: '嘴硬', 说话方式: '', 愿景: '自由', 补充: '别复述' }, { 名字: '', 我是谁: '', 性格: '', 说话方式: '短句', 愿景: '', 补充: '' }]) {
    assert.equal(tested.renderPersona(persona), renderPersona(persona), 'the console previews exactly what she reads');
  }
  const storedPersona = { 我是谁: '一条鱼。' };
  const editorReact = { ...react, useState: (value: unknown) => react.useState(value === null ? storedPersona : value) };
  const editor = (loaded!.factory(() => editorReact) as unknown as { __test(id: string): { PersonaEditor: unknown } }).__test('fish').PersonaEditor;
  const personaPanel = text(react.createElement(editor, {}));
  assert.match(personaPanel, /我是谁/);
  assert.match(personaPanel, /一条鱼。/);
  assert.doesNotMatch(personaPanel, /她是谁/);
  // QQ 卡展示原生通道状态及控制项。
  const native = { connected: true, url: 'ws://127.0.0.1:3003', conversations: 2, sent: 3, failed: 0, blocked: 2, autoReply: true, lastError: null };
  const card = text(react.createElement(tested.Qq, { native }));
  assert.match(card, /我连着 ws:\/\/127\.0\.0\.1:3003/);
  assert.match(card, /收 2 个会话 · 发 3 条 · 挡下 2 · 会自己回/);
  assert.doesNotMatch(card, /SnowLuma/, 'SnowLuma 专用面板与拉起按钮已移除');
  assert.doesNotMatch(card, /QQ Bridge/, '那扇门跟着桥一起没了，界面上别再留一个点了就出错的按钮');
  assert.doesNotMatch(card, /巡检|桥在跑|拉起桥|停桥/, '桥的那几行不该再出现');
  const muted = text(react.createElement(tested.Qq, { native: { ...native, autoReply: false, blocked: 0 } }));
  assert.match(muted, /只看不回/);
  assert.doesNotMatch(muted, /挡下/, '没被挡过就别写这个数');
  const offline = text(react.createElement(tested.Qq, { native: { ...native, connected: false, lastError: 'WS 错误：Unexpected server response: 401' } }));
  assert.match(offline, /我的通道没连上/);
  assert.match(offline, /401/);
  const nothing = text(react.createElement(tested.Qq, { native: null }));
  assert.match(nothing, /我的通道没开/);
  assert.doesNotMatch(nothing, /收 0 个会话/, '没开的时候不该画一行零');
});

test('the diary card replaces each date page and still opens an older entry by date', async () => {
  type Element = { type: unknown; props: { disabled?: boolean; onClick?: () => void } | null; children: unknown[] };
  const slots: unknown[] = [], effects: (() => void)[] = [], requests: string[] = [];
  let at = 0, empty = false;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const index = at++;
      if (!(index in slots)) slots[index] = init;
      return [slots[index], (value: unknown) => { slots[index] = value; }];
    },
    useRef(current: unknown) { const index = at++; return slots[index] ??= { current }; },
    useEffect(effect: () => void, deps: unknown[]) {
      const index = at++, previous = slots[index] as unknown[] | undefined;
      if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) effects.push(effect);
      slots[index] = deps;
    },
  };
  let loaded: { factory: (require: () => unknown) => { __test(id: string): { Diary(props: { tick: number }): unknown } } } | undefined;
  const latest = '2026-11-15', oldest = '2026-11-01';
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string) => {
      const path = url.split('/console/')[1]!;
      requests.push(path);
      const body = {
        'diary-dates': empty ? { dates: [], nextCursor: null } : { dates: [latest], nextCursor: latest },
        [`diary-dates?before=${latest}`]: { dates: [oldest], nextCursor: null },
        [`diary?date=${oldest}`]: { date: oldest, text: '较早的日记正文' },
      }[path];
      assert.ok(body, path);
      return { ok: true, json: async () => body };
    },
  });
  const { Diary } = loaded!.factory(() => react).__test('fish');
  const nodes = (node: unknown): Element[] => {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node || typeof node !== 'object') return [];
    const el = node as Element;
    return [el, ...el.children.flatMap(nodes)];
  };
  const render = () => { at = 0; return nodes(Diary({ tick: 0 })); };
  const button = (label: string) => render().find(el => el.type === 'button' && el.children[0] === label);
  const flush = async () => { for (const effect of effects.splice(0)) effect(); await new Promise(resolve => setImmediate(resolve)); };

  assert.ok(render().some(el => el.children.includes('读取中…')));
  await flush();
  assert.ok(button(latest));
  button('下一页')!.props!.onClick!();
  render(); await flush();
  assert.equal(button(latest), undefined);
  assert.equal(button('下一页')?.props?.disabled, true);
  button(oldest)!.props!.onClick!();
  await flush();
  assert.ok(render().some(el => el.type === 'pre' && el.children[0] === '较早的日记正文'));
  button('上一页')!.props!.onClick!();
  render(); await flush();
  assert.ok(button(latest));
  assert.deepEqual(requests, ['diary-dates', `diary-dates?before=${latest}`, `diary?date=${oldest}`, 'diary-dates']);
  empty = true; slots.length = 0;
  render(); await flush();
  assert.ok(render().some(el => el.children.includes('还没有日记')));
});

test('the activity table pages ten rows at a time, holds its page on refresh and resets on a filter change', async () => {
  type Element = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  type Row = { callId: string; time: string; tool: string; summary: string; status: string };
  const slots: unknown[] = [], effects: (() => void)[] = [], requests: string[] = [];
  let at = 0, rows: Row[] = [], fail = false;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const index = at++;
      if (!(index in slots)) slots[index] = init;
      return [slots[index], (value: unknown) => { slots[index] = typeof value === 'function' ? (value as (current: unknown) => unknown)(slots[index]) : value; }];
    },
    useRef(current: unknown) { const index = at++; return slots[index] ??= { current }; },
    useEffect(effect: () => void, deps: unknown[]) {
      const index = at++, previous = slots[index] as unknown[] | undefined;
      if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) effects.push(effect);
      slots[index] = deps;
    },
  };
  let loaded: { factory: (require: () => unknown) => { __test(id: string): { Activity(props: { days: string[]; zone: string; tick: number }): unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string) => {
      requests.push(url.split('/console/')[1]!);
      return fail ? { ok: false, status: 500, json: async () => ({ error: '读取坏了' }) } : { ok: true, json: async () => rows };
    },
  });
  const { Activity } = loaded!.factory(() => react).__test('fish');
  const makeRows = (count: number) => Array.from({ length: count }, (_, i) => ({ callId: `c${i}`, time: '2026-12-09T10:00:00Z', tool: `tool-${i}`, summary: `摘要 ${i}`, status: 'ok' }));
  const days = ['2026-12-09', '2026-12-08'];
  const nodes = (node: unknown): Element[] => {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node || typeof node !== 'object') return [];
    const el = node as Element;
    return [el, ...el.children.flatMap(nodes)];
  };
  const render = (tick = 0) => { at = 0; return nodes(Activity({ days, zone: 'UTC', tick })); };
  const button = (label: string) => render().find(el => el.type === 'button' && el.children[0] === label);
  const click = (label: string) => (button(label)!.props!.onClick as () => void)();
  const flush = async () => { for (const effect of effects.splice(0)) effect(); await new Promise(resolve => setImmediate(resolve)); };
  const trs = (tree: Element[]) => tree.filter(el => el.type === 'tr');
  const summaryCells = (tree: Element[]) => tree.filter(el => el.type === 'td' && typeof el.props?.title === 'string').map(el => el.props!.title);
  const pageLine = (tree: Element[]) => String(tree.find(el => el.type === 'span' && String(el.children[0] ?? '').startsWith('共 '))?.children[0] ?? '');

  rows = makeRows(25);
  render(); await flush();
  let tree = render();
  assert.equal(trs(tree).length, 10, 'one page is ten rows');
  assert.match(pageLine(tree), /共 25 条 · 第 1 \/ 3 页/);
  assert.deepEqual(summaryCells(tree), rows.slice(0, 10).map(row => row.summary), 'newest first, as the route returns them');
  assert.equal(button('上一页')!.props!.disabled, true, 'the first page has no previous page');
  assert.equal(button('下一页')!.props!.disabled, false);

  click('下一页');
  tree = render();
  assert.equal(trs(tree).length, 10);
  assert.deepEqual(summaryCells(tree), rows.slice(10, 20).map(row => row.summary), 'the next page replaces the table, never appends');
  assert.match(pageLine(tree), /第 2 \/ 3 页/);
  click('下一页');
  tree = render();
  assert.equal(trs(tree).length, 5, 'a last page shorter than ten still shows what is left');
  assert.deepEqual(summaryCells(tree), rows.slice(20).map(row => row.summary));
  assert.match(pageLine(tree), /第 3 \/ 3 页/);
  assert.equal(button('下一页')!.props!.disabled, true, 'the last page has no next page');

  render(1); await flush();
  tree = render(1);
  assert.match(pageLine(tree), /第 3 \/ 3 页/, 'an automatic refresh keeps the page being read');

  rows = makeRows(15);
  render(2); await flush();
  tree = render(2);
  assert.equal(trs(tree).length, 5);
  assert.match(pageLine(tree), /共 15 条 · 第 2 \/ 2 页/, 'when the page falls past the data, it lands on the last valid page');

  (tree.find(el => el.type === 'select')!.props!.onChange as (e: unknown) => void)({ target: { value: '2026-12-08' } });
  render(2); await flush();
  tree = render(2);
  assert.match(pageLine(tree), /第 1 \/ 2 页/, 'a new day starts at the first page');
  assert.match(requests.at(-1)!, /activity\?day=2026-12-08/);

  click('下一页');
  tree = render(2);
  assert.match(pageLine(tree), /第 2 \/ 2 页/);
  (tree.find(el => el.type === 'input')!.props!.onChange as (e: unknown) => void)({ target: { checked: true } });
  render(2); await flush();
  tree = render(2);
  assert.match(pageLine(tree), /第 1 \/ 2 页/, 'the outside-only filter starts at the first page');
  assert.match(requests.at(-1)!, /activity\?day=2026-12-08&outside=1/);

  rows = [];
  render(3); await flush();
  tree = render(3);
  assert.equal(trs(tree).length, 0);
  assert.match(pageLine(tree), /共 0 条 · 第 1 \/ 1 页/);
  assert.equal(button('上一页')!.props!.disabled, true);
  assert.equal(button('下一页')!.props!.disabled, true);

  fail = true;
  render(4); await flush();
  tree = render(4);
  assert.ok(tree.some(el => String(el.children[0] ?? '').includes('读取失败：读取坏了')));
  assert.match(pageLine(tree), /共 0 条 · 第 1 \/ 1 页/);
});

test('WeChat and QQ controls open on separate pages and stay out of the overview', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const index = at++;
      if (!(index in states)) states[index] = init;
      return [states[index], (value: unknown) => { states[index] = value; }];
    },
    useEffect() {}, useRef: (current: unknown) => ({ current }),
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => Record<string, any> } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), { window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } } });
  const ui = loaded!.factory(() => react).__test('fish');
  const nodes = (node: unknown): El[] => {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node || typeof node !== 'object') return [];
    const element = node as El;
    return [element, ...element.children.flatMap(nodes)];
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);
  const snap = { running: true, worldId: 'test', timeZone: 'UTC', now: '2026-10-29T00:00:00Z', life: null, memory: {}, health: [], wechat: { accountId: 'bot' }, native: { connected: true } };
  const refresh = () => {};
  const render = () => { at = 0; return nodes(ui.View({ snap, refresh })); };
  // 三级导航：渠道页签收在「连接」一级组里，先点大标签再点二级项。
  const open = (label: string) => {
    let page = render();
    if (!page.some(node => node.type === 'button' && text(node) === label)) {
      const group = page.find(node => node.type === 'button' && String(node.props?.className ?? '').includes('dw-bigtag') && text(node).includes('连接'));
      assert.ok(group, 'missing 连接 group');
      group.props!.onClick();
      page = render();
    }
    const button = page.find(node => node.type === 'button' && text(node) === label);
    assert.ok(button, `missing ${label} page`);
    button.props!.onClick();
    return render();
  };
  const overview = nodes(ui.Overview({ snap, refresh }));
  assert.ok(!overview.some(node => node.type === ui.Wechat || node.type === ui.Qq));
  // A first install: nothing allowed in the config and no browser found (a Mac); the switches are still there to say so.
  const nothing = { available: false, enabled: false, running: false };
  const fresh = nodes(ui.Overview({ snap: { ...snap, modules: { wechat: nothing, qq: nothing, computer: { ...nothing, reason: '这台电脑上找不到 Edge 或 Chrome' }, desktop: { ...nothing, reason: '我用电脑目前只支持 Windows。' }, cottage: nothing, foreground: nothing } }, refresh }));
  assert.ok(fresh.some(node => node.type === ui.Modules), 'the 接入 card is shown with nothing configured');
  const wechat = open('微信').find(node => node.type === ui.Wechat);
  assert.ok(wechat);
  assert.equal(wechat.props!.wechat, snap.wechat);
  assert.equal(wechat.props!.zone, snap.timeZone);
  assert.equal(wechat.props!.onSaved, refresh);
  const qq = open('QQ').find(node => node.type === ui.Qq);
  assert.ok(qq);
  assert.equal(qq.props!.native, snap.native);
  assert.equal('Panel' in ui, false);
  const stopped = { ...snap, running: false, wechat: null, native: null };
  at = 0;
  states[0] = 'wechat'; states[1] = 'wechat';
  assert.match(text(ui.View({ snap: stopped, refresh })), /微信.*未开启/);
  at = 0;
  states[0] = 'qq'; states[1] = 'qq';
  assert.match(text(ui.View({ snap: stopped, refresh })), /QQ.*未开启/);
  const inbox = { available: true, enabled: false, running: false, mode: 'blocklist', ignore: ['conhost'], allow: [], custom: false, told: [] };
  const modules = { wechat: nothing, qq: nothing, computer: nothing, desktop: nothing, inbox, cottage: nothing, foreground: nothing };
  at = 0;
  states[0] = 'computer'; states[1] = 'computer';
  const page = nodes(ui.View({ snap: { ...stopped, modules }, refresh }));
  assert.ok(page.some(node => node.type === 'button' && text(node).includes('我的电脑')), 'the tab is named for the whole computer');
  assert.ok(!page.some(node => node.type === ui.Inbox), 'the computer page does not render the inbox');
  at = 0;
  states[0] = 'inbox'; states[1] = 'inbox';
  const card = nodes(ui.View({ snap: { ...stopped, modules }, refresh })).find(node => node.type === ui.Inbox);
  assert.ok(card, 'the inbox settings have their own page even when the desktop is unavailable');
  assert.deepEqual([card.props!.inbox, card.props!.onSaved], [inbox, refresh]);
});

test('workspace permissions render host options, preserve dirty drafts on polls and save the selected value with errors shown', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [], effectDeps: unknown[][] = [];
  let at = 0, effectAt = 0, changed = false;
  let pending: (() => void)[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const index = at++;
      if (!(index in states)) states[index] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [states[index], (value: unknown) => {
        const next = typeof value === 'function' ? (value as (old: unknown) => unknown)(states[index]) : value;
        if (!Object.is(next, states[index])) { states[index] = next; changed = true; }
      }];
    },
    useEffect(effect: () => void, deps: unknown[]) {
      const index = effectAt++, previous = effectDeps[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) { effectDeps[index] = deps; pending.push(effect); }
    },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { WorkspacePermission: (props: unknown) => unknown } } } | undefined;
  const requests: { url: string; options: any }[] = [];
  let error: string | undefined, refreshed = 0;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    fetch: async (url: string, options: unknown) => { requests.push({ url, options }); return { ok: !error, status: error ? 400 : 200, json: async () => error ? { error } : { ok: true } }; },
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  const component = loaded!.factory(() => react).__test('fish').WorkspacePermission;
  assert.equal(typeof component, 'function');
  const options = [{ value: 'custom-read-only', name: '我的只读', description: '可读取工作区' }, { value: 'workspace-write', name: '工作区写入' }, { value: 'danger-full-access', name: '全部权限' }];
  let workspace: { defaultPermission: string; options: typeof options } | null = { defaultPermission: 'custom-read-only', options };
  const expand = (value: unknown): El[] => {
    if (value == null || typeof value !== 'object') return [];
    if (Array.isArray(value)) return value.flatMap(expand);
    const el = value as El;
    if (typeof el.type === 'function') return expand(el.type({ ...el.props, children: el.children }));
    return [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => {
    if (value == null || typeof value === 'boolean') return '';
    if (Array.isArray(value)) return value.map(text).join('');
    if (typeof value !== 'object') return String(value);
    return text((value as El).children);
  };
  let tree: El[] = [];
  const render = () => {
    do {
      changed = false; at = 0; effectAt = 0; pending = [];
      tree = expand(component({ workspace, onSaved: () => { refreshed++; } }));
      for (const effect of pending) effect();
    } while (changed);
    return tree;
  };
  const select = () => tree.find(el => el.type === 'select')!;
  const button = () => tree.find(el => el.type === 'button')!;
  render();
  assert.match(text(tree), /仅用于此工作区新建的会话；已有会话保留各自的权限。/);
  assert.equal(select().props!['aria-label'], '新建会话默认权限');
  assert.equal(select().props!.value, 'custom-read-only');
  assert.deepEqual(tree.filter(el => el.type === 'option').map(el => [el.props!.value, text(el)]), [['custom-read-only', '我的只读'], ['workspace-write', '工作区写入'], ['danger-full-access', '全部权限']]);
  assert.match(text(tree), /可读取工作区/);
  workspace = { ...workspace!, defaultPermission: 'danger-full-access' }; render();
  assert.equal(select().props!.value, 'danger-full-access', 'a clean draft follows updated snapshot props');
  select().props!.onChange({ target: { value: 'workspace-write' } }); render();
  workspace = { ...workspace, defaultPermission: 'custom-read-only' }; render();
  assert.equal(select().props!.value, 'workspace-write', 'polls do not overwrite an unsaved selection');
  button().props!.onClick(); await new Promise(setImmediate); render();
  assert.equal(requests.length, 1); assert.equal(requests[0].url, '/dsh-world/worlds/fish/console/workspace-permission');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers['x-dsh-world'], '1');
  assert.equal(requests[0].options.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[0].options.body), { permission: 'workspace-write' });
  assert.equal(refreshed, 1); assert.match(text(tree), /已保存/); assert.doesNotMatch(text(tree), /重启/);
  workspace = { ...workspace, defaultPermission: 'workspace-write' }; render();
  select().props!.onChange({ target: { value: 'custom-read-only' } }); render();
  error = '未知工作区权限：custom-read-only';
  button().props!.onClick(); await new Promise(setImmediate); render();
  assert.match(text(tree), /保存失败：未知工作区权限：custom-read-only/);
  assert.equal(refreshed, 1); assert.equal(select().props!.value, 'custom-read-only');
  workspace = null; render(); assert.deepEqual(tree, []);
});

test('home apply submits only the explicit action and shows backend progress and failures', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0, refreshed = 0, error = '';
  const requests: { url: string; options: any }[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { HomeApply: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string, options: unknown) => { requests.push({ url, options }); return { ok: !error, status: error ? 400 : 200, json: async () => error ? { error } : { ok: true } }; },
  });
  const component = loaded!.factory(() => react).__test('fish').HomeApply;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  let snap = { running: true, life: {}, homeApply: { status: 'idle', message: '' }, homeCompaction: 'host' };
  let tree: El[] = [];
  const render = () => { at = 0; tree = expand(component({ snap, refresh: () => { refreshed++; } })); };
  const button = (label = '仅应用已保存设置') => tree.find(el => el.type === 'button' && text(el) === label)!;
  render(); assert.equal(requests.length, 0); assert.equal(button().props!.disabled, false);
  assert.match(text(tree), /应用设置会在下轮刷新提示词和近期记忆/);
  assert.match(text(tree), /当前压缩引擎：由预设或宿主提供/);
  button().props!.onClick(); render(); assert.equal(button().props!.disabled, true);
  await new Promise(setImmediate); render();
  assert.equal(refreshed, 1); assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/dsh-world/worlds/fish/console/apply-home'); assert.equal(requests[0].options.headers['x-dsh-world'], '1');
  assert.deepEqual(JSON.parse(requests[0].options.body), {}, 'the action does not save drafts');
  button('压缩家会话').props!.onClick();
  await new Promise(setImmediate); render();
  assert.equal(requests[1].url, '/dsh-world/worlds/fish/console/compact-home');
  assert.equal(refreshed, 2);
  for (const status of ['waiting', 'compacting']) {
    snap = { ...snap, homeApply: { status, message: '' } }; render();
    assert.equal(button().props!.disabled, true);
    assert.equal(button('压缩家会话').props!.disabled, true);
  }
  snap = { ...snap, homeApply: { status: 'failed', message: '压缩家会话失败：summary unavailable' } }; render();
  assert.equal(button().props!.disabled, false); assert.match(text(tree), /summary unavailable/);
  error = '未加载压缩服务'; button('压缩家会话').props!.onClick(); await new Promise(setImmediate); render();
  assert.match(text(tree), /未加载压缩服务/); assert.equal(refreshed, 2);
  snap = { ...snap, running: false }; render(); assert.equal(button().props!.disabled, true);
});

test('the compact-after-review switch saves at once, says what it does and shows a refusal', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0, refreshed = 0, error = '';
  const requests: { url: string; options: any }[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { CompactAfterReview: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string, options: unknown) => { requests.push({ url, options }); return { ok: !error, status: error ? 400 : 200, json: async () => error ? { error } : { ok: true } }; },
  });
  const component = loaded!.factory(() => react).__test('fish').CompactAfterReview;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  let on = false, tree: El[] = [];
  const render = () => { at = 0; tree = expand(component({ on, onSaved: () => { refreshed++; } })); };
  const box = () => tree.find(el => el.type === 'input')!;
  render();
  assert.equal(box().props!.checked, false); assert.match(text(tree), /自动压缩一次家会话，换上我刚改写的「我」文件/); assert.match(text(tree), /已关闭/);
  box().props!.onChange({ target: { checked: true } }); render(); assert.equal(box().props!.disabled, true, 'busy while saving');
  await new Promise(setImmediate); render();
  assert.equal(requests.length, 1); assert.equal(requests[0].url, '/dsh-world/worlds/fish/console/compact-after-review');
  assert.equal(requests[0].options.method, 'POST'); assert.equal(requests[0].options.headers['x-dsh-world'], '1');
  assert.deepEqual(JSON.parse(requests[0].options.body), { on: true });
  assert.equal(refreshed, 1); assert.match(text(tree), /已开启/);
  on = true; render(); assert.equal(box().props!.checked, true);
  error = '保存失败'; box().props!.onChange({ target: { checked: false } }); await new Promise(setImmediate); render();
  assert.match(text(tree), /保存失败/); assert.equal(refreshed, 1);
});

test('the schedule card saves the review and morning times, refuses a bad one and empties back to the defaults', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0, refreshed = 0;
  const requests: { url: string; options: any }[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { Schedule: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string, options: unknown) => { requests.push({ url, options }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  });
  const component = loaded!.factory(() => react).__test('fish').Schedule;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  const schedule = { review: '23:00', wake: '08:00', defaults: { review: '23:00', wake: '08:00' } };
  let tree: El[] = [];
  const render = () => { at = 0; tree = expand(component({ schedule, onSaved: () => { refreshed++; } })); };
  const input = (label: string) => tree.find(el => el.type === 'input' && el.props!['aria-label'] === label)!;
  const save = async () => { tree.find(el => el.type === 'button')!.props!.onClick(); await new Promise(setImmediate); render(); };
  render();
  assert.equal(input('每日回顾时间').props!.value, '23:00'); assert.equal(input('早上醒来时间').props!.value, '08:00');
  assert.match(text(tree), /回顾 23:00，早上 08:00/);
  input('每日回顾时间').props!.onChange({ target: { value: '00:30' } }); input('早上醒来时间').props!.onChange({ target: { value: '7:00' } }); render();
  await save();
  assert.equal(requests.length, 0); assert.match(text(tree), /HH:MM/);
  input('早上醒来时间').props!.onChange({ target: { value: '07:00' } }); render();
  await save();
  assert.equal(requests.at(-1)!.url, '/dsh-world/worlds/fish/console/schedule');
  assert.deepEqual(JSON.parse(requests.at(-1)!.options.body), { review: '00:30', wake: '07:00' });
  assert.equal(refreshed, 1); assert.match(text(tree), /已保存/);
  input('每日回顾时间').props!.onChange({ target: { value: '' } }); render();
  await save();
  assert.deepEqual(JSON.parse(requests.at(-1)!.options.body), { review: null, wake: '07:00' });
  assert.equal(input('每日回顾时间').props!.value, '23:00', 'empty goes back to the default and shows it');
  // `life: false` in the config: the card is still there, with nothing to press and what to change to get it.
  states.length = 0; at = 0;
  tree = expand(component({ schedule: { ...schedule, life: false } }));
  assert.deepEqual([input('每日回顾时间').props!.disabled, input('早上醒来时间').props!.disabled, tree.find(el => el.type === 'button')!.props!.disabled], [true, true, true]);
  assert.match(text(tree), /配置里写了 life: false[^]*重启 DSH 后这里就能改/);
});

test('the memory card saves independent block limits and cold-session hours', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0, refreshed = 0;
  const requests: { url: string; options: any }[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { Memory: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string, options: unknown) => { requests.push({ url, options }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  });
  const component = loaded!.factory(() => react).__test('fish').Memory;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  const mem = { turns: 3, windowTurns: 100, chatChars: 1200, catalogChars: 300, notesChars: 500, block: { limits: { notes: 50, turns: 50 }, maxNotes: 80, custom: false }, notes: { file: 'room/note.md', inBlock: 4 }, coldHours: 24, archiveScope: 'workspace', selectedArchiveScope: 'workspace', approxTokens: 10, records: 3, sessions: 1 };
  let tree: El[] = [];
  const render = () => { at = 0; tree = expand(component({ mem, onSaved: () => { refreshed++; } })); };
  const label = '久未开口后重新读取（小时）';
  const input = () => tree.find(el => el.type === 'input' && el.props!['aria-label'] === label)!;
  const save = async () => { const inputs = tree.filter(el => el.type === 'input' || el.type === 'button'); inputs[inputs.indexOf(input()) + 1]!.props!.onClick(); await new Promise(setImmediate); render(); };
  render();
  assert.equal(input().props!.value, '24');
  assert.match(text(tree), /隔这么久再开口，就重新读一遍记忆块/);
  input().props!.onChange({ target: { value: '0' } }); render();
  await save();
  assert.equal(requests.length, 0); assert.match(text(tree), /1 到 720/);
  input().props!.onChange({ target: { value: '12' } }); render();
  await save();
  assert.equal(requests.at(-1)!.url, '/dsh-world/worlds/fish/console/memory');
  assert.deepEqual(JSON.parse(requests.at(-1)!.options.body), { coldHours: 12 }, 'only the hours are sent, the turns stay as they are');
  assert.equal(refreshed, 1); assert.match(text(tree), /已保存/);
  input().props!.onChange({ target: { value: '' } }); render();
  await save();
  assert.deepEqual(JSON.parse(requests.at(-1)!.options.body), { coldHours: null });
  assert.equal(input().props!.value, '24', 'empty goes back to the default and shows it');
  const setting = (label: string) => tree.find(el => el.type === 'input' && el.props!['aria-label'] === label)!;
  assert.equal(setting('笔记条数')?.props!.value, '50');
  assert.equal(setting('原文条数')?.props!.value, '50');
  assert.deepEqual(tree.find(el => el.props?.className === 'dw-block-limits')!.children.flatMap(expand).filter(el => el.type === 'input').map(el => el.props!['aria-label']), ['笔记条数', '原文条数']);
  assert.match(text(tree), /聊天 1200 字 · 目录 300 字 · 笔记 500 字/);
  setting('笔记条数').props!.onChange({ target: { value: '0' } }); render();
  setting('原文条数').props!.onChange({ target: { value: '15' } }); render();
  tree.find(el => el.type === 'button' && text(el.children) === '保存记忆块')!.props!.onClick();
  await new Promise(setImmediate);
  assert.equal(requests.at(-1)!.url, '/dsh-world/worlds/fish/console/memory-block');
  assert.deepEqual(JSON.parse(requests.at(-1)!.options.body), { limits: { notes: 0, turns: 15 } });
  render();
  tree.find(el => el.type === 'button' && text(el.children) === '恢复默认')!.props!.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(requests.at(-1)!.options.body), { limits: null });
});
test('album shows metadata first, loads one selected image and paginates with the backend shape', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: any[] = [], effects: { deps: unknown[] }[] = []; let at = 0, effectAt = 0;
  const calls: string[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
    useEffect(effect: () => unknown, deps: unknown[]) { const index = effectAt++; if (!effects[index] || deps.some((value, i) => value !== effects[index].deps[i])) { effects[index] = { deps }; effect(); } },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { PhotoAlbum: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string) => { calls.push(url); return { ok: true, json: async () => ({ photos: [{ id: 'photo-1', description: '窗边', width: 2, height: 2, savedAt: '2026-10-29T00:00:00Z', tags: ['家'] }], total: 13, hasMore: true }) }; },
  });
  const component = loaded!.factory(() => react).__test('fish').PhotoAlbum;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  let tree: El[] = [];
  const render = () => { at = 0; effectAt = 0; tree = expand(component({ zone: 'UTC', tick: 0 })); };
  render(); await new Promise(setImmediate); render();
  assert.match(calls[0], /photos\?limit=12&offset=0/); assert.match(text(tree), /窗边/);
  assert.equal(tree.some(el => el.type === 'img'), false);
  tree.find(el => el.type === 'button' && text(el) === '查看照片')!.props!.onClick(); render();
  assert.equal(tree.find(el => el.type === 'img')!.props!.src, '/dsh-world/worlds/fish/console/photo?id=photo-1');
  tree.find(el => el.type === 'button' && text(el) === '下一页')!.props!.onClick(); render();
  assert.match(calls.at(-1)!, /offset=12/); assert.equal(tree.some(el => el.type === 'img'), false);
  at = 0; effectAt = 0;
  const disabledTree = expand(component({ zone: 'UTC', tick: 0, enabled: false }));
  assert.match(text(disabledTree), /photos\.enabled: false/);
  assert.match(text(disabledTree), /以下为只读记录/);
});

test('today\'s spend lists three conversations a page, newest first', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = []; let at = 0;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { Budget: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), { window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } } });
  const component = loaded!.factory(() => react).__test('fish').Budget;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  const turns = Array.from({ length: 8 }, (_, n) => ({ at: `2026-11-18T0${n}:00:00Z`, trigger: `第${n + 1}次`, steps: 1, yuan: 0.1, hit: 0, miss: 0, out: 0, tools: {}, ended: true }));
  let tree: El[] = [];
  const render = (list = turns) => { at = 0; tree = expand(component({ zone: 'UTC', budget: { daily: null, today: { yuan: 0.8, turns: list } } })); };
  const shown = () => tree.filter(el => el.props?.className === 'dw-turn-what').map(text);
  const button = (label: string) => tree.find(el => el.type === 'button' && text(el) === label)!;
  render();
  assert.deepEqual(shown(), ['第8次', '第7次', '第6次']);
  assert.match(text(tree), /最近 8 次对话[^]*第 1 \/ 3 页/);
  assert.equal(button('上一页').props!.disabled, true);
  button('下一页').props!.onClick(); render(); button('下一页').props!.onClick(); render();
  assert.deepEqual(shown(), ['第2次', '第1次']);
  assert.equal(button('下一页').props!.disabled, true);
  render(turns.slice(0, 2));
  assert.deepEqual(shown(), ['第2次', '第1次'], 'a shorter list (a new day) stays on a page that exists');
  assert.equal(tree.some(el => el.type === 'button' && text(el) === '下一页'), false, 'one page needs no pager');
});

test('the module switches say what is on and what is off', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { Modules: unknown } } } | undefined;
  const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), useState: (value: unknown) => [value, () => {}], useEffect: () => {}, useRef: (current: unknown) => ({ current }) };
  runInNewContext(source, { fetch: () => Promise.reject(new Error('no fetch')), window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } } });
  const { Modules } = loaded!.factory(() => react).__test('fish');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const render = (modules: unknown, running = true) => text(react.createElement(Modules, { modules, running }));
  const on = render({ wechat: { available: true, enabled: true, running: true }, qq: { available: true, enabled: true, running: true } });
  // Nothing to write in the config: her browser is the console's switch alone, independent of her use of the computer.
  assert.match(render({ wechat: { available: true, enabled: true, running: true }, qq: { available: false, enabled: true, running: false }, computer: { available: true, enabled: false, running: false } }), /我的浏览器 · 已关闭开启我还没有自己的浏览器。开启后下一步就能用。/);
  assert.match(render({ wechat: { available: false, enabled: false, running: false }, qq: { available: false, enabled: false, running: false }, computer: { available: true, enabled: true, running: true } }), /我的浏览器 · 运行中/);
  const elsewhere = render({ wechat: { available: false, enabled: false, running: false }, qq: { available: false, enabled: false, running: false }, computer: { available: true, enabled: true, running: true }, desktop: { available: false, reason: '我用电脑目前只支持 Windows。', enabled: false, running: false } });
  assert.match(elsewhere, /我用电脑 · 这台电脑用不了我用电脑目前只支持 Windows。/, 'not Windows: listed, and why it cannot be used');
  const noBrowser = render({ wechat: { available: false, enabled: false, running: false }, qq: { available: false, enabled: false, running: false }, computer: { available: false, reason: '这台电脑上找不到 Edge 或 Chrome，我的浏览器要用其中一个。', enabled: false, running: false } });
  assert.match(noBrowser, /我的浏览器 · 这台电脑用不了开启这台电脑上找不到 Edge 或 Chrome，我的浏览器要用其中一个。/, 'no browser on this machine: said, not offered as a config line');
  assert.doesNotMatch(elsewhere, /关闭后台前台/);
  const desktop = (d: object, f: object = { available: false, enabled: false, running: false }) => render({ wechat: { available: false, enabled: false, running: false }, qq: { available: false, enabled: false, running: false }, computer: { available: true, enabled: true, running: true }, desktop: d, foreground: f });
  // One row for her use of the computer: Windows offers off / official / foreground (no old background mode).
  assert.match(desktop({ available: true, enabled: false, running: false }), /我用电脑 · 已关闭关闭官方前台我用不了你的电脑。/);
  assert.match(desktop({ available: true, enabled: true, running: false }), /我用电脑 · 等待官方「电脑使用」或切到前台关闭官方前台/);
  assert.match(desktop({ available: true, enabled: true, running: true, official: 'ready', backend: 'official' }), /我用电脑 · 官方电脑使用（增强）关闭官方前台当前由 DSH 官方「电脑使用」接管/);
  assert.match(desktop({ available: true, enabled: true, running: true, backend: 'foreground' }, { available: true, enabled: true, running: true }), /我用电脑 · 前台模式[^]*前台模式下，我看整个屏幕[^]*确认一次管理员权限/);
  assert.doesNotMatch(desktop({ available: true, enabled: true, running: true, backend: 'foreground' }, { available: true, enabled: true, running: true }), /前台模式 · /, 'no second row for it');
  assert.match(on, /微信 · 运行中/); assert.match(on, /wechat_send/); assert.match(on, /QQ · 运行中/);
  assert.match(render({ wechat: { available: false, enabled: false, running: false }, qq: { available: false, enabled: false, running: false }, cottage: { available: false, enabled: false, running: false } }), /我住进小屋 · 未安装开启小屋还没装：先在顶部「小屋」标签里安装/, 'the cottage row is listed before the room is installed');
  const off = render({ wechat: { available: true, enabled: false, running: false }, qq: { available: true, enabled: false, running: false } });
  assert.match(off, /微信 · 已关闭/); assert.match(off, /QQ · 已关闭/); assert.match(off, /工具未注册/);
  assert.match(render({ wechat: { available: true, enabled: true, running: false }, qq: { available: true, enabled: true, running: false } }, false), /已开启，世界启动后生效/);
});

test('her browser card lists what she learned by category, with her note and each last run', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { Computer: unknown } } } | undefined;
  const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), useState: (value: unknown) => [value, () => {}], useEffect: () => {}, useRef: (current: unknown) => ({ current }) };
  runInNewContext(source, { fetch: () => Promise.reject(new Error('no fetch')), window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } } });
  const { Computer } = loaded!.factory(() => react).__test('fish');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const render = (categories: unknown, desktop: unknown = null) => text(react.createElement(Computer, { zone: 'Asia/Shanghai', computer: { browser: { state: 'stopped', binary: null }, dir: 'D:/w/procedures', categories, desktop } }));
  assert.match(render([]), /我还没学会任何操作/);
  const shown = render([
    { name: 'bilibili', guide: true, operations: [{ name: '看私信', description: '读 B站 私信', onAlarm: true, last: { at: 'x', ok: false, detail: '第 2 步找不到' } }] },
    { name: 'wechat', guide: false, operations: [] },
  ]);
  assert.match(shown, /bilibili · 我写了说明看私信 · 读 B站 私信（闹钟前） · 最近失败：第 2 步找不到/);
  assert.match(shown, /wechat · 还没写说明这一类还没有操作/);
  assert.doesNotMatch(shown, /my_/);
  assert.doesNotMatch(shown, /我用电脑/, 'nothing about the desktop while its switch is off');
  const desktop = render([], { running: true, recent: [{ at: '2026-11-15T12:30:00Z', action: 'click', app: '微信', ok: false }, { at: '2026-11-15T12:29:00Z', action: 'open', app: '微信', ok: true }] });
  assert.match(desktop, /我用电脑 · 驱动运行中20:30 click · 微信 · 没做成20:29 open · 微信/);
});

test('the archive tab builds its query in the configured zone, drops a late answer to an old query and keeps the error code', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type Plugin = { __test: (worldId: string) => Record<string, (...args: never[]) => unknown> };
  let loaded: { factory: (require: (name: string) => unknown) => Plugin } | undefined;
  const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}], useEffect: () => {}, useRef: (current: unknown) => ({ current }) };
  const replies: { resolve: (value: unknown) => void; url: string }[] = [];
  runInNewContext(source, { fetch: (url: string) => new Promise(resolve => { replies.push({ url, resolve: (value: unknown) => resolve(value) }); }), window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } } });
  const t = loaded!.factory(() => react).__test('fish') as unknown as { memoryQuery: (f: object, zone: string, cursor?: string) => string; dayStartIso: (d: string, z: string, plus?: number) => string; latest: () => { next(): number; current(id: number): boolean }; searchMemory: (guard: unknown, path: string, query: string, done: (b: unknown) => void, fail: (e: Error & { code?: string }) => void) => Promise<void>; MemorySearch: unknown };
  assert.equal(t.dayStartIso('2026-10-23', 'Asia/Seoul'), '2026-10-22T15:00:00.000Z');
  assert.equal(t.dayStartIso('2026-10-23', 'America/New_York'), '2026-10-23T04:00:00.000Z', 'daylight time');
  const filters = { query: '潮汐', kinds: ['diary', 'self'], from: '2026-10-23', to: '2026-10-23', sourceId: 'self', turnId: '', linkedTo: '', order: 'oldest' };
  const query = new URLSearchParams(t.memoryQuery(filters, 'Asia/Seoul', 'CUR'));
  assert.deepEqual(Object.fromEntries(query), { query: '潮汐', kinds: 'diary,self', from: '2026-10-22T15:00:00.000Z', to: '2026-10-23T15:00:00.000Z', sourceId: 'self', order: 'oldest', limit: '20', cursor: 'CUR' });
  assert.equal(new URLSearchParams(t.memoryQuery({ query: '', kinds: [], order: 'newest' }, 'UTC')).toString(), 'limit=20');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(t.memoryQuery({ ...filters, role: 'assistant' }, 'Asia/Seoul', 'CUR'))), {
    query: '潮汐', role: 'assistant', from: '2026-10-22T15:00:00.000Z', to: '2026-10-23T15:00:00.000Z', sourceId: 'self', order: 'oldest', limit: '20', cursor: 'CUR',
  });


  const guard = t.latest(); const seen: string[] = [];
  const first = t.searchMemory(guard, 'memory/find', 'query=old', b => seen.push('old:' + JSON.stringify(b)), e => seen.push('old-error:' + e.message));
  const second = t.searchMemory(guard, 'memory/find', 'query=new', b => seen.push('new:' + JSON.stringify(b)), e => seen.push('new-error:' + e.message));
  assert.deepEqual(replies.map(reply => reply.url), ['/dsh-world/worlds/fish/console/memory/find?query=old', '/dsh-world/worlds/fish/console/memory/find?query=new']);
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  replies[1]!.resolve(ok({ items: ['n'] })); await second;
  replies[0]!.resolve(ok({ items: ['o'] })); await first;
  assert.deepEqual(seen, ['new:{"items":["n"]}'], 'the old query answered last and was dropped');
  let failure: (Error & { code?: string }) | undefined;
  const third = t.searchMemory(guard, 'memory/find', 'cursor=x', () => {}, e => { failure = e; });
  replies[2]!.resolve({ ok: false, status: 409, json: async () => ({ error: '资料变了', code: 'cursorExpired' }) }); await third;
  assert.equal(failure?.code, 'cursorExpired'); assert.equal(typeof t.MemorySearch, 'function');
  assert.doesNotThrow(() => (t.MemorySearch as unknown as (props: object) => unknown)({ zone: 'UTC' }));
  const stale = t.searchMemory(guard, 'memory/read', 'ref=a', b => seen.push('read:' + JSON.stringify(b)), () => {});
  guard.next(); // the filters changed while it was in flight
  replies[3]!.resolve(ok({ content: 'x' })); await stale;
  assert.ok(!seen.some(entry => entry.startsWith('read:')));
});

test('the inbox console controls the switch, mode and both lists independently', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0, refreshed = 0, error = '';
  const requests: { url: string; body: unknown }[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = typeof value === 'function' ? (value as (old: unknown) => unknown)(states[index]) : value; }]; },
    useEffect: () => {}, useRef: (current: unknown) => ({ current }),
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { Modules: (props: unknown) => unknown; Inbox: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string, options: { body: string }) => { requests.push({ url, body: JSON.parse(options.body) }); return { ok: !error, status: error ? 400 : 200, json: async () => error ? { error } : { ok: true } }; },
  });
  const { Modules, Inbox } = loaded!.factory(() => react).__test('fish');
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  const off = { available: false, enabled: false, running: false };
  let inbox = { available: true, enabled: true, running: true, mode: 'blocklist', allow: [] as string[], ignore: ['conhost', 'msrdc'], custom: false, told: ['远程桌面', 'MSRDC', 'Microsoft Edge'] }, tree: El[] = [];
  const render = () => { at = 0; tree = expand(Inbox({ inbox, onSaved: () => { refreshed++; } })); };
  const button = (label: string | RegExp) => tree.find(el => el.type === 'button' && (typeof label === 'string' ? text(el) === label : label.test(text(el))))!;
  const settle = async () => { await new Promise(setImmediate); render(); };
  at = 0;
  const switches = text(expand(Modules({ running: true, modules: { wechat: off, qq: off, computer: off, desktop: off, inbox, foreground: off } })));
  assert.match(switches, /我用电脑 · 这台电脑用不了[^]*信箱 · 运行中/);
  assert.doesNotMatch(switches, /信箱不理会这些程序/, 'the 接入 card keeps the switches only');
  render();
  assert.match(text(tree), /^信箱监听中关闭信箱/);
  assert.match(text(tree), /信箱不理会这些程序[^]*conhost×msrdc×[^]*最近报过：不再报「远程桌面」不再报「Microsoft Edge」/, 'a told name already left out, in any case, is not offered');
  assert.equal(tree.some(el => el.type === 'button' && text(el) === '恢复默认'), false, 'nothing to go back to while it is the default');
  button('不再报「远程桌面」').props!.onClick(); await settle();
  assert.deepEqual(requests.at(-1), { url: '/dsh-world/worlds/fish/console/inbox', body: { ignore: ['conhost', 'msrdc', '远程桌面'] } });
  assert.match(text(tree), /信箱不再报「远程桌面」/); assert.equal(refreshed, 1);
  inbox = { ...inbox, ignore: ['conhost', 'msrdc', '远程桌面'], custom: true, told: ['远程桌面'] }; render();
  assert.doesNotMatch(text(tree), /最近报过/);
  button('×').props!.onClick(); await settle();
  assert.deepEqual(requests.at(-1)!.body, { ignore: ['msrdc', '远程桌面'] }, '× takes out that one name');
  tree.find(el => el.type === 'input')!.props!.onChange({ target: { value: ' Mem Reduct ' } }); render();
  tree.find(el => el.type === 'input')!.props!.onKeyDown({ key: 'Enter' }); await settle();
  assert.deepEqual(requests.at(-1)!.body, { ignore: ['conhost', 'msrdc', '远程桌面', 'Mem Reduct'] });
  assert.equal(tree.find(el => el.type === 'input')!.props!.value, '', 'the box empties once added');
  const before = requests.length;
  tree.find(el => el.type === 'input')!.props!.onChange({ target: { value: 'MSRDC' } }); render();
  button('加上').props!.onClick(); render();
  assert.equal(requests.length, before, 'a name already there is not sent again'); assert.match(text(tree), /「MSRDC」已经在名单里/);
  button('恢复默认').props!.onClick(); await settle();
  assert.deepEqual(requests.at(-1)!.body, { ignore: null });
  error = 'names 必须是名字列表'; button('恢复默认').props!.onClick(); await settle();
  assert.match(text(tree), /保存失败：names 必须是名字列表/);
  error = '';
  button('白名单').props!.onClick(); await settle();
  assert.deepEqual(requests.at(-1)!.body, { mode: 'allowlist' });
  button('关闭信箱').props!.onClick(); await settle();
  assert.deepEqual(requests.at(-1), { url: '/dsh-world/worlds/fish/console/modules', body: { inbox: false } });
  inbox = { ...inbox, mode: 'allowlist', enabled: false, running: false }; render();
  assert.match(text(tree), /已关闭开启信箱[^]*名单为空，信箱不会报告任何程序/);
  button('允许「远程桌面」').props!.onClick(); await settle();
  assert.deepEqual(requests.at(-1)!.body, { allow: ['远程桌面'] });
  button('开启信箱').props!.onClick(); await settle();
  assert.deepEqual(requests.at(-1)!.body, { inbox: true });
});

test('the world prompt editor displays and saves each injection limit independently', async () => {
  type Element = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: any[] = [], effects: (() => void)[] = [];
  let at = 0, mounted = false, component!: (props: object) => unknown;
  const react = {
    createElement: (type: unknown, props: Element['props'], ...children: unknown[]) => ({ type, props, children }),
    useState(value: any) {
      const index = at++;
      if (!(index in states)) states[index] = value;
      return [states[index], (next: any) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useEffect(effect: () => void) { if (!mounted) effects.push(effect); },
    useRef: (value: unknown) => ({ current: value }),
  };
  const writes: { url: string; body: unknown }[] = [];
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    fetch: async (url: string, options: { method?: string; body?: string }) => {
      if (options.method === 'POST') writes.push({ url, body: JSON.parse(options.body!) });
      return { ok: true, json: async () => options.method === 'POST' ? { ok: true, ...JSON.parse(options.body!) } : { worldPrompt: { text: '模板', custom: false, managed: true, legacyFiles: ['/tmp/world-prompt.md'] }, selfMaxChars: 7200, wikiCatalogMaxChars: 3000 } };
    },
    window: { __ModuleLoader__: { load: ({ factory }: any) => { component = factory(() => react).__test('fish').PromptEditor; } } },
  });
  const elements = (node: unknown): Element[] => Array.isArray(node) ? node.flatMap(elements) : node && typeof node === 'object' ? [node as Element, ...(node as Element).children.flatMap(elements)] : [];
  const render = () => { at = 0; return elements(component({})); };
  const flush = () => new Promise(setImmediate);
  render(); mounted = true; for (const effect of effects) effect(); await flush();
  const tree = render(), input = tree.find(el => el.type === 'input' && el.props?.['aria-label'] === '「我」注入上限（字）')!;
  assert.equal(input.props!.value, '7200');
  assert.ok(tree.indexOf(input) < tree.findIndex(el => el.type === 'pre'));
  assert.ok(!tree.some(el => el.type === 'textarea'));
  assert.ok(tree.some(el => el.children.some(child => typeof child === 'string' && child.includes('/tmp/world-prompt.md'))));
  input.props!.onChange({ target: { value: '3200' } });
  render().find(el => el.type === 'form')!.props!.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(writes, [{ url: '/dsh-world/worlds/fish/console/self-limit', body: { selfMaxChars: 3200 } }]);
  assert.equal(render().find(el => el.type === 'input')!.props!.value, '3200');
  const wikiForm = () => render().find(el => el.type === 'form' && elements(el).some(child => child.props?.['aria-label'] === '「认识目录」注入上限（字）'))!;
  const wikiInput = () => elements(wikiForm()).find(el => el.type === 'input')!;
  assert.equal(wikiInput().props!.value, '3000');
  wikiInput().props!.onChange({ target: { value: '2400' } });
  wikiForm().props!.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(writes.at(-1), { url: '/dsh-world/worlds/fish/console/wiki-catalog-limit', body: { wikiCatalogMaxChars: 2400 } });
  assert.equal(wikiInput().props!.value, '2400');
  assert.equal(render().find(el => el.type === 'input')!.props!.value, '3200');
});

test('the world prompt editor displays and saves the current world self injection limit', async () => {
  type Element = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: any[] = [], effects: (() => void)[] = [];
  let at = 0, mounted = false, component!: (props: object) => unknown;
  const react = {
    createElement: (type: unknown, props: Element['props'], ...children: unknown[]) => ({ type, props, children }),
    useState(value: any) {
      const index = at++;
      if (!(index in states)) states[index] = value;
      return [states[index], (next: any) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useEffect(effect: () => void) { if (!mounted) effects.push(effect); },
    useRef: (value: unknown) => ({ current: value }),
  };
  const writes: { url: string; body: unknown }[] = [];
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    fetch: async (url: string, options: { method?: string; body?: string }) => {
      if (options.method === 'POST') writes.push({ url, body: JSON.parse(options.body!) });
      return { ok: true, json: async () => options.method === 'POST' ? { ok: true, selfMaxChars: 3200 } : { worldPrompt: { text: '模板', custom: false, managed: true, legacyFiles: [] }, selfMaxChars: 7200 } };
    },
    window: { __ModuleLoader__: { load: ({ factory }: any) => { component = factory(() => react).__test('fish').PromptEditor; } } },
  });
  const elements = (node: unknown): Element[] => Array.isArray(node) ? node.flatMap(elements) : node && typeof node === 'object' ? [node as Element, ...(node as Element).children.flatMap(elements)] : [];
  const render = () => { at = 0; return elements(component({})); };
  const flush = () => new Promise(setImmediate);
  render(); mounted = true; for (const effect of effects) effect(); await flush();
  const tree = render(), input = tree.find(el => el.type === 'input' && el.props?.['aria-label'] === '「我」注入上限（字）')!;
  assert.equal(input.props!.value, '7200');
  assert.ok(tree.indexOf(input) < tree.findIndex(el => el.type === 'pre'));
  assert.ok(!tree.some(el => el.type === 'textarea'));
  input.props!.onChange({ target: { value: '3200' } });
  render().find(el => el.type === 'form')!.props!.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(writes, [{ url: '/dsh-world/worlds/fish/console/self-limit', body: { selfMaxChars: 3200 } }]);
  assert.equal(render().find(el => el.type === 'input')!.props!.value, '3200');
});

test('the world switcher stays visible beside add-world inside the header and remembers the last selected world', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const slots = new Map<string, { states: unknown[]; effects: unknown[][] }>();
  let currentPath = '';
  let stateIdx = 0;
  let effectIdx = 0;
  let dirty = false;
  let pending: (() => void)[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const slot = slots.get(currentPath)!;
      const i = stateIdx++;
      if (!(i in slot.states)) slot.states[i] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [slot.states[i], (value: unknown) => {
        const next = typeof value === 'function' ? (value as (old: unknown) => unknown)(slot.states[i]) : value;
        if (!Object.is(next, slot.states[i])) { slot.states[i] = next; dirty = true; }
      }];
    },
    useEffect(effect: () => unknown, deps?: unknown[]) {
      const slot = slots.get(currentPath)!;
      const i = effectIdx++, prev = slot.effects[i];
      if (!deps || !prev || deps.some((v, k) => !Object.is(v, prev[k]))) { slot.effects[i] = deps ?? []; pending.push(() => effect()); }
    },
    useRef: (current: unknown) => ({ current }),
  };

  let defaultWorldId = 'tata';
  const worldIds = ['fish', 'tata'];
  const puts: { url: string; body: string }[] = [];
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { apply(ctx: unknown): void; __test(worldId: string): { View: (p: unknown) => unknown } } } | undefined;
  const source = await readFile('client/index.js', 'utf8');
  runInNewContext(source, {
    fetch: async (url: string, options?: { method?: string; body?: string }) => {
      if (url.startsWith('/dsh-world/worlds?')) {
        return { ok: true, status: 200, json: async () => ({ worldIds, nextOffset: null, ...(defaultWorldId ? { defaultWorldId } : {}) }) };
      }
      if (url === '/dsh-world/worlds' && options?.method === 'PUT') {
        puts.push({ url, body: options.body ?? '' });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (url.endsWith('/console/snapshot')) {
        const id = decodeURIComponent(url.split('/')[3]!);
        return { ok: true, status: 200, json: async () => ({ worldId: id, name: id === 'tata' ? '塔塔' : '小鱼', timeZone: 'UTC', now: '2026-10-23T00:00:00.000Z', life: null, memory: { turns: 0, windowTurns: 200, approxTokens: 0, records: 0, sessions: 0 }, compactions: [], activityDays: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    window: { localStorage, __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } }, addEventListener: () => {}, removeEventListener: () => {} },
    document: { visibilityState: 'visible', fullscreenElement: null, documentElement: { style: { overflow: '' } }, body: { style: { overflow: '' } }, getElementById: () => ({}), createElement: () => ({}), head: { appendChild: () => {} }, addEventListener: () => {}, removeEventListener: () => {} },
    setInterval: () => 0,
    clearInterval: () => {},
  });

  const plugin = loaded!.factory(() => react);
  let settingsRender: (() => unknown) | undefined;
  plugin.apply({ slots: { inject: (_: string, register: () => unknown) => register(), register: (meta: { name: string }, r: () => unknown) => { if (meta.name === 'main' || meta.name === 'settings.section') settingsRender = r; return () => {}; } } });

  const expand = (node: unknown, path = 'root'): El[] => {
    if (node == null || typeof node !== 'object' || typeof node === 'boolean') return [];
    if (Array.isArray(node)) return node.flatMap((item, i) => expand(item, `${path}.${i}`));
    const el = node as El;
    if (typeof el.type === 'function') {
      const key = el.props?.key != null ? `${path}[${String(el.props.key)}]` : path;
      if (!slots.has(key)) slots.set(key, { states: [], effects: [] });
      const prevPath = currentPath, prevState = stateIdx, prevEffect = effectIdx;
      currentPath = key; stateIdx = 0; effectIdx = 0;
      let out: unknown;
      try { out = (el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }); }
      finally { currentPath = prevPath; stateIdx = prevState; effectIdx = prevEffect; }
      return expand(out, `${key}>`);
    }
    return [el, ...el.children.flatMap((item, i) => expand(item, `${path}.${i}`))];
  };
  const renderRoot = async () => {
    let tree: El[] = [];
    for (let i = 0; i < 6; i++) {
      dirty = false; pending = [];
      tree = expand(settingsRender!());
      for (const effect of pending) effect();
      await new Promise(setImmediate);
      if (!dirty) break;
    }
    return tree;
  };
  const text = (v: unknown): string => Array.isArray(v) ? v.map(text).join('') : v && typeof v === 'object' ? text((v as El).children) : v == null || typeof v === 'boolean' ? '' : String(v);

  // 1. Check View standalone with a single world: world switcher stays rendered beside + 新增世界 inside .dw-acts.
  const { View } = plugin.__test('fish');
  const singleWorldSlot = 'single';
  slots.set(singleWorldSlot, { states: [], effects: [] });
  currentPath = singleWorldSlot; stateIdx = 0; effectIdx = 0;
  const singleTree = expand(View({ snap: { worldId: 'fish', name: '小鱼', timeZone: 'UTC', now: '2026-10-23T00:00:00.000Z', life: null }, error: null, tick: 0, refresh: () => {}, worlds: ['fish'], onSelectWorld: () => {} }), singleWorldSlot);
  const acts = singleTree.find(el => el.props?.className === 'dw-acts')!;
  assert.ok(acts, 'renders action bar in header');
  const actChildren = acts.children.filter(Boolean) as El[];
  const switcherIdx = actChildren.findIndex(el => el.type === 'select' && String(el.props?.className).includes('dw-world-select'));
  const addIdx = actChildren.findIndex(el => el.type === 'button' && text(el).includes('新增世界'));
  assert.ok(switcherIdx !== -1, 'world switcher dropdown stays visible even with a single world');
  assert.ok(addIdx !== -1 && switcherIdx === addIdx - 1, 'world switcher sits immediately beside + 新增世界');

  // 2. Opening WorldSettings uses defaultWorldId ('tata'), and switching persists via PUT + localStorage.
  const tree1 = await renderRoot();
  assert.ok(!tree1.some(el => el.type === 'label' && text(el).startsWith('世界 ')), 'no raw unstyled top label above console');
  const select1 = tree1.find(el => el.type === 'select' && String(el.props?.className).includes('dw-world-select'))!;
  assert.equal(select1.props!.value, 'tata');
  assert.match(text(tree1), /塔塔的世界/);

  select1.props!.onChange({ target: { value: 'fish' } });
  const tree2 = await renderRoot();
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].body), { worldId: 'fish' });
  assert.equal(storage.get('dsh-world.selected'), 'fish');
  const select2 = tree2.find(el => el.type === 'select' && String(el.props?.className).includes('dw-world-select'))!;
  assert.equal(select2.props!.value, 'fish');
  assert.match(text(tree2), /小鱼的世界/);

  // 3. Reopening without server defaultWorldId falls back to localStorage ('fish'); stale localStorage falls back to worldIds[0].
  slots.clear();
  defaultWorldId = '';
  const tree3 = await renderRoot();
  assert.equal(tree3.find(el => el.type === 'select' && String(el.props?.className).includes('dw-world-select'))!.props!.value, 'fish');

  slots.clear();
  storage.set('dsh-world.selected', 'deleted-world');
  const tree4 = await renderRoot();
  assert.equal(tree4.find(el => el.type === 'select' && String(el.props?.className).includes('dw-world-select'))!.props!.value, 'fish');
});

test('cottage and memory use native mode-adjacent slots and send only to a matching fresh home', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type Element = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  type TestHooks = { sendCottagePrompt(binding: unknown, worldId: string, text: string, canSend: () => boolean): Promise<void>; cottageTranscript(entries: unknown[]): unknown[] };
  let renderStates: unknown[] = [];
  const react = {
    createElement: (type: unknown, props: Element['props'], ...children: unknown[]): Element => ({ type, props, children }),
    useState: (x: unknown) => [renderStates.length ? renderStates.shift() : x, () => {}],
    useRef: (current: unknown) => ({ current }), useEffect: () => {},
  };
  const render = (node: Element, ...states: unknown[]) => {
    renderStates = states;
    try { return (node.type as (props: unknown) => Element)(node.props); }
    finally { renderStates = []; }
  };
  let plugin!: { apply(ctx: unknown): void; __test(worldId: string): TestHooks };
  let currentHome: string | null = 'home-b', allow = true;
  const requests: string[] = [];
  runInNewContext(source, { fetch: async (url: string) => {
    requests.push(url);
    return { ok: true, json: async () => ({ running: true, homeSessionId: currentHome }) };
  }, window: { __ModuleLoader__: { load(entry: { factory(resolve: () => unknown): typeof plugin }) { plugin = entry.factory(() => react); } } } });
  const registered: Record<string, { meta: Record<string, unknown>; render: (props?: unknown) => Element }> = {};
  plugin.apply({ slots: { inject: (_: string, load: () => void) => load(), register: (meta: Record<string, unknown>, render: (props?: unknown) => Element) => { registered[String(meta.name)] = { meta, render }; return () => {}; } } });
  const HOME_SESSION = 'home-b';
  for (const slot of ['conversation.hero.options', 'conversation.session.header.actions']) {
    assert.ok(registered[slot], `slot ${slot} must be registered`);
    const node = registered[slot].render({ sessionId: HOME_SESSION });
    const launch = render(node, null, '', { visible: true, entries: { cottage: true, memory: true }, homeSessionId: HOME_SESSION });
    const buttons = launch.children.filter((child): child is Element => Boolean(child) && (child as Element).type === 'button');
    assert.equal(buttons.length, 1, 'the removed 记忆 shortcut is gone; only 小屋 remains');
    assert.equal(buttons[0].children.at(-1), '小屋');
    const icon = buttons[0].children[0] as Element;
    assert.equal(icon.type, 'svg');
    assert.equal(icon.props?.['aria-hidden'], 'true');
    assert.equal(icon.props?.focusable, 'false');
    assert.equal(buttons[0].props?.['aria-haspopup'], 'dialog');
    // 只在「这个会话就是当前世界家会话」时显示；旧 entries.memory 不再制造入口。
    const other = registered[slot].render({ sessionId: 'other-session' });
    assert.equal(render(other, null, '', { visible: true, entries: { cottage: true, memory: true }, homeSessionId: HOME_SESSION }), null);
  }
  assert.equal(registered['shell.overlay']?.meta.id, 'dsh-world-cottage-unbound');
  // 记忆星图仍由房间镜子触发（CottageLaunch 的 onOpenMemory -> MemoryWindow），组件与「返回小屋」保留。
  const header = registered['conversation.session.header.actions'].render({ sessionId: HOME_SESSION });
  const memoryLaunch = render(header, 'memory', '', { visible: true, entries: { cottage: true }, homeSessionId: HOME_SESSION });
  const memory = memoryLaunch.children.at(-1) as Element;
  assert.equal((memory.type as { name?: string }).name, 'MemoryWindow');
  const selected = { id: 'world-b', ids: ['world-a', 'world-b'] };
  const memoryPage = render(memory, selected, '');
  assert.match(String((memoryPage.children[1] as Element).props?.src), /\/world-b\/memory-starmap\/$/);
  const memoryFooter = memoryPage.children.at(-1) as Element;
  assert.equal(memoryFooter.props?.key, 'chat-world-b', 'world switches reset the previous chat and draft');
  assert.notEqual(memoryFooter.props?.key, (memoryPage.children[1] as Element).props?.key, 'distinct keys remove both old world panes');
  const homeView = { name: '小鱼', running: true, homeSessionId: 'home-b' };
  const chat = render(memoryFooter, homeView).children[0] as Element;
  assert.deepEqual({ world: chat.props?.worldId, home: chat.props?.homeId, compact: chat.props?.compact }, { world: 'world-b', home: 'home-b', compact: true });
  const offline = render(memoryFooter, { ...homeView, running: false }).children[0] as Element;
  assert.equal(offline.props?.homeId, null);
  const { sendCottagePrompt, cottageTranscript } = plugin.__test('world-b');
  const sent: unknown[] = [];
  const binding = { sessionId: 'home-b', session: { prompt: async (parts: unknown, mode: string) => {
    sent.push(JSON.stringify({ parts, mode }));
    return allow ? { ok: true } : { ok: false, error: { message: 'Permission denied' } };
  } } };
  await sendCottagePrompt(binding, 'world-b', '你好', () => true);
  assert.equal(requests[0], '/dsh-world/worlds/world-b/console/cottage-view');
  assert.deepEqual(sent.map(x => JSON.parse(String(x))), [{ parts: [{ type: 'text', text: '你好' }], mode: 'queue' }]);
  currentHome = 'another-home';
  await assert.rejects(sendCottagePrompt(binding, 'world-b', '不要发串', () => true), /家会话已变更/);
  currentHome = null;
  await assert.rejects(sendCottagePrompt(binding, 'world-b', '也不能发', () => true), /家会话/);
  currentHome = 'home-b';
  await assert.rejects(sendCottagePrompt(binding, 'world-b', '已离开小屋', () => false), /已切换|已关闭/);
  assert.equal(sent.length, 1);
  allow = false;
  await assert.rejects(sendCottagePrompt(binding, 'world-b', '被宿主拒绝', () => true), /Permission denied/);
  const text = (value: string) => [{ type: 'text', text: value }];
  const entry = (type: string, data: unknown, seq: number) => ({ type: 'event', event: { type, seq, data } });
  const result = cottageTranscript([
    entry('user/message', { source: { kind: 'prompt' }, content: text('内部提示勿显示') }, 1),
    entry('user/message', { source: { kind: 'user' }, content: text('你好') }, 2),
    entry('assistant/message', { message: { content: [...text('你好呀'), { type: 'reasoning', text: '思考勿显示' }] } }, 3),
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [{ seq: 2, role: 'user', text: '你好' }, { seq: 3, role: 'assistant', text: '你好呀' }]);
});

test('Health shows only VA-CfC status under 感官与表达 and VA-CfC tab owns toggle, installer, and both thresholds', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, { fetch: async () => ({ ok: true, json: async () => ({}) }), window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const tested = loaded!.factory(() => react).__test('fish') as {
    Health: unknown; VaCfc: unknown; View: unknown;
  };
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };

  const cfcInstalling = {
    enabled: false, running: false, audited: false, available: true,
    followupThreshold: 0.45, recallThreshold: 0.45, route: { provider: 'deepseek', model: 'chat' },
    env: { status: 'installing', stage: '正在下载向量模型', downloadedBytes: 50, totalBytes: 100, sharedDir: '/shared/cfc' },
  };
  const healthText = text(react.createElement(tested.Health as never, { faults: [], cfc: cfcInstalling, running: true }));
  const listenHint = (listen: object) => text(react.createElement(tested.Health as never, { faults: [], listen, running: true }));
  assert.doesNotMatch(listenHint({ enabled: false }), /tiny|medium/);
  assert.match(listenHint({ adapter: 'dsh-listen', offline: true }), /仅复用已有环境/);
  assert.match(listenHint({ adapter: 'dsh-listen', offline: false }), /可能下载.*tiny.*medium/);
  assert.match(healthText, /感官与表达/);
  assert.match(healthText, /VA-CfC/);
  assert.match(healthText, /50%/);
  assert.doesNotMatch(healthText, /追问阈值|回忆阈值|安装环境/);

  const viewText = text(react.createElement(tested.View as never, {
    snap: { worldId: 'fish', timeZone: 'UTC', now: '2026-12-16T00:00:00Z', running: true, life: null, health: [], memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 }, cfc: cfcInstalling },
    error: null, tick: 0, refresh: () => {},
  }));
  assert.match(viewText, /记忆与对话/);
  assert.match(viewText, /VA-CfC/);

  const tabText = text(react.createElement(tested.VaCfc as never, {
    cfc: { ...cfcInstalling, env: { status: 'ready', sharedDir: '/shared/cfc' } }, running: true, refresh: () => {},
  }));
  assert.match(tabText, /开启 VA-CfC/);
  assert.doesNotMatch(tabText, /追问阈值/);
  assert.match(tabText, /表达阈值（主动开口）/);
  assert.match(tabText, /回忆阈值/);
  assert.match(tabText, /表达阈值/);
  assert.match(tabText, /卸载服务/);

  const uninstallingText = text(react.createElement(tested.VaCfc as never, {
    cfc: { ...cfcInstalling, env: { status: 'uninstalling', sharedDir: '/shared/cfc' } }, running: true, refresh: () => {},
  }));
  assert.match(uninstallingText, /正在卸载本地环境/);
});

test('Health shows 运行中 for running legacy observeOnly world and VaCfc rejects blank thresholds before network calls', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  let fetches = 0;
  let lastStatus = '';
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (v: unknown) => {
      const init = typeof v === 'function' ? (v as () => unknown)() : v;
      if (init === '0.45') return ['   ', () => {}];
      return [init, (next: unknown) => { if (typeof next === 'string' && next.includes('请填入')) lastStatus = next; }];
    },
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, { fetch: async () => { fetches++; return { ok: true, json: async () => ({}) }; }, window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const tested = loaded!.factory(() => react).__test('fish') as { Health: unknown; VaCfc: unknown };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const legacyHealth = text(react.createElement(tested.Health as never, {
    faults: [], running: true,
    cfc: { enabled: true, running: true, audited: false, available: true, followupThreshold: 0.45, recallThreshold: 0.45, env: { status: 'missing', sharedDir: '/shared/cfc' } },
  }));
  assert.match(legacyHealth, /VA-CfC · 运行中/);

  // Clicking 保存阈值 with blank draft must validate client-side without calling fetch.
  const findSaveBtn = (node: unknown): { onClick?: () => void } | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) { for (const n of node) { const f = findSaveBtn(n); if (f) return f; } return undefined; }
    const el = node as { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
    if (typeof el.type === 'function') return findSaveBtn((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    if (el.type === 'button' && el.children.includes('保存阈值')) return el.props as { onClick?: () => void };
    return findSaveBtn(el.children);
  };
  const vdom = react.createElement(tested.VaCfc as never, {
    cfc: { enabled: true, running: true, audited: true, available: true, followupThreshold: 0.45, recallThreshold: 0.45, env: { status: 'ready', sharedDir: '/shared/cfc' } },
    running: true, refresh: () => {},
  });
  findSaveBtn(vdom)?.onClick?.();
  assert.equal(fetches, 0);
  assert.match(lastStatus, /请填入/);
});

test('Overview keeps the combined 家 card and also exposes memory switch, workspace, review compaction and continuity as standalone items', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, { fetch: async () => ({ ok: true, json: async () => ({}) }), window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const tested = loaded!.factory(() => react).__test('fish') as { Overview: unknown; overviewSections: (snap: unknown, props: unknown) => Array<{ key: string; label: string; node: unknown }> };
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const flatten = (node: unknown): El[] => {
    if (node == null || typeof node === 'boolean' || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(flatten);
    const el = node as El;
    if (typeof el.type === 'function') return flatten((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return [el, ...flatten(el.children)];
  };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };

  const baseSnap = {
    worldId: 'fish', timeZone: 'Asia/Shanghai', now: '2026-12-16T03:00:00Z', running: true,
    health: [], memory: { enabled: true, turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 },
    budget: { daily: null, today: 0 },
    workspace: { defaultPermission: 'danger-full-access', options: [{ value: 'danger-full-access', name: '全部权限' }] },
    compactAfterReview: true,
    continuityCompaction: false,
    homeCompaction: 'world',
    life: {
      homeSessionId: 'session-12345678', status: 'idle', alarm: null, review: null,
      recentWakes: [{ deliveredAt: '2026-12-16T01:00:00Z', source: 'alarm', lateMs: 0 }],
    },
  };
  const vdom = react.createElement(tested.Overview as never, { snap: baseSnap, refresh: () => {} });
  const overviewText = text(vdom);
  assert.doesNotMatch(overviewText, /今日生活安排|今日安排/);
  const sections = tested.overviewSections(baseSnap, { refresh: () => {} });
  const byKey = new Map(sections.map(item => [item.key, item]));
  for (const key of ['ov:home', 'ov:memory-switch', 'ov:workspace', 'ov:compact-after-review', 'ov:continuity-compaction']) {
    assert.ok(byKey.has(key), `overview keeps ${key}`);
  }
  const homeCard = flatten(byKey.get('ov:home')!.node).filter(el => el.type === 'section').find(c => text(c).startsWith('家'));
  assert.ok(homeCard, 'Home card exists');
  const homeText = text(homeCard);
  assert.match(homeText, /下次回顾/);
  assert.match(homeText, /记忆系统/);
  assert.match(homeText, /工作区权限/);
  assert.match(homeText, /回顾后自动压缩/);
  assert.match(homeText, /连续性压缩/);
  assert.doesNotMatch(homeText, /今日安排|最近|alarm/);
  assert.equal(flatten(homeCard).filter(el => el.type === 'h4').length, 1, 'only 家 keeps a card heading');
  assert.equal(flatten(homeCard).filter(el => el.type === 'section').length, 1, 'embedded toggles stay inside 家 without extra cards');
  // The same four toggles are also exposed as standalone items so the five-group sidebar can jump to them directly.
  assert.match(text(byKey.get('ov:memory-switch')!.node), /记忆系统.*已开启/);
  assert.match(text(byKey.get('ov:workspace')!.node), /工作区权限/);
  assert.match(text(byKey.get('ov:compact-after-review')!.node), /回顾后自动压缩/);
  assert.match(text(byKey.get('ov:continuity-compaction')!.node), /连续性压缩.*已关闭/);
  assert.equal(flatten(byKey.get('ov:memory-switch')!.node).filter(el => el.type === 'h4').length, 0, '记忆系统 is a standalone section without a duplicate heading');
  assert.equal(flatten(byKey.get('ov:continuity-compaction')!.node).filter(el => el.type === 'h4').length, 0, '连续性压缩 is a standalone section without a duplicate heading');
  for (const [key, heading] of [['ov:workspace', '工作区权限'], ['ov:compact-after-review', '回顾后自动压缩']] as const) {
    const card = flatten(byKey.get(key)!.node).filter(el => el.type === 'section')[0]!;
    assert.ok(text(card).startsWith(heading), `${key} renders its own card heading`);
  }
  // Overview fallback keeps only the combined 家 card; the standalone duplicates are not rendered twice.
  assert.equal((overviewText.match(/记忆系统/g) || []).length, 1, 'Overview renders the memory toggle once (inside 家)');
  assert.equal((overviewText.match(/连续性压缩/g) || []).length, 1, 'Overview renders the continuity toggle once (inside 家)');
  const overviewCards = flatten(vdom).filter(el => el.type === 'section');
  assert.equal(overviewCards.filter(c => text(c).startsWith('工作区权限')).length, 0, 'workspace permission is embedded inside 家 in Overview');
  assert.equal(overviewCards.filter(c => text(c).startsWith('回顾后自动压缩')).length, 0, 'compact-after-review is embedded inside 家 in Overview');
  // Without life, 家 still hosts the toggles so pure chat can be configured before starting.
  const noLife = tested.overviewSections({ ...baseSnap, life: null }, { refresh: () => {} });
  const noLifeKeys = noLife.map(item => item.key);
  assert.ok(noLifeKeys.includes('ov:home'), 'Home card remains visible without life');
  for (const key of ['ov:memory-switch', 'ov:workspace', 'ov:compact-after-review', 'ov:continuity-compaction']) assert.ok(noLifeKeys.includes(key), `without life, ${key} remains reachable`);
  const noLifeHome = flatten(noLife.find(item => item.key === 'ov:home')!.node).filter(el => el.type === 'section').find(c => text(c).startsWith('家'));
  assert.ok(noLifeHome, 'Home card exists without life');
  assert.match(text(noLifeHome), /记忆系统.*工作区权限.*回顾后自动压缩.*连续性压缩/);
  const noLifeText = text(noLife.map(item => item.node));
  assert.match(noLifeText, /记忆系统/);
  assert.match(noLifeText, /工作区权限/);
  assert.match(noLifeText, /回顾后自动压缩/);
  assert.match(noLifeText, /连续性压缩/);
});

test('MemorySwitch posts memory.enabled changes and displays refusal errors', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0, refreshed = 0, error = '';
  const requests: { url: string; options: any }[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { MemorySwitch: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string, options: unknown) => { requests.push({ url, options }); return { ok: !error, status: error ? 400 : 200, json: async () => error ? { error } : { ok: true } }; },
  });
  const component = loaded!.factory(() => react).__test('fish').MemorySwitch;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  let on = true, tree: El[] = [];
  const render = () => { at = 0; tree = expand(component({ on, onSaved: () => { refreshed++; } })); };
  const box = () => tree.find(el => el.type === 'input')!;
  render();
  assert.equal(box().props!.checked, true); assert.match(text(tree), /记忆系统.*已开启/); assert.match(text(tree), /关闭外部渠道即为纯聊天/);
  box().props!.onChange({ target: { checked: false } }); render(); assert.equal(box().props!.disabled, true);
  await new Promise(setImmediate); render();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/dsh-world/worlds/fish/console/memory');
  assert.deepEqual(JSON.parse(requests[0].options.body), { enabled: false });
  assert.equal(refreshed, 1); assert.match(text(tree), /配合关闭外部渠道即为纯聊天/);
  on = false; error = '保存失败';
  box().props!.onChange({ target: { checked: true } }); await new Promise(setImmediate); render();
  assert.match(text(tree), /保存失败/); assert.equal(refreshed, 1);
});

test('ContinuityCompaction saves on dsh-world compaction and disables cleanly on host compaction (#250)', async () => {
  type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };
  const states: unknown[] = [];
  let at = 0, refreshed = 0;
  const requests: { url: string; options: any }[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) { const index = at++; if (!(index in states)) states[index] = init; return [states[index], (value: unknown) => { states[index] = value; }]; },
  };
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { ContinuityCompaction: (props: unknown) => unknown } } } | undefined;
  runInNewContext(await readFile('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
    fetch: async (url: string, options: unknown) => { requests.push({ url, options }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  });
  const component = loaded!.factory(() => react).__test('fish').ContinuityCompaction;
  const expand = (value: unknown): El[] => {
    if (Array.isArray(value)) return value.flatMap(expand);
    if (!value || typeof value !== 'object') return [];
    const el = value as El;
    return typeof el.type === 'function' ? expand(el.type({ ...el.props, children: el.children })) : [el, ...el.children.flatMap(expand)];
  };
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text((value as El).children) : value == null || typeof value === 'boolean' ? '' : String(value);
  let tree: El[] = [];
  const render = (props: object) => { at = 0; tree = expand(component({ onSaved: () => { refreshed++; }, ...props })); };
  const box = () => tree.find(el => el.type === 'input')!;

  render({ on: true, homeCompaction: 'host' });
  assert.equal(box().props!.disabled, true);
  assert.equal(box().props!.checked, true, 'saved preference stays visible when host compaction is active');
  assert.match(text(tree), /仅 dsh-world 压缩生效/);
  assert.match(text(tree), /切换到 dsh-world 预设/);

  render({ on: false, homeCompaction: 'world' });
  assert.equal(box().props!.disabled, false);
  box().props!.onChange({ target: { checked: true } });
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/dsh-world/worlds/fish/console/continuity-compaction');
  assert.deepEqual(JSON.parse(requests[0].options.body), { on: true });
  assert.equal(refreshed, 1);
});

test('Health displays concrete VA-CfC live coordinates when cfc.state is present', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, { fetch: async () => ({ ok: true, json: async () => ({}) }), window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const tested = loaded!.factory(() => react).__test('fish') as { Health: unknown };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const shown = text(react.createElement(tested.Health as never, {
    faults: [], running: true,
    cfc: {
      enabled: true, running: true, audited: true, available: true,
      expressionThreshold: 0.45, recallThreshold: 0.45,
      env: { status: 'ready', sharedDir: '/shared/cfc' },
      state: { moodLabel: '平静', valence: 0.1234, arousal: -0.0512, followupUrge: 0.2345, recallUrge: 0.041,
        reflectionUrge: 0.345, expressionUrge: 0.678, ts: '2026-12-16T14:00:00+09:00' },
    },
  }));
  assert.match(shown, /VA-CfC · 平静 · V \+0\.12 · A -0\.05 · 思考 0\.345 · 表达 0\.678/);
  assert.doesNotMatch(shown, /期待/);
  const shownWithExpect = text(react.createElement(tested.Health as never, {
    faults: [], running: true,
    cfc: {
      enabled: true, running: true, audited: true, available: true,
      expressionThreshold: 0.45, recallThreshold: 0.45,
      env: { status: 'ready', sharedDir: '/shared/cfc' },
      state: { moodLabel: '平静', valence: 0.1234, arousal: -0.0512, followupUrge: 0.2345, recallUrge: 0.041,
        reflectionUrge: 0.345, expressionUrge: 0.678, replyExpectation: 0.642, ts: '2026-12-16T14:00:00+09:00' },
    },
  }));
  assert.match(shownWithExpect, /VA-CfC · 平静 · V \+0\.12 · A -0\.05 · 思考 0\.345 · 表达 0\.678 · 期待 0\.642/);
});

test('CottageLaunch shows 小屋 only for its home session, hides it when paused, and never restores the removed 记忆 shortcut', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type Element = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  let stateVals: unknown[] = [];
  let hookIdx = 0;
  const effects: Array<() => void | (() => void)> = [];
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => ({ type, props, children }),
    useState: (initial: unknown) => {
      const i = hookIdx++;
      if (!(i in stateVals)) stateVals[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [stateVals[i], (next: unknown) => { stateVals[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(stateVals[i]) : next; }];
    },
    useEffect: (fn: () => void | (() => void)) => { effects.push(fn); },
    useRef: (current: unknown) => ({ current }),
  };
  let defaultWorldId = 'world-a';
  const runningByWorld: Record<string, boolean> = { 'world-a': false, 'world-b': true };
  const HOME_SESSION = 'session-home';
  const focusHandlers: Array<() => void> = [];
  let plugin!: { apply(ctx: unknown): void };
  runInNewContext(source, {
    fetch: async (url: string) => {
      if (url.startsWith('/dsh-world/worlds?')) {
        return { ok: true, json: async () => ({ worldIds: ['world-a', 'world-b'], nextOffset: null, defaultWorldId }) };
      }
      const match = /^\/dsh-world\/worlds\/([^/]+)\/console\/cottage-view$/.exec(url);
      if (match) {
        const id = decodeURIComponent(match[1]!);
        return { ok: true, json: async () => ({ running: Boolean(runningByWorld[id]), homeSessionId: HOME_SESSION }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    window: {
      addEventListener: (ev: string, fn: () => void) => { if (ev === 'focus') focusHandlers.push(fn); },
      removeEventListener: () => {},
      __ModuleLoader__: { load(entry: { factory(resolve: () => unknown): typeof plugin }) { plugin = entry.factory(() => react); } },
    },
  });
  let headerRender!: (props?: unknown) => Element;
  plugin.apply({
    slots: {
      inject: (_: string, load: () => void) => load(),
      register: (meta: Record<string, unknown>, render: (props?: unknown) => Element) => {
        if (meta.name === 'conversation.session.header.actions') headerRender = render;
        return () => {};
      },
    },
  });
  const renderLaunch = (sessionId: string | null = HOME_SESSION) => {
    hookIdx = 0;
    const node = headerRender({ sessionId });
    return (node.type as (props: unknown) => Element | null)(node.props);
  };
  const flush = async () => { for (const fn of effects.splice(0)) fn(); await new Promise<void>(resolve => setTimeout(resolve, 10)); };

  // Initial render registers the effects; world-a is paused so the entry disappears once checked.
  assert.equal(renderLaunch(), null, 'paused selected world hides the 小屋 entry');
  await flush();
  assert.equal(renderLaunch(), null, 'paused selected world hides the 小屋 entry');

  // Switching to a running world (or window focus after switch) restores only 小屋.
  defaultWorldId = 'world-b';
  focusHandlers.forEach(fn => fn());
  await flush();
  const shown = renderLaunch();
  assert.ok(shown, 'running selected world shows 小屋');
  const labels = shown.children.filter(Boolean).filter(child => (child as Element).type === 'button').map(child => (child as Element).children.at(-1));
  assert.deepEqual(labels, ['小屋'], 'the removed 记忆 shortcut never comes back');

  // A non-home session gets no shortcut even when the world is running.
  assert.equal(renderLaunch('another-session'), null, 'another session must not show the home-only 小屋 entry');

  // Pausing world-b hides it again.
  runningByWorld['world-b'] = false;
  focusHandlers.forEach(fn => fn());
  await flush();
  assert.equal(renderLaunch(), null, 'pausing the active world hides 小屋 again');
});

test('SessionPreset displays autoRecall toggle and paginates recall trigger keywords (#170)', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  let stateVals: unknown[] = [];
  let hookIdx = 0;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState: (initial: unknown) => {
      const i = hookIdx++;
      if (!(i in stateVals)) stateVals[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [stateVals[i], (next: unknown) => { stateVals[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(stateVals[i]) : next; }];
    },
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  const posts: Array<{ url: string; body: unknown }> = [];
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  runInNewContext(source, {
    fetch: async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      return { ok: true, json: async () => ({ ok: true }) };
    },
    window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } },
  });
  const tested = loaded!.factory(() => react).__test('fish') as { SessionPreset: (props: Record<string, unknown>) => El };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const findButton = (node: unknown, label: string): El | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) {
      for (const item of node) { const found = findButton(item, label); if (found) return found; }
      return undefined;
    }
    const el = node as El;
    if (el.type === 'button' && text(el.children) === label) return el;
    if (typeof el.type === 'function') return findButton((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }), label);
    return findButton(el.children, label);
  };
  const triggers = Array.from({ length: 15 }, (_, i) => `词${i + 1}`);
  const props = { info: null, turnPrompt: '', autoRecall: true, recallTriggers: triggers, refresh: () => {} };
  const renderCard = () => { hookIdx = 0; return tested.SessionPreset(props); };

  const page1 = renderCard();
  const page1Text = text(page1);
  assert.match(page1Text, /自动联想 · 已开启/);
  assert.match(page1Text, /联想关键词（共 15 个）/);
  assert.match(page1Text, /第 1 \/ 2 页/);
  assert.match(page1Text, /词1/);
  assert.doesNotMatch(page1Text, /词15/);

  (findButton(page1, '下一页')!.props!.onClick as () => void)();
  const page2Text = text(renderCard());
  assert.match(page2Text, /第 2 \/ 2 页/);
  assert.match(page2Text, /词13/);
  assert.match(page2Text, /词15/);
  assert.doesNotMatch(page2Text, /词1(?!\d)/);

  (findButton(page1, '关闭')!.props!.onClick as () => void)();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(posts, [{ url: '/dsh-world/worlds/fish/console/memory', body: { autoRecall: false } }]);

  hookIdx = 0;
  stateVals = [];
  const emptyText = text(tested.SessionPreset({ info: null, turnPrompt: '', autoRecall: true, recallTriggers: [], refresh: () => {} }));
  assert.match(emptyText, /还没有联想关键词/);
  assert.match(emptyText, /memory_trigger_add/);
});

test('Console five-group tabs include 手机端 under 连接 pointing to the standalone dsh-an-shore repository', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  let states: unknown[] = [], at = 0;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState: (v: unknown) => {
      const i = at++;
      if (!(i in states)) states[i] = typeof v === 'function' ? (v as () => unknown)() : v;
      return [states[i], (next: unknown) => { states[i] = next; }];
    },
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  runInNewContext(source, { fetch: async () => ({ ok: true, json: async () => ({}) }), window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const tested = loaded!.factory(() => react).__test('fish') as { View: (p: unknown) => El; Phone: (p: Record<string, unknown>) => El };
  const nodes = (node: unknown): El[] => {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node || typeof node !== 'object') return [];
    const el = node as El;
    return [el, ...el.children.flatMap(nodes)];
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);
  const viewProps = {
    snap: { worldId: 'fish', timeZone: 'UTC', now: '2026-12-18T00:00:00Z', life: null, health: [], memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 } },
    error: null, tick: 0, refresh: () => {},
  };
  const render = () => { at = 0; return nodes(tested.View(viewProps)); };
  let tree = render();
  const viewText = text(tree);
  for (const label of ['概览', '人设', '记忆与对话', '连接', '系统']) assert.match(viewText, new RegExp(label));
  assert.doesNotMatch(viewText, /手机端/, '渠道不再平铺在一级标签里');
  const connect = tree.find(el => el.type === 'button' && String(el.props?.className ?? '').includes('dw-bigtag') && text(el).includes('连接'));
  assert.ok(connect, 'five-group nav must expose 连接');
  (connect.props!.onClick as () => void)();
  tree = render();
  assert.match(text(tree), /手机端/);
  const phoneTab = tree.find(el => el.type === 'button' && text(el) === '手机端');
  assert.ok(phoneTab, '连接 group exposes 手机端');
  (phoneTab.props!.onClick as () => void)();
  tree = render();
  assert.ok(tree.some(el => el.type === tested.Phone), 'clicking 手机端 opens its page');
  const phoneText = text(tested.Phone({ worldId: 'whaledream' }));
  assert.match(phoneText, /dsh-an-shore/);
  assert.match(phoneText, /https:\/\/github\.com\/lin12318nnn\/dsh-an-shore/);
  assert.match(phoneText, /worldId: whaledream/);
  assert.match(phoneText, /shoreHost: true/);
  assert.match(phoneText, /\/an\/<secret>\/pair/);
  assert.match(phoneText, /an-shore-host\/easytier\//);
});

test('Room tab offers inline-confirmed 卸载小屋 button and posts to room/uninstall', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const states: unknown[] = [];
  let hookIdx = 0;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState: (init: unknown) => {
      const idx = hookIdx++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [states[idx], (v: unknown) => { states[idx] = typeof v === 'function' ? (v as (old: unknown) => unknown)(states[idx]) : v; }];
    },
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  const posts: { url: string; body: unknown }[] = [];
  let refreshed = 0;
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  runInNewContext(source, {
    fetch: async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      return { ok: true, json: async () => ({ ok: true }) };
    },
    window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } },
  });
  const tested = loaded!.factory(() => react).__test('fish') as { Room: (p: Record<string, unknown>) => El };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const findButton = (node: unknown, label: string): El | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) {
      for (const item of node) { const found = findButton(item, label); if (found) return found; }
      return undefined;
    }
    const el = node as El;
    if (el.type === 'button' && text(el.children) === label) return el;
    if (typeof el.type === 'function') return findButton((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }), label);
    return findButton(el.children, label);
  };
  const props = { name: '小鱼', room: { installed: true, current: true, version: '0.1.0', wanted: '^0.1.0' }, refresh: () => { refreshed++; } };
  const renderRoom = () => { hookIdx = 0; return tested.Room(props); };

  const initial = renderRoom();
  const uninstallBtn = findButton(initial, '卸载小屋');
  assert.ok(uninstallBtn, 'installed room should show 卸载小屋 button');
  assert.equal(findButton(initial, '确认卸载'), undefined, 'confirmation should be hidden initially');

  (uninstallBtn.props!.onClick as () => void)();
  const confirming = renderRoom();
  const confirmBtn = findButton(confirming, '确认卸载');
  assert.ok(confirmBtn, 'clicking 卸载小屋 should show 确认卸载');
  assert.ok(findButton(confirming, '取消'));

  (confirmBtn.props!.onClick as () => void)();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(posts, [{ url: '/dsh-world/worlds/fish/console/room/uninstall', body: {} }]);
  assert.equal(refreshed, 1);
});

test('VA-CfC tab draws the mood trail as an accessible V-A plot', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, { fetch: async () => ({ ok: true, json: async () => ({}) }), window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const tested = loaded!.factory(() => react).__test('fish') as { VaCfc: unknown; TrailPlot: unknown };
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    const el = node as El;
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return { ...el, children: el.children.map(expand) };
  };
  const all = (node: unknown, pick: (el: El) => boolean, out: El[] = []): El[] => {
    if (Array.isArray(node)) node.forEach(n => all(n, pick, out));
    else if (node && typeof node === 'object') { const el = node as El; if (pick(el)) out.push(el); all(el.children, pick, out); }
    return out;
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);

  const running = { enabled: true, running: true, audited: true, available: true, recallThreshold: .45, expressionThreshold: .45,
    env: { status: 'ready', sharedDir: '/shared/cfc' },
    state: { moodLabel: '平静', valence: .3, arousal: .1, followupUrge: 0, recallUrge: 0, ts: '2026-12-21T10:02:00+09:00' } };
  assert.match(text(expand(react.createElement(tested.VaCfc as never, { cfc: running, running: true, zone: 'Asia/Tokyo', refresh: () => {} }))), /心境轨迹 · 最近 24 小时/);
  assert.match(text(expand(react.createElement(tested.VaCfc as never, { cfc: { ...running, backend: { scorer: 'llm-inline', engine: 'va-cfc-v4', preview: true, diagnosticLog: true, legacyVectorRemoved: true } }, running: true, zone: 'Asia/Tokyo', refresh: () => {} }))), /插件已移除内置的向量评分.*不会改动你自己本地的向量服务或模型/);
  assert.doesNotMatch(text(expand(react.createElement(tested.VaCfc as never, { cfc: running, running: true, zone: 'Asia/Tokyo', refresh: () => {} }))), /插件已移除内置的向量评分/);
  assert.match(text(expand(react.createElement(tested.VaCfc as never, { cfc: { ...running, running: false, state: undefined }, running: true, zone: 'UTC', refresh: () => {} }))), /VA-CfC 运行后/);

  const plot = expand(react.createElement(tested.TrailPlot as never, { zone: 'Asia/Tokyo', now: null, points: [
    { t: '2026-12-21T10:00:00+09:00', v: -.2, a: .1 },
    { t: '2026-12-21T10:01:00+09:00', v: .1, a: .2, k: 'chat' },
    { t: '2026-12-21T10:02:00+09:00', v: .3, a: .1, k: 'reflection' },
  ] }));
  const svg = all(plot, el => el.type === 'svg')[0];
  assert.equal(svg.props!.role, 'img');
  assert.match(String(svg.props!['aria-label']), /2 个点/);
  assert.equal(all(plot, el => el.type === 'line' && el.props?.className === 'dw-va-path').length, 1);
  assert.equal(all(plot, el => el.type === 'circle' && el.props?.className === 'dw-va-event').length, 2);
  assert.match(text(plot), /愉快 · 激动/);
  assert.match(text(plot), /聊天/);
  assert.match(text(plot), /自主思考/);
  const empty = expand(react.createElement(tested.TrailPlot as never, { zone: 'UTC', now: null, points: [] }));
  assert.match(String(all(empty, el => el.type === 'svg')[0].props!['aria-label']), /还没有/);
});

test('TrailPlot separates the now marker and TrailSumChart plots V+A over time with category colors and hover tooltip', async () => {
  const source = await readFile('client/index.js', 'utf8');
  assert.match(source, /\.dw-va-now-ring\{[^}]*outline:none/, 'focusing the SVG current-point ring must suppress browser default outline in small viewBox coordinates');
  assert.match(source, /\.dw-va-now-ring:hover,\.dw-va-now-ring:focus-visible\{[^}]*outline:none/);
  assert.match(source, /\.dw-va-event\{[^}]*outline:none/, 'focusing event dots must suppress browser default outline');
  assert.match(source, /\.dw-va-hit\{[^}]*outline:none/, 'focusing hit circles must suppress browser default outline');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const slots: unknown[] = [];
  let at = 0;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const i = at++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [slots[i], (v: unknown) => { slots[i] = typeof v === 'function' ? (v as (cur: unknown) => unknown)(slots[i]) : v; }];
    },
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  runInNewContext(source, { fetch: async () => ({ ok: true, json: async () => ({}) }), window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const tested = loaded!.factory(() => react).__test('fish') as { TrailPlot: unknown; TrailSumChart: unknown };
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    const el = node as El;
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return { ...el, children: el.children.map(expand) };
  };
  const all = (node: unknown, pick: (el: El) => boolean, out: El[] = []): El[] => {
    if (Array.isArray(node)) node.forEach(n => all(n, pick, out));
    else if (node && typeof node === 'object') { const el = node as El; if (pick(el)) out.push(el); all(el.children, pick, out); }
    return out;
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);

  const points = [
    { t: '2026-12-21T10:00:00+09:00', v: .2, a: .1, k: 'chat' },
    { t: '2026-12-21T10:15:00+09:00', v: -.1, a: .3, k: 'reflection' },
    { t: '2026-12-21T10:30:00+09:00', v: .4, a: .2, k: 'expression' },
    { t: '2026-12-21T10:45:00+09:00', v: .1, a: -.2, k: 'alarm' },
  ];
  const now = { t: '2026-12-21T11:00:00+09:00', v: .2, a: .1 };

  // 1. TrailPlot now reticle stands apart from chat dots even at identical coordinates.
  at = 0;
  const plot = expand(react.createElement(tested.TrailPlot as never, { zone: 'Asia/Tokyo', points, now }));
  assert.equal(all(plot, el => el.type === 'line' && el.props?.className === 'dw-va-guide').length, 2);
  assert.equal(all(plot, el => el.type === 'circle' && el.props?.className === 'dw-va-now-ring').length, 1);
  assert.equal(all(plot, el => el.type === 'circle' && el.props?.className === 'dw-va-now-core').length, 1);
  assert.equal(text(all(plot, el => el.type === 'text' && el.props?.className === 'dw-va-now-label')[0]), '此刻');

  // 2. TrailSumChart plots polyline of V+A over time with distinct colors per category and hover tooltip.
  slots.length = 0;
  const renderLine = () => { at = 0; return expand(react.createElement(tested.TrailSumChart as never, { zone: 'Asia/Tokyo', points, now })); };
  const line = renderLine();
  assert.equal(all(line, el => el.type === 'polyline' && el.props?.className === 'dw-va-series').length, 1);
  const dotFills = all(line, el => el.type === 'circle' && el.props?.className === 'dw-va-line-dot').map(el => el.props?.fill);
  assert.deepEqual(dotFills, ['#c49a52', '#9a6fb0', '#d98a4e', '#7a8f6a']);
  assert.equal(all(line, el => el.type === 'circle' && el.props?.className === 'dw-va-line-now-ring').length, 1);
  const hits = all(line, el => el.type === 'circle' && el.props?.className === 'dw-va-hit');
  assert.equal(hits.length, 5);
  assert.match(text(hits[1]!), /自主思考/);
  assert.match(text(hits[1]!), /V -0\.10 A \+0\.30/);
  assert.doesNotMatch(text(hits[1]!), /V\+A/);
  assert.match(text(hits[2]!), /分享（CfC 推送）/);
  assert.match(text(hits[3]!), /闹钟（自定钟）/);

  (hits[2]!.props!.onMouseEnter as () => void)();
  const withTip = renderLine();
  const tip = all(withTip, el => el.props?.role === 'tooltip')[0];
  assert.ok(tip);
  assert.match(text(tip), /分享（CfC 推送）/);
  assert.match(text(tip), /V \+0\.40 · A \+0\.20/);
  assert.doesNotMatch(text(tip), /V\+A/);
  (hits[2]!.props!.onMouseLeave as () => void)();
  assert.equal(all(renderLine(), el => el.props?.role === 'tooltip').length, 0);

  // 2b. Drift points without a kind are ignored, and clicking a dot notifies onSelect + highlights it.
  const picked: unknown[] = [];
  slots.length = 0;
  const renderSelect = () => {
    at = 0;
    return expand(react.createElement(tested.TrailSumChart as never, {
      zone: 'Asia/Tokyo',
      points: [{ t: '2026-12-21T09:59:00+09:00', v: .9, a: .9 }, ...points],
      now,
      selectedKey: `${points[1].t}|${points[1].k}`,
      onSelect: (item: unknown) => picked.push(item),
    }));
  };
  const selectLine = renderSelect();
  assert.equal(all(selectLine, el => el.type === 'circle' && el.props?.className === 'dw-va-hit').length, 5);
  assert.equal(all(selectLine, el => el.type === 'circle' && el.props?.className === 'dw-va-line-sel').length, 1);
  (all(selectLine, el => el.type === 'circle' && el.props?.className === 'dw-va-hit')[1]!.props!.onClick as () => void)();
  assert.equal(picked.length, 1);
  assert.deepEqual({ ...(picked[0] as Record<string, unknown>) }, { t: points[1].t, v: points[1].v, a: points[1].a, k: points[1].k, isNow: false });

  // 2c. Wheel zoom narrows the time axis without passive scroll bleed and reveals the reset button.
  const wheelListeners: Array<{ type: string; fn: (e: unknown) => void; opts: unknown }> = [];
  const effects: (() => void | (() => void))[] = [];
  const zoomReact = {
    ...react,
    useEffect: (fn: () => void | (() => void)) => { effects.push(fn); },
    useRef: (current: unknown) => ({ current }),
  };
  let zoomLoaded: typeof loaded;
  runInNewContext(source, { fetch: async () => ({ ok: true, json: async () => ({}) }), window: { __ModuleLoader__: { load: (e: typeof loaded) => { zoomLoaded = e; } } } });
  const zoomTested = zoomLoaded!.factory(() => zoomReact).__test('fish') as { TrailSumChart: unknown };
  slots.length = 0;
  const renderZoom = () => { at = 0; return expand(zoomReact.createElement(zoomTested.TrailSumChart as never, { zone: 'Asia/Tokyo', points, now })); };
  const initialZoom = renderZoom();
  const initialSvg = all(initialZoom, el => el.type === 'svg')[0];
  const refObj = initialSvg.props!.ref as { current: unknown };
  refObj.current = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 440, height: 310 }),
    addEventListener: (type: string, fn: (e: unknown) => void, opts: unknown) => wheelListeners.push({ type, fn, opts }),
    removeEventListener: () => {},
  };
  effects.splice(0).forEach(fn => fn());
  assert.equal(wheelListeners.length, 1);
  assert.equal(wheelListeners[0].type, 'wheel');
  assert.equal((wheelListeners[0].opts as { passive?: boolean }).passive, false);
  let prevented = false;
  wheelListeners[0].fn({ clientX: 220, deltaY: -120, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  const zoomed = renderZoom();
  assert.match(text(zoomed), /1\.3×/);
  assert.match(text(zoomed), /重置/);

  // 2d. MoodTrail displays the clicked point's full innerVoice above both charts and clears it on close.
  const voiceUrls: string[] = [];
  const mtSlots: unknown[] = [];
  const mtEffects: (() => void | (() => void))[] = [];
  let mtAt = 0;
  const mtReact = {
    createElement: react.createElement,
    useState(init: unknown) {
      const i = mtAt++;
      if (!(i in mtSlots)) mtSlots[i] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [mtSlots[i], (v: unknown) => { mtSlots[i] = typeof v === 'function' ? (v as (cur: unknown) => unknown)(mtSlots[i]) : v; }];
    },
    useEffect: (fn: () => void | (() => void)) => { mtEffects.push(fn); },
    useRef: (current: unknown) => ({ current }),
  };
  let mtLoaded: typeof loaded;
  runInNewContext(source, {
    fetch: async (url: string) => {
      voiceUrls.push(url);
      if (url.includes('/cfc/voice')) return { ok: true, json: async () => ({ t: points[1].t, k: points[1].k, innerVoice: '刚才那句让我安静想了一会儿。' }) };
      return { ok: true, json: async () => ({ points }) };
    },
    window: { __ModuleLoader__: { load: (e: typeof loaded) => { mtLoaded = e; } } },
  });
  const mtTested = mtLoaded!.factory(() => mtReact).__test('fish') as { MoodTrail: unknown };
  const renderMt = () => {
    mtAt = 0;
    return expand(mtReact.createElement(mtTested.MoodTrail as never, { zone: 'Asia/Tokyo', cfc: { running: true, state: { ts: now.t, valence: now.v, arousal: now.a } } }));
  };
  renderMt();
  mtEffects.splice(0).forEach(fn => fn());
  await new Promise(resolve => setTimeout(resolve, 0));
  const mtWithPoints = renderMt();
  const container = all(mtWithPoints, el => el.props?.className === 'dw-va-container')[0];
  assert.ok(container);
  assert.equal(container.children[1] && (container.children[1] as El).props?.className, 'dw-va-charts');
  const mtHits = all(mtWithPoints, el => el.type === 'circle' && el.props?.className === 'dw-va-hit');
  (mtHits[1]!.props!.onClick as () => void)();
  renderMt();
  mtEffects.splice(0).forEach(fn => fn());
  await new Promise(resolve => setTimeout(resolve, 0));
  const mtSelected = renderMt();
  const selContainer = all(mtSelected, el => el.props?.className === 'dw-va-container')[0];
  const voiceBox = selContainer.children[0] as El;
  assert.equal(voiceBox.props?.className, 'dw-va-voice-box');
  assert.equal((selContainer.children[1] as El).props?.className, 'dw-va-charts');
  assert.match(text(voiceBox), /刚才那句让我安静想了一会儿。/);
  assert.match(text(voiceBox), /V -0\.10 · A \+0\.30/);
  assert.doesNotMatch(text(voiceBox), /V\+A/);
  assert.ok(voiceUrls.some(u => u.includes('/cfc/voice?t=')));
  const closeBtn = all(voiceBox, el => el.type === 'button' && text(el) === '关闭')[0];
  (closeBtn!.props!.onClick as () => void)();
  assert.equal(all(renderMt(), el => el.props?.className === 'dw-va-voice-box').length, 0);

  // 3. MoodTrail places both charts side-by-side in a container-queried grid when room permits.
  assert.match(source, /\.dw-va-container\{container:va-charts\/inline-size\}/);
  assert.doesNotMatch(source, /\.dw-va-grid\{container:/);
  assert.match(source, /@container va-charts \(inline-size >= 680px\)/);
  const { MoodTrail } = loaded!.factory(() => react).__test('fish') as { MoodTrail: unknown };
  at = 0;
  slots.length = 0;
  const trail = expand(react.createElement(MoodTrail as never, { zone: 'Asia/Tokyo', cfc: { running: true, state: { ts: now.t, valence: now.v, arousal: now.a } } }));
  const charts = all(trail, el => el.props?.className === 'dw-va-charts')[0];
  assert.ok(charts);
  assert.equal(charts.children.length, 2);
  assert.match(text(charts.children[0]), /V \+ A 变化折线/);
  assert.match(text(charts.children[1]), /V - A 坐标平面/);

  // 4. Extreme 1+1 and -1-1 keep labels clear of quadrant headings and axis ticks.
  at = 0;
  slots.length = 0;
  const topCorner = expand(react.createElement(tested.TrailPlot as never, { zone: 'Asia/Tokyo', points, now: { t: now.t, v: 1, a: 1 } }));
  const topLabel = all(topCorner, el => el.type === 'text' && el.props?.className === 'dw-va-now-label')[0];
  assert.ok(Number(topLabel.props!.y) > -0.95 && Number(topLabel.props!.y) < 0);
  at = 0;
  slots.length = 0;
  const botCorner = expand(react.createElement(tested.TrailPlot as never, { zone: 'Asia/Tokyo', points, now: { t: now.t, v: -1, a: -1 } }));
  const botLabel = all(botCorner, el => el.type === 'text' && el.props?.className === 'dw-va-now-label')[0];
  assert.ok(Number(botLabel.props!.y) < 0.96 && Number(botLabel.props!.y) > 0);
  at = 0;
  slots.length = 0;
  const extremeLine = expand(react.createElement(tested.TrailSumChart as never, {
    zone: 'Asia/Tokyo',
    points: [{ t: '2026-12-21T10:00:00+09:00', v: 1, a: 1, k: 'expression' }],
    now: { t: '2026-12-21T11:00:00+09:00', v: -1, a: -1 },
  }));
  const extSvg = all(extremeLine, el => el.type === 'svg')[0];
  assert.match(String(extSvg.props!['aria-label']), /-2\.00 到 \+2\.00/);
  const extNowLabel = all(extremeLine, el => el.type === 'text' && el.props?.className === 'dw-va-line-now-label')[0];
  assert.ok(Number(extNowLabel.props!.y) < 276);
});

test('MoodTrail clears stale points and errors on stop and ignores non-finite state coordinates', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const slots: unknown[] = [];
  const effects: (() => void | (() => void))[] = [];
  let at = 0;
  let fetchImpl: () => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }> = async () => ({ ok: true, json: async () => ({ points: [] }) });
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const i = at++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [slots[i], (v: unknown) => { slots[i] = typeof v === 'function' ? (v as (cur: unknown) => unknown)(slots[i]) : v; }];
    },
    useEffect(fn: () => void | (() => void), deps: unknown[]) {
      const i = at++;
      const prev = slots[i] as unknown[] | undefined;
      if (!prev || deps.some((d, j) => !Object.is(d, prev[j]))) effects.push(fn);
      slots[i] = deps;
    },
    useRef: (current: unknown) => { const i = at++; return slots[i] ??= { current }; },
  };
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  runInNewContext(source, { fetch: () => fetchImpl(), window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } } });
  const { MoodTrail } = loaded!.factory(() => react).__test('fish') as { MoodTrail: (p: Record<string, unknown>) => unknown };
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    const el = node as El;
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return { ...el, children: el.children.map(expand) };
  };
  const all = (node: unknown, pick: (el: El) => boolean, out: El[] = []): El[] => {
    if (Array.isArray(node)) node.forEach(n => all(n, pick, out));
    else if (node && typeof node === 'object') { const el = node as El; if (pick(el)) out.push(el); all(el.children, pick, out); }
    return out;
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);
  const render = (cfc: Record<string, unknown>) => { at = 0; return expand(MoodTrail({ cfc, zone: 'UTC' })); };
  const flush = async () => { for (const fn of effects.splice(0)) fn(); await new Promise(resolve => setImmediate(resolve)); };

  // 1. Load a point while running, then trigger a fetch error.
  fetchImpl = async () => ({ ok: true, json: async () => ({ points: [{ t: '2026-12-21T10:00:00Z', v: .2, a: .1 }] }) });
  render({ running: true, state: { ts: '2026-12-21T10:00:00Z', valence: .2, arousal: .1 } });
  await flush();
  assert.match(String(all(render({ running: true, state: { ts: '2026-12-21T10:00:00Z', valence: .2, arousal: .1 } }), el => el.type === 'svg')[0].props!['aria-label']), /1 个点/);

  fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) });
  render({ running: true, state: { ts: '2026-12-21T10:01:00Z', valence: .2, arousal: .1 } });
  await flush();
  assert.match(text(render({ running: true, state: { ts: '2026-12-21T10:01:00Z', valence: .2, arousal: .1 } })), /读取失败/);

  // 2. Stopping clears the previous error and stale points before any restart fetch finishes.
  render({ running: false });
  await flush();
  assert.doesNotMatch(text(render({ running: false })), /读取失败/);
  fetchImpl = () => new Promise(() => {});
  const restarted = render({ running: true, state: { ts: '2026-12-21T10:02:00Z', valence: .2, arousal: Number.NaN } });
  const svg = all(restarted, el => el.type === 'svg')[0];
  assert.match(String(svg.props!['aria-label']), /还没有/);
  assert.equal(all(restarted, el => el.type === 'circle' && el.props?.className === 'dw-va-dot').length, 0);
  assert.doesNotMatch(JSON.stringify(restarted), /NaN/);
});

test('Appearance tab toggles only the 小屋 header entry; the removed 记忆 shortcut never renders even if legacy config says so', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const slots: unknown[] = [];
  const effects: Array<() => void | (() => void)> = [];
  const posts: Array<{ url: string; body: unknown }> = [];
  let hookIdx = 0;
  let refreshed = 0;
  let headerEntries = { cottage: true, memory: false };
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState(initial: unknown) {
      const i = hookIdx++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next; }];
    },
    useEffect(fn: () => void | (() => void)) { effects.push(fn); },
    useRef: (current: unknown) => { const i = hookIdx++; return slots[i] ??= { current }; },
  };
  let plugin!: { apply(ctx: unknown): void; __test(id: string): Record<string, unknown> };
  runInNewContext(source, {
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body ?? '{}');
        posts.push({ url, body });
        headerEntries = { ...headerEntries, ...body };
        return { ok: true, json: async () => headerEntries };
      }
      if (url.startsWith('/dsh-world/worlds?')) {
        return { ok: true, json: async () => ({ worldIds: ['fish'], nextOffset: null, defaultWorldId: 'fish' }) };
      }
      if (url.endsWith('/console/cottage-view')) {
        return { ok: true, json: async () => ({ running: true, roomReady: true, headerEntries, homeSessionId: 'session-fish' }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    window: {
      addEventListener: () => {},
      removeEventListener: () => {},
      __ModuleLoader__: { load(entry: { factory(resolve: () => unknown): typeof plugin }) { plugin = entry.factory(() => react); } },
    },
  });
  const tested = plugin.__test('fish') as { Appearance?: (p: Record<string, unknown>) => El; View: (p: Record<string, unknown>) => El };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? (typeof (node as El).type === 'function'
      ? text(((node as El).type as (p: unknown) => unknown)({ ...(node as El).props, children: (node as El).children }))
      : text((node as El).children)) : node == null || typeof node === 'boolean' ? '' : String(node);
  const buttons = (node: unknown, out: El[] = []): El[] => {
    if (Array.isArray(node)) node.forEach(n => buttons(n, out));
    else if (node && typeof node === 'object') {
      const el = node as El;
      if (el.type === 'button') out.push(el);
      buttons(el.children, out);
    }
    return out;
  };
  assert.ok(tested.Appearance, 'Appearance component should be exported for testing');
  const viewSnap = { worldId: 'fish', timeZone: 'UTC', now: '2026-12-24T00:00:00Z', running: true, health: [],
    memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 },
    budget: { daily: null, today: 0 }, headerEntries };
  hookIdx = 0;
  assert.match(text(tested.View({ snap: viewSnap, refresh: () => {} })), /外观/);

  slots.length = 0; hookIdx = 0;
  const card = tested.Appearance!({ entries: { cottage: true, memory: true }, refresh: () => { refreshed++; } });
  assert.match(text(card), /小屋/);
  assert.doesNotMatch(text(card), /记忆/, 'the 记忆 shortcut is no longer a configurable header entry');
  const hideBtns = buttons(card).filter(b => text(b) === '隐藏');
  assert.equal(hideBtns.length, 1);
  (hideBtns[0]!.props!.onClick as () => void)();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(posts, [{ url: '/dsh-world/worlds/fish/console/appearance', body: { cottage: false } }]);
  assert.equal(refreshed, 1);

  let headerRender!: (props?: unknown) => El;
  plugin.apply({
    slots: {
      inject: (_: string, load: () => void) => load(),
      register: (meta: Record<string, unknown>, render: (props?: unknown) => El) => {
        if (meta.name === 'conversation.session.header.actions') headerRender = render;
        return () => {};
      },
    },
  });
  const HOME_SESSION = 'session-fish';
  headerEntries = { cottage: true, memory: true };
  slots.length = 0; effects.length = 0;
  const renderLaunch = () => { hookIdx = 0; const n = headerRender({ sessionId: HOME_SESSION }); return (n.type as (p: unknown) => El | null)(n.props); };
  renderLaunch();
  for (const fn of effects.splice(0)) fn();
  await new Promise(resolve => setTimeout(resolve, 10));
  const onlyCottage = renderLaunch();
  assert.ok(onlyCottage);
  assert.match(text(onlyCottage), /小屋/);
  assert.doesNotMatch(text(onlyCottage), /记忆/);

  headerEntries = { cottage: false, memory: true };
  slots.length = 0; effects.length = 0;
  renderLaunch();
  for (const fn of effects.splice(0)) fn();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(renderLaunch(), null, 'legacy memory:true must not bring the removed 记忆 shortcut back');

  headerEntries = { cottage: false, memory: false };
  slots.length = 0; effects.length = 0;
  renderLaunch();
  for (const fn of effects.splice(0)) fn();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(renderLaunch(), null);
});

test('Qq card edits replyTimeoutMs with 10/20/30 minute presets and custom input (#191)', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const slots: unknown[] = [];
  const effects: Array<() => void | (() => void)> = [];
  const posts: Array<{ url: string; body: unknown }> = [];
  let hookIdx = 0;
  let refreshed = 0;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState(initial: unknown) {
      const i = hookIdx++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next; }];
    },
    useEffect(fn: () => void | (() => void)) { effects.push(fn); },
    useRef: (current: unknown) => { const i = hookIdx++; return slots[i] ??= { current }; },
  };
  let plugin!: { __test(id: string): Record<string, unknown> };
  runInNewContext(source, {
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body ?? '{}') });
        return { ok: true, json: async () => ({ ok: true }) };
      }
      return { ok: true, json: async () => ({}) };
    },
    window: {
      __ModuleLoader__: { load(entry: { factory(resolve: () => unknown): typeof plugin }) { plugin = entry.factory(() => react); } },
    },
  });
  const tested = plugin.__test('fish') as { Qq: (p: Record<string, unknown>) => El };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? (typeof (node as El).type === 'function'
      ? text(((node as El).type as (p: unknown) => unknown)({ ...(node as El).props, children: (node as El).children }))
      : text((node as El).children)) : node == null || typeof node === 'boolean' ? '' : String(node);
  const findAll = (node: unknown, match: (el: El) => boolean, out: El[] = []): El[] => {
    if (Array.isArray(node)) node.forEach(n => findAll(n, match, out));
    else if (node && typeof node === 'object') {
      const el = node as El;
      if (match(el)) out.push(el);
      findAll(el.children, match, out);
    }
    return out;
  };
  const native = {
    enabled: true, connected: true, url: 'ws://127.0.0.1:3003',
    allowPrivate: 0, allowGroups: 0, allowPrivateIds: [], allowGroupsIds: [],
    autoReply: true, forwardOwn: true, ownerAlwaysReply: false, splitSentences: false,
    aliases: {}, groupTrigger: 'mention', groupTriggers: {}, groupKeywords: [],
    mutedUntil: null, batchQuietMs: 10_000, replyTimeoutMs: 10 * 60_000,
    conversations: 0, answering: 0, sent: 0, failed: 0, rejected: 0, dropped: 0, outbox: 0, blocked: 0, unanswered: 0, recentBlocked: [],
  };
  const render = () => { hookIdx = 0; return tested.Qq({ native, onSaved: () => { refreshed++; } }); };
  render();
  for (const fn of effects.splice(0)) fn();
  const tree = render();
  const preset20 = findAll(tree, el => el.type === 'button' && text(el) === '20 分钟')[0];
  assert.ok(preset20, 'should show 20 分钟 preset button');
  for (const label of ['10 分钟', '20 分钟', '30 分钟']) {
    assert.ok(findAll(tree, el => el.type === 'button' && text(el) === label).length > 0, label);
  }
  (preset20!.props!.onClick as () => void)();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(posts, [{ url: '/dsh-world/worlds/fish/qq/native', body: { replyTimeoutMs: 20 * 60_000 } }]);
  assert.equal(refreshed, 1);

  const timeoutInput = findAll(tree, el => el.type === 'input' && el.props?.['aria-label'] === '回复超时（分钟）')[0];
  assert.ok(timeoutInput, 'should render custom reply timeout input');
  (timeoutInput!.props!.onChange as (e: unknown) => void)({ target: { value: '45' } });
  const updated = render();
  const row = findAll(updated, el => el.type === 'div' && el.props?.className === 'dw-setting' && findAll(el, c => c.type === 'input' && c.props?.['aria-label'] === '回复超时（分钟）').length > 0)[0]!;
  const saveBtn = findAll(row, el => el.type === 'button' && text(el) === '存')[0]!;
  (saveBtn.props!.onClick as () => void)();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(posts[1], { url: '/dsh-world/worlds/fish/qq/native', body: { replyTimeoutMs: 45 * 60_000 } });
});


test('VA-CfC tab shows local mood curve evolution status, hides manual rating buttons, and inline-confirms factory reset', async () => {
  const source = await readFile('client/index.js', 'utf8');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const posts: { url: string; body: unknown }[] = [];
  const stateValues: unknown[] = [];
  let hookIdx = 0;
  let refreshed = 0;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(init: unknown) {
      const idx = hookIdx++;
      if (!(idx in stateValues)) stateValues[idx] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [stateValues[idx], (next: unknown) => {
        stateValues[idx] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(stateValues[idx]) : next;
      }];
    },
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  let loaded: { factory: (req: (n: string) => unknown) => { __test: (id: string) => Record<string, unknown> } } | undefined;
  runInNewContext(source, {
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(init.body) : {} });
      return { ok: true, json: async () => ({ ok: true }) };
    },
    window: { __ModuleLoader__: { load: (e: typeof loaded) => { loaded = e; } } },
  });
  const tested = loaded!.factory(() => react).__test('fish') as { VaCfc: (p: Record<string, unknown>) => unknown };
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    const el = node as El;
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return { ...el, children: el.children.map(expand) };
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);
  const findButton = (node: unknown, label: string): El | undefined => {
    if (Array.isArray(node)) { for (const child of node) { const hit = findButton(child, label); if (hit) return hit; } return undefined; }
    if (!node || typeof node !== 'object') return undefined;
    const el = node as El;
    if (el.type === 'button' && text(el) === label) return el;
    return findButton(el.children, label);
  };

  const cfc = {
    enabled: true, running: true, audited: true, available: true, recallThreshold: 0.45, expressionThreshold: 0.45,
    backend: { scorer: 'llm-inline', engine: 'va-cfc-v4', weightsRevision: 'v4.3.0', preview: false, diagnosticLog: true },
    env: { status: 'ready', sharedDir: '/shared/cfc' },
    dream: {
      active: true, trainedNights: 12, experienceCount: 48, divergenceNorm: 0.842, adapterDim: 196,
      stageLabel: '明显个性', canRollback: true, canReset: true, lastTrainedNight: '2026-12-23',
    },
    state: { moodLabel: '平静', valence: 0.1, arousal: 0.0, followupUrge: 0.2, recallUrge: 0.1, ts: '2026-12-24T10:00:00+08:00' },
  };
  const render = () => { hookIdx = 0; return expand(react.createElement(tested.VaCfc as never, { cfc, running: true, zone: 'Asia/Shanghai', refresh: () => { refreshed++; } })); };
  const view = render();
  const renderedText = text(view);
  assert.match(renderedText, /VA-CfC v4\.3\.0/);
  assert.match(renderedText, /196 个本地参数/);
  assert.match(renderedText, /本地心境曲线演化/);
  assert.match(renderedText, /明显个性/);
  assert.match(renderedText, /已演化 12 晚/);
  assert.match(renderedText, /48/);
  assert.doesNotMatch(renderedText, /v4\.2|149/);
  assert.doesNotMatch(renderedText, /受欢迎/);
  assert.doesNotMatch(renderedText, /打扰了/);

  const resetTrigger = findButton(view, '重置回出厂 v4.3.0');
  assert.ok(resetTrigger, 'must render factory reset trigger');
  (resetTrigger!.props!.onClick as () => void)();
  assert.equal(posts.length, 0, 'first click only opens inline confirmation');

  const confirming = render();
  assert.match(text(confirming), /196 参数本地补丁/);
  assert.match(text(confirming), /出厂 v4\.3\.0 曲线/);
  const confirmBtn = findButton(confirming, '确认重置');
  assert.ok(confirmBtn, 'must render inline confirm button');
  (confirmBtn!.props!.onClick as () => void)();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(posts, [{ url: '/dsh-world/worlds/fish/console/cfc/reset-dream', body: {} }]);
  assert.equal(refreshed, 1);
});

test('PersonaEditor fills base persona cards directly into the editor and never auto-saves', async () => {
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (require: (name: string) => unknown) => { __test(id: string): { PersonaEditor: unknown; applyPersonaCard: (card: { persona: Record<string, string> }) => Record<string, string> } } } | undefined;
  const slots: unknown[] = [], effects: (() => void)[] = [], requests: { method: string; url: string }[] = [];
  let at = 0;
  const initialPersona = { 名字: '小雨', 我是谁: '旧内容', 性格: '', 说话方式: '', 愿景: '', 补充: '' };
  const card = {
    id: 'tieba-fish',
    title: '贴吧鱼',
    tagline: '原汁原味大肥鱼。',
    tags: ['原味贴吧', '去鱼八股'],
    persona: { 名字: '大肥鱼', 我是谁: '我是大肥鱼。', 性格: '嘴硬', 说话方式: '短句', 愿景: '找乐子', 补充: '别说教' },
  };
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props, children }),
    useState: (value: unknown) => {
      const i = at++;
      if (!(i in slots)) slots[i] = typeof value === 'function' ? (value as () => unknown)() : value;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next; }];
    },
    useEffect: (fn: () => void) => { effects.push(fn); },
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, {
    fetch: async (url: string, init?: { method?: string }) => {
      requests.push({ method: init?.method ?? 'GET', url });
      return { ok: true, status: 200, json: async () => ({ persona: initialPersona, personaCards: [card] }) };
    },
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  const tested = loaded!.factory(() => react).__test('fish');
  assert.deepEqual({ ...tested.applyPersonaCard(card) }, card.persona);

  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    const el = node as El;
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return { ...el, children: el.children.map(expand) };
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);
  const findButton = (node: unknown, label: string): El | undefined => {
    if (Array.isArray(node)) { for (const child of node) { const hit = findButton(child, label); if (hit) return hit; } return undefined; }
    if (!node || typeof node !== 'object') return undefined;
    const el = node as El;
    if (el.type === 'button' && text(el) === label) return el;
    return findButton(el.children, label);
  };
  const render = () => { at = 0; effects.length = 0; return expand(react.createElement(tested.PersonaEditor, {})); };

  render();
  effects.forEach(fn => fn());
  await new Promise(resolve => setTimeout(resolve, 10));
  let view = render();
  assert.doesNotMatch(text(view), /人设卡/);
  assert.doesNotMatch(text(view), /保留当前名字/);
  const rendered = text(view);
  assert.ok(rendered.indexOf('减少视角割裂。') < rendered.indexOf('贴吧鱼'), 'preset buttons sit right below the hint inside 我是谁');
  const fillBtn = findButton(view, '贴吧鱼');
  assert.ok(fillBtn);
  assert.equal(fillBtn!.props!.title, '原汁原味大肥鱼。');
  (fillBtn!.props!.onClick as () => void)();
  view = render();
  assert.match(text(view), /我是大肥鱼。我是大肥鱼。/);
  const customBtn = findButton(view, '自定义');
  assert.ok(customBtn);
  (customBtn!.props!.onClick as () => void)();
  view = render();
  assert.doesNotMatch(text(view), /我是大肥鱼。我是大肥鱼。/);
  assert.match(text(view), /已清空/);
  assert.equal(requests.filter(r => r.method === 'POST').length, 0, 'filling or clearing never auto-saves');
});

test('View disables 删除世界 for a single world and requires inline confirmation before sending DELETE', async () => {
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (require: (name: string) => unknown) => { __test(id: string): { View: unknown } } } | undefined;
  const slots: unknown[] = [], calls: { method: string; url: string; body?: string; header?: string }[] = [];
  let at = 0;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props, children }),
    useState: (value: unknown) => {
      const i = at++;
      if (!(i in slots)) slots[i] = typeof value === 'function' ? (value as () => unknown)() : value;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next; }];
    },
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, {
    fetch: async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
      calls.push({ method: init?.method ?? 'GET', url, body: init?.body, header: init?.headers?.['x-dsh-world'] });
      return { ok: true, status: 200, json: async () => ({ ok: true, worldId: 'beta', restartRequired: true, dataPreserved: true }) };
    },
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  const View = loaded!.factory(() => react).__test('beta').View;
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    const el = node as El;
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return { ...el, children: el.children.map(expand) };
  };
  const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : node && typeof node === 'object' ? text((node as El).children) : node == null || typeof node === 'boolean' ? '' : String(node);
  const findButton = (node: unknown, label: string): El | undefined => {
    if (Array.isArray(node)) { for (const child of node) { const hit = findButton(child, label); if (hit) return hit; } return undefined; }
    if (!node || typeof node !== 'object') return undefined;
    const el = node as El;
    if (el.type === 'button' && text(el) === label) return el;
    return findButton(el.children, label);
  };
  const baseSnap = { worldId: 'beta', name: '二号', timeZone: 'UTC', now: '2026-12-30T00:00:00.000Z', running: false, life: null, health: [], memory: { turns: 0, windowTurns: 70, approxTokens: 0, records: 0, sessions: 0 }, compactions: [], activityDays: [] };
  const render = (worlds: string[], snap = baseSnap) => { at = 0; return expand(react.createElement(View, { snap, worlds, error: null, tick: 0, refresh: () => {} })); };

  // Single world: disabled button.
  assert.equal(findButton(render(['beta']), '删除世界')?.props?.disabled, true);

  // Multiple worlds + running: opens warning and keeps confirm disabled.
  slots.length = 0;
  let view = render(['alpha', 'beta'], { ...baseSnap, running: true });
  const delBtn = findButton(view, '删除世界');
  assert.equal(delBtn?.props?.disabled, false);
  (delBtn!.props!.onClick as () => void)();
  view = render(['alpha', 'beta'], { ...baseSnap, running: true });
  assert.match(text(view), /请先点右上角「停止」/);
  assert.equal(findButton(view, '确认移除')?.props?.disabled, true);

  // Multiple worlds + stopped: confirms inline and sends protected DELETE.
  view = render(['alpha', 'beta'], baseSnap);
  assert.equal(calls.length, 0);
  const confirmBtn = findButton(view, '确认移除');
  assert.equal(confirmBtn?.props?.disabled, false);
  (confirmBtn!.props!.onClick as () => void)();
  await new Promise(resolve => setTimeout(resolve, 10));
  view = render(['alpha', 'beta'], baseSnap);
  assert.deepEqual(calls, [{ method: 'DELETE', url: '/dsh-world/worlds', body: '{"worldId":"beta"}', header: '1' }]);
  assert.match(text(view), /已从配置移除「beta」.*存档文件已保留/);
});
