import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type Message } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { Faults } from 'dsh-world-core/internal/faults';
import { foldQuietWakes, hasConversation, injectedSources, isInjectedRuntimeMessage } from '../src/compaction.ts';
import { createBrowser } from '../src/ecosystem/computer/browser/browser.ts';
import { createComputerModule, desktopSupported, isKdeWayland, moduleLimits } from '../src/ecosystem/computer/index.ts';
import { CUA_PROMPT_SECTION, createOfficialCua, cuaToolRefusal, isCuaPtcModeReminder, isExternalChannelTurn, isInteractiveTurn, type OfficialCuaState } from '../src/ecosystem/computer/cua.ts';
import { createDesktopDriver, defaultHelperCommand, kdeWaylandBinary } from '../src/ecosystem/computer/desktop/driver.ts';
import { executable } from '../src/ecosystem/computer/desktop/programs.ts';
import { createWorldRuntime, guardWorldContext } from 'dsh-world-core/internal/runtime';
import type { WorldPromptAssemblies } from 'dsh-world-core/internal/promptSection';
import { localCuaGuidance } from '../src/ecosystem/computer/cuaGuidance.ts';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createToolCatalog } from 'dsh-world-core/internal/toolCatalog';
import { createToolRegistry } from 'dsh-world-core/internal/life/toolRegistry';
import { DEFAULT_TEMPLATE_FILE, worldNames } from 'dsh-world-core/internal/worldPrompt';
import { hostFixture, textResponse } from './hostFixture.ts';

const toolCall = (name: string, id: string, args: Record<string, unknown> = {}) => async function* () {
  const block = { type: 'tool-call' as const, id: ToolCallId(id), name, arguments: JSON.stringify(args) };
  yield { type: 'block-start' as const, index: 0, blockType: 'tool-call' as const };
  yield { type: 'tool-call-delta' as const, index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
  yield { type: 'block-end' as const, index: 0, block };
  yield { type: 'finish' as const, reason: { kind: 'tool-calls' as const } };
};

function fakeBrowser() {
  return {
    run: async (fn: (page: unknown, signal: AbortSignal) => Promise<unknown>) =>
      fn({
        open: async () => {},
        read: async () => '[1] button OK',
        brief: async () => 'https://example.com',
        click: async () => {},
        type: async () => {},
        press: async () => {},
        scroll: async () => {},
        wait: async () => {},
        shot: async () => Buffer.from('png'),
        evaluate: async () => null,
      }, new AbortController().signal),
    scratch: async () => '',
    show: async () => {},
    status: () => ({ state: 'stopped' as const, binary: 'msedge.exe' }),
    stop() {},
  };
}

function fakeAgent(id: string, toolNames?: string[]): Agent {
  if (!toolNames) return { id } as unknown as Agent;
  const set = new Set(toolNames);
  return {
    id,
    ctx: {
      tools: {
        get: (name: string) => set.has(name) ? { name } : undefined,
      },
    },
  } as unknown as Agent;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('createOfficialCua tracks live host state transitions and avoids stalling on Linux without a provider', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const transitions: [OfficialCuaState, OfficialCuaState][] = [];
  const winBridge = createOfficialCua({
    ctx,
    platform: 'win32',
    isHome: id => id === 'home-1',
    inWorld: () => true,
    onChange: (next, prev) => transitions.push([prev, next]),
  });
  const linuxBridge = createOfficialCua({
    ctx,
    platform: 'linux',
    isHome: id => id === 'home-1',
    inWorld: () => true,
  });
  winBridge.start();
  linuxBridge.start();
  t.after(() => { winBridge.stop(); linuxBridge.stop(); });

  assert.equal(winBridge.state(), 'absent');
  assert.equal(linuxBridge.state(), 'absent');

  // Host has ui-cua plugin installed (cuaInputPreference present), toggle still off.
  const disposePref = ctx.effect(() => {
    (ctx as unknown as { provide(k: string, v: unknown): void }).provide('cuaInputPreference', { blocked: { get: () => true } });
    return () => {};
  }, 'test.pref');
  assert.equal(winBridge.refresh(), 'off');

  // Toggle cuaEnabled ON (provider still starting on win32, stays off on linux without provider).
  let enabled = true;
  (ctx.reflect as unknown as { provide(k: string, v: unknown, cond: () => boolean): void }).provide('cuaEnabled', true, () => enabled);
  (ctx.reflect as unknown as { notify(keys: string[]): void }).notify(['cuaEnabled']);
  await Promise.resolve();
  assert.equal(winBridge.state(), 'starting');
  assert.equal(linuxBridge.state(), 'off', 'Linux without a native CUA provider stays off so built-in fallback works');

  // Platform provider registers computerUse=dsh-cua + cuaPrograms.
  let released = 0;
  const providerFiber = ctx.plugin({
    name: 'mock-dsh-cua',
    apply(scope: Context) {
      (scope as unknown as { provide(k: string, v: unknown): void }).provide('computerUse', { providerName: 'dsh-cua' });
      (scope as unknown as { provide(k: string, v: unknown): void }).provide('cuaPrograms', {
        release: async () => { released++; },
      });
    },
  });
  await providerFiber.await();
  assert.equal(winBridge.state(), 'ready');
  assert.equal(linuxBridge.state(), 'ready', 'if a Linux provider ever registers dsh-cua, it becomes ready too');

  // Audits only home session operations.
  const emitUntyped = (ctx as unknown as { emit(ev: string, payload: unknown): void }).emit.bind(ctx);
  emitUntyped('cua/operation-submit', { sessionId: 'other-session', method: 'click', target: { appName: 'Other' } });
  emitUntyped('cua/operation-submit', { sessionId: 'home-1', method: 'screenshot', target: { appName: '微信' } });
  assert.equal(winBridge.recent().length, 1);
  assert.equal(winBridge.recent()[0]?.action, 'screenshot');
  assert.equal(winBridge.recent()[0]?.app, '微信');

  assert.equal(await winBridge.release({ id: 'home-1' } as unknown as Agent), undefined);
  assert.equal(released, 1);

  // Toggle official CUA back OFF (as DSH does: cuaEnabled flips false, which triggers provider teardown).
  enabled = false;
  (ctx.reflect as unknown as { notify(keys: string[]): void }).notify(['cuaEnabled']);
  await providerFiber.dispose();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(winBridge.state(), 'off');
  assert.ok(transitions.some(([a, b]) => a === 'starting' && b === 'ready'));
  assert.ok(transitions.some(([a, b]) => a === 'ready' && b === 'off'));
  await disposePref();
});

test('unattended turns reject official CUA approvals with NO_PROVIDER (non-persistent across DSH 0.2.x and 0.3.x) and honor worldActive', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('ok'));
  const { agent: home } = await ctx.agents.create({ sessionId: SessionId('home-approval'), meta: { cwd: '/world/room', agentPreset: 'standard' }, agentOptions: { provider: 'test', model: 'test' } });
  const { agent: outside } = await ctx.agents.create({ sessionId: SessionId('outside-approval'), meta: { cwd: '/other', agentPreset: 'standard' }, agentOptions: { provider: 'test', model: 'test' } });
  const blocked: { agentId: string; kind: string; appName?: string }[] = [];
  let worldActive = true;
  const bridge = createOfficialCua({
    ctx,
    isHome: id => id === home.id,
    inWorld: session => session.header.cwd === '/world/room',
    worldActive: () => worldActive,
    onBlockedApproval: info => blocked.push(info),
  });
  bridge.start();
  cleanup.push(() => bridge.stop());

  let uiAsked = 0;
  const onUntyped = (ctx as unknown as { on(e: string, fn: (...a: unknown[]) => unknown): () => void }).on.bind(ctx);
  const waterfallUntyped = (ctx as unknown as { waterfall(e: string, req: unknown, fb: () => Promise<unknown>): Promise<unknown> }).waterfall.bind(ctx);
  cleanup.push(onUntyped('user-questions/request', async () => {
    uiAsked++;
    return { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] };
  }));

  const ask = (agent: Agent, id: string, appName?: string) => waterfallUntyped('user-questions/request', {
    agent,
    questions: [{ id, intent: { kind: 'approval', ...(appName ? { subject: { name: appName } } : {}) } }],
  }, () => Promise.reject(new Error('no provider')));

  // Simulate an open unattended alarm turn on home session.
  home.session.append('turn/start', { turn: 1 });
  home.session.append('user/message', createUserMessage({ source: { kind: 'dsh-world-life', alarmWake: true }, content: [{ type: 'text', text: '【我的时间】闹钟响了' }] }), { surfaceOp: 'append' });
  assert.equal(isInteractiveTurn(home.session), false);

  for (const [qid, appName] of [['cua-app-access', '微信'], ['cua-system-input', undefined], ['cua-mouse-control', undefined]] as const) {
    await assert.rejects(() => ask(home, qid, appName), (error: unknown) => {
      const err = error as Error & { code?: string };
      assert.equal(err.name, 'UserQuestionError');
      assert.equal(err.code, 'NO_PROVIDER', `${qid} must throw NO_PROVIDER so DSH 0.2.x never persists a session deny`);
      assert.match(err.message, /无人值守回合/);
      return true;
    });
  }
  assert.equal(uiAsked, 0, 'UI prompt was never blocked on an unattended alarm turn');
  assert.deepEqual(blocked, [
    { agentId: home.id, kind: 'app', appName: '微信' },
    { agentId: home.id, kind: 'system-input' },
    { agentId: home.id, kind: 'system-input' },
  ]);

  // When the world is stopped, approval listener steps aside completely so the user can use ordinary DSH freely.
  worldActive = false;
  await ask(home, 'cua-app-access', '微信');
  assert.equal(uiAsked, 1);
  worldActive = true;

  // Once the partner speaks directly in this turn, approvals flow through normally.
  home.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '帮我看下微信' }] }), { surfaceOp: 'append' });
  assert.equal(isInteractiveTurn(home.session), true);
  await ask(home, 'cua-app-access', '微信');
  assert.equal(uiAsked, 2);

  // Sessions outside the world are never intercepted even if non-interactive.
  outside.session.append('turn/start', { turn: 1 });
  await ask(outside, 'cua-app-access', '微信');
  assert.equal(uiAsked, 3);
});

test('cuaToolRefusal allows local non-home sessions while blocking external channels and honoring home switches (#204)', () => {
  assert.equal(cuaToolRefusal({ name: 'read_file', isHome: false, externalChannel: true, desktopEnabled: false, officialState: 'off', foregroundActive: false }), undefined);
  assert.equal(cuaToolRefusal({ name: 'cua_run_code', isHome: false, desktopEnabled: false, officialState: 'off', foregroundActive: false }), undefined);
  assert.match(cuaToolRefusal({ name: 'cua_run_code', isHome: false, externalChannel: true, desktopEnabled: true, officialState: 'ready', foregroundActive: false }) ?? '', /不对外来渠道会话开放/);
  assert.match(cuaToolRefusal({ name: 'cua', isHome: true, desktopEnabled: false, officialState: 'ready', foregroundActive: false }) ?? '', /「我用电脑」开关目前是关着的/);
  assert.match(cuaToolRefusal({ name: 'cua_run_code', isHome: true, desktopEnabled: true, officialState: 'ready', foregroundActive: true }) ?? '', /内置「前台模式」/);
  assert.match(cuaToolRefusal({ name: 'cua_run_code', isHome: true, desktopEnabled: true, officialState: 'starting', foregroundActive: false }) ?? '', /正在启动准备中/);
  assert.match(cuaToolRefusal({ name: 'cua_run_code', isHome: true, desktopEnabled: true, officialState: 'off', foregroundActive: false }) ?? '', /当前未开启/);
  assert.equal(cuaToolRefusal({ name: 'cua_run_code', isHome: true, desktopEnabled: true, officialState: 'ready', foregroundActive: false }), undefined);
});

test('isExternalChannelTurn distinguishes local DSH input from channel-identified input (#204)', () => {
  const makeSession = (events: Array<{ type: string; data?: unknown }>) => ({
    seq: events.length,
    eventAt: (seq: number) => events[seq],
  }) as unknown as import('@deepseek-ai/dsh-session').Session;
  assert.equal(isExternalChannelTurn(makeSession([
    { type: 'turn/start' },
    { type: 'user/message', data: { source: { kind: 'user' } } },
  ])), false);
  assert.equal(isExternalChannelTurn(makeSession([
    { type: 'turn/start' },
    { type: 'user/message', data: { source: { kind: 'user', identity: { channel: 'qq', conversationType: 'group', conversationId: '200', accountId: '1', speakerId: 'qq:100' } } } },
  ])), true);
  assert.equal(isExternalChannelTurn(makeSession([
    { type: 'turn/start' },
    { type: 'user/message', data: { source: { kind: 'user', identity: { channel: 'wechat', conversationType: 'private', conversationId: 'wx', accountId: '1', speakerId: 'wechat:wx' } } } },
    { type: 'turn/end' },
    { type: 'turn/start' },
    { type: 'user/message', data: { source: { kind: 'user' } } },
  ])), false);
});

test('computer module hot-swaps smoothly between built-in fallback, official CUA, and Windows foreground mode', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-cua-swap-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));

  let officialState: OfficialCuaState = 'off';
  let builtinStops = 0;
  let officialReleases = 0;
  let fgStarts = 0;
  let fgStops = 0;
  const notices: string[] = [];
  const faults = new Faults();
  const agent = fakeAgent('home-1', ['cua_run_code']);

  const module = createComputerModule({
    worldDir,
    worldId: 'w',
    faults,
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browser: fakeBrowser() as never,
    platform: 'win32',
    env: {},
    desktopDriver: () => ({ call: async () => ({}), running: () => true, stop: () => { builtinStops++; } }),
    foregroundDriver: () => ({
      start: async () => { fgStarts++; },
      call: async () => ({}),
      running: () => true,
      stop: () => { fgStops++; },
    }),
    officialCua: {
      state: () => officialState,
      recent: () => [{ at: '2026-12-15T12:00:00Z', action: 'screenshot', app: '记事本', ok: true }],
      release: async () => { officialReleases++; return undefined; },
    },
    notice: text => notices.push(text),
  });

  // 1. Start in built-in fallback mode (official CUA off).
  module.setDesktop(true);
  assert.equal(module.desktopBackend(), 'builtin');
  assert.ok(module.tools(agent).some(tool => tool.name === 'desktop'));
  const revBuiltin = module.revision();

  // Save a legacy desktop procedure AND a web procedure to verify both are preserved across switches.
  const save = module.tools(agent).find(tool => tool.name === 'procedure_save')!;
  await save.execute({ json: JSON.stringify({ name: '点一点', category: 'demo', description: '旧坐标流程', where: 'desktop', params: {}, steps: [{ open: '记事本' }, { click: { x: 10, y: 10 } }] }) } as never, { signal: new AbortController().signal } as never);
  await save.execute({ json: JSON.stringify({ name: '开网页', category: 'demo', description: '网页流程', params: {}, steps: [{ open: 'https://example.com/' }] }) } as never, { signal: new AbortController().signal } as never);

  // 2. Live switch ON DSH official CUA -> stops built-in driver, removes duplicate desktop tool, keeps procedures & catalog.
  officialState = 'ready';
  module.syncOfficialCua('ready');
  assert.equal(builtinStops, 1, 'built-in background driver is stopped to prevent dual-driver conflicts');
  assert.equal(module.desktopBackend(), 'official');
  assert.notEqual(module.revision(), revBuiltin);
  const officialTools = module.tools(agent);
  assert.equal(officialTools.some(tool => tool.name === 'desktop'), false, 'built-in desktop tool hidden under official CUA');
  assert.ok(officialTools.some(tool => tool.name === 'procedure_run'), 'procedure catalog stays available');
  const useText = await officialTools.find(tool => tool.name === 'computer_use')!.execute({} as never, { signal: new AbortController().signal } as never);
  assert.match(String(useText), /cua_run_code（DSH 官方电脑控制/);
  assert.equal(module.status().desktop?.backend, 'official');
  assert.equal(module.status().desktop?.recent[0]?.app, '记事本');
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /官方电脑控制接管/);

  // Web procedures still run; legacy desktop coordinate procedures stay intact and guide model to cua_run_code.
  const runProc = officialTools.find(tool => tool.name === 'procedure_run')!;
  const webOut = await runProc.execute({ path: 'demo/开网页', args: {} } as never, { signal: new AbortController().signal } as never);
  assert.match(String(webOut), /做完了|完成|已打开|demo\/开网页|没有/);
  await assert.rejects(
    () => runProc.execute({ path: 'demo/点一点', args: {} } as never, { signal: new AbortController().signal } as never),
    /已由 DSH 官方「电脑使用」接管.*cua_run_code/,
  );

  // 3. Windows temporary UAC foreground takeover while official CUA is ready -> releases official CUA, runs screen, then hands back on off.
  assert.equal(await module.setForeground(true), undefined);
  assert.equal(officialReleases, 1, 'official CUA released before foreground takeover');
  assert.equal(fgStarts, 1);
  assert.equal(module.foregroundOn(), true);
  assert.equal(module.desktopBackend(), 'builtin');
  assert.equal(module.status().desktop?.running, true, 'foreground mode reports running=true even before lazy background driver starts');
  assert.ok(module.tools(agent).some(tool => tool.name === 'desktop'));

  assert.equal(await module.setForeground(false), undefined);
  assert.equal(fgStops, 1);
  assert.equal(module.foregroundOn(), false);
  assert.equal(module.desktopBackend(), 'official', 'hands back smoothly to official CUA');
  assert.equal(module.tools(agent).some(tool => tool.name === 'desktop'), false);

  // 4. Live switch OFF DSH official CUA -> serialized release barrier completes before built-in desktop driver activates.
  officialState = 'off';
  module.syncOfficialCua('off');
  await module.whenSettled();
  assert.equal(officialReleases, 2);
  assert.equal(module.desktopBackend(), 'builtin');
  assert.ok(module.tools(agent).some(tool => tool.name === 'desktop'));
  assert.equal(notices.length, 2);
  assert.match(notices[1]!, /自动回退到内置电脑控制.*open_tool_group/);

  // 5. Turning desktop switch off while official is ready triggers release.
  officialState = 'ready';
  module.syncOfficialCua('ready');
  module.setDesktop(false);
  await module.whenSettled();
  assert.equal(officialReleases, 3);
  assert.equal(module.desktopOn(), false);
});

test('desktop works completely independently without browser and falls back cleanly from pure-official mode (P0-01 & P0-02)', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-desktop-only-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));

  let officialState: OfficialCuaState = 'ready';
  let browserStops = 0;
  let driverCreated = 0;
  const faults = new Faults();
  const agent = fakeAgent('home-1', ['cua_run_code']);

  const module = createComputerModule({
    worldDir,
    worldId: 'w',
    faults,
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browserEnabled: false,
    browser: { ...fakeBrowser(), stop: () => { browserStops++; } } as never,
    platform: 'win32',
    env: {},
    desktopDriver: () => { driverCreated++; return { call: async () => ({}), running: () => true, stop() {} }; },
    officialCua: { state: () => officialState, recent: () => [], release: async () => undefined },
  });

  // Start in pure official desktop mode with browser disabled.
  module.setDesktop(true);
  assert.equal(module.browserOn(), false);
  assert.equal(module.desktopBackend(), 'official');
  const officialNames = module.tools(agent).map(tool => tool.name);
  assert.ok(!officialNames.some(name => name.startsWith('page_')), 'no browser page_* tools when browser is off');
  assert.ok(officialNames.includes('computer_use'));
  assert.equal(driverCreated, 0);

  // Turn official CUA OFF -> built-in desktop fallback activates automatically even though browser was never turned on.
  officialState = 'off';
  module.syncOfficialCua('off');
  await module.whenSettled();
  assert.equal(module.desktopBackend(), 'builtin');
  assert.equal(driverCreated, 1);
  const fallbackNames = module.tools(agent).map(tool => tool.name);
  assert.ok(fallbackNames.includes('desktop'), 'built-in desktop tool appears without needing browser');
  assert.ok(!fallbackNames.some(name => name.startsWith('page_')), 'page_* tools remain hidden while browser is off');

  // Enable browser, then turn browser off again: desktop must stay untouched.
  module.setBrowser(true);
  assert.ok(module.tools(agent).some(tool => tool.name === 'page_open'));
  module.setBrowser(false);
  assert.equal(browserStops, 1);
  assert.equal(module.desktopBackend(), 'builtin');
  assert.ok(module.tools(agent).some(tool => tool.name === 'desktop'));
  assert.ok(!module.tools(agent).some(tool => tool.name === 'page_open'));
});

test('official->builtin handoff waits for release barrier, surfaces release errors, and survives foreground cancel/concurrency races (P1-06 & P1-07)', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-race-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));

  let officialState: OfficialCuaState = 'ready';
  let gate = deferred<string | undefined>();
  let fgStarts = 0;
  let fgCreated = 0;
  const faults = new Faults();
  const agent = fakeAgent('home-1', ['cua_run_code']);

  const module = createComputerModule({
    worldDir,
    worldId: 'w',
    faults,
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browserEnabled: false,
    browser: fakeBrowser() as never,
    platform: 'win32',
    env: {},
    desktopDriver: () => ({ call: async () => ({}), running: () => false, stop() {} }),
    foregroundDriver: () => {
      fgCreated++;
      return { start: async () => { fgStarts++; }, call: async () => ({}), running: () => true, stop() {} };
    },
    officialCua: { state: () => officialState, recent: () => [], release: () => gate.promise },
  });

  module.setDesktop(true);
  assert.equal(module.desktopBackend(), 'official');

  // 1. Cancel setForeground(true) while officialCua.release() is still pending -> no elevated driver starts.
  const cancelledStart = module.setForeground(true);
  await Promise.resolve();
  await module.setForeground(false);
  gate.resolve(undefined);
  const cancelMsg = await cancelledStart;
  assert.match(cancelMsg ?? '', /已经取消/);
  assert.equal(fgCreated, 0);
  assert.equal(fgStarts, 0);

  // 2. Concurrent setForeground(true) calls while release is pending deduplicate to a single foreground start.
  gate = deferred<string | undefined>();
  const p1 = module.setForeground(true);
  const p2 = module.setForeground(true);
  gate.resolve(undefined);
  assert.deepEqual(await Promise.all([p1, p2]), [undefined, undefined]);
  assert.equal(fgStarts, 1);
  assert.equal(module.status().desktop?.running, true, 'foreground driver running reports desktop.running=true even when lazy background driver is still idle');
  await module.setForeground(false);

  // 3. Official -> built-in fallback holds at 'starting' until release() finishes, and surfaces release failure in faults.
  gate = deferred<string | undefined>();
  officialState = 'off';
  module.syncOfficialCua('off');
  assert.equal(module.desktopBackend(), 'starting', 'built-in desktop waits behind release barrier');
  assert.equal(module.tools(agent).some(tool => tool.name === 'desktop'), false);
  gate.resolve('释放官方电脑控制状态失败：boom');
  await module.whenSettled();
  assert.equal(module.desktopBackend(), 'builtin');
  assert.ok(module.tools(agent).some(tool => tool.name === 'desktop'));
  assert.ok(faults.list().some(f => f.includes('释放官方电脑控制状态失败：boom')));

  // 4. Rapid toggling official on/off 5 cycles ends in a clean single-backend state.
  for (let i = 0; i < 5; i++) {
    gate = deferred<string | undefined>();
    officialState = 'ready';
    module.syncOfficialCua('ready');
    officialState = 'off';
    module.syncOfficialCua('off');
    gate.resolve(undefined);
  }
  await module.whenSettled();
  assert.equal(module.desktopBackend(), 'builtin');
  assert.deepEqual(faults.list(), []);
});

test('per-agent official CUA tool resolution distinguishes cua_run_code vs raw cua and Linux focus-mode wording (P1-08 & P1-09)', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-spec-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));

  const faults = new Faults();
  const winOfficial = createComputerModule({
    worldDir,
    worldId: 'w',
    faults,
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browserEnabled: false,
    browser: fakeBrowser() as never,
    platform: 'win32',
    officialCua: { state: () => 'ready', recent: () => [], release: async () => undefined },
  });
  winOfficial.setDesktop(true);

  const rawCuaAgent = fakeAgent('home-raw', ['cua']);
  const rawUseText = await winOfficial.tools(rawCuaAgent).find(tool => tool.name === 'computer_use')!.execute({} as never, { signal: new AbortController().signal } as never);
  assert.match(String(rawUseText), /cua（DSH 官方电脑控制/);
  assert.doesNotMatch(String(rawUseText), /cua_run_code/);

  const ptcCuaAgent = fakeAgent('home-ptc', ['cua_run_code']);
  const ptcUseText = await winOfficial.tools(ptcCuaAgent).find(tool => tool.name === 'computer_use')!.execute({} as never, { signal: new AbortController().signal } as never);
  assert.match(String(ptcUseText), /cua_run_code（DSH 官方电脑控制/);

  const kdeEnv = { XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' } as NodeJS.ProcessEnv;
  const linuxFocus = createComputerModule({
    worldDir,
    worldId: 'w',
    faults,
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browserEnabled: false,
    browser: fakeBrowser() as never,
    platform: 'linux',
    arch: 'x64',
    env: kdeEnv,
    desktopDriver: () => ({ call: async () => ({}), running: () => false, stop() {} }),
  });
  linuxFocus.setDesktop(true);
  const linuxUseText = await linuxFocus.tools(fakeAgent('home-kde')).find(tool => tool.name === 'computer_use')!.execute({} as never, { signal: new AbortController().signal } as never);
  assert.match(String(linuxUseText), /窗口聚焦模式/);
  assert.match(linuxFocus.tools(fakeAgent('home-kde')).find(tool => tool.name === 'desktop')!.description, /activates that window and moves the pointer/);
});

test('driver lost event clears active window handle AND stops active recording before hwnd reuse (P1-E / P2-18)', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-lost-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));

  let emitEvent: ((name: string) => void) | undefined;
  let helperGen = 1;
  const shotsByGen: { gen: number; hwnd: number; file: string }[] = [];
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { writeFileSync } = await import('node:fs');

  const module = createComputerModule({
    worldDir,
    worldId: 'w',
    faults: new Faults(),
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browserEnabled: false,
    browser: fakeBrowser() as never,
    platform: 'linux',
    arch: 'x64',
    env: { XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland' },
    desktopDriver: listen => {
      emitEvent = listen;
      return {
        call: async (op, args) => {
          if (op === 'windows') {
            const title = helperGen === 1 ? 'Window A' : 'Window B';
            return { windows: [{ hwnd: 101, owner: 0, pid: helperGen, exe: 'kate', title, minimized: false, width: 800, height: 600 }], foreground: 101 };
          }
          if (op === 'shot') {
            const file = String(args?.file ?? '');
            if (file) writeFileSync(file, fakePng);
            shotsByGen.push({ gen: helperGen, hwnd: Number(args?.hwnd ?? 0), file });
            return { width: 800, height: 600, clientWidth: 800, left: 0, top: 0, print: (helperGen === 1 ? '11' : '22').repeat(256) };
          }
          if (op === 'sheet') {
            const file = String(args?.file ?? '');
            if (file) writeFileSync(file, fakePng);
            return { ok: true };
          }
          return { ok: true };
        },
        running: () => true,
        stop() {},
      };
    },
  });
  module.setDesktop(true);
  const desktopTool = module.tools(fakeAgent('home-1')).find(tool => tool.name === 'desktop')!;
  const execCtx = { signal: new AbortController().signal, deferContext() {} } as never;

  // 1. Open Window A (hwnd=101) and start a long background recording (>120s returns immediately after frame 0, schedules frame 1 after 1s).
  await desktopTool.execute({ action: 'open', app: 'Window A' } as never, execCtx);
  await desktopTool.execute({ action: 'record', seconds: 180, every: 1 } as never, execCtx);
  const shotsBeforeLost = shotsByGen.length;
  assert.ok(shotsBeforeLost >= 2, 'Window A opened and recording took initial frame');

  // 2. Helper crashes/restarts -> emits 'lost'; new helper will reuse hwnd=101 for Window B.
  helperGen = 2;
  emitEvent?.('lost');

  // 3. Ordinary shot must refuse stale handle and demand fresh desktop open (without permanently halting desktop).
  await assert.rejects(
    () => desktopTool.execute({ action: 'shot' } as never, execCtx),
    /先 desktop open/,
  );
  assert.equal(module.desktopBackend(), 'builtin');

  // 4. Open Window B (which reuses numeric hwnd=101) and wait past the old recording's 1s frame interval:
  //    ONLY the single open shot for Window B may occur; old recording timer MUST NOT shoot Window B!
  await desktopTool.execute({ action: 'open', app: 'Window B' } as never, execCtx);
  const shotsAfterOpenB = shotsByGen.filter(s => s.gen === 2).length;
  assert.equal(shotsAfterOpenB, 1);
  await new Promise(r => setTimeout(r, 1250));
  assert.equal(shotsByGen.filter(s => s.gen === 2).length, 1, 'old recording timer must never fire against reused hwnd=101 on Window B');
  module.stop();
});

test('browser can be turned off and back on repeatedly while desktop stays active without "module is stopped" (P1-A)', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-browser-reopen-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));

  const faults = new Faults();
  let cdpCalls = 0;
  const tab = { id: 'tab-1', type: 'page', url: 'https://example.com/', title: 'Example', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/tab-1' };
  const makeRealBrowser = () => createBrowser({
    profileDir: join(worldDir, 'browser'),
    faults,
    find: () => 'chrome',
    running: async () => 9222,
    targets: async () => [tab],
    open: async () => tab,
    close: async () => {},
    connect: async () => {
      const listeners = new Set<(method: string) => void>();
      return {
        on(fn: (method: string) => void) {
          listeners.add(fn);
          return () => { listeners.delete(fn); };
        },
        send: async (method: string) => {
          cdpCalls++;
          if (method === 'Page.navigate') {
            queueMicrotask(() => { for (const fn of listeners) fn('Page.loadEventFired'); });
            return { frameId: 'f1' };
          }
          if (method === 'Runtime.evaluate') return { result: { value: { url: 'https://example.com/', title: 'Example', text: 'OK', controls: [] } } };
          return {};
        },
        close() {},
        closed: new Promise<void>(() => {}),
      } as never;
    },
  });

  // Confirm first that a stopped real Browser rejects with "浏览器 module is stopped".
  const probe = makeRealBrowser();
  probe.stop();
  await assert.rejects(() => probe.show(), /module is stopped/);

  // Now verify createComputerModule + real createToolRegistry + createToolCatalog rebinds page_open
  // even when browser is closed and reopened between two agent steps (without an intermediate attach()).
  const requests: GenerateOptions[] = [];
  let stepScript: Array<{ name: string; id: string; args?: Record<string, unknown> }> = [];
  const { ctx, root } = await hostFixture(t, async function* (request) {
    requests.push(request);
    const next = stepScript.shift();
    if (next) {
      yield* toolCall(next.name, next.id, next.args)();
      return;
    }
    yield* textResponse('ok');
  });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('home-browser-reopen'), meta: { cwd: root }, agentOptions: { provider: 'test', model: 'test' } });
  const module = createComputerModule({
    worldDir,
    worldId: 'w',
    faults,
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browser: makeRealBrowser,
    platform: 'win32',
    desktopDriver: () => ({ call: async () => ({}), running: () => true, stop() {} }),
  });
  const catalog = createToolCatalog(ctx);
  const registry = createToolRegistry({
    faults,
    logger: { error() {} },
    tools: () => [],
    isHome: a => a.id === agent.id,
    inWorld: () => true,
    catalog,
    extras: {
      tools: () => [],
      groups: () => [{ id: 'computer', description: 'Browser, computer, and saved procedures', tools: a => module.tools(a) }],
      revision: a => module.revision(a),
    },
  });
  module.setDesktop(true);
  assert.equal(registry.attach(agent), true);

  const runToolStep = async (steps: Array<{ name: string; id: string; args?: Record<string, unknown> }>) => {
    stepScript = [...steps];
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'run' }] }));
    await agent.whenIdle();
  };
  const findToolResult = (id: string) => requests.at(-1)?.messages.findLast((m): m is Extract<typeof m, { role: 'tool' }> => m.role === 'tool' && m.toolCallId === id);

  await runToolStep([{ name: 'open_tool_group', id: 'open-0', args: { group: 'computer' } }]);
  assert.equal(findToolResult('open-0')?.isError, false);
  for (let round = 1; round <= 3; round++) {
    const prevRevision = module.revision(agent);
    module.setBrowser(false);
    assert.equal(module.browserOn(), false);
    assert.equal(module.desktopBackend(), 'builtin', `round ${round}: desktop stays intact`);
    assert.throws(() => module.show(), /先打开「我的浏览器」/);

    // Reopen browser WITHOUT an intermediate toolRegistry.attach(agent) -> revision MUST still advance so registered page_open rebinds!
    module.setBrowser(true);
    assert.equal(module.browserOn(), true);
    assert.notEqual(module.revision(agent), prevRevision, `round ${round}: revision must advance across off->on without intermediate sync`);
    assert.equal(registry.attach(agent), true, `round ${round}: toolRegistry must detect new browserGeneration and re-offer computer group`);

    const beforeCalls = cdpCalls;
    await module.show();
    await runToolStep([
      { name: 'open_tool_group', id: `open-${round}`, args: { group: 'computer' } },
      { name: 'page_open', id: `page-${round}`, args: { url: 'https://example.com/' } },
    ]);
    const res = findToolResult(`page-${round}`);
    assert.ok(res, `round ${round}: page_open tool result recorded`);
    assert.equal(res.isError, false, `round ${round}: registered page_open must not hit stale stopped browser: ${JSON.stringify(res.content)}`);
    const rendered = res.content.map(b => b.type === 'text' ? b.text : '').join('\n');
    assert.match(rendered, /example\.com/);
    assert.ok(cdpCalls > beforeCalls, `round ${round}: real browser queue & CDP ran cleanly after reopen`);
  }
  registry.clear();
  module.stop();
});

test('back-to-back official CUA releases keep barrier held until LAST release settles, and foreground races preserve errors & newer instances (P1-B, P1-C, P2-A)', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'computer-barriers-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));

  let officialState: OfficialCuaState = 'ready';
  const releaseGates: ReturnType<typeof deferred<string | undefined>>[] = [];
  const fgStartGates: ReturnType<typeof deferred<void>>[] = [];
  const fgStopped: number[] = [];
  let fgAlive = false;
  const faults = new Faults();

  const agentTools = new Set<string>(['cua']);
  const dynamicAgent = {
    id: 'home-dyn',
    ctx: { tools: { get: (name: string) => agentTools.has(name) ? { name } : undefined } },
  } as unknown as Agent;

  const module = createComputerModule({
    worldDir,
    worldId: 'w',
    faults,
    store: { commitRecords: async () => {}, hasRecord: () => false },
    archived: () => true,
    attachments: () => undefined,
    browserEnabled: false,
    browser: fakeBrowser() as never,
    platform: 'win32',
    desktopDriver: () => ({ call: async () => ({}), running: () => false, stop() {} }),
    foregroundDriver: () => {
      const idx = fgStartGates.length;
      const g = deferred<void>();
      fgStartGates.push(g);
      return {
        start: async () => { await g.promise; fgAlive = true; },
        call: async () => ({}),
        running: () => fgAlive,
        stop: () => { fgStopped.push(idx); fgAlive = false; },
      };
    },
    officialCua: {
      state: () => officialState,
      recent: () => [],
      release: () => {
        const g = deferred<string | undefined>();
        releaseGates.push(g);
        return g.promise;
      },
    },
  });

  module.setDesktop(true);
  assert.equal(module.desktopBackend(), 'official');

  // P2-A: revision(agent) tracks per-agent official tool transitions (cua -> cua_run_code -> pending).
  const revRaw = module.revision(dynamicAgent);
  agentTools.delete('cua');
  agentTools.add('cua_run_code');
  const revPtc = module.revision(dynamicAgent);
  assert.notEqual(revPtc, revRaw, 'revision(agent) changes when agent switches from cua to cua_run_code');
  agentTools.clear();
  const revPending = module.revision(dynamicAgent);
  assert.notEqual(revPending, revPtc, 'revision(agent) changes when official tool disappears from agent');
  agentTools.add('cua_run_code');

  // P1-B: T0 ready -> T1 off (rel1) -> T2 ready -> T3 off (rel2) -> T4 rel1 settles while rel2 pending!
  officialState = 'off';
  module.syncOfficialCua('off'); // queues rel1
  assert.equal(module.desktopBackend(), 'starting');
  officialState = 'ready';
  module.syncOfficialCua('ready');
  officialState = 'off';
  module.syncOfficialCua('off'); // queues rel2 behind rel1
  await Promise.resolve();
  assert.ok(releaseGates.length >= 1);
  releaseGates[0]!.resolve(undefined);
  await new Promise(r => setTimeout(r, 15));
  // CRITICAL: rel2 is still pending, so builtin desktop MUST NOT appear yet!
  assert.equal(module.desktopBackend(), 'starting', 'barrier stays held while second release is still pending');
  assert.equal(module.tools(dynamicAgent).some(tool => tool.name === 'desktop'), false);
  releaseGates[1]!.resolve(undefined);
  await module.whenSettled();
  assert.equal(module.desktopBackend(), 'builtin', 'builtin desktop activates only after LAST queued release settles');
  assert.ok(module.tools(dynamicAgent).some(tool => tool.name === 'desktop'));

  // P1-C #1: Original UAC / foreground start error MUST NOT be overwritten with "前台模式已经取消" under official ready.
  officialState = 'ready';
  module.syncOfficialCua('ready');
  const failAttempt = module.setForeground(true);
  await new Promise(r => setTimeout(r, 10));
  releaseGates.at(-1)!.resolve(undefined);
  await new Promise(r => setTimeout(r, 10));
  fgStartGates.at(-1)!.reject(new Error('伙伴没有同意管理员权限'));
  const failReason = await failAttempt;
  assert.equal(failReason, '伙伴没有同意管理员权限', 'original UAC failure message is preserved');
  assert.equal(module.desktopBackend(), 'official');

  // P1-C #2: Late rejection of a cancelled foreground start MUST NOT kill a newer active foreground instance.
  const staleStart = module.setForeground(true);
  await new Promise(r => setTimeout(r, 10));
  releaseGates.at(-1)!.resolve(undefined);
  await new Promise(r => setTimeout(r, 10));
  const staleGate = fgStartGates.at(-1)!;
  await module.setForeground(false); // cancel staleStart while staleGate is still unresolved
  const freshStart = module.setForeground(true);
  await new Promise(r => setTimeout(r, 10));
  releaseGates.at(-1)!.resolve(undefined);
  await new Promise(r => setTimeout(r, 10));
  fgStartGates.at(-1)!.resolve(); // newer foreground succeeds!
  assert.equal(await freshStart, undefined);
  assert.equal(module.foregroundOn(), true);
  staleGate.reject(new Error('late stale rejection'));
  assert.equal(await staleStart, '前台模式已经取消');
  assert.equal(module.foregroundOn(), true, 'stale rejection must NEVER tear down the newer active foreground instance');
  await module.setForeground(false);
  module.stop();
});

test('complete world prompt uses local CUA guidance only when allowed and preserves ptc-mode images', async t => {
  const requests: GenerateOptions[] = [];
  let pendingCall: { name: string; id: string; args: Record<string, unknown> } | undefined;
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('ok'), { includeHarnessIdentity: true });
  class InHistoryAdapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string) {
      return { provider, id: model, name: model, context: { contextWindow: 1048576 }, defaultMaxTokens: 4096, systemPromptUpdate: 'in-history' as const };
    }
    override stream(request: GenerateOptions) {
      requests.push(request);
      if (pendingCall) {
        const next = pendingCall;
        pendingCall = undefined;
        return toolCall(next.name, next.id, next.args)();
      }
      return textResponse('ok');
    }
  }
  ctx.llm.registerAdapter(['history'], new InHistoryAdapter());
  const room = join(root, 'room');
  const worldConfig = { worldId: 'w', agentPreset: 'standard', timeZone: 'Asia/Shanghai', archiveScope: 'home' as const };
  const store = createArchiveStore({ ...worldConfig, root }, new Faults());
  cleanup.push(() => store.close());

  const promptAssemblies: WorldPromptAssemblies = new WeakMap();
  let cuaAllowed = false;
  let runtimeToken: symbol | undefined;
  let homeId = '';

  guardWorldContext(ctx, promptAssemblies, session => session.header.cwd === room ? runtimeToken : undefined, session => session.header.cwd === room);

  const runtime = createWorldRuntime(
    ctx,
    worldConfig,
    store,
    {
      prompt: { file: DEFAULT_TEMPLATE_FILE, names: worldNames({ companionName: '小鱼' }) },
      promptAssemblies,
      isHome: id => id === homeId,
      inWorkspace: id => ctx.agents.get(SessionId(id))?.session.header.cwd === room,
      extraPrompt: agent => (cuaAllowed && agent.id === homeId) ? localCuaGuidance(agent) : undefined,
      suppressStepMessage: (agent, message) => isCuaPtcModeReminder(message) && !(cuaAllowed && agent.id === homeId),
      toolGuard: ({ name, agent }) => cuaToolRefusal({
        name,
        isHome: agent?.id === homeId,
        desktopEnabled: cuaAllowed,
        officialState: cuaAllowed ? 'ready' : 'off',
        foregroundActive: false,
      }),
    },
  );
  runtimeToken = runtime.scopeToken;
  await runtime.start();
  cleanup.push(() => runtime.stop());

  // Simulate DSH 0.3 official CUA registering its prompt section + own-layer cua_run_code tool + ptc-mode messages (both CUA text reminder and image payload).
  const { agent: home } = await ctx.agents.create({ sessionId: SessionId('home-cua-prompt'), meta: { cwd: room, agentPreset: 'standard' }, agentOptions: { provider: 'history', model: 'test' } });
  homeId = home.id;
  const disposeCuaPrompt = home.ctx.systemPrompt.section({
    name: CUA_PROMPT_SECTION,
    order: 3000,
    text: 'OFFICIAL_CUA_API_DOCS: use cua.getApp()',
  });
  let cuaExecuted = 0;
  const disposeCuaTool = home.ctx.tools.register(defineTool({
    name: 'cua_run_code',
    description: 'Run CUA code',
    parameters: { code: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => { cuaExecuted++; return 'ran'; },
  }));
  const disposePtcMessages = ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    return {
      ...decision,
      messages: [
        ...decision.messages,
        createUserMessage({
          source: { kind: 'ptc-mode' } as never,
          content: [{ type: 'text', text: '<system-reminder>This session has a fresh persistent PTC environment for `cua_run_code`. Previous variables were cleared.</system-reminder>' }],
        }),
        createUserMessage({
          source: { kind: 'ptc-mode' } as never,
          content: [
            { type: 'text', text: 'Deferred screenshot result' },
            { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' } as never,
          ],
        }),
      ],
    };
  });
  cleanup.push(disposePtcMessages, disposeCuaTool, disposeCuaPrompt);

  // Turn 1: official CUA disallowed -> CUA prompt hidden, harness:identity isolated, CUA ptc reminder stripped, ptc image PRESERVED, tool guarded.
  pendingCall = { name: 'cua_run_code', id: 'c1', args: { code: '1+1' } };
  home.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }));
  await home.whenIdle();
  const sys1 = requests.at(-1)!.messages.filter(m => m.role === 'system').flatMap(m => m.content).map(b => b.type === 'text' ? b.text : '').join('\n');
  assert.doesNotMatch(sys1, /OFFICIAL_CUA_API_DOCS|官方电脑控制（cua_run_code）/, 'host and local CUA guidance hidden when disallowed');
  assert.doesNotMatch(sys1, /DeepSeek Harness/, 'host identity still isolated');
  const userBlocks1 = requests.at(-1)!.messages.filter(m => m.role === 'user').flatMap(m => m.content);
  const userText1 = userBlocks1.map(b => b.type === 'text' ? b.text : '').join('\n');
  assert.doesNotMatch(userText1, /fresh persistent PTC environment for `cua_run_code`/, 'CUA ptc-mode text reminder stripped when official CUA is disallowed');
  assert.ok(userBlocks1.some(b => b.type === 'image'), 'ptc-mode image payload MUST NOT be stripped');

  const denied = requests.at(-1)!.messages.findLast((m): m is Extract<typeof m, { role: 'tool' }> => m.role === 'tool' && m.toolCallId === 'c1');
  assert.equal(denied?.isError, true);
  assert.equal(cuaExecuted, 0);

  // Turn 2: enable local CUA guidance while keeping the host prompt fully isolated.
  cuaAllowed = true;
  home.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '帮我操作电脑' }] }));
  await home.whenIdle();
  const sys2 = requests.at(-1)!.messages.filter(m => m.role === 'system').flatMap(m => m.content).map(b => b.type === 'text' ? b.text : '').join('\n');
  assert.match(sys2, /官方电脑控制（cua_run_code）/, 'local guidance appears when allowed');
  assert.match(sys2, /cua\.getCapabilities\(\)/);
  assert.doesNotMatch(sys2, /OFFICIAL_CUA_API_DOCS/, 'host CUA section never passes through');
  assert.doesNotMatch(sys2, /DeepSeek Harness/, 'host identity remains isolated even when CUA is allowed');

  // Turn 3 (consecutive step with identical persona+CUA sections): must NOT trigger redundant retirement/series reset.
  const sysNodesBefore = home.session.surface.nodes
    .map(seq => home.session.eventAt(seq))
    .filter(ev => ev?.type === 'system/message').length;
  home.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] }));
  await home.whenIdle();
  const sysNodesAfter = home.session.surface.nodes
    .map(seq => home.session.eventAt(seq))
    .filter(ev => ev?.type === 'system/message').length;
  assert.equal(sysNodesAfter, sysNodesBefore, 'steady-state persona+CUA prompt does not repeatedly rebuild system/message on consecutive turns');

  // The tool still runs normally when allowed.
  pendingCall = { name: 'cua_run_code', id: 'c2', args: { code: '1+1' } };
  home.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '再看一眼' }] }));
  await home.whenIdle();

  const allowed = requests.at(-1)!.messages.findLast((m): m is Extract<typeof m, { role: 'tool' }> => m.role === 'tool' && m.toolCallId === 'c2');
  assert.equal(allowed?.isError, false);
  assert.equal(cuaExecuted, 1);

  cuaAllowed = false;
  home.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '关闭电脑控制' }] }));
  await home.whenIdle();
  const sys3 = requests.at(-1)!.messages.filter(m => m.role === 'system').flatMap(m => m.content).map(b => b.type === 'text' ? b.text : '').join('\n');
  assert.doesNotMatch(sys3, /官方电脑控制（cua_run_code）|OFFICIAL_CUA_API_DOCS|DeepSeek Harness/);
});

test('local CUA guidance follows the actual agent tool', () => {
  assert.equal(localCuaGuidance(fakeAgent('no-cua', [])), undefined);
  assert.match(localCuaGuidance(fakeAgent('raw', ['cua'])) ?? '', /官方电脑控制（cua）/);
  assert.doesNotMatch(localCuaGuidance(fakeAgent('raw', ['cua'])) ?? '', /官方电脑控制（cua_run_code）/);
  assert.match(localCuaGuidance(fakeAgent('program', ['cua_run_code'])) ?? '', /官方电脑控制（cua_run_code）/);
});

test('compaction excludes CUA text reminders & runtime notices while preserving ptc-mode image messages (P1-05)', () => {
  for (const kind of ['cua-activity', 'cua-held-inputs', 'cua-inputs-released']) {
    assert.ok(injectedSources.has(kind), `${kind} should be treated as injected runtime noise`);
  }
  assert.equal(injectedSources.has('ptc-mode'), false, 'broad ptc-mode is NOT blindly marked noise');

  const cuaReminder = createUserMessage({
    source: { kind: 'ptc-mode' } as never,
    content: [{ type: 'text', text: '<system-reminder>This session has a fresh persistent PTC environment for `cua_run_code`. Previous variables were cleared.</system-reminder>' }],
  });
  const ptcImage = createUserMessage({
    source: { kind: 'ptc-mode' } as never,
    content: [{ type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' } as never],
  });
  const cuaActivity = createUserMessage({
    source: { kind: 'cua-activity' } as never,
    content: [{ type: 'text', text: 'user moved mouse' }],
  });

  assert.equal(isCuaPtcModeReminder(cuaReminder), true);
  assert.equal(isCuaPtcModeReminder(ptcImage), false);
  assert.equal(isInjectedRuntimeMessage(cuaReminder), true);
  assert.equal(isInjectedRuntimeMessage(ptcImage), false);

  const messages: Message[] = [
    createUserMessage({ source: { kind: 'dsh-world-life', quietWake: true }, content: [{ type: 'text', text: '【我的时间】第一次' }] }),
    cuaReminder,
    cuaActivity,
    createUserMessage({ source: { kind: 'dsh-world-life', quietWake: true }, content: [{ type: 'text', text: '【我的时间】第二次' }] }),
  ];
  const folded = foldQuietWakes(messages);
  assert.equal(folded.length, 1, 'CUA text reminder and cua-activity do not break consecutive quiet wake folding');
  assert.match((folded[0]!.content[0] as { text: string }).text, /连续 2 次醒来/);
  assert.equal(hasConversation([cuaReminder, cuaActivity]), false, 'CUA runtime notices alone do not count as visible conversation');
  assert.equal(hasConversation([ptcImage]), true, 'ptc-mode image payloads remain real conversation content');
});

test('KDE+Wayland helper detection, arch awareness, command selection, desktop executable parsing, and optional live read-only probe (P2-20)', async t => {
  const kdeEnv = { XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland' };
  assert.equal(isKdeWayland(kdeEnv), true);
  assert.equal(isKdeWayland({ DESKTOP_SESSION: 'plasma', WAYLAND_DISPLAY: 'wayland-0' }), true);
  assert.equal(isKdeWayland({ XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'x11' }), false);
  assert.equal(isKdeWayland({ XDG_CURRENT_DESKTOP: 'GNOME', XDG_SESSION_TYPE: 'wayland' }), false);
  assert.equal(desktopSupported('linux', kdeEnv, 'x64'), true);
  assert.equal(desktopSupported('linux', kdeEnv, 'arm64'), true, 'precompiled arm64 static binary is also bundled');
  assert.equal(desktopSupported('linux', kdeEnv, 'arm64', () => false), false, 'missing binary is reported unsupported upfront');
  assert.equal(desktopSupported('linux', kdeEnv, 'riscv64'), false, 'unbundled arch without binary is reported unsupported upfront');
  assert.equal(desktopSupported('linux', {}, 'x64'), false);
  assert.match(moduleLimits('linux', () => 'chrome', { env: kdeEnv, arch: 'riscv64', hasHelper: () => false }).desktop ?? '', /当前架构（riscv64）暂未适配/);
  assert.match(moduleLimits('linux', () => 'chrome', { env: kdeEnv, arch: 'arm64', hasHelper: () => false }).desktop ?? '', /当前架构（arm64）缺少预编译/);
  assert.equal(executable('org.kde.konsole.desktop'), 'konsole');
  assert.equal(executable('google-chrome.desktop'), 'google-chrome');
  assert.equal(executable('C:\\Program Files\\WeChat\\WeChat.exe'), 'WeChat');
  assert.deepEqual(defaultHelperCommand('linux', 'x64'), [kdeWaylandBinary('x64')]);
  assert.deepEqual(defaultHelperCommand('linux', 'arm64'), [kdeWaylandBinary('arm64')]);
  assert.ok(kdeWaylandBinary('x64').endsWith('dsh-kde-wayland-linux-amd64'));
  assert.ok(kdeWaylandBinary('arm64').endsWith('dsh-kde-wayland-linux-arm64'));
  assert.ok(existsSync(kdeWaylandBinary('x64')), 'precompiled static linux-amd64 binary is bundled');
  assert.ok(existsSync(kdeWaylandBinary('arm64')), 'precompiled static linux-arm64 binary is bundled');

  // Self-contained check on Linux x64/arm64 without touching a live desktop session.
  if (process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64')) {
    const versionOut = execFileSync(kdeWaylandBinary(process.arch), ['--version'], { encoding: 'utf8', timeout: 5_000 }).trim();
    assert.match(versionOut, /^dsh-kde-wayland \d+\.\d+\.\d+$/);
  }

  // Opt-in live desktop session check (never touches real desktop processes during default npm test).
  if (process.env.DSH_LIVE_KDE_TEST === '1' && process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64') && isKdeWayland()) {
    const faults = new Faults();
    const driver = createDesktopDriver({ faults, platform: 'linux' });
    t.after(() => driver.stop());
    const listed = await driver.call('windows');
    assert.ok(Array.isArray(listed.windows));
    const apps = await driver.call('apps');
    assert.ok(Array.isArray(apps.apps));
    assert.deepEqual(faults.list(), []);
  }
});

test('console UI renders official CUA enhancement, KDE focus mode, atomic foreground toggle, and disabled-but-enabled close button (P1-09 & P1-13)', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (worldId: string) => { Modules: unknown; Computer: unknown } } } | undefined;
  const requests: { url: string; body: unknown }[] = [];
  const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), useState: (value: unknown) => [value, () => {}], useEffect: () => {}, useRef: (current: unknown) => ({ current }) };
  runInNewContext(source, {
    fetch: async (url: string, options?: { body?: string }) => {
      requests.push({ url, body: options?.body ? JSON.parse(options.body) : undefined });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  const { Modules, Computer } = loaded!.factory(() => react).__test('fish');
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const expand = (node: unknown): El[] => {
    if (node == null || typeof node === 'boolean') return [];
    if (Array.isArray(node)) return node.flatMap(expand);
    if (typeof node !== 'object') return [];
    const el = node as El;
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return [el, ...el.children.flatMap(expand)];
  };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const renderDesktopNode = (d: object) => react.createElement(Modules, {
    running: true,
    modules: {
      wechat: { available: false, enabled: false, running: false },
      qq: { available: false, enabled: false, running: false },
      computer: { available: true, enabled: false, running: false },
      desktop: d,
      foreground: { available: false, enabled: false, running: false },
    },
  });

  const official = text(renderDesktopNode({ available: true, enabled: true, running: true, official: 'ready', backend: 'official' }));
  assert.match(official, /我用电脑 · 官方电脑使用（增强）关闭官方前台/);
  assert.match(official, /关闭官方「电脑使用」后会自动回退到内置模式/);

  const linuxKdeNode = renderDesktopNode({ available: true, enabled: true, running: true, backend: 'builtin', foregroundAvailable: false });
  const linuxKde = text(linuxKdeNode);
  assert.match(linuxKde, /我用电脑 · 窗口聚焦模式关闭开启/);
  assert.equal(expand(linuxKdeNode).some(el => el.type === 'button' && text(el) === '前台'), false, 'no Windows foreground button on Linux KDE');
  assert.match(linuxKde, /KDE Wayland 窗口聚焦模式/);

  // Clicking "前台" from Off sends one single atomic { desktop: true, foreground: true } POST (P1-13).
  const offTree = expand(renderDesktopNode({ available: true, enabled: false, running: false, foregroundAvailable: true }));
  const fgBtn = offTree.find(el => el.type === 'button' && text(el) === '前台');
  assert.ok(fgBtn);
  (fgBtn!.props!.onClick as () => void)();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.at(-1)?.body, { desktop: true, foreground: true }, 'Off -> Foreground is one atomic request');

  // macOS user whose official CUA turned off while desktop.enabled=true MUST still see a "关闭" button (P1-13).
  const unavailableEnabledTree = expand(renderDesktopNode({ available: false, enabled: true, running: false, reason: 'macOS 上请先在 DSH 设置中开启官方「电脑使用」，再打开「我用电脑」。' }));
  const closeBtn = unavailableEnabledTree.find(el => el.type === 'button' && text(el) === '关闭');
  assert.ok(closeBtn, 'disabled-but-enabled desktop row exposes a close button');
  (closeBtn!.props!.onClick as () => void)();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.at(-1)?.body, { desktop: false });

  const card = text(react.createElement(Computer, {
    zone: 'Asia/Shanghai',
    computer: {
      browser: { state: 'stopped', binary: null },
      dir: '/w/procedures',
      categories: [],
      desktop: { running: true, backend: 'official', recent: [{ at: '2026-12-15T12:00:00Z', action: 'screenshot', app: '微信', ok: true }] },
    },
  }));
  assert.match(card, /我用电脑 · 官方电脑使用运行中20:00 screenshot · 微信/);
});
