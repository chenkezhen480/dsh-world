import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const coreRoot = join(repoRoot, 'packages', 'core');

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTs(full, out);
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

const FORBIDDEN_IMPORTS = [
  /ecosystem\//i,
  /cottage\//i,
  /listen_song/i,
  /memoryStarmap/i,
  /dsh-world-room/i,
  /^ws$/,
];

test('packages/core/src has zero reverse imports into ecosystem, cottage, listen_song, starmap, or ws', () => {
  const srcRoot = join(coreRoot, 'src');
  const files = walkTs(srcRoot);
  assert.ok(files.length > 40, 'core source tree must be populated');
  const violations: string[] = [];
  const importRe = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(text))) {
      const spec = match[1]!;
      if (FORBIDDEN_IMPORTS.some(pattern => pattern.test(spec))) {
        violations.push(`${relative(coreRoot, file)} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Forbidden imports inside packages/core/src:\n${violations.join('\n')}`);
});

test('packages/core/package.json stays lean with zero channel dependencies or heavy assets', () => {
  const pkg = JSON.parse(readFileSync(join(coreRoot, 'package.json'), 'utf8')) as {
    name: string;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    files?: string[];
  };
  assert.equal(pkg.name, 'dsh-world-core');
  assert.ok(!('ws' in (pkg.dependencies ?? {})), 'core must not depend on ws');
  assert.ok(!('dsh-world-room' in (pkg.peerDependencies ?? {})), 'core must not declare dsh-world-room peer');
  const files = (pkg.files ?? []).join('\n');
  assert.doesNotMatch(files, /starmap|kde-wayland|wechat|listen_song/i, 'core package files exclude ecosystem assets');
  for (const required of [
    join(coreRoot, 'templates', 'world-prompt.md'),
    join(coreRoot, 'templates', 'alarm.md'),
    join(coreRoot, 'cordis.patch.yml'),
  ]) {
    assert.ok(existsSync(required), `missing required core asset: ${relative(coreRoot, required)}`);
  }
});

test('packages/core/client/index.js registers dsh-world-core with the five settings groups, archive/photos entries, no ecosystem slots, and keeps archive/photo/diary components', () => {
  const clientFile = join(coreRoot, 'client', 'index.js');
  assert.ok(existsSync(clientFile), 'packages/core/client/index.js must be built');
  const source = readFileSync(clientFile, 'utf8');
  let loaded: { id: string; factory: (require: (name: string) => unknown) => { inject: string[]; apply(ctx: unknown): void; __test(id: string): { View: unknown } } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, {
    fetch: async () => { throw new Error('unexpected fetch'); },
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  assert.equal(loaded?.id, 'dsh-world-core');
  const plugin = loaded!.factory(name => { assert.equal(name, 'react'); return react; });
  const registered: { meta: Record<string, unknown> }[] = [];
  plugin.apply({
    slots: {
      inject: (_name: string, register: () => unknown) => register(),
      register: (meta: Record<string, unknown>) => { registered.push({ meta }); return () => {}; },
    },
  });
  assert.deepEqual(
    registered.map(item => `${String(item.meta.name)}:${String(item.meta.id ?? item.meta.key)}`),
    ['main:world-console', 'sidebar.panellist:world-console'],
    'core client registers only main + sidebar world-console slots and no cottage slots',
  );
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join(' ');
    if (typeof node !== 'object') return String(node);
    const el = node as { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const tested = plugin.__test('solo') as {
    View: unknown;
    TAB_GROUPS: Array<{ id: string; label: string }>;
    CORE_TABS: Array<[string, string]>;
    overviewSections: (snap: unknown, props: unknown) => Array<{ key: string; label: string; node: unknown }>;
    consoleGroups: (snap: unknown, props: unknown, tabs: unknown) => { groups: Array<{ id: string; label: string; items: Array<{ key: string; label: string; tab?: string }> }> };
    MemorySearch: unknown;
    PhotoAlbum: unknown;
    Diary: unknown;
  };
  const baseSnap = { worldId: 'solo', timeZone: 'UTC', now: '2026-12-18T00:00:00.000Z', running: false, name: '小核', life: null, health: [], memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 } };
  const allOverviewText = (snap: unknown) => text(tested.overviewSections(snap, { refresh: () => {} }).map(item => item.node));
  assert.deepEqual(Array.from(tested.TAB_GROUPS, g => g.id), ['overview', 'persona', 'memory', 'connect', 'system']);
  assert.deepEqual(Array.from(tested.TAB_GROUPS, g => g.label), ['概览', '人设', '记忆与对话', '连接', '系统']);
  const defaultView = text(react.createElement(tested.View as never, {
    snap: baseSnap,
    error: null,
    tick: 0,
    refresh: () => {},
  }));
  for (const group of ['概览', '人设', '记忆与对话', '系统']) {
    assert.ok(defaultView.includes(group), `core console must include five-group tab: ${group}`);
  }
  assert.ok(!defaultView.includes('连接'), 'core-only bundle has no ecosystem channels, so 连接 stays empty');
  assert.deepEqual(Array.from(tested.CORE_TABS, tab => tab[0]), ['overview', 'persona', 'prompt', 'records', 'archive', 'photos', 'cfc'], 'CORE_TABS keeps the archive and album reading tabs');
  const consoleIndex = tested.consoleGroups(baseSnap, { refresh: () => {} }, tested.CORE_TABS);
  const memoryGroup = consoleIndex.groups.find(g => g.id === 'memory')!;
  const memoryKeys = memoryGroup.items.map(item => item.key);
  assert.ok(memoryKeys.includes('archive'), '档案入口在「记忆与对话」组可见');
  assert.ok(memoryKeys.includes('photos'), '相册入口在「记忆与对话」组可见');
  assert.equal(memoryGroup.items.find(item => item.key === 'archive')!.label, '档案');
  assert.equal(memoryGroup.items.find(item => item.key === 'photos')!.label, '相册');
  assert.equal(memoryGroup.items.find(item => item.key === 'archive')!.tab, 'archive', '档案分项调度回原 archive 页签');
  assert.equal(memoryGroup.items.find(item => item.key === 'photos')!.tab, 'photos', '相册分项调度回原 photos 页签');
  assert.equal(typeof tested.MemorySearch, 'function', '档案组件保留');
  assert.equal(typeof tested.PhotoAlbum, 'function', '相册组件保留');
  assert.equal(typeof tested.Diary, 'function', '日记组件保留');
  assert.match(source, /renderTab === 'archive' \? h\(MemorySearch/);
  assert.match(source, /renderTab === 'photos' \? h\(PhotoAlbum/);
  assert.match(source, /var CORE_TABS = \[\['overview', '概览'\], \['persona', '人设'\], \['prompt', '世界提示词'\], \['records', '记录'\], \['archive', '档案'\], \['photos', '相册'\], \['cfc', '心境'\]\]/);
  const cfc = { experimental: true, enabled: false, running: false, audited: false, routeAudited: false, available: true, recallThreshold: 0.45, expressionThreshold: 0.45, env: { status: 'missing', sharedDir: '/tmp' } };
  const expText = allOverviewText({ ...baseSnap, running: true, cfc });
  assert.ok(expText.includes('VA-CfC'), 'casual cfc state still renders through Health');
  for (const excluded of ['小屋', 'QQ', '微信', '手机端', '我的电脑', '信箱', '阳台']) {
    assert.ok(!defaultView.includes(excluded), `core console must NOT include ecosystem tab/card: ${excluded}`);
    assert.ok(!allOverviewText({ ...baseSnap, running: true, cfc }).includes(excluded), `core console must NOT include ecosystem tab/card: ${excluded}`);
  }
  const telText = allOverviewText({
    ...baseSnap,
    running: true,
    telemetry: { enabled: true, noticeDismissed: true, disabledByEnv: false, disabledByConfig: false, dailyYuan: 1.5, monthlyYuan: 4.2 },
  });
  assert.ok(telText.includes('匿名使用统计') && telText.includes('重置 ID') && telText.includes('关闭'), 'core console must expose permanent telemetry toggle and ID reset');
  assert.ok(!telText.includes('「外观」页'), 'core console must not direct users to ecosystem-only Appearance tab');
});
