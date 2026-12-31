import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { Faults } from 'dsh-world-core/internal/faults';
import { createComputerModule, moduleLimits } from '../src/ecosystem/computer/index.ts';

test('the module offers her tools, keeps its tool list as she learns, and reports its state', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-module-')); t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const browser = { run: async () => '', scratch: async () => '', show: async () => {}, status: () => ({ state: 'stopped' as const, binary: 'msedge.exe' }), stop() {} };
  const module = createComputerModule({ worldDir, worldId: 'w', faults: new Faults(), store: { commitRecords: async () => {}, hasRecord: () => false }, archived: () => true, attachments: () => undefined, browser: browser as never, platform: 'win32', officialCua: { state: () => 'ready', recent: () => [], release: async () => undefined } });
  const agent = { id: 'home-1' } as unknown as Agent;
  assert.ok(module.tools(agent).some(tool => tool.name === 'computer_use'));
  assert.ok(!module.tools(agent).some(tool => tool.name.startsWith('procedure_')));
  assert.equal(await module.alarmFacts(), undefined);
  module.setDesktop(true);
  const before = module.revision();
  const save = module.tools(agent).find(tool => tool.name === 'procedure_save')!;
  await save.execute({ json: JSON.stringify({ name: '看看', category: 'web', description: '看看', params: {}, steps: [{ open: 'https://example.com/' }] }) } as never, { signal: new AbortController().signal } as never);
  assert.equal(module.revision(), before, 'learning something new does not change the tool list');
  module.setDesktop(false);
  assert.deepEqual(module.status(), {
    browser: { state: 'stopped', binary: 'msedge.exe' }, dir: join(worldDir, 'procedures'),
    categories: [{ name: 'web', guide: false, operations: [{ name: '看看', description: '看看', onAlarm: false, last: null }] }],
    desktop: null,
  });
});

test('two modules on the same files still have different revisions, so tools registered by an older one are replaced', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-module-')); t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const browser = { run: async () => '', scratch: async () => '', show: async () => {}, status: () => ({ state: 'stopped' as const, binary: null }), stop() {} };
  const make = () => createComputerModule({ worldDir, worldId: 'w', faults: new Faults(), store: { commitRecords: async () => {}, hasRecord: () => false }, archived: () => true, attachments: () => undefined, browser: browser as never });
  assert.notEqual(make().revision(), make().revision());
});

test('stopping clears the browser fault and the faults of her broken tool files', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-module-')); t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  mkdirSync(join(worldDir, 'procedures'));
  writeFileSync(join(worldDir, 'procedures', 'broken.json'), '{not json');
  const faults = new Faults();
  const browser = { run: async () => '', scratch: async () => '', show: async () => {}, status: () => ({ state: 'stopped' as const, binary: null }), stop() {} };
  const module = createComputerModule({ worldDir, worldId: 'w', faults, store: { commitRecords: async () => {}, hasRecord: () => false }, archived: () => true, attachments: () => undefined, browser: browser as never });
  module.status();
  faults.set('computer', '我的浏览器没能打开：x');
  assert.ok(faults.list().some(line => line.includes('broken.json')));
  module.stop();
  assert.deepEqual(faults.list(), []);
});

test('what this machine cannot run is said once, for the console row and its refusal alike', () => {
  const emptyEnv = {} as NodeJS.ProcessEnv;
  const kdeEnv = { XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' } as NodeJS.ProcessEnv;
  assert.deepEqual(moduleLimits('win32', () => 'C:\\Edge\\msedge.exe', { env: emptyEnv }), {});
  assert.deepEqual(moduleLimits('win32', () => undefined, { env: emptyEnv }), { computer: '这台电脑上找不到 Edge 或 Chrome，我的浏览器要用其中一个。' });
  assert.deepEqual(moduleLimits('darwin', () => undefined, { env: emptyEnv }), {
    computer: '这台电脑上找不到 Edge 或 Chrome，我的浏览器要用其中一个。',
    desktop: 'macOS 上请先在 DSH 设置中开启官方「电脑使用」，再打开「我用电脑」。',
  });
  assert.deepEqual(moduleLimits('darwin', () => 'chrome', { officialCua: 'ready', env: emptyEnv }), {});
  assert.deepEqual(moduleLimits('linux', () => 'chrome', { env: kdeEnv }), {});
  assert.match(moduleLimits('linux', () => 'chrome', { env: emptyEnv }).desktop ?? '', /Windows 前台模式和 Linux \(KDE Wayland\)/);
});

test('Linux KDE focus mode adds and removes the desktop tool; Windows without official CUA stays off until foreground; unsupported system records a fault', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-module-')); t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const browser = { run: async () => '', scratch: async () => '', show: async () => {}, status: () => ({ state: 'stopped' as const, binary: null }), stop() {} };
  let stopped = 0;
  const driver = { call: async () => ({}), running: () => false, stop: () => { stopped++; } };
  const faults = new Faults();
  const make = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}) => createComputerModule({ worldDir, worldId: 'w', faults, store: { commitRecords: async () => {}, hasRecord: () => false }, archived: () => true, attachments: () => undefined, browser: browser as never, platform, env, desktopDriver: () => driver });
  const agent = { id: 'home-1' } as unknown as Agent;

  const win = make('win32');
  win.setDesktop(true);
  assert.equal(win.desktopBackend(), 'off', 'Windows has no old background fallback when official CUA is off');
  assert.equal(win.tools(agent).some(tool => tool.name === 'desktop'), false);
  win.setDesktop(false);
  win.stop();

  const kde = make('linux', { XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland' });
  const before = kde.revision();
  assert.equal(kde.tools(agent).some(tool => tool.name === 'desktop'), false, 'off by default');
  kde.setDesktop(true);
  assert.notEqual(kde.revision(), before, 'the tool list changes, so the registry re-registers');
  assert.equal(kde.tools(agent).filter(tool => tool.name === 'desktop').length, 1);
  assert.deepEqual(kde.status().desktop, { running: false, foreground: false, recent: [] });
  kde.setDesktop(false);
  assert.equal(stopped, 1);
  assert.equal(kde.revision(), before);
  assert.equal(kde.status().desktop, null);

  const elsewhere = make('linux', {});
  elsewhere.setDesktop(true);
  assert.equal(elsewhere.tools(agent).some(tool => tool.name === 'desktop'), false);
  assert.match(faults.list().join('\n'), /Windows 前台模式和 Linux \(KDE Wayland\)/);
  elsewhere.stop();
  assert.deepEqual(faults.list(), []);
});
