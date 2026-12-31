import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { durableWrite } from './life/lifeStore.ts';
import { validArchiveScope, type MemoryArchiveScope } from './archiveSelection.ts';
import { DEFAULT_REVIEW_TIME, validClockTime } from './life/alarm.ts';
import { validMemoryBlockLimits, type MemoryBlockLimits } from './notes.ts';
import { DEFAULT_SELF_MAX_CHARS, validMaxChars } from './self.ts';
import { DEFAULT_WIKI_CATALOG_MAX_CHARS } from './wiki.ts';
export type InboxMode = 'blocklist' | 'allowlist';
import { DEFAULT_CFC_THRESHOLD, MAX_CFC_THRESHOLD, MIN_CFC_THRESHOLD, validCfcThreshold } from './cfc/engine.ts';
import type { WorldConfig } from './types.ts';

export { DEFAULT_CFC_THRESHOLD, MAX_CFC_THRESHOLD, MIN_CFC_THRESHOLD, validCfcThreshold };
export interface CfcSwitchSettings {
  enabled: boolean;
  audited: boolean;
  auditedRoutes: string[];
  recallThreshold: number;
  expressionThreshold: number;
  /** True once the console explicitly persisted enabled in world.json. */
  configuredOverride: boolean;
}

export function cfcRouteKey(provider?: string, model?: string): string | undefined {
  const p = provider?.trim();
  const m = model?.trim();
  return p && m ? `${p}/${m}` : undefined;
}

const MODULE_KEYS = {
  listen: 'listenEnabled',
  voice: 'voiceEnabled',
  wechat: 'wechatEnabled',
  qq: 'qqEnabled',
  telegram: 'telegramEnabled',
  computer: 'computerEnabled',
  desktop: 'desktopEnabled',
  inbox: 'inboxEnabled',
  cottage: 'cottageEnabled',
} as const;
type ModuleFlag = keyof typeof MODULE_KEYS;
const MODULE_IDS = Object.keys(MODULE_KEYS) as ModuleFlag[];
export type VoiceInputMode = 'ptt' | 'always';
export interface VoiceSwitchSettings {
  mode: VoiceInputMode;
  modelId: string;
  denoise: boolean;
  voiceprint: boolean;
  askEveryMs: number;
  pauseMs: number;
  microphone: string;
}
export const DEFAULT_VOICE_MODEL_ID = 'x-asr-160ms-punct-int8';
export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSwitchSettings> = Object.freeze({
  mode: 'always',
  modelId: DEFAULT_VOICE_MODEL_ID,
  denoise: true,
  voiceprint: false,
  askEveryMs: 1000,
  pauseMs: 700,
  microphone: '',
});
interface HeaderEntries { cottage: boolean; memory: boolean }
interface WorldSettings { running: boolean; listenEnabled?: boolean; voiceEnabled?: boolean; voiceSettings?: Partial<VoiceSwitchSettings>; started?: true; resumeAt?: number; dailyBudget?: number; memoryEnabled?: boolean; memoryTurns?: number; memoryBlock?: MemoryBlockLimits; coldHours?: number; autoRecall?: boolean; headerEntries?: Partial<HeaderEntries>; selfMaxChars?: number; wikiCatalogMaxChars?: number; turnPrompt?: string; archiveScope?: MemoryArchiveScope; workspacePermission?: string; wechatContext?: number; wechatBufferSeconds?: number; wechatPartner?: string; wechatEnabled?: boolean; cottageEnabled?: boolean; qqEnabled?: boolean; telegramEnabled?: boolean; balconyPort?: number; computerEnabled?: boolean; desktopEnabled?: boolean; compactAfterReview?: boolean; continuityCompaction?: boolean; compactionSwapped?: boolean; consoleSwitchesOnly?: boolean; reviewTime?: string; wakeTime?: string; inboxEnabled?: boolean; inboxMode?: InboxMode; inboxIgnore?: string[]; inboxAllow?: string[]; cfc?: { enabled?: boolean; audited?: boolean; auditedRoutes?: string[]; recallThreshold?: number; expressionThreshold?: number } }
export interface InboxSettingsPatch { mode?: InboxMode; ignore?: readonly string[] | null; allow?: readonly string[] }
/** Places in the memory block when nothing else is set: tight reminders + hot cross-session bridge; durable knowledge lives in the wiki. */
export const DEFAULT_MEMORY_BLOCK = Object.freeze({ notes: 30, turns: 40 });
export const DEFAULT_MEMORY_TURNS = DEFAULT_MEMORY_BLOCK.notes + DEFAULT_MEMORY_BLOCK.turns;
/** Hours a session stays silent before its next turn re-reads her memory block and prompt (#36); see `runtime.ts`. */
export const DEFAULT_COLD_HOURS = 24, MAX_COLD_HOURS = 720;
/** WeChat group messages read before a mention, and seconds a private image waits for its companions. */
export const DEFAULT_WECHAT_CONTEXT = 5, MAX_WECHAT_CONTEXT = 20;
export const DEFAULT_WECHAT_BUFFER_SECONDS = 3, MAX_WECHAT_BUFFER_SECONDS = 30;
/**
 * Programs her inbox leaves out until the partner edits the list (#61): Windows' own, which never call her. When DSH
 * starts, the console host and the remote-desktop client (WSLg runs on it) redraw their windows the way a flashing
 * button does, and she spent a turn each time looking for a button that was not there; Windows' own notifications are
 * about the machine. Named by executable or notification id, so they hold in every display language.
 */
export const DEFAULT_INBOX_IGNORE: readonly string[] = ['conhost', 'OpenConsole', 'powershell', 'pwsh', 'cmd', 'WindowsTerminal', 'Microsoft.WindowsTerminal', 'niu', 'msrdc', 'mstsc', 'explorer', 'dsh-*', 'Windows.SystemToast', 'Microsoft.Windows'];
export const MAX_INBOX_NAMES = 50, MAX_INBOX_NAME = 100;

/**
 * Her world's own settings, changed from the world console and kept in `<world>/world.json` so they outlast a
 * restart: whether it runs (memory block, prompts, archive and life line together), how much her home may
 * spend a day, and how many recent turns her memory block carries. A world that already has a life line from before the switch existed is running; a new one waits
 * for its partner to press start.
 */
/** Includes the legacy module flags for the one-time migration to console switches. */
interface WorldSwitchConfig { selfMaxChars?: number; wikiCatalogMaxChars?: number; computer?: unknown; desktop?: unknown; cfc?: WorldConfig['cfc'] }
export function createWorldSwitch(worldDir: string, configuredScope: MemoryArchiveScope = 'workspace', configuredWake = '09:00', configured: WorldSwitchConfig = {}) {
  const file = join(worldDir, 'world.json');
  const stored = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Partial<WorldSettings> : undefined;
  const turnPrompt = typeof stored?.turnPrompt === 'string' ? stored.turnPrompt.trim() : '';
  const hasLife = existsSync(join(worldDir, 'life.json'));
  const running = stored ? stored.running === true : hasLife;
  let settings: WorldSettings = {
    running,
    ...(stored?.listenEnabled === true ? { listenEnabled: true } : {}),
    ...(stored?.voiceEnabled === true ? { voiceEnabled: true } : {}),
    ...(parseStoredVoiceSettings(stored?.voiceSettings) ? { voiceSettings: parseStoredVoiceSettings(stored?.voiceSettings) } : {}),
    ...(stored?.started === true || running || hasLife ? { started: true } : {}),
    ...(typeof stored?.resumeAt === 'number' && Number.isSafeInteger(stored.resumeAt) && stored.resumeAt > 0 ? { resumeAt: stored.resumeAt } : {}),
    ...(typeof stored?.dailyBudget === 'number' ? { dailyBudget: stored.dailyBudget } : {}),
    ...(stored?.memoryEnabled === false ? { memoryEnabled: false } : {}),
    ...(validTurns(stored?.memoryTurns) ? { memoryTurns: stored.memoryTurns } : {}),
    ...(validMemoryBlockLimits(stored?.memoryBlock) ? { memoryBlock: stored.memoryBlock } : {}),
    ...(validColdHours(stored?.coldHours) ? { coldHours: stored.coldHours } : {}),
    ...(stored?.autoRecall === false ? { autoRecall: false } : {}),
    ...(parseHeaderEntries(stored?.headerEntries) ? { headerEntries: parseHeaderEntries(stored?.headerEntries) } : {}),
    ...(validMaxChars(stored?.selfMaxChars) ? { selfMaxChars: stored.selfMaxChars } : {}),
    ...(validMaxChars(stored?.wikiCatalogMaxChars) ? { wikiCatalogMaxChars: stored.wikiCatalogMaxChars } : {}),
    ...(turnPrompt ? { turnPrompt } : {}),
    ...(validArchiveScope(stored?.archiveScope) ? { archiveScope: stored.archiveScope } : {}),
    ...(validWorkspacePermission(stored?.workspacePermission) ? { workspacePermission: stored.workspacePermission } : {}),
    ...(validWechatContext(stored?.wechatContext) ? { wechatContext: stored.wechatContext } : {}),
    ...(validWechatBuffer(stored?.wechatBufferSeconds) ? { wechatBufferSeconds: stored.wechatBufferSeconds } : {}),
    ...(validWechatPartner(stored?.wechatPartner) ? { wechatPartner: stored.wechatPartner } : {}),
    ...(Object.fromEntries(MODULE_IDS.flatMap(id => {
      const key = MODULE_KEYS[id];
      return typeof stored?.[key] === 'boolean' ? [[key, stored[key]]] : [];
    })) as Partial<WorldSettings>),
    ...(validBalconyPort(stored?.balconyPort) ? { balconyPort: stored.balconyPort } : {}),
    ...(stored?.compactAfterReview === false ? { compactAfterReview: false } : {}),
    ...(stored?.continuityCompaction === true ? { continuityCompaction: true } : {}),
    ...(stored?.compactionSwapped === true ? { compactionSwapped: true } : {}),
    ...(stored?.consoleSwitchesOnly === true ? { consoleSwitchesOnly: true } : {}),
    ...(validClockTime(stored?.reviewTime) ? { reviewTime: stored.reviewTime } : {}),
    ...(validClockTime(stored?.wakeTime) ? { wakeTime: stored.wakeTime } : {}),
    ...(validInboxMode(stored?.inboxMode) ? { inboxMode: stored.inboxMode } : {}),
    ...(validInboxNames(stored?.inboxIgnore) ? { inboxIgnore: inboxNames(stored.inboxIgnore) } : {}),
    ...(validInboxNames(stored?.inboxAllow) ? { inboxAllow: inboxNames(stored.inboxAllow) } : {}),
    ...(parseStoredCfc(stored?.cfc) ? { cfc: parseStoredCfc(stored?.cfc) } : {}),
  };
  const cfcSettings = (): CfcSwitchSettings => {
    const storedCfc = settings.cfc;
    const legacyRoute = configured.cfc?.privateRoute?.audited === true
      ? cfcRouteKey(configured.cfc.privateRoute.provider, configured.cfc.privateRoute.model)
      : undefined;
    const auditedRoutes = storedCfc?.auditedRoutes
      ? [...storedCfc.auditedRoutes]
      : (legacyRoute ? [legacyRoute] : []);
    return {
      enabled: storedCfc?.enabled ?? (configured.cfc?.enabled === true),
      audited: storedCfc?.audited ?? (configured.cfc?.privateRoute?.audited === true),
      auditedRoutes,
      recallThreshold: storedCfc?.recallThreshold ?? DEFAULT_CFC_THRESHOLD,
      expressionThreshold: storedCfc?.expressionThreshold ?? DEFAULT_CFC_THRESHOLD,
      configuredOverride: storedCfc?.enabled !== undefined,
    };
  };
  const isCfcRouteAudited = (provider?: string, model?: string): boolean => {
    const key = cfcRouteKey(provider, model);
    if (!key) return false;
    return cfcSettings().auditedRoutes.includes(key);
  };
  const activeScope = settings.archiveScope ?? configuredScope;
  const memoryTurns = () => settings.memoryTurns ?? DEFAULT_MEMORY_TURNS;
  function save(next: WorldSettings): void {
    durableWrite(file, JSON.stringify(next, null, 2));
    settings = next;
  }
  /**
   * In 0.8.0 her browser ran only with `computer: true` in the config and the switch on, and her use of the computer
   * also needed `desktop: true`; from 0.8.1 the switch alone decides. So the first start after the upgrade keeps what
   * was really on: a switch whose config line was taken out (or set false) to say no is turned off, not back on.
   * Once settled, or once either is switched on from the console, the config has no say.
   */
  function settleLegacySwitches(): void {
    if (settings.consoleSwitchesOnly || (!settings.computerEnabled && !settings.desktopEnabled)) return;
    const { computerEnabled, desktopEnabled, ...rest } = settings;
    const computer = computerEnabled === true && configured.computer === true, desktop = computer && desktopEnabled === true && configured.desktop === true;
    save({ ...rest, ...(computer ? { computerEnabled: true } : {}), ...(desktop ? { desktopEnabled: true } : {}), consoleSwitchesOnly: true });
  }
  settleLegacySwitches();
  // Before the inbox had a switch it ran when both computer switches were on.
  if (settings.inboxEnabled === undefined && settings.computerEnabled && settings.desktopEnabled) {
    save({ ...settings, inboxEnabled: true });
  }
  const inboxIgnore = () => settings.inboxIgnore ?? [...DEFAULT_INBOX_IGNORE];
  const inboxAllow = () => settings.inboxAllow ?? [];
  const inboxMode = () => settings.inboxMode ?? 'blocklist';
  return {
    archiveScope: () => activeScope,
    selectedArchiveScope: () => settings.archiveScope ?? configuredScope,
    restartRequired: () => (settings.archiveScope ?? configuredScope) !== activeScope,
    setArchiveScope(scope: MemoryArchiveScope): void {
      if (!validArchiveScope(scope)) throw new Error('归档范围只能为 home 或 workspace');
      save({ ...settings, archiveScope: scope });
    },
    workspacePermission: () => settings.workspacePermission ?? 'danger-full-access',
    setWorkspacePermission(permission: string): void {
      if (!validWorkspacePermission(permission)) throw new Error('工作区权限必须为非空字符串');
      save({ ...settings, workspacePermission: permission });
    },
    /** After each evening look back her home is compacted, which is when the 「我」 she has just rewritten takes effect; on unless the partner turns it off. */
    compactAfterReview: () => settings.compactAfterReview !== false,
    setCompactAfterReview(on: boolean): void {
      const { compactAfterReview: _old, ...rest } = settings;
      save(on ? rest : { ...rest, compactAfterReview: false });
    },
    /** Opt-in continuity compaction for dsh-world's tool-free summarizer (#250); off unless enabled. */
    continuityCompaction: () => settings.continuityCompaction === true,
    setContinuityCompaction(on: boolean): void {
      const { continuityCompaction: _old, ...rest } = settings;
      save(on ? { ...rest, continuityCompaction: true } : rest);
    },
    /** Whether the profile has been switched to the tool-free compaction (by this plugin or by hand); asked once, so putting the stock one back sticks. */
    compactionSwapped: () => settings.compactionSwapped === true,
    markCompactionSwapped: () => save({ ...settings, compactionSwapped: true }),
    running: () => settings.running,
    resumeAt: () => settings.resumeAt,
    /** Existing archives also identify a previously started world with the life line disabled. */
    start(hasArchiveHistory: () => boolean): 'first' | 'resume' {
      const mode = settings.started || hasArchiveHistory() ? 'resume' : 'first';
      save({ ...settings, running: true, started: true, ...(mode === 'resume' ? { resumeAt: Date.now() } : {}) });
      return mode;
    },
    stop: () => save({ ...settings, running: false }),
    /** CNY a day for her home; undefined is no limit. */
    dailyBudget: () => settings.dailyBudget,
    setDailyBudget(yuan: number | undefined): void {
      const { dailyBudget: _old, ...rest } = settings;
      save(yuan === undefined ? rest : { ...rest, dailyBudget: yuan });
    },
    /** Master toggle for memory blocks, memory tools, auto-recall and archiving; on unless turned off. */
    memoryEnabled: () => settings.memoryEnabled !== false,
    setMemoryEnabled(on: boolean): void {
      const { memoryEnabled: _old, ...rest } = settings;
      save(on ? rest : { ...rest, memoryEnabled: false });
    },
    /** The shared capacity used before a world saves separate limits. */
    memoryTurns,
    setMemoryTurns(turns: number | undefined): void {
      const { memoryTurns: _old, memoryBlock: _limits, ...rest } = settings;
      save(turns === undefined ? rest : { ...rest, memoryTurns: turns });
    },
    memoryBlock: () => settings.memoryBlock ?? settings.memoryTurns ?? DEFAULT_MEMORY_BLOCK,
    setMemoryBlock(limits: MemoryBlockLimits | undefined): void {
      const { memoryBlock: _old, memoryTurns: _total, ...rest } = settings;
      save(limits === undefined ? rest : { ...rest, memoryBlock: { notes: limits.notes, turns: limits.turns } });
    },
    /** Read at every turn start, so a change applies from the next turn of each session. */
    coldHours: () => settings.coldHours ?? DEFAULT_COLD_HOURS,
    setColdHours(hours: number | undefined): void {
      const { coldHours: _old, ...rest } = settings;
      save(hours === undefined || hours === DEFAULT_COLD_HOURS ? rest : { ...rest, coldHours: hours });
    },
    /** Automatic first-step memory lookup on trigger keywords; on unless turned off (#170). */
    autoRecall: () => settings.autoRecall !== false,
    setAutoRecall(on: boolean): void {
      const { autoRecall: _old, ...rest } = settings;
      save(on ? rest : { ...rest, autoRecall: false });
    },
    /** Visibility of the top conversation header shortcuts (both default on; #191). */
    headerEntries: (): HeaderEntries => ({
      cottage: settings.headerEntries?.cottage !== false,
      memory: settings.headerEntries?.memory !== false,
    }),
    setHeaderEntries(patch: Partial<HeaderEntries>): HeaderEntries {
      const { headerEntries: old, ...rest } = settings;
      const next: HeaderEntries = {
        cottage: patch.cottage ?? old?.cottage !== false,
        memory: patch.memory ?? old?.memory !== false,
      };
      const stored: Partial<HeaderEntries> = {
        ...(next.cottage ? {} : { cottage: false }),
        ...(next.memory ? {} : { memory: false }),
      };
      save(Object.keys(stored).length ? { ...rest, headerEntries: stored } : rest);
      return next;
    },
    selfMaxChars: () => settings.selfMaxChars ?? configured.selfMaxChars ?? DEFAULT_SELF_MAX_CHARS,
    setSelfMaxChars(maxChars: number): number {
      save({ ...settings, selfMaxChars: maxChars });
      return maxChars;
    },
    wikiCatalogMaxChars: () => settings.wikiCatalogMaxChars ?? configured.wikiCatalogMaxChars ?? DEFAULT_WIKI_CATALOG_MAX_CHARS,
    setWikiCatalogMaxChars(maxChars: number): number {
      save({ ...settings, wikiCatalogMaxChars: maxChars });
      return maxChars;
    },
    turnPrompt: () => settings.turnPrompt ?? '',
    setTurnPrompt(text: string): string {
      const { turnPrompt: _old, ...rest } = settings;
      const turnPrompt = text.trim();
      save(turnPrompt ? { ...rest, turnPrompt } : rest);
      return turnPrompt;
    },
    /**
     * The console's switches for the WeChat, QQ, computer and cottage modules; all are off until someone turns them on. QQ's SDK is an
     * optional dependency, so its code is not even loaded before then. WeChat used to default to on, so a world that
     * never stored a choice but whose WeChat module has already run (it keeps its outbox) stays on after the upgrade.
     */
    wechatEnabled: () => settings.wechatEnabled ?? existsSync(join(worldDir, 'wechat-outbox.sqlite')),
    qqEnabled: () => settings.qqEnabled === true,
    telegramEnabled: () => settings.telegramEnabled === true,
    /** Her own browser: off until someone turns it on. */
    computerEnabled: () => settings.computerEnabled === true,
    /** Her use of the partner's computer: off until someone turns it on. */
    desktopEnabled: () => settings.desktopEnabled === true,
    inboxEnabled: () => settings.inboxEnabled === true,
    /** Her life in the cottage (the cottage tool and its news): off until someone turns it on. */
    cottageEnabled: () => settings.cottageEnabled === true,
    listenEnabled: () => settings.listenEnabled === true,
    voiceEnabled: () => settings.voiceEnabled === true,
    voiceSettings: (): VoiceSwitchSettings => ({ ...DEFAULT_VOICE_SETTINGS, ...settings.voiceSettings }),
    setVoiceSettings(patch: Partial<VoiceSwitchSettings>): VoiceSwitchSettings {
      const merged: VoiceSwitchSettings = {
        mode: patch.mode === 'ptt' || patch.mode === 'always' ? patch.mode : (settings.voiceSettings?.mode ?? DEFAULT_VOICE_SETTINGS.mode),
        modelId: typeof patch.modelId === 'string' && patch.modelId.trim() ? patch.modelId.trim() : (settings.voiceSettings?.modelId ?? DEFAULT_VOICE_SETTINGS.modelId),
        denoise: typeof patch.denoise === 'boolean' ? patch.denoise : (settings.voiceSettings?.denoise ?? DEFAULT_VOICE_SETTINGS.denoise),
        voiceprint: typeof patch.voiceprint === 'boolean' ? patch.voiceprint : (settings.voiceSettings?.voiceprint ?? DEFAULT_VOICE_SETTINGS.voiceprint),
        askEveryMs: validVoiceMs(patch.askEveryMs, 0, 10_000) ? patch.askEveryMs : (settings.voiceSettings?.askEveryMs ?? DEFAULT_VOICE_SETTINGS.askEveryMs),
        pauseMs: validVoiceMs(patch.pauseMs, 200, 10_000) ? patch.pauseMs : (settings.voiceSettings?.pauseMs ?? DEFAULT_VOICE_SETTINGS.pauseMs),
        microphone: typeof patch.microphone === 'string' ? patch.microphone.trim().slice(0, 120) : (settings.voiceSettings?.microphone ?? DEFAULT_VOICE_SETTINGS.microphone),
      };
      const { voiceSettings: _old, ...rest } = settings;
      save({ ...rest, voiceSettings: merged });
      return merged;
    },
    /** Balcony WebSocket port (0 disables, 1-65535 enables); undefined defers to config or legacy state. */
    balconyPort: () => validBalconyPort(settings.balconyPort) ? settings.balconyPort : undefined,
    setBalconyPort(port: number): void {
      if (!validBalconyPort(port)) throw new Error('阳台端口必须为 0-65535 的整数');
      save({ ...settings, balconyPort: port });
    },
    setModules(next: Partial<Record<ModuleFlag, boolean>>): void {
      const rest: WorldSettings = { ...settings };
      delete rest.consoleSwitchesOnly;
      const wechat = next.wechat ?? settings.wechatEnabled ?? existsSync(join(worldDir, 'wechat-outbox.sqlite'));
      const computer = next.computer ?? settings.computerEnabled === true;
      const desktop = next.desktop ?? settings.desktopEnabled === true;
      // Turning on both computer switches now must not look like a legacy inbox on the next start.
      const inbox = next.inbox ?? settings.inboxEnabled ?? (computer && desktop ? false : undefined);
      for (const id of MODULE_IDS) {
        if (id === 'wechat' || id === 'inbox') continue;
        const key = MODULE_KEYS[id];
        if (next[id] ?? settings[key] === true) rest[key] = true;
        else delete rest[key];
      }
      rest.wechatEnabled = wechat;
      if (inbox === undefined) delete rest.inboxEnabled;
      else rest.inboxEnabled = inbox;
      if (computer || desktop) rest.consoleSwitchesOnly = true;
      save(rest);
    },
    /** Her evening look back and her morning wake when nothing is pending; the configured `fallbackWakeTime` is the morning's default. */
    reviewTime: () => settings.reviewTime ?? DEFAULT_REVIEW_TIME,
    wakeTime: () => settings.wakeTime ?? configuredWake,
    /** A field left out stays as it is; null goes back to its default. */
    setSchedule(next: { review?: string | null; wake?: string | null }): void {
      const { reviewTime: oldReview, wakeTime: oldWake, ...rest } = settings;
      const review = next.review === undefined ? oldReview : next.review ?? undefined;
      const wake = next.wake === undefined ? oldWake : next.wake ?? undefined;
      save({ ...rest, ...(review === undefined || review === DEFAULT_REVIEW_TIME ? {} : { reviewTime: review }), ...(wake === undefined || wake === configuredWake ? {} : { wakeTime: wake }) });
    },
    /** Read by the WeChat adapter on its next poll; a batch already waiting keeps the value it started with. */
    wechatContext: () => settings.wechatContext ?? DEFAULT_WECHAT_CONTEXT,
    wechatBufferSeconds: () => settings.wechatBufferSeconds ?? DEFAULT_WECHAT_BUFFER_SECONDS,
    /** The private chat that is her partner's own WeChat; unset, nobody on WeChat is taken for them. */
    wechatPartner: () => settings.wechatPartner,
    setWechat(next: { context?: number | null; bufferSeconds?: number | null; partner?: string | null }): void {
      const { wechatContext: oldContext, wechatBufferSeconds: oldBuffer, wechatPartner: oldPartner, ...rest } = settings;
      const context = next.context === undefined ? oldContext : next.context ?? undefined;
      const buffer = next.bufferSeconds === undefined ? oldBuffer : next.bufferSeconds ?? undefined;
      const partner = next.partner === undefined ? oldPartner : next.partner ?? undefined;
      save({ ...rest, ...(context === undefined || context === DEFAULT_WECHAT_CONTEXT ? {} : { wechatContext: context }), ...(buffer === undefined || buffer === DEFAULT_WECHAT_BUFFER_SECONDS ? {} : { wechatBufferSeconds: buffer }), ...(partner === undefined ? {} : { wechatPartner: partner }) });
    },
    /** Read at every look, so a change applies from the next one. */
    inboxIgnore,
    inboxAllow,
    inboxMode,
    inboxIgnoreCustom: () => settings.inboxIgnore !== undefined,
    inboxFilter: () => ({ mode: inboxMode(), names: inboxMode() === 'allowlist' ? inboxAllow() : inboxIgnore() }),
    setInboxSettings(next: InboxSettingsPatch): void {
      const { inboxIgnore: oldIgnore, inboxAllow: oldAllow, inboxMode: oldMode, ...rest } = settings;
      const ignore = next.ignore === undefined ? oldIgnore : next.ignore === null ? undefined : inboxNames(next.ignore);
      const allow = next.allow === undefined ? oldAllow : inboxNames(next.allow);
      const mode = next.mode ?? oldMode;
      save({ ...rest,
        ...(ignore === undefined || sameNames(ignore, DEFAULT_INBOX_IGNORE) ? {} : { inboxIgnore: ignore }),
        ...(allow?.length ? { inboxAllow: allow } : {}),
        ...(mode === 'allowlist' ? { inboxMode: mode } : {}),
      });
    },
    cfcSettings,
    isCfcRouteAudited,
    setCfcSettings(patch: { enabled?: boolean; audited?: boolean; auditedRoute?: string; recallThreshold?: number | null; expressionThreshold?: number | null }): CfcSwitchSettings {
      const { cfc: oldCfc, ...rest } = settings;
      const next: NonNullable<WorldSettings['cfc']> = { ...oldCfc };
      if (patch.enabled !== undefined) next.enabled = patch.enabled;
      if (patch.audited !== undefined) next.audited = patch.audited;
      if (patch.auditedRoute !== undefined) {
        const route = patch.auditedRoute.trim();
        const current = new Set(next.auditedRoutes ?? []);
        if (route) {
          if (patch.audited === false) current.delete(route);
          else current.add(route);
        }
        if (current.size) next.auditedRoutes = [...current].slice(-32);
        else delete next.auditedRoutes;
      } else if (patch.audited === false) {
        delete next.auditedRoutes;
      }
      for (const key of ['recallThreshold', 'expressionThreshold'] as const) {
        const value = patch[key];
        if (value === undefined) continue;
        if (value === null || value === DEFAULT_CFC_THRESHOLD) delete next[key];
        else {
          if (!validCfcThreshold(value)) throw new RangeError(`CfC 阈值必须在 ${MIN_CFC_THRESHOLD} 到 ${MAX_CFC_THRESHOLD} 之间`);
          next[key] = value;
        }
      }
      save(Object.keys(next).length ? { ...rest, cfc: next } : rest);
      return cfcSettings();
    },
  };
}
function parseStoredVoiceSettings(raw: unknown): Partial<VoiceSwitchSettings> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const c = raw as Record<string, unknown>;
  const out: Partial<VoiceSwitchSettings> = {};
  if (c.mode === 'ptt' || c.mode === 'always') out.mode = c.mode;
  if (typeof c.modelId === 'string' && c.modelId.trim()) out.modelId = c.modelId.trim().slice(0, 80);
  if (typeof c.denoise === 'boolean') out.denoise = c.denoise;
  if (typeof c.voiceprint === 'boolean') out.voiceprint = c.voiceprint;
  if (validVoiceMs(c.askEveryMs, 0, 10_000)) out.askEveryMs = c.askEveryMs;
  if (validVoiceMs(c.pauseMs, 200, 10_000)) out.pauseMs = c.pauseMs;
  if (typeof c.microphone === 'string') out.microphone = c.microphone.trim().slice(0, 120);
  return Object.keys(out).length ? out : undefined;
}
function validVoiceMs(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}
function parseHeaderEntries(raw: unknown): Partial<HeaderEntries> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as Record<string, unknown>;
  const result: Partial<HeaderEntries> = {};
  if (candidate.cottage === false) result.cottage = false;
  if (candidate.memory === false) result.memory = false;
  return Object.keys(result).length ? result : undefined;
}
function parseStoredCfc(raw: unknown): WorldSettings['cfc'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as Record<string, unknown>;
  const result: NonNullable<WorldSettings['cfc']> = {};
  if (typeof candidate.enabled === 'boolean') result.enabled = candidate.enabled;
  if (typeof candidate.audited === 'boolean') result.audited = candidate.audited;
  if (Array.isArray(candidate.auditedRoutes)) {
    const routes = [...new Set(candidate.auditedRoutes.filter((v): v is string => typeof v === 'string' && /^[^/\s]+\/\S+$/.test(v.trim())).map(v => v.trim()))].slice(-32);
    if (routes.length) result.auditedRoutes = routes;
  }
  if (validCfcThreshold(candidate.recallThreshold)) result.recallThreshold = candidate.recallThreshold;
  if (validCfcThreshold(candidate.expressionThreshold)) result.expressionThreshold = candidate.expressionThreshold;
  else if (validCfcThreshold(candidate.followupThreshold)) result.expressionThreshold = candidate.followupThreshold;
  return Object.keys(result).length ? result : undefined;
}
export const validTurns = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;
export const validBalconyPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535;
export const validColdHours = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_COLD_HOURS;
export const validWorkspacePermission = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export const validWechatContext = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_WECHAT_CONTEXT;
export const validWechatBuffer = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_WECHAT_BUFFER_SECONDS;
/** A private chat's id as the adapter reports it (`wxid_…` or a custom WeChat id); a group's ends in @chatroom and is never a person. */
export const validWechatPartner = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export const validInboxMode = (value: unknown): value is InboxMode => value === 'blocklist' || value === 'allowlist';
export const validInboxNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= MAX_INBOX_NAMES && value.every(name => typeof name === 'string' && name.trim().length <= MAX_INBOX_NAME);
/** Trimmed, blanks dropped, and each name once: the inbox matches without regard to case. */
function inboxNames(names: readonly string[]): string[] {
  const kept = new Map<string, string>();
  for (const name of names.map(each => each.trim())) if (name && !kept.has(name.toLowerCase())) kept.set(name.toLowerCase(), name);
  return [...kept.values()];
}
/** Both lists hold each name once. */
const sameNames = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && b.every(name => a.some(each => each.toLowerCase() === name.toLowerCase()));
