import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createHistory, renderRecentMessages } from '../history.ts';
import { createDiaryReader } from '../life/diary.ts';
import type { LifeStore } from '../life/lifeStore.ts';
import type { LifeRuntime } from '../life/runtime.ts';
import type { ArchiveStore } from '../store.ts';
import type { WorldConfig } from '../types.ts';
import type { WorldNames } from '../worldPrompt.ts';
import type { MemoryArchiveScope } from '../archiveSelection.ts';
import type { ConsoleSources, WorldStatus } from './routes.ts';
import type { HomeApplyState } from './homeApply.ts';
import type { PhotoStore } from '../life/photos.ts';
import type { DailySchedule } from '../life/types.ts';
import type { MemoryService } from '../memory.ts';
import { blockShares, NOTE_LINES, notesSection, type MemoryBlockSetting, type Notes } from '../notes.ts';
import { errorText } from '../faults.ts';
import type { compactionPresetOverride } from '../compactionSwap.ts';
import { compactsWhole } from '../compaction.ts';
import { compactionFor } from './homeApply.ts';

const SNAPSHOT_TTL_MS = 5000;
export function estimateTokens(text: string): number {
  const cjk = (text.match(/[㐀-鿿豈-﫿　-〿＀-￯]/g) ?? []).length;
  return Math.round(cjk * 0.6 + (text.length - cjk) / 3.5);
}
export interface SnapshotDeps {
  ctx: Context;
  config: WorldConfig;
  archive: ArchiveStore;
  names(): WorldNames;
  /** Absent when the life line could not be set up. */
  lifeStore?: LifeStore;
  /** The running life line; undefined while her world is stopped. */
  life(): LifeRuntime | undefined;
  homeApply?(): HomeApplyState;
  compactionPreset?(): ReturnType<typeof compactionPresetOverride>;
  turnPrompt?(): string;
  photos?(): PhotoStore;
  photosEnabled?: boolean;
  /** Long-term memory: the console's lookups and the health of its index. */
  longTerm?: MemoryService;
  diaryDir: string;
  running(): boolean;
  /** CNY a day for her home; undefined is no limit. */
  dailyBudget(): number | undefined;
  /** Shared capacity or separate limits for the next block. */
  memoryBlock(): MemoryBlockSetting;
  /** Her notes, the first part of her memory block. */
  notes?: Notes;
  /** Hours of silence after which a session re-reads her memory block and prompt. */
  coldHours?(): number;
  /** Whether the memory system (blocks, tools, auto-recall, archiving) is enabled. */
  memoryEnabled?(): boolean;
  /** Whether first-step automatic memory lookup on trigger keywords is enabled. */
  autoRecall?(): boolean;
  /** Visibility of the top conversation header shortcuts (`小屋` / `记忆`). */
  headerEntries?(): { cottage: boolean; memory: boolean };
  /** Current auto-recall trigger keywords (built-in + custom). */
  recallTriggers?(): readonly string[];
  selectedArchiveScope?(): MemoryArchiveScope;
  compactAfterReview?(): boolean;
  /** Opt-in continuity compaction for dsh-world's tool-free summarizer (#250). */
  continuityCompaction?(): boolean;
  /** The evening look back and the morning wake, with what an empty field goes back to; absent without the life line. */
  schedule?(): DailySchedule & { defaults: DailySchedule };
  workspacePermissions?(): { defaultPermission: string; options: { value: string; name: string; description?: string }[] };
  /** Local real-time streaming ASR runtime and unified channel voice status. */
  voice?(): unknown;
  /** The WeChat module's state; undefined while it is off or her world is stopped. */
  wechat?(): unknown;
  /** The Telegram module's state; undefined while it is off or her world is stopped. */
  telegram?(): unknown;
  /** Whose conversations her archive keeps; the memory block shown is read through it. */
  archiveSession?(id: string): boolean;
  /** Faults outside the life line: the memory line, the bridge, starting and stopping. */
  faults(): string[];
  /** Whether a newer dsh-world is on npm; absent when the config turned the check off. */
  update?(): unknown;
  /** Anonymous aggregate usage telemetry state and opt-out status. */
  telemetry?(): unknown;
  /** Which modules the config allows, whether their console switch is on, and whether they are running now. */
  modules?(): unknown;
  /** Whether her room page is installed, and whether that version fits this plugin. */
  room?(): unknown;
  /** Her own browser and the tools she saved; absent while the module is off. */
  computer?(): unknown;
  /** The OneBot channel she runs herself; null while it is off. */
  native?(): unknown;
  /** Local VA-CfC affect runtime and environment state. */
  cfc?(): unknown;
  /** The independent balcony WebSocket channel; null while it is off. */
  balcony?(): unknown;
  balconyPort?(): number;
}
/** Read-only views for the console; repeated polling within a few seconds reuses one snapshot until `invalidate`. */
export function consoleSources(deps: SnapshotDeps): ConsoleSources & { invalidate(): void } {
  const { config, archive, lifeStore } = deps;
  const history = createHistory(archive);
  const diary = createDiaryReader(deps.diaryDir);
  let cached: { at: number; value: Promise<unknown> } | undefined;
  async function compute(): Promise<unknown> {
    const life = deps.life()?.snapshot();
    const home = life?.homeSessionId ? deps.ctx.agents.get(SessionId(life.homeSessionId)) : undefined;
    const engine = home ? compactionFor(deps.ctx, home) : undefined;
    const setting = deps.memoryBlock();
    // Read the way her block is built, so the console shows what her next block holds.
    let lines: string[] = [], noteFailure: string | undefined;
    if (deps.notes) try { lines = await deps.notes.lines(); } catch (error) { noteFailure = errorText(error); }
    const shares = blockShares(setting, lines.length), shown = shares.notes ? lines.slice(-shares.notes) : [];
    const recent = await history.loadRecentMessages(shares.turns, deps.archiveSession);
    const custom = typeof setting !== 'number';
    const limits = custom ? setting : { notes: blockShares(setting, NOTE_LINES).notes, turns: shares.turns };
    const windowTurns = custom ? setting.notes + setting.turns : setting;
    const archiveScope = config.archiveScope ?? 'workspace';
    const selectedArchiveScope = deps.selectedArchiveScope?.() ?? archiveScope;
    const chatText = renderRecentMessages(recent, config.timeZone, deps.names(), { homeOnly: archiveScope === 'home' });
    const notesText = shown.length && deps.notes ? notesSection(shown, deps.notes.file) : '';
    let catalogText = '';
    if (deps.longTerm) try {
      const catalogs = await deps.longTerm.catalogs();
      catalogText = [catalogs.wiki.text, catalogs.diary.text].filter((text): text is string => Boolean(text)).join('\n\n');
    } catch { /* catalog health is already reported elsewhere */ }
    const native = deps.native?.() ?? null;
    const balcony = deps.balcony?.() ?? null;
    return {
      worldId: config.worldId, timeZone: config.timeZone, now: new Date().toISOString(), running: deps.running(), name: deps.names().companion,
      budget: { daily: deps.dailyBudget() ?? null, today: life?.spend ?? null },
      workspace: deps.workspacePermissions?.() ?? null,
      compactAfterReview: deps.compactAfterReview?.() ?? null,
      continuityCompaction: deps.continuityCompaction?.() ?? null,
      schedule: deps.schedule?.() ?? null,
      life: life ? { homeSessionId: life.homeSessionId, status: home ? home.status : 'cold', alarm: life.alarm, review: life.review, recentWakes: lifeStore?.wakes().slice(-5).reverse() ?? [] } : null,
      homeApply: deps.homeApply?.() ?? null,
      homeCompaction: home ? compactsWhole(engine) ? 'world' : engine ? 'host' : 'unavailable' : null,
      compactionPreset: deps.compactionPreset?.() ?? null,
      turnPrompt: deps.turnPrompt?.() ?? '',
      health: [...(life?.faults ?? []), ...deps.faults()],
      memory: { enabled: deps.memoryEnabled?.() ?? true, index: deps.longTerm?.status() ?? null, turns: recent.length, windowTurns, block: { limits, maxNotes: NOTE_LINES, custom }, coldHours: deps.coldHours?.() ?? null, autoRecall: deps.autoRecall?.() ?? null, recallTriggers: deps.recallTriggers ? [...deps.recallTriggers()] : null, archiveScope, selectedArchiveScope, restartRequired: archiveScope !== selectedArchiveScope, notes: deps.notes ? { file: deps.notes.file, inBlock: shown.length, ...(noteFailure ? { failure: noteFailure } : {}) } : null,
        chatChars: chatText.length, catalogChars: catalogText.length, notesChars: notesText.length,
        approxTokens: estimateTokens(notesText + catalogText + chatText), oldest: recent.at(-1)?.occurredAt, ...archive.stats() },
      wechat: deps.wechat?.() ?? null,
      telegram: deps.telegram?.() ?? null,
      voice: deps.voice?.() ?? null,
      compactions: lifeStore?.compactions().slice(-5).reverse() ?? [],
      activityDays: lifeStore?.activityDays() ?? [],
      native,
      balcony,
      balconyPort: deps.balconyPort?.() ?? 0,
      update: deps.update?.() ?? null,
      photosEnabled: deps.photosEnabled !== false,
      telemetry: deps.telemetry?.() ?? null,
      headerEntries: deps.headerEntries?.() ?? { cottage: true, memory: true },
      modules: deps.modules?.() ?? null,
      room: deps.room?.() ?? null,
      computer: deps.computer?.() ?? null,
      cfc: deps.cfc?.() ?? null,
    };
  }
  function readRoomStatus(): WorldStatus['room'] {
    const raw = deps.room?.();
    const life = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).life : undefined;
    if (!life || typeof life !== 'object') return null;
    const rec = life as Record<string, unknown>;
    const place = typeof rec.at === 'string' && rec.at.trim() ? rec.at.trim() : null;
    const weatherObj = rec.weather && typeof rec.weather === 'object' ? rec.weather as Record<string, unknown> : undefined;
    const weather = typeof weatherObj?.kind === 'string' && weatherObj.kind.trim() ? weatherObj.kind.trim() : null;
    return { place, weather };
  }
  function readMoodStatus(): WorldStatus['mood'] {
    const raw = deps.cfc?.();
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as Record<string, unknown>;
    if (rec.running !== true || !rec.state || typeof rec.state !== 'object') return null;
    const st = rec.state as Record<string, unknown>;
    if (typeof st.moodLabel !== 'string' || typeof st.valence !== 'number' || !Number.isFinite(st.valence)
      || typeof st.arousal !== 'number' || !Number.isFinite(st.arousal)) return null;
    return { label: st.moodLabel, valence: st.valence, arousal: st.arousal };
  }
  function status(): WorldStatus {
    const life = deps.life()?.snapshot();
    const home = life?.homeSessionId ? deps.ctx.agents.get(SessionId(life.homeSessionId)) : undefined;
    const rawStatus = home?.status;
    const lifeStatus: WorldStatus['lifeStatus'] = life
      ? (rawStatus === 'running' || rawStatus === 'idle' || rawStatus === 'cold' ? rawStatus : 'cold')
      : null;
    return {
      schemaVersion: 1,
      worldId: config.worldId,
      timeZone: config.timeZone,
      now: new Date().toISOString(),
      running: deps.running(),
      lifeStatus,
      room: readRoomStatus(),
      mood: readMoodStatus(),
    };
  }
  return {
    status,
    snapshot() {
      if (cached && Date.now() - cached.at < SNAPSHOT_TTL_MS) return cached.value;
      const entry = { at: Date.now(), value: compute() };
      cached = entry;
      entry.value.catch(() => { if (cached === entry) cached = undefined; });
      return entry.value;
    },
    // The composer needs the live home identity, not the cached settings/archives snapshot.
    cottageView() {
      const running = deps.running();
      const homeSessionId = (running ? deps.life()?.snapshot().homeSessionId : undefined) ?? null;
      const home = homeSessionId ? deps.ctx.agents.get(SessionId(homeSessionId)) : undefined;
      const room = deps.room?.() as { current?: boolean } | undefined;
      return { name: deps.names().companion, running, homeSessionId, status: home?.status ?? 'cold', roomReady: room?.current === true, headerEntries: deps.headerEntries?.() ?? { cottage: true, memory: true } };
    },
    invalidate() { cached = undefined; },
    activity: (day, outsideOnly) => lifeStore?.activity(day).filter(record => !outsideOnly || record.outside).reverse() ?? [],
    diary: date => diary.read(date),
    diaryDates: diary.datePage,
    photos: (limit, offset) => { if (!deps.photos) throw new Error('相册不可用'); return deps.photos().list(limit, offset); },
    photo: id => deps.photos?.().image(id),
    ...(deps.longTerm ? { memoryFind: (input: Record<string, unknown>) => deps.longTerm!.find(input), memoryRead: (input: Record<string, unknown>) => deps.longTerm!.read(input) } : {}),
  };
}
