import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { consoleSources, estimateTokens } from 'dsh-world-core/internal/console/snapshot';
import { consoleRoute, handleConsole, type ConsoleActions, type ConsoleSources } from 'dsh-world-core/internal/console/routes';
import { PERSONA_LAYERS, type Persona } from 'dsh-world-core/internal/persona';
import { PERSONA_CARDS } from 'dsh-world-core/internal/personaCards';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorldSwitch, DEFAULT_COLD_HOURS, DEFAULT_INBOX_IGNORE, DEFAULT_MEMORY_TURNS } from 'dsh-world-core/internal/worldSwitch';
import { isWeather, WEATHERS } from '../src/cottage/life.ts';

const sources: ConsoleSources = {
  snapshot: async () => ({ worldId: 'jingjing' }),
  activity: (day, outsideOnly) => [{ day, outsideOnly }],
  diary: date => date === '2026-10-23' ? '他去上班了。' : undefined,
  diaryDates: () => ({ dates: ['2026-10-23'], nextCursor: null }),
};
function fakeActions() {
  const calls: string[] = [];
  const persona = Object.fromEntries(PERSONA_LAYERS.map(layer => [layer, ''])) as Persona;
  const actions: ConsoleActions = {
    start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); },
    applyHome: action => { calls.push(action); return undefined; },
    restoreCompactionPreset: async () => { calls.push('restore-compaction-preset'); },
    prompts: () => ({ persona, personaCards: PERSONA_CARDS, selfMaxChars: 5000, wikiCatalogMaxChars: 3000, worldPrompt: { text: 'T', custom: false, managed: true, legacyFiles: [] } }),
    setSelfMaxChars: maxChars => maxChars,
    setWikiCatalogMaxChars: maxChars => maxChars,
    savePersona: layers => { calls.push(`persona:${JSON.stringify(layers)}`); },
    setTurnPrompt: text => { calls.push(`turn-prompt:${text}`); return text; },
    setDailyBudget: yuan => { calls.push(`budget:${yuan}`); },
    setMemoryTurns: turns => { calls.push(`memory:${turns}`); },
    setMemoryBlock: limits => { calls.push(`memory-block:${JSON.stringify(limits)}`); },
    setColdHours: hours => { calls.push(`cold:${hours}`); },
    setMemoryEnabled: on => { calls.push(`memory-enabled:${on}`); },
    setArchiveScope: scope => { calls.push(`scope:${scope}`); return scope === 'workspace'; },
    setWorkspacePermission: permission => { calls.push(`permission:${permission}`); },
    setCompactAfterReview: on => { calls.push(`compact-after-review:${on}`); },
    setContinuityCompaction: on => { calls.push(`continuity-compaction:${on}`); },
    setSchedule: next => { calls.push(`schedule:${JSON.stringify(next)}`); },
    setModules: async modules => { calls.push(`modules:${JSON.stringify(modules)}`); return undefined; },
    setCottageWeather: weather => {
      if (!isWeather(weather)) return `weather 只能是 ${Object.keys(WEATHERS).join('、')}`;
      calls.push(`weather:${weather}`);
      return undefined;
    },
    showComputer: async () => { calls.push('show-computer'); return undefined; },
    installRoom: async () => { calls.push('install-room'); return undefined; },
    uninstallRoom: async () => { calls.push('uninstall-room'); return undefined; },
    restartWechatAdapter: async () => { calls.push('adapter-restart'); return true; },
    setWechatSettings: next => { calls.push(`wechat:${JSON.stringify(next)}`); },
    setInboxSettings: settings => { calls.push(`inbox:${JSON.stringify(settings)}`); },
  };
  return { actions, calls };
}
const get = (url: string, actions = fakeActions().actions) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'GET', url, write: false });

test('a room gesture is scoped to the world and requires a protected write', async () => {
  const prefix = '/dsh-world/worlds/fish';
  const events: unknown[][] = [];
  const actions = { ...fakeActions().actions, roomActivity: (...event: unknown[]) => events.push(event) };
  const client = 'a'.repeat(32);
  const request = { method: 'POST', url: prefix + '/console/room/activity', write: true, body: { client, sequence: 1, active: true } };
  assert.equal((await handleConsole(prefix, sources, actions, { ...request, write: false })).status, 403);
  assert.equal((await handleConsole(prefix, sources, actions, { ...request, body: { ...request.body, sequence: 0 } })).status, 400);
  assert.equal((await handleConsole(prefix, sources, actions, request)).status, 200);
  assert.deepEqual(events, [[client, 1, true]]);
});

test('the turn prompt saves and clears through the console without changing another setting', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-world-turn-prompt-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const power = createWorldSwitch(root);
  const actions = { ...fakeActions().actions, setTurnPrompt: power.setTurnPrompt };
  const post = (text: unknown) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/turn-prompt', write: true, body: { text } });
  assert.equal(power.turnPrompt(), '');
  power.setMemoryTurns(60);
  assert.equal((await post(42)).status, 400);
  const turnPrompt = '就事论事。\n用短句。';
  assert.deepEqual(await post(` ${turnPrompt}\n`), { status: 200, body: { ok: true, turnPrompt } });
  assert.equal(createWorldSwitch(root).turnPrompt(), turnPrompt);
  assert.deepEqual(await post(' \n '), { status: 200, body: { ok: true, turnPrompt: '' } });
  const reopened = createWorldSwitch(root);
  assert.equal(reopened.turnPrompt(), '');
  assert.equal(reopened.memoryTurns(), 60);
});

test('world settings distinguish the first activation from a pause across restarts, even without an archive', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-world-activation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  createWorldSwitch(root).setMemoryTurns(60);
  const world = createWorldSwitch(root);
  assert.equal(world.start(() => false), 'first');
  assert.equal(world.resumeAt(), undefined);
  world.stop();

  const reopened = createWorldSwitch(root);
  assert.equal(reopened.running(), false);
  assert.equal(reopened.start(() => false), 'resume');
  assert.equal(reopened.memoryTurns(), 60);
  assert.ok(Number.isSafeInteger(reopened.resumeAt()));
  assert.equal(createWorldSwitch(root).resumeAt(), reopened.resumeAt());
});

test('album metadata is paginated and image bytes stay in a same-origin no-store endpoint', async () => {
  const image = { ref: { mediaType: 'image/png' }, data: new Uint8Array([1, 2, 3, 4]) };
  const view = { ...sources, photos: (limit: number, offset: number) => ({ photos: [], total: 0, hasMore: false, limit, offset }), photo: (id: string) => id === 'kept' ? image as never : undefined };
  const request = { method: 'GET', url: '/dsh-world/worlds/fish/console/photos?limit=12&offset=24', write: false };
  assert.deepEqual((await handleConsole('/dsh-world/worlds/fish', view, fakeActions().actions, request)).body, { photos: [], total: 0, hasMore: false, limit: 12, offset: 24 });
  for (const query of ['limit=0', 'limit=101', 'offset=-1']) assert.equal((await handleConsole('/dsh-world/worlds/fish', view, fakeActions().actions, { ...request, url: '/dsh-world/worlds/fish/console/photos?' + query })).status, 400);
  const route = consoleRoute('/dsh-world/worlds/fish', view, fakeActions().actions);
  for (const cross of [false, true]) {
    let status = 0, headers: Record<string, unknown> = {}, bytes: unknown;
    await route.handler({ method: 'GET', url: '/dsh-world/worlds/fish/console/photo?id=kept', headers: { host: 'localhost', ...(cross ? { 'sec-fetch-site': 'cross-site' } : {}) } } as never,
      { writeHead(code: number, value: Record<string, unknown>) { status = code; headers = value; }, end(value: unknown) { bytes = value; } } as never);
    assert.equal(status, cross ? 403 : 200);
    if (!cross) { assert.equal(headers['content-type'], 'image/png'); assert.equal(headers['cache-control'], 'no-store'); assert.deepEqual(bytes, image.data); }
  }
});

test('QQ dependency preparation can report a successful installation requiring restart', async () => {
  const reply = await handleConsole('/dsh-world/worlds/fish', sources, { ...fakeActions().actions, setModules: async () => ({ restartRequired: true, message: 'SDK 已安装，请重启 DSH' }) }, { method: 'POST', url: '/dsh-world/worlds/fish/console/modules', write: true, body: { qq: true } });
  assert.equal(reply.status, 200); assert.deepEqual(reply.body, { ok: true, restartRequired: true, message: 'SDK 已安装，请重启 DSH' });
});

test('applying settings and compacting the home are separate protected console actions', async () => {
  const { actions, calls } = fakeActions();
  const request = { method: 'POST', url: '/dsh-world/worlds/fish/console/apply-home', headers: { 'x-dsh-world': '1', 'content-type': 'application/json' }, body: '{}' };
  for (const headers of [{ 'content-type': 'application/json' }, { ...request.headers, 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await run(sources, { ...request, headers }, actions)).status, 403);
    assert.equal((await run(sources, { ...request, url: request.url.replace('apply-home', 'compact-home'), headers }, actions)).status, 403);
  }
  assert.deepEqual(calls, []);
  assert.equal((await run(sources, request, actions)).status, 200);
  assert.equal((await run(sources, { ...request, url: request.url.replace('apply-home', 'compact-home') }, actions)).status, 200);
  assert.deepEqual(calls, ['apply', 'compact']);
  const refused = await run(sources, request, { ...actions, applyHome: () => '请先启动世界生活线' });
  assert.equal(refused.status, 400); assert.equal(JSON.parse(refused.body!).error, '请先启动世界生活线');
});

test('console reads are JSON views', async () => {
  assert.deepEqual(await get('/dsh-world/worlds/fish/console/snapshot'), { status: 200, body: { worldId: 'jingjing' } });
  assert.deepEqual(await get('/dsh-world/worlds/fish/console/activity?day=2026-10-23&outside=1'), { status: 200, body: [{ day: '2026-10-23', outsideOnly: true }] });
  assert.equal((await get('/dsh-world/worlds/fish/console/diary')).status, 404);
  assert.deepEqual(await get('/dsh-world/worlds/fish/console/diary?date=2026-10-23'), { status: 200, body: { date: '2026-10-23', text: '他去上班了。' } });
  assert.equal((await get('/dsh-world/worlds/fish/console/diary?date=../x')).status, 404);
  assert.equal(((await get('/dsh-world/worlds/fish/console/prompts')).body as { worldPrompt: { text: string } }).worldPrompt.text, 'T');
  assert.ok(((await get('/dsh-world/worlds/fish/console/prompts')).body as { personaCards: { id: string }[] }).personaCards.some(c => c.id === 'tieba-fish'));
  for (const url of ['/dsh-world/worlds/fish/console/nope', '/dsh-world/worlds/fishX/console/snapshot', '/other']) assert.equal((await get(url)).status, 404, url);
});

test('diary dates are paged outside the snapshot and a newer entry does not shift the next page', async t => {
  const diaryDir = mkdtempSync(join(tmpdir(), 'dsh-console-diary-'));
  t.after(() => rmSync(diaryDir, { recursive: true, force: true }));
  const dates = Array.from({ length: 29 }, (_, index) => `2026-11-${String(29 - index).padStart(2, '0')}`);
  for (const date of dates) writeFileSync(join(diaryDir, `${date}.md`), date);
  const src = consoleSources({
    ctx: { agents: { get: () => undefined } } as never, config: { worldId: 'fish', timeZone: 'UTC' } as never,
    archive: { stats: () => ({ records: 0, sessions: 0 }) } as never,
    names: () => ({ companion: '小鱼', partner: '伙伴' }), life: () => undefined, diaryDir,
    running: () => true, dailyBudget: () => undefined, memoryBlock: () => 0, faults: () => [],
  });
  const prefix = '/dsh-world/worlds/fish';
  const read = (path: string) => handleConsole(prefix, src, fakeActions().actions, { method: 'GET', url: `${prefix}/console/${path}`, write: false });
  assert.deepEqual(await read('diary-dates'), { status: 200, body: { dates: dates.slice(0, 14), nextCursor: dates[13] } });
  assert.equal(Object.hasOwn((await read('snapshot')).body as object, 'diaryDates'), false);
  writeFileSync(join(diaryDir, '2026-12-01.md'), 'new');
  assert.deepEqual(await read(`diary-dates?before=${dates[13]}`), { status: 200, body: { dates: dates.slice(14, 28), nextCursor: dates[27] } });
  assert.deepEqual(await read(`diary-dates?before=${dates[27]}`), { status: 200, body: { dates: dates.slice(28), nextCursor: null } });
  assert.equal((await read('diary-dates?before=../outside')).status, 400);
  assert.deepEqual((await read(`diary?date=${dates[28]}`)).body, { date: dates[28], text: dates[28] });
});

test('archive scope exposes only home and workspace and returns restart status', async () => {
  const { actions, calls } = fakeActions();
  const post = (scope: unknown) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/archive-scope', write: true, body: { scope } });
  assert.deepEqual(await post('workspace'), { status: 200, body: { ok: true, restartRequired: true } });
  assert.deepEqual(await post('home'), { status: 200, body: { ok: true, restartRequired: false } });
  for (const scope of ['all', 'world', '', null, undefined]) assert.equal((await post(scope)).status, 400);
  assert.deepEqual(calls, ['scope:workspace', 'scope:home']);
});

test('the compact-after-review switch is a boolean write that survives a restart and is on until turned off', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-compact-review-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { actions, calls } = fakeActions();
  const post = (on: unknown) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/compact-after-review', write: true, body: { on } });
  assert.equal((await post(true)).status, 200); assert.equal((await post(false)).status, 200);
  for (const bad of ['true', 1, null, undefined]) assert.equal((await post(bad)).status, 400, String(bad));
  assert.deepEqual(calls, ['compact-after-review:true', 'compact-after-review:false']);
  const power = createWorldSwitch(dir);
  assert.equal(power.compactAfterReview(), true, 'on for a world that never said otherwise');
  power.setCompactAfterReview(false);
  assert.equal(createWorldSwitch(dir).compactAfterReview(), false);
  assert.equal(JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')).compactAfterReview, false);
  power.setCompactAfterReview(true);
  assert.equal(createWorldSwitch(dir).compactAfterReview(), true);
  assert.ok(!('compactAfterReview' in JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'))), 'on is the absence of the key');
});

test('the memoryEnabled master switch validates booleans, persists false in world.json, and defaults on', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-memory-enabled-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { actions, calls } = fakeActions();
  const post = (enabled: unknown) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/memory', write: true, body: { enabled } });
  assert.equal((await post(false)).status, 200);
  assert.equal((await post(true)).status, 200);
  for (const bad of ['false', 0, null]) assert.equal((await post(bad)).status, 400, String(bad));
  assert.deepEqual(calls, ['memory-enabled:false', 'memory-enabled:true']);
  const power = createWorldSwitch(dir);
  assert.equal(power.memoryEnabled(), true, 'enabled by default');
  power.setMemoryEnabled(false);
  assert.equal(createWorldSwitch(dir).memoryEnabled(), false);
  assert.equal(JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')).memoryEnabled, false);
  power.setMemoryEnabled(true);
  assert.equal(createWorldSwitch(dir).memoryEnabled(), true);
  assert.ok(!('memoryEnabled' in JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'))), 'on is the absence of the key');
});

test('the continuityCompaction switch validates booleans, defaults off, and persists true in world.json (#250)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-continuity-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { actions, calls } = fakeActions();
  const post = (on: unknown) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/continuity-compaction', write: true, body: { on } });
  assert.equal((await post(true)).status, 200);
  assert.equal((await post(false)).status, 200);
  for (const bad of ['true', 1, null, undefined]) assert.equal((await post(bad)).status, 400, String(bad));
  assert.deepEqual(calls, ['continuity-compaction:true', 'continuity-compaction:false']);
  const power = createWorldSwitch(dir);
  assert.equal(power.continuityCompaction(), false, 'off by default');
  power.setContinuityCompaction(true);
  assert.equal(createWorldSwitch(dir).continuityCompaction(), true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')).continuityCompaction, true);
  power.setContinuityCompaction(false);
  assert.equal(createWorldSwitch(dir).continuityCompaction(), false);
  assert.ok(!('continuityCompaction' in JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'))), 'off is the absence of the key');
});

test('after the upgrade her browser and her use of the computer stay as they really were: a config line taken out still means no', async t => {
  const world = (stored: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), 'dw-legacy-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'world.json'), JSON.stringify({ running: true, ...stored }));
    return dir;
  };
  const both = { computerEnabled: true, desktopEnabled: true };
  const kept = createWorldSwitch(world(both), 'workspace', '09:00', { computer: true, desktop: true });
  assert.deepEqual([kept.computerEnabled(), kept.desktopEnabled()], [true, true], 'allowed in the config and switched on: on');
  const revoked = world(both);
  const removed = createWorldSwitch(revoked, 'workspace', '09:00', { computer: true });
  assert.deepEqual([removed.computerEnabled(), removed.desktopEnabled()], [true, false], 'desktop: true taken out: her use of the computer is off');
  assert.deepEqual([createWorldSwitch(revoked).computerEnabled(), createWorldSwitch(revoked).desktopEnabled()], [true, false], 'settled once: the config lines can go now');
  const off = createWorldSwitch(world(both), 'workspace', '09:00', { computer: false, desktop: true });
  assert.deepEqual([off.computerEnabled(), off.desktopEnabled()], [false, false], 'computer: false: neither, since one runs inside the other');
  const later = world({});
  createWorldSwitch(later).setModules({ computer: true });
  assert.equal(createWorldSwitch(later, 'workspace', '09:00', {}).computerEnabled(), true, 'switched on from the console after the upgrade: the config has no say');
  const fresh = world({});
  createWorldSwitch(fresh);
  assert.ok(!('consoleSwitchesOnly' in JSON.parse(readFileSync(join(fresh, 'world.json'), 'utf8'))), 'nothing on, nothing written');
});

test('the review and morning times are HH:MM writes that survive a restart; empty goes back to 23:00 and the configured morning', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-schedule-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { actions, calls } = fakeActions();
  const post = (body: Record<string, unknown>) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/schedule', write: true, body });
  assert.equal((await post({ review: '00:30', wake: '07:15' })).status, 200);
  assert.equal((await post({ wake: null })).status, 200);
  for (const bad of [{}, { review: '24:00' }, { review: '9:00' }, { wake: '07:60' }, { wake: 730 }, { review: '' }]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  assert.deepEqual(calls, ['schedule:{"review":"00:30","wake":"07:15"}', 'schedule:{"wake":null}']);
  const power = createWorldSwitch(dir, 'workspace', '08:00');
  assert.deepEqual([power.reviewTime(), power.wakeTime()], ['23:00', '08:00'], 'a world that never set them keeps 23:00 and the configured morning');
  power.setSchedule({ review: '00:30', wake: '07:15' });
  const again = createWorldSwitch(dir, 'workspace', '08:00');
  assert.deepEqual([again.reviewTime(), again.wakeTime()], ['00:30', '07:15']);
  again.setSchedule({ wake: null });
  assert.deepEqual([again.reviewTime(), again.wakeTime()], ['00:30', '08:00'], 'a field left out stays');
  again.setSchedule({ review: '23:00' });
  const stored = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'));
  assert.ok(!('reviewTime' in stored) && !('wakeTime' in stored), 'the defaults are the absence of the keys');
});

test('workspace permission writes accept the host catalog and reject invalid or unauthorized requests without changing settings', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-permission-route-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  power.setWorkspacePermission('danger-full-access');
  let attempted = 0;
  const actions = { ...fakeActions().actions, setWorkspacePermission(permission: string) {
    attempted++;
    if (!['danger-full-access', 'custom-read-only'].includes(permission)) throw new Error(`未知工作区权限：${permission}`);
    power.setWorkspacePermission(permission);
  } };
  const request = { method: 'POST', url: '/dsh-world/worlds/fish/console/workspace-permission', headers: { 'x-dsh-world': '1', 'content-type': 'application/json' }, body: JSON.stringify({ permission: 'custom-read-only' }) };
  for (const headers of [{ 'content-type': 'application/json' }, { ...request.headers, 'content-type': 'text/plain' }, { ...request.headers, 'sec-fetch-site': 'cross-site' }, { ...request.headers, host: 'rebind.example' }]) {
    assert.equal((await run(sources, { ...request, headers }, actions)).status, 403);
  }
  assert.equal(attempted, 0);
  for (const permission of [null, undefined, false, 1, {}, [], '', '  ']) {
    assert.equal((await run(sources, { ...request, body: JSON.stringify({ permission }) }, actions)).status, 400);
  }
  assert.equal(attempted, 0, 'malformed permissions never reach the host action');
  const unknown = await run(sources, { ...request, body: JSON.stringify({ permission: 'unknown' }) }, actions);
  assert.equal(unknown.status, 400);
  assert.deepEqual(JSON.parse(unknown.body!), { error: '未知工作区权限：unknown' });
  assert.equal(createWorldSwitch(dir).workspacePermission(), 'danger-full-access');
  const saved = await run(sources, request, actions);
  assert.equal(saved.status, 200); assert.deepEqual(JSON.parse(saved.body!), { ok: true });
  assert.equal(createWorldSwitch(dir).workspacePermission(), 'custom-read-only');
});

test('workspace permission defaults to the existing home permission, persists and preserves state when the atomic write fails', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-permission-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  assert.equal(power.workspacePermission(), 'danger-full-access');
  power.setMemoryTurns(60);
  power.setWorkspacePermission('custom-read-only');
  assert.equal(power.workspacePermission(), 'custom-read-only');
  assert.equal(createWorldSwitch(dir).workspacePermission(), 'custom-read-only');
  assert.equal(createWorldSwitch(dir).memoryTurns(), 60);
  const file = join(dir, 'world.json'), before = readFileSync(file, 'utf8');
  for (const permission of [undefined, null, 1, {}, '', '  ']) {
    assert.throws(() => power.setWorkspacePermission(permission as never), /非空字符串/);
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  const original = join(dir, 'original-world.json');
  renameSync(file, original);
  mkdirSync(file);
  try { assert.throws(() => power.setWorkspacePermission('workspace-write')); }
  finally { rmdirSync(file); renameSync(original, file); }
  assert.equal(power.workspacePermission(), 'custom-read-only');
  assert.equal(readFileSync(file, 'utf8'), before, 'the prior settings survive an unsuccessful replacement');
  for (const permission of [null, 3, '', '  ']) {
    writeFileSync(file, JSON.stringify({ running: false, workspacePermission: permission }));
    assert.equal(createWorldSwitch(dir).workspacePermission(), 'danger-full-access');
  }
});
test('the console can restart the plugin-managed adapter, and says so when there is none', async () => {
  const { actions, calls } = fakeActions();
  const post = (a: ConsoleActions) => handleConsole('/dsh-world/worlds/fish', sources, a, { method: 'POST', url: '/dsh-world/worlds/fish/console/wechat-adapter', write: true, body: {} });
  assert.equal((await post(actions)).status, 200);
  assert.deepEqual(calls, ['adapter-restart']);
  assert.equal((await post({ ...actions, restartWechatAdapter: async () => false })).status, 400);
  assert.equal((await handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/wechat-adapter', write: false, body: {} })).status, 403);
});
test('the module switches take booleans, say what they change, and report why a module cannot be switched', async () => {
  const { actions, calls } = fakeActions();
  const post = (body: Record<string, unknown>, a: ConsoleActions = actions) => handleConsole('/dsh-world/worlds/fish', sources, a, { method: 'POST', url: '/dsh-world/worlds/fish/console/modules', write: true, body });
  assert.equal((await post({ wechat: false })).status, 200);
  assert.equal((await post({ wechat: true, qq: false })).status, 200);
  for (const body of [{}, { wechat: 'yes' }, { qq: 1 }]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.deepEqual(calls, ['modules:{"wechat":false}', 'modules:{"wechat":true,"qq":false}']);
  const refused = await post({ qq: true }, { ...actions, setModules: async () => '没有配置 QQ 桥目录' });
  assert.deepEqual(refused, { status: 400, body: { error: '没有配置 QQ 桥目录' } });
});
test('wechat settings validate their range and keep omitted fields', async () => {
  const { actions, calls } = fakeActions();
  const post = (body: Record<string, unknown>) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/wechat', write: true, body });
  assert.equal((await post({ contextMessages: 12, bufferSeconds: 1.5 })).status, 200);
  assert.equal((await post({ contextMessages: null })).status, 200);
  assert.equal((await post({ partner: 'wxid_partner' })).status, 200);
  assert.equal((await post({ partner: null })).status, 200);
  for (const body of [{}, { contextMessages: 0 }, { contextMessages: 21 }, { contextMessages: 2.5 }, { bufferSeconds: -1 }, { bufferSeconds: 31 }, { bufferSeconds: '3' }, { partner: 'family@chatroom' }, { partner: '' }, { partner: 42 }]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.deepEqual(calls, ['wechat:{"context":12,"bufferSeconds":1.5}', 'wechat:{"context":null}', 'wechat:{"partner":"wxid_partner"}', 'wechat:{"partner":null}']);
});
test('WeChat and QQ both start off in a new world; a world that already ran WeChat keeps it on; an explicit choice is written and survives a restart', t => {
  const fresh = mkdtempSync(join(tmpdir(), 'dsh-world-modules-')); t.after(() => rmSync(fresh, { recursive: true, force: true }));
  assert.deepEqual([createWorldSwitch(fresh).wechatEnabled(), createWorldSwitch(fresh).qqEnabled()], [false, false], 'nothing is on until someone turns it on');

  // A world from before the switch defaulted to off: it never stored a choice, but its WeChat module has run.
  const used = mkdtempSync(join(tmpdir(), 'dsh-world-modules-')); t.after(() => rmSync(used, { recursive: true, force: true }));
  writeFileSync(join(used, 'wechat-outbox.sqlite'), '');
  const power = createWorldSwitch(used);
  assert.deepEqual([power.wechatEnabled(), power.qqEnabled()], [true, false], 'an upgrade does not switch off a WeChat that was in use');
  power.setModules({ wechat: false });
  assert.deepEqual([createWorldSwitch(used).wechatEnabled(), createWorldSwitch(used).qqEnabled()], [false, false], 'turning it off sticks although the module has run before');
  power.setModules({ qq: true });
  assert.deepEqual([createWorldSwitch(used).wechatEnabled(), createWorldSwitch(used).qqEnabled()], [false, true], 'a switch left out keeps its value');
  power.setModules({ wechat: true });
  assert.deepEqual(JSON.parse(readFileSync(join(used, 'world.json'), 'utf8')), { running: false, wechatEnabled: true, qqEnabled: true });
  power.setModules({ qq: false });
  assert.deepEqual(JSON.parse(readFileSync(join(used, 'world.json'), 'utf8')), { running: false, wechatEnabled: true });
});
test('wechat settings default to 8 and 3, persist, and return to default', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-wechat-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  assert.deepEqual([power.wechatContext(), power.wechatBufferSeconds()], [5, 3]);
  power.setWechat({ context: 12, bufferSeconds: 0 });
  const again = createWorldSwitch(dir);
  assert.deepEqual([again.wechatContext(), again.wechatBufferSeconds()], [12, 0]);
  again.setWechat({ context: null });
  assert.deepEqual([createWorldSwitch(dir).wechatContext(), createWorldSwitch(dir).wechatBufferSeconds()], [5, 0]);
  again.setWechat({ bufferSeconds: 3 });
  assert.equal('wechatBufferSeconds' in JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')), false);
  assert.equal(again.wechatPartner(), undefined, 'nobody on WeChat is the partner until it is chosen');
  again.setWechat({ partner: 'wxid_partner' });
  assert.equal(createWorldSwitch(dir).wechatPartner(), 'wxid_partner');
  createWorldSwitch(dir).setWechat({ context: 7 });
  assert.equal(createWorldSwitch(dir).wechatPartner(), 'wxid_partner', 'changing another WeChat setting keeps it');
  createWorldSwitch(dir).setWechat({ partner: null });
  assert.equal('wechatPartner' in JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')), false);
});
test('console writes need the write mark, and change only what they name', async () => {
  const { actions, calls } = fakeActions();
  const post = (url: string, body?: Record<string, unknown>, write = true) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url, write, body });
  assert.equal((await post('/dsh-world/worlds/fish/console/start', {}, false)).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await post('/dsh-world/worlds/fish/console/start', {})).status, 200);
  assert.equal((await post('/dsh-world/worlds/fish/console/stop', {})).status, 200);
  assert.equal((await post('/dsh-world/worlds/fish/console/persona', { 名字: '小鱼', 性格: '嘴硬' })).status, 200);
  assert.equal((await post('/dsh-world/worlds/fish/console/persona', { 名字: 3 })).status, 400);
  assert.equal((await post('/dsh-world/worlds/fish/console/persona', { 年龄: '3' })).status, 400, 'only known layers');
  assert.equal((await post('/dsh-world/worlds/fish/console/world-prompt', { text: '我的模板' })).status, 404);
  assert.equal((await post('/dsh-world/worlds/fish/console/budget', { daily: 5 })).status, 200);
  assert.equal((await post('/dsh-world/worlds/fish/console/budget', { daily: null })).status, 200);
  for (const daily of [-1, '5', undefined]) assert.equal((await post('/dsh-world/worlds/fish/console/budget', { daily })).status, 400, String(daily));
  assert.equal((await post('/dsh-world/worlds/fish/console/memory', { turns: 60 })).status, 200);
  assert.equal((await post('/dsh-world/worlds/fish/console/memory', { turns: null })).status, 200);
  for (const turns of [0, 1.5, '60', undefined]) assert.equal((await post('/dsh-world/worlds/fish/console/memory', { turns })).status, 400, String(turns));
  assert.equal((await post('/dsh-world/worlds/fish/console/memory', { coldHours: 12 })).status, 200);
  assert.equal((await post('/dsh-world/worlds/fish/console/memory', { coldHours: null })).status, 200);
  for (const coldHours of [0, 721, 1.5, '12']) assert.equal((await post('/dsh-world/worlds/fish/console/memory', { coldHours })).status, 400, String(coldHours));
  assert.equal((await post('/dsh-world/worlds/fish/console/nope', {})).status, 404);
  assert.deepEqual(calls, ['start', 'stop', 'persona:{"名字":"小鱼","性格":"嘴硬"}', 'budget:5', 'budget:undefined', 'memory:60', 'memory:undefined', 'cold:12', 'cold:undefined']);
  const del = await handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'DELETE', url: '/dsh-world/worlds/fish/console/snapshot', write: false });
  assert.equal(del.status, 405); assert.equal(del.headers?.allow, 'GET, POST');
});
test('token estimate weights CJK characters and fullwidth forms separately', () => {
  assert.equal(estimateTokens('鲸鲸鲸鲸鲸'), 3);
  assert.equal(estimateTokens('abcdefg'), 2);
  assert.equal(estimateTokens('，。'), estimateTokens('鲸鲸'));
});

function fakeRes() {
  const out: { status?: number; headers?: Record<string, string>; body?: string } = {};
  return { out, res: { writeHead: (status: number, headers: Record<string, string>) => { out.status = status; out.headers = headers; }, end: (body: string) => { out.body = body; } } as never };
}
async function run(src: ConsoleSources, req: { method?: string; url?: string; headers?: Record<string, string>; body?: string }, actions = fakeActions().actions) {
  const { out, res } = fakeRes();
  const stream = Object.assign(Readable.from(req.body === undefined ? [] : [Buffer.from(req.body)]), { method: req.method ?? 'GET', url: req.url ?? '/', headers: { host: 'localhost:3080', ...req.headers } });
  await consoleRoute('/dsh-world/worlds/fish', src, actions).handler(stream as never, res);
  return out;
}
test('consoleRoute sets JSON, no-store and no CORS headers', async () => {
  const out = await run(sources, { url: '/dsh-world/worlds/fish/console/snapshot' });
  assert.equal(out.status, 200);
  assert.equal(out.headers!['content-type'], 'application/json; charset=utf-8');
  assert.equal(out.headers!['cache-control'], 'no-store');
  assert.ok(!Object.keys(out.headers!).some(k => k.toLowerCase() === 'access-control-allow-origin'));
  assert.deepEqual(JSON.parse(out.body!), { worldId: 'jingjing' });
});
test('consoleRoute rejects cross-site requests, and writes without the header or a JSON body', async () => {
  const { actions, calls } = fakeActions();
  assert.equal((await run(sources, { url: '/dsh-world/worlds/fish/console/snapshot', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await run(sources, { url: '/dsh-world/worlds/fish/console/snapshot', headers: { host: 'rebind.example' } })).status, 403, 'DNS rebinding: same-origin to the browser, another name');
  for (const host of ['127.0.0.1:3080', 'LOCALHOST', '[::1]:3080']) assert.equal((await run(sources, { url: '/dsh-world/worlds/fish/console/snapshot', headers: { host } })).status, 200, host);
  const { out, res } = fakeRes();
  await consoleRoute('/dsh-world/worlds/fish', sources, fakeActions().actions, ['dsh.lan']).handler(Object.assign(Readable.from([]), { method: 'GET', url: '/dsh-world/worlds/fish/console/snapshot', headers: { host: 'DSH.lan:8443' } }) as never, res);
  assert.equal(out.status, 200, 'a name listed in allowedHosts, behind a proxy');
  const write = { 'x-dsh-world': '1', 'content-type': 'application/json' };
  assert.equal((await run(sources, { method: 'POST', url: '/dsh-world/worlds/fish/console/start', headers: { 'content-type': 'application/json' }, body: '{}' }, actions)).status, 403, 'no write header');
  assert.equal((await run(sources, { method: 'POST', url: '/dsh-world/worlds/fish/console/start', headers: { 'x-dsh-world': '1', 'content-type': 'text/plain' }, body: '{}' }, actions)).status, 403, 'a form post');
  assert.equal((await run(sources, { method: 'POST', url: '/dsh-world/worlds/fish/console/start', headers: { ...write, 'sec-fetch-site': 'cross-site' }, body: '{}' }, actions)).status, 403);
  assert.equal((await run(sources, { method: 'POST', url: '/dsh-world/worlds/fish/console/start', headers: write, body: '[]' }, actions)).status, 400);
  assert.deepEqual(calls, []);
  assert.equal((await run(sources, { method: 'POST', url: '/dsh-world/worlds/fish/console/start', headers: write, body: '{}' }, actions)).status, 200);
  assert.deepEqual(calls, ['start']);
});
test('consoleRoute hides errors behind a generic 500', async () => {
  const out = await run({ ...sources, snapshot: async () => { throw new Error('secret C:\\path'); } }, { url: '/dsh-world/worlds/fish/console/snapshot' });
  assert.equal(out.status, 500);
  assert.deepEqual(JSON.parse(out.body!), { error: 'internal error' });
  const failing = { ...fakeActions().actions, start: async () => { throw new Error('boom'); } };
  assert.equal((await run(sources, { method: 'POST', url: '/dsh-world/worlds/fish/console/start', headers: { 'x-dsh-world': '1', 'content-type': 'application/json' }, body: '{}' }, failing)).body, '{"error":"internal error"}');
});
test('the snapshot is cached and shared between concurrent polls until invalidated, and has the same shape while stopped', async () => {
  let computed = 0; let running = true;
  const life = { snapshot: () => { computed++; return { homeSessionId: 'home', alarm: undefined, review: undefined, faults: [] }; } };
  let presetEngine: { compactNow(): void; compactWhole?(): void } | undefined = { compactNow() {} };
  const ctx = { agents: { get: () => ({ status: 'idle' }) }, get: (name: string) => name === 'agentPresets' ? { serviceFor: () => presetEngine } : undefined };
  const archive = { readPage: async () => ({ records: [], nextCursor: undefined }), readTurn: async () => [], stats: () => ({ records: 0, sessions: 0 }) };
  const src = consoleSources({
    ctx: ctx as never, config: { worldId: 'w', timeZone: 'UTC' } as never, archive: archive as never,
    names: () => ({ companion: '小鱼', partner: '伙伴' }), life: () => running ? life as never : undefined, diaryDir: 'Z:/no/such/dir', running: () => running, dailyBudget: () => 3, memoryBlock: () => 50, faults: () => ['桥坏了'],
  });
  const [a, b] = await Promise.all([src.snapshot(), src.snapshot()]);
  await src.snapshot();
  assert.equal(computed, 1); assert.equal(a, b);
  assert.deepEqual((a as { running: boolean; name: string; health: string[] }), { ...(a as object), running: true, name: '小鱼', health: ['桥坏了'] });
  assert.equal((a as { homeCompaction: unknown }).homeCompaction, 'host');
  presetEngine = { compactNow() {}, compactWhole() {} }; src.invalidate();
  assert.equal((await src.snapshot() as { homeCompaction: unknown }).homeCompaction, 'world');
  presetEngine = undefined; src.invalidate();
  assert.equal((await src.snapshot() as { homeCompaction: unknown }).homeCompaction, 'unavailable');
  running = false; src.invalidate();
  const stopped = await src.snapshot() as { running: boolean; life: unknown; memory: { windowTurns: number } };
  assert.equal(stopped.running, false); assert.equal(stopped.life, null); assert.equal(stopped.memory.windowTurns, 50);
  assert.deepEqual((stopped as unknown as { budget: unknown }).budget, { daily: 3, today: null });
  assert.equal((stopped as unknown as { workspace: unknown }).workspace, null);
});

test('the memory card reports what the next block holds with either allocation, even if the note file cannot be read', async () => {
  let lines: () => Promise<string[]> = async () => Array.from({ length: 50 }, (_, i) => `- 2026-11-29 21:00 第 ${i + 1} 条`);
  let setting: number | { notes: number; turns: number } = 60;
  const archive = { readPage: async () => ({ records: [], nextCursor: undefined }), readTurn: async () => [], stats: () => ({ records: 0, sessions: 0, retiredNotes: 7 }) };
  const src = consoleSources({
    ctx: { agents: { get: () => undefined } } as never, config: { worldId: 'w', timeZone: 'UTC' } as never, archive: archive as never,
    names: () => ({ companion: '小鱼', partner: '伙伴' }), life: () => undefined, diaryDir: 'Z:/no/such/dir', running: () => true, dailyBudget: () => undefined, memoryBlock: () => setting, faults: () => [],
    notes: { file: 'C:/w/room/note.md', lines: () => lines(), add: async () => ({ count: 0, time: '' }) },
  });
  const readMemory = async () => (await src.snapshot() as { memory: { notes: unknown; block: unknown; windowTurns: number; retiredNotes: number; chatChars?: number; catalogChars?: number; notesChars?: number } }).memory;
  const memory = await readMemory();
  assert.deepEqual(memory.notes, { file: 'C:/w/room/note.md', inBlock: 40 }, '60 places keep 20 turns, so 40 of her 50 notes');
  assert.deepEqual(memory.block, { limits: { notes: 40, turns: 20 }, maxNotes: 80, custom: false });
  assert.equal(memory.retiredNotes, 7);
  assert.equal(memory.chatChars, 0);
  assert.equal(memory.catalogChars, 0);
  assert.ok((memory.notesChars ?? 0) > 0, 'reports note section character count (#200)');
  setting = { notes: 10, turns: 5 };
  src.invalidate();
  const custom = await readMemory();
  assert.deepEqual(custom.block, { limits: { notes: 10, turns: 5 }, maxNotes: 80, custom: true });
  assert.deepEqual(custom.notes, { file: 'C:/w/room/note.md', inBlock: 10 });
  assert.equal(custom.windowTurns, 15);
  lines = async () => { throw new Error('C:/w/room/note.md：不是有效的 UTF-8 文本'); };
  src.invalidate();
  assert.deepEqual((await readMemory()).notes, { file: 'C:/w/room/note.md', inBlock: 0, failure: 'C:/w/room/note.md：不是有效的 UTF-8 文本' });
});

test('snapshot workspace permissions follow the host catalog and refresh after invalidation', async () => {
  let defaultPermission = 'custom-read-only';
  const src = consoleSources({
    ctx: { agents: { get: () => undefined } } as never, config: { worldId: 'w', timeZone: 'UTC' } as never,
    archive: { readPage: async () => ({ records: [], nextCursor: undefined }), readTurn: async () => [], stats: () => ({ records: 0, sessions: 0 }) } as never,
    names: () => ({ companion: '小鱼', partner: '伙伴' }), life: () => undefined, diaryDir: 'Z:/no/such/dir', running: () => false,
    dailyBudget: () => undefined, memoryBlock: () => 200, faults: () => [],
    workspacePermissions: () => ({ defaultPermission, options: [{ value: 'custom-read-only', name: '自定义只读', description: '读取项目' }, { value: 'workspace-write', name: '工作区写入' }] }),
  });
  assert.deepEqual((await src.snapshot() as { workspace: unknown }).workspace, { defaultPermission: 'custom-read-only', options: [{ value: 'custom-read-only', name: '自定义只读', description: '读取项目' }, { value: 'workspace-write', name: '工作区写入' }] });
  defaultPermission = 'workspace-write'; src.invalidate();
  assert.equal((await src.snapshot() as { workspace: { defaultPermission: string } }).workspace.defaultPermission, 'workspace-write');
});

test('the memory window is kept in world.json, defaults to 30 notes and 40 messages and preserves legacy totals', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-switch-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  assert.equal(power.memoryTurns(), DEFAULT_MEMORY_TURNS);
  assert.deepEqual(power.memoryBlock(), { notes: 30, turns: 40 });
  power.setMemoryTurns(60);
  assert.equal(createWorldSwitch(dir).memoryTurns(), 60);
  power.setMemoryTurns(undefined);
  assert.equal(createWorldSwitch(dir).memoryTurns(), 70);
  assert.equal('memoryTurns' in JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')), false, 'the default is not written out');
  // A count someone chose stays theirs when the default moves (it was 200 before 0.8.6).
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ running: false, memoryTurns: 200 }));
  assert.equal(createWorldSwitch(dir).memoryTurns(), 200);
});

test('saving memory block limits persists the pair and rejects partial or out-of-range updates', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-switch-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ running: true, memoryTurns: 60, coldHours: 12 }));
  const power = createWorldSwitch(dir);
  const actions = { ...fakeActions().actions, setMemoryBlock: power.setMemoryBlock };
  const prefix = '/dsh-world/worlds/fish';
  const save = (limits: unknown) => handleConsole(prefix, sources, actions, { method: 'POST', url: prefix + '/console/memory-block', body: { limits }, write: true });
  assert.equal((await save({ notes: 0, turns: 36 })).status, 200);
  for (const limits of [{ notes: 2 }, { notes: 81, turns: 2 }, { notes: 2, turns: -1 }]) {
    assert.equal((await save(limits)).status, 400);
  }
  const reopened = createWorldSwitch(dir);
  assert.deepEqual(reopened.memoryBlock(), { notes: 0, turns: 36 });
  assert.equal(reopened.coldHours(), 12);
  assert.equal((await save(null)).status, 200);
  assert.deepEqual(createWorldSwitch(dir).memoryBlock(), { notes: 30, turns: 40 });
  assert.equal(createWorldSwitch(dir).coldHours(), 12);
});

test('saving the self limit validates the input and overrides profile settings after a restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-switch-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configured = { selfMaxChars: 7200 };
  const power = createWorldSwitch(dir, 'workspace', '09:00', configured);
  const actions = { ...fakeActions().actions, setSelfMaxChars: power.setSelfMaxChars };
  const prefix = '/dsh-world/worlds/fish';
  const save = (selfMaxChars: unknown) => handleConsole(prefix, sources, actions, { method: 'POST', url: prefix + '/console/self-limit', body: { selfMaxChars }, write: true });
  assert.equal(power.selfMaxChars(), 7200);
  assert.deepEqual((await save(3200)).body, { ok: true, selfMaxChars: 3200 });
  for (const invalid of [0, -1, 1.5, '3200', null]) assert.equal((await save(invalid)).status, 400);
  assert.equal(createWorldSwitch(dir, 'workspace', '09:00', configured).selfMaxChars(), 3200);
});

test('the wiki catalog limit defaults to 3000 and can be saved independently of the self limit', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-switch-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(createWorldSwitch(dir).wikiCatalogMaxChars(), 3000);
  const configured = { selfMaxChars: 7200, wikiCatalogMaxChars: 4000 };
  const power = createWorldSwitch(dir, 'workspace', '09:00', configured);
  const actions = { ...fakeActions().actions, setWikiCatalogMaxChars: power.setWikiCatalogMaxChars };
  const prefix = '/dsh-world/worlds/fish';
  const save = (wikiCatalogMaxChars: unknown) => handleConsole(prefix, sources, actions, { method: 'POST', url: prefix + '/console/wiki-catalog-limit', body: { wikiCatalogMaxChars }, write: true });
  assert.equal(power.wikiCatalogMaxChars(), 4000);
  assert.deepEqual((await save(2500)).body, { ok: true, wikiCatalogMaxChars: 2500 });
  for (const invalid of [0, -1, 1.5, '2500', null]) assert.equal((await save(invalid)).status, 400);
  const reloaded = createWorldSwitch(dir, 'workspace', '09:00', configured);
  assert.equal(reloaded.wikiCatalogMaxChars(), 2500);
  assert.equal(reloaded.selfMaxChars(), 7200);
});

test('the cold-session hours are kept in world.json, default to 24 and survive a restart (#36)', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-switch-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  assert.equal(power.coldHours(), DEFAULT_COLD_HOURS); assert.equal(DEFAULT_COLD_HOURS, 24);
  power.setColdHours(6);
  assert.equal(createWorldSwitch(dir).coldHours(), 6);
  power.setColdHours(undefined);
  assert.equal(createWorldSwitch(dir).coldHours(), 24);
  assert.equal('coldHours' in JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')), false, 'the default is not written out');
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ running: true, coldHours: 0 }));
  assert.equal(createWorldSwitch(dir).coldHours(), 24, 'a value out of range in a hand-edited world.json falls back to the default');
});

test('archived memory passes through the same owner gate as the star map before reading data', async t => {
  const { createServer } = await import('node:http');
  const prefix = '/dsh-world/worlds/fish';
  let reads = 0;
  const refuse = () => ({ status: 401, body: { error: 'owner required' } });
  const { memoryStarmapRoute } = await import('../src/console/memoryStarmap.ts');
  const route = consoleRoute(prefix, { ...sources,
    memoryFind: async () => { reads++; throw new Error('unexpected archive read'); },
    memoryRead: async () => { reads++; throw new Error('unexpected original read'); },
  }, fakeActions().actions, [], memoryStarmapRoute(prefix, [], async () => { reads++; throw new Error('unexpected star map read'); }, undefined, refuse), refuse);
  const server = createServer((req, res) => { void route.handler(req, res); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}${prefix}`;
  for (const path of ['/console/memory/find', '/console/memory/read', '/memory-starmap/data.json']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 401, path);
    assert.deepEqual(await response.json(), { error: 'owner required' });
  }
  assert.equal(reads, 0);
  const staticPage = await fetch(base + '/memory-starmap/');
  assert.equal(staticPage.status, 200, 'public static shell is separate from protected data');
  await staticPage.text();
  const snapshot = await fetch(base + '/console/snapshot');
  assert.equal(snapshot.status, 200, 'existing local/phone control flow is unchanged');
  await snapshot.json();
});

test('memory lookups reach the console through the same service as the tools: parameters, paging, errors and the health of her files', async t => {
  const { createArchiveStore } = await import('dsh-world-core/internal/store');
  const { createMemory } = await import('dsh-world-core/internal/memory');
  const { record } = await import('./fixtures.ts');
  const root = mkdtempSync(join(tmpdir(), 'dw-console-memory-'));
  const store = createArchiveStore({ root, worldId: 'w', timeZone: 'Asia/Seoul', agentPreset: 'companion' });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const diaryDir = join(root, '日记'); mkdirSync(diaryDir);
  writeFileSync(join(diaryDir, '潮汐.md'), '潮汐跟月亮有关');
  const longTerm = createMemory({ store: store.memory, timeZone: 'Asia/Seoul', sources: { diaryDir }, visible: id => id === 'home' });
  await store.commitRecords(['1', '2', '3'].map(n => record(`a${n}`, { sourceSessionId: 'home', turnId: 'home:1', sourceSeq: Number(n), content: `第${n}句 潮汐`, occurredAt: `2026-10-23T12:0${n}:00.000Z` })).concat(record('g1', { sourceSessionId: 'group', content: '群里的潮汐' })));
  const src = consoleSources({
    ctx: { agents: { get: () => undefined } } as never, config: { worldId: 'w', timeZone: 'Asia/Seoul' } as never, archive: store as never, longTerm,
    names: () => ({ companion: '小鱼', partner: '伙伴' }), life: () => undefined, diaryDir: join(root, 'diary'), running: () => false, dailyBudget: () => undefined, memoryBlock: () => 200, faults: () => [],
  });
  const find = (query: string) => handleConsole('/dsh-world/worlds/fish', src, fakeActions().actions, { method: 'GET', url: `/dsh-world/worlds/fish/console/memory/find?${query}`, write: false });
  const first = await find('query=' + encodeURIComponent('潮汐') + '&kinds=conversation,diary&limit=2');
  const page = first.body as { items: { ref: string; sourceId: string; excerpt: string; kind: string }[]; nextCursor: string; coverage: { state: string } };
  assert.equal(first.status, 200); assert.equal(page.items.length, 2); assert.equal(page.coverage.state, 'ready');
  assert.ok(page.items.every(item => item.sourceId !== 'chat:group'), 'the group line is out of scope');
  const second = (await find(`query=${encodeURIComponent('潮汐')}&kinds=conversation,diary&limit=2&cursor=${encodeURIComponent(page.nextCursor)}`)).body as { items: unknown[]; nextCursor?: string };
  assert.equal(second.items.length, 2); assert.equal(second.nextCursor, undefined);
  assert.equal((await find(`query=${encodeURIComponent('潮汐')}&limit=2&cursor=${encodeURIComponent(page.nextCursor)}`)).status, 409, 'a cursor for another query has expired');
  assert.deepEqual((await find('limit=0')).status, 400); assert.equal((await find('limit=abc')).status, 400); assert.equal((await find('from=2026-10-23')).status, 400);
  assert.equal(((await find('limit=0')).body as { code: string }).code, 'invalidQuery');
  assert.equal((await find('turnId=home:1&order=oldest')).status, 200);
  const words = (await find('query=' + encodeURIComponent('第2句 潮汐') + '&kinds=conversation')).body as { items: { excerpt: string; missing?: string[] }[] };
  assert.deepEqual(words.items.map(item => [item.excerpt, item.missing]), [
    ['第2句 潮汐', undefined],
    ['第3句 潮汐', undefined],
    ['第1句 潮汐', undefined],
  ], 'turn-aware matching credits words spanning the same turn while keeping exact single-line matches first');
  const read = await handleConsole('/dsh-world/worlds/fish', src, fakeActions().actions, { method: 'GET', url: `/dsh-world/worlds/fish/console/memory/read?ref=${encodeURIComponent(page.items[0]!.ref)}&limit=3`, write: false });
  assert.equal(read.status, 200); assert.equal((read.body as { content: string }).content.length > 0, true);
  assert.equal((await handleConsole('/dsh-world/worlds/fish', src, fakeActions().actions, { method: 'GET', url: '/dsh-world/worlds/fish/console/memory/read?ref=junk', write: false })).status, 400);
  assert.equal((await handleConsole('/dsh-world/worlds/fish', src, fakeActions().actions, { method: 'GET', url: '/dsh-world/worlds/fish/console/memory/read?ref=' + encodeURIComponent('m1.' + Buffer.from('["a","diary:nope.md","abc"]').toString('base64url')), write: false })).status, 404);
  assert.equal((await handleConsole('/dsh-world/worlds/fish', sources, fakeActions().actions, { method: 'GET', url: '/dsh-world/worlds/fish/console/memory/find', write: false })).status, 404, 'a console without long-term memory says so');
  assert.equal((await handleConsole('/dsh-world/worlds/fish', src, fakeActions().actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/memory/find', write: true, body: {} })).status, 404, 'lookups are reads only');
  const original = '原话'.repeat(330) + ' 潮汐';
  await store.commitRecords(Array.from({ length: 23 }, (_, i) => record(`role${i}`, {
    sourceSessionId: 'home', role: 'user', content: i === 0 ? original : `用户 ${i} 潮汐`,
    occurredAt: new Date(Date.parse('2026-10-22T12:00Z') + i * 60000).toISOString(),
  })).concat(record('secret-role', { sourceSessionId: 'group', role: 'user', content: '不在范围的潮汐' })));
  const roleQuery = `query=${encodeURIComponent('潮汐')}&order=oldest&role=`;
  const filtered = await find(roleQuery + 'user');
  assert.equal(filtered.status, 200);
  const { items, remaining, nextCursor } = filtered.body as typeof page & { remaining: number };
  assert.equal(items.length, 20);
  assert.equal(remaining, 3);
  assert.match(items[0]!.excerpt, /潮汐$/, 'matching looks beyond the display excerpt');
  assert.deepEqual(items.slice(1).map(item => item.excerpt), Array.from({ length: 19 }, (_, i) => `用户 ${i + 1} 潮汐`));
  const part2 = (await find(roleQuery + 'user&cursor=' + encodeURIComponent(nextCursor))).body as typeof page & { remaining: number };
  assert.deepEqual(part2.items.map(item => item.excerpt), ['用户 20 潮汐', '用户 21 潮汐', '用户 22 潮汐']);
  assert.equal(part2.remaining, 0);
  assert.equal((await find(roleQuery + 'assistant&cursor=' + encodeURIComponent(nextCursor))).status, 409);
  assert.equal((await find(roleQuery + 'unknown')).status, 400);
  const assistant = (await find(roleQuery + 'assistant')).body as typeof page;
  assert.deepEqual(assistant.items.map(item => item.excerpt), ['第1句 潮汐', '第2句 潮汐', '第3句 潮汐']);
  const exact = await handleConsole('/dsh-world/worlds/fish', src, fakeActions().actions, { method: 'GET', url: `/dsh-world/worlds/fish/console/memory/read?ref=${encodeURIComponent(items[0]!.ref)}`, write: false });
  assert.equal((exact.body as { content: string }).content, original);
  const snapshot = await src.snapshot() as { memory: { index: { state: string; failures: unknown[] } } };
  assert.equal(snapshot.memory.index.state, 'ready'); assert.deepEqual(snapshot.memory.index.failures, []);
});

test('the computer switch and her browser window are reachable from the console', async () => {
  const { actions, calls } = fakeActions();
  const post = (url: string, body: Record<string, unknown> = {}) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: `/dsh-world/worlds/fish/console/${url}`, write: true, body });
  assert.equal((await post('modules', { computer: true })).status, 200);
  assert.equal((await post('modules', { computer: 'yes' })).status, 400);
  assert.equal((await post('computer/open')).status, 200);
  assert.deepEqual(calls.slice(-2), ['modules:{"computer":true}', 'show-computer']);
});

test('the console validates and forwards the inbox switch and filter together with the other module settings', async () => {
  const { actions, calls } = fakeActions();
  const post = (path: string, body: Record<string, unknown>) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: `/dsh-world/worlds/fish/console/${path}`, write: true, body });
  assert.equal((await post('modules', { inbox: true })).status, 200);
  assert.equal((await post('modules', { inbox: 'yes' })).status, 400);
  assert.equal((await post('inbox', { mode: 'allowlist', allow: ['Outlook'], ignore: null })).status, 200);
  for (const body of [{}, { mode: 'other' }, { allow: null }, { allow: [5] }, { ignore: 'Outlook' }]) {
    assert.equal((await post('inbox', body)).status, 400);
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0], 'modules:{"inbox":true}');
  assert.deepEqual(JSON.parse(calls[1]!.slice('inbox:'.length)), { mode: 'allowlist', allow: ['Outlook'], ignore: null });
});

test('the room is installed only by a write from the console, and a failed install comes back in words', async () => {
  const { actions, calls } = fakeActions();
  const request = (method: string, write: boolean) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method, url: '/dsh-world/worlds/fish/console/room/install', write, body: {} });
  assert.equal((await request('POST', true)).status, 200);
  assert.equal((await request('POST', false)).status, 403, 'not without the write header');
  assert.equal((await request('GET', false)).status, 404, 'reading the console never installs anything');
  assert.deepEqual(calls, ['install-room']);
  actions.installRoom = async () => '小屋安装失败：网络不通';
  const failed = await request('POST', true);
  assert.equal(failed.status, 400);
  assert.deepEqual(failed.body, { error: '小屋安装失败：网络不通' });
});

test('the room is uninstalled only by a write from the console, and a failed uninstall comes back in words', async () => {
  const { actions, calls } = fakeActions();
  const request = (method: string, write: boolean) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method, url: '/dsh-world/worlds/fish/console/room/uninstall', write, body: {} });
  assert.equal((await request('POST', true)).status, 200);
  assert.equal((await request('POST', false)).status, 403, 'not without the write header');
  assert.equal((await request('GET', false)).status, 404, 'reading the console never uninstalls anything');
  assert.deepEqual(calls, ['uninstall-room']);
  actions.uninstallRoom = async () => '小屋卸载失败：文件被占用';
  const failed = await request('POST', true);
  assert.equal(failed.status, 400);
  assert.deepEqual(failed.body, { error: '小屋卸载失败：文件被占用' });
});

test('the cottage weather is set by a write from the console, only to a weather the cottage knows', async () => {
  const { actions, calls } = fakeActions();
  const request = (body: Record<string, unknown>, write = true) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/cottage/weather', write, body });
  assert.equal((await request({ weather: 'rain' })).status, 200);
  assert.equal((await request({ weather: 'rain' }, false)).status, 403, 'not without the write header');
  assert.equal((await request({ weather: 'snow' })).status, 400);
  assert.equal((await request({ weather: 'constructor' })).status, 400, 'in every object, but no weather');
  assert.equal((await request({})).status, 400);
  assert.deepEqual(calls, ['weather:rain']);
  actions.setCottageWeather = () => '她还没住进小屋';
  assert.deepEqual((await request({ weather: 'sunny' })).body, { error: '她还没住进小屋' });
});

test('the computer module is off until switched on and its choice is kept', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-modules-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  assert.equal(power.computerEnabled(), false);
  power.setModules({ computer: true });
  assert.equal(createWorldSwitch(dir).computerEnabled(), true);
  power.setModules({ wechat: false });
  assert.equal(createWorldSwitch(dir).computerEnabled(), true, 'another switch leaves it alone');
});

test('the inbox list takes names or null and refuses anything else (#61)', async () => {
  const { actions, calls } = fakeActions();
  const post = (body: Record<string, unknown>) => handleConsole('/dsh-world/worlds/fish', sources, actions, { method: 'POST', url: '/dsh-world/worlds/fish/console/inbox-ignore', write: true, body });
  assert.equal((await post({ names: ['远程桌面', 'Mem Reduct'] })).status, 200);
  assert.equal((await post({ names: [] })).status, 200);
  assert.equal((await post({ names: null })).status, 200);
  for (const body of [{}, { names: '远程桌面' }, { names: [3] }, { names: ['x'.repeat(101)] }, { names: Array.from({ length: 51 }, (_, i) => `p${i}`) }]) assert.equal((await post(body)).status, 400, JSON.stringify(body).slice(0, 40));
  assert.deepEqual(calls, ['inbox:{"ignore":["远程桌面","Mem Reduct"]}', 'inbox:{"ignore":[]}', 'inbox:{"ignore":null}']);
});
test('her inbox leaves out Windows\' own programs until the partner edits the list, which survives a restart (#61)', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-inbox-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stored = () => JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'));
  const power = createWorldSwitch(dir);
  assert.deepEqual(power.inboxIgnore(), DEFAULT_INBOX_IGNORE, 'a new world, or one from before the list, starts with the default');
  assert.ok(power.inboxIgnore().includes('conhost') && power.inboxIgnore().includes('msrdc'), 'the two that called her each time DSH started');
  assert.equal(power.inboxIgnoreCustom(), false);
  power.setInboxSettings({ ignore: [' 远程桌面 ', 'conhost', 'CONHOST', '', 'Mem Reduct'] });
  assert.deepEqual(createWorldSwitch(dir).inboxIgnore(), ['远程桌面', 'conhost', 'Mem Reduct'], 'trimmed, blanks dropped, each name once');
  assert.equal(createWorldSwitch(dir).inboxIgnoreCustom(), true);
  power.setInboxSettings({ ignore: [] });
  assert.deepEqual(createWorldSwitch(dir).inboxIgnore(), [], 'an empty list leaves nothing out');
  power.setInboxSettings({ ignore: [...DEFAULT_INBOX_IGNORE].reverse().map(name => name.toUpperCase()) });
  assert.equal('inboxIgnore' in stored(), false, 'the default in another order is the default, and is not written out');
  power.setInboxSettings({ ignore: ['Mem Reduct'] });
  power.setInboxSettings({ ignore: null });
  assert.equal('inboxIgnore' in stored(), false);
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ running: true, inboxIgnore: 'conhost' }));
  assert.deepEqual(createWorldSwitch(dir).inboxIgnore(), DEFAULT_INBOX_IGNORE, 'a list written wrong by hand is the default, not nothing');
});

test('the inbox retains an existing watcher once and then has an independent switch and filter', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-inbox-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ running: true, consoleSwitchesOnly: true, computerEnabled: true, desktopEnabled: true, inboxIgnore: ['Terminal'] }));
  const power = createWorldSwitch(dir);
  assert.equal(power.inboxEnabled(), true);
  power.setModules({ computer: false, desktop: false });
  assert.equal(power.inboxEnabled(), true);
  power.setInboxSettings({ mode: 'allowlist', allow: [' 邮件 ', 'Mail', 'mail'] });
  const restarted = createWorldSwitch(dir);
  assert.equal(restarted.inboxEnabled(), true);
  assert.deepEqual(restarted.inboxFilter(), { mode: 'allowlist', names: ['邮件', 'Mail'] });
  restarted.setModules({ inbox: false, computer: true, desktop: true });
  assert.equal(createWorldSwitch(dir).inboxEnabled(), false);
  restarted.setInboxSettings({ mode: 'blocklist' });
  assert.deepEqual(createWorldSwitch(dir).inboxFilter(), { mode: 'blocklist', names: ['Terminal'] });
});

test('turning on desktop use in a new world leaves the independent inbox off after a restart', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-inbox-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  power.setModules({ computer: true, desktop: true });
  const restarted = createWorldSwitch(dir);
  assert.equal(restarted.desktopEnabled(), true);
  assert.equal(restarted.inboxEnabled(), false);
});

test('the cottage view reads only the running world and never reuses a cached home target', async () => {
  let home = 'old-home', running = true, headerEntries = { cottage: true, memory: true };
  const src = consoleSources({
    ctx: { agents: new Map([['new-home', { status: 'idle' }]]) },
    config: { worldId: 'fish' },
    names: () => ({ companion: '鱼' }),
    archive: {},
    life: () => ({ snapshot: () => ({ homeSessionId: home }) }),
    diaryDir: '/not-needed', running: () => running,
    headerEntries: () => headerEntries,
    room: () => ({ current: true, life: { privateDetails: 'not needed' } }),
  } as unknown as Parameters<typeof consoleSources>[0]);
  const prefix = '/dsh-world/worlds/fish';
  const { actions, calls } = fakeActions();
  const getView = (url = prefix + '/console/cottage-view', method = 'GET') => handleConsole(prefix, src, actions, { url, method, write: true });
  assert.equal(((await getView()).body as { homeSessionId: unknown }).homeSessionId, 'old-home');
  home = 'new-home';
  assert.deepEqual(await getView(), { status: 200, body: { name: '鱼', running: true, homeSessionId: 'new-home', status: 'idle', roomReady: true, headerEntries: { cottage: true, memory: true } } });
  headerEntries = { cottage: true, memory: false };
  running = false;
  assert.deepEqual(await getView(), { status: 200, body: { name: '鱼', running: false, homeSessionId: null, status: 'cold', roomReady: true, headerEntries: { cottage: true, memory: false } } });
  assert.equal((await getView(prefix + '/console/cottage-view', 'POST')).status, 404);
  assert.equal((await getView('/dsh-world/worlds/another/console/cottage-view')).status, 404);
  assert.deepEqual(calls, []);
});

test('CfC feedback and clue mutation require an authorized console owner and explicit numeric labels', async () => {
  const prefix = '/dsh-world/worlds/fish';
  const writes: unknown[] = [];
  const actions: ConsoleActions = { ...fakeActions().actions,
    cfcClue(ref, expiry) { writes.push({ ref, expiry }); return true; },
    cfcFeedback(id, value) { writes.push({ id, value }); return true; },
  };
  const route = consoleRoute(prefix, sources, actions);
  async function post(path: string, body: object, owner: boolean, protectedWrite = true) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: prefix + path, headers: { host: 'localhost', 'content-type': 'application/json', ...(protectedWrite && { 'x-dsh-world': '1' }) },
    });
    let status = 0;
    await route.handler(req as never, { writeHead(code: number) { status = code; }, end() {} } as never,
      { principal: { kind: owner ? 'owner' : 'guest' } });
    return status;
  }
  const id = '12345678-1234-4234-8234-123456789abc';
  assert.equal(await post('/console/cfc/feedback', { deliveryId: id, outcome: 'welcomed' }, false), 403);
  assert.equal(await post('/console/cfc/feedback', { deliveryId: id, outcome: 'correction', valence: .3 }, true, false), 403);
  assert.equal(await post('/console/cfc/feedback', { deliveryId: id, outcome: 'correction' }, true), 400);
  assert.equal(await post('/console/cfc/feedback', { deliveryId: id, outcome: 'correction', valence: .3 }, true), 200);
  assert.equal(await post('/console/cfc/clue', { ref: 'c:r:v', expiresMinutes: 30 }, false), 403);
  assert.equal(await post('/console/cfc/clue', { ref: 'c:r:v', expiresMinutes: 10000 }, true), 400);
  assert.equal(await post('/console/cfc/clue', { ref: 'c:r:v', expiresMinutes: 30 }, true), 200);
  assert.deepEqual(writes, [{ id, value: { source: 'human-correction', outcome: 'correction', valence: .3 } }, { ref: 'c:r:v', expiry: 30 }]);
});

test('listen installation requires the console write header and explicit network consent', async () => {
  const prefix = '/dsh-world/worlds/fish';
  let calls = 0;
  const actions = { ...fakeActions().actions, listenInstall: () => { calls++; } };
  const post = (allowNetwork: unknown, write = true) => handleConsole(prefix, sources, actions, {
    method: 'POST', url: `${prefix}/console/listen/install`, write, body: { allowNetwork },
  });
  assert.equal((await post(true, false)).status, 403);
  for (const value of [undefined, false, 'true', 1]) assert.equal((await post(value)).status, 400);
  assert.equal(calls, 0);
  assert.equal((await post(true)).status, 200);
  assert.equal(calls, 1);
});

test('CfC console endpoints validate write header, toggle preconditions, and threshold bounds', async () => {
  const prefix = '/dsh-world/worlds/fish';
  const calls: string[] = [];
  const actions: ConsoleActions = {
    ...fakeActions().actions,
    cfcActive: () => ({ proactive: false, dream: true }),
    cfcInstall: async action => { calls.push(`install:${action}`); return { status: 'installing' }; },
    cfcToggle: async patch => { calls.push(`toggle:${JSON.stringify(patch)}`); return patch.audited ? undefined : '请先勾选确认私有独白隐私告知'; },
    cfcSetThresholds: async patch => { calls.push(`thr:${JSON.stringify(patch)}`); return undefined; },
  };
  const post = (path: string, body: Record<string, unknown>, write = true) =>
    handleConsole(prefix, sources, actions, { method: 'POST', url: `${prefix}/console/${path}`, write, body });
  assert.equal((await post('cfc/install', {}, false)).status, 403);
  assert.equal((await post('cfc/install', { action: 'install' })).status, 200);
  assert.equal((await post('cfc/install', { action: 'uninstall' })).status, 200);
  assert.equal((await post('cfc/toggle', { enabled: true })).status, 400);
  assert.equal((await post('cfc/toggle', { enabled: true, audited: true })).status, 200);
  assert.equal((await post('cfc/thresholds', { followup: 1.5 })).status, 400);
  assert.equal((await post('cfc/thresholds', { recall: 0.3, expression: '0.6' })).status, 400);
  assert.equal((await post('cfc/thresholds', { expression: 0.6 })).status, 200);
  assert.equal((await post('cfc/thresholds', { followup: 0.35, recall: 0.6 })).status, 200);
  assert.equal((await post('cfc/clue', { ref: 'c:r:v', expiresMinutes: 10 })).status, 404);
  assert.deepEqual(calls, ['install:install', 'install:uninstall', 'toggle:{"enabled":true}', 'toggle:{"enabled":true,"audited":true}', 'thr:{"expression":0.6}', 'thr:{"expression":0.35,"recall":0.6}']);
});

test('POST /console/bridge validates port 0..65535 and POST /console/bridge/line requires write header', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-balcony-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  power.setBalconyPort(3210);
  assert.equal(createWorldSwitch(dir).balconyPort(), 3210);
  assert.throws(() => power.setBalconyPort(70000));

  const src = consoleSources({
    ctx: { agents: new Map() },
    config: { worldId: 'fish' },
    names: () => ({ companion: '鱼' }),
    archive: {},
    life: () => undefined,
    diaryDir: '/not-needed',
    running: () => false,
    balcony: () => ({ serving: true, port: 3210 }),
  } as unknown as Parameters<typeof consoleSources>[0]);
  const prefix = '/dsh-world/worlds/fish';
  const { actions } = fakeActions();
  let switchedPort: number | undefined;
  actions.setBridge = async port => { switchedPort = port; return { serving: port > 0, port }; };
  actions.bridgeLine = () => 'DSH_QQ_BRIDGE_URL=ws://127.0.0.1:3210';

  assert.equal((await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge', method: 'POST', write: false, body: { port: 3210 } })).status, 403);
  assert.equal((await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge', method: 'POST', write: true, body: { port: -1 } })).status, 400);
  assert.equal((await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge', method: 'POST', write: true, body: { port: 65536 } })).status, 400);
  assert.equal((await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge', method: 'POST', write: true, body: { port: 3210.5 } })).status, 400);
  assert.equal((await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge', method: 'POST', write: true, body: { port: '3210' } })).status, 400);

  const okSet = await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge', method: 'POST', write: true, body: { port: 3210 } });
  assert.equal(okSet.status, 200);
  assert.equal(switchedPort, 3210);

  assert.equal((await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge/line', method: 'POST', write: false })).status, 403);
  const okLine = await handleConsole(prefix, src, actions, { url: prefix + '/console/bridge/line', method: 'POST', write: true });
  assert.deepEqual(okLine, { status: 200, body: { line: 'DSH_QQ_BRIDGE_URL=ws://127.0.0.1:3210' } });
});

test('cfc trail is a read-only GET that lists the mood path', async () => {
  const points = [{ t: '2026-12-21T10:00:00+09:00', v: .1, a: -.2 }, { t: '2026-12-21T10:01:00+09:00', v: .3, a: .1, k: 'chat' as const }];
  const reply = await get('/dsh-world/worlds/fish/console/cfc/trail', { ...fakeActions().actions, cfcTrail: () => points });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, { points });
  assert.equal((await get('/dsh-world/worlds/fish/console/cfc/trail')).status, 404);
});

test('status is a minimal read-only GET outside console internals', async () => {
  const projected = consoleSources({
    ctx: { agents: { get: () => ({ status: 'idle' }) } } as never,
    config: { worldId: 'fish', agentPreset: 'default', timeZone: 'Asia/Shanghai' },
    archive: {} as never,
    names: () => ({ companion: '鲸鲸', partner: '伙伴' }),
    life: () => ({ snapshot: () => ({ homeSessionId: 'h1', status: 'idle', faults: [] }) } as never),
    diaryDir: '',
    running: () => true,
    dailyBudget: () => 50,
    memoryBlock: () => 12,
    faults: () => ['secret fault'],
    room: () => ({ life: { at: '书房', weather: { kind: 'sunny' } } }),
    cfc: () => ({ running: true, state: { moodLabel: '平静', valence: 0.12, arousal: -0.05, reflectionUrge: 0.9 } }),
  });
  const src: ConsoleSources = { ...sources, status: projected.status };
  const reply = await handleConsole('/dsh-world/worlds/fish', src, fakeActions().actions, { url: '/dsh-world/worlds/fish/status', method: 'GET', write: false });
  assert.equal(reply.status, 200);
  const body = reply.body as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ['lifeStatus', 'mood', 'now', 'room', 'running', 'schemaVersion', 'timeZone', 'worldId']);
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.worldId, 'fish');
  assert.equal(body.lifeStatus, 'idle');
  assert.deepEqual(body.room, { place: '书房', weather: 'sunny' });
  assert.deepEqual(body.mood, { label: '平静', valence: 0.12, arousal: -0.05 });

  const stopped = consoleSources({
    ctx: { agents: { get: () => undefined } } as never,
    config: { worldId: 'fish', agentPreset: 'default', timeZone: 'Asia/Shanghai' },
    archive: {} as never,
    names: () => ({ companion: '鲸鲸', partner: '伙伴' }),
    life: () => undefined,
    diaryDir: '',
    running: () => false,
    dailyBudget: () => undefined,
    memoryBlock: () => 12,
    faults: () => [],
    room: () => null,
    cfc: () => ({ running: false, state: { moodLabel: '旧值', valence: 0.9, arousal: 0.9 } }),
  }).status!();
  assert.equal(stopped.running, false);
  assert.equal(stopped.lifeStatus, null);
  assert.equal(stopped.room, null);
  assert.equal(stopped.mood, null);

  const missing = await handleConsole('/dsh-world/worlds/fish', sources, fakeActions().actions, { url: '/dsh-world/worlds/fish/status', method: 'GET', write: false });
  assert.equal(missing.status, 404);
});

test('cfc voice is a read-only GET that validates parameters and returns innerVoice', async () => {
  const t = '2026-12-21T10:01:00+09:00';
  const actions: ConsoleActions = {
    ...fakeActions().actions,
    cfcVoice: (ts, kind) => (ts === t && kind === 'chat' ? '有点开心，也有点舍不得。' : undefined),
  };
  const found = await get(`/dsh-world/worlds/fish/console/cfc/voice?t=${encodeURIComponent(t)}&k=chat`, actions);
  assert.deepEqual(found, { status: 200, body: { t, k: 'chat', innerVoice: '有点开心，也有点舍不得。' } });
  const missing = await get(`/dsh-world/worlds/fish/console/cfc/voice?t=${encodeURIComponent(t)}&k=alarm`, actions);
  assert.deepEqual(missing, { status: 200, body: { t, k: 'alarm', innerVoice: null } });
  assert.equal((await get('/dsh-world/worlds/fish/console/cfc/voice?t=bad&k=chat', actions)).status, 400);
  assert.equal((await get(`/dsh-world/worlds/fish/console/cfc/voice?t=${encodeURIComponent(t)}&k=drift`, actions)).status, 400);
  assert.equal((await get(`/dsh-world/worlds/fish/console/cfc/voice?t=${encodeURIComponent(t)}&k=chat`)).status, 404);
});

test('appearance header entry switches default on, validate writes, and survive a restart (#191)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  assert.deepEqual(power.headerEntries(), { cottage: true, memory: true });
  power.setHeaderEntries({ memory: false });
  assert.deepEqual(createWorldSwitch(dir).headerEntries(), { cottage: true, memory: false });
  power.setHeaderEntries({ cottage: false });
  assert.deepEqual(createWorldSwitch(dir).headerEntries(), { cottage: false, memory: false });
  power.setHeaderEntries({ cottage: true, memory: true });
  assert.deepEqual(createWorldSwitch(dir).headerEntries(), { cottage: true, memory: true });

  const prefix = '/dsh-world/worlds/fish';
  const actions: ConsoleActions = { ...fakeActions().actions, setHeaderEntries: patch => power.setHeaderEntries(patch) };
  const post = (body: Record<string, unknown>, write = true) =>
    handleConsole(prefix, sources, actions, { method: 'POST', url: `${prefix}/console/appearance`, write, body });
  assert.equal((await post({ memory: false }, false)).status, 403);
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ memory: 'no' })).status, 400);
  assert.equal((await post({ other: true })).status, 400);
  const res = await post({ memory: false });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { cottage: true, memory: false });
  assert.equal((await handleConsole(prefix, sources, fakeActions().actions, { method: 'POST', url: `${prefix}/console/appearance`, write: true, body: { memory: false } })).status, 404);
});


test('CfC reset-dream route enforces owner/write guard, dream active check, and idle 409 conflict', async () => {
  const prefix = '/dsh-world/worlds/fish';
  let dreamOn = true;
  let idle = true;
  let resets = 0;
  const actions: ConsoleActions = {
    ...fakeActions().actions,
    cfcActive: () => ({ proactive: true, dream: dreamOn }),
    cfcResetDream: () => {
      if (!idle) return false;
      resets++;
      return true;
    },
  };
  const post = (write = true) => handleConsole(prefix, sources, actions, {
    method: 'POST', url: `${prefix}/console/cfc/reset-dream`, write, body: {},
  });
  assert.equal((await post(false)).status, 403);
  assert.equal((await post(true)).status, 200);
  assert.equal(resets, 1);
  idle = false;
  assert.equal((await post(true)).status, 409);
  dreamOn = false;
  assert.equal((await post(true)).status, 404);
});

test('consoleRoute guards cfc/reset-dream and cfc/quarantine/clear with memoryAccess via CONSOLE_ACCESS_RULES', async () => {
  const prefix = '/dsh-world/worlds/fish';
  const { consoleRoute, consoleRouteAccess } = await import('dsh-world-core/internal/console/routes');
  assert.equal(consoleRouteAccess('POST', '/console/cfc/reset-dream'), 'private-memory');
  assert.equal(consoleRouteAccess('POST', '/console/cfc/quarantine/clear'), 'private-memory');
  assert.equal(consoleRouteAccess('GET', '/status'), 'local');
  const route = consoleRoute(prefix, sources, {
    ...fakeActions().actions,
    cfcActive: () => ({ proactive: true, dream: true }),
    cfcResetDream: () => true,
    cfcClearQuarantine: () => 2,
  }, [], undefined, () => ({ status: 403, body: { error: 'owner only' } }));
  for (const path of ['/console/cfc/reset-dream', '/console/cfc/quarantine/clear', '/console/cfc/rollback', '/console/cfc/feedback']) {
    let status = 0;
    const res = {
      writeHead(code: number) { status = code; return this; },
      end() {},
    };
    await route.handler({
      method: 'POST',
      url: `${prefix}${path}`,
      headers: { host: 'localhost', 'x-dsh-world': '1', 'content-type': 'application/json' },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from('{}'); },
    } as never, res as never);
    assert.equal(status, 403, `expected memoryAccess 403 for ${path}`);
  }
});
