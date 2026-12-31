import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

type El = { type: unknown; props: Record<string, any> | null; children: unknown[] };

function makeReact() {
  const slots: unknown[] = [];
  const effects: Array<() => void | (() => void)> = [];
  let cursor = 0;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props, children }),
    useState(init: unknown) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next; }];
    },
    useEffect(fn: () => void | (() => void)) { effects.push(fn); },
    useRef(current: unknown) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current };
      return slots[i];
    },
  };
  return {
    react,
    begin() { cursor = 0; },
    reset() { slots.length = 0; effects.length = 0; cursor = 0; },
    flushEffects() { for (const fn of effects.splice(0)) fn(); },
  };
}

function collectText(node: unknown): string {
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (node && typeof node === 'object') {
    const el = node as El;
    if (el.type === 'style') return '';
    return typeof el.type === 'function'
      ? collectText((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }))
      : collectText(el.children);
  }
  return node == null || typeof node === 'boolean' ? '' : String(node);
}

function findAll(node: unknown, pred: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach(n => findAll(n, pred, out));
  else if (node && typeof node === 'object') {
    const el = node as El;
    if (pred(el)) out.push(el);
    findAll(el.children, pred, out);
  }
  return out;
}

test('handbook CSS injected by ensureHandbookStyle is strictly scoped to .dw-handbook-paper / .dw-handbook-host', async () => {
  const source = await readFile('client/index.js', 'utf8');
  const tags: Array<{ id: string; textContent: string }> = [];
  const doc = {
    documentElement: { className: '', getAttribute: () => null },
    body: { className: '', getAttribute: () => null },
    head: { appendChild: (el: { id: string; textContent: string }) => { tags.push(el); return el; } },
    getElementById: (id: string) => tags.find(t => t.id === id) || null,
    createElement: () => ({ id: '', textContent: '' }),
  };
  const r = makeReact();
  let plugin!: { __test(worldId: string): Record<string, any> };
  runInNewContext(source, {
    document: doc,
    window: { __ModuleLoader__: { load(entry: { factory(resolve: () => unknown): typeof plugin }) { plugin = entry.factory(() => r.react); } } },
  });
  const tested = plugin.__test('fish');
  tested.ensureHandbookStyle();
  assert.equal(tags.length, 6, 'all 6 handbook stylesheets should be injected lazily');
  for (const tag of tags) {
    const bare = tag.textContent.match(/\.dw-page(?!\.dw-handbook-(?:paper|host)\b)(?![A-Za-z0-9_-])/g);
    assert.equal(bare, null, `${tag.id} leaked unscoped .dw-page selector: ${String(bare)}`);
    const bareRoot = tag.textContent.match(/(^|[,}])\s*\.dw-settings-root\b/gm);
    assert.equal(bareRoot, null, `${tag.id} leaked unscoped .dw-settings-root selector`);
  }
});

test('external View stays flat 16 tabs while HandbookView renders 5-group nav and 心境', async () => {
  const source = await readFile('client/index.js', 'utf8');
  const r = makeReact();
  let plugin!: { __test(worldId: string): Record<string, any> };
  runInNewContext(source, {
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    window: { __ModuleLoader__: { load(entry: { factory(resolve: () => unknown): typeof plugin }) { plugin = entry.factory(() => r.react); } } },
  });
  const tested = plugin.__test('fish');
  const snap = {
    worldId: 'fish',
    timeZone: 'UTC',
    now: '2026-12-31T00:00:00Z',
    running: true,
    health: [],
    memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0, enabled: true },
    budget: { daily: null, today: 0 },
    cfc: { enabled: true },
    headerEntries: { cottage: true, memory: true },
  };

  r.reset();
  const flat = tested.View({ snap, worlds: ['fish'], refresh: () => {} });
  const flatNav = findAll(flat, el => el.type === 'nav');
  assert.equal(flatNav.length, 1);
  assert.equal(flatNav[0]!.props?.className, 'dw-tabs');
  assert.equal(findAll(flat, el => el.props?.className === 'dw-bigtags').length, 0);
  assert.match(collectText(flatNav[0]), /VA-CfC/);
  assert.match(collectText(flatNav[0]), /手机端/);
  assert.match(collectText(flatNav[0]), /实时语音/);

  r.reset();
  const hb = tested.HandbookView({ snap, worlds: ['fish'], refresh: () => {}, appearance: 'paper', onAppearanceChange: () => {} });
  const bigNav = findAll(hb, el => el.props?.className === 'dw-bigtags');
  assert.equal(bigNav.length, 1);
  assert.deepEqual(
    (bigNav[0]!.children.flat() as El[]).map(btn => collectText(btn.children[1])),
    ['概览', '人设', '记忆与对话', '连接', '系统'],
  );
  const grouped = tested.consoleGroups(snap, { refresh: () => {} }, [['overview', '概览'], ['persona', '人设'], ['prompt', '世界提示词'], ['records', '记录'], ['archive', '档案'], ['photos', '相册'], ['cfc', 'VA-CfC'], ['voice', '实时语音'], ['phone', '手机端'], ['appearance', '外观']]);
  const memoryGroup = grouped.groups.find((g: any) => g.id === 'memory');
  const connectGroup = grouped.groups.find((g: any) => g.id === 'connect');
  assert.ok(memoryGroup.items.some((i: any) => i.key === 'cfc' && i.label === '心境'));
  assert.ok(connectGroup.items.some((i: any) => i.key === 'phone' && i.label === '手机端'));
  assert.ok(connectGroup.items.some((i: any) => i.key === 'voice' && i.label === '实时语音'));
});

test('cottage bed callback opens CottageSettingsWindow instead of switching the external sidebar panel', async () => {
  const source = await readFile('client/index.js', 'utf8');
  const r = makeReact();
  let selectPanelCalls = 0;
  let plugin!: { apply(ctx: unknown): void };
  runInNewContext(source, {
    fetch: async (url: string) => {
      if (url.startsWith('/dsh-world/worlds?')) return { ok: true, json: async () => ({ worldIds: ['fish'], nextOffset: null, defaultWorldId: 'fish' }) };
      if (url.endsWith('/console/cottage-view')) return { ok: true, json: async () => ({ running: true, homeSessionId: 'home-1', roomReady: true, headerEntries: { cottage: true, memory: true } }) };
      return { ok: true, json: async () => ({}) };
    },
    document: {
      documentElement: { className: '', getAttribute: () => null },
      body: { className: '', getAttribute: () => null },
      head: { appendChild: (el: unknown) => el },
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '' }),
    },
    window: {
      addEventListener: () => {},
      removeEventListener: () => {},
      __ModuleLoader__: { load(entry: { factory(resolve: () => unknown): typeof plugin }) { plugin = entry.factory(() => r.react); } },
    },
  });
  let headerRender!: () => El;
  plugin.apply({
    inject: (_deps: string[], fn: (scoped: unknown) => void) => fn({ layout: { selectPanel: () => { selectPanelCalls++; } } }),
    slots: {
      inject: (_: string, load: () => void) => load(),
      register: (meta: Record<string, unknown>, render: () => El) => {
        if (meta.name === 'conversation.session.header.actions') headerRender = render;
        return () => {};
      },
    },
  });
  r.reset();
  const renderLaunch = () => { r.begin(); const n = headerRender(); return (n.type as (p: unknown) => El)(n.props); };
  const initial = renderLaunch();
  assert.ok(initial);
  const cottageBtn = findAll(initial, el => el.type === 'button' && collectText(el) === '小屋')[0];
  assert.ok(cottageBtn);
  cottageBtn!.props!.onClick();

  const withCottage = renderLaunch();
  const cottageDialog = withCottage.children.find((c: any) => c && typeof c === 'object' && typeof c.type === 'function' && c.type.name === 'CottageWindow') as El;
  assert.ok(cottageDialog, 'clicking 小屋 opens CottageWindow');
  cottageDialog.props!.onOpenWorldSettings('fish');

  const withSettings = renderLaunch();
  const settingsDialog = withSettings.children.find((c: any) => c && typeof c === 'object' && typeof c.type === 'function' && c.type.name === 'CottageSettingsWindow') as El;
  assert.ok(settingsDialog, 'clicking bed opens CottageSettingsWindow');
  assert.equal(settingsDialog.props!.worldId, 'fish');
  assert.equal(selectPanelCalls, 0, 'bed must not navigate away to the external sidebar panel');
});
