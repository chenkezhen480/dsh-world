import { assistantInterrupted } from './assistantStream.ts';
import { replyText } from './channelDelivery.ts';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createMessage, createSystemMessage, createUserMessage, isAgentLoopRequest, type MessageId, type StreamChunk, type SystemMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionLogOffset, SessionSeq, type Session } from '@deepseek-ai/dsh-session';
import { appendPluginRecord, pluginRecordOf } from './hostContract.ts';
import type { RecentPrivateTurn } from './cfc/inlineScorer.ts';
import { cfcPartnerInput } from './cfc/partnerInput.ts';
import { conversationMessageRef, conversationTurnId, isOrdinarySession, type ConversationMessageRef } from './archive.ts';
import { compactsWhole, llmError } from './compaction.ts';
import { compactionFor } from './console/homeApply.ts';
import { errorText, Faults } from './faults.ts';
import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction';
import { createHistory, DELTA_MAX_TURNS, excludeCheckpointRecentRecords, excludePresentRecords, extractCheckpointRecentText, GROUP_PRIVACY, renderHistoryDelta, renderRecentMessages } from './history.ts';
import { createHistorySync } from './historySync.ts';
import { createWorldToolRegistry, memoryTools, noteTools } from './memoryTools.ts';
import { autoRecall, recallQuery, recallTriggerTool, RECALL_SOURCE, wikiAutoRecall } from './memoryRecall.ts';
import type { WikiTriggerEntry } from './wiki.ts';
import { wikiObservationTools } from './wikiObservations.ts';
import { blockShares, blockTurnLimit, notesSection, type MemoryBlockSetting } from './notes.ts';
import { createTimeNotice, createTimeNoticeMessage, isTimeContextSource } from './timeContext.ts';
import { noteRefusal } from './life/diary.ts';
import { createPromptSections, type WorldPromptAssemblies, type WorldPromptSource } from './promptSection.ts';
import { belongsToWorld, createSourceArchive, inWorld, sessionPreset } from './sourceArchive.ts';
import type { ArchiveStore } from './store.ts';
import type { WorldConfig } from './types.ts';
import { worldNames } from './worldPrompt.ts';
import { reassembleOnChange } from './worldScope.ts';
import { DEFAULT_COLD_HOURS, DEFAULT_MEMORY_BLOCK } from './worldSwitch.ts';

export type { WorldPromptSource } from './promptSection.ts';

const scopeChangedMessage = 'dsh-world: 世界权限已变化，已阻止携带旧世界上下文的请求，请重新发送。';
function scopeChanged(): StreamChunk {
  return { type: 'finish', reason: { kind: 'error', failure: {
    code: 'DSH_WORLD_SCOPE_CHANGED', message: scopeChangedMessage,
  } } };
}

const LOCAL_BYTE_GATE_ERROR = /bili_gate_|billion-context refused this request locally|local byte limit|request body.*exceed|http 422/i;
function formatOversizeError(message: string, requestMessages: readonly { source?: UserMessage['source']; content?: readonly { type: string; text?: string }[] }[]): string {
  const bytes = requestMessages.reduce((total, item) => {
    if (item.source?.kind !== memorySource || !item.content) return total;
    return total + item.content.reduce((sum, block) => sum + (block.type === 'text' && typeof block.text === 'string' ? Buffer.byteLength(block.text, 'utf8') : 0), 0);
  }, 0);
  const kb = (bytes / 1024).toFixed(1);
  if (LOCAL_BYTE_GATE_ERROR.test(message)) {
    return `dsh-world: 请求被本地网关/字节上限拒绝，未发给模型（本次注入记忆块约 ${kb} KB）。${message}`;
  }
  return `dsh-world: 模型总容量不足，完整近期记忆未被裁剪（本次注入记忆块约 ${kb} KB）。${message}`;
}

const memorySource = 'dsh-world-history';
const historyDeltaSource = 'dsh-world-history-delta';
/** Her mood snapshots, gone since 0.8.4; sessions from before keep theirs until they compact, and they stay world context. */
const moodSource = 'dsh-world-mood';
const cfcMoodSource = 'dsh-world-cfc-mood';
const cfcTriggerSource = 'dsh-world-cfc-trigger';
const MOOD_GONE = '【我的心情值】心情值不再记了：上面最后那条不会再更新，set_mood 也没有了。';
const elsewhereSource = 'dsh-world-elsewhere';
const turnPromptSource = 'dsh-world-turn-prompt';
/** Reminders she was once given to look older words up in her memory; the world prompt says it now, and old ones stay retired with a stopped world. */
const lookBackSource = 'dsh-world-look-back';
/** Her alarm as it is at this turn's first step: the facts that keep what she says about her time and what is scheduled together. */
const alarmStateSource = 'dsh-world-alarm-state';
const ALARM_STOPPED = '【我的闹钟】\n生活线已停止，上面的闹钟状态已撤回。';
const isRecall = (source: UserMessage['source'] | undefined, worldId?: string) => (source?.kind === memorySource || source?.kind === historyDeltaSource) && (worldId === undefined || source.worldId === undefined || source.worldId === worldId);
type RequestPosition = { turn: number; step: number };
const promptRecord = 'plugin:dsh-world/system-prompt';
const legacyPromptReset = 'plugin:dsh-world/legacy-prompt-reset';
interface WorldPromptIdentity { worldId: string; digest: string }
interface PromptRecord extends WorldPromptIdentity, RequestPosition {}
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    [promptRecord]: PromptRecord;
    [legacyPromptReset]: Record<string, never>;
  }
}
const digestPrompt = (text: string) => createHash('sha256').update(text).digest('hex');
function worldPromptDigest(message: SystemMessage): string | undefined {
  // On 0.3 a whole-prompt update may have a host notice before the actual persona section.
  const { sections } = message.source as { sections?: readonly { name: string; contentIndex?: number }[] };
  const section = sections?.find(entry => entry.name === 'deployment:persona-prefix' && entry.contentIndex !== undefined);
  const block = message.content[section?.contentIndex ?? 0];
  return block?.type === 'text' ? digestPrompt(block.text) : undefined;
}
type ChannelSource = Extract<UserMessage['source'], { kind: 'dsh-world-channel-context' | 'dsh-world-channel-outgoing' | 'dsh-world-wechat-outgoing' | 'dsh-world-wechat-delivery' }>;
const isChannelSource = (source: UserMessage['source'] | undefined): source is ChannelSource =>
  source?.kind === 'dsh-world-channel-context' || source?.kind === 'dsh-world-channel-outgoing' || source?.kind === 'dsh-world-wechat-outgoing' || source?.kind === 'dsh-world-wechat-delivery';

function recallNodes(session: Session, match: (source: UserMessage['source']) => boolean): SessionSeq[] {
  return session.surface.nodes.filter(seq => {
    const event = session.eventAt(seq);
    return event?.type === 'user/message' && match(event.data.source);
  });
}

/**
 * Empty system nodes retire old context from the model's view and preserve the original events.
 * On DSH 0.3+, a `system/message` whose `source.sections` is undefined marks the session's system prompt
 * for full rebuild, invalidating the prompt cache (#168). Only retiring an actual `system/message` should
 * trigger a rebuild; retiring non-system runtime notices passes `sections: []` (a no-op in DSH 0.3's projection).
 */
function retireContext(session: Session, retiring: readonly SessionSeq[], position: RequestPosition): void {
  for (const seq of retiring) {
    if (!session.surface.nodes.includes(seq)) continue;
    const retiringSystem = session.eventAt(seq)?.type === 'system/message';
    const message = retiringSystem
      ? createSystemMessage('')
      : createMessage({ role: 'system', content: [], source: { kind: 'system-prompt', sections: [] } as SystemMessage['source'] });
    session.append('system/message', { ...position, message }, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] });
  }
}

/** A session can outlive its world. Authorization returns false for a stopped world and undefined outside it. */
export function guardWorldContext(
  ctx: Context,
  promptAssemblies: WorldPromptAssemblies,
  authorize: (session: Session, worldId?: string) => symbol | false | undefined,
  hasWorldRoom: (session: Session) => boolean,
): void {
  const assemblies = new WeakMap<AbortSignal, WorldPromptIdentity & { token: symbol }>();
  const promptLogs = new WeakMap<Session, { nextSeq: number; pending?: PromptRecord; owners: Map<MessageId, WorldPromptIdentity>; reset: boolean; sawWorldContext: boolean }>();
  function promptLog(session: Session) {
    const log = promptLogs.get(session) ?? { nextSeq: 0, owners: new Map<MessageId, WorldPromptIdentity>(), reset: false, sawWorldContext: false };
    const end = session.seq;
    for (let from = log.nextSeq; from < end; from += 128) {
      for (const event of session.snapshotEvents(SessionLogOffset(from), SessionLogOffset(Math.min(from + 128, end)))) {
        if (event.type === 'step/start') delete log.pending;
        if (event.type === 'system/message' && log.pending && event.data.turn === log.pending.turn && event.data.step === log.pending.step) {
          if (worldPromptDigest(event.data.message) === log.pending.digest) {
            log.owners.set(event.data.message.id, { worldId: log.pending.worldId, digest: log.pending.digest });
          }
        }
        if (!log.reset && event.type === 'user/message') {
          const kind = event.data.source.kind;
          log.sawWorldContext ||= kind === memorySource || kind === historyDeltaSource || kind === moodSource || kind === cfcMoodSource || kind === cfcTriggerSource || kind === elsewhereSource || kind === lookBackSource || kind === alarmStateSource || kind === turnPromptSource || kind === RECALL_SOURCE || isChannelSource(event.data.source);
        }
        if (event.type === legacyPromptReset as string && pluginRecordOf(event)) log.reset = true;
        if (event.type !== promptRecord as string) continue;
        const data = pluginRecordOf(event)?.data as Partial<PromptRecord> | null | undefined;
        if (typeof data?.worldId === 'string' && typeof data.digest === 'string' && typeof data.turn === 'number' && typeof data.step === 'number') {
          log.pending = { worldId: data.worldId, digest: data.digest, turn: data.turn, step: data.step };
          log.reset = true;
        }
      }
    }
    log.nextSeq = end;
    promptLogs.set(session, log);
    return log;
  }
  // Old DSH logs contain a single rendered string with no section boundaries or saved world ownership.
  const needsLegacyReset = (session: Session, log: ReturnType<typeof promptLog>) =>
    !log.reset && (log.sawWorldContext || hasWorldRoom(session));
  function retiredPrompts(session: Session, log: ReturnType<typeof promptLog>, current: WorldPromptIdentity | undefined, reset: boolean): SessionSeq[] {
    if (!reset && !current && !log.owners.size) return [];
    return session.surface.nodes.filter(seq => {
      const event = session.eventAt(seq);
      if (event?.type !== 'system/message') return false;
      const digest = worldPromptDigest(event.data.message);
      if (digest === undefined) return false;
      if (reset) return true;
      const owner = log.owners.get(event.data.message.id);
      return current ? (owner?.digest ?? digest) !== current.digest || (!!owner && owner.worldId !== current.worldId) : !!owner;
    });
  }
  const revoked = (source: UserMessage['source'] | undefined, session: Session | undefined) => {
    if (source?.kind === cfcMoodSource || source?.kind === cfcTriggerSource) return !session || source.sessionId !== session.id || !authorize(session, source.worldId);
    if (source?.kind === memorySource || source?.kind === historyDeltaSource || source?.kind === moodSource || source?.kind === elsewhereSource || source?.kind === lookBackSource || source?.kind === alarmStateSource || source?.kind === turnPromptSource || source?.kind === RECALL_SOURCE) return !session || !authorize(session, source.worldId);
    if (isChannelSource(source)) {
      // An old context without an owner stays in the log, but cannot be replayed into any world.
      return !session || !source.worldId || !authorize(session, source.worldId);
    }
    return false;
  };
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const result = await next();
    if (context.signal && context.agent) {
      const prompt = promptAssemblies.get(context);
      if (prompt) assemblies.set(context.signal, { worldId: prompt.worldId, token: prompt.token, digest: digestPrompt(prompt.text.trim()) });
      else assemblies.delete(context.signal);
    }
    return result;
  }, { prepend: true });
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    const { session } = agent;
    const log = promptLog(session);
    // Some host versions assemble the request before newly admitted messages exist in the session log.
    const messages = decision.messages.filter(message => (!isChannelSource(message.source) && message.source.kind !== RECALL_SOURCE && message.source.kind !== cfcMoodSource && message.source.kind !== cfcTriggerSource) || !revoked(message.source, session));
    return messages.length !== decision.messages.length || retiredPrompts(session, log, assemblies.get(signal), needsLegacyReset(session, log)).length || recallNodes(session, source => revoked(source, session)).length
      ? { ...decision, messages, startsRequestSeries: true as const } : decision;
  });
  ctx.on('agent/request', ({ agent: { session }, turn, step, signal }, next) => {
    const prompt = assemblies.get(signal);
    const log = promptLog(session);
    const reset = needsLegacyReset(session, log);
    retireContext(session, [...retiredPrompts(session, log, prompt, reset), ...recallNodes(session, source => revoked(source, session))], { turn, step });
    // Record ownership before DSH commits the projected system message, including attempts that never reach a provider.
    if (prompt) appendPluginRecord(session, promptRecord, { worldId: prompt.worldId, digest: prompt.digest, turn, step });
    else if (reset) appendPluginRecord(session, legacyPromptReset, {});
    return next();
  });
  ctx.on('llm/stream', async function* (request, next) {
    const compaction = request.purpose === 'compaction';
    if (!compaction && !isAgentLoopRequest(request)) { yield* next(); return; }
    const session = request.sessionId ? ctx.get('sessions')?.get(request.sessionId) : undefined;
    const prompt = !compaction && request.signal ? assemblies.get(request.signal) : undefined;
    const scope = session && authorize(session, prompt?.worldId);
    const stalePrompt = !compaction && scope !== prompt?.token && (Boolean(prompt) || typeof scope === 'symbol');
    // Compaction can replay system messages before a resumed session has taken a new turn.
    const log = session && promptLog(session);
    const legacyCompaction = compaction && scope === undefined && session && log
      && needsLegacyReset(session, log) && request.messages.some(message => message.role === 'system' && message.content.length > 0);
    const unauthorizedPrompt = !!session && !!log?.owners.size && request.messages.some(message => {
      const owner = message.role === 'system' && log.owners.get(message.id);
      return !!owner && !authorize(session, owner.worldId);
    });
    const failure = { code: 'DSH_WORLD_SCOPE_CHANGED', message: legacyCompaction
      ? 'dsh-world: 会话仍带有旧版世界提示词。请先发送一条消息恢复 DSH 提示词，再压缩。'
      : compaction
        ? 'dsh-world: 世界已停止或会话已离开世界工作区，已取消压缩。'
        : scopeChangedMessage };
    if (stalePrompt || (compaction && scope === false) || legacyCompaction || unauthorizedPrompt || request.messages.some(message => revoked(message.source, session))) {
      yield { type: 'finish', reason: { kind: 'error', failure } } satisfies StreamChunk;
      return;
    }
    yield* next();
    if (compaction && session && scope && authorize(session, prompt?.worldId) !== scope) throw llmError(failure);
  });
}

/**
 * Per session: whether the memory block must be (re)built at the next step, whether this turn opened cold, and the
 * position and time of the latest request.
 */
interface MemoryState { reload: boolean; cold: boolean; position: RequestPosition; lastRequestAt?: number; inScope: boolean; restart: boolean; pendingIds?: Set<MessageId>; pendingDeltas?: Map<MessageId, () => void>; wikiTriggers?: readonly WikiTriggerEntry[]; retiring: SessionSeq[] }

/**
 * The memory line: her conversations are archived as they happen, and every world session gets a memory
 * block of the newest turns at its start, after each successful compaction and when it speaks again after being cold,
 * never in between, so it stays inside the provider-cached prefix. `home` archives the current home; `workspace` uses host membership. The memory block still
 * goes to every world session in her workspace (`inWorkspace`), independently of the archive scope.
 * Memory limits are read each time a block is built. A world without separate limits uses its original shared capacity.
 *
 * A session silent for `coldHours` (read at each turn start, default 24) is cold (#36): its provider cache has most
 * likely expired (DeepSeek clears an unused one "usually within a few hours to a few days", best effort), so its next
 * turn first summarizes the old conversation, then re-reads her memory block and prompt as a newly opened session
 * would: that first request misses the cache anyway, and every later step carries the summary instead of the whole old
 * conversation. A conversation in progress does not pause that long, so its cached prefix stays whole.
 *
 * A DSH restart is not a start: a session reopened with its block still on the surface keeps it (`keepsBlock`), and
 * whether it is cold is read from its log. The host holds a session's whole log in memory and never drops an event,
 * so a block read again on every restart was a copy of the newest turns added to that memory each time, and it made
 * the provider bill the conversation after the old block again.
 */
export function createWorldRuntime(ctx: Context, config: WorldConfig, store: ArchiveStore, world?: WorldPromptSource, memoryBlock: () => MemoryBlockSetting = () => DEFAULT_MEMORY_BLOCK, coldHours: () => number = () => DEFAULT_COLD_HOURS, now: () => number = Date.now) {
  if (config.archiveScope === 'workspace' && !world?.archiveSession) throw new Error('Workspace archive requires the host workspace selection');
  const archivedByScope = world?.archiveSession ?? ((sessionId: string) => config.archiveScope !== 'home' || !!world?.isHome(sessionId));
  /** False while some session's workspace was unknown (the host's workspace service was not up yet); `retryCatchUp` reads those later. */
  let undecided = false;
  /** Archiving never fails on unknown membership: the session waits, and what it said is read in order later. */
  const archived = (sessionId: string) => { try { return archivedByScope(sessionId); } catch { undecided = true; return false; } };
  const archive = createSourceArchive(ctx, config, store, archived, world?.channels);
  const history = createHistory(store);
  const names = () => world?.names?.() ?? world?.prompt.names ?? worldNames(config);
  const included = (session: Session) => inWorld(session, config, world?.inWorkspace);
  const timeNotice = createTimeNotice(config.timeZone);
  const ownMemory = (source: UserMessage['source'] | undefined) => isRecall(source, config.worldId);
  const faults = new Faults();
  const scopeToken = Symbol();
  const prompts = world && createPromptSections(config, world, scopeToken, { logger: ctx.logger });
  const memory = new WeakMap<Session, MemoryState>();
  const cfcTurn = new WeakMap<Session, {
    inputMessages: ConversationMessageRef[]; replyMessage?: ConversationMessageRef;
    channel: 'partner' | 'proactive' | 'alarm' | 'group'; triggerText: string; replyText?: string;
    recentTurns?: RecentPrivateTurn[]; preview?: string;
    triggerId?: string; spokeOut?: boolean; spokeOutText?: string; spokeToPartner?: boolean;
  }>();
  const pendingMoodConsume = new WeakMap<Session, { id: MessageId; consume: () => void }>();
  const service = world?.memory;
  const memoryOn = () => world?.memoryEnabled?.() !== false;
  const historySync = createHistorySync({ store, worldId: config.worldId, includes: archived, now });
  const inGroup = (session: Session) => store.channelType(session.id) === 'group';
  const notes = world?.notes;
  const tools = (service || world?.toolGuard) ? createWorldToolRegistry({
    tools: (inside, agent) => !memoryOn() ? [] : [
      ...(service ? memoryTools(service, inside, {
        worldId: config.worldId,
        images: () => ctx.get('attachments') as AttachmentStore | undefined,
        inGroup: () => inGroup(agent.session),
        // A tool runs inside the request that called it, so the latest request's turn is the one under way.
        turnId: () => { const state = memory.get(agent.session); return state && `${agent.session.id}:${state.position.turn}`; },
      }) : []),
      ...(service && world?.wikiObservations ? wikiObservationTools(world.wikiObservations, {
        inside,
        sessionId: agent.id,
        turnId: () => { const state = memory.get(agent.session); return state && `${agent.session.id}:${state.position.turn}`; },
      }) : []),
      ...(service && notes ? noteTools(notes, inside) : []),
      ...(service && world?.recallTriggers ? [recallTriggerTool(world.recallTriggers, inside)] : []),
    ],
    ...((notes || world?.toolGuard) ? {
      guard: execution =>
        (memoryOn() && notes ? noteRefusal(execution.name, execution.arguments, notes.file, execution.agent?.session.header.cwd ?? dirname(notes.file)) : undefined)
        ?? world?.toolGuard?.(execution),
    } : {}),
    inWorld: agent => !stopped && included(agent.session), faults, logger: ctx.logger,
  }) : undefined;
  /** The world's memory tools follow world membership, whatever the life line does. */
  const syncTools = (agent: Agent): boolean => !tools ? false : included(agent.session) ? tools.attach(agent) : tools.detach(agent);
  const disposers: (() => void)[] = [];
  let stopping: Promise<void> | undefined;
  let stopped = false;
  const catchUpController = new AbortController();
  const cancelCatchUp = () => catchUpController.abort();
  /**
   * Whether the session may carry her world: her preset, or a memory block inherited onto its surface (a delegated
   * child of her session). Everything else is never read from disk or tracked. The check stays in memory.
   */
  const mayCarryWorld = (session: Session) => belongsToWorld(session, config) || memory.has(session) || session.surface.nodes.some(seq => {
    const event = session.eventAt(seq);
    return event?.type === 'user/message' && ownMemory(event.data.source);
  });

  const blockScope = config.archiveScope ?? 'workspace';
  /** Reuse only a complete batch from this session, world and archive scope; legacy blocks are refreshed once. */
  function keepsBlock(session: Session): boolean {
    const blocks = recallNodes(session, source => source?.kind === memorySource);
    if (!blocks.length || blocks.length > 3) return false;
    let id: string | undefined;
    const parts = new Set<string>();
    for (const seq of blocks) {
      if (seq < session.inheritedEventCount) return false;
      const event = session.eventAt(seq);
      if (event?.type !== 'user/message') return false;
      const { source } = event.data;
      if (source.kind !== memorySource || source.worldId !== config.worldId || source.scope !== blockScope) return false;
      const { batch } = source;
      if (!batch?.id || batch.size !== blocks.length || (id !== undefined && id !== batch.id) || parts.has(batch.part)) return false;
      id = batch.id;
      parts.add(batch.part);
    }
    return true;
  }
  /** When the session last asked the model, from its log; undefined for one that never has. */
  function lastStepAt(session: Session): number | undefined {
    for (let seq = session.seq - 1; seq >= session.inheritedEventCount; seq--) {
      const event = session.eventAt(SessionSeq(seq));
      if (event?.type === 'step/start') return event.time;
    }
    return undefined;
  }
  function newMemoryState(session: Session): MemoryState {
    const inScope = included(session), lastRequestAt = lastStepAt(session);
    const reload = memoryOn() ? !keepsBlock(session) : recallNodes(session, source => isRecall(source)).length > 0;
    return {
      reload, cold: false, position: { turn: 1, step: 1 }, retiring: [], inScope, restart: !inScope && belongsToWorld(session, config),
      ...(lastRequestAt === undefined ? {} : { lastRequestAt }),
    };
  }
  /**
   * Archive failures never stop her talking: they stay in the health list, and what she said meanwhile is replayed
   * from the host's log, from the archive's last committed position, once a later replay succeeds.
   */
  async function archiveNow(sessionId: string): Promise<void> {
    if (!memoryOn()) return;
    if (archived(sessionId)) await faults.track(`archive:${sessionId}`, `会话 ${sessionId} 归档登记失败`, () => store.commitRecords([], store.progress(sessionId))).catch(() => {});
    await archive.schedule(sessionId).catch(() => {});
  }
  /**
   * Marks our recalled blocks on the surface for retirement. The empty system node that retires one is accepted by
   * the host only inside an open turn and step, which pre-step and attach are not, so `flushRetired` writes it from
   * the step's request hook, after the step has started and before the request is assembled (#22).
   */
  function retireMemory(session: Session, state: MemoryState, all = false): void {
    const found = recallNodes(session, all ? source => isRecall(source) : ownMemory);
    state.retiring = [...new Set([...state.retiring, ...found])];
    if (found.length) state.restart = true;
    state.reload = true; state.pendingIds = undefined;
  }
  /** Where memory blocks sit on a session's surface, for the log: positions and event types only, never message text. */
  function memoryNodesOn(session: Session): string {
    const found: string[] = [];
    for (const seq of session.surface.nodes) {
      const event = session.eventAt(seq);
      if (!event) continue;
      let message: ReturnType<Session['deriveEventMessage']>;
      try { message = session.deriveEventMessage(event); } catch { continue; }
      if (message?.source?.kind === memorySource) found.push(`#${seq}(${event.type})`);
    }
    return found.length ? found.slice(0, 8).join('、') + (found.length > 8 ? `…共 ${found.length} 个` : '') : '无';
  }
  /**
   * A session from before 0.8.4 still shows her last mood snapshot, which tells her to update it with set_mood, until it
   * compacts; it is told once, at a step's end, that this is over.
   */
  function moodGone(session: Session): UserMessage | undefined {
    const last = recallNodes(session, source => source?.kind === moodSource && source.worldId === config.worldId).at(-1);
    const event = last === undefined ? undefined : session.eventAt(last);
    if (event?.type !== 'user/message' || event.data.content.some(block => block.type === 'text' && block.text === MOOD_GONE)) return undefined;
    return createUserMessage({ content: [{ type: 'text', text: MOOD_GONE }], source: { kind: moodSource, form: 'snapshot', worldId: config.worldId } });
  }
  /**
   * News from elsewhere is an event, told once: at a turn's start it comes before the new message (what gathered
   * before it arrived), later in the turn at the step's end, ahead of the time.
   */
  function elsewhereMessage(session: Session): UserMessage | undefined {
    const news = world?.elsewhere?.take(session, new Date(now()));
    const text = news && inGroup(session) ? `${news}\n${GROUP_PRIVACY}` : news;
    return text === undefined ? undefined : createUserMessage({ content: [{ type: 'text', text }], source: { kind: elsewhereSource, form: 'notice', worldId: config.worldId } });
  }
  const turnNotice = (kind: typeof turnPromptSource | typeof lookBackSource | typeof alarmStateSource | typeof RECALL_SOURCE, text: string) =>
    createUserMessage({ content: [{ type: 'text', text }], source: { kind, form: 'notice', worldId: config.worldId } });
  /** What a snapshot already on the surface says, so one that still reads the same is not written again. */
  function noticeWords(session: Session, seq: SessionSeq): string {
    const event = session.eventAt(seq);
    if (event?.type !== 'user/message') return '';
    return event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
  }
  /**
   * Her alarm at a turn's first step. Updates append at the tail instead of replacing earlier nodes mid-history, so the
   * provider KV prefix cache stays intact (#196); an unchanged state writes nothing, and a stopped life line appends a
   * single withdrawal notice.
   */
  function alarmSnapshot(session: Session, head: UserMessage[]): void {
    const text = world?.alarmState?.();
    const shown = recallNodes(session, source => source?.kind === alarmStateSource);
    const previous = shown.length ? noticeWords(session, shown.at(-1)!) : undefined;
    // Still the truth she already has: say nothing, write nothing.
    if (text !== undefined && previous === text) return;
    if (text === undefined) {
      if (shown.length && previous !== ALARM_STOPPED) head.push(turnNotice(alarmStateSource, ALARM_STOPPED));
      return;
    }
    head.push(turnNotice(alarmStateSource, text));
  }
  function recentPartnerTurns(session: Session, currentTurnNum: number): RecentPrivateTurn[] {
    if (!world) return [];
    const recentTurns: RecentPrivateTurn[] = [];
    const priorTurns: Array<{ user: string; assistant: string }> = [];
    const minSeq = Math.max(session.inheritedEventCount, session.seq - 2000);
    let curTurn: { turn: number; userParts: string[]; assistant?: string } | undefined;
    for (let seq = session.seq - 1; seq >= minSeq; seq--) {
      const ev = session.eventAt(SessionSeq(seq));
      if (!ev) continue;
      if (ev.type === 'turn/end') {
        curTurn = ev.data.turn !== currentTurnNum && ev.data.reason.kind === 'completed'
          ? { turn: ev.data.turn, userParts: [] }
          : undefined;
      } else if (ev.type === 'turn/start') {
        if (curTurn && curTurn.turn === ev.data.turn && curTurn.userParts.length && curTurn.assistant) {
          priorTurns.unshift({ user: curTurn.userParts.join('\n'), assistant: curTurn.assistant });
          if (priorTurns.length >= 5) break;
        }
        curTurn = undefined;
      } else if (curTurn && ev.type === 'assistant/message'
          && !assistantInterrupted(ev.data) && !ev.data.message.content.some(b => b.type === 'tool-call')) {
        const txt = ev.data.message.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n').trim();
        if (txt && !curTurn.assistant) curTurn.assistant = txt;
      } else if (curTurn && ev.type === 'user/message' && ev.data.source.kind === 'user') {
        if (!cfcPartnerInput(session.id, ev.data.source, world)) { curTurn = undefined; continue; }
        const txt = ev.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n').trim();
        if (txt) curTurn.userParts.unshift(txt);
      }
    }
    for (const pair of priorTurns) {
      recentTurns.push({ role: 'user', text: pair.user });
      recentTurns.push({ role: 'assistant', text: pair.assistant });
    }
    return recentTurns;
  }

  function cfcMoodNotice(session: Session, state: MemoryState, step: number, messages: readonly UserMessage[], head: UserMessage[], tail: UserMessage[]): boolean {
    const inputs = messages.filter(message => message.source.kind === 'user');
    const alarmWake = !inputs.length && Boolean(world?.isHome(session.id))
      && messages.some(message => message.source.kind === 'dsh-world-life' && message.source.alarmWake);
    // A group or unknown participant may enter a shared home while the model waits on a tool.
    const privateChat = Boolean(world && !inGroup(session) && inputs.every(message => cfcPartnerInput(session.id, message.source, world)));
    if (step !== 1 && privateChat && !alarmWake) return false;
    pendingMoodConsume.delete(session);
    const old = recallNodes(session, source => source.kind === cfcMoodSource);
    // Keep prior mood nodes in place on private/alarm turns so the prefix cache holds (#196);
    // still retire them when crossing into a group or unverified speaker so private context never leaks.
    const retired = old.length > 0 && !privateChat;
    if (retired) state.retiring = [...new Set([...state.retiring, ...old])];
    const kind = step === 1 && inputs.length && privateChat ? 'chat'
      : alarmWake && world && !inGroup(session) ? 'alarm' : undefined;
    if (!kind) return retired;
    const notice = world?.cfc?.moodNotice?.(kind);
    if (notice?.text) {
      const message = createUserMessage({ content: [{ type: 'text', text: notice.text }], source: {
        kind: cfcMoodSource, form: 'notice', worldId: config.worldId, sessionId: session.id,
      } });
      (kind === 'chat' ? head : tail).push(message);
      if (notice.consume) pendingMoodConsume.set(session, { id: message.id, consume: notice.consume });
    }
    return retired;
  }
  /** The turn is already open when the first pre-step runs. Do not find words from that same turn. */
  function currentTurnId(session: Session): string | undefined {
    for (let seq = session.seq - 1; seq >= session.inheritedEventCount; seq--) {
      const event = session.eventAt(SessionSeq(seq));
      if (event?.type === 'turn/start') return `${session.id}:${event.data.turn}`;
    }
  }
  function flushRetired(session: Session, state: MemoryState, position: RequestPosition): void {
    const retiring = state.retiring; state.retiring = [];
    retireContext(session, retiring, position);
  }
  async function attach(agent: Agent): Promise<void> {
    const { session } = agent;
    if (memory.has(session) || !mayCarryWorld(session)) return;
    // Retiring writes a system/message, which the host only accepts inside an open turn and step; attach runs
    // between turns, so an out-of-scope block is retired by the next pre-step (before any request) instead (#22).
    memory.set(session, newMemoryState(session));
    if (included(session)) await archiveNow(session.id);
  }
  function refreshContext(session: Session): void {
    const state = memory.get(session);
    if (state) { state.reload = true; state.wikiTriggers = undefined; }
    prompts?.refresh(session);
  }
  /** Retire old blocks, then admit fresh memory through the host's normal append path (#21). The caller checks the scope after the wait. */
  /**
   * A cold turn's first step summarizes the old conversation before anything is admitted, so the host's own context
   * admission sees the compacted surface. Only the tool-free compaction can do this inside a turn; without it, or when it
   * fails, the memory block and prompt are still rebuilt and the failure shows in health.
   */
  async function compactCold(agent: Agent, step: number, pending: number, signal: AbortSignal): Promise<void> {
    const state = memory.get(agent.session);
    if (!state?.cold) return;
    state.cold = false;
    if (step !== 1 || !pending || signal.aborted || !included(agent.session)) return;
    const engine = compactionFor(ctx, agent);
    if (!compactsWhole(engine)) return;
    await faults.track(`cold:${agent.id}`, `会话 ${agent.id} 久未开口后的压缩失败，已改为只重读记忆块和人设`, async () => { await engine.compactWhole(agent, signal); }).catch(() => {});
  }
  /** One snapshot for both catalogs; a directory failure leaves the chat part of the block available. */
  async function memoryCatalogs(): Promise<string[]> {
    if (!service) return [];
    try {
      const { wiki, diary } = await service.catalogs();
      for (const [key, label, result] of [['wiki', '认识页', wiki], ['diary-catalog', '日记', diary]] as const) {
        if (result.failure) faults.set(key, `${label}没能全部读到：${result.failure}`); else faults.clear(key);
      }
      faults.clear('memory-catalogs');
      return [wiki.text, diary.text].filter((text): text is string => Boolean(text));
    } catch (error) { faults.set('memory-catalogs', `记忆目录没能读出来：${errorText(error)}`); return []; }
  }
  /** Her notes; a file that cannot be read is a fault, and its places in the block go to turns meanwhile. */
  async function noteLines(): Promise<string[]> {
    if (!world?.notes) return [];
    try { const lines = await world.notes.lines(); faults.clear('note'); return lines; }
    catch (error) { faults.set('note', `笔记没能读出来：${errorText(error)}`); return []; }
  }
  /** Older-first budget trimming can drop chat alone, then the catalog, without dropping notes with them. */
  async function freshBlock(session: Session): Promise<{ blocks: UserMessage[]; syncedSeq: number; syncedAt: number; messageIds: string[] }> {
    // Capture the archive watermark before reading so turns committed concurrently are never skipped by delta sync.
    const syncedSeq = store.lastSequence(), syncedAt = now();
    // The reads are independent, and the first step waits for all of them.
    // Skip messages already visible on the session surface before slicing so long sessions still backfill cross-session history.
    const surface = session.deriveMessages();
    const present = new Set(surface.map(message => message.id));
    const latestCheckpoint = [...surface].reverse().find(message => message.role === 'user' && message.source && isCompactCheckpointSource(message.source));
    const checkpointRecentText = latestCheckpoint
      ? extractCheckpointRecentText(latestCheckpoint.content.flatMap(block => block.type === 'text' ? [block.text] : []))
      : undefined;
    const setting = memoryBlock();
    const [allMessages, catalogs, notes] = await Promise.all([history.loadRecentMessages(blockTurnLimit(setting), archivedByScope, present), memoryCatalogs(), noteLines()]);
    const shares = blockShares(setting, notes.length);
    const shown = shares.notes ? notes.slice(-shares.notes) : [], recent = allMessages.slice(0, shares.turns);
    const visibleMessages = excludeCheckpointRecentRecords(excludePresentRecords(recent, present), session.id, checkpointRecentText);
    const rendered = renderRecentMessages(visibleMessages, config.timeZone, names(), { homeOnly: config.archiveScope === 'home', partnerAccounts: world?.partnerAccounts?.(), lookBack: Boolean(service), ...(world?.channels ? { channels: world.channels } : {}) });
    const sections = [
      ['chat', rendered],
      ['catalog', catalogs.join('\n\n')],
      ['notes', shown.length && world?.notes ? notesSection(shown, world.notes.file) : ''],
    ] as const;
    const presentSections = sections.filter(([, text]) => text);
    const id = randomUUID(), size = presentSections.length;
    const privacy = inGroup(session) ? `\n\n${GROUP_PRIVACY}` : '';
    const blocks = presentSections.map(([part, text]) => createUserMessage({
      content: [{ type: 'text', text: text + privacy }],
      source: { kind: memorySource, form: 'recall', worldId: config.worldId, scope: blockScope, syncedSeq, syncedAt, batch: { id, size, part } },
    }));
    const messageIds = visibleMessages.map(message => message.sourceMessageId);
    return { blocks, syncedSeq, syncedAt, messageIds };
  }
  async function historyDelta(session: Session): Promise<{ message?: UserMessage; commit(): void }> {
    const limit = blockTurnLimit(memoryBlock());
    if (limit <= 0) return { commit() {} };
    const present = new Set(session.deriveMessages().map(message => message.id));
    const prepared = await historySync.prepare(session, present);
    if (!prepared.turns.length) return { commit: prepared.commit };
    const rendered = renderHistoryDelta(prepared.turns, config.timeZone, names(), {
      homeOnly: config.archiveScope === 'home',
      partnerAccounts: world?.partnerAccounts?.(),
      lookBack: Boolean(service),
      ...(world?.channels ? { channels: world.channels } : {}),
      maxTurns: Math.min(DELTA_MAX_TURNS, limit),
    });
    if (!rendered) return { commit: prepared.commit };
    const text = inGroup(session) ? `${rendered}\n\n${GROUP_PRIVACY}` : rendered;
    return {
      message: createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: historyDeltaSource, form: 'recall', worldId: config.worldId, syncedSeq: prepared.syncedSeq, syncedAt: prepared.syncedAt },
      }),
      commit: prepared.commit,
    };
  }
  /** Reads what the first catch-up had to leave, once the host can say which sessions belong to her. */
  async function retryCatchUp(): Promise<void> {
    if (!undecided || !memoryOn()) return;
    undecided = false;
    await archive.catchUp(catchUpController.signal);
  }

  let disposeTimeNotice: (() => void) | undefined;
  /** The clock prepends its pre-step listener. Install ours after prompt assembly, just before pre-step. */
  function prependTimeNotice(): void {
    disposeTimeNotice?.();
    disposeTimeNotice = ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
      const decision = await next();
      if (stopped || decision.kind !== 'enter' || signal.aborted || !included(agent.session)) return decision;
      const messages = decision.messages.filter(message => {
        if (isTimeContextSource(message.source)) return false;
        if (world?.suppressStepMessage?.(agent, message) === true) return false;
        return true;
      });
      if (step !== 1 || !messages.length) return messages.length === decision.messages.length ? decision : { ...decision, messages };
      const sample = decision.messages.find(message => isTimeContextSource(message.source));
      const time = sample ? timeNotice(sample) : createTimeNoticeMessage(new Date(now()), config.timeZone);
      return { ...decision, messages: [...messages, time] };
    }, { prepend: true });
  }

  /** `fresh` is set when resuming a paused world and skips what was said during the pause. */
  async function start({ fresh = false, resumeAt }: { fresh?: boolean; resumeAt?: number | undefined } = {}): Promise<void> {
    try {
      if (fresh || resumeAt !== undefined) archive.resumeAt(resumeAt ?? Date.now(), fresh);
      prependTimeNotice();
      disposers.push(() => disposeTimeNotice?.());
      disposers.push(ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
        const result = await next();
        if (!stopped && agent && included(agent.session)) prependTimeNotice();
        return result;
      }));
      disposers.push(ctx.on('session/event', (session, event) => {
        if (event.type === 'user/message') {
          const pending = pendingMoodConsume.get(session);
          if (pending?.id === event.data.id) {
            pendingMoodConsume.delete(session);
            pending.consume();
          }
          const tracked = cfcTurn.get(session);
          if (tracked && (event.data.source.kind === 'dsh-world-channel-outgoing' || event.data.source.kind === 'dsh-world-wechat-outgoing')) {
            tracked.spokeOut = true;
            const outIdentity = 'identity' in event.data.source ? event.data.source.identity : undefined;
            const accounts = world?.partnerAccounts?.();
            const isPartnerOut = tracked.channel !== 'group'
              && !!outIdentity && outIdentity.conversationType === 'private'
              && accounts?.has(`${outIdentity.channel}:${outIdentity.conversationId}`) === true;
            if (isPartnerOut) tracked.spokeToPartner = true;
            const outMessages = 'messages' in event.data.source && Array.isArray(event.data.source.messages)
              ? replyText(event.data.source.messages).trim()
              : '';
            const outText = outMessages || event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
            if (outText) tracked.spokeOutText = [tracked.spokeOutText, outText].filter(Boolean).join('\n');
          }
          if (tracked && event.data.source.kind === 'user') {
            if (tracked.triggerId) {
              if (tracked.spokeOut || tracked.replyText) world?.cfc?.settleTrigger?.(tracked.triggerId, 'sent');
              else world?.cfc?.cancelTrigger?.(tracked.triggerId);
            }
            if (!world) {
              cfcTurn.delete(session);
            } else if (world.isHome(session.id) && !inGroup(session) && cfcPartnerInput(session.id, event.data.source, world)) {
              // Collect admitted messages once, including steering between tool steps.
              const text = event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
              const previous = tracked.channel === 'partner' ? tracked.triggerText : '';
              const { triggerId: _drop, spokeOut: _spoke, spokeOutText: _spokeText, spokeToPartner: _stp, ...rest } = tracked;
              cfcTurn.set(session, {
                ...rest, channel: 'partner', replyText: undefined, replyMessage: undefined,
                triggerText: [previous, text].filter(Boolean).join('\n'),
                inputMessages: [...tracked.inputMessages, conversationMessageRef(config.worldId, session.id, event)],
              });
            } else {
              const text = event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
              const previous = tracked.channel === 'group' ? tracked.triggerText : '';
              const { triggerId: _drop, spokeOut: _spoke, spokeOutText: _spokeText, spokeToPartner: _stp, ...rest } = tracked;
              cfcTurn.set(session, {
                ...rest, channel: 'group', replyText: undefined, replyMessage: undefined,
                triggerText: [previous, text].filter(Boolean).join('\n'),
                inputMessages: [...tracked.inputMessages, conversationMessageRef(config.worldId, session.id, event)],
              });
            }
          }
        }
        if (event.type === 'assistant/message') {
          const tracked = cfcTurn.get(session);
          if (tracked && !assistantInterrupted(event.data) && !event.data.message.content.some(block => block.type === 'tool-call')) {
            const text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
            if (text) {
              tracked.replyText = text;
              tracked.replyMessage = conversationMessageRef(config.worldId, session.id, event);
            }
          }
        }
        if (event.type === 'turn/end') {
          const tracked = cfcTurn.get(session);
          cfcTurn.delete(session);
          pendingMoodConsume.delete(session);
          const completed = event.data.reason.kind === 'completed' && !stopped && included(session);
          const observedText = tracked?.spokeOutText && tracked.replyText
            ? `${tracked.spokeOutText}\n${tracked.replyText}`
            : (tracked?.spokeOutText || tracked?.replyText);
          if (!tracked) {
            // Untracked turn.
          } else if (!completed || !observedText) {
            if (tracked.triggerId) {
              world?.cfc?.settleTrigger?.(tracked.triggerId, !completed ? 'cancelled' : 'silent');
            }
          } else {
            const routed = session.requestHeader()?.config;
            const toPartner = tracked.channel === 'partner' || tracked.channel === 'proactive' || Boolean(tracked.spokeToPartner);
            const recentTurns = toPartner
              ? (tracked.recentTurns ?? recentPartnerTurns(session, event.data.turn))
              : [];
            const started = world?.cfc?.observeOutput?.({
              sourceSessionId: session.id, turnId: conversationTurnId(session.id, event.data.turn),
              inputMessages: tracked.inputMessages, replyMessage: tracked.replyMessage,
              kind: tracked.channel === 'partner' ? 'chat' : tracked.channel,
              channel: tracked.channel,
              ...(tracked.triggerId ? { triggerId: tracked.triggerId } : {}),
              ...(toPartner ? { toPartner: true } : {}),
              triggerText: tracked.triggerText, replyText: observedText,
              ...(recentTurns.length ? { recentTurns } : {}),
              ...(routed?.provider && routed.model ? { provider: routed.provider, model: routed.model } : {}),
            });
            if (tracked.triggerId && started === undefined) {
              world?.cfc?.settleTrigger?.(tracked.triggerId, 'sent');
            }
          }
        }
        if (event.type === 'agent-preset/selected') {
          const agent = ctx.agents.get(session.id);
          if (agent) { prompts?.add(agent); syncTools(agent); }
        }
        const state = memory.get(session);
        const compacted = event.type === 'compaction/end' && event.data.error === undefined;
        if (state?.pendingIds && event.type === 'user/message' && state.pendingIds.delete(event.data.id) && !state.pendingIds.size) {
          state.reload = false; state.pendingIds = undefined;
        }
        if (state?.pendingDeltas) {
          if (event.type === 'user/message') {
            const commitDelta = state.pendingDeltas.get(event.data.id);
            if (commitDelta) { state.pendingDeltas.delete(event.data.id); commitDelta(); }
          } else if (event.type === 'turn/end') {
            state.pendingDeltas.clear();
          }
        }
        if (state && compacted) world?.elsewhere?.retell(session);
        // The host assembles the system prompt after turn/start, so a cold session's first request already has both.
        const cold = !!state && event.type === 'turn/start' && state.lastRequestAt !== undefined && now() - state.lastRequestAt >= coldHours() * 60 * 60_000;
        if (cold) state.cold = true;
        if (compacted || cold) refreshContext(session);
        if (!isOrdinarySession(session.header) || !memoryOn()) return;
        archive.observe(session.id, event);
        if (event.type === 'assistant/message' || event.type === 'turn/end' || event.type === 'turn/start' || event.type === 'compaction/end' || (event.type === 'user/message' && event.data.source.kind === 'user')) void archive.schedule(session.id).catch(() => {});
      }));
      // The host fails the whole session creation when a creation listener rejects, leaving an empty session behind on
      // every retry (#27); attach never rejects, and its archive failures stay in the health list.
      disposers.push(ctx.on('agent/created', ({ agent }) => {
        prompts?.add(agent); syncTools(agent);
        void attach(agent);
        return undefined;
      }));
      if (prompts) disposers.push(ctx.on('agent/disposed', ({ agent }) => prompts.forget(agent)));
      if (tools) {
        disposers.push(reassembleOnChange(ctx, syncTools));
        disposers.push(ctx.on('agent/pre-step', ({ agent }, next) => { syncTools(agent); return next(); }, { prepend: true }));
        disposers.push(ctx.on('agent/disposed', ({ agent }) => tools.forget(agent)));
      }
      // Admitted ahead of the step's new input; the host's own admission order (contexts, time-context last) is kept.
      disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
        await compactCold(payload.agent, payload.step, payload.messages.length, payload.signal);
        let decision = await next();
        const { agent, step, signal } = payload;
        // An empty first step ends the turn; any later step runs anyway, so adding to it is safe.
        if (decision.kind !== 'enter' || (step === 1 && !decision.messages.some(message => !isTimeContextSource(message.source))) || signal.aborted || !mayCarryWorld(agent.session)) return decision;
        if (prompts?.takeRestart(agent.session)) decision = { ...decision, startsRequestSeries: true };
        await attach(agent);
        const state = memory.get(agent.session)!;
        const leave = () => {
          if (state.inScope) world?.elsewhere?.retell(agent.session);
          state.restart ||= state.inScope; state.inScope = false;
          retireMemory(agent.session, state);
          const restart = state.restart; state.restart = false;
          return restart ? { ...decision, startsRequestSeries: true as const } : decision;
        };
        if (!included(agent.session)) return leave();
        state.inScope = true;
        await archiveNow(agent.id); signal.throwIfAborted();
        if (!included(agent.session)) return leave();
        const news = elsewhereMessage(agent.session), gone = moodGone(agent.session);
        const startsChat = step === 1 && decision.messages.some(message => message.source?.kind === 'user');
        const turnPrompt = startsChat && world?.turnPrompt?.();
        const head: UserMessage[] = [];
        let delta: { message?: UserMessage; commit(): void } | undefined;
        if (step === 1 && !state.reload && memoryOn()) {
          await faults.track(`memory-delta:${agent.id}`, `会话 ${agent.id} 跨会话增量记忆读取失败`, async () => { delta = await historyDelta(agent.session); }).catch(() => {});
          signal.throwIfAborted();
          if (stopped || !included(agent.session)) return leave();
        }
        let recall: UserMessage | undefined;
        if (step === 1 && service && (world?.recallTriggers || service.wiki.dir)) {
          // Leave prior recall previews in place so the prefix cache stays intact (#196).
          if (memoryOn() && world?.autoRecallEnabled?.() !== false) {
            const text = decision.messages.filter(message => message.source?.kind === 'user')
              .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n');
            try {
              const manualQuery = text.trim() && world?.recallTriggers ? recallQuery(text, world.recallTriggers.all()) : undefined;
              // Pin wiki trigger clues per session refresh so mid-session 目录.md edits don't drift before refresh.
              const wikiEntries = text.trim() && service.wiki.dir
                ? (state.wikiTriggers ??= await service.wiki.triggers())
                : [];
              const result = wikiEntries.length
                ? await wikiAutoRecall(text, wikiEntries, manualQuery, service, currentTurnId(agent.session), inGroup(agent.session))
                : manualQuery !== undefined
                  ? await autoRecall(service, manualQuery, currentTurnId(agent.session), inGroup(agent.session))
                  : undefined;
              if (result !== undefined && !stopped && included(agent.session) && !signal.aborted) recall = turnNotice(RECALL_SOURCE, result);
              faults.clear(`auto-recall:${agent.id}`);
            } catch (error) {
              if (!stopped && included(agent.session) && !signal.aborted) {
                // A failed automatic lookup must not block the conversation or imply an empty memory.
                faults.set(`auto-recall:${agent.id}`, `自动联想没能完成：${errorText(error)}`);
              }
            }
            signal.throwIfAborted();
            if (stopped || !included(agent.session)) return leave();
          } else {
            faults.clear(`auto-recall:${agent.id}`);
          }
        }
        const withRecall = (value: typeof decision): typeof decision => value.kind === 'enter' && recall && !stopped && included(agent.session)
          ? { ...value, messages: [...value.messages, recall] } : value;
        if (turnPrompt) head.push(turnNotice(turnPromptSource, `【每轮提示】\n${turnPrompt}`));
        if (news && step === 1) head.push(news);
        if (delta?.message && step === 1) head.push(delta.message);
        if (step === 1) alarmSnapshot(agent.session, head);
        const users = decision.messages.filter(message => message.source.kind === 'user');
        if (world && step === 1) {
          cfcTurn.delete(agent.session);
          const homePrivate = world.isHome(agent.id) && !inGroup(agent.session);
          const triggers = homePrivate ? decision.messages.flatMap(message => message.source.kind === cfcTriggerSource &&
            message.source.worldId === config.worldId && message.source.sessionId === agent.id ? [message.source.triggerId] : []) : [];
          const cfcLive = Boolean(world.cfcHost && (world.cfcHostActive?.() ?? true));
          if (homePrivate) {
            if ((users.length || !cfcLive) && triggers.length) {
              for (const trigger of triggers) world.cfc?.cancelTrigger?.(trigger);
              decision = { ...decision, messages: decision.messages.filter(message => message.source.kind !== cfcTriggerSource) };
            } else if (cfcLive && !users.length && triggers.length) {
              // Run proactive wakes as normal tool-enabled turns; cancel any extras if multiple coalesced.
              const [primary, ...extras] = triggers;
              for (const extra of extras) world.cfc?.cancelTrigger?.(extra);
              world.cfc?.startTrigger?.(primary!);
              const triggerText = decision.messages
                .filter(message => message.source.kind === cfcTriggerSource)
                .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
                .join('\n').trim();
              cfcTurn.set(agent.session, { channel: 'proactive', triggerText, inputMessages: [], triggerId: primary });
            } else if (cfcLive && users.length >= 1 && !triggers.length && users.every(message => cfcPartnerInput(agent.id, message.source, world))) {
              cfcTurn.set(agent.session, { channel: 'partner', triggerText: '', inputMessages: [] });
            } else if (cfcLive && !users.length && !triggers.length && decision.messages.some(message => message.source.kind === 'dsh-world-life')) {
              const alarmText = decision.messages
                .filter(message => message.source.kind === 'dsh-world-life')
                .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
                .join('\n').trim();
              cfcTurn.set(agent.session, { channel: 'alarm', triggerText: alarmText, inputMessages: [] });
            } else if (cfcLive && users.length >= 1 && !triggers.length) {
              cfcTurn.set(agent.session, { channel: 'group', triggerText: '', inputMessages: [] });
            }
          } else if (cfcLive && users.length >= 1) {
            cfcTurn.set(agent.session, { channel: 'group', triggerText: '', inputMessages: [] });
          }
          // Leave prior proactive triggers in place so the prefix cache holds (#196); compaction strips them.
        } else if (world && step > 1) {
          const tracked = cfcTurn.get(agent.session);
          if (tracked && decision.messages.some(m => m.source.kind === 'dsh-world-channel-outgoing' || m.source.kind === 'dsh-world-wechat-outgoing')) {
            // Mark external delivery before DSH emits a co-admitted steering user/message in the same step.
            tracked.spokeOut = true;
          }
        }
        const tail: UserMessage[] = [...(news && step > 1 ? [news] : []), ...(gone ? [gone] : [])];
        if (cfcMoodNotice(agent.session, state, step, decision.messages, head, tail)) decision = { ...decision, startsRequestSeries: true };
        if (head.length || tail.length) decision = { ...decision, messages: [...head, ...decision.messages, ...tail] };
        if (!state.reload) {
          // Commit delta watermarks only once the delta message is logged in the session, so an aborted step never skips it.
          if (delta?.message) {
            state.pendingDeltas ??= new Map();
            state.pendingDeltas.set(delta.message.id, delta.commit);
          } else {
            delta?.commit();
          }
          return withRecall(decision);
        }
        if (!memoryOn()) {
          const hadRecall = recallNodes(agent.session, source => isRecall(source)).length > 0;
          retireMemory(agent.session, state, true);
          state.reload = false;
          state.pendingIds = undefined;
          return hadRecall ? { ...decision, startsRequestSeries: true as const } : decision;
        }
        // Build before retiring anything. If loading fails the previous batch stays, and the next step retries.
        let built: { blocks: UserMessage[]; syncedSeq: number; syncedAt: number; messageIds: string[] } | undefined;
        await faults.track(`memory:${agent.id}`, `会话 ${agent.id} 记忆刷新失败`, async () => { built = await freshBlock(agent.session); }).catch(() => {});
        if (!included(agent.session)) return leave();
        signal.throwIfAborted();
        if (!built) return withRecall(decision);
        const { blocks, syncedSeq, syncedAt, messageIds } = built;
        // An entering session may also carry an inherited batch from another world.
        retireMemory(agent.session, state, true);
        historySync.markSynced(agent.session, syncedSeq, syncedAt, messageIds);
        if (!blocks.length) { state.reload = false; return withRecall(decision); }
        state.pendingIds = new Set(blocks.map(block => block.id));
        return withRecall({ ...decision, messages: [...blocks, ...decision.messages] });
      }));
      // The step is open here and its request is not built yet: the one place retired blocks can be written validly.
      disposers.push(ctx.on('agent/request', async function (payload, next) {
        const state = memory.get(payload.agent.session);
        if (state) { state.position = { turn: payload.turn, step: payload.step }; state.lastRequestAt = now(); }
        if (state?.retiring.length) flushRetired(payload.agent.session, state, state.position);
        return next();
      }));
      disposers.push(ctx.on('llm/stream', async function* (request, next) {
        const agent = isAgentLoopRequest(request) && request.sessionId ? ctx.agents.get(request.sessionId) : undefined;
        const owned = agent && included(agent.session);
        const inRequest = agent && !owned ? request.messages.filter(message => ownMemory(message.source)).length : 0;
        const placed = !!agent && !owned && !!prompts?.active(agent.session);
        if (agent && !owned && (placed || inRequest)) {
          const state = memory.get(agent.session);
          if (state) { retireMemory(agent.session, state); flushRetired(agent.session, state, state.position); state.restart = true; }
          const reasons = [inRequest ? `请求里还带着 ${inRequest} 条世界记忆块` : '', placed ? '世界提示还挂在会话上' : ''].filter(Boolean).join('；');
          ctx.logger.warn(`dsh-world: 阻止了会话 ${agent.id}（预设 ${sessionPreset(agent.session) ?? '无'}）的一次请求，它不在世界工作区里。原因：${reasons}。${state ? '已尝试退役记忆块' : '这个会话没有记忆状态，没法退役'}；退役后会话表面上仍有的记忆节点：${memoryNodesOn(agent.session)}。DSH_WORLD_SCOPE_CHANGED`);
          yield scopeChanged();
          return;
        }
        const state = agent && memory.get(agent.session);
        const host = world && (world.cfcHostActive?.() ?? true) ? world.cfcHost : undefined;
        const tracked = agent && cfcTurn.get(agent.session);
        let preview: string | undefined;
        if (agent && owned && host && state?.position.step === 1 && tracked?.channel === 'partner'
          && world?.isHome(agent.id) && !inGroup(agent.session)
          && host.withContext && host.supports(request.provider, request.model)) {
          if (tracked.preview) {
            // Reuse this step's preview across recoverable DSH retries without re-running previewInput (#195).
            if (!request.signal?.aborted) preview = tracked.preview;
          } else {
            tracked.recentTurns ??= recentPartnerTurns(agent.session, state.position.turn);
            const text = await world.cfc?.previewInput?.({
              sourceSessionId: agent.id, turnId: conversationTurnId(agent.id, state.position.turn),
              inputMessages: tracked.inputMessages,
              triggerText: tracked.triggerText, recentTurns: tracked.recentTurns, signal: request.signal,
              provider: request.provider, model: request.model,
            });
            // The normal request already contains the home prompt. Dropping only the preview
            // after a scope change would still send that prompt to the provider.
            if (stopped || !included(agent.session) || !world.isHome(agent.id) || inGroup(agent.session)) {
              yield scopeChanged();
              return;
            }
            if (text && !request.signal?.aborted && tracked === cfcTurn.get(agent.session)
              && (world.cfcHostActive?.() ?? true) && host.supports(request.provider, request.model)) {
              tracked.preview = text;
              preview = text;
            }
          }
        }
        const stream = preview && host?.withContext ? host.withContext(request, preview) : next();
        for await (const chunk of stream) {
          if (owned && chunk.type === 'finish' && chunk.reason.kind === 'error' && chunk.reason.failure.code === 'CONTEXT_WINDOW_EXCEEDED') yield {
            ...chunk, reason: { ...chunk.reason, failure: { ...chunk.reason.failure, message: formatOversizeError(chunk.reason.failure.message, request.messages) } },
          } satisfies StreamChunk;
          else yield chunk;
        }
      }));
      // Already-open sessions can start a turn before the background archive catch-up finishes.
      for (const agent of ctx.agents.list()) {
        prompts?.add(agent);
        syncTools(agent);
      }
      const { signal } = catchUpController;
      if (memoryOn()) await archive.catchUp(signal);
      for (const agent of ctx.agents.list()) {
        if (signal.aborted) return;
        await attach(agent);
      }
    } catch (error) { await stop(); throw error; }
  }
  function syncMemoryEnabled(): void {
    if (stopped) return;
    for (const agent of ctx.agents.list()) {
      if (tools) {
        tools.detach(agent);
        syncTools(agent);
      }
      refreshContext(agent.session);
      if (!memoryOn()) faults.clear(`auto-recall:${agent.id}`);
    }
    if (memoryOn()) void archive.catchUp(catchUpController.signal).catch(() => {});
  }
  function stop(): Promise<void> {
    return stopping ??= (async () => {
      stopped = true;
      cancelCatchUp();
      prompts?.clear(); tools?.clear();
      for (const dispose of disposers.splice(0).reverse()) dispose();
      await archive.flush();
    })();
  }
  return { scopeToken, start, retryCatchUp, cancelCatchUp, refreshContext, syncMemoryEnabled, flush: archive.flush, stop, faults: () => [...faults.list(), ...archive.faults()] };
}
