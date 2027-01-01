import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// DSH's HMR reconciles the profile once at every start and drops, as failed imports, the profile modules whose import
// has not finished (dsh-hmr `reconcileProfile`). The QQ module is imported later and is the only way to `ws`, a CommonJS
// package: dropped halfway, Node fails it with ERR_INTERNAL_ASSERTION and QQ switched on at boot never starts. Loaded
// with the plugin, `ws` is complete before that reconciliation runs.
import 'ws';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import z from '@deepseek-ai/schemastery';
import { coreConfigFields, createWorldCore, type WorldCoreHandle, type WorldCoreLifeEnv, type WorldCoreLifeExtension, type WorldCoreRuntimeHooks } from 'dsh-world-core';
import { createChannelSessions } from 'dsh-world-core/internal/channelSessions';
import { errorText } from 'dsh-world-core/internal/faults';
import type { LifeRuntime } from 'dsh-world-core/internal/life/runtime';
import { createOutlet } from 'dsh-world-core/internal/outlets';
import { createPackageInstaller, readPackageManifest } from 'dsh-world-core/internal/packageInstall';
import { writePrivateJsonState } from 'dsh-world-core/internal/privateJson';
import { formatLocalTime } from 'dsh-world-core/internal/timeContext';
import type { WorldConfig } from 'dsh-world-core/internal/types';
import { roomTitle } from 'dsh-world-core/internal/worldPrompt';
import { validBalconyPort } from 'dsh-world-core/internal/worldSwitch';
import { createMemoryStarmap, memoryStarmapRoute } from './console/memoryStarmap.ts';
import { installedRoom, ROOM_PACKAGE, roomRoute, roomStatus } from './console/room.ts';
import { createCottageModule, loadLayout, type CottageModule } from './cottage/index.ts';
import { isWeather, WEATHERS } from './cottage/life.ts';
import { createBalcony, type Balcony } from './ecosystem/bridge/balcony.ts';
import { createBridge, type Bridge } from './ecosystem/bridge/bridge.ts';
import { bridgeRoute, compactRoute } from './ecosystem/bridge/route.ts';
import { createOfficialCua, cuaToolRefusal, isCuaPtcModeReminder, isExternalChannelTurn, type OfficialCuaState } from './ecosystem/computer/cua.ts';
import { localCuaGuidance } from './ecosystem/computer/cuaGuidance.ts';
import { createComputerModule, foregroundSupported, moduleLimits, type ComputerModule } from './ecosystem/computer/index.ts';
import { inboxUnavailable, startInbox } from './ecosystem/inbox/index.ts';
import type { QqNativeModule } from './ecosystem/qq-native/index.ts';
import { usesQqHome } from './ecosystem/qq-native/routing.ts';
import { qqRoute } from './ecosystem/qq/route.ts';
import { createWechatRecorder } from './ecosystem/wechat/archive.ts';
import { createWechatModule, type WechatModule } from './ecosystem/wechat/index.ts';
import { createAdapterSupervisor, type AdapterSupervisor } from './ecosystem/wechat/supervisor.ts';
import { resolveTelegramConfig, telegramConfigSchema } from './ecosystem/telegram/config.ts';
import type { TelegramModule } from './ecosystem/telegram/module.ts';
import { telegramRoute } from './ecosystem/telegram/route.ts';
import { WORLD_CHANNELS } from './channels.ts';
import { createSenses } from './senses/index.ts';
import { createVoiceModule } from './senses/voice/index.ts';
import { voiceRoute } from './senses/voice/route.ts';
import { REALTIME_VOICE_PREFIX } from 'dsh-world-core/internal/voice';
import { sharedChannelConfigFields } from './ecosystem/shared/routing.ts';

const ownPackage = readPackageManifest(new URL('../package.json', import.meta.url));

export { createWorldRuntime } from 'dsh-world-core';
export type { WorldConfig, ConversationRecord, ConversationTurn, ArchiveCursor } from 'dsh-world-core';
export const name = 'dsh-world';
export const inject = ['agents', 'sessions', 'sessionPersistence', 'llm'];
/** What `apply` receives: the schema below fills these defaults. */
export type Config = WorldConfig & Required<Pick<WorldConfig, 'life' | 'replaceCompaction' | 'fallbackWakeTime' | 'outlets' | 'bridge' | 'allowedHosts' | 'telegram'>>;
export const Config = z.object({
  ...coreConfigFields,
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
    ownerQQ: z.string().default(''),
    allowGroups: z.array(z.string()).default([]),
    ...sharedChannelConfigFields({
      forwardOwn: '她自己时间那一轮说的话要不要推到 ownerQQ',
      bindHomeAll: 'QQ 群和私聊都用我的家会话',
      bindHomeNone: 'QQ 群和私聊各自用独立会话',
    }),
    ownerAlwaysReply: z.boolean().default(false).description('群里主人（ownerQQ）说话时不用 @ 也必接'),
    splitSentences: z.boolean().default(false).description('QQ 回复按句末标点拆成多条短消息发送（上限 12 条）'),
    replyTimeoutMs: z.number().default(10 * 60_000).description('QQ 单轮回复超时时间（毫秒，1–60 分钟，默认 10 分钟）'),
    bridge: z.object({
      port: z.number().default(0),
      token: z.string().default(''),
      title: z.string().default('阳台'),
      contextMessages: z.number().default(6),
    }).default({ port: 0, token: '', title: '阳台', contextMessages: 6 }),
  }).description('QQ 直接连 OneBot：不经过 qq-bridge 进程，会话与状态都由这个插件自己管'),
  telegram: telegramConfigSchema,
  listen: z.object({
    python: z.string(), ffmpeg: z.string(), demucsPython: z.string(), musicDir: z.string(),
    adapter: z.union([z.const('builtin'), z.const('dsh-listen')]).default('builtin').description('听歌后端，独立版需另行提供 dsh-listen/world'),
    assets: z.string().description('独立版模型资源根目录'),
    model: z.union([z.const('tiny'), z.const('base'), z.const('small'), z.const('medium'), z.const('large-v3')]).description('独立版转词模型，tiny 轻量，medium 约 1.5 GB'),
    offline: z.boolean().default(true).description('独立版仅复用本地环境。关闭此项后，启用听歌可能下载 Python、依赖和模型'),
  }).description('听歌的本地分析环境和可选音乐目录'),
  wechatAdapter: z.object({ python: z.string(), config: z.string() }).description('随微信模块启动和停止 Windows 适配器；写上即视为允许它发送消息'),
});

/**
 * Full `dsh-world` bundle: runs `dsh-world-core` and mounts QQ, WeChat, Balcony/Bridge,
 * Computer/CUA, Inbox, Cottage, Listen, Room, and Memory Starmap via core extension hooks.
 */
export function apply(ctx: Context, config: Config): void {
  let qqNative: QqNativeModule | undefined;
  let telegram: TelegramModule | undefined;
  let onOfficialCuaChange: ((next: OfficialCuaState) => void) | undefined;
  let onOfficialCuaActivity: (() => void) | undefined;
  let foregroundActive: () => boolean = () => false;
  let lifeRunning: () => boolean = () => false;
  let currentHomeId: () => string | undefined = () => undefined;
  let officialCua!: ReturnType<typeof createOfficialCua>;
  let releaseHomeOfficialCua: () => Promise<string | undefined> = async () => undefined;

  const qqOwner = () => qqNative?.currentOwner() ?? config.qqNative?.ownerQQ ?? '';

  createWorldCore(ctx, config, {
    packageManifestUrl: new URL('../package.json', import.meta.url),
    bridge: config.bridge,
    channels: WORLD_CHANNELS,
    createRuntimeHooks(core: WorldCoreHandle): WorldCoreRuntimeHooks {
      currentHomeId = core.storedHome;
      officialCua = createOfficialCua({
        ctx: core.ctx,
        isHome: id => lifeRunning() && core.isHome(id),
        inWorld: core.inWorldSession,
        worldActive: () => !core.isDisposed() && core.isRunning(),
        onChange: next => onOfficialCuaChange?.(next),
        onActivity: () => onOfficialCuaActivity?.(),
        onBlockedApproval: ({ kind, appName }) => {
          core.ctx.logger.info(`dsh-world: blocked unattended official CUA ${kind} approval${appName ? ` for ${appName}` : ''}`);
        },
      });
      core.ctx.effect(() => { officialCua.start(); return () => officialCua.stop(); }, 'dsh-world official cua');
      releaseHomeOfficialCua = async () => {
        const homeId = currentHomeId();
        const agent = homeId ? core.ctx.agents.get(SessionId(homeId)) : undefined;
        return officialCua.release(agent);
      };
      const allowOfficialCua = (agent: Agent): boolean =>
        lifeRunning() && core.isHome(agent.id) && core.power.desktopEnabled() && officialCua.ready() && !foregroundActive();
      const externalChannel = (agent: Agent): boolean =>
        core.store.channelType(agent.id) !== undefined || isExternalChannelTurn(agent.session);
      return {
        partnerAccounts() {
          const owner = qqOwner();
          const telegramOwner = resolveTelegramConfig(config.telegram).ownerTelegramId;
          return [
            ...owner ? [`qq:${owner}`] : [],
            ...telegramOwner ? [`telegram:${telegramOwner}`] : [],
            ...core.power.wechatPartner() ? [`wechat:${core.power.wechatPartner()}`] : [],
          ];
        },
        extraPrompt: agent => allowOfficialCua(agent) ? localCuaGuidance(agent) : undefined,
        suppressStepMessage: (agent, message) =>
          isCuaPtcModeReminder(message) && (externalChannel(agent) || (core.isHome(agent.id) && !allowOfficialCua(agent))),
        toolGuard: ({ name, agent }) => cuaToolRefusal({
          name,
          isHome: lifeRunning() && agent !== undefined && core.isHome(agent.id),
          externalChannel: agent !== undefined && externalChannel(agent),
          desktopEnabled: core.power.desktopEnabled(),
          officialState: officialCua.state(),
          foregroundActive: foregroundActive(),
        }),
      };
    },
    createLifeExtension(core: WorldCoreHandle, env: WorldCoreLifeEnv): WorldCoreLifeExtension {
      const { lifeCtx, host, webServer, toolCatalog, homeApply, hostAbort, profile, profileDir, memoryAccess } = env;
      const { worldId, worldDir, prefix, store, power, faults, elsewhere, options, names, inWorldSession, archiveSession } = core;

      const senses = createSenses({ worldDir, roomDir: options.roomDir, config: config.listen, enabled: power.listenEnabled, faults });
      const voice = createVoiceModule({
        faults,
        settings: power.voiceSettings,
        updateSettings: power.setVoiceSettings,
        switchEnabled: power.voiceEnabled,
        worldActive: () => Boolean(core.life() && power.running() && !core.isDisposed()),
        onChange: () => core.invalidateConsole(),
        onDispatch: dispatch => {
          if (dispatch.speculative) return;
          const text = dispatch.text.trim();
          const current = core.life();
          if (!text || !current || !voice.isEnabled() || !power.running() || core.isDisposed()) return;
          void current.home().then(agent => {
            if (!voice.isEnabled() || !inWorldSession(agent.session) || !power.running() || core.isDisposed()) return;
            agent.followup(createUserMessage({
              source: { kind: 'user' },
              content: [{ type: 'text', text: `${REALTIME_VOICE_PREFIX}${text}` }],
            }));
          }).catch(error => {
            lifeCtx.logger.warn(`dsh-world: 实时语音投递到家会话失败：${errorText(error)}`);
          }).finally(() => {
            voice.scheduler.markTailDone(dispatch.turnId);
          });
        },
      });
      const unregisterVoice = webServer.register(voiceRoute(prefix, config.allowedHosts, () => voice));
      lifeCtx.effect(() => () => { unregisterVoice(); voice.stop(); }, 'dsh-world voice route');
      const unregisterQq = webServer.register(
        qqRoute(prefix, config.allowedHosts, () => qqNative?.status() ?? null, patch => qqNative?.update(patch) ?? null, rawPath => qqNative?.launchClient(rawPath) ?? { error: '原生通道没有接上' }),
      );
      lifeCtx.effect(() => () => unregisterQq(), 'dsh-world qq route');

      const findRoom = () => installedRoom(profileDir());
      const roomPackage = createPackageInstaller({ name: ROOM_PACKAGE, label: '小屋', peers: ownPackage.peerDependencies, available: () => roomStatus(findRoom).current, profile, signal: hostAbort.signal });
      const readyRoom = () => roomPackage.installing() ? undefined : findRoom();
      const room = () => roomStatus(readyRoom);
      lifeCtx.effect(() => webServer.register(roomRoute(prefix, config.allowedHosts, () => readyRoom()?.dir, () => join(worldDir, 'room'), { worldId, timeZone: config.timeZone })), 'dsh-world room route');

      let bridge: Bridge | undefined;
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
        } catch { return undefined; }
      }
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
        if (balcony || core.life() !== current || core.isDisposed() || hostAbort.signal.aborted) return balcony;
        const port = portOverride ?? savedBalconyPort();
        if (!port) return undefined;
        const channels = createChannelSessions({ ctx: lifeCtx, host, store, roomDir: options.roomDir, roomTitle: roomTitle(names()), agentPreset: config.agentPreset, channels: core.channels });
        const next = createBalcony({
          ctx: lifeCtx, worldId,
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
        try { await current?.stop(); }
        finally {
          balconyChannels?.stop();
          balconyChannels = undefined;
          faults.clear('balcony');
        }
      }

      let wechat: WechatModule | undefined;
      let adapter: AdapterSupervisor | undefined;
      let channels: ReturnType<typeof createChannelSessions> | undefined;
      let unregisterWechat: (() => void) | undefined;
      let unregisterWechatNews: (() => void) | undefined;
      let wechatClosing: Promise<void> = Promise.resolve();
      const wechatFailure = () => {
        const pending = wechat?.status().pendingInbound;
        if (!pending) return [];
        const messages = pending.items.map(({ chatId, messageId, error, retrying }) =>
          `微信「${chatId}」：消息 ${messageId} ${retrying ? '正在恢复入站投递' : '待核对'}${error ? `（${error}）` : ''}`);
        const remaining = pending.total - pending.items.length;
        if (remaining > 0) messages.push(`微信另有 ${remaining} 个聊天入站暂缓`);
        return messages;
      };
      async function startWechat(current: LifeRuntime): Promise<void> {
        if (wechat) return;
        await wechatClosing;
        if (wechat || core.life() !== current || core.isDisposed() || hostAbort.signal.aborted || !power.running() || !power.wechatEnabled()) return;
        const groupSessions = createChannelSessions({ ctx: lifeCtx, host, store, roomDir: options.roomDir, roomTitle: roomTitle(names()), agentPreset: config.agentPreset, channels: core.channels });
        channels = groupSessions;
        const recorder = createWechatRecorder(store, config.worldId, archiveSession);
        wechat = createWechatModule({
          ctx: lifeCtx, toolCatalog, worldId: config.worldId, timeZone: config.timeZone, inWorld: inWorldSession,
          home: identity => identity.conversationType === 'group' ? groupSessions.open(identity) : current.home(),
          midTurn: agent => current.isHome(agent.id), origin: () => host.origin(), file: join(worldDir, 'wechat.json'),
          incomingDir: join(worldDir, 'wechat-incoming'), allowedHosts: config.allowedHosts,
          settings: () => ({ contextMessages: power.wechatContext(), bufferSeconds: power.wechatBufferSeconds() }),
          voice: voice.pipeline,
          ...recorder,
          queuedMessage(id, chatId, text) {
            if (core.life() !== current || chatId !== power.wechatPartner()) return;
            current.contact?.queueOutgoing('wechat', id, text, Date.now());
          },
          partnerMessage(identity, text, sentAt) {
            if (core.life() === current) current.contact?.receive(identity, text, sentAt === undefined ? Date.now() : Date.parse(sentAt));
          },
          async receipt(receipt) {
            await recorder.receipt(receipt);
            if (core.life() === current) current.contact?.outgoingReceipt(receipt.id, receipt.status, Date.now());
          },
        });
        wechat.start();
        unregisterWechat = webServer.register(wechat.route);
        unregisterWechatNews = elsewhere.register(wechat.elsewhere);
        if (config.wechatAdapter?.python && config.wechatAdapter.config) {
          adapter = createAdapterSupervisor({ python: config.wechatAdapter.python, config: config.wechatAdapter.config, logFile: join(worldDir, 'wechat-adapter.log'), log: message => lifeCtx.logger.warn(message) });
          adapter.start();
        }
      }
      function stopWechat(): Promise<void> {
        unregisterWechat?.(); unregisterWechat = undefined;
        unregisterWechatNews?.(); unregisterWechatNews = undefined;
        const closingAdapter = adapter?.stop(); adapter = undefined;
        const closing = Promise.all([closingAdapter, wechat?.stop()]).then(() => {}); wechat = undefined;
        channels?.stop(); channels = undefined;
        return wechatClosing = closing;
      }

      let qqChannels: ReturnType<typeof createChannelSessions> | undefined;
      let unregisterQqNews: (() => void) | undefined;
      async function startQqNative(current: LifeRuntime): Promise<void> {
        const q: NonNullable<WorldConfig['qqNative']> = config.qqNative ?? {};
        if (qqNative || !power.qqEnabled()) return;
        try {
          const { createQqNativeModule } = await import('./ecosystem/qq-native/index.ts');
          if (qqNative || core.life() !== current || core.isDisposed() || hostAbort.signal.aborted || !power.running() || !power.qqEnabled()) return;
          const groupSessions = createChannelSessions({ ctx: lifeCtx, host, store, roomDir: options.roomDir, roomTitle: roomTitle(names()), agentPreset: config.agentPreset, channels: core.channels });
          qqChannels = groupSessions;
          qqNative = createQqNativeModule({
            ctx: lifeCtx, toolCatalog, worldId, timeZone: config.timeZone, inWorld: inWorldSession,
            roomDir: options.roomDir, isHome: id => current.isHome(id), sessionKey: id => store.channelKey(id),
            partnerMessage(identity, text, at) { if (core.life() === current) current.contact?.receive(identity, text, at); },
            partnerSent(text, at, proactive) { if (core.life() === current) current.contact?.sent('QQ', text, at, proactive); },
            async wakeForQzone() {
              if (core.life() !== current || !power.running() || !power.qqEnabled() || !current.cfcCanWake()) return false;
              return current.tell('QQ 空间有新互动，详见「别处的动静」。这是只读通知，无需对外回复。');
            },
            home: identity => usesQqHome(identity, q.bindHomeSession ?? 'owner', qqOwner()) ? current.home() : groupSessions.open(identity),
            voice: voice.pipeline,
            logger: lifeCtx.logger, stateFile: join(options.roomDir, '..', 'qq-native.json'),
            config: () => ({
              enabled: power.qqEnabled(), wsUrl: q.wsUrl ?? 'ws://127.0.0.1:3003', accessToken: q.accessToken ?? '',
              allowPrivate: q.allowPrivate ?? [], ownerQQ: q.ownerQQ ?? '', allowGroups: q.allowGroups ?? [],
              autoReply: q.autoReply ?? true, contextMessages: q.contextMessages ?? 6, batchQuietMs: q.batchQuietMs ?? 10_000, replyTimeoutMs: q.replyTimeoutMs ?? 10 * 60_000,
              groupTrigger: q.groupTrigger ?? 'mention', groupTriggers: q.groupTriggers ?? {}, groupKeywords: q.groupKeywords ?? [],
              mutedUntil: q.mutedUntil ?? '', forwardOwn: q.forwardOwn ?? true, ownerAlwaysReply: q.ownerAlwaysReply ?? false, splitSentences: q.splitSentences ?? false, aliases: q.aliases ?? {},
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
      function stopQqNative(): void {
        unregisterQqNews?.(); unregisterQqNews = undefined;
        qqNative?.stop(); qqNative = undefined;
        qqChannels?.stop(); qqChannels = undefined;
        faults.clear('qq');
      }

      let unregisterTelegramNews: (() => void) | undefined;
      let unregisterTelegramRoute: (() => void) | undefined;
      async function startTelegram(current: LifeRuntime): Promise<void> {
        if (telegram || !config.telegram?.enabled) return;
        try {
          const { createTelegramModule } = await import('./ecosystem/telegram/module.ts');
          if (telegram || core.life() !== current || core.isDisposed() || hostAbort.signal.aborted || !power.running() || !power.telegramEnabled() || !config.telegram?.enabled) return;
          telegram = createTelegramModule({
            ctx: lifeCtx, worldId, timeZone: config.timeZone,
            host, store, roomDir: options.roomDir, roomTitle: roomTitle(names()), agentPreset: config.agentPreset,
            channels: core.channels,
            home: () => current.home(), inWorld: inWorldSession,
            logger: lifeCtx.logger,
            config: () => resolveTelegramConfig(config.telegram),
            consoleEnabled: () => power.telegramEnabled(),
            stateFile: join(worldDir, 'telegram.json'),
            toolCatalog,
            voice: voice.pipeline,
            isHome: id => current.isHome(id),
            onFault: message => { if (message === undefined) faults.clear('telegram'); else faults.set('telegram', message); },
          });
          telegram.start();
          unregisterTelegramNews = elsewhere.register(telegram.elsewhere);
          unregisterTelegramRoute = webServer.register(telegramRoute(prefix, config.allowedHosts, () => telegram ? { status: telegram.status(), messages: telegram.recentMessages() } : null));
        } catch (error) {
          stopTelegram();
          faults.set('telegram', `Telegram 模块没能启动：${errorText(error)}`); lifeCtx.logger.error(error);
        }
      }
      function stopTelegram(): void {
        unregisterTelegramNews?.(); unregisterTelegramNews = undefined;
        unregisterTelegramRoute?.(); unregisterTelegramRoute = undefined;
        telegram?.stop(); telegram = undefined;
        faults.clear('telegram');
      }

      let computer: ComputerModule | undefined;
      foregroundActive = () => computer?.foregroundOn() === true;
      lifeRunning = () => !core.isDisposed() && power.running() && core.life() !== undefined;
      currentHomeId = () => core.life()?.snapshot().homeSessionId ?? core.storedHome();

      function stopComputer(): void { computer?.stop(); computer = undefined; faults.clear('computer-module'); faults.clear('computer-alarm'); }
      function reconcileComputer(): void {
        const wantBrowser = power.computerEnabled();
        const wantDesktop = power.desktopEnabled();
        if (!core.life() || (!wantBrowser && !wantDesktop)) { stopComputer(); return; }
        if (!computer) {
          try {
            computer = createComputerModule({
              worldDir, worldId: config.worldId, faults, store, archived: archiveSession,
              attachments: () => lifeCtx.get('attachments') as AttachmentStore | undefined,
              browserEnabled: wantBrowser,
              officialCua: { state: officialCua.state, recent: officialCua.recent, release: releaseHomeOfficialCua },
              companion: () => names().companion, notice: text => core.life()?.notice(text),
              onChanged: () => core.invalidateConsole(),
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

      let inbox: ReturnType<typeof startInbox> | undefined;
      function stopWorldInbox(): void { inbox?.stop(); inbox = undefined; faults.clear('inbox-module'); }
      function reconcileInbox(): void {
        if (!core.life() || !power.inboxEnabled() || inboxUnavailable()) { stopWorldInbox(); return; }
        if (inbox) return;
        try {
          inbox = startInbox({
            faults, timeZone: config.timeZone, tell: async text => await core.life()?.tell(text) ?? false,
            filter: power.inboxFilter,
            ignore: () => [...(wechat ? ['Weixin', 'WeChat', '微信'] : []), ...(qqNative ? ['QQ'] : [])],
          });
          faults.clear('inbox-module');
        } catch (error) { faults.set('inbox-module', `信箱没能启动：${errorText(error)}`); lifeCtx.logger.error(error); }
      }
      function inboxRow() {
        const reason = inboxUnavailable();
        return {
          available: !reason, ...(reason ? { reason } : {}), enabled: power.inboxEnabled(), running: inbox !== undefined,
          mode: power.inboxMode(), ignore: power.inboxIgnore(), allow: power.inboxAllow(), custom: power.inboxIgnoreCustom(), told: inbox?.status().told ?? [],
        };
      }
      const localModuleRows = (limits: ReturnType<typeof moduleLimits>) => {
        const official = officialCua.state();
        const desktopRunning = computer?.desktopOn() === true;
        const backend = computer?.desktopBackend() ?? (!power.desktopEnabled() ? 'off' : official === 'ready' ? 'official' : official === 'starting' ? 'starting' : 'off');
        return {
          inbox: inboxRow(),
          computer: { available: !limits.computer, ...(limits.computer ? { reason: limits.computer } : {}), enabled: power.computerEnabled(), running: computer?.browserOn() === true },
          desktop: {
            available: !limits.desktop, ...(limits.desktop ? { reason: limits.desktop } : {}),
            enabled: power.desktopEnabled(), running: desktopRunning,
            ...(official !== 'absent' ? { official } : {}),
            ...(backend !== 'off' ? { backend } : {}),
            ...(!limits.desktop && !foregroundSupported() ? { foregroundAvailable: false } : {}),
          },
        };
      };

      let cottage: CottageModule | undefined;
      let unregisterCottageNews: (() => void) | undefined;
      async function startCottage(): Promise<void> {
        if (cottage || !power.cottageEnabled()) return;
        const installed = room();
        if (!installed.current) { faults.set('cottage-module', '我的小屋开着，但小屋没装好或版本不对，请在「小屋」标签里安装或更新'); return; }
        try {
          const layout = await loadLayout(installedRoom(profileDir())!.dir);
          if (cottage || !power.cottageEnabled() || !core.life()) return;
          cottage = createCottageModule({
            worldDir, layout, timeZone: config.timeZone, partner: () => names().partner, isHome: id => core.isHome(id),
            onWeatherError: error => error ? faults.set('cottage-weather', error) : faults.clear('cottage-weather'),
          });
          unregisterCottageNews = elsewhere.register(cottage.elsewhere);
          faults.clear('cottage-module');
        } catch (error) { faults.set('cottage-module', `我的小屋没能打开：${errorText(error)}`); lifeCtx.logger.error(error); }
      }
      function stopCottage(): void {
        unregisterCottageNews?.(); unregisterCottageNews = undefined; cottage = undefined;
        faults.clear('cottage-module'); faults.clear('cottage-weather');
      }

      if (config.bridge) lifeCtx.effect(() => webServer.register(bridgeRoute(prefix, () => bridge, config.allowedHosts)), 'dsh-world bridge route');
      if (config.bridge) lifeCtx.effect(() => webServer.register(compactRoute(prefix, () => bridge, () => !power.running() || !core.life() ? '请先启动世界生活线' : homeApply.request('compact'), config.allowedHosts)), 'dsh-world compact route');

      onOfficialCuaChange = next => {
        if (computer) computer.syncOfficialCua(next);
        else reconcileComputer();
        core.invalidateConsole();
      };
      onOfficialCuaActivity = () => { core.invalidateConsole(); };
      lifeCtx.effect(() => () => {
        onOfficialCuaChange = undefined;
        onOfficialCuaActivity = undefined;
        foregroundActive = () => false;
        lifeRunning = () => false;
        currentHomeId = core.storedHome;
      }, 'dsh-world official cua console bridge');

      const starmap = createMemoryStarmap({ name: () => names().companion, readPersona: core.readPersona, find: core.memory.find, notes: core.notes.lines });
      const starmapRoute = memoryStarmapRoute(prefix, config.allowedHosts, starmap, undefined, memoryAccess);

      let desktopMutationSeq = 0;

      return {
        homeTools: {
          tools: () => cottage?.tools() ?? [],
          groups: () => [
            {
              id: 'computer',
              description: 'Browser, computer, and saved procedures',
              tools: agent => computer?.tools(agent) ?? [],
            },
            {
              id: 'listen_song',
              description: 'Listen to local music through audio measurements and spectral analysis',
              tools: () => senses.tools(),
              allowed: () => senses.tools().length > 0,
              beforeOpen(agent, tools) {
                const registry = agent.ctx.tools;
                if ('setRoot' in registry && 'get' in registry && typeof registry.get === 'function') {
                  const lookup = registry.get.bind(registry);
                  const conflict = tools.find(tool => lookup(tool.name, agent));
                  if (conflict) throw new Error(`听歌工具 ${conflict.name} 已被注册。若启用了独立 dsh-listen，请将 registerTools 设为 false，保留 World 工具组。`);
                }
              },
            },
          ],
          revision: agent => `${computer?.revision(agent) ?? 'off'}|${cottage ? 'cottage' : 'off'}|${senses.revision()}`,
        },
        async alarmFacts(now, since) {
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
          const groupSpoke = wechat?.groupSpokeSince(factsAt, since) || qqNative?.groupSpokeSince(factsAt, since) || telegram?.groupSpokeSince(factsAt, since);
          const facts = [cottage?.alarmFacts(factsAt), computerFacts].filter((v): v is string => Boolean(v));
          return { groupSpoke: Boolean(groupSpoke), facts, fault: computerFailed };
        },
        snapshotExtras: {
          wechat: () => wechat ? { ...wechat.status(), adapter: adapter?.status() ?? null, partner: power.wechatPartner() ?? null } : undefined,
          telegram: () => telegram?.status() ?? null,
          native: () => qqNative?.status() ?? null,
          balcony: () => balcony?.status() ?? null,
          balconyPort: savedBalconyPort,
          voice: () => voice.status(),
          modules: () => ({
            ...localModuleRows(moduleLimits(undefined, undefined, { officialCua: officialCua.state() })),
            listen: config.life ? senses.status() : undefined,
            voice: { available: true, enabled: power.voiceEnabled(), running: voice.status().running },
            wechat: { available: true, enabled: power.wechatEnabled(), running: wechat !== undefined },
            qq: { available: true, enabled: power.qqEnabled(), running: qqNative !== undefined },
            telegram: { available: config.telegram?.enabled === true && (config.telegram?.botToken ?? '').trim() !== '', enabled: power.telegramEnabled(), running: telegram?.isRunning() ?? false },
            cottage: { available: room().current, enabled: power.cottageEnabled(), running: cottage !== undefined },
            foreground: { available: foregroundSupported() && computer?.desktopOn() === true, enabled: computer?.foregroundOn() === true, running: computer?.foregroundOn() === true },
          }),
          room: () => ({ ...room(), weathers: [...Object.entries(WEATHERS), ['simulated', '自动模拟']], ...(cottage ? { life: cottage.view() } : {}) }),
          computer: () => computer?.status(),
        },
        extraFaults: () => [
          ...(adapter?.status().error ? [`微信适配器：${adapter.status().error}`] : []),
          ...wechatFailure(),
          ...(bridge?.faults() ?? []),
        ],
        extraConsoleRoute: starmapRoute,
        consoleActions: {
          listenInstall: () => {
            if (!config.life || hostAbort.signal.aborted || !core.life() || !power.running()) throw new Error('请先启动世界');
            const job = senses.install();
            core.invalidateConsole();
            void job.finally(() => core.invalidateConsole());
          },
          roomActivity: (client, sequence, active) => { const life = core.life(); if (life && power.running() && room().current) life.contact?.roomActivity(client, sequence, active, Date.now()); },
          bridgeLine: () => balcony?.commandLine() ?? '',
          setBridge: port => runBalconyOp(async () => {
            const life = core.life();
            if (!life || !power.running()) { power.setBalconyPort(port); core.invalidateConsole(); return null; }
            if (port === 0) { power.setBalconyPort(0); await stopBalcony(); core.invalidateConsole(); return null; }
            if (balcony) {
              await balcony.switchTo(port);
              power.setBalconyPort(port); faults.clear('balcony'); core.invalidateConsole();
              return balcony.status();
            }
            const startedBalcony = await startBalcony(life, port);
            power.setBalconyPort(port); core.invalidateConsole();
            return startedBalcony?.status() ?? null;
          }),
          async setModules(patch) {
            const life = core.life();
            const official = officialCua.state();
            const limits = moduleLimits(undefined, undefined, { officialCua: official });
            if (patch.computer === true && limits.computer) return limits.computer;
            if (patch.desktop === true && limits.desktop) return limits.desktop;
            if (patch.foreground === true && !foregroundSupported()) return '前台模式（管理员权限接管）目前只支持 Windows';
            const inboxLimit = patch.inbox === true ? inboxUnavailable() : undefined;
            if (inboxLimit) return inboxLimit;
            if (patch.cottage === true && !room().current) return '小屋还没装好，先在「小屋」标签里安装';
            if (patch.listen !== undefined && !config.life) return '听歌需要世界生活线';
            if (patch.telegram === true && config.telegram?.enabled !== true) return 'Telegram 未配置：先在配置里把 telegram.enabled 设为 true';
            if (patch.telegram === true && (config.telegram?.botToken ?? '').trim() === '') return 'Telegram 未配置：telegram.botToken 为空';
            const previousDesktop = power.desktopEnabled();
            const mutatesDesktop = patch.desktop !== undefined || patch.foreground !== undefined;
            const myDesktopSeq = mutatesDesktop ? ++desktopMutationSeq : desktopMutationSeq;
            power.setModules(patch);
            let activeFault: { slot: string; label: string } = { slot: 'modules', label: '模块' };
            const toggleOne = async (
              flag: boolean | undefined,
              slot: string,
              label: string,
              start: (cur: LifeRuntime) => Promise<void> | void,
              stop: () => Promise<void> | void,
              isRunning: () => boolean,
              fail?: string,
              clearSlot = false,
            ): Promise<string | undefined> => {
              if (flag === undefined) return undefined;
              activeFault = { slot, label };
              if (flag === false) await stop();
              else if (life) await start(life);
              if (clearSlot) faults.clear(slot);
              return flag && life && fail && !isRunning() ? fail : undefined;
            };
            const listenErr = await toggleOne(patch.listen, 'listen-song', '听歌模块', () => senses.start(), () => senses.stop(), () => senses.status().running, '听歌依赖未就绪，请查看健康状态');
            if (patch.listen === true && life) core.invalidateConsole();
            if (listenErr) return listenErr;
            if (patch.voice !== undefined) {
              if (patch.voice) {
                if (life) void voice.enable();
              } else {
                voice.disable();
              }
              core.invalidateConsole();
            }
            try {
              const err = await toggleOne(patch.inbox, 'inbox-module', '信箱模块', () => reconcileInbox(), () => reconcileInbox(), () => inbox !== undefined, '信箱没能启动，请查看健康状态')
                ?? await toggleOne(patch.wechat, 'wechat', '微信模块', startWechat, stopWechat, () => wechat !== undefined, undefined, true);
              if (err) return err;
              if (patch.computer !== undefined || patch.desktop !== undefined) {
                activeFault = { slot: 'computer-module', label: '电脑模块' };
                reconcileComputer();
                if (patch.computer === true && life && !computer?.browserOn()) return '我的浏览器模块没能启动，请查看健康状态';
                if (patch.desktop === true && patch.foreground !== true && life && !computer?.desktopOn()) {
                  if (foregroundSupported()) {
                    if (!previousDesktop && desktopMutationSeq === myDesktopSeq) { power.setModules({ desktop: false }); reconcileComputer(); }
                    return 'Windows 老后台模式已移除，请先在 DSH 设置中开启官方「电脑使用」，或直接切换到前台模式';
                  }
                  return '我用电脑没能打开，请查看健康状态';
                }
              }
              const cottageErr = await toggleOne(patch.cottage, 'cottage-module', '小屋模块', () => startCottage(), stopCottage, () => cottage !== undefined, '我的小屋没能打开，请查看健康状态');
              if (cottageErr) return cottageErr;
              if (patch.foreground !== undefined) {
                activeFault = { slot: 'computer-module', label: '前台模式' };
                const rollbackDesktop = () => { if (patch.desktop === true && !previousDesktop && desktopMutationSeq === myDesktopSeq) { power.setModules({ desktop: false }); reconcileComputer(); } };
                if (!life || !computer) { rollbackDesktop(); return !life ? '请先启动世界生活线' : '先打开「我用电脑」'; }
                const refused = await computer.setForeground(patch.foreground);
                if (refused) { if (patch.foreground === true) rollbackDesktop(); return refused; }
              }
              const channelErr = await toggleOne(patch.qq, 'qq', 'QQ 模块', startQqNative, stopQqNative, () => qqNative !== undefined, 'QQ 模块没能启动，请查看健康状态')
                ?? await toggleOne(patch.telegram, 'telegram', 'Telegram 模块', startTelegram, stopTelegram, () => telegram !== undefined, 'Telegram 模块没能启动，请查看健康状态');
              if (channelErr) return channelErr;
            } catch (error) {
              faults.set(activeFault.slot, `${activeFault.label}没能切换：${errorText(error)}`);
              lifeCtx.logger.error(error);
              return `切换失败：${errorText(error)}`;
            }
            finally { core.invalidateConsole(); }
            return undefined;
          },
          installRoom: async () => {
            try { await roomPackage.ensure(); faults.clear('room-install'); if (core.life()) await startCottage(); return undefined; }
            catch (error) { const message = `小屋安装失败：${errorText(error)}`; faults.set('room-install', message); return message; }
            finally { core.invalidateConsole(); }
          },
          uninstallRoom: async () => {
            try {
              if (power.cottageEnabled()) power.setModules({ cottage: false });
              stopCottage();
              await roomPackage.uninstall();
              faults.clear('room-install');
              faults.clear('cottage-module');
              return undefined;
            } catch (error) {
              const message = `小屋卸载失败：${errorText(error)}`;
              faults.set('room-install', message);
              return message;
            } finally { core.invalidateConsole(); }
          },
          setCottageWeather: weather => {
            if (weather !== 'simulated' && !isWeather(weather)) return `weather 只能是 ${Object.keys(WEATHERS).join('、')}、simulated`;
            if (!cottage) return '我还没住进小屋（在「接入」里打开「我住进小屋」，世界要在运行）';
            try { cottage.setWeather(weather); return undefined; }
            catch { return '小屋天气存档失败，未更改天气'; }
            finally { core.invalidateConsole(); }
          },
          showComputer: async () => {
            if (!computer || !computer.browserOn()) return '我的浏览器模块没有运行';
            try { await computer.show(); return undefined; } catch (error) { return `打不开我的浏览器：${errorText(error)}`; }
          },
          restartWechatAdapter: async () => { if (!adapter) return false; try { await adapter.restart(); } finally { core.invalidateConsole(); } return true; },
          setWechatSettings: next => { power.setWechat(next); core.invalidateConsole(); },
          setInboxSettings: next => { power.setInboxSettings(next); core.invalidateConsole(); },
        },
        async onLifeStart(runtime) {
          if (config.bridge) {
            const outlets = config.outlets.map(outlet => createOutlet(outlet, () => host.origin()));
            bridge = createBridge({ ctx: lifeCtx, prefix, home: () => runtime.home(), inWorld: inWorldSession, outlets, origin: () => host.origin(), file: join(worldDir, 'bridge.json'), name: names().companion });
            bridge.start();
          }
          void runBalconyOp(() => startBalcony(runtime)).catch(error => {
            faults.set('balcony', `阳台没能开起来：${errorText(error)}`);
            lifeCtx.logger.error(error);
          }).finally(() => core.invalidateConsole());
          if (power.wechatEnabled()) await startWechat(runtime);
          if (power.qqEnabled()) await startQqNative(runtime);
          if (power.telegramEnabled()) await startTelegram(runtime);
          if (core.isDisposed() || hostAbort.signal.aborted) return;
          reconcileComputer();
          reconcileInbox();
          await startCottage();
          void senses.start().finally(() => core.invalidateConsole());
          if (power.voiceEnabled()) void voice.enable();
        },
        async onLifeStop() {
          stopWorldInbox();
          bridge?.stop();
          const closingWechat = stopWechat();
          const closingBalcony = runBalconyOp(() => stopBalcony());
          stopQqNative();
          stopTelegram();
          const hadComputer = computer !== undefined;
          stopComputer();
          if (!hadComputer && power.desktopEnabled() && officialCua.ready()) void releaseHomeOfficialCua();
          stopCottage();
          senses.stop();
          voice.suspend();
          bridge = undefined;
          await Promise.all([closingWechat, closingBalcony]);
        },
      };
    },
  });
}
