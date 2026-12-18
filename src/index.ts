import { roomDeliveryProof } from './cfc/roomProof.ts';
import type { createWorldCfc } from './cfc/world.ts';
import { formatLocalTime } from './timeContext.ts';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { cfcPartnerInput } from './cfc/partnerInput.ts';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// DSH's HMR reconciles the profile once at every start and drops, as failed imports, the profile modules whose import
// has not finished (dsh-hmr `reconcileProfile`). The QQ module is imported later and is the only way to `ws`, a CommonJS
// package: dropped halfway, Node fails it with ERR_INTERNAL_ASSERTION and QQ switched on at boot never starts. Loaded
// with the plugin, `ws` is complete before that reconciliation runs.
import 'ws';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SessionId, type Session } from '@deepseek-ai/dsh-session';
import z from '@deepseek-ai/schemastery';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { createBridge, type Bridge } from './ecosystem/bridge/bridge.ts';
import { createAnManager } from './ecosystem/an/managed.ts';
import { createBalcony, type Balcony } from './ecosystem/bridge/balcony.ts';
import { writePrivateJsonState } from './ecosystem/shared/privateJson.ts';
import { bridgeRoute, compactRoute } from './ecosystem/bridge/route.ts';
import { consoleRoute, type ConsoleActions } from './console/routes.ts';
import { installedRoom, ROOM_PACKAGE, roomRoute, roomStatus } from './console/room.ts';
import { createMemoryStarmap } from './console/memoryStarmap.ts';
import { privateMemoryAccess } from './console/memoryAccess.ts';
import { createCottageModule, loadLayout, type CottageModule } from './cottage/index.ts';
import { consoleSources } from './console/snapshot.ts';
import { compactionFor, createHomeApply } from './console/homeApply.ts';
import { errorText, Faults } from './faults.ts';
import { compactionPresetOverride, hasAgentPresets, repairCopiedPresets, restoreCompactionPreset, swapCompactionOnce, type ConfigEditor } from './compactionSwap.ts';
import { hostLife } from './life/host.ts';
import { createLifeStore, durableWrite } from './life/lifeStore.ts';
import { directPartnerInput, roomTurnMessage } from './life/partner.ts';
import { createLifeRuntime, type LifeRuntime } from './life/runtime.ts';
import { formatReviewConversations, parseChannelKey } from './life/reviewConversations.ts';
import type { LifeOptions } from './life/types.ts';
import { createOutlet } from './ecosystem/shared/outlets.ts';
import { readPersona, writePersona } from './persona.ts';
import { createComputerModule, foregroundSupported, moduleLimits, type ComputerModule } from './ecosystem/computer/index.ts';
import { createOfficialCua, cuaToolRefusal, type OfficialCuaState } from './ecosystem/computer/cua.ts';
import { inboxUnavailable, startInbox } from './ecosystem/inbox/index.ts';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import { DEFAULT_WIKI_CATALOG_MAX_CHARS, WIKI_FOLDER } from './wiki.ts';
import { createNotes, NOTE_FILE } from './notes.ts';
import { createElsewhere } from './elsewhere.ts';
import type { QqNativeModule } from './ecosystem/qq-native/index.ts';
import { usesQqHome } from './ecosystem/qq-native/routing.ts';
import { qqRoute } from './ecosystem/qq/route.ts';
import { createMemory } from './memory.ts';
import { createRecallTriggers } from './memoryRecall.ts';
import { privateMemoryReader } from './cfc/reflection.ts';
import { createWorldRuntime, guardWorldContext } from './runtime.ts';
import { createToolCatalog } from './toolCatalog.ts';
import { createSenses, createCfcInstaller, createWorldCfcController, type CfcInstaller } from './senses/index.ts';
import { sharedCfcDir, sharedCfcPaths } from './senses/cfc/env.ts';
import type { WorldPromptAssemblies } from './promptSection.ts';
import { createArchiveStore } from './store.ts';
import type { WorldConfig } from './types.ts';
import { DEFAULT_PARTNER_NAME, DEFAULT_TEMPLATE_FILE, roomTitle, worldNames } from './worldPrompt.ts';
import { DEFAULT_SELF_MAX_CHARS, selfFileIn } from './self.ts';
import { createWorldSwitch, validBalconyPort } from './worldSwitch.ts';
import { CLOCK_TIME, DEFAULT_REVIEW_TIME } from './life/alarm.ts';
import { createWechatModule, type WechatModule } from './ecosystem/wechat/index.ts';
import { createWechatRecorder } from './ecosystem/wechat/archive.ts';
import { createAdapterSupervisor, type AdapterSupervisor } from './ecosystem/wechat/supervisor.ts';
import { createChannelSessions } from './ecosystem/shared/sessions.ts';
import { canonicalPath, createArchiveSelection, createWorkspaceMembership } from './archiveSelection.ts';
import { inWorld } from './sourceArchive.ts';
import { addWorldEntry } from './worldAdd.ts';
import { validWorldId, worldListRoute, worldPath, type SelectedWorldStore } from './worldRoutes.ts';
import { createWorkspacePermissions } from './workspacePermissions.ts';
import { createPhotoStore, type PhotoStore } from './life/photos.ts';
import { createPackageInstaller, ownPackage, type ProfileContext } from './packageInstall.ts';
import { createUpdateCheck, upgradeTools } from './console/updates.ts';

export { createWorldRuntime } from './runtime.ts';
export type { WorldConfig, ConversationRecord, ConversationTurn, ArchiveCursor } from './types.ts';
export const name = 'dsh-world';
export const inject = ['agents', 'sessions', 'sessionPersistence', 'llm'];
/** What `apply` receives: the schema below fills these defaults. */
export type Config = WorldConfig & Required<Pick<WorldConfig, 'life' | 'replaceCompaction' | 'fallbackWakeTime' | 'outlets' | 'bridge' | 'allowedHosts'>>;
// The installed default uses the standard preset, a world named default and the system time zone.
// The life line is on by default and needs the desktop host's services.
const systemTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const Config = z.object({
  worldId: z.string().default('default'), agentPreset: z.string().default('standard'), timeZone: z.string().default(systemTimeZone),
  companionName: z.string(), partnerName: z.string().default(DEFAULT_PARTNER_NAME),
  archiveScope: z.union([z.const('home').description('仅家会话'), z.const('workspace').description('家所在工作区'), z.transform(z.const('world').hidden(), () => 'workspace' as const).hidden()]).default('workspace').description('记忆归档范围，修改后重启生效'),
  // Only a profile-level stock row can be switched automatically. Session presets own their compaction.
  replaceCompaction: z.boolean().default(true),
  life: z.boolean().default(true), diaryDir: z.string(), fallbackWakeTime: z.string().pattern(CLOCK_TIME).default('09:00'),
  cfc: z.object({
    enabled: z.boolean().default(false),
    observeOnly: z.boolean().default(true),
    moodPrompt: z.boolean().default(false),
    innerVoice: z.boolean().default(false),
    privateRoute: z.object({ provider: z.string().default(''), model: z.string().default(''), audited: z.boolean().default(false), finalOnly: z.boolean().default(false) }),
    embedding: z.object({ modelPath: z.string().default(''), pythonPath: z.string() }),
    proactive: z.boolean().default(false),
    proactiveChannel: z.union([z.const('room'), z.const('qq'), z.const('wechat')]).default('room'),
    dream: z.object({ enabled: z.boolean().default(false) }),
  }),
  selfFile: z.string(),
  selfMaxChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SELF_MAX_CHARS).description('「我」文件读入系统提示词的最大字符数'),
  wikiCatalogMaxChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_WIKI_CATALOG_MAX_CHARS).description('「认识目录」读入会话记忆的最大字符数'),
  worldPromptFile: z.string(), alarmTemplateFile: z.string(), personaFile: z.string(),
  // Where her words go outside DSH; no app is known by name (see README for the push body).
  outlets: z.array(z.object({ name: z.string().required(), url: z.string(), urlFile: z.string(), path: z.string(), kinds: z.array(z.union([z.const('reply'), z.const('busy'), z.const('reach').hidden()])) })).default([]),
  // A local app reads bridge.json to send words to this world's home.
  bridge: z.boolean().default(false),
  balcony: z.object({
    token: z.string().default(''),
    title: z.string().default('阳台'),
    contextMessages: z.number().default(6),
  }).default({ token: '', title: '阳台', contextMessages: 6 }),
  qqNative: z.object({
    wsUrl: z.string().default('ws://127.0.0.1:3003'),
    accessToken: z.string().default(''),
    allowPrivate: z.array(z.string()).default([]),
    // 她自己开口（家里闹钟那一轮）的话推给谁。空着退回 allowPrivate 的第一个；白名单不止一人时一定要填。
    ownerQQ: z.string().default(''),
    allowGroups: z.array(z.string()).default([]),
    autoReply: z.boolean().default(true),
    contextMessages: z.number().default(6),
    // 同一会话这几毫秒内说的话攒成一条再问她（0 = 一条一问）。
    batchQuietMs: z.number().default(10_000),
    // 群里什么时候接话。量出来的事实是：不做这个判断的话，群里每句都会让她跑完一轮、还往群里冒一条
    // （她自己会在话里写「这句不接」，但那句话本身也发到群里了）。默认只接被叫到的。
    groupTrigger: z.union([z.const('mention').description('只接被叫到的（被 @ / 被引用我的话 / 命中关键词）'), z.const('all').description('每句都接')]).default('mention'),
    // 每个群自己那条规矩，键是群号：{ '681528723': 'all' }。没写的群照上面的 groupTrigger 走。
    // 面板上每个群一行，改完不用重启通道；群号填错的、值认不出的，都当没写 —— 不能让一个填坏的群从此不开口。
    groupTriggers: z.dict(z.union([z.const('mention').description('只接被叫到的'), z.const('all').description('每句都接')])).default({}),
    groupKeywords: z.array(z.string()).default([]),
    // 只停嘴不停耳：这个时间之前照收、照记，但不回，到点自己醒。ISO 时间，如 2026-10-28T08:00:00+08:00。
    mutedUntil: z.string().default(''),
    // 谁和她的家会话共用一个入口。'owner'（默认）＝群各自独立、私聊用她的家；'all'＝都用她的家；
    // 'none'＝谁都不绑，每个入口各建一个 —— 开发测试 QQ 的时候填 none，回合就不会走进步话生活的家里。
    bindHomeSession: z.union([z.const('owner').description('只有主人私聊用我的家会话'), z.const('all').description('QQ 群和私聊都用我的家会话'), z.const('none').description('QQ 群和私聊各自用独立会话'), z.const('')]).default('owner'),
    // Legacy balcony settings, read only when migrating the world's saved port.
    bridge: z.object({
      port: z.number().default(0),
      token: z.string().default(''),
      title: z.string().default('阳台'),
      contextMessages: z.number().default(6),
    }).default({ port: 0, token: '', title: '阳台', contextMessages: 6 }),
  }).description('QQ 直接连 OneBot：不经过 qq-bridge 进程，会话与状态都由这个插件自己管'),
  listen: z.object({
    python: z.string(), ffmpeg: z.string(), demucsPython: z.string(), musicDir: z.string(),
    adapter: z.union([z.const('builtin'), z.const('dsh-listen')]).default('builtin').description('听歌后端，独立版需另行提供 dsh-listen/world'),
    assets: z.string().description('独立版模型资源根目录'),
    model: z.union([z.const('tiny'), z.const('base'), z.const('small'), z.const('medium'), z.const('large-v3')]).description('独立版转词模型，tiny 轻量，medium 约 1.5 GB'),
    offline: z.boolean().default(true).description('独立版仅复用本地环境。关闭此项后，启用听歌可能下载 Python、依赖和模型'),
  }).description('听歌的本地分析环境和可选音乐目录'),
  updateCheck: z.boolean().default(true).description('每天问一次 npm 上有没有 dsh-world 的新正式版，有就在世界控制台最上面提示；写 false 就不联网、不提示'),
  wechatAdapter: z.object({ python: z.string(), config: z.string() }).description('随微信模块启动和停止 Windows 适配器；写上即视为允许它发送消息'),
  // The console and the bridge answer only this machine by name, plus these (a LAN address or domain behind a proxy).
  allowedHosts: z.array(z.string()).default([]),
});
interface WebServer { register(route: ReturnType<typeof consoleRoute> | ReturnType<typeof bridgeRoute> | ReturnType<typeof compactRoute> | ReturnType<typeof qqRoute> | ReturnType<typeof worldListRoute>): () => void }
interface ProfileWorlds {
  rooms: Map<string, { path: string; authorize(session: Session): symbol | false | undefined }>;
  promptAssemblies: WorldPromptAssemblies;
  consoles: Map<string, readonly string[]>;
  profileEdits: Promise<void>;
  unregisterList?: () => void;
  an?: ReturnType<typeof createAnManager>;
  cfcInstallers?: Map<string, CfcInstaller>;
  cfcInstallerRefs?: Map<string, Set<string>>;
}

function profileWorlds(root: Context): ProfileWorlds {
  const existing = root.get('dshWorldProfile') as ProfileWorlds | undefined;
  if (existing) return existing;
  // The root request guard survives a reload of a world's modules.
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

/**
 * Her world runs only after her partner presses start in the world console, and stops when they press stop:
 * memory block, persona, world prompt, archive and life line come and go together. The switch is kept in
 * `<world>/world.json`, so it outlasts a restart.
 */
export function apply(ctx: Context, config: Config): void {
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
  const faults = new Faults();
  const store = createArchiveStore({ ...config, root: dshHome }, faults);
  const power = createWorldSwitch(worldDir, config.archiveScope ?? 'workspace', config.fallbackWakeTime, config);
  const memoryConfig = { ...config, archiveScope: power.archiveScope() };
  let qqNative: QqNativeModule | undefined;
  const qqOwner = () => qqNative?.currentOwner() ?? config.qqNative?.ownerQQ ?? '';
  /** Her partner's own accounts elsewhere: the QQ owner from the config, and the WeChat chat chosen in the console. */
  const partnerAccounts = (): ReadonlySet<string> => {
    const owner = qqOwner();
    return new Set([
      ...owner ? [`qq:${owner}`] : [],
      ...power.wechatPartner() ? [`wechat:${power.wechatPartner()}`] : [],
    ]);
  };
  let photoStore: PhotoStore | undefined;
  const photos = () => {
    try { photoStore ??= createPhotoStore(worldDir); faults.clear('photos'); return photoStore; }
    catch (error) { faults.set('photos', `相册打不开：${errorText(error)}`); throw error; }
  };
  ctx.effect(() => () => photoStore?.close(), 'dsh-world album');
  /** Whether a newer release is out, for the console; off with `updateCheck: false`, and then nothing goes to npm. */
  const updates = config.updateCheck ? createUpdateCheck({ current: ownPackage.version, repository: ownPackage.repository.url }) : undefined;
  ctx.effect(() => { updates?.start(); return () => updates?.stop(); }, 'dsh-world update check');
  // Her self-description lives in her room whether or not the life line runs; she writes it with her file tools.
  const selfFile = config.selfFile || selfFileIn(roomDir);
  /** Every source of news from where she is not registers here; the world runtime tells her sessions. */
  const elsewhere = createElsewhere();
  const personaFile = config.personaFile || join(worldDir, 'persona.md');
  const worldPromptFile = config.worldPromptFile || join(worldDir, 'world-prompt.md');
  // Her wiki is hers like her 「我」: a folder in her room, made empty when missing so she and her partner can find it.
  const wikiDir = join(roomDir, WIKI_FOLDER);
  try { mkdirSync(wikiDir, { recursive: true }); faults.clear('wiki-dir'); }
  catch (error) { faults.set('wiki-dir', `认识页的文件夹建不出来：${errorText(error)}`); }
  // Her notes, a file in her room that her first note makes; the lines that leave it go to the archive.
  const noteFile = join(roomDir, NOTE_FILE);
  const notes = createNotes({ file: noteFile, timeZone: config.timeZone, retire: lines => store.retireNotes(lines) });
  const options: LifeOptions = { worldDir, roomDir, diaryDir: config.diaryDir || join(worldDir, 'diary'), wikiDir, noteFile, selfFile, schedule: () => ({ review: power.reviewTime(), wake: power.wakeTime() }), timeZone: config.timeZone, alarmFile: config.alarmTemplateFile || join(worldDir, 'alarm.md') };
  /** The name in her persona comes first, then the configured one. */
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
  let cfcExternalProof: NonNullable<Parameters<typeof createWorldCfc>[0]['proof']> = () => undefined;
  let invalidateConsole: (() => void) | undefined;
  const storedHome = () => lifeStore?.read().homeSessionId;
  let isHome: (sessionId: string) => boolean = id => id === storedHome();
  worlds.cfcInstallers ??= new Map();
  worlds.cfcInstallerRefs ??= new Map();
  const cfcSharedDir = resolve(sharedCfcDir(dshHome));
  const cfcInstaller = createCfcInstaller({ sharedDir: cfcSharedDir, worldId, configured: config.cfc?.embedding, registry: worlds.cfcInstallers });
  cfcInstaller.configure?.(worldId, config.cfc?.embedding);
  let cfcRefs = worlds.cfcInstallerRefs.get(cfcSharedDir);
  if (!cfcRefs) worlds.cfcInstallerRefs.set(cfcSharedDir, cfcRefs = new Set());
  cfcRefs.add(worldId);
  const cfcController = createWorldCfcController({
    worldId, worldDir, timeZone: config.timeZone, hasLifeStore: Boolean(lifeStore), bridge: config.bridge,
    legacyConfig: config.cfc, llm: ctx.llm, power, installer: cfcInstaller, faults,
    homeRoute: () => {
      const id = storedHome();
      const home = ctx.agents.list().find(candidate => isHome(candidate.id) || (id !== undefined && candidate.id === id));
      return home?.options ? { provider: home.options.provider, model: home.options.model } : undefined;
    },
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
    proof(route) {
      if (route.channel !== 'room') return cfcExternalProof(route);
      const agent = ctx.agents.list().find(candidate => candidate.id === route.target);
      if (!agent || !isHome(agent.id) || !inWorldSession(agent.session)) return;
      const found = roomDeliveryProof(agent.session, route);
      return found && { status: found.status, ts: formatLocalTime(new Date(found.at), config.timeZone) };
    },
    onStateChange: () => invalidateConsole?.(),
  });
  const cfc = cfcController.cfc;
  const cfcHost = cfcController.host;
  ctx.effect(() => () => {
    cfcController.dispose();
    cfcInstaller.configure?.(worldId, undefined);
    cfcRefs.delete(worldId);
    if (!cfcRefs.size) {
      worlds.cfcInstallerRefs?.delete(cfcSharedDir);
      cfcInstaller.dispose();
    }
  }, 'dsh-world cfc');
  const sharedPaths = sharedCfcPaths(cfcSharedDir);
  if (power.cfcSettings().enabled || config.cfc?.enabled || (existsSync(sharedPaths.modelDir) && existsSync(sharedPaths.venvPython))) {
    void cfcInstaller.recheck().catch(() => {});
  }
  /** Her alarm right now, told to every world session's first step; nothing while her life line is not running. */
  let alarmState: () => string | undefined = () => undefined;
  /** Where her world reaches: her room's workspace, and in it the sessions of her preset. */
  const inWorkspace = createWorkspaceMembership(ctx, roomDir, () => Array.from(worlds.rooms.values(), room => room.path));
  const archiveSession = createArchiveSelection(power.archiveScope(), id => isHome(id), inWorkspace);
  const inWorldSession = (session: Session) => inWorld(session, config, inWorkspace);
  /** Long-term memory over the archive and her own files; the tools and the console are two doors to it. */
  const memoryService = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { diaryDir: options.diaryDir, wikiDir }, visible: id => archiveSession(id), wikiCatalogMaxChars: power.wikiCatalogMaxChars });

  /** What is wrong with long-term memory, in the console's health list: a source that could not be read. */
  const memoryHealth = (): string[] => memoryService.status().failures.map(failure => `记忆来源 ${failure.sourceId}：${failure.message}`);
  let onOfficialCuaChange: ((next: OfficialCuaState) => void) | undefined;
  let onOfficialCuaActivity: (() => void) | undefined;
  let foregroundActive: () => boolean = () => false;
  let lifeRunning: () => boolean = () => false;
  let currentHomeId: () => string | undefined = storedHome;
  const officialCua = createOfficialCua({
    ctx,
    isHome: id => lifeRunning() && isHome(id),
    inWorld: inWorldSession,
    worldActive: () => !disposed && power.running(),
    onChange: next => onOfficialCuaChange?.(next),
    onActivity: () => onOfficialCuaActivity?.(),
    onBlockedApproval: ({ kind, appName }) => {
      ctx.logger.info(`dsh-world: blocked unattended official CUA ${kind} approval${appName ? ` for ${appName}` : ''}`);
    },
  });
  ctx.effect(() => { officialCua.start(); return () => officialCua.stop(); }, 'dsh-world official cua');
  const releaseHomeOfficialCua = async (): Promise<string | undefined> => {
    const homeId = currentHomeId();
    const agent = homeId ? ctx.agents.get(SessionId(homeId)) : undefined;
    return officialCua.release(agent);
  };
  const allowOfficialCua = (agent: Agent): boolean =>
    lifeRunning() && isHome(agent.id) && power.desktopEnabled() && officialCua.ready() && !foregroundActive();
  const worldToolGuard = ({ name, agent }: { name: string; agent?: Agent }) => cuaToolRefusal({
    name,
    isHome: lifeRunning() && agent !== undefined && isHome(agent.id),
    desktopEnabled: power.desktopEnabled(),
    officialState: officialCua.state(),
    foregroundActive: foregroundActive(),
  });
  let memory: ReturnType<typeof createWorldRuntime> | undefined;
  let stopLifeLine: (() => Promise<void>) | undefined;
  let disposed = false;
  let lifecycle = Promise.resolve();
  const changeWorld = (change: () => Promise<void>) => lifecycle = lifecycle.then(change, change);
  /**
   * A memory line that cannot start is a fault, never a failed plugin: the console must still open to say so, and
   * the life line and channels run on. Stopping and starting the world from the console tries again.
   */
  async function startMemory(skipPausedHistory = false): Promise<void> {
    if (memory || disposed) return;
    try {
      const prompt = { file: worldPromptFile, persona: personaFile, conversationsDir: join(worldDir, 'conversations'), names: names(), memoryTools: true, wikiDir, noteFile, ...(config.life ? { life: options } : {}) };
      memory = createWorldRuntime(ctx, { ...memoryConfig, selfFile }, store, { prompt, promptAssemblies: worlds.promptAssemblies, names, isHome: id => isHome(id), alarmState: () => alarmState(), archiveSession, inWorkspace, allowOfficialCua, toolGuard: worldToolGuard, memory: memoryService, recallTriggers: createRecallTriggers(join(worldDir, 'memory-triggers.json')), notes, elsewhere, partnerAccounts, cfc, cfcHost, cfcHostActive: cfcController.hostActive, turnPrompt: power.turnPrompt, selfMaxChars: power.selfMaxChars }, power.memoryBlock, power.coldHours);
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
  // Archive replay may outlast a host reload. Register all effects in this apply call.
  if (power.running()) lifecycle = startMemory();
  // The host's workspace service may come up after this plugin; what the first catch-up could not place is read then.
  ctx.inject(['workspaceRegistry'], injected => {
    void changeWorld(async () => { if (!disposed) await memory?.retryCatchUp(); }).catch(error => injected.logger.error(error));
  });

  // The console and the life line need the desktop host.
  ctx.inject(['sessionController', 'permissionPresets', 'webServer'], lifeCtx => {
    const toolCatalog = createToolCatalog(lifeCtx);
    const senses = createSenses({ worldDir, roomDir, config: config.listen, enabled: power.listenEnabled, faults });
    const webServer = (lifeCtx as unknown as { webServer: WebServer }).webServer;
    const host = hostLife(lifeCtx);
    const patchPath = (root.get('profileContext') as { patchPath?: string } | undefined)?.patchPath;
    const an = worlds.an ??= createAnManager(root, dshHome, patchPath ? dirname(patchPath) : join(dshHome, 'worlds'));
    let life: LifeRuntime | undefined;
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
      const words = roomTurnMessage(session);
      if (words) life.contact?.sent('屋子里', words.text, event.time, words.proactive);
    }), 'dsh-world home contact');
    const configEditor = lifeCtx.get('configEditor') as ConfigEditor | undefined;
    const profileDir = () => (lifeCtx.get('profileContext') as { dir?: string } | undefined)?.dir;
    const swap = () => swapCompactionOnce({ enabled: config.replaceCompaction && !lifeCtx.get('agentPresets') && !hasAgentPresets(configEditor), profileDir: profileDir(), done: power.compactionSwapped, markDone: power.markCompactionSwapped,
      report: message => { faults.set('compaction-swap', message); lifeCtx.logger.warn(`dsh-world: ${message}`); } });
    const repair = async () => {
      const dir = profileDir();
      if (configEditor && dir) await repairCopiedPresets({ editor: configEditor, profileDir: dir, homeDir: dshHome, report: message => { faults.set('preset-repair', message); lifeCtx.logger.warn(`dsh-world: ${message}`); } });
    };
    // Different worlds may edit the same profile or preset on startup.
    const editProfile = (edit: () => Promise<void>) => worlds.profileEdits = worlds.profileEdits.then(edit, edit);
    const permissions = createWorkspacePermissions(lifeCtx, options.roomDir, power);
    const unregisterQq = webServer.register(
      qqRoute(prefix, config.allowedHosts, () => qqNative?.status() ?? null, patch => qqNative?.update(patch) ?? null, rawPath => qqNative?.launchClient(rawPath) ?? { error: '原生通道没有接上' }),
    );
    lifeCtx.effect(() => () => unregisterQq(), 'dsh-world qq route');
    const hostAbort = new AbortController();
    const profile = () => lifeCtx.get('profileContext') as ProfileContext | undefined;
    /** Her room page, where this profile has it installed. */
    const findRoom = () => installedRoom(profileDir());
    const roomPackage = createPackageInstaller({ name: ROOM_PACKAGE, label: '小屋', available: () => roomStatus(findRoom).current, profile, signal: hostAbort.signal });
    const readyRoom = () => roomPackage.installing() ? undefined : findRoom();
    const room = () => roomStatus(readyRoom);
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
    let bridge: Bridge | undefined;
    let phoneBridge: Bridge | undefined;
    function reconcilePhoneBridge(): void {
      if (!life || !power.running() || !power.anAccess().enabled || disposed || hostAbort.signal.aborted) {
        phoneBridge?.stop(); phoneBridge = undefined; return;
      }
      if (phoneBridge) return;
      const runtime = life;
      // Internal delivery uses the original Bridge admission; no bridge.json, token route, or additional port.
      phoneBridge = createBridge({ ctx: lifeCtx, prefix, home: () => runtime.home(), inWorld: inWorldSession, outlets: [], origin: () => host.origin(), name: names().companion });
      phoneBridge.start();
    }
    let balcony: Balcony | undefined;
    let balconyChannels: ReturnType<typeof createChannelSessions> | undefined;
    let balconyOps: Promise<void> = Promise.resolve();
    const runBalconyOp = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = balconyOps.then(fn, fn);
      balconyOps = next.then(() => {}, () => {});
      return next;
    };
    function legacyBalconyPort(): number | undefined {
      try {
        const raw = readFileSync(join(worldDir, 'qq-native.json'), 'utf8');
        const parsed = JSON.parse(raw) as { bridge?: { port?: unknown } } | null;
        const port = parsed?.bridge?.port;
        return validBalconyPort(port) ? port : undefined;
      } catch {
        return undefined;
      }
    }
    // Migrate the old port once; after that the world console owns it, including an explicit zero.
    if (power.balconyPort() === undefined) {
      const legacy = config.qqNative?.bridge;
      const port = legacyBalconyPort() ?? (validBalconyPort(legacy?.port) ? legacy.port : 0);
      if (legacy?.token && !config.balcony?.token) {
        writePrivateJsonState(join(worldDir, 'qq-bridge.json'), { token: legacy.token, port: 0 }, true);
      }
      power.setBalconyPort(port);
    }
    const savedBalconyPort = () => power.balconyPort() ?? 0;
    async function startBalcony(current: LifeRuntime, portOverride?: number): Promise<Balcony | undefined> {
      if (balcony || life !== current || disposed || hostAbort.signal.aborted) return balcony;
      const port = portOverride ?? savedBalconyPort();
      if (!port) return undefined;
      const channels = createChannelSessions({ ctx: lifeCtx, host, store, roomDir: options.roomDir, roomTitle: roomTitle(names()), agentPreset: config.agentPreset });
      const next = createBalcony({
        ctx: lifeCtx,
        worldId,
        session: identity => channels.open(identity),
        inWorld: inWorldSession,
        config: () => ({ port, token: config.balcony?.token ?? '', title: config.balcony?.title ?? '阳台', contextMessages: config.balcony?.contextMessages ?? 6 }),
        worldDir,
        script: join(dirname(fileURLToPath(import.meta.url)), 'qq-line.js'),
        log: message => lifeCtx.logger.info(message),
      });
      balconyChannels = channels;
      balcony = next;
      try {
        await next.start();
        faults.clear('balcony');
        return next;
      } catch (error) {
        try { next.stop(); } catch {}
        if (balcony === next) balcony = undefined;
        channels.stop();
        if (balconyChannels === channels) balconyChannels = undefined;
        throw error;
      }
    }
    async function stopBalcony(): Promise<void> {
      const current = balcony;
      balcony = undefined;
      try {
        await current?.stop();
      } finally {
        balconyChannels?.stop();
        balconyChannels = undefined;
        faults.clear('balcony');
      }
    }
    let wechat: WechatModule | undefined;
    const wechatFailure = () => {
      const pending = wechat?.status().pendingInbound;
      if (!pending) return [];
      const messages = pending.items.map(({ chatId, messageId, error, retrying }) =>
        `微信「${chatId}」：消息 ${messageId} ${retrying ? '正在恢复入站投递' : '待核对'}${error ? `（${error}）` : ''}`);
      const remaining = pending.total - pending.items.length;
      if (remaining > 0) messages.push(`微信另有 ${remaining} 个聊天入站暂缓`);
      return messages;
    };
    let computer: ComputerModule | undefined;
    foregroundActive = () => computer?.foregroundOn() === true;
    lifeRunning = () => !disposed && power.running() && life !== undefined;
    currentHomeId = () => life?.snapshot().homeSessionId ?? storedHome();
    /**
     * Reconciles her browser and desktop capabilities independently: either switch alone keeps the module alive,
     * so desktop control (built-in KDE/Windows or official CUA + fallback) never depends on having Edge/Chrome enabled.
     */
    function reconcileComputer(): void {
      const wantBrowser = power.computerEnabled();
      const wantDesktop = power.desktopEnabled();
      if (!life || (!wantBrowser && !wantDesktop)) {
        stopComputer();
        return;
      }
      if (!computer) {
        try {
          computer = createComputerModule({
            worldDir, worldId: config.worldId, faults, store, archived: archiveSession,
            attachments: () => lifeCtx.get('attachments') as AttachmentStore | undefined,
            browserEnabled: wantBrowser,
            officialCua: { state: officialCua.state, recent: officialCua.recent, release: releaseHomeOfficialCua },
            companion: () => names().companion, notice: text => life?.notice(text),
            onChanged: () => sources.invalidate(),
          });
          faults.clear('computer-module');
        } catch (error) {
          faults.set('computer-module', `电脑模块没能启动：${errorText(error)}`);
          lifeCtx.logger.error(error);
          return;
        }
      }
      computer.setBrowser(wantBrowser);
      computer.setDesktop(wantDesktop);
    }
    async function alarmContext(now: Date, agent: Agent, setAtISO: string) {
      const since = Date.parse(setAtISO);
      let computerFacts: string | undefined;
      let computerFailed = false;
      try {
        computerFacts = await computer?.alarmFacts();
        faults.clear('computer-alarm');
      } catch (error) {
        computerFailed = true;
        faults.set('computer-alarm', `我的闹钟前工具没能运行：${errorText(error)}`);
      }
      const factsAt = new Date(Math.max(now.getTime(), Date.now()));
      const contact = life?.contact;
      const archived = store.latestPartnerMessage(partnerAccounts(), factsAt);
      const latest = contact?.latest(factsAt.getTime(), archived);
      const groupSpoke = wechat?.groupSpokeSince(factsAt, since) || qqNative?.groupSpokeSince(factsAt, since);
      const news = elsewhere.prepare(agent.session, factsAt, groups => groups.flatMap(group => group.news.map(item => item.text)).join('\n'));
      const around = [news.text, cottage?.alarmFacts(factsAt), computerFacts].filter(Boolean);
      const roomActive = contact?.roomActive(factsAt.getTime()) ?? false;
      return {
        text: around.length ? ['【别处的动静】', ...around].join('\n') : '',
        quiet: Number.isFinite(since) && (latest?.at ?? -Infinity) < since && !groupSpoke && !around.length && !roomActive && !computerFailed,
        partnerFact: () => {
          const at = Math.max(factsAt.getTime(), Date.now());
          return contact?.fact(names().partner, at, archived, contact.roomActive(at));
        },
        commit: news.commit,
      };
    }
    function stopComputer(): void { computer?.stop(); computer = undefined; faults.clear('computer-module'); faults.clear('computer-alarm'); }
    let inbox: ReturnType<typeof startInbox> | undefined;
    function stopWorldInbox(): void {
      inbox?.stop(); inbox = undefined; faults.clear('inbox-module');
    }
    function reconcileInbox(): void {
      if (!life || !power.inboxEnabled() || inboxUnavailable()) { stopWorldInbox(); return; }
      if (inbox) return;
      try {
        inbox = startInbox({ faults, timeZone: config.timeZone, tell: async text => await life?.tell(text) ?? false,
          filter: power.inboxFilter,
          ignore: () => [...(wechat ? ['Weixin', 'WeChat', '微信'] : []), ...(qqNative ? ['QQ'] : [])],
        });
        faults.clear('inbox-module');
      } catch (error) { faults.set('inbox-module', `信箱没能启动：${errorText(error)}`); lifeCtx.logger.error(error); }
    }
    function inboxRow() {
      const reason = inboxUnavailable();
      return { available: !reason, ...(reason ? { reason } : {}), enabled: power.inboxEnabled(), running: inbox !== undefined,
        mode: power.inboxMode(), ignore: power.inboxIgnore(), allow: power.inboxAllow(), custom: power.inboxIgnoreCustom(), told: inbox?.status().told ?? [] };
    }
    /** The console's local module rows; one this machine cannot run says why. */
    const localModuleRows = (limits: ReturnType<typeof moduleLimits>) => {
      const official = officialCua.state();
      const desktopRunning = computer?.desktopOn() === true;
      const backend = computer?.desktopBackend() ?? (!power.desktopEnabled() ? 'off' : official === 'ready' ? 'official' : official === 'starting' ? 'starting' : 'off');
      return {
        inbox: inboxRow(),
        computer: { available: !limits.computer, ...(limits.computer ? { reason: limits.computer } : {}), enabled: power.computerEnabled(), running: computer?.browserOn() === true },
        desktop: {
          available: !limits.desktop,
          ...(limits.desktop ? { reason: limits.desktop } : {}),
          enabled: power.desktopEnabled(),
          running: desktopRunning,
          ...(official !== 'absent' ? { official } : {}),
          ...(backend !== 'off' ? { backend } : {}),
          ...(!limits.desktop && !foregroundSupported() ? { foregroundAvailable: false } : {}),
        },
      };
    };
    let cottage: CottageModule | undefined;
    let unregisterCottageNews: (() => void) | undefined;
    /** Her life in the cottage (cottage.json, the cottage tool) follows the life line and its console switch, and needs the room package installed. */
    async function startCottage(): Promise<void> {
      if (cottage || !power.cottageEnabled()) return;
      const installed = room();
      if (!installed.current) { faults.set('cottage-module', '我的小屋开着，但小屋没装好或版本不对，请在「小屋」标签里安装或更新'); return; }
      try {
        const layout = await loadLayout(installedRoom(profileDir())!.dir);
        // The world may have stopped, or the switch gone off, while the room package was read.
        if (cottage || !power.cottageEnabled() || !life) return;
        cottage = createCottageModule({ worldDir, layout, timeZone: config.timeZone, partner: () => names().partner, isHome: id => isHome(id) });
        unregisterCottageNews = elsewhere.register(cottage.elsewhere);
        faults.clear('cottage-module');
      } catch (error) { faults.set('cottage-module', `我的小屋没能打开：${errorText(error)}`); lifeCtx.logger.error(error); }
    }
    function stopCottage(): void { unregisterCottageNews?.(); unregisterCottageNews = undefined; cottage = undefined; faults.clear('cottage-module'); }
    let qqChannels: ReturnType<typeof createChannelSessions> | undefined;
    let unregisterQqNews: (() => void) | undefined;
    let adapter: AdapterSupervisor | undefined;
    let channels: ReturnType<typeof createChannelSessions> | undefined;
    let unregisterWechat: (() => void) | undefined;
    let unregisterWechatNews: (() => void) | undefined;
    let lifeStop: Promise<void> | undefined;
    let wechatClosing: Promise<void> = Promise.resolve();
    /** Starts the WeChat module (its tools, route and, when configured, the adapter) against the running life line. */
    async function startWechat(current: LifeRuntime): Promise<void> {
      if (wechat) return;
      await wechatClosing;
      if (wechat || life !== current || disposed || hostAbort.signal.aborted || !power.running() || !power.wechatEnabled()) return;
      const groupSessions = createChannelSessions({ ctx: lifeCtx, host, store, roomDir: options.roomDir, roomTitle: roomTitle(names()), agentPreset: config.agentPreset });
      channels = groupSessions;
      const recorder = createWechatRecorder(store, config.worldId, archiveSession);
      wechat = createWechatModule({ ctx: lifeCtx, toolCatalog, worldId: config.worldId, timeZone: config.timeZone, inWorld: inWorldSession, home: identity => identity.conversationType === 'group' ? groupSessions.open(identity) : current.home(), midTurn: agent => current.isHome(agent.id), origin: () => host.origin(), file: join(worldDir, 'wechat.json'), incomingDir: join(worldDir, 'wechat-incoming'), allowedHosts: config.allowedHosts, settings: () => ({ contextMessages: power.wechatContext(), bufferSeconds: power.wechatBufferSeconds() }),
        ...recorder,
        queuedMessage(id, chatId, text) {
          if (life !== current || chatId !== power.wechatPartner()) return;
          current.contact?.queuedWechat(id, text, Date.now());
        },
        partnerMessage(identity, text, sentAt) {
          if (life === current) current.contact?.receive(identity, text, sentAt === undefined ? Date.now() : Date.parse(sentAt));
        },
        cfcAllowed(id, target) { return cfc?.channelMayQueue('wechat', id, target) === true; },
        cfcReceipt(receipt, target) { cfc?.channelReceipt('wechat', receipt.id, target, receipt.status === 'uncertain' ? 'unknown' : receipt.status); },
        async receipt(receipt) {
          await recorder.receipt(receipt);
          if (life === current) current.contact?.wechatReceipt(receipt.id, receipt.status, Date.now());
        },
      });
      wechat.start(); unregisterWechat = webServer.register(wechat.route); unregisterWechatNews = elsewhere.register(wechat.elsewhere);
      if (config.wechatAdapter?.python && config.wechatAdapter.config) { adapter = createAdapterSupervisor({ python: config.wechatAdapter.python, config: config.wechatAdapter.config, logFile: join(worldDir, 'wechat-adapter.log'), log: message => lifeCtx.logger.warn(message) }); adapter.start(); }
    }
    /** Takes the WeChat tools, route and adapter down; the adapter goes first because it exits when the module's connection file disappears. */
    function stopWechat(): Promise<void> {
      unregisterWechat?.(); unregisterWechat = undefined;
      unregisterWechatNews?.(); unregisterWechatNews = undefined;
      const closingAdapter = adapter?.stop(); adapter = undefined;
      const closing = Promise.all([closingAdapter, wechat?.stop()]).then(() => {}); wechat = undefined;
      channels?.stop(); channels = undefined;
      return wechatClosing = closing;
    }
    /** QQ talks to her through the same home the WeChat channel uses; only the transport differs. */
    async function startQqNative(current: LifeRuntime): Promise<void> {
      const q: NonNullable<WorldConfig['qqNative']> = config.qqNative ?? {};
      if (qqNative || !power.qqEnabled()) return;
      try {
        const { createQqNativeModule } = await import('./ecosystem/qq-native/index.ts');
        if (qqNative || life !== current || disposed || hostAbort.signal.aborted || !power.running() || !power.qqEnabled()) return;
        const groupSessions = createChannelSessions({ ctx: lifeCtx, host, store, roomDir: options.roomDir, roomTitle: roomTitle(names()), agentPreset: config.agentPreset });
        qqChannels = groupSessions;
        qqNative = createQqNativeModule({
          ctx: lifeCtx,
          toolCatalog,
          worldId,
          timeZone: config.timeZone,
          inWorld: inWorldSession,
          roomDir: options.roomDir,
          isHome: id => current.isHome(id),
          sessionKey: id => store.channelKey(id),
          partnerMessage(identity, text, at) { if (life === current) current.contact?.receive(identity, text, at); },
          partnerSent(text, at, proactive) { if (life === current) current.contact?.sent('QQ', text, at, proactive); },
          // `none` keeps private test traffic out of her real home; `owner` only binds the owner's private QQ chat.
          home: identity => usesQqHome(identity, q.bindHomeSession ?? 'owner', qqOwner())
            ? current.home() : groupSessions.open(identity),
          logger: lifeCtx.logger,
          stateFile: join(options.roomDir, '..', 'qq-native.json'),
          config: () => ({
            enabled: power.qqEnabled(),
            wsUrl: q.wsUrl ?? 'ws://127.0.0.1:3003',
            accessToken: q.accessToken ?? '',
            allowPrivate: q.allowPrivate ?? [],
            ownerQQ: q.ownerQQ ?? '',
            allowGroups: q.allowGroups ?? [],
            autoReply: q.autoReply ?? true,
            contextMessages: q.contextMessages ?? 6,
            batchQuietMs: q.batchQuietMs ?? 10_000,
            groupTrigger: q.groupTrigger ?? 'mention',
            groupTriggers: q.groupTriggers ?? {},
            groupKeywords: q.groupKeywords ?? [],
            mutedUntil: q.mutedUntil ?? '',
            forwardOwn: q.forwardOwn ?? true,
            aliases: q.aliases ?? {},
            bindHomeSession: q.bindHomeSession ?? 'owner',
          }),
        });
        qqNative.start();
        unregisterQqNews = elsewhere.register(qqNative.elsewhere);
        faults.clear('qq');
      } catch (error) {
        stopQqNative();
        faults.set('qq', `QQ 模块没能启动：${errorText(error)}`); lifeCtx.logger.error(error);
      }
    }
    function stopQqNative(): void { unregisterQqNews?.(); unregisterQqNews = undefined; qqNative?.stop(); qqNative = undefined; qqChannels?.stop(); qqChannels = undefined; faults.clear('qq'); }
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
        const runtime = createLifeRuntime({ ctx: lifeCtx, config: { ...config, companionName: names().companion }, options, store: lifeStore, host, cfc, dailyBudget: power.dailyBudget, selfMaxChars: power.selfMaxChars, wikiCatalogMaxChars: power.wikiCatalogMaxChars, inWorkspace, photos, alarmContext, reviewContext: () => memoryService.wiki.gaps(),
          partner: { accounts: partnerAccounts, legacyFile: join(worldDir, 'life', 'partner.json'), archived: () => store.latestPartnerMessage(partnerAccounts(), new Date()), fault: error => { faults.set('partner-contact', `联系记录读不了：${errorText(error)}`); lifeCtx.logger.error(error); } },
          reviewHasConversations: memoryService.hasConversations,
          reviewConversations: (from, to, present, homeSessionId) => formatReviewConversations(memoryService.conversationsBetween(from, to), {
            timeZone: config.timeZone,
            names: names(),
            homeSessionId,
            partnerAccounts: partnerAccounts(),
            presentMessageIds: present,
            channelOf: sessionId => parseChannelKey(store.channelKey(sessionId)),
          }),
          toolCatalog, homeTools: { tools: () => cottage?.tools() ?? [], computer: agent => computer?.tools(agent) ?? [], listen: () => senses.tools(), revision: agent => `${computer?.revision(agent) ?? 'off'}|${cottage ? 'cottage' : 'off'}|${senses.revision()}` }, afterReview: agent => { if (power.compactAfterReview()) homeApply.auto(agent); } });
        life = current = runtime; isHome = runtime.isHome; alarmState = runtime.alarmState; cfcAlarm = runtime.cfcAlarm;
        const hasRealQueuedInput = (agent: Agent) => [...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.source.kind === 'user');
        cfcExternalProof = route => {
          const status = route.channel === 'wechat' ? wechat?.cfcProof(route.transportId, route.target) : undefined;
          return status && { status, ts: formatLocalTime(new Date(), config.timeZone) };
        };
        cfcWake = () => {
          const home = runtime.snapshot().homeSessionId;
          const agent = home && lifeCtx.agents.list().find(value => value.id === home);
          if (!agent || life !== runtime || !power.running() || !runtime.isHome(agent.id) || !inWorldSession(agent.session) || store.channelType(agent.id) === 'group') return;
          const channel = cfcController.proactiveChannel();
          const target = channel === 'qq' ? qqNative?.currentOwner() : channel === 'wechat' ? power.wechatPartner() : undefined;
          const available = () => channel === 'room' || !!target && (channel === 'qq'
            ? qqNative?.cfcAvailable(target) === true
            : power.wechatPartner() === target && wechat?.cfcAvailable(target) === true);
          if (!available()) return;
          const allow = (atDispatch: boolean) => available() && life === runtime && power.running() && runtime.isHome(agent.id) && inWorldSession(agent.session)
            && store.channelType(agent.id) !== 'group' && !hasRealQueuedInput(agent) && (atDispatch || agent.status === 'idle') && runtime.cfcCanWake();
          return {
            homeSessionId: agent.id, allow,
            ...(target && channel !== 'room' && { outlet: {
              channel, target,
              async send(route, text, signal) {
                if (!available()) return 'failed';
                if (channel === 'qq') return await qqNative?.cfcSend(target, text, signal) ?? 'failed';
                await lifeCtx.sessions.flush(agent.session);
                return wechat?.cfcSend(route.transportId, target, agent.id, text, signal) ?? 'failed';
              },
            } }),
            enqueue(triggerId, prompt) {
              if (!allow(false)) return false;
              agent.followup(createUserMessage({ source: { kind: 'dsh-world-cfc-trigger', worldId, sessionId: agent.id, triggerId },
                content: [{ type: 'text', text: prompt }] }));
              return true;
            },
          };
        };
        cfcReflection = () => {
          const homeId = runtime.snapshot().homeSessionId;
          const agent = homeId && lifeCtx.agents.list().find(value => value.id === homeId);
          if (!homeId || !agent || !cfcHost) return;
          const { provider, model } = agent.options ?? {};
          if (!provider || !model || !cfcHost.supports(provider, model)) return;
          return {
            provider, model, host: cfcHost, memory: memoryService,
            allowed: () => life === runtime && power.running() && runtime.isHome(homeId) && inWorldSession(agent.session)
              && store.channelType(homeId) !== 'group' && agent.status === 'idle' && !hasRealQueuedInput(agent)
              && cfcHost.supports(provider, model) && runtime.cfcCanWake(),
            begin: runtime.beginReflection,
            identity() {
              const persona = readPersona(personaFile);
              const { companion, partner } = names();
              return [`我是${companion}，我的伴侣是${partner}。`, persona.我是谁, persona.性格, persona.愿景].join('\n').slice(0, 2048);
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
        if (config.bridge) {
          const outlets = config.outlets.map(outlet => createOutlet(outlet, () => host.origin()));
          bridge = createBridge({ ctx: lifeCtx, prefix, home: () => runtime.home(), inWorld: inWorldSession, outlets, origin: () => host.origin(), file: join(worldDir, 'bridge.json'), name: names().companion });
          bridge.start();
        }
        reconcilePhoneBridge();
        void runBalconyOp(() => startBalcony(runtime)).catch(error => {
          faults.set('balcony', `阳台没能开起来：${errorText(error)}`);
          lifeCtx.logger.error(error);
        }).finally(() => sources.invalidate());
        if (power.wechatEnabled()) await startWechat(runtime);
        if (power.qqEnabled()) await startQqNative(runtime);
        if (disposed || hostAbort.signal.aborted) return;
        reconcileComputer();
        reconcileInbox();
        await startCottage();
        void senses.start().finally(() => sources.invalidate());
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
      cfcWake = () => undefined; cfcReflection = () => undefined; cfcDreamIdle = () => false; cfcExternalProof = () => undefined;
      isHome = id => id === storedHome();
      alarmState = () => undefined;
      stopWorldInbox();
      bridge?.stop(); phoneBridge?.stop(); phoneBridge = undefined; life?.stop();
      const closingWechat = stopWechat();
      const closingBalcony = runBalconyOp(() => stopBalcony());
      stopQqNative();
      const hadComputer = computer !== undefined;
      stopComputer();
      if (!hadComputer && power.desktopEnabled() && officialCua.ready()) void releaseHomeOfficialCua();
      stopCottage();
      senses.stop();
      bridge = undefined; life = undefined;
      return lifeStop = Promise.all([lifeStop, closingWechat, closingBalcony, homeApply.cancel()]).then(() => {});
    }
    stopLifeLine = stopLife;
    lifeCtx.effect(() => () => {
      hostAbort.abort(new Error('世界插件已卸载'));
      return changeWorld(stopLife);
    }, 'dsh-world life line');
    // The host matches exact routes before the longest prefix, so this path never reaches the console.
    if (config.bridge) lifeCtx.effect(() => webServer.register(bridgeRoute(prefix, () => bridge, config.allowedHosts)), 'dsh-world bridge route');
    if (config.bridge) lifeCtx.effect(() => webServer.register(compactRoute(prefix, () => bridge, () => !power.running() || !life ? '请先启动世界生活线' : homeApply.request('compact'), config.allowedHosts)), 'dsh-world compact route');

    // Her album lives in her room, so the console shows it whether or not the life line is running.
    const sources = consoleSources({ ctx: lifeCtx, config: memoryConfig, archive: store, longTerm: memoryService, names, ...(lifeStore ? { lifeStore } : {}), life: () => life, homeApply: homeApply.snapshot, compactAfterReview: power.compactAfterReview, schedule: () => ({ review: power.reviewTime(), wake: power.wakeTime(), defaults: { review: DEFAULT_REVIEW_TIME, wake: config.fallbackWakeTime }, life: Boolean(config.life) }), photos, diaryDir: options.diaryDir, running: power.running, dailyBudget: power.dailyBudget, memoryBlock: power.memoryBlock, notes, coldHours: power.coldHours, selectedArchiveScope: power.selectedArchiveScope, workspacePermissions: permissions.snapshot, wechat: () => wechat ? { ...wechat.status(), adapter: adapter?.status() ?? null, partner: power.wechatPartner() ?? null } : undefined, archiveSession, native: () => qqNative?.status() ?? null, balcony: () => balcony?.status() ?? null, balconyPort: savedBalconyPort, an: () => an.status(worldId),
      compactionPreset: () => configEditor ? compactionPresetOverride(configEditor, config.agentPreset, profileDir()) : null,
      turnPrompt: power.turnPrompt,
      update: () => updates?.status(upgradeTools(profile())),
      modules: () => ({ ...localModuleRows(moduleLimits(undefined, undefined, { officialCua: officialCua.state() })), listen: config.life ? senses.status() : undefined, wechat: { available: true, enabled: power.wechatEnabled(), running: wechat !== undefined }, qq: { available: true, enabled: power.qqEnabled(), running: qqNative !== undefined }, cottage: { available: room().current, enabled: power.cottageEnabled(), running: cottage !== undefined }, foreground: { available: foregroundSupported() && computer?.desktopOn() === true, enabled: computer?.foregroundOn() === true, running: computer?.foregroundOn() === true } }), room: () => ({ ...room(), ...(cottage ? { life: cottage.view() } : {}) }), computer: () => computer?.status(), cfc: () => cfcController.snapshot(Boolean(life && power.running())), faults: () => [...faults.list(), ...(adapter?.status().error ? [`微信适配器：${adapter.status().error}`] : []), ...wechatFailure(), ...(memory?.faults() ?? []), ...(bridge?.faults() ?? []), ...memoryHealth()] });
    invalidateConsole = () => sources.invalidate();
    lifeCtx.effect(() => an.register(worldId, {
      access: power.anAccess,
      setAccess: next => { power.setAnAccess(next); reconcilePhoneBridge(); sources.invalidate(); },
      ready: () => Boolean(phoneBridge && life && power.running() && !disposed && !hostAbort.signal.aborted),
      homeSessionId: () => phoneBridge && life ? life.snapshot().homeSessionId : undefined,
      origin: () => host.origin(), name: () => names().companion,
      async say(text) {
        if (!phoneBridge || !power.anAccess().enabled || !power.running()) throw new Error('潮生手机入口未就绪');
        return phoneBridge.say(text);
      },
      changed: () => sources.invalidate(),
    }), 'dsh-world shared an service');
    lifeCtx.effect(() => {
      const unsubCfc = cfcInstaller.subscribe(() => sources.invalidate());
      return () => {
        unsubCfc();
        invalidateConsole = undefined;
      };
    }, 'dsh-world cfc console');
    onOfficialCuaChange = next => {
      if (computer) computer.syncOfficialCua(next);
      else reconcileComputer();
      sources.invalidate();
    };
    onOfficialCuaActivity = () => { sources.invalidate(); };
    lifeCtx.effect(() => () => {
      onOfficialCuaChange = undefined;
      onOfficialCuaActivity = undefined;
      foregroundActive = () => false;
      lifeRunning = () => false;
      currentHomeId = storedHome;
    }, 'dsh-world official cua console bridge');
    let desktopMutationSeq = 0;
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
      cfcActive: cfcController.features,
      cfcInstall: async action => {
        if (action === 'cancel') cfcInstaller.cancel();
        else if (action === 'recheck') void cfcInstaller.recheck();
        else if (action === 'uninstall') {
          if (power.cfcSettings().enabled) power.setCfcSettings({ enabled: false });
          cfcController.reconcile(Boolean(life && power.running()));
          await cfcInstaller.uninstall();
        } else void cfcInstaller.install();
        sources.invalidate();
        return cfcInstaller.snapshot();
      },
      cfcToggle: patch => {
        const err = cfcController.toggle(patch, Boolean(life && power.running()));
        sources.invalidate();
        return err;
      },
      cfcSetThresholds: patch => {
        cfcController.setThresholds(patch);
        sources.invalidate();
        return undefined;
      },
      cfcClue: (ref, minutes) => cfc.seedClue(ref, minutes),
      cfcRollback: () => cfc.rollbackDream(),
      cfcFeedbackTargets: () => cfc.dreamTargets(),
      cfcFeedback: (id, value) => cfc.recordDreamFeedback(id, value),
      applyHome: action => !power.running() || !life ? '请先启动世界生活线' : homeApply.request(action),
      restoreCompactionPreset: () => editProfile(async () => {
        const dir = profileDir();
        if (!configEditor || !dir) throw new Error('宿主配置编辑服务不可用');
        await restoreCompactionPreset(configEditor, config.agentPreset, dir, dshHome);
      }).finally(sources.invalidate),
      prompts: () => ({
        persona: readPersona(personaFile),
        selfMaxChars: power.selfMaxChars(),
        wikiCatalogMaxChars: power.wikiCatalogMaxChars(),
        worldPrompt: existsSync(worldPromptFile) ? { text: readFileSync(worldPromptFile, 'utf8'), custom: true } : { text: readFileSync(DEFAULT_TEMPLATE_FILE, 'utf8'), custom: false },
      }),
      savePersona: persona => { writePersona(personaFile, { ...readPersona(personaFile), ...persona }); sources.invalidate(); },
      setSelfMaxChars: power.setSelfMaxChars,
      setWikiCatalogMaxChars: power.setWikiCatalogMaxChars,
      roomActivity: (client, sequence, active) => { if (life && power.running() && room().current) life.contact?.roomActivity(client, sequence, active, Date.now()); },
      setTurnPrompt: text => { const turnPrompt = power.setTurnPrompt(text); sources.invalidate(); return turnPrompt; },
      setDailyBudget: yuan => { power.setDailyBudget(yuan); sources.invalidate(); },
      setMemoryTurns: turns => { power.setMemoryTurns(turns); sources.invalidate(); },
      setMemoryBlock: limits => { power.setMemoryBlock(limits); sources.invalidate(); },
      setColdHours: hours => { power.setColdHours(hours); sources.invalidate(); },
      setWorkspacePermission: permission => { permissions.set(permission); sources.invalidate(); },
      setCompactAfterReview: on => { power.setCompactAfterReview(on); sources.invalidate(); },
      setSchedule: next => { power.setSchedule(next); life?.reschedule(); sources.invalidate(); },
      setAn: async patch => {
        let result: unknown;
        await changeWorld(async () => { if (disposed || hostAbort.signal.aborted) throw new Error('世界已卸载'); result = await an.configure(worldId, patch); });
        return result;
      },
      anAddress: () => an.address(worldId),
      bridgeLine: () => balcony?.commandLine() ?? '',
      setBridge: port => runBalconyOp(async () => {
        if (!life || !power.running()) {
          power.setBalconyPort(port);
          sources.invalidate();
          return null;
        }
        if (port === 0) {
          power.setBalconyPort(0);
          await stopBalcony();
          sources.invalidate();
          return null;
        }
        if (balcony) {
          await balcony.switchTo(port);
          power.setBalconyPort(port);
          faults.clear('balcony');
          sources.invalidate();
          return balcony.status();
        }
        const startedBalcony = await startBalcony(life, port);
        power.setBalconyPort(port);
        sources.invalidate();
        return startedBalcony?.status() ?? null;
      }),
      async setModules(patch) {
        const official = officialCua.state();
        const limits = moduleLimits(undefined, undefined, { officialCua: official });
        if (patch.computer === true && limits.computer) return limits.computer;
        if (patch.desktop === true && limits.desktop) return limits.desktop;
        if (patch.foreground === true && !foregroundSupported()) return '前台模式（管理员权限接管）目前只支持 Windows';
        const inboxLimit = patch.inbox === true ? inboxUnavailable() : undefined;
        if (inboxLimit) return inboxLimit;
        if (patch.cottage === true && !room().current) return '小屋还没装好，先在「小屋」标签里安装';
        if (patch.listen !== undefined && !config.life) return '听歌需要世界生活线';
        const previousDesktop = power.desktopEnabled();
        const mutatesDesktop = patch.desktop !== undefined || patch.foreground !== undefined;
        const myDesktopSeq = mutatesDesktop ? ++desktopMutationSeq : desktopMutationSeq;
        power.setModules(patch);
        if (patch.listen === false) senses.stop();
        if (patch.listen === true && life) { await senses.start(); sources.invalidate(); if (!senses.status().running) return '听歌依赖未就绪，请查看健康状态'; }
        try {
          if (patch.inbox !== undefined) {
            reconcileInbox();
            if (patch.inbox && life && !inbox) return '信箱没能启动，请查看健康状态';
          }
          if (patch.wechat === false) await stopWechat();
          if (patch.wechat === true && life) await startWechat(life);
          if (patch.computer !== undefined || patch.desktop !== undefined) {
            reconcileComputer();
            if (patch.computer === true && life && (!computer || !computer.browserOn())) return '我的浏览器模块没能启动，请查看健康状态';
            if (patch.desktop === true && life && (!computer || !computer.desktopOn())) return '我用电脑没能打开，请查看健康状态';
          }
          if (patch.cottage === false) stopCottage();
          if (patch.cottage === true && life) await startCottage();
          if (patch.cottage === true && life && !cottage) return '我的小屋没能打开，请查看健康状态';
          // Not kept in world.json: every time it is on, the partner has just approved it.
          if (patch.foreground !== undefined) {
            if (!life || !computer) {
              if (patch.desktop === true && !previousDesktop && desktopMutationSeq === myDesktopSeq) { power.setModules({ desktop: false }); reconcileComputer(); }
              return !life ? '请先启动世界生活线' : '先打开「我用电脑」';
            }
            const refused = await computer.setForeground(patch.foreground);
            if (refused) {
              // Roll back an atomic `{ desktop: true, foreground: true }` request only if no newer desktop mutation superseded it.
              if (patch.foreground === true && patch.desktop === true && !previousDesktop && desktopMutationSeq === myDesktopSeq) {
                power.setModules({ desktop: false });
                reconcileComputer();
              }
              return refused;
            }
          }
          if (patch.qq === false) stopQqNative();
          if (patch.qq === true && life) await startQqNative(life);
          if (patch.qq === true && life && !qqNative) return 'QQ 模块没能启动，请查看健康状态';
        } catch (error) { faults.set('wechat', `微信模块没能切换：${errorText(error)}`); lifeCtx.logger.error(error); return `切换失败：${errorText(error)}`; }
        finally { sources.invalidate(); }
        faults.clear('wechat');
        return undefined;
      },
      installRoom: async () => {
        try { await roomPackage.ensure(); faults.clear('room-install'); if (life) await startCottage(); return undefined; }
        catch (error) { const message = `小屋安装失败：${errorText(error)}`; faults.set('room-install', message); return message; }
        finally { sources.invalidate(); }
      },
      setCottageWeather: (weather) => {
        if (!cottage) return '我还没住进小屋（在「接入」里打开「我住进小屋」，世界要在运行）';
        try { cottage.setWeather(weather); return undefined; } finally { sources.invalidate(); }
      },
      showComputer: async () => {
        if (!computer || !computer.browserOn()) return '我的浏览器模块没有运行';
        try { await computer.show(); return undefined; } catch (error) { return `打不开我的浏览器：${errorText(error)}`; }
      },
      restartWechatAdapter: async () => { if (!adapter) return false; try { await adapter.restart(); } finally { sources.invalidate(); } return true; },
      setWechatSettings: next => { power.setWechat(next); sources.invalidate(); },
      setInboxSettings: next => { power.setInboxSettings(next); sources.invalidate(); },
      setArchiveScope: scope => { power.setArchiveScope(scope); sources.invalidate(); return power.restartRequired(); },
      saveWorldPrompt: text => { if (text.trim()) durableWrite(worldPromptFile, text); else rmSync(worldPromptFile, { force: true }); },
    };
    const starmap = createMemoryStarmap({ name: () => names().companion, readPersona: () => readPersona(personaFile), find: memoryService.find, notes: notes.lines });
    let hostConnection: unknown;
    // Legacy 0.2.x exposes `connection` standalone; 0.3.0-rc.1 requires `connection.authentication` in the inject scope to call `admit()`.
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
    lifeCtx.effect(() => webServer.register(consoleRoute(prefix, sources, actions, config.allowedHosts, starmap, memoryAccess)), 'dsh-world console routes');
    lifeCtx.effect(() => webServer.register(roomRoute(prefix, config.allowedHosts, () => readyRoom()?.dir)), 'dsh-world room route');
    lifeCtx.effect(() => {
      // Profile-wide like the list itself, so it hangs on the root: the world that registered it may be the first to go.
      const addWorld = (id: string, companionName: string) => worlds.profileEdits = worlds.profileEdits.then(() => {}, () => {}).then(() => {
        if ([...worlds.rooms.keys()].some(loaded => loaded.toLowerCase() === id.toLowerCase())) throw new Error(`${id} 这个世界已经加载了`);
        const patchFile = (root.get('profileContext') as { patchPath?: string } | undefined)?.patchPath;
        if (!patchFile) throw new Error('宿主没有给出配置文件的位置，请手动添加（见 README「添加第二个世界」）');
        addWorldEntry(patchFile, id, companionName);
      });
      const selectedFile = join(dshHome, 'worlds', '.selected-world');
      const selected: SelectedWorldStore = {
        get: () => { try { return existsSync(selectedFile) ? readFileSync(selectedFile, 'utf8').trim() || undefined : undefined; } catch { return undefined; } },
        set: id => { mkdirSync(dirname(selectedFile), { recursive: true }); durableWrite(selectedFile, `${id}\n`); },
      };
      worlds.unregisterList ??= webServer.register(worldListRoute(worlds.consoles, addWorld, selected));
      worlds.consoles.set(worldId, config.allowedHosts);
      return () => {
        worlds.consoles.delete(worldId);
        if (!worlds.consoles.size) { worlds.unregisterList?.(); delete worlds.unregisterList; }
      };
    }, 'dsh-world world list');
    const ready = () => {
      if (disposed || hostAbort.signal.aborted) return;
      void an.reconcile().catch(error => lifeCtx.logger.error(error));
      void editProfile(async () => { try { swap(); } finally { await repair(); } }).catch(error => lifeCtx.logger.error(error));
      if (power.running()) void changeWorld(async () => { if (power.running()) await startLife(false); }).catch(error => lifeCtx.logger.error(error));
    };
    // Home restoration and profile edits can call host services that wait for boot to finish.
    const appReady = lifeCtx.get('appReady') as { onReady(listener: () => void): () => void } | undefined;
    if (appReady) lifeCtx.effect(() => appReady.onReady(ready), 'dsh-world host ready');
    else ready();
  });
}
