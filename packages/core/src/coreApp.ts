import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { Session } from '@deepseek-ai/dsh-session';
import type { ToolGuard } from '@deepseek-ai/dsh-tools';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import z from '@deepseek-ai/schemastery';
import { canonicalPath, createArchiveSelection, createWorkspaceMembership } from './archiveSelection.ts';
import { cfcPartnerInput } from './cfc/partnerInput.ts';
import { DEFAULT_REFLECTION_MAX_CALLS, MAX_REFLECTION_CALLS, privateMemoryReader } from './cfc/reflection.ts';
import { roomDeliveryProof } from './cfc/roomProof.ts';
import type { createWorldCfc } from './cfc/world.ts';
import { compactionPresetOverride, hasAgentPresets, repairCopiedPresets, restoreCompactionPreset, swapCompactionOnce, type ConfigEditor } from './compactionSwap.ts';
import { registerWorldPreset, type AgentPresetRegistrar } from './worldPreset.ts';
import { compactionFor, createHomeApply } from './console/homeApply.ts';
import { privateMemoryAccess, type MemoryAccess } from './console/memoryAccess.ts';
import { consoleRoute, type ConsoleActions, type ExtraConsoleRoute } from './console/routes.ts';
import { consoleSources, type SnapshotDeps } from './console/snapshot.ts';
import { createUpdateCheck, upgradeTools } from './console/updates.ts';
import { createTelemetry } from './telemetry.ts';
import { createElsewhere, type Elsewhere } from './elsewhere.ts';
import { errorText, Faults } from './faults.ts';
import { CLOCK_TIME, DEFAULT_REVIEW_TIME } from './life/alarm.ts';
import { hostLife } from './life/host.ts';
import { createLifeStore, durableWrite } from './life/lifeStore.ts';
import { directPartnerInput, roomTurnMessage } from './life/partner.ts';
import { createPhotoStore, type PhotoStore } from './life/photos.ts';
import { formatReviewConversations, parseChannelKey } from './life/reviewConversations.ts';
import { createLifeRuntime, type LifeRuntime } from './life/runtime.ts';
import { observationText } from './cfc/inlineScorer.ts';
import type { LifeOptions, LifeState } from './life/types.ts';
import { createMemory, type MemoryService } from './memory.ts';
import { createWikiObservations, type WikiObservations } from './wikiObservations.ts';
import { createRecallTriggers, DEFAULT_RECALL_TRIGGERS } from './memoryRecall.ts';
import { createNotes, NOTE_FILE, type Notes } from './notes.ts';
import { readPackageManifest, type ProfileContext } from './packageInstall.ts';
import { readPersona, renderPersona, writePersona, type Persona } from './persona.ts';
import { PERSONA_CARDS } from './personaCards.ts';
import type { WorldPromptAssemblies } from './promptSection.ts';
import { createWorldRuntime, guardWorldContext } from './runtime.ts';
import { capOwn, DEFAULT_SELF_MAX_CHARS, readSelfText, selfFileIn } from './self.ts';
import { createWorldCfcController, resolveCfcBackend } from './senses/cfc/controller.ts';
import { sharedCfcDir, sharedCfcPaths } from './senses/cfc/env.ts';
import { createCfcInstaller, type CfcInstaller } from './senses/cfc/installer.ts';
import { inWorld } from './sourceArchive.ts';
import { createArchiveStore, type ArchiveStore } from './store.ts';
import { formatLocalTime } from './timeContext.ts';
import { createChannelRegistry, type ChannelDescriptor, type ChannelRegistry } from './channelRegistry.ts';
import { createToolCatalog, type ToolCatalog } from './toolCatalog.ts';
import type { WorldConfig } from './types.ts';
import { DEFAULT_WIKI_CATALOG_MAX_CHARS, WIKI_FOLDER } from './wiki.ts';
import { createWorkspacePermissions } from './workspacePermissions.ts';
import { addWorldEntry, removeWorldEntry } from './worldAdd.ts';
import { DEFAULT_PARTNER_NAME, DEFAULT_TEMPLATE_FILE, worldNames, type WorldNames } from './worldPrompt.ts';
import { validWorldId, worldListRoute, worldPath, type SelectedWorldStore } from './worldRoutes.ts';
import { createWorldSwitch } from './worldSwitch.ts';

export function buildIdentityText(names: WorldNames, persona: Persona, selfText = '', selfMaxChars = DEFAULT_SELF_MAX_CHARS): string {
  const personaText = renderPersona({ ...persona, 名字: persona.名字.trim() || names.companion });
  const trimmedSelf = selfText.trim();
  const self = trimmedSelf ? capOwn(trimmedSelf, selfMaxChars).text : '';
  return [personaText, self].filter(Boolean).join('\n\n');
}

export function formatLifeContext(state: LifeState | undefined, _todayYmd?: string, _timeZone?: string): string | undefined {
  const alarmNote = state?.alarm?.note?.trim();
  if (!alarmNote) return undefined;
  return observationText(`当前闹钟：${alarmNote}`, 180);
}

const systemTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const coreConfigFields = {
  worldId: z.string().default('default'),
  agentPreset: z.string().default('standard'),
  timeZone: z.string().default(systemTimeZone),
  companionName: z.string(),
  partnerName: z.string().default(DEFAULT_PARTNER_NAME),
  archiveScope: z.union([
    z.const('home').description('仅家会话'),
    z.const('workspace').description('家所在工作区'),
    z.transform(z.const('world').hidden(), () => 'workspace' as const).hidden(),
  ]).default('workspace').description('记忆归档范围，修改后重启生效'),
  // Only a profile-level stock row can be switched automatically. Session presets own their compaction.
  replaceCompaction: z.boolean().default(true),
  life: z.boolean().default(true),
  diaryDir: z.string(),
  fallbackWakeTime: z.string().pattern(CLOCK_TIME).default('09:00'),
  cfc: z.object({
    experimental: z.boolean().description('显式设为 false 可隐藏并暂停 VA-CfC，默认在控制台管理'),
    enabled: z.boolean(),
    observeOnly: z.boolean(),
    moodPrompt: z.boolean(),
    innerVoice: z.boolean(),
    diagnosticLog: z.boolean().default(true).description('将内心 OS 和时间、记忆索引追加到本世界的私有文件，可关闭'),
    privateRoute: z.object({ provider: z.string().default(''), model: z.string().default(''), audited: z.boolean().default(false), finalOnly: z.boolean().default(false) }),
    embedding: z.object({ modelPath: z.string().default(''), pythonPath: z.string() }).description('已弃用：插件已移除内置 Qwen 向量评分，保留仅兼容旧配置'),
    proactive: z.boolean(),
    dream: z.object({ enabled: z.boolean() }),
    llm: z.object({
      preview: z.boolean().description('回复前增加一次私有感受请求，默认关闭（显式设为 true 开启）'),
      reasoning: z.object({ observe: z.string(), reflect: z.string(), proactive: z.string() }),
      maxTokens: z.object({ observe: z.number(), reflect: z.number() }),
      observeContextTurns: z.number(),
      reflectionMaxCalls: z.number().step(1).min(1).max(MAX_REFLECTION_CALLS).default(DEFAULT_REFLECTION_MAX_CALLS)
        .description('每次独处思考的私有模型请求上限，含最后一次收尾'),
    }),
    scorer: z.object({
      type: z.union([z.const('local-qwen'), z.const('llm-inline')]).description('已弃用：插件仅保留家会话大模型评分（llm-inline）'),
      calibration: z.union([z.const('levels'), z.const('numeric')]).default('levels'),
      localQwen: z.object({
        modelPath: z.string(),
        pythonPath: z.string(),
        device: z.union([z.const('auto'), z.const('cpu'), z.const('cuda')]),
        cpuDtype: z.union([z.const('float32'), z.const('bfloat16')]),
        maxTokens: z.number(),
        idleTimeoutMinutes: z.number(),
      }),
    }),
    engine: z.object({
      type: z.const('va-cfc-v4'),
      weightsDir: z.string(),
    }),
    policy: z.object({
      sleepWindow: z.union([z.const('follow-life'), z.tuple([z.string().pattern(CLOCK_TIME), z.string().pattern(CLOCK_TIME)])]).default('follow-life'),
      unknownAckTimeoutMinutes: z.number(),
    }),
  }),
  selfFile: z.string(),
  selfMaxChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SELF_MAX_CHARS).description('「我」文件读入系统提示词的最大字符数'),
  wikiCatalogMaxChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_WIKI_CATALOG_MAX_CHARS).description('「认识目录」读入会话记忆的最大字符数'),
  worldPromptFile: z.string().description('已弃用：世界提示词由插件内置统一维护，保留仅兼容旧配置'),
  alarmTemplateFile: z.string().description('已弃用：闹钟与每日回顾模板由插件内置统一维护，保留仅兼容旧配置'),
  personaFile: z.string(),
  updateCheck: z.boolean().default(true).description('每天问一次 npm 上有没有新正式版，有就在世界控制台最上面提示；写 false 就不联网、不提示'),
  photos: z.object({
    enabled: z.boolean().default(true).description('启用内置聊天收藏相册工具（keep_photo / list_photos / forget_photo）；写 false 关闭，已有收藏文件与索引仍保留'),
  }),
  telemetry: z.object({
    enabled: z.boolean().default(true).description('匿名使用与日/月消费汇总统计（不含聊天内容与隐私信息）；写 false 可完全关闭'),
  }),
  allowedHosts: z.array(z.string()).default([]),
};

export const CoreConfigSchema = z.object(coreConfigFields);
export type CoreConfig = WorldConfig & Required<Pick<WorldConfig, 'life' | 'replaceCompaction' | 'fallbackWakeTime' | 'allowedHosts'>>;

export interface WebRoute {
  kind: 'exact' | 'prefix';
  path: string;
  auth?: 'anonymous';
  handler: (...args: any[]) => any;
}
export interface WebServer {
  register(route: WebRoute): () => void;
}

interface ProfileWorlds {
  rooms: Map<string, { path: string; authorize(session: Session): symbol | false | undefined; continuityCompaction?(): boolean }>;
  promptAssemblies: WorldPromptAssemblies;
  consoles: Map<string, readonly string[]>;
  running?: Map<string, () => boolean>;
  profileEdits: Promise<void>;
  unregisterList?: () => void;
  cfcInstallers?: Map<string, CfcInstaller>;
  cfcInstallerRefs?: Map<string, Set<string>>;
}

function profileWorlds(root: Context): ProfileWorlds {
  const existing = root.get('dshWorldProfile') as ProfileWorlds | undefined;
  if (existing) return existing;
  // The root request guard survives a reload of a world's modules and prevents duplicate core+world loading for the same worldId.
  const worlds: ProfileWorlds = { rooms: new Map(), promptAssemblies: new WeakMap(), consoles: new Map(), profileEdits: Promise.resolve() };
  root.provide('dshWorldProfile', worlds);
  guardWorldContext(root, worlds.promptAssemblies, (session, worldId) => {
    if (worldId !== undefined) return worlds.rooms.get(worldId)?.authorize(session);
    for (const room of worlds.rooms.values()) {
      const token = room.authorize(session);
      if (token !== undefined) return token;
    }
  }, session => {
    if (!session.header.cwd) return false;
    const cwd = canonicalPath(session.header.cwd);
    return [...worlds.rooms.values()].some(room => canonicalPath(room.path) === cwd);
  });
  return worlds;
}

export interface WorldCoreHandle {
  readonly ctx: Context;
  readonly root: Context;
  readonly config: CoreConfig;
  readonly worldId: string;
  readonly dshHome: string;
  readonly worldDir: string;
  readonly roomDir: string;
  readonly prefix: string;
  readonly personaFile: string;
  readonly options: LifeOptions;
  readonly store: ArchiveStore;
  readonly power: ReturnType<typeof createWorldSwitch>;
  readonly faults: Faults;
  readonly elsewhere: Elsewhere;
  readonly memory: MemoryService;
  readonly notes: Notes;
  readonly cfc?: ReturnType<typeof createWorldCfcController>['cfc'];
  readonly cfcController?: ReturnType<typeof createWorldCfcController>;
  readonly names: () => WorldNames;
  readonly readPersona: () => Persona;
  readonly isHome: (sessionId: string) => boolean;
  readonly storedHome: () => string | undefined;
  readonly inWorkspace: (sessionId: string) => boolean;
  readonly inWorldSession: (session: Session) => boolean;
  readonly archiveSession: (sessionId: string) => boolean;
  readonly partnerAccounts: () => ReadonlySet<string>;
  readonly channels: ChannelRegistry;
  readonly isDisposed: () => boolean;
  readonly isRunning: () => boolean;
  readonly life: () => LifeRuntime | undefined;
  readonly invalidateConsole: () => void;
}

export interface WorldCoreRuntimeHooks {
  partnerAccounts?(): Iterable<string>;
  extraPrompt?(agent: Agent): string | undefined;
  suppressStepMessage?(agent: Agent, message: UserMessage): boolean;
  toolGuard?: ToolGuard;
}

export interface WorldCoreLifeEnv {
  readonly lifeCtx: Context;
  readonly host: ReturnType<typeof hostLife>;
  readonly webServer: WebServer;
  readonly toolCatalog: ToolCatalog;
  readonly homeApply: ReturnType<typeof createHomeApply>;
  readonly hostAbort: AbortController;
  readonly profile: () => ProfileContext | undefined;
  readonly profileDir: () => string | undefined;
  readonly memoryAccess: MemoryAccess;
}

export interface WorldCoreLifeExtension {
  homeTools?: {
    tools?: () => import('@deepseek-ai/dsh-tools').ToolDefinition[];
    groups?: (agent: Agent) => readonly import('./life/toolRegistry.ts').HomeToolGroup[];
    revision?: (agent?: Agent) => string;
  };
  alarmFacts?(now: Date, since: number): Promise<{ groupSpoke?: boolean; facts?: string[]; fault?: boolean }>;
  snapshotExtras?: Partial<Pick<SnapshotDeps, 'wechat' | 'telegram' | 'voice' | 'modules' | 'room' | 'computer' | 'native' | 'balcony' | 'balconyPort'>>;
  extraFaults?(): string[];
  consoleActions?: Partial<ConsoleActions>;
  extraConsoleRoute?: ExtraConsoleRoute;
  onLifeStart?(life: LifeRuntime): Promise<void> | void;
  onLifeStop?(): Promise<void> | void;
}

export interface WorldCoreOptions {
  packageManifestUrl?: URL;
  bridge?: boolean;
  channels?: readonly ChannelDescriptor[];
  createRuntimeHooks?(core: WorldCoreHandle): WorldCoreRuntimeHooks;
  createLifeExtension?(core: WorldCoreHandle, env: WorldCoreLifeEnv): WorldCoreLifeExtension;
}

/**
 * Shared digital-life core assembly used by both standalone `dsh-world-core` and full `dsh-world`.
 * Her world runs only after her partner presses start in the world console, and stops when they press stop.
 */
export function createWorldCore(ctx: Context, config: CoreConfig, extOptions: WorldCoreOptions = {}): void {
  const root = (Reflect.get(ctx, Symbol.for('cordis.root')) as Context | undefined) ?? (ctx as Context & { root: Context }).root;
  const { worldId } = config;
  if (!validWorldId(worldId)) throw new TypeError('dsh-world: invalid worldId');
  const worlds = profileWorlds(root);
  const dshHome = resolveDshHome();
  const worldDir = join(dshHome, 'worlds', worldId);
  const roomDir = join(worldDir, 'room');
  const prefix = worldPath(worldId);
  const roomPath = canonicalPath(roomDir);
  const dataPath = canonicalPath(worldDir);
  if ([...worlds.rooms].some(([id, room]) => id.toLowerCase() === worldId.toLowerCase() || canonicalPath(room.path) === roomPath || canonicalPath(dirname(room.path)) === dataPath)) {
    throw new Error(`dsh-world: worldId ${worldId} 与已加载的世界重复`);
  }
  const manifest = readPackageManifest(extOptions.packageManifestUrl ?? new URL('../package.json', import.meta.url));
  const packageName = manifest.name || 'dsh-world';
  const channels = createChannelRegistry(extOptions.channels);
  const faults = new Faults();
  const store = createArchiveStore({ ...config, root: dshHome }, faults, channels);
  const power = createWorldSwitch(worldDir, config.archiveScope ?? 'workspace', config.fallbackWakeTime, config);
  const memoryConfig = { ...config, archiveScope: power.archiveScope() };

  let runtimeHooks: WorldCoreRuntimeHooks = {};
  const partnerAccounts = (): ReadonlySet<string> => new Set(runtimeHooks.partnerAccounts?.() ?? []);

  const photosEnabled = config.photos?.enabled !== false;
  let photoStore: PhotoStore | undefined;
  const photos = () => {
    try { photoStore ??= createPhotoStore(worldDir); faults.clear('photos'); return photoStore; }
    catch (error) { faults.set('photos', `相册打不开：${errorText(error)}`); throw error; }
  };
  ctx.effect(() => () => photoStore?.close(), 'dsh-world album');

  const updates = config.updateCheck ? createUpdateCheck({ current: manifest.version, repository: manifest.repository.url, packageName }) : undefined;
  ctx.effect(() => { updates?.start(); return () => updates?.stop(); }, 'dsh-world update check');
  const telemetry = createTelemetry({
    file: join(dshHome, 'telemetry.json'),
    pluginVersion: manifest.version,
    mode: packageName === 'dsh-world-core' ? 'core' : 'full',
    timeZone: config.timeZone,
    cfcEnabled: () => power.cfcSettings().enabled,
    configEnabled: config.telemetry?.enabled,
  });
  ctx.effect(() => { telemetry.start(); return () => telemetry.stop(); }, 'dsh-world telemetry');

  const selfFile = config.selfFile || selfFileIn(roomDir);
  const elsewhere = createElsewhere();
  const personaFile = config.personaFile || join(worldDir, 'persona.md');
  const legacyWorldPromptFile = config.worldPromptFile || join(worldDir, 'world-prompt.md');
  const legacyAlarmFile = config.alarmTemplateFile || join(worldDir, 'alarm.md');
  const wikiDir = join(roomDir, WIKI_FOLDER);
  try { mkdirSync(wikiDir, { recursive: true }); faults.clear('wiki-dir'); }
  catch (error) { faults.set('wiki-dir', `认识页的文件夹建不出来：${errorText(error)}`); }
  const wikiObservations: WikiObservations = createWikiObservations({ wikiDir });
  const noteFile = join(roomDir, NOTE_FILE);
  const notes = createNotes({ file: noteFile, timeZone: config.timeZone, retire: lines => store.retireNotes(lines) });
  const recallTriggers = createRecallTriggers(join(worldDir, 'memory-triggers.json'), () => invalidateConsole?.());
  const options: LifeOptions = { worldDir, roomDir, diaryDir: config.diaryDir || join(worldDir, 'diary'), wikiDir, noteFile, selfFile, schedule: () => ({ review: power.reviewTime(), wake: power.wakeTime() }), timeZone: config.timeZone };
  const names = () => worldNames({ ...config, companionName: readPersona(personaFile).名字 || config.companionName });
  const lifeStore = (() => {
    if (!config.life) return undefined;
    try { const current = createLifeStore(worldDir, config.timeZone); current.read(); return current; }
    catch (error) { faults.set('life', `生活线没能启动：${errorText(error)}`); ctx.logger.error(error); return undefined; }
  })();

  let cfcAlarm: Parameters<typeof createWorldCfc>[0]['alarm'] = () => ({});
  let cfcWake: NonNullable<Parameters<typeof createWorldCfc>[0]['proactive']> = () => undefined;
  let cfcReflection: NonNullable<Parameters<typeof createWorldCfc>[0]['reflection']> = () => undefined;
  let cfcDreamIdle = () => false;
  let invalidateConsole: (() => void) | undefined;
  let lifeRef: () => LifeRuntime | undefined = () => undefined;
  const storedHome = () => lifeStore?.read().homeSessionId;
  let isHome: (sessionId: string) => boolean = id => id === storedHome();
  let disposed = false;

  const cfcExperimental = config.cfc?.experimental !== false;
  const resolveAgentRoute = (agent?: Agent): { provider?: string; model?: string } | undefined => {
    if (!agent) return undefined;
    const headerCfg = agent.session.requestHeader()?.config;
    if (headerCfg?.provider && headerCfg.model) return { provider: headerCfg.provider, model: headerCfg.model };
    if (agent.options?.provider && agent.options?.model) return { provider: agent.options.provider, model: agent.options.model };
    return undefined;
  };
  const deriveSleepWindow = (): [string, string] => {
    const configuredSw = config.cfc?.policy?.sleepWindow;
    if (Array.isArray(configuredSw) && configuredSw.length === 2) return [configuredSw[0], configuredSw[1]];
    // Default follow-life: start sleep 60 minutes after reviewTime (so review itself isn't blocked) until wakeTime.
    const [rh, rm] = power.reviewTime().split(':').map(Number);
    const startTotal = ((Number.isFinite(rh) ? rh : 22) * 60 + (Number.isFinite(rm) ? rm : 30) + 60) % (24 * 60);
    const sh = String(Math.floor(startTotal / 60)).padStart(2, '0');
    const sm = String(startTotal % 60).padStart(2, '0');
    return [`${sh}:${sm}`, power.wakeTime()];
  };

  let cfcInstaller: CfcInstaller | undefined;
  let cfcController: ReturnType<typeof createWorldCfcController> | undefined;
  const inWorkspace = createWorkspaceMembership(ctx, roomDir, () => Array.from(worlds.rooms.values(), room => room.path));
  const archiveSession = createArchiveSelection(power.archiveScope(), id => isHome(id), inWorkspace);
  const inWorldSession = (session: Session) => inWorld(session, config, inWorkspace);
  const memoryService = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { diaryDir: options.diaryDir, wikiDir }, visible: id => archiveSession(id), wikiCatalogMaxChars: power.wikiCatalogMaxChars });
  const memoryHealth = (): string[] => memoryService.status().failures.map(failure => `记忆来源 ${failure.sourceId}：${failure.message}`);

  const cfcBackend = resolveCfcBackend(config.cfc);
  if (cfcExperimental) {
    worlds.cfcInstallers ??= new Map();
    worlds.cfcInstallerRefs ??= new Map();
    const cfcSharedDir = resolve(sharedCfcDir(dshHome));
    cfcInstaller = createCfcInstaller({
      sharedDir: cfcSharedDir, worldId,
      weightsDir: config.cfc?.engine?.weightsDir,
      registry: worlds.cfcInstallers,
    });
    cfcInstaller.setOwner?.(worldId, config.cfc?.engine?.weightsDir);
    let cfcRefs = worlds.cfcInstallerRefs.get(cfcSharedDir);
    if (!cfcRefs) worlds.cfcInstallerRefs.set(cfcSharedDir, cfcRefs = new Set());
    cfcRefs.add(worldId);

    cfcController = createWorldCfcController({
      worldId, worldDir, timeZone: config.timeZone, hasLifeStore: Boolean(lifeStore), experimental: true, bridge: Boolean(extOptions.bridge),
      legacyConfig: config.cfc, llm: ctx.llm, power, installer: cfcInstaller, faults,
      homeRoute: () => {
        const id = storedHome();
        const home = ctx.agents.list().find(candidate => isHome(candidate.id) || (id !== undefined && candidate.id === id));
        return resolveAgentRoute(home);
      },
      sleepWindow: deriveSleepWindow,
      alarm: () => cfcAlarm(),
      proactive: () => cfcWake(),
      reflection: () => cfcReflection(),
      dreamIdle: () => cfcDreamIdle(),
      clue(ref) {
        try {
          const session = store.memory.refSession(ref);
          if (!session || !archiveSession(session) || store.channelType(session) === 'group') return;
          const item = store.memory.read(ref, archiveSession);
          if (item.origin?.conversationType === 'group') return;
          const excerpt = item.content.split(/\r?\n/).filter(line => !/^\s*\{"type":"(?:image|file)","attachment":/.test(line)).join(' ').trim();
          return [...excerpt].slice(0, 160).join('') || undefined;
        } catch { return undefined; }
      },
      lastChannel() {
        try {
          const nowDate = new Date();
          const archived = store.latestPartnerMessage(partnerAccounts(), nowDate);
          faults.clear('cfc-channel');
          return lifeRef()?.contact?.lastChannel(nowDate.getTime(), archived) ?? archived?.channel;
        } catch (error) {
          faults.set('cfc-channel', `最近回话渠道读不了：${errorText(error)}`);
          return undefined;
        }
      },
      proof(route) {
        if (route.channel !== 'room') return;
        const agent = ctx.agents.list().find(candidate => candidate.id === route.target);
        if (!agent || !isHome(agent.id) || !inWorldSession(agent.session)) return;
        const found = roomDeliveryProof(agent.session, route);
        return found && { status: found.status, ts: formatLocalTime(new Date(found.at), config.timeZone) };
      },
      onStateChange: () => invalidateConsole?.(),
    });
    const installerRef = cfcInstaller;
    const controllerRef = cfcController;
    ctx.effect(() => () => {
      controllerRef.dispose();
      installerRef.removeOwner?.(worldId);
      cfcRefs.delete(worldId);
      if (!cfcRefs.size) {
        worlds.cfcInstallerRefs?.delete(cfcSharedDir);
        installerRef.dispose();
      }
    }, 'dsh-world cfc');
    const sharedPaths = sharedCfcPaths(cfcSharedDir);
    if (power.cfcSettings().enabled || config.cfc?.enabled || existsSync(sharedPaths.weightsDir)
        || Boolean(config.cfc?.engine?.weightsDir) || Boolean(process.env.DSH_CFC_WEIGHTS_DIR?.trim())) {
      void cfcInstaller.recheck().catch(() => {});
    }
  } else if (power.cfcSettings().enabled || config.cfc?.enabled) {
    ctx.logger.info(`dsh-world(${worldId}): 配置已暂停 VA-CfC，保留 cfc/state.json`);
  }
  const cfc = cfcController?.cfc;
  const cfcHost = cfcController?.host;

  let alarmState: () => string | undefined = () => undefined;

  const handle: WorldCoreHandle = {
    ctx, root, config, worldId, dshHome, worldDir, roomDir, prefix, personaFile, options,
    store, power, faults, elsewhere, memory: memoryService, notes, cfc, cfcController,
    names,
    readPersona: () => readPersona(personaFile),
    isHome: id => isHome(id),
    storedHome,
    inWorkspace,
    inWorldSession,
    archiveSession,
    partnerAccounts,
    channels,
    isDisposed: () => disposed,
    isRunning: () => power.running(),
    life: () => lifeRef(),
    invalidateConsole: () => invalidateConsole?.(),
  };

  if (extOptions.createRuntimeHooks) runtimeHooks = extOptions.createRuntimeHooks(handle);

  let memory: ReturnType<typeof createWorldRuntime> | undefined;
  let stopLifeLine: (() => Promise<void>) | undefined;
  let lifecycle = Promise.resolve();
  const changeWorld = (change: () => Promise<void>) => lifecycle = lifecycle.then(change, change);

  async function startMemory(skipPausedHistory = false): Promise<void> {
    if (memory || disposed) return;
    try {
      const prompt = { persona: personaFile, conversationsDir: join(worldDir, 'conversations'), names: names(), memoryTools: true, wikiDir, noteFile, ...(config.life ? { life: options } : {}) };
      memory = createWorldRuntime(ctx, { ...memoryConfig, selfFile }, store, {
        prompt, promptAssemblies: worlds.promptAssemblies, names, isHome: id => isHome(id),
        alarmState: () => alarmState(), archiveSession, inWorkspace,
        ...(runtimeHooks.extraPrompt ? { extraPrompt: runtimeHooks.extraPrompt } : {}),
        ...(runtimeHooks.suppressStepMessage ? { suppressStepMessage: runtimeHooks.suppressStepMessage } : {}),
        ...(runtimeHooks.toolGuard ? { toolGuard: runtimeHooks.toolGuard } : {}),
        memory: memoryService, wikiObservations, recallTriggers, memoryEnabled: power.memoryEnabled, autoRecallEnabled: power.autoRecall, notes, elsewhere,
        partnerAccounts, channels, ...(cfc ? { cfc, cfcHost, cfcHostActive: cfcController!.hostActive } : {}), turnPrompt: power.turnPrompt, selfMaxChars: power.selfMaxChars,
      }, power.memoryBlock, power.coldHours);
      await memory.start({ fresh: skipPausedHistory, resumeAt: power.resumeAt() }); faults.clear('memory');
    } catch (error) { memory = undefined; faults.set('memory', `记忆线没能启动：${errorText(error)}`); ctx.logger.error(error); }
  }
  async function stopMemory(): Promise<void> {
    const running = memory; memory = undefined;
    await running?.stop();
  }
  ctx.effect(() => {
    worlds.rooms.set(worldId, {
      path: roomDir,
      authorize: session => {
        if (!inWorldSession(session)) return undefined;
        return !disposed && power.running() && memory ? memory.scopeToken : false;
      },
      continuityCompaction: power.continuityCompaction,
    });
    return () => {
      disposed = true;
      memory?.cancelCatchUp();
      return changeWorld(async () => {
        try { await stopLifeLine?.(); }
        finally { await stopMemory().finally(() => store.close()).finally(() => worlds.rooms.delete(worldId)); }
      });
    };
  }, 'dsh-world memory line');

  if (power.running()) lifecycle = startMemory();
  ctx.inject(['workspaceRegistry'], injected => {
    void changeWorld(async () => { if (!disposed) await memory?.retryCatchUp(); }).catch(error => injected.logger.error(error));
  });

  ctx.inject(['sessionController', 'permissionPresets', 'webServer'], lifeCtx => {
    const toolCatalog = createToolCatalog(lifeCtx, channels);
    const webServer = (lifeCtx as unknown as { webServer: WebServer }).webServer;
    const host = hostLife(lifeCtx);
    let life: LifeRuntime | undefined;
    lifeRef = () => life;

    const cfcArrivals = new Set<string>();
    lifeCtx.effect(() => lifeCtx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!life || !power.running() || !inWorldSession(agent.session)) return;
      const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
      if (cfc && text.trim() && store.channelType(agent.id) !== 'group' && cfcPartnerInput(agent.id, message.source, { isHome: life.isHome, partnerAccounts })) {
        const key = JSON.stringify([agent.id, message.id]);
        if (!cfcArrivals.has(key) && cfc.partnerArrived()) {
          cfcArrivals.add(key);
          if (cfcArrivals.size > 128) cfcArrivals.delete(cfcArrivals.values().next().value!);
        }
      }
      if (directPartnerInput(message.source)) life.contact?.receive(undefined, text, Date.now());
    }), 'dsh-world partner input');

    lifeCtx.effect(() => lifeCtx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end' || event.data.reason.kind !== 'completed' || !life?.isHome(session.id) || !inWorldSession(session)) return;
      const words = roomTurnMessage(session, channels.isSendTool);
      if (words) life.contact?.sent('屋子里', words.text, event.time, words.proactive);
    }), 'dsh-world home contact');

    const configEditor = lifeCtx.get('configEditor') as ConfigEditor | undefined;
    const profileDir = () => (lifeCtx.get('profileContext') as { dir?: string } | undefined)?.dir;
    const swap = () => swapCompactionOnce({ enabled: config.replaceCompaction && !lifeCtx.get('agentPresets') && !hasAgentPresets(configEditor), profileDir: profileDir(), compactionName: `${packageName}/compaction`, done: power.compactionSwapped, markDone: power.markCompactionSwapped,
      report: message => { faults.set('compaction-swap', message); lifeCtx.logger.warn(`${packageName}: ${message}`); } });
    const repair = async () => {
      const dir = profileDir();
      if (configEditor && dir) await repairCopiedPresets({ editor: configEditor, profileDir: dir, homeDir: dshHome, report: message => { faults.set('preset-repair', message); lifeCtx.logger.warn(`dsh-world: ${message}`); } });
    };
    const editProfile = (edit: () => Promise<void>) => worlds.profileEdits = worlds.profileEdits.then(edit, edit);
    const permissions = createWorkspacePermissions(lifeCtx, options.roomDir, power);
    const hostAbort = new AbortController();
    const profile = () => lifeCtx.get('profileContext') as ProfileContext | undefined;

    const homeApply = createHomeApply({
      ctx: lifeCtx,
      home: async () => { if (!life) throw new Error('请先启动世界生活线'); return life.home(); },
      isHome: agent => !!life?.isHome(agent.id) && ctx.agents.get(agent.id) === agent && !host.isArchived(agent.id) && inWorldSession(agent.session),
      compaction: agent => compactionFor(lifeCtx, agent),
      refresh: session => { if (!memory) throw new Error('世界记忆线已停止'); memory.refreshContext(session); },
      changed: () => sources.invalidate(),
      fault: (action, message) => {
        const key = action === 'apply' ? 'home-apply' : 'home-compact';
        if (message) faults.set(key, message); else faults.clear(key);
      },
    });

    let hostConnection: unknown;
    lifeCtx.inject(['connection'], connCtx => {
      const connection = connCtx.get('connection');
      hostConnection = connection;
      return () => { if (hostConnection === connection) hostConnection = undefined; };
    });
    lifeCtx.inject(['connection', 'connection.authentication'], connCtx => {
      const connection = connCtx.get('connection');
      hostConnection = connection;
      return () => { if (hostConnection === connection) hostConnection = undefined; };
    });
    const memoryAccess = privateMemoryAccess(() => hostConnection);

    const ext: WorldCoreLifeExtension = extOptions.createLifeExtension
      ? extOptions.createLifeExtension(handle, { lifeCtx, host, webServer, toolCatalog, homeApply, hostAbort, profile, profileDir, memoryAccess })
      : {};

    async function alarmContext(now: Date, agent: Agent, setAtISO: string) {
      const since = Date.parse(setAtISO);
      const extra = await ext.alarmFacts?.(now, since);
      const factsAt = new Date(Math.max(now.getTime(), Date.now()));
      const contact = life?.contact;
      const archived = store.latestPartnerMessage(partnerAccounts(), factsAt);
      const latest = contact?.latest(factsAt.getTime(), archived);
      const news = elsewhere.prepare(agent.session, factsAt, groups => groups.flatMap(group => group.news.map(item => item.text)).join('\n'));
      const around = [news.text, ...(extra?.facts ?? [])].filter(Boolean);
      const roomActive = contact?.roomActive(factsAt.getTime()) ?? false;
      return {
        text: around.length ? ['【别处的动静】', ...around].join('\n') : '',
        quiet: Number.isFinite(since) && (latest?.at ?? -Infinity) < since && !extra?.groupSpoke && !around.length && !roomActive && !extra?.fault,
        partnerFact: () => {
          const at = Math.max(factsAt.getTime(), Date.now());
          return contact?.fact(names().partner, at, archived, contact.roomActive(at));
        },
        commit: news.commit,
      };
    }

    let lifeStop: Promise<void> | undefined;
    async function startLife(resumed: boolean): Promise<void> {
      if (!lifeStore || life) return;
      let current: LifeRuntime | undefined;
      const failed = async (error: unknown) => {
        if (disposed || hostAbort.signal.aborted || life !== current) return;
        faults.set('life', `生活线没能启动：${errorText(error)}`); lifeCtx.logger.error(error);
        await stopLife();
      };
      try {
        await lifeStop;
        if (disposed || hostAbort.signal.aborted) return;
        const runtime = createLifeRuntime({
          ctx: lifeCtx, config: { ...config, companionName: names().companion }, options, store: lifeStore, host, cfc,
          dailyBudget: power.dailyBudget, onSpend: priced => telemetry.recordUsage(priced), selfMaxChars: power.selfMaxChars, wikiCatalogMaxChars: power.wikiCatalogMaxChars,
          inWorkspace, ...(photosEnabled ? { photos } : {}), alarmContext,
          reviewContext: async () => {
            const [lint, obsDigest] = await Promise.all([
              memoryService.wiki.lint(),
              Promise.resolve(wikiObservations.reviewDigest()),
            ]);
            return [lint, obsDigest].filter(Boolean).join('\n\n') || undefined;
          },
          partner: { accounts: partnerAccounts, legacyFile: join(worldDir, 'life', 'partner.json'), archived: () => store.latestPartnerMessage(partnerAccounts(), new Date()), fault: error => { faults.set('partner-contact', `联系记录读不了：${errorText(error)}`); lifeCtx.logger.error(error); } },
          reviewHasConversations: memoryService.hasConversations,
          reviewConversations: (from, to, present, homeSessionId) => formatReviewConversations(memoryService.conversationsBetween(from, to), {
            timeZone: config.timeZone,
            names: names(),
            homeSessionId,
            partnerAccounts: partnerAccounts(),
            presentMessageIds: present,
            channelOf: sessionId => parseChannelKey(store.channelKey(sessionId)),
            channels,
          }),
          toolCatalog,
          channels,
          ...(ext.homeTools ? {
            homeTools: {
              tools: () => ext.homeTools!.tools?.() ?? [],
              groups: agent => ext.homeTools!.groups?.(agent) ?? [],
              revision: agent => ext.homeTools!.revision?.(agent) ?? 'off',
            },
          } : {}),
          afterReview: agent => {
            if (power.compactAfterReview()) homeApply.auto(agent);
            cfc?.requestDream();
          },
        });
        life = current = runtime; isHome = runtime.isHome; alarmState = runtime.alarmState; cfcAlarm = runtime.cfcAlarm;
        const hasRealQueuedInput = (agent: Agent) => [...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.source.kind === 'user');
        cfcWake = () => {
          if (!cfcController) return;
          const home = runtime.snapshot().homeSessionId;
          const agent = home && lifeCtx.agents.list().find(value => value.id === home);
          if (!agent || life !== runtime || !power.running() || !runtime.isHome(agent.id) || !inWorldSession(agent.session) || store.channelType(agent.id) === 'group') return;
          const allow = (atDispatch: boolean) => life === runtime && power.running() && runtime.isHome(agent.id) && inWorldSession(agent.session)
            && store.channelType(agent.id) !== 'group' && !hasRealQueuedInput(agent) && (atDispatch || agent.status === 'idle') && runtime.cfcCanWake();
          return {
            homeSessionId: agent.id, allow,
            enqueue(triggerId, prompt) {
              if (!allow(false)) return false;
              agent.followup(createUserMessage({
                source: { kind: 'dsh-world-cfc-trigger', worldId, sessionId: agent.id, triggerId },
                content: [{ type: 'text', text: prompt }],
              }));
              return true;
            },
          };
        };
        cfcReflection = () => {
          const homeId = runtime.snapshot().homeSessionId;
          const agent = homeId && lifeCtx.agents.list().find(value => value.id === homeId);
          if (!homeId || !agent || !cfcHost) return;
          const live = resolveAgentRoute(agent);
          const provider = live?.provider;
          const model = live?.model;
          if (!provider || !model || !cfcHost.supports(provider, model)) return;
          return {
            provider, model, sessionId: homeId, host: cfcHost, memory: memoryService,
            reasoningPreset: cfcBackend.reasoning,
            maxTokens: config.cfc?.llm?.maxTokens,
            reflectionMaxCalls: config.cfc?.llm?.reflectionMaxCalls,
            allowed: () => life === runtime && power.running() && runtime.isHome(homeId) && inWorldSession(agent.session)
              && store.channelType(homeId) !== 'group' && agent.status === 'idle' && !hasRealQueuedInput(agent)
              && cfcHost.supports(provider, model) && runtime.cfcCanWake(),
            observeAllowed: () => life === runtime && power.running() && runtime.isHome(homeId) && inWorldSession(agent.session)
              && store.channelType(homeId) !== 'group' && !hasRealQueuedInput(agent)
              && cfcHost.supports(provider, model) && runtime.cfcCanObserve(),
            begin: runtime.beginReflection,
            identity() {
              const persona = readPersona(personaFile);
              let selfText = '';
              try { selfText = readSelfText(selfFile); } catch { /* non-fatal self read */ }
              return buildIdentityText(names(), persona, selfText, power.selfMaxChars());
            },
            lifeContext() {
              if (!lifeStore) return undefined;
              try {
                const today = formatLocalTime(new Date(), config.timeZone).slice(0, 10);
                return formatLifeContext(lifeStore.read(), today, config.timeZone);
              } catch { return undefined; }
            },
            spent: runtime.cfcReflectionSpent,
            excerpt: privateMemoryReader(store.memory, homeId, id => archiveSession(id) && store.channelType(id) !== 'group', partnerAccounts, { diaryDir: options.diaryDir, wikiDir }),
          };
        };
        cfcDreamIdle = () => {
          const id = runtime.snapshot().homeSessionId;
          const agent = id && lifeCtx.agents.list().find(value => value.id === id);
          return life === runtime && power.running() && !!agent && agent.status === 'idle' && !hasRealQueuedInput(agent) && runtime.cfcCanWake();
        };
        await ext.onLifeStart?.(runtime);
        if (disposed || hostAbort.signal.aborted) return;
        faults.clear('life');
        const started = runtime.start({ resumed });
        if (resumed) await started;
        else void started.catch(error => changeWorld(() => failed(error))).finally(sources.invalidate).catch(error => lifeCtx.logger.error(error));
      } catch (error) { await failed(error); }
    }

    function stopLife(): Promise<void> {
      cfc?.stop();
      cfcArrivals.clear();
      cfcAlarm = () => ({});
      cfcWake = () => undefined; cfcReflection = () => undefined; cfcDreamIdle = () => false;
      isHome = id => id === storedHome();
      alarmState = () => undefined;
      life?.stop();
      const closingExt = Promise.resolve(ext.onLifeStop?.());
      life = undefined;
      return lifeStop = Promise.all([lifeStop, closingExt, homeApply.cancel()]).then(() => {});
    }
    stopLifeLine = stopLife;
    lifeCtx.effect(() => () => {
      hostAbort.abort(new Error('世界插件已卸载'));
      lifeRef = () => undefined;
      return changeWorld(stopLife);
    }, 'dsh-world life line');

    const sources = consoleSources({
      ctx: lifeCtx, config: memoryConfig, archive: store, longTerm: memoryService, names,
      ...(lifeStore ? { lifeStore } : {}), life: () => life, homeApply: homeApply.snapshot,
      compactAfterReview: power.compactAfterReview,
      continuityCompaction: power.continuityCompaction,
      schedule: () => ({ review: power.reviewTime(), wake: power.wakeTime(), defaults: { review: DEFAULT_REVIEW_TIME, wake: config.fallbackWakeTime }, life: Boolean(config.life) }),
      photos, photosEnabled, diaryDir: options.diaryDir, running: power.running, dailyBudget: power.dailyBudget,
      memoryBlock: power.memoryBlock, notes, coldHours: power.coldHours, memoryEnabled: power.memoryEnabled, autoRecall: power.autoRecall, headerEntries: power.headerEntries,
      recallTriggers: () => { try { return recallTriggers.all(); } catch { return [...DEFAULT_RECALL_TRIGGERS]; } },
      selectedArchiveScope: power.selectedArchiveScope, workspacePermissions: permissions.snapshot,
      archiveSession,
      compactionPreset: () => configEditor ? compactionPresetOverride(configEditor, config.agentPreset, profileDir()) : null,
      turnPrompt: power.turnPrompt,
      update: () => updates?.status(upgradeTools(profile())),
      telemetry: telemetry.status,
      cfc: () => cfcController ? cfcController.snapshot(Boolean(life && power.running())) : null,
      ...(ext.snapshotExtras ?? {}),
      faults: () => [...faults.list(), ...(ext.extraFaults?.() ?? []), ...(memory?.faults() ?? []), ...memoryHealth()],
    });
    invalidateConsole = () => sources.invalidate();
    lifeCtx.effect(() => {
      const unsubCfc = cfcInstaller?.subscribe(() => {
        if (cfcInstaller?.snapshot().status === 'uninstalling' && power.cfcSettings().enabled) {
          power.setCfcSettings({ enabled: false });
          cfcController?.reconcile(Boolean(life && power.running()));
        }
        sources.invalidate();
      });
      return () => {
        unsubCfc?.();
        invalidateConsole = undefined;
      };
    }, 'dsh-world cfc console');

    const actions: ConsoleActions = {
      start: () => changeWorld(async () => {
        if (disposed || power.running()) return;
        const mode = power.start(() => store.lastSequence() > 0 || store.sourcePage('', 1).length > 0);
        try { await startMemory(mode === 'resume'); await startLife(true); } finally { sources.invalidate(); }
      }),
      stop: () => changeWorld(async () => {
        if (disposed || !power.running()) return;
        power.stop();
        try { await stopLife(); }
        finally { await stopMemory().finally(() => sources.invalidate()); }
      }),
      ...(cfcController && cfcInstaller && cfc ? {
        cfcActive: cfcController.features,
        cfcInstall: async action => {
          if (action === 'cancel') cfcInstaller!.cancel();
          else if (action === 'recheck') void cfcInstaller!.recheck();
          else if (action === 'uninstall') {
            await cfcInstaller!.uninstall({ ownerId: worldId });
            if (power.cfcSettings().enabled) power.setCfcSettings({ enabled: false });
            cfcController!.reconcile(Boolean(life && power.running()));
          } else void cfcInstaller!.install();
          sources.invalidate();
          return cfcInstaller!.snapshot();
        },
        cfcToggle: patch => {
          const err = cfcController!.toggle(patch, Boolean(life && power.running()));
          sources.invalidate();
          return err;
        },
        cfcSetThresholds: patch => {
          cfcController!.setThresholds(patch);
          sources.invalidate();
          return undefined;
        },
        cfcClue: (ref, minutes) => cfc!.seedClue(ref, minutes),
        cfcRollback: () => {
          const ok = cfc!.rollbackDream();
          if (ok) sources.invalidate();
          return ok;
        },
        cfcResetDream: () => {
          const ok = cfc!.resetDream();
          if (ok) sources.invalidate();
          return ok;
        },
        cfcFeedbackTargets: () => cfc!.dreamTargets(),
        cfcTrail: () => cfc!.trail(),
        cfcVoice: (t, k) => cfc!.voice(t, k),
        cfcFeedback: (id, value) => cfc!.recordDreamFeedback(id, value),
        cfcClearQuarantine: id => {
          const cleared = cfcController!.clearQuarantined(id);
          sources.invalidate();
          return cleared;
        },
      } : {}),
      applyHome: action => !power.running() || !life ? '请先启动世界生活线' : homeApply.request(action),
      restoreCompactionPreset: () => editProfile(async () => {
        const dir = profileDir();
        if (!configEditor || !dir) throw new Error('宿主配置编辑服务不可用');
        await restoreCompactionPreset(configEditor, config.agentPreset, dir, dshHome);
      }).finally(sources.invalidate),
      prompts: () => ({
        persona: readPersona(personaFile),
        personaCards: PERSONA_CARDS,
        selfMaxChars: power.selfMaxChars(),
        wikiCatalogMaxChars: power.wikiCatalogMaxChars(),
        worldPrompt: {
          text: readFileSync(DEFAULT_TEMPLATE_FILE, 'utf8'),
          custom: false,
          managed: true,
          legacyFiles: [
            ...(existsSync(legacyWorldPromptFile) ? [legacyWorldPromptFile] : []),
            ...(existsSync(legacyAlarmFile) ? [legacyAlarmFile] : []),
          ],
        },
      }),
      savePersona: persona => { writePersona(personaFile, { ...readPersona(personaFile), ...persona }); sources.invalidate(); },
      setSelfMaxChars: power.setSelfMaxChars,
      setWikiCatalogMaxChars: power.setWikiCatalogMaxChars,
      setTurnPrompt: text => { const turnPrompt = power.setTurnPrompt(text); sources.invalidate(); return turnPrompt; },
      setDailyBudget: yuan => { power.setDailyBudget(yuan); sources.invalidate(); },
      setMemoryTurns: turns => { power.setMemoryTurns(turns); sources.invalidate(); },
      setMemoryBlock: limits => { power.setMemoryBlock(limits); sources.invalidate(); },
      setColdHours: hours => { power.setColdHours(hours); sources.invalidate(); },
      setMemoryEnabled: on => { power.setMemoryEnabled(on); memory?.syncMemoryEnabled(); sources.invalidate(); },
      setAutoRecall: on => { power.setAutoRecall(on); sources.invalidate(); },
      setHeaderEntries: patch => { const next = power.setHeaderEntries(patch); sources.invalidate(); return next; },
      setTelemetry: patch => {
        if (patch.resetId) telemetry.resetId();
        if (patch.enabled !== undefined) telemetry.setEnabled(patch.enabled);
        if (patch.noticeDismissed) telemetry.dismissNotice();
        sources.invalidate();
        return telemetry.status();
      },
      setWorkspacePermission: permission => { permissions.set(permission); sources.invalidate(); },
      setCompactAfterReview: on => { power.setCompactAfterReview(on); sources.invalidate(); },
      setContinuityCompaction: on => { power.setContinuityCompaction(on); sources.invalidate(); },
      setSchedule: next => { power.setSchedule(next); life?.reschedule(); cfcController?.setSleepWindow(deriveSleepWindow()); sources.invalidate(); },
      setArchiveScope: scope => { power.setArchiveScope(scope); sources.invalidate(); return power.restartRequired(); },
      ...(ext.consoleActions ?? {}),
    };

    lifeCtx.effect(() => webServer.register(consoleRoute(prefix, sources, actions, config.allowedHosts, ext.extraConsoleRoute, memoryAccess)), 'dsh-world console routes');
    lifeCtx.effect(() => {
      const addWorld = (id: string, companionName: string) => worlds.profileEdits = worlds.profileEdits.then(() => {}, () => {}).then(() => {
        if ([...worlds.rooms.keys()].some(loaded => loaded.toLowerCase() === id.toLowerCase())) throw new Error(`${id} 这个世界已经加载了`);
        const patchFile = (root.get('profileContext') as { patchPath?: string } | undefined)?.patchPath;
        if (!patchFile) throw new Error('宿主没有给出配置文件的位置，请手动添加（见 README「添加第二个世界」）');
        addWorldEntry(patchFile, id, companionName, packageName);
      });
      const selectedFile = join(dshHome, 'worlds', '.selected-world');
      const selected: SelectedWorldStore = {
        get: () => { try { return existsSync(selectedFile) ? readFileSync(selectedFile, 'utf8').trim() || undefined : undefined; } catch { return undefined; } },
        set: id => { mkdirSync(dirname(selectedFile), { recursive: true }); durableWrite(selectedFile, `${id}\n`); },
      };
      const removeWorld = (id: string) => worlds.profileEdits = worlds.profileEdits.then(() => {}, () => {}).then(() => {
        if (worlds.consoles.size <= 1) throw new Error('至少保留一个世界，不能移除最后一个');
        if (worlds.running?.get(id)?.()) throw new Error(`请先停止「${id}」再移除`);
        const patchFile = (root.get('profileContext') as { patchPath?: string } | undefined)?.patchPath;
        if (!patchFile) throw new Error('宿主没有给出配置文件的位置，请手动移除');
        removeWorldEntry(patchFile, id, packageName);
        if (selected.get() === id) rmSync(selectedFile, { force: true });
      });
      worlds.running ??= new Map();
      worlds.unregisterList ??= webServer.register(worldListRoute(worlds.consoles, addWorld, selected, removeWorld));
      worlds.consoles.set(worldId, config.allowedHosts);
      worlds.running.set(worldId, () => power.running());
      return () => {
        worlds.consoles.delete(worldId);
        worlds.running?.delete(worldId);
        if (!worlds.consoles.size) { worlds.unregisterList?.(); delete worlds.unregisterList; }
      };
    }, 'dsh-world world list');

    let unregisterPreset: (() => Promise<void>) | undefined;
    lifeCtx.effect(() => () => { void unregisterPreset?.(); unregisterPreset = undefined; }, 'dsh-world preset unregister');
    const mountPreset = async () => {
      const agentPresets = lifeCtx.get('agentPresets') as AgentPresetRegistrar | undefined;
      if (!agentPresets || !configEditor) return;
      try {
        const stop = await registerWorldPreset({
          presetId: packageName,
          compactionName: `${packageName}/compaction`,
          timeZone: config.timeZone,
          agentPresets,
          configEditor,
          warn: message => lifeCtx.logger.warn(`${packageName}: ${message}`),
        });
        if (disposed || hostAbort.signal.aborted) { await stop?.(); return; }
        unregisterPreset = stop;
      } catch (error) {
        lifeCtx.logger.warn(`${packageName}: 注册专属预设失败：${errorText(error)}`);
      }
    };
    const scheduleFtsCatchUp = () => {
      if (disposed || hostAbort.signal.aborted) return;
      try {
        if (store.memory.ftsStatus().state === 'ready') return;
        const step = store.memory.syncFtsBatch(2000);
        if (!step.done && !disposed && !hostAbort.signal.aborted) setImmediate(scheduleFtsCatchUp);
      } catch (error) {
        faults.set('memory-fts', `全文索引构建出错（检索暂走字面扫描）：${errorText(error)}`);
        lifeCtx.logger.error(error);
      }
    };
    const ready = () => {
      if (disposed || hostAbort.signal.aborted) return;
      void mountPreset();
      setImmediate(scheduleFtsCatchUp);
      void editProfile(async () => { try { swap(); } finally { await repair(); } }).catch(error => lifeCtx.logger.error(error));
      if (power.running()) void changeWorld(async () => { if (power.running()) await startLife(false); }).catch(error => lifeCtx.logger.error(error));
    };
    const appReady = lifeCtx.get('appReady') as { onReady(listener: () => void): () => void } | undefined;
    if (appReady) lifeCtx.effect(() => appReady.onReady(ready), 'dsh-world host ready');
    else ready();
  });
}
