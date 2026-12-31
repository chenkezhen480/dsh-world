import type { DreamFeedback } from '../cfc/dream.ts';
import { isTrailKind, type TrailKind, type TrailPoint } from '../cfc/trail.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { jsonObject, knownHost, readBody, sendJson, type JsonResult } from '../http.ts';
import { LEGACY_PERSONA_IDENTITY, PERSONA_LAYERS, type Persona } from '../persona.ts';
import type { PersonaCard } from '../personaCards.ts';
import { MAX_CFC_THRESHOLD, MIN_CFC_THRESHOLD, validBalconyPort, validCfcThreshold, validColdHours, validTurns, validWechatBuffer, validWechatPartner, MAX_COLD_HOURS, validWechatContext, validWorkspacePermission, MAX_WECHAT_BUFFER_SECONDS, MAX_WECHAT_CONTEXT, validInboxMode, validInboxNames, MAX_INBOX_NAMES, MAX_INBOX_NAME, type InboxSettingsPatch } from '../worldSwitch.ts';
import { validArchiveScope, type MemoryArchiveScope } from '../archiveSelection.ts';
import { NOTE_LINES, validMemoryBlockLimits, type MemoryBlockLimits } from '../notes.ts';
import type { PhotoStore } from '../life/photos.ts';
import { isDiaryDate, type DiaryDatePage } from '../life/diary.ts';
import { validClockTime } from '../life/alarm.ts';
import { MemoryError, type MemoryContent, type MemoryErrorCode, type MemoryPage } from '../memory.ts';
import { errorText } from '../faults.ts';
import { validMaxChars } from '../self.ts';

import { WRITE_HEADER } from '../worldRoutes.ts';
import type { HomeAction } from './homeApply.ts';
import { privateMemoryAccess, type MemoryAccess, type MemoryPeer } from './memoryAccess.ts';

export interface ExtraConsoleRoute {
  path: string;
  handler(req: IncomingMessage, res: ServerResponse, peer?: MemoryPeer): Promise<void> | void;
}

export { WRITE_HEADER };
const MAX_BODY_BYTES = 64 * 1024;
export interface WorldStatus {
  schemaVersion: 1;
  worldId: string;
  timeZone: string;
  now: string;
  running: boolean;
  lifeStatus: 'running' | 'idle' | 'cold' | null;
  room: { place: string | null; weather: string | null } | null;
  mood: { label: string; valence: number; arousal: number } | null;
}

export interface ConsoleSources {
  snapshot(): Promise<unknown>;
  status?(): WorldStatus;
  cottageView?(): { name: string; running: boolean; homeSessionId: string | null; status: string; roomReady: boolean; headerEntries?: { cottage: boolean; memory: boolean } };
  activity(day: string, outsideOnly: boolean): unknown;
  diary(date: string): string | undefined;
  diaryDates(before?: string): DiaryDatePage;
  photos?(limit: number, offset: number): ReturnType<PhotoStore['list']>;
  photo?(id: string): ReturnType<PhotoStore['image']>;
  /** The same lookups the memory tools make; they check the query themselves. */
  memoryFind?(input: Record<string, unknown>): Promise<MemoryPage>;
  memoryRead?(input: Record<string, unknown>): Promise<MemoryContent>;
}
/** What the console can change: whether her world runs, and her persona and world prompt. */
export interface ConsoleActions {
  start(): Promise<void>;
  stop(): Promise<void>;
  cfcActive?(): { proactive: boolean; dream: boolean };
  listenInstall?(): void;
  cfcInstall?(action: 'install' | 'cancel' | 'recheck' | 'uninstall'): Promise<unknown>;
  cfcToggle?(patch: { enabled: boolean; audited?: boolean; route?: string; routes?: string[] }): Promise<string | undefined> | string | undefined;
  cfcSetThresholds?(patch: { recall?: number | null; expression?: number | null }): Promise<string | undefined> | string | undefined;
  cfcClue?(ref: string, expiresMinutes: number): boolean;
  cfcRollback?(): boolean;
  cfcResetDream?(): boolean;
  cfcFeedbackTargets?(): { id: string; action: 'followup' | 'recall' | 'expression'; deliveredAt: string }[];
  cfcTrail?(): TrailPoint[];
  cfcVoice?(ts: string, kind: TrailKind): string | undefined;
  cfcFeedback?(id: string, value: Pick<DreamFeedback, 'source' | 'outcome' | 'valence' | 'arousal'>): boolean;
  cfcClearQuarantine?(id?: string): number;
  /** Run one action after the home goes idle, or return a refusal. */
  applyHome(action: HomeAction): string | undefined;
  restoreCompactionPreset(): Promise<void>;
  prompts(): { persona: Persona; personaCards?: readonly PersonaCard[]; selfMaxChars: number; wikiCatalogMaxChars: number; worldPrompt: { text: string; custom: boolean; managed?: boolean; legacyFiles?: string[] } };
  savePersona(persona: Partial<Persona>): void;
  setSelfMaxChars(maxChars: number): number;
  setWikiCatalogMaxChars(maxChars: number): number;
  roomActivity?(client: string, sequence: number, active: boolean): void;
  setTurnPrompt(text: string): string;
  /** CNY a day for her home; undefined removes the limit. */
  setDailyBudget(yuan: number | undefined): void;
  /** Turns in her memory block; undefined goes back to the default. */
  setMemoryTurns(turns: number | undefined): void;
  setMemoryBlock(limits: MemoryBlockLimits | undefined): void;
  /** Hours of silence after which a session re-reads her memory and prompt; undefined goes back to the default. */
  setColdHours(hours: number | undefined): void;
  /** Master toggle for memory blocks, memory tools, auto-recall and archiving (on unless turned off). */
  setMemoryEnabled?(on: boolean): void;
  /** Whether automatic first-step memory lookup on trigger keywords runs (on unless turned off). */
  setAutoRecall?(on: boolean): void;
  /** Visibility toggles for the top conversation header entries (`小屋` / `记忆`). */
  setHeaderEntries?(patch: { cottage?: boolean; memory?: boolean }): { cottage: boolean; memory: boolean };
  /** Anonymous usage telemetry toggle, notice dismissal, or ID rotation. */
  setTelemetry?(patch: { enabled?: boolean; noticeDismissed?: boolean; resetId?: boolean }): unknown;
  setArchiveScope(scope: MemoryArchiveScope): boolean;
  setWorkspacePermission(permission: string): void;
  /** Whether the evening look back is followed by applying and compacting her home (on unless turned off). */
  setCompactAfterReview(on: boolean): void;
  /** Opt-in continuity compaction for dsh-world's tool-free summarizer (#250). */
  setContinuityCompaction?(on: boolean): void;
  /** Local HH:MM of the evening look back and the morning wake; a field left out stays, null goes back to its default. */
  setSchedule(schedule: { review?: string | null; wake?: string | null }): void;
  /** A field left out stays as it is; null goes back to its default. */
  /**
   * Turns the WeChat, QQ, Telegram, computer, desktop, inbox and cottage modules on or off now,
   * and foreground mode, which is never kept: on asks the partner for administrator rights. Returns why it cannot, or nothing.
   */
  setModules?(modules: { listen?: boolean; voice?: boolean; wechat?: boolean; qq?: boolean; telegram?: boolean; computer?: boolean; desktop?: boolean; foreground?: boolean; inbox?: boolean; cottage?: boolean }): Promise<string | { restartRequired: true; message: string } | undefined>;
  /** Brings her browser window forward (for scanning a login code); returns why it cannot, or nothing. */
  showComputer?(): Promise<string | undefined>;
  /** Installs her room page into the profile, or updates it to the version this plugin wants; returns why it could not, or nothing. */
  installRoom?(): Promise<string | undefined>;
  /** Uninstalls her room page from the profile and stops cottage; returns why it could not, or nothing. */
  uninstallRoom?(): Promise<string | undefined>;
  /** Sets the weather at her cottage; returns why it cannot (invalid weather or not living there), or nothing. */
  setCottageWeather?(weather: unknown): string | undefined;
  /** Restarts the adapter the plugin manages; false when it does not manage one. */
  restartWechatAdapter?(): Promise<boolean>;
  setWechatSettings?(settings: { context?: number | null; bufferSeconds?: number | null; partner?: string | null }): void;
  setInboxSettings?(settings: InboxSettingsPatch): void;
  setBridge?(port: number): Promise<unknown>;
  bridgeLine?(): string;
}
const inboxListHelp = `每份名单最多 ${MAX_INBOX_NAMES} 个程序，每个名字不超过 ${MAX_INBOX_NAME} 字`;
const MODULE_FLAGS = ['listen', 'voice', 'wechat', 'qq', 'telegram', 'computer', 'desktop', 'foreground', 'inbox', 'cottage'] as const;
const pickBooleanPatch = <K extends string>(body: Record<string, unknown> | undefined, keys: readonly K[], badMsg: { keys: string; type: string }): { patch?: Partial<Record<K, boolean>>; error?: JsonResult } => {
  const entries = Object.entries(body ?? {});
  if (!entries.length || entries.some(([key]) => !keys.includes(key as K))) return { error: bad(badMsg.keys) };
  if (entries.some(([, value]) => !optionalFlag(value))) return { error: bad(badMsg.type) };
  const patch: Partial<Record<K, boolean>> = {};
  for (const key of keys) if (body?.[key] !== undefined) patch[key] = body[key] as boolean;
  return { patch };
};
const runOptionalAction = async (fn: (() => Promise<string | undefined>) | undefined, missing: string): Promise<JsonResult> => {
  if (!fn) return { status: 404, body: { error: missing } };
  const refused = await fn();
  return refused ? bad(refused) : ok();
};
const optionalFlag = (value: unknown): value is boolean | undefined => value === undefined || typeof value === 'boolean';
export interface ConsoleRequest { method: string; url: string; write: boolean; body?: Record<string, unknown> | undefined }
const MEMORY_STATUS: Record<MemoryErrorCode, number> = { invalidQuery: 400, invalidRef: 400, invalidCursor: 400, notFound: 404, outOfScope: 403, cursorExpired: 409, sourceChanged: 409, scopeChanged: 409, readFailed: 500 };
/** Query-string values to the shape the tools take: a number that is not one stays NaN and is refused by the shared check. */
function memoryInput(params: URLSearchParams, numbers: readonly string[], lists: readonly string[]): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const [key, value] of params) {
    if (value === '') continue;
    input[key] = numbers.includes(key) ? Number(value) : lists.includes(key) ? value.split(',') : value;
  }
  return input;
}
async function memoryCall<T>(run: (() => Promise<T>) | undefined): Promise<JsonResult> {
  if (!run) return { status: 404, body: { error: '记忆查找不可用' } };
  try { return ok(await run()); }
  catch (error) {
    if (error instanceof MemoryError) return { status: MEMORY_STATUS[error.code], body: { error: error.message, code: error.code } };
    throw error;
  }
}
const ok = (body: unknown = { ok: true }): JsonResult => ({ status: 200, body });
const bad = (error: string): JsonResult => ({ status: 400, body: { error } });

function persona(body: Record<string, unknown> | undefined): Partial<Persona> | undefined {
  if (!body) return undefined;
  const { [LEGACY_PERSONA_IDENTITY]: legacyIdentity, ...layers } = body;
  if (legacyIdentity !== undefined && typeof legacyIdentity !== 'string') return undefined;
  if (!Object.entries(layers).every(([key, value]) => (PERSONA_LAYERS as readonly string[]).includes(key) && typeof value === 'string')) return undefined;
  if (legacyIdentity !== undefined && layers.我是谁 === undefined) layers.我是谁 = legacyIdentity;
  return layers as Partial<Persona>;
}
async function write(actions: ConsoleActions, path: string, body: Record<string, unknown> | undefined): Promise<JsonResult> {
  switch (path) {
    case '/console/start': await actions.start(); return ok();
    case '/console/stop': await actions.stop(); return ok();
    case '/console/listen/install': {
      if (!actions.listenInstall) return bad('内置听歌不可用');
      if (body?.allowNetwork !== true) return bad('请先确认允许联网安装听歌环境');
      try { actions.listenInstall(); return ok(); }
      catch (error) { return bad(errorText(error)); }
    }
    case '/console/cfc/install': {
      if (!actions.cfcInstall) return { status: 404, body: { error: 'VA-CfC 不可用' } };
      const action = body?.action ?? 'install';
      if (action !== 'install' && action !== 'cancel' && action !== 'recheck' && action !== 'uninstall') return bad('无效的 VA-CfC 安装操作');
      try { return ok(await actions.cfcInstall(action)); }
      catch (error) { return bad(errorText(error)); }
    }
    case '/console/cfc/toggle': {
      if (!actions.cfcToggle) return { status: 404, body: { error: 'VA-CfC 不可用' } };
      if (typeof body?.enabled !== 'boolean') return bad('需要明确指定 enabled 布尔值');
      if (body.audited !== undefined && typeof body.audited !== 'boolean') return bad('audited 必须是布尔值');
      if (body.route !== undefined && typeof body.route !== 'string') return bad('route 必须是字符串');
      if (body.routes !== undefined && (!Array.isArray(body.routes) || !body.routes.every(r => typeof r === 'string'))) return bad('routes 必须是字符串数组');
      const refused = await actions.cfcToggle({
        enabled: body.enabled,
        ...(body.audited !== undefined ? { audited: body.audited } : {}),
        ...(typeof body.route === 'string' ? { route: body.route } : {}),
        ...(Array.isArray(body.routes) ? { routes: body.routes as string[] } : {}),
      });
      return refused ? bad(refused) : ok();
    }
    case '/console/cfc/thresholds': {
      if (!actions.cfcSetThresholds) return { status: 404, body: { error: 'VA-CfC 不可用' } };
      const recall = body?.recall;
      const expression = body?.expression === undefined ? body?.followup : body.expression;
      if (recall === undefined && expression === undefined) return bad('至少需要提供一个阈值参数');
      if (recall !== undefined && recall !== null && !validCfcThreshold(recall)) return bad(`回忆阈值必须在 ${MIN_CFC_THRESHOLD} 到 ${MAX_CFC_THRESHOLD} 之间`);
      if (expression !== undefined && expression !== null && !validCfcThreshold(expression)) return bad(`表达阈值必须在 ${MIN_CFC_THRESHOLD} 到 ${MAX_CFC_THRESHOLD} 之间`);
      const refused = await actions.cfcSetThresholds({
        ...(expression !== undefined ? { expression } : {}),
        ...(recall !== undefined ? { recall } : {}),
      });
      return refused ? bad(refused) : ok();
    }
    case '/console/cfc/clue': {
      if (!actions.cfcClue || (actions.cfcActive && !actions.cfcActive().proactive)) return { status: 404, body: { error: 'CfC 主动回忆未开启' } };
      const ref = body?.ref, expiresMinutes = body?.expiresMinutes ?? 60;
      if (typeof ref !== 'string' || !ref.trim() || ref.length > 300 || typeof expiresMinutes !== 'number'
        || !Number.isInteger(expiresMinutes) || expiresMinutes < 1 || expiresMinutes > 1440) return bad('需要有版本的聊天引用和 1–1440 分钟有效期');
      return actions.cfcClue(ref, expiresMinutes) ? ok() : { status: 409, body: { error: '线索不可见、已被使用或世界未运行' } };
    }
    case '/console/cfc/rollback':
      if (!actions.cfcRollback || (actions.cfcActive && !actions.cfcActive().dream)) return { status: 404, body: { error: 'CfC 夜训未开启' } };
      return actions.cfcRollback() ? ok() : { status: 409, body: { error: '世界未空闲或没有可回滚的权重' } };
    case '/console/cfc/reset-dream':
      if (!actions.cfcResetDream || (actions.cfcActive && !actions.cfcActive().dream)) return { status: 404, body: { error: 'CfC 夜训未开启' } };
      return actions.cfcResetDream() ? ok() : { status: 409, body: { error: '世界未空闲或已是出厂基线' } };
    case '/console/cfc/quarantine/clear': {
      if (!actions.cfcClearQuarantine) return { status: 404, body: { error: 'VA-CfC 不可用' } };
      const id = typeof body?.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
      return ok({ cleared: actions.cfcClearQuarantine(id) });
    }
    case '/console/cfc/feedback': {
      if (!actions.cfcFeedback || (actions.cfcActive && !actions.cfcActive().dream)) return { status: 404, body: { error: 'CfC 夜训未开启' } };
      if (typeof body?.deliveryId !== 'string' || !/^[a-f0-9-]{36}$/i.test(body.deliveryId)) return bad('需要准确的 CfC 投递编号');
      const axis = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1;
      const outcome = body.outcome;
      if (outcome !== 'welcomed' && outcome !== 'rejected' && outcome !== 'correction') return bad('反馈类型无效');
      const { valence, arousal } = body;
      if (outcome === 'correction' && ((!axis(valence) && !axis(arousal)) ||
          (valence !== undefined && !axis(valence)) || (arousal !== undefined && !axis(arousal)))) return bad('至少要给出一个 -1 到 1 的有效校正值');
      if (outcome !== 'correction' && (valence !== undefined || arousal !== undefined)) return bad('只有人工校正能携带数值');
      const accepted = actions.cfcFeedback(body.deliveryId, outcome === 'correction'
        ? { source: 'human-correction', outcome, ...(axis(valence) && { valence }), ...(axis(arousal) && { arousal }) }
        : { source: 'partner', outcome });
      return accepted ? ok() : { status: 409, body: { error: '这条投递不可归因、已登记或世界未运行' } };
    }
    case '/console/apply-home':
    case '/console/compact-home': {
      const refused = actions.applyHome(path === '/console/apply-home' ? 'apply' : 'compact');
      return refused ? bad(refused) : ok();
    }
    case '/console/restore-compaction-preset': {
      try { await actions.restoreCompactionPreset(); return ok(); }
      catch (error) { return bad(errorText(error)); }
    }
    case '/console/persona': { const layers = persona(body); if (!layers) return bad('persona layers must be strings'); actions.savePersona(layers); return ok(); }
    case '/console/room/activity': {
      if (typeof body?.client !== 'string' || !/^[a-f0-9]{32}$/.test(body.client)
        || typeof body.sequence !== 'number' || !Number.isSafeInteger(body.sequence) || body.sequence < 1 || typeof body.active !== 'boolean') return bad('小屋活动信息无效');
      actions.roomActivity?.(body.client, body.sequence, body.active);
      return ok();
    }
    case '/console/self-limit': {
      const maxChars = body?.selfMaxChars;
      if (!validMaxChars(maxChars)) return bad('「我」注入上限必须是正整数');
      try { return ok({ ok: true, selfMaxChars: actions.setSelfMaxChars(maxChars) }); }
      catch (error) { return bad(errorText(error)); }
    }
    case '/console/wiki-catalog-limit': {
      const maxChars = body?.wikiCatalogMaxChars;
      if (!validMaxChars(maxChars)) return bad('「认识目录」注入上限必须是正整数');
      try { return ok({ ok: true, wikiCatalogMaxChars: actions.setWikiCatalogMaxChars(maxChars) }); }
      catch (error) { return bad(errorText(error)); }
    }
    case '/console/turn-prompt': {
      if (typeof body?.text !== 'string') return bad('每轮开头提示必须是文字');
      return ok({ ok: true, turnPrompt: actions.setTurnPrompt(body.text) });
    }
    case '/console/budget': {
      const daily = body?.daily;
      if (daily !== null && (typeof daily !== 'number' || !Number.isFinite(daily) || daily < 0)) return bad('daily must be a non-negative number or null');
      actions.setDailyBudget(daily === null ? undefined : daily); return ok();
    }
    case '/console/memory': {
      const enabled = body?.enabled, turns = body?.turns, coldHours = body?.coldHours, autoRecall = body?.autoRecall;
      if (enabled !== undefined && typeof enabled !== 'boolean') return bad('enabled must be true or false');
      if (turns !== undefined && turns !== null && !validTurns(turns)) return bad('turns must be a whole number of at least 1, or null');
      if (coldHours !== undefined && coldHours !== null && !validColdHours(coldHours)) return bad(`coldHours must be a whole number from 1 to ${MAX_COLD_HOURS}, or null`);
      if (autoRecall !== undefined && typeof autoRecall !== 'boolean') return bad('autoRecall must be true or false');
      if (enabled === undefined && turns === undefined && coldHours === undefined && autoRecall === undefined) return bad('nothing to change');
      if (enabled !== undefined) actions.setMemoryEnabled?.(enabled);
      if (turns !== undefined) actions.setMemoryTurns(turns ?? undefined);
      if (coldHours !== undefined) actions.setColdHours(coldHours ?? undefined);
      if (autoRecall !== undefined) actions.setAutoRecall?.(autoRecall);
      return ok();
    }
    case '/console/memory-block': {
      const limits = body?.limits;
      if (limits !== null && !validMemoryBlockLimits(limits)) return bad(`笔记条数须为 0 到 ${NOTE_LINES} 的整数，原文条数须为非负整数`);
      actions.setMemoryBlock(limits ?? undefined);
      return ok();
    }
    case '/console/wechat': {
      if (!actions.setWechatSettings) return { status: 404, body: { error: '微信扩展未启用' } };
      const context = body?.contextMessages, bufferSeconds = body?.bufferSeconds, partner = body?.partner;
      if (context !== undefined && context !== null && !validWechatContext(context)) return bad(`contextMessages must be a whole number from 1 to ${MAX_WECHAT_CONTEXT}, or null`);
      if (bufferSeconds !== undefined && bufferSeconds !== null && !validWechatBuffer(bufferSeconds)) return bad(`bufferSeconds must be a number from 0 to ${MAX_WECHAT_BUFFER_SECONDS}, or null`);
      if (partner !== undefined && partner !== null && !validWechatPartner(partner)) return bad('partner must be a private chat id, or null');
      if (context === undefined && bufferSeconds === undefined && partner === undefined) return bad('nothing to change');
      actions.setWechatSettings({ ...(context === undefined ? {} : { context }), ...(bufferSeconds === undefined ? {} : { bufferSeconds }), ...(partner === undefined ? {} : { partner }) }); return ok();
    }
    case '/console/inbox-ignore': {
      if (!actions.setInboxSettings) return { status: 404, body: { error: '信箱扩展未启用' } };
      const names = body?.names;
      if (names !== null && !validInboxNames(names)) return bad(`names 必须是名字列表，或 null 恢复默认。${inboxListHelp}`);
      actions.setInboxSettings({ ignore: names }); return ok();
    }
    case '/console/inbox': {
      if (!actions.setInboxSettings) return { status: 404, body: { error: '信箱扩展未启用' } };
      const { mode, ignore, allow } = body ?? {};
      if (mode !== undefined && !validInboxMode(mode)) return bad('mode 必须是 blocklist 或 allowlist');
      if (ignore !== undefined && ignore !== null && !validInboxNames(ignore)) return bad(`ignore 必须是名字列表，或 null 恢复默认。${inboxListHelp}`);
      if (allow !== undefined && !validInboxNames(allow)) return bad(`allow 必须是名字列表。${inboxListHelp}`);
      if (mode === undefined && ignore === undefined && allow === undefined) return bad('nothing to change');
      actions.setInboxSettings({ ...(mode === undefined ? {} : { mode }), ...(ignore === undefined ? {} : { ignore }), ...(allow === undefined ? {} : { allow }) });
      return ok();
    }
    case '/console/modules': {
      if (!actions.setModules) return { status: 404, body: { error: '当前版本未启用外部渠道模块' } };
      const patch: Partial<Record<typeof MODULE_FLAGS[number], boolean>> = {};
      for (const flag of MODULE_FLAGS) {
        const value = body?.[flag];
        if (!optionalFlag(value)) return bad('模块开关必须是 true 或 false');
        if (value !== undefined) patch[flag] = value;
      }
      if (!Object.keys(patch).length) return bad('nothing to change');
      const refused = await actions.setModules(patch);
      return typeof refused === 'string' ? bad(refused) : ok({ ok: true, ...refused });
    }
    case '/console/computer/open': return runOptionalAction(actions.showComputer, '浏览器模块未启用');
    case '/console/room/install': return runOptionalAction(actions.installRoom, '小屋扩展未启用');
    case '/console/room/uninstall': return runOptionalAction(actions.uninstallRoom, '小屋扩展未启用');
    case '/console/cottage/weather': {
      if (!actions.setCottageWeather) return { status: 404, body: { error: '小屋扩展未启用' } };
      const weather = body?.weather;
      if (typeof weather !== 'string' || !weather.trim()) return bad('weather 必须是字符串');
      const refused = actions.setCottageWeather(weather);
      return refused ? bad(refused) : ok();
    }
    case '/console/wechat-adapter': {
      if (!actions.restartWechatAdapter) return { status: 404, body: { error: '微信扩展未启用' } };
      return await actions.restartWechatAdapter() ? ok() : bad('适配器不是由插件管理的，请在配置里写 wechatAdapter');
    }
    case '/console/appearance': {
      if (!actions.setHeaderEntries) return { status: 404, body: { error: 'not found' } };
      const { patch, error } = pickBooleanPatch(body, ['cottage', 'memory'], { keys: 'appearance 只能设置 cottage 或 memory', type: '入口显示开关必须是 true 或 false' });
      return error ?? ok(actions.setHeaderEntries(patch!));
    }
    case '/console/telemetry': {
      if (!actions.setTelemetry) return { status: 404, body: { error: 'not found' } };
      const { patch, error } = pickBooleanPatch(body, ['enabled', 'noticeDismissed', 'resetId'], { keys: 'telemetry 只能设置 enabled、noticeDismissed 或 resetId', type: 'telemetry 开关必须是 true 或 false' });
      return error ?? ok(actions.setTelemetry(patch!));
    }
    case '/console/archive-scope': {
      if (!validArchiveScope(body?.scope)) return bad('scope must be home or workspace');
      return ok({ ok: true, restartRequired: actions.setArchiveScope(body.scope) });
    }
    case '/console/compact-after-review': {
      if (typeof body?.on !== 'boolean') return bad('on must be true or false');
      actions.setCompactAfterReview(body.on); return ok();
    }
    case '/console/continuity-compaction': {
      if (typeof body?.on !== 'boolean') return bad('on must be true or false');
      actions.setContinuityCompaction?.(body.on); return ok();
    }
    case '/console/schedule': {
      const review = body?.review, wake = body?.wake;
      for (const [name, value] of [['review', review], ['wake', wake]] as const) if (value !== undefined && value !== null && !validClockTime(value)) return bad(`${name} must be HH:MM (00:00–23:59), or null`);
      if (review === undefined && wake === undefined) return bad('nothing to change');
      actions.setSchedule({ ...(review === undefined ? {} : { review: review as string | null }), ...(wake === undefined ? {} : { wake: wake as string | null }) }); return ok();
    }
    case '/console/workspace-permission': {
      if (!validWorkspacePermission(body?.permission)) return bad('工作区权限必须为非空字符串');
      try { actions.setWorkspacePermission(body.permission); return ok(); }
      catch (error) { return bad(error instanceof Error ? error.message : String(error)); }
    }
    case '/console/bridge': {
      if (!validBalconyPort(body?.port)) return bad('port 必须是 0 到 65535 之间的整数');
      if (!actions.setBridge) return bad('阳台不可用');
      try { return ok({ balcony: await actions.setBridge(body.port) }); }
      catch (error) { return bad(errorText(error)); }
    }
    case '/console/bridge/line': {
      if (!actions.bridgeLine) return bad('阳台不可用');
      return ok({ line: actions.bridgeLine() });
    }
    default: return { status: 404, body: { error: 'not found' } };
  }
}

/** Reads are open to the console page; writes need POST, the write header and a JSON body. */
export async function handleConsole(prefix: string, sources: ConsoleSources, actions: ConsoleActions, request: ConsoleRequest): Promise<JsonResult> {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return { status: 404, body: { error: 'not found' } };
  const path = url.pathname.slice(prefix.length);
  if (request.method === 'POST') {
    if (!request.write) return { status: 403, body: { error: 'forbidden' } };
    return write(actions, path, request.body);
  }
  if (request.method !== 'GET') return { status: 405, body: { error: 'method not allowed' }, headers: { allow: 'GET, POST' } };
  switch (path) {
    case '/status': return sources.status ? ok(sources.status()) : { status: 404, body: { error: '状态接口不可用' } };
    case '/console/snapshot': return ok(await sources.snapshot());
    case '/console/cfc/trail': return actions.cfcTrail ? ok({ points: actions.cfcTrail() }) : { status: 404, body: { error: 'VA-CfC 不可用' } };
    case '/console/cfc/voice': {
      if (!actions.cfcVoice) return { status: 404, body: { error: 'VA-CfC 不可用' } };
      const t = url.searchParams.get('t') ?? '';
      const k = url.searchParams.get('k') ?? '';
      if (!t || !Number.isFinite(Date.parse(t)) || !isTrailKind(k)) return bad('心境点参数无效');
      return ok({ t, k, innerVoice: actions.cfcVoice(t, k) ?? null });
    }
    case '/console/cfc/feedback': return actions.cfcFeedbackTargets && (!actions.cfcActive || actions.cfcActive().dream)
      ? ok({ deliveries: actions.cfcFeedbackTargets() }) : { status: 404, body: { error: 'CfC 夜训未开启' } };
    case '/console/cottage-view': return sources.cottageView ? ok(sources.cottageView()) : { status: 404, body: { error: '小屋不可用' } };
    case '/console/activity': return ok(sources.activity(url.searchParams.get('day') ?? '', url.searchParams.get('outside') === '1'));
    case '/console/diary': {
      const date = url.searchParams.get('date') ?? '';
      const text = sources.diary(date);
      return text === undefined ? { status: 404, body: { error: 'no diary for this date' } } : ok({ date, text });
    }
    case '/console/diary-dates': {
      const before = url.searchParams.get('before') ?? undefined;
      if (before !== undefined && !isDiaryDate(before)) return bad('日记分页日期无效');
      return ok(sources.diaryDates(before));
    }
    case '/console/prompts': return ok(actions.prompts());
    case '/console/memory/find': { const input = memoryInput(url.searchParams, ['limit'], ['kinds']); return memoryCall(sources.memoryFind && (() => sources.memoryFind!(input))); }
    case '/console/memory/read': { const input = memoryInput(url.searchParams, ['offset', 'limit'], []); return memoryCall(sources.memoryRead && (() => sources.memoryRead!(input))); }
    case '/console/photos': {
      const limit = Number(url.searchParams.get('limit') ?? 20), offset = Number(url.searchParams.get('offset') ?? 0);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) return bad('相册分页参数无效');
      return sources.photos ? ok(sources.photos(limit, offset)) : { status: 404, body: { error: '相册不可用' } };
    }
    default: return { status: 404, body: { error: 'not found' } };
  }
}
export type RouteAccess = 'local' | 'private-memory';
export interface ConsoleRouteAccessRule {
  method: 'GET' | 'POST' | '*';
  path: string;
  match: 'exact' | 'prefix';
  access: RouteAccess;
}
/** Single source of truth for console routes requiring owner / direct-loopback `memoryAccess`. */
export const CONSOLE_ACCESS_RULES: readonly ConsoleRouteAccessRule[] = Object.freeze([
  { method: 'GET', path: '/console/memory/', match: 'prefix', access: 'private-memory' },
  { method: '*', path: '/console/cfc/feedback', match: 'exact', access: 'private-memory' },
  { method: '*', path: '/console/cfc/clue', match: 'exact', access: 'private-memory' },
  { method: '*', path: '/console/cfc/rollback', match: 'exact', access: 'private-memory' },
  { method: '*', path: '/console/cfc/reset-dream', match: 'exact', access: 'private-memory' },
  { method: '*', path: '/console/cfc/quarantine/clear', match: 'exact', access: 'private-memory' },
]);
export function consoleRouteAccess(method: string, subPath: string): RouteAccess {
  const hit = CONSOLE_ACCESS_RULES.find(rule =>
    (rule.method === '*' || rule.method === method)
    && (rule.match === 'prefix' ? subPath.startsWith(rule.path) : subPath === rule.path));
  return hit?.access ?? 'local';
}

export function consoleRoute(prefix: string, sources: ConsoleSources, actions: ConsoleActions, allowedHosts: readonly string[] = [], extraRoute?: ExtraConsoleRoute, memoryAccess: MemoryAccess = privateMemoryAccess()) {
  return {
    kind: 'prefix' as const, path: prefix,
    handler: async (req: IncomingMessage, res: ServerResponse, peer?: MemoryPeer) => {
      let result: JsonResult;
      try {
        if (req.headers['sec-fetch-site'] === 'cross-site' || !knownHost(req.headers.host, allowedHosts)) result = { status: 403, body: { error: 'cross-site requests are not allowed' } };
        else {
          const method = req.method ?? 'GET';
          const url = new URL(req.url ?? '/', 'http://localhost');
          if (extraRoute && (url.pathname === extraRoute.path || url.pathname.startsWith(extraRoute.path + '/'))) return extraRoute.handler(req, res, peer);
          const subPath = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '';
          if (subPath && consoleRouteAccess(method, subPath) === 'private-memory') {
            const refused = memoryAccess(req, peer);
            if (refused) return sendJson(res, refused);
          }
          if (method === 'GET' && url.pathname === prefix + '/console/photo') {
            const image = sources.photo?.(url.searchParams.get('id') ?? '');
            if (!image) { sendJson(res, { status: 404, body: { error: '找不到这张照片' } }); return; }
            res.writeHead(200, { 'content-type': image.ref.mediaType, 'content-length': image.data.byteLength, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" });
            res.end(image.data); return;
          }
          const write = method === 'POST' && req.headers[WRITE_HEADER] === '1' && String(req.headers['content-type'] ?? '').startsWith('application/json');
          const body = write ? jsonObject(await readBody(req, MAX_BODY_BYTES)) : undefined;
          result = write && body === undefined ? bad('a JSON object body is required') : await handleConsole(prefix, sources, actions, { method, url: req.url ?? '/', write, body });
        }
      } catch { result = { status: 500, body: { error: 'internal error' } }; }
      sendJson(res, result);
    },
  };
}
