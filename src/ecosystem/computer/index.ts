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
import { officialCuaToolFor, type OfficialCuaAction, type OfficialCuaState } from './cua.ts';

export type DesktopBackend = 'off' | 'builtin' | 'official' | 'starting' | 'foreground';

/** Whether the current Linux environment is running a KDE Plasma + Wayland session. */
export function isKdeWayland(env: NodeJS.ProcessEnv = process.env): boolean {
  const sessionType = (env.XDG_SESSION_TYPE ?? '').toLowerCase();
  const wayland = sessionType === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
  if (!wayland) return false;
  const desktop = `${env.XDG_CURRENT_DESKTOP ?? ''}:${env.DESKTOP_SESSION ?? ''}`.toLowerCase();
  return desktop.includes('kde') || desktop.includes('plasma');
}

/** Whether standalone foreground takeover mode is supported (Windows only). */
export const foregroundSupported = (platform: NodeJS.Platform = process.platform) => platform === 'win32';

/** Built-in focus-mode desktop helper support (Linux KDE+Wayland only; Windows background mode is removed). */
export const desktopSupported = (
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  arch: string = process.arch,
  hasHelper: (path: string) => boolean = existsSync,
) => platform === 'linux' && isKdeWayland(env) && hasHelper(kdeWaylandBinary(arch));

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
  const desktopOk = officialActive || foregroundSupported(platform) || desktopSupported(platform, env, arch, hasHelper);
  let desktopReason: string | undefined;
  if (!desktopOk) {
    if (platform === 'darwin') {
      desktopReason = 'macOS 上请先在 DSH 设置中开启官方「电脑使用」，再打开「我用电脑」。';
    } else if (platform === 'linux' && isKdeWayland(env)) {
      desktopReason = arch === 'x64' || arch === 'arm64'
        ? `当前架构（${arch}）缺少预编译的 KDE Wayland 助手，请参照 src/ecosystem/computer/desktop/kde-wayland/README.md 从 src/ 目录使用 go build 重新编译，或开启 DSH 官方「电脑使用」。`
        : `当前架构（${arch}）暂未适配 KDE Wayland 内置助手（目前支持 linux/amd64 与 linux/arm64）；请先完成对应架构适配，或开启 DSH 官方「电脑使用」。`;
    } else {
      desktopReason = '我用电脑支持 DSH 官方「电脑使用」（Windows / macOS）、Windows 前台模式和 Linux (KDE Wayland)。';
    }
  }
  return {
    ...(browser() ? {} : { computer: '这台电脑上找不到 Edge 或 Chrome，我的浏览器要用其中一个。' }),
    ...(desktopReason ? { desktop: desktopReason } : {}),
  };
}

/** A helper as the module uses it; only foreground mode's `hands` is started ahead of use. */
type Hands = Pick<DesktopDriver, 'call' | 'running' | 'stop'> & Partial<Pick<DesktopDriver, 'start'>>;

/**
 * Her own browser and her use of the partner's computer, for her home only.
 * On Windows, background control goes exclusively through DSH's official Computer Use (`dsh-cua`), while foreground
 * takeover runs as a completely decoupled standalone session (`hands` + `eyes`). On Linux KDE+Wayland, the lightweight
 * static focus-mode helper remains available when official CUA is off.
 */
export function createComputerModule(deps: {
  worldDir: string; worldId: string; faults: Faults; store: Pick<ArchiveStore, 'commitRecords' | 'hasRecord'>; archived(sessionId: string): boolean;
  attachments(): AttachmentStore | undefined; browser?: Browser | (() => Browser);
  /** Whether her dedicated browser (`page_*`) is enabled; defaults to true for backward compatibility. */
  browserEnabled?: boolean;
  platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; arch?: string;
  /** Non-elevated helper (`win32.ps1` `eyes` for Windows foreground window listing/launch, or `kde-wayland` on Linux). */
  desktopDriver?(events: (name: string) => void): Hands;
  /** Elevated foreground helper (`hands`); by default `win32.ps1 -Pipe` on Windows. */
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
  /** Linux KDE+Wayland focus-mode helper; never instantiated on Windows. */
  let builtinUse: { generation: number; driver: Hands; desktop: Desktop } | undefined;
  /** Standalone Windows foreground session, decoupled from background/official CUA state. */
  let foregroundUse: { generation: number; hands: Hands; eyes: Hands; screen: Screen } | undefined;
  let foregroundStart: { token: symbol; hands?: Hands; eyes?: Hands; result: Promise<string | undefined> } | undefined;

  const signFault = (text: string | undefined) => { if (text) deps.faults.set('desktop-sign', text); else deps.faults.clear('desktop-sign'); };
  const hasHelperBinary = deps.desktopDriver ? () => true : existsSync;
  const linuxFocusSupported = () => desktopSupported(platform, deps.env, arch, hasHelperBinary);
  const makeOrdinaryDriver = (listen: (name: string) => void): Hands =>
    deps.desktopDriver?.(listen) ?? createDesktopDriver({ faults: deps.faults, events: listen, platform });

  function stopForegroundStart(): void {
    const pending = foregroundStart;
    foregroundStart = undefined;
    pending?.hands?.stop();
    pending?.eyes?.stop();
  }
  function stopForeground(): void {
    stopForegroundStart();
    if (!foregroundUse) return;
    foregroundUse.screen.reset();
    foregroundUse.hands.stop();
    foregroundUse.eyes.stop();
    foregroundUse = undefined;
    deps.faults.clear('desktop-sign');
  }
  // What she recorded goes with the switch, like the window she had open.
  function stopBuiltin(): void {
    if (!builtinUse) return;
    builtinUse.desktop.reset();
    builtinUse.driver.stop();
    builtinUse = undefined;
    deps.faults.clear('desktop-sign');
  }
  function startBuiltin(): boolean {
    if (builtinUse) return true;
    if (!linuxFocusSupported()) return false;
    const listen = (name: string) => { if (builtinUse?.driver === driver) events(name); };
    const driver = makeOrdinaryDriver(listen);
    const desktop = createDesktop({ driver, focusMode: true, ...(deps.companion ? { companion: deps.companion } : {}), signFault });
    builtinUse = { generation: ++generation, driver, desktop };
    deps.faults.clear('desktop');
    return true;
  }

  /** The active backend for her desktop access right now. */
  function desktopBackend(): DesktopBackend {
    if (!desktopWanted) return 'off';
    if (foregroundUse) return 'foreground';
    if (pendingOfficialReleases > 0) return 'starting';
    if (officialState === 'ready') return 'official';
    if (officialState === 'starting') return 'starting';
    return builtinUse ? 'builtin' : 'off';
  }
  /** Serialized official CUA release so teardown always completes before another backend takes over. */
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
    const halted = foregroundUse?.screen.halt() ?? builtinUse?.desktop.halt();
    if (!halted || halted.cut) return;
    deps.notice?.(`（伙伴刚才按了停下。需要伙伴在本机控制台关闭再打开「我用电脑」才能恢复。${halted.recording ? '正在录的那一段停在了按下的地方，录到的还能用 desktop review 看。' : ''}）`);
  }
  /** What a helper says it saw happen: stop button on the sign, or helper exit requiring handle reset. */
  const events = (name: string) => {
    if (name === 'stop') stopped();
    else if (name === 'lost') builtinUse?.desktop.forgetWindow();
  };

  function reconcileDesktop(notify: boolean): void {
    if (!desktopWanted) {
      stopForeground();
      stopBuiltin();
      lastLiveBackend = undefined;
      deps.faults.clear('desktop');
      return;
    }
    // Keep an explicitly approved Windows foreground session intact until the partner turns it off.
    if (foregroundUse) return;
    // Wait until all queued official CUA releases finish before switching state.
    if (pendingOfficialReleases > 0) return;
    if (officialState === 'ready') {
      const wasBuiltin = builtinUse !== undefined || lastLiveBackend === 'builtin';
      stopBuiltin();
      lastLiveBackend = 'official';
      generation++;
      deps.faults.clear('desktop');
      if (notify && wasBuiltin) {
        deps.notice?.('（伙伴刚刚开启了 DSH 官方「电脑使用」，现在改由官方电脑控制接管；内置 desktop 工具已自动收起。）');
      }
      return;
    }
    if (officialState === 'starting') {
      stopBuiltin();
      generation++;
      deps.faults.clear('desktop');
      return;
    }
    // Official CUA is off or absent: Linux KDE+Wayland falls back to its focus-mode helper; Windows stays off (no old background mode).
    const wasOfficial = lastLiveBackend === 'official';
    if (startBuiltin()) {
      lastLiveBackend = 'builtin';
      if (notify && wasOfficial) {
        deps.notice?.('（伙伴刚刚关闭了 DSH 官方「电脑使用」，已自动回退到内置窗口聚焦模式；现在继续用 desktop 工具操作桌面，如看不到工具请用 open_tool_group 重新打开 computer 工具组。）');
      }
      return;
    }
    lastLiveBackend = undefined;
    generation++;
    if (foregroundSupported(platform)) {
      deps.faults.clear('desktop');
      if (notify && wasOfficial) {
        deps.notice?.('（伙伴刚刚关闭了 DSH 官方「电脑使用」；Windows 老后台模式已移除，如需继续操控桌面，请重新开启官方「电脑使用」或切到前台模式。）');
      }
      return;
    }
    const reason = moduleLimits(platform, () => 'ok', { officialCua: officialState, env: deps.env, arch, hasHelper: hasHelperBinary }).desktop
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
        ...(builtinUse && backend === 'builtin' ? { desktop: builtinUse.desktop, desktopMode: 'focus' as const } : {}),
        ...(foregroundUse && backend === 'foreground' ? { screen: foregroundUse.screen } : {}),
        ...(officialCua ? { officialCua } : {}),
      });
    },
    // Per instance: after off and on the registry must replace the tools of the stopped module. Her operations no longer
    // change the list; browser switch, desktop switch, foreground switch, official CUA hand-offs and per-agent official tool availability do.
    revision: (agent?: Agent) => {
      const backend = desktopBackend();
      const officialTool = agent && backend === 'official' ? (officialCuaToolFor(agent) ?? 'pending') : '';
      const suffix = backend === 'foreground' && foregroundUse
        ? `|foreground:${foregroundUse.generation}`
        : backend === 'builtin' && builtinUse
          ? `|desktop:${builtinUse.generation}`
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
    foregroundOn: () => foregroundUse !== undefined,
    /** Awaits any in-flight official CUA release barrier (for deterministic hand-offs and tests). */
    whenSettled: () => releaseBarrier,
    /** Called when DSH's official CUA toggles live, handing off cleanly without reviving Windows background mode. */
    syncOfficialCua(next: OfficialCuaState): void {
      if (next === officialState) return;
      const previous = officialState;
      officialState = next;
      if (previous === 'ready' && next !== 'ready' && desktopWanted && !foregroundUse) {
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
    /** Enables or disables her computer access; on Windows without official CUA, foreground mode is entered explicitly via setForeground(true). */
    setDesktop(on: boolean): void {
      if (!on) {
        const wasOfficial = desktopWanted && (officialState === 'ready' || lastLiveBackend === 'official');
        const wasOn = desktopWanted;
        desktopWanted = false;
        lastLiveBackend = undefined;
        stopForeground();
        stopBuiltin();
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
     * Standalone Windows foreground mode: turning it on asks the partner, through UAC, to let a helper run as
     * administrator, and pairs it with an ordinary helper (`eyes`) so launched apps stay non-elevated. Nothing keeps
     * it across a restart, so each session is explicitly approved.
     */
    async setForeground(on: boolean): Promise<string | undefined> {
      if (!on) {
        stopForeground();
        reconcileDesktop(false);
        generation++;
        return undefined;
      }
      if (!foregroundSupported(platform)) return '前台模式（管理员权限接管）目前只支持 Windows';
      if (!desktopWanted) return '先打开「我用电脑」';
      if (foregroundUse) return undefined;
      if (foregroundStart) return foregroundStart.result;

      // Register pending state BEFORE the first await so cancellation or concurrent clicks during
      // official CUA release cannot spawn a stray or duplicate elevated helper.
      const startToken = Symbol('foreground-start');
      const cancelled = () => !desktopWanted || foregroundStart?.token !== startToken;
      const pending: { token: symbol; hands?: Hands; eyes?: Hands; result: Promise<string | undefined> } = {
        token: startToken,
        result: Promise.resolve(undefined),
      };
      const result = Promise.resolve().then(async () => {
        if (cancelled()) return '前台模式已经取消';
        if (officialState === 'ready' || pendingOfficialReleases > 0) {
          await runOfficialRelease();
          if (cancelled()) return '前台模式已经取消';
        }
        const listenHands = (name: string) => { if (foregroundUse?.hands === hands) events(name); };
        const eyes = makeOrdinaryDriver(() => {});
        const hands: Hands = deps.foregroundDriver?.(listenHands) ?? createDesktopDriver({ faults: deps.faults, events: listenHands, elevated: true, platform });
        pending.eyes = eyes;
        pending.hands = hands;
        const cleanup = () => { hands.stop(); eyes.stop(); };
        if (cancelled()) { cleanup(); return '前台模式已经取消'; }
        try { await hands.start?.(); }
        catch (error) {
          const wasCancelled = cancelled();
          cleanup();
          if (wasCancelled) return '前台模式已经取消';
          return error instanceof Error ? error.message : String(error);
        }
        // Re-check any official CUA releases queued while waiting on UAC before attaching foreground.
        while (pendingOfficialReleases > 0 && !cancelled()) {
          await releaseBarrier;
        }
        if (cancelled()) { cleanup(); return '前台模式已经取消'; }
        foregroundUse = {
          generation: ++generation,
          hands,
          eyes,
          screen: createScreen({ hands, eyes, ...(deps.companion ? { companion: deps.companion } : {}), signFault }),
        };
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
        : backend === 'foreground' && foregroundUse
          ? { running: foregroundUse.hands.running(), foreground: true, backend: 'foreground' as const, recent: foregroundUse.screen.recent().slice(0, 5) }
          : backend === 'official' || backend === 'starting'
            ? { running: backend === 'official', foreground: false, backend, recent: (deps.officialCua?.recent() ?? []).slice(0, 5) }
            : { running: builtinUse!.driver.running(), foreground: false, ...(officialState !== 'absent' ? { backend } : {}), recent: builtinUse!.desktop.recent().slice(0, 5) };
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
      stopForeground();
      stopBuiltin();
      if (wasOfficial) void runOfficialRelease();
      library.clearFaults();
      deps.faults.clear('computer', 'desktop', 'desktop-cua');
    },
  };
}
export type ComputerModule = ReturnType<typeof createComputerModule>;
