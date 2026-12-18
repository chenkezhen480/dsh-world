import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import type { Faults } from 'dsh-world-core/internal/faults';
import type { ArchiveStore } from 'dsh-world-core/internal/store';
import { createBrowser, type Browser } from './browser/browser.ts';
import { findBrowser } from './browser/edge.ts';
import { createAlarmFacts } from './procedures/alarm.ts';
import { createComputerRecorder } from './procedures/archive.ts';
import { createProcedureLibrary } from './procedures/library.ts';
import { computerTools, type OfficialCuaToolSpec } from './tools.ts';
import { createDesktop, type Desktop } from './desktop/desktop.ts';
import { createDesktopDriver, kdeWaylandBinary, type DesktopDriver } from './desktop/driver.ts';
import { createScreen, type Screen } from './desktop/screen.ts';
import { STOPPED } from './desktop/turns.ts';
import { officialCuaToolFor, type OfficialCuaAction, type OfficialCuaState } from './cua.ts';

export type DesktopBackend = 'off' | 'builtin' | 'official' | 'starting';

/** Whether the current Linux environment is running a KDE Plasma + Wayland session. */
export function isKdeWayland(env: NodeJS.ProcessEnv = process.env): boolean {
  const sessionType = (env.XDG_SESSION_TYPE ?? '').toLowerCase();
  const wayland = sessionType === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
  if (!wayland) return false;
  const desktop = `${env.XDG_CURRENT_DESKTOP ?? ''}:${env.DESKTOP_SESSION ?? ''}`.toLowerCase();
  return desktop.includes('kde') || desktop.includes('plasma');
}

/** Whether built-in UAC foreground mode is supported (Windows only). */
export const foregroundSupported = (platform: NodeJS.Platform = process.platform) => platform === 'win32';

/** Built-in desktop fallback support: Windows (`win32.ps1`) and Linux KDE+Wayland when a helper binary is available for this arch. */
export const desktopSupported = (
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  arch: string = process.arch,
  hasHelper: (path: string) => boolean = existsSync,
) => platform === 'win32' || (platform === 'linux' && isKdeWayland(env) && hasHelper(kdeWaylandBinary(arch)));

/**
 * Why her browser or her use of the computer cannot run on this machine, in the words the console shows; nothing for
 * one that can. The console's rows and its refusals both read it, so they never disagree.
 */
export function moduleLimits(
  platform: NodeJS.Platform = process.platform,
  browser: () => string | undefined = findBrowser,
  options?: { officialCua?: OfficialCuaState; env?: NodeJS.ProcessEnv; arch?: string; hasHelper?: (path: string) => boolean },
): { computer?: string; desktop?: string } {
  const env = options?.env ?? process.env;
  const arch = options?.arch ?? process.arch;
  const hasHelper = options?.hasHelper ?? existsSync;
  const officialActive = options?.officialCua === 'ready' || options?.officialCua === 'starting';
  const desktopOk = officialActive || desktopSupported(platform, env, arch, hasHelper);
  let desktopReason: string | undefined;
  if (!desktopOk) {
    if (platform === 'darwin') {
      desktopReason = 'macOS 上请先在 DSH 设置中开启官方「电脑使用」，再打开「我用电脑」。';
    } else if (platform === 'linux' && isKdeWayland(env)) {
      desktopReason = arch === 'x64' || arch === 'arm64'
        ? `当前架构（${arch}）缺少预编译的 KDE Wayland 助手，请参照 src/ecosystem/computer/desktop/kde-wayland/README.md 从 src/ 目录使用 go build 重新编译，或开启 DSH 官方「电脑使用」。`
        : `当前架构（${arch}）暂未适配 KDE Wayland 内置助手（目前支持 linux/amd64 与 linux/arm64）；请先完成对应架构适配，或开启 DSH 官方「电脑使用」。`;
    } else {
      desktopReason = '我用电脑的内置模式支持 Windows 和 Linux (KDE Wayland)；其他环境请先在 DSH 设置中开启官方「电脑使用」。';
    }
  }
  return {
    ...(browser() ? {} : { computer: '这台电脑上找不到 Edge 或 Chrome，我的浏览器要用其中一个。' }),
    ...(desktopReason ? { desktop: desktopReason } : {}),
  };
}

/** A helper as the module uses it; only foreground mode's is started ahead of use. */
type Hands = Pick<DesktopDriver, 'call' | 'running' | 'stop'> & Partial<Pick<DesktopDriver, 'start'>>;

/**
 * Her own browser and her use of the partner's computer, for her home only. Browser (`page_*`) and desktop access
 * are decoupled so users can enable desktop control independently (for example on Linux KDE Wayland or with DSH's
 * official Computer Use even without Edge/Chrome installed). When DSH's official Computer Use is enabled and ready,
 * desktop access enhances and defers to it; when turned off, it falls back cleanly to the built-in desktop helper.
 */
export function createComputerModule(deps: {
  worldDir: string; worldId: string; faults: Faults; store: Pick<ArchiveStore, 'commitRecords' | 'hasRecord'>; archived(sessionId: string): boolean;
  attachments(): AttachmentStore | undefined; browser?: Browser | (() => Browser);
  /** Whether her dedicated browser (`page_*`) is enabled; defaults to true for backward compatibility. */
  browserEnabled?: boolean;
  platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; arch?: string;
  desktopDriver?(events: (name: string) => void): Hands;
  /** Foreground mode's helper; by default the same helper started as administrator on Windows. */
  foregroundDriver?(events: (name: string) => void): Hands;
  /** Live observer/controller for DSH's built-in official Computer Use (`dsh-cua`). */
  officialCua?: { state(): OfficialCuaState; recent(): readonly OfficialCuaAction[]; release(): Promise<string | undefined> };
  /** Her name on the banner while she acts. */
  companion?(): string;
  /** A word into her home, at her next step or as a turn of its own: how she hears the partner stopped her or switched backends. */
  notice?(text: string): void;
  /** Called after asynchronous backend hand-offs settle so the console snapshot refreshes immediately. */
  onChanged?(): void;
}) {
  const token = randomUUID();
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const library = createProcedureLibrary(join(deps.worldDir, 'procedures'), { faults: deps.faults });
  const makeBrowser = () => typeof deps.browser === 'function' ? deps.browser() : (deps.browser ?? createBrowser({ profileDir: join(deps.worldDir, 'browser'), faults: deps.faults }));
  const recorder = createComputerRecorder({ store: deps.store, worldId: deps.worldId, archived: deps.archived });
  let generation = 0;
  let browserGeneration = 0;
  let browserOn = deps.browserEnabled ?? true;
  let browser: Browser | undefined = browserOn ? makeBrowser() : undefined;
  if (browser) browserGeneration++;
  let rawAlarmFacts = browser ? createAlarmFacts({ library, browser }) : undefined;
  const ensureBrowser = (): Browser => {
    if (!browser) {
      const created = makeBrowser();
      browser = created;
      browserGeneration++;
      rawAlarmFacts = createAlarmFacts({ library, browser: created });
      return created;
    }
    return browser;
  };
  let desktopWanted = false;
  let officialState: OfficialCuaState = deps.officialCua?.state() ?? 'absent';
  let lastLiveBackend: 'builtin' | 'official' | undefined;
  let pendingOfficialReleases = 0;
  let releaseBarrier: Promise<void> = Promise.resolve();
  let desktopUse: { generation: number; driver: Hands; desktop: Desktop; foreground?: { generation: number; driver: Hands; screen: Screen } } | undefined;
  let foregroundStart: { token: symbol; driver?: Hands; result: Promise<string | undefined> } | undefined;
  const signFault = (text: string | undefined) => { if (text) deps.faults.set('desktop-sign', text); else deps.faults.clear('desktop-sign'); };
  const builtinSupported = () => desktopSupported(platform, deps.env, arch, deps.desktopDriver ? () => true : existsSync);

  function stopForegroundStart(): void {
    const pending = foregroundStart;
    foregroundStart = undefined;
    pending?.driver?.stop();
  }
  function stopForeground(): void {
    stopForegroundStart();
    const foreground = desktopUse?.foreground;
    if (!foreground) return;
    foreground.screen.reset(); foreground.driver.stop();
    delete desktopUse!.foreground;
  }
  // What she recorded goes with the switch, like the window she had open.
  function stopBuiltinDesktop(): void { stopForeground(); desktopUse?.desktop.reset(); desktopUse?.driver.stop(); desktopUse = undefined; deps.faults.clear('desktop-sign'); }
  function startBuiltinDesktop(): boolean {
    if (desktopUse) return true;
    if (!builtinSupported()) return false;
    const listen = (name: string) => { if (desktopUse?.driver === driver) events(name); };
    const driver: Hands = deps.desktopDriver?.(listen) ?? createDesktopDriver({ faults: deps.faults, events: listen, platform });
    const desktop = createDesktop({ driver, focusMode: platform === 'linux', ...(deps.companion ? { companion: deps.companion } : {}), signFault });
    desktopUse = { generation: ++generation, driver, desktop };
    deps.faults.clear('desktop');
    return true;
  }
  /** The active backend for her desktop access right now. */
  function desktopBackend(): DesktopBackend {
    if (!desktopWanted) return 'off';
    if (desktopUse?.foreground) return 'builtin';
    if (pendingOfficialReleases > 0) return 'starting';
    if (officialState === 'ready') return 'official';
    if (officialState === 'starting') return 'starting';
    return desktopUse ? 'builtin' : 'off';
  }
  /** Serialized official CUA release so teardown always completes before built-in fallback takes over. */
  function runOfficialRelease(): Promise<void> {
    if (!deps.officialCua) return Promise.resolve();
    const run = async () => {
      const failure = await deps.officialCua!.release();
      if (failure) deps.faults.set('desktop-cua', failure);
      else deps.faults.clear('desktop-cua');
    };
    releaseBarrier = releaseBarrier.then(run, run);
    return releaseBarrier;
  }
  /** The partner pressed stop on the sign. A step that was cut off tells her itself; otherwise she is told here. */
  function stopped(): void {
    if (!desktopUse) return;
    stopForegroundStart();
    const back = desktopUse.desktop.halt(), front = desktopUse.foreground?.screen.halt();
    const cut = back.cut || front?.cut === true, recording = back.recording || front?.recording === true;
    if (cut) return;
    deps.notice?.(`（伙伴刚才按了停下。需要伙伴在本机控制台关闭再打开「我用电脑」才能恢复。${recording ? '正在录的那一段停在了按下的地方，录到的还能用 desktop review 看。' : ''}）`);
  }
  /** What a helper says it saw happen: stop button on the sign, or helper exit requiring handle reset. */
  const events = (name: string) => {
    if (name === 'stop') stopped();
    else if (name === 'lost') {
      // Clear cached window handles when a helper restarts so re-issued numeric IDs never target the wrong window,
      // without permanently aborting future turns (unlike an explicit emergency stop).
      desktopUse?.desktop.forgetWindow();
    }
  };

  function reconcileDesktop(notify: boolean): void {
    if (!desktopWanted) {
      stopBuiltinDesktop();
      lastLiveBackend = undefined;
      deps.faults.clear('desktop');
      return;
    }
    // Keep an explicitly approved Windows foreground UAC session intact until the partner turns it off.
    if (desktopUse?.foreground) return;
    // Wait until all queued official CUA releases finish before bringing up the built-in backend.
    if (pendingOfficialReleases > 0) return;
    if (officialState === 'ready') {
      const wasBuiltin = desktopUse !== undefined || lastLiveBackend === 'builtin';
      if (desktopUse) stopBuiltinDesktop();
      lastLiveBackend = 'official';
      generation++;
      deps.faults.clear('desktop');
      if (notify && wasBuiltin) {
        deps.notice?.('（伙伴刚刚开启了 DSH 官方「电脑使用」，现在改由官方电脑控制接管；内置 desktop 工具已自动收起。）');
      }
      return;
    }
    if (officialState === 'starting') {
      if (desktopUse) stopBuiltinDesktop();
      generation++;
      deps.faults.clear('desktop');
      return;
    }
    // Official CUA is off or absent: fall back to the built-in desktop driver when supported.
    const wasOfficial = lastLiveBackend === 'official';
    if (startBuiltinDesktop()) {
      lastLiveBackend = 'builtin';
      if (notify && wasOfficial) {
        deps.notice?.('（伙伴刚刚关闭了 DSH 官方「电脑使用」，已自动回退到内置电脑控制；现在继续用 desktop 工具操作桌面，如看不到工具请用 open_tool_group 重新打开 computer 工具组。）');
      }
      return;
    }
    lastLiveBackend = undefined;
    generation++;
    const reason = moduleLimits(platform, () => 'ok', { officialCua: officialState, env: deps.env, arch, hasHelper: deps.desktopDriver ? () => true : existsSync }).desktop
      ?? '我用电脑当前不可用。';
    deps.faults.set('desktop', reason);
    if (notify && wasOfficial) {
      deps.notice?.('（伙伴刚刚关闭了 DSH 官方「电脑使用」，当前系统没有可用的内置电脑控制回退，桌面控制已暂停。）');
    }
  }

  function resolveOfficialSpec(agent: Agent, backend: DesktopBackend): OfficialCuaToolSpec | undefined {
    if (backend === 'starting') return { state: 'starting' };
    if (backend !== 'official') return undefined;
    const hasToolsRegistry = typeof (agent?.ctx as { tools?: { get?: unknown } } | undefined)?.tools?.get === 'function';
    if (!hasToolsRegistry) return { state: 'ready', tool: 'cua_run_code' };
    const tool = officialCuaToolFor(agent);
    return tool ? { state: 'ready', tool } : { state: 'starting' };
  }

  return {
    tools: (agent: Agent) => {
      const backend = desktopBackend();
      const officialCua = resolveOfficialSpec(agent, backend);
      return computerTools({
        agent, worldId: deps.worldId, library, recorder, attachments: deps.attachments,
        ...(browserOn ? { browser: ensureBrowser() } : {}),
        ...(desktopUse && backend === 'builtin' ? { desktop: desktopUse.desktop } : {}),
        ...(desktopUse?.foreground ? { screen: desktopUse.foreground.screen } : {}),
        ...(platform === 'linux' ? { desktopMode: 'focus' as const } : {}),
        ...(officialCua ? { officialCua } : {}),
      });
    },
    // Per instance: after off and on the registry must replace the tools of the stopped module. Her operations no longer
    // change the list; browser switch, desktop switch, foreground switch, official CUA hand-offs and per-agent official tool availability do.
    revision: (agent?: Agent) => {
      const backend = desktopBackend();
      const officialTool = agent && backend === 'official' ? (officialCuaToolFor(agent) ?? 'pending') : '';
      const suffix = backend === 'builtin' && desktopUse
        ? `|desktop:${desktopUse.generation}${desktopUse.foreground ? `|foreground:${desktopUse.foreground.generation}` : ''}`
        : backend === 'official' || backend === 'starting'
          ? `|official:${backend}:${officialTool}:${generation}`
          : '';
      return `${token}|browser:${browserOn ? `on:${browserGeneration}` : 'off'}${suffix}`;
    },
    browserOn: () => browserOn,
    setBrowser(on: boolean): void {
      if (browserOn === on) return;
      browserOn = on;
      if (!on) {
        browser?.stop();
        browser = undefined;
        rawAlarmFacts = undefined;
        deps.faults.clear('computer');
      } else {
        // Recreate a fresh browser instance & queue so re-enabling while desktop stays on never hits "module is stopped".
        ensureBrowser();
      }
      generation++;
    },
    desktopOn: () => desktopBackend() !== 'off',
    desktopBackend,
    foregroundOn: () => desktopUse?.foreground !== undefined,
    /** Awaits any in-flight official CUA release barrier (for deterministic hand-offs and tests). */
    whenSettled: () => releaseBarrier,
    /** Called when DSH's official CUA toggles live, smoothly handing off between official and built-in backends. */
    syncOfficialCua(next: OfficialCuaState): void {
      if (next === officialState) return;
      const previous = officialState;
      officialState = next;
      if (previous === 'ready' && next !== 'ready' && desktopWanted && !desktopUse?.foreground) {
        // Track pending releases by count so back-to-back toggles never lift the barrier before the LAST release settles.
        pendingOfficialReleases++;
        generation++;
        void runOfficialRelease().finally(() => {
          pendingOfficialReleases = Math.max(0, pendingOfficialReleases - 1);
          if (pendingOfficialReleases === 0) {
            reconcileDesktop(true);
            deps.onChanged?.();
          }
        });
        return;
      }
      reconcileDesktop(true);
    },
    /** Her use of the partner's computer, on or off; the driver itself starts only when she first acts. */
    setDesktop(on: boolean): void {
      if (!on) {
        const wasOfficial = desktopWanted && (officialState === 'ready' || lastLiveBackend === 'official');
        const wasOn = desktopWanted;
        desktopWanted = false;
        lastLiveBackend = undefined;
        stopBuiltinDesktop();
        if (wasOfficial) void runOfficialRelease();
        if (wasOn) generation++;
        deps.faults.clear('desktop');
        return;
      }
      if (desktopWanted && desktopBackend() !== 'off') return;
      desktopWanted = true;
      officialState = deps.officialCua?.state() ?? officialState;
      reconcileDesktop(false);
    },
    /**
     * Foreground mode, on top of her use of the computer: turning it on asks the partner, through UAC, to let a helper
     * run as administrator, and her desktop tool works the whole screen until it is turned off or DSH restarts. Nothing
     * keeps it across a restart, so each time it is on the partner has approved it. Returns why it could not, or nothing.
     */
    async setForeground(on: boolean): Promise<string | undefined> {
      if (!on) {
        stopForeground();
        // Hand back cleanly to official CUA if it is still ready.
        if (desktopWanted && (officialState === 'ready' || officialState === 'starting')) {
          stopBuiltinDesktop();
          generation++;
        }
        return undefined;
      }
      if (!foregroundSupported(platform)) return '前台模式（管理员权限接管）目前只支持 Windows';
      if (!desktopWanted || desktopBackend() === 'off') return '先打开「我用电脑」';
      if (desktopUse?.desktop.signal().aborted) return STOPPED;
      if (desktopUse?.foreground) return undefined;
      if (foregroundStart) return foregroundStart.result;

      // Register the pending foreground start BEFORE the first await so cancellation or concurrent
      // clicks during official CUA release cannot spawn a stray or duplicate elevated helper.
      const startToken = Symbol('foreground-start');
      const cancelled = () => !desktopWanted || foregroundStart?.token !== startToken;
      const pending: { token: symbol; driver?: Hands; result: Promise<string | undefined> } = {
        token: startToken,
        result: Promise.resolve(undefined),
      };
      const result = Promise.resolve().then(async () => {
        if (cancelled()) return '前台模式已经取消';
        if (officialState === 'ready' || pendingOfficialReleases > 0) {
          await runOfficialRelease();
          if (cancelled()) return '前台模式已经取消';
        }
        const createdTempBuiltin = !desktopUse;
        if (!desktopUse && !startBuiltinDesktop()) return '这台电脑无法启动内置前台模式';
        const desktop = desktopUse!;
        const listen = (name: string) => { if (desktopUse?.foreground?.driver === driver) events(name); };
        const driver: Hands = deps.foregroundDriver?.(listen) ?? createDesktopDriver({ faults: deps.faults, events: listen, elevated: true, platform });
        pending.driver = driver;
        const cleanupOwnedTemp = () => {
          // Tear down only the exact temporary wrapper this call created, without cancelling any newer foreground start.
          if (createdTempBuiltin && desktopUse === desktop && !desktop.foreground) {
            desktopUse.desktop.reset();
            desktopUse.driver.stop();
            desktopUse = undefined;
            deps.faults.clear('desktop-sign');
          }
        };
        if (cancelled() || desktopUse !== desktop) {
          driver.stop();
          if (officialState === 'ready' || cancelled()) cleanupOwnedTemp();
          return '前台模式已经取消';
        }
        try { await driver.start?.(); }
        catch (error) {
          const wasCancelled = cancelled();
          driver.stop();
          if (officialState === 'ready' || wasCancelled) cleanupOwnedTemp();
          if (wasCancelled) return '前台模式已经取消';
          return error instanceof Error ? error.message : String(error);
        }
        // Re-check any official CUA releases queued while waiting on UAC before attaching foreground.
        while (pendingOfficialReleases > 0 && !cancelled()) {
          await releaseBarrier;
        }
        if (cancelled() || desktopUse !== desktop) {
          driver.stop();
          if (officialState === 'ready' || cancelled()) cleanupOwnedTemp();
          return '前台模式已经取消';
        }
        desktop.foreground = { generation: ++generation, driver, screen: createScreen({ hands: driver, eyes: desktop.driver, ...(deps.companion ? { companion: deps.companion } : {}), signFault }) };
        return undefined;
      }).finally(() => {
        if (foregroundStart?.token === startToken) foregroundStart = undefined;
      });
      pending.result = result;
      foregroundStart = pending;
      return result;
    },
    alarmFacts: () => browserOn && rawAlarmFacts ? rawAlarmFacts() : Promise.resolve(undefined),
    status: () => {
      const backend = desktopBackend();
      const desktopStatus = backend === 'off'
        ? null
        : backend === 'official' || backend === 'starting'
          ? { running: backend === 'official', foreground: false, backend, recent: (deps.officialCua?.recent() ?? []).slice(0, 5) }
          : { running: desktopUse!.driver.running() || desktopUse!.foreground?.driver.running() === true, foreground: desktopUse!.foreground !== undefined, ...(officialState !== 'absent' ? { backend } : {}), recent: (desktopUse!.foreground?.screen ?? desktopUse!.desktop).recent().slice(0, 5) };
      return {
        browser: browser?.status() ?? { state: 'stopped' as const, binary: findBrowser() ?? null }, dir: library.dir,
        categories: library.categories().map(({ name, guide }) => ({
          name, guide: guide.trim() !== '',
          operations: library.list().filter(entry => entry.procedure.category === name).map(({ procedure, path }) => ({ name: procedure.name, description: procedure.description, onAlarm: procedure.onAlarm === true, last: library.lastRun(path) ?? null })),
        })),
        desktop: desktopStatus,
      };
    },
    show: () => {
      if (!browserOn) throw new Error('先打开「我的浏览器」');
      return ensureBrowser().show();
    },
    stop: () => {
      browser?.stop();
      browser = undefined;
      rawAlarmFacts = undefined;
      const wasOfficial = desktopWanted && (officialState === 'ready' || lastLiveBackend === 'official');
      desktopWanted = false;
      lastLiveBackend = undefined;
      stopBuiltinDesktop();
      if (wasOfficial) void runOfficialRelease();
      library.clearFaults();
      deps.faults.clear('computer', 'desktop', 'desktop-cua');
    },
  };
}
export type ComputerModule = ReturnType<typeof createComputerModule>;
