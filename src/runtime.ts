import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createSystemMessage, createUserMessage, isAgentLoopRequest, type MessageId, type StreamChunk, type UserMessage } from '@deepseek-ai/dsh-llm';
import { appendPluginRecord, pluginRecordOf, SessionLogOffset, SessionSeq, type Session } from '@deepseek-ai/dsh-session';
import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction';
import './hostContract.ts';
import { isOrdinarySession } from './archive.ts';
import { compactsWhole, llmError } from './compaction.ts';
import { compactionFor } from './console/homeApply.ts';
import { errorText, Faults } from './faults.ts';
import { createHistory, excludePresentMessages, GROUP_PRIVACY, renderHistory } from './history.ts';
import { createWorldToolRegistry, memoryTools, noteTools } from './memoryTools.ts';
import { blockShares, blockTurnLimit, LOOK_BACK, notesSection, type MemoryBlockSetting } from './notes.ts';
import { createTimeNotice, createTimeNoticeMessage, isTimeContextSource, needsTimeRefresh, parseHostTimeSample } from './timeContext.ts';
import { noteRefusal } from './life/diary.ts';
import { createSessionNews } from './sessionNews.ts';
import { createPromptSections, type WorldPromptAssemblies, type WorldPromptSource } from './promptSection.ts';
import { belongsToWorld, createSourceArchive, inWorld, sessionPreset } from './sourceArchive.ts';
import type { ArchiveStore } from './store.ts';
import type { WorldConfig } from './types.ts';
import { worldNames } from './worldPrompt.ts';
import { reassembleOnChange } from './worldScope.ts';
import { DEFAULT_COLD_HOURS, DEFAULT_MEMORY_BLOCK } from './worldSwitch.ts';

export type { WorldPromptSource } from './promptSection.ts';
const memorySource = 'dsh-world-history';
/** Her mood snapshots, gone since 0.8.4; sessions from before keep theirs until they compact, and they stay world context. */
const moodSource = 'dsh-world-mood';
const MOOD_GONE = '【我的心情值】心情值不再记了：上面最后那条不会再更新，set_mood 也没有了。';
const elsewhereSource = 'dsh-world-elsewhere';
const turnPromptSource = 'dsh-world-turn-prompt';
/** Before the partner's words each turn: what her notes lack is still in long-term memory. */
const lookBackSource = 'dsh-world-look-back';
const isRecall = (source: UserMessage['source'] | undefined, worldId?: string) => source?.kind === memorySource && (worldId === undefined || source.worldId === undefined || source.worldId === worldId);
type RequestPosition = { turn: number; step: number };
const promptRecord = 'plugin:dsh-world/system-prompt';
const legacyPromptReset = 'plugin:dsh-world/legacy-prompt-reset';
interface WorldPromptIdentity { worldId: string; digest: string }
interface PromptRecord extends WorldPromptIdentity, RequestPosition {}
declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    [promptRecord]: PromptRecord;
    [legacyPromptReset]: Record<string, never>;
  }
}
const digestPrompt = (text: string) => createHash('sha256').update(text).digest('hex');
type ChannelSource = Extract<UserMessage['source'], { kind: 'dsh-world-channel-context' | 'dsh-world-wechat-outgoing' | 'dsh-world-wechat-delivery' }>;
const isChannelSource = (source: UserMessage['source'] | undefined): source is ChannelSource =>
  source?.kind === 'dsh-world-channel-context' || source?.kind === 'dsh-world-wechat-outgoing' || source?.kind === 'dsh-world-wechat-delivery';

function recallNodes(session: Session, match: (source: UserMessage['source']) => boolean): SessionSeq[] {
  return session.surface.nodes.filter(seq => {
    const event = session.eventAt(seq);
    return event?.type === 'user/message' && match(event.data.source);
  });
}

/** Empty system nodes retire old context from the model's view and preserve the original events. */
function retireContext(session: Session, retiring: readonly SessionSeq[], position: RequestPosition): void {
  for (const seq of retiring) {
    if (!session.surface.nodes.includes(seq)) continue;
    session.append('system/message', { ...position, message: createSystemMessage('') }, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] });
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
          const block = event.data.message.content[0];
          if (block?.type === 'text' && digestPrompt(block.text) === log.pending.digest) {
            log.owners.set(event.data.message.id, { worldId: log.pending.worldId, digest: log.pending.digest });
          }
        }
        if (!log.reset && event.type === 'user/message') {
          const kind = event.data.source.kind;
          log.sawWorldContext ||= kind === memorySource || kind === moodSource || kind === elsewhereSource || kind === lookBackSource || kind === turnPromptSource || isChannelSource(event.data.source);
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
      const block = event.data.message.content[0];
      if (block?.type !== 'text') return false;
      if (reset) return true;
      const owner = log.owners.get(event.data.message.id);
      return current ? (owner?.digest ?? digestPrompt(block.text)) !== current.digest || (!!owner && owner.worldId !== current.worldId) : !!owner;
    });
  }
  const revoked = (source: UserMessage['source'] | undefined, session: Session | undefined) => {
    if (source?.kind === memorySource || source?.kind === moodSource || source?.kind === elsewhereSource || source?.kind === lookBackSource || source?.kind === turnPromptSource) return !session || !authorize(session, source.worldId);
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
      if (prompt) assemblies.set(context.signal, { worldId: prompt.worldId, token: prompt.token, digest: digestPrompt(prompt.text) });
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
    const messages = decision.messages.filter(message => !isChannelSource(message.source) || !revoked(message.source, session));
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
        : 'dsh-world: 世界权限已变化，已阻止携带旧世界上下文的请求，请重新发送。' };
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
interface MemoryState { reload: boolean; cold: boolean; position: RequestPosition; lastRequestAt?: number; lastTimeAt?: number; inScope: boolean; restart: boolean; pendingId?: string; retiring: SessionSeq[] }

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
  const archive = createSourceArchive(ctx, config, store, archived);
  const history = createHistory(store);
  const names = () => world?.names?.() ?? world?.prompt.names ?? worldNames(config);
  const included = (session: Session) => inWorld(session, config, world?.inWorkspace);
  const timeNotice = createTimeNotice(config.timeZone);
  const ownMemory = (source: UserMessage['source'] | undefined) => isRecall(source, config.worldId);
  const faults = new Faults();
  const scopeToken = Symbol();
  const prompts = world && createPromptSections(config, world, scopeToken, { logger: ctx.logger });
  const memory = new WeakMap<Session, MemoryState>();
  const service = world?.memory;
  const sessionNews = world?.elsewhere ? createSessionNews({ store, isHome: id => !!world.isHome(id), partner: () => world.names?.().partner ?? world.prompt.names.partner }) : undefined;
  const inGroup = (session: Session) => store.channelType(session.id) === 'group';
  const notes = world?.notes;
  const tools = service ? createWorldToolRegistry({
    tools: (inside, agent) => [...memoryTools(service, inside, {
      worldId: config.worldId,
      looked: sourceId => sessionNews?.looked(agent.session, sourceId.slice('chat:'.length)),
      images: () => ctx.get('attachments') as AttachmentStore | undefined,
      inGroup: () => inGroup(agent.session),
      // A tool runs inside the request that called it, so the latest request's turn is the one under way.
      turnId: () => { const state = memory.get(agent.session); return state && `${agent.session.id}:${state.position.turn}`; },
    }), ...(notes ? noteTools(notes, inside) : [])],
    ...(notes ? { guard: ({ name, arguments: args, agent }) => noteRefusal(name, args, notes.file, agent?.session.header.cwd ?? dirname(notes.file)) } : {}),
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

  /** Written on each block, so a restart can tell whether the block on the surface was read the way it would be now. */
  const blockScope = config.archiveScope ?? 'workspace';
  /** One block of this world on the surface, from the session's own log and read under the archive scope in use. */
  function keepsBlock(session: Session): boolean {
    const blocks = recallNodes(session, source => source?.kind === memorySource);
    if (blocks.length !== 1 || blocks[0]! < session.inheritedEventCount) return false;
    const event = session.eventAt(blocks[0]!);
    if (event?.type !== 'user/message') return false;
    const { source } = event.data;
    return source.kind === memorySource && source.worldId === config.worldId && source.scope === blockScope;
  }
  /** When the session last asked the model, from its log; undefined for one that never has. */
  function lastStepAt(session: Session): number | undefined {
    for (let seq = session.seq - 1; seq >= session.inheritedEventCount; seq--) {
      const event = session.eventAt(SessionSeq(seq));
      if (event?.type === 'step/start') return event.time;
    }
    return undefined;
  }
  /** Epoch time of the latest time-context notice still on the surface after the latest checkpoint. */
  function lastVisibleTimeAt(session: Session): number | undefined {
    for (let i = session.surface.nodes.length - 1; i >= 0; i--) {
      const event = session.eventAt(session.surface.nodes[i]!);
      if (event?.type !== 'user/message') continue;
      if (isCompactCheckpointSource(event.data.source)) break;
      if (isTimeContextSource(event.data.source)) return event.time;
    }
    return undefined;
  }
  /** True when the immediately preceding step recorded a tool result, so an empty continuation pre-step runs the model again. */
  function prevStepHadToolResult(session: Session): boolean {
    for (let seq = session.seq - 1; seq >= session.inheritedEventCount; seq--) {
      const event = session.eventAt(SessionSeq(seq));
      if (!event) continue;
      if (event.type === 'tool/result') return true;
      if (event.type === 'step/start') return false;
    }
    return false;
  }
  function newMemoryState(session: Session): MemoryState {
    const inScope = included(session), lastRequestAt = lastStepAt(session), lastTimeAt = lastVisibleTimeAt(session);
    return {
      reload: !keepsBlock(session), cold: false, position: { turn: 1, step: 1 }, retiring: [], inScope, restart: !inScope && belongsToWorld(session, config),
      ...(lastRequestAt === undefined ? {} : { lastRequestAt }),
      ...(lastTimeAt === undefined ? {} : { lastTimeAt }),
    };
  }
  /**
   * Archive failures never stop her talking: they stay in the health list, and what she said meanwhile is replayed
   * from the host's log, from the archive's last committed position, once a later replay succeeds.
   */
  async function archiveNow(sessionId: string): Promise<void> {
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
    state.reload = true; state.pendingId = undefined;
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
  const turnNotice = (kind: typeof turnPromptSource | typeof lookBackSource, text: string) =>
    createUserMessage({ content: [{ type: 'text', text }], source: { kind, form: 'notice', worldId: config.worldId } });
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
    if (state) state.reload = true;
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
  /** Her wiki's catalog; a wiki that cannot be read is a fault and leaves the chat part of the block as it is. */
  async function wikiCatalog(): Promise<string | undefined> {
    if (!service) return undefined;
    try {
      const { text, failure } = await service.wiki.catalog();
      if (failure) faults.set('wiki', `认识页没能全部读到：${failure}`); else faults.clear('wiki');
      return text;
    } catch (error) { faults.set('wiki', `认识页的目录没能读出来：${errorText(error)}`); return undefined; }
  }
  /** Her notes; a file that cannot be read is a fault, and its places in the block go to turns meanwhile. */
  async function noteLines(): Promise<string[]> {
    if (!world?.notes) return [];
    try { const lines = await world.notes.lines(); faults.clear('note'); return lines; }
    catch (error) { faults.set('note', `笔记没能读出来：${errorText(error)}`); return []; }
  }
  /** The recall a session starts with: her wiki's catalog first (a map, looked over first), then her notes, then the recent chat. */
  async function freshBlock(session: Session, state: MemoryState): Promise<UserMessage | undefined> {
    // The reads are independent, and the first step waits for all of them.
    const setting = memoryBlock();
    const [allTurns, catalog, notes] = await Promise.all([history.loadRecentTurns(blockTurnLimit(setting), archivedByScope), wikiCatalog(), noteLines()]);
    const shares = blockShares(setting, notes.length);
    const shown = shares.notes ? notes.slice(-shares.notes) : [], turns = allTurns.slice(0, shares.turns);
    const present = new Set(session.deriveMessages().map(message => message.id));
    const rendered = renderHistory(excludePresentMessages(turns, present), config.timeZone, names(), { homeOnly: config.archiveScope === 'home', partnerAccounts: world?.partnerAccounts?.(), lookBack: Boolean(service) });
    const body = [catalog, shown.length && world?.notes ? notesSection(shown, world.notes.file) : undefined, rendered].filter(Boolean).join('\n\n');
    const text = body && inGroup(session) ? `${body}\n\n${GROUP_PRIVACY}` : body;
    // A session entering this workspace can still carry an inherited recall from another world.
    retireMemory(session, state, included(session));
    return text ? createUserMessage({ content: [{ type: 'text', text }], source: { kind: memorySource, form: 'recall', worldId: config.worldId, scope: blockScope } }) : undefined;
  }
  /** Reads what the first catch-up had to leave, once the host can say which sessions belong to her. */
  async function retryCatchUp(): Promise<void> {
    if (!undecided) return;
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
      if (step === 1 && !decision.messages.length) return decision;
      const state = memory.get(agent.session);
      if (decision.messages.some(message => isTimeContextSource(message.source))) {
        const messages = decision.messages.map(timeNotice);
        if (state) {
          const sample = decision.messages
            .filter(message => isTimeContextSource(message.source))
            .map(message => message.content.length === 1 && message.content[0]?.type === 'text' ? parseHostTimeSample(message.content[0].text) : undefined)
            .find(Boolean);
          state.lastTimeAt = sample?.now.getTime() ?? now();
        }
        return { ...decision, messages };
      }
      if (!decision.messages.length && !(step > 1 && prevStepHadToolResult(agent.session))) return decision;
      const lastAt = state?.lastTimeAt ?? lastVisibleTimeAt(agent.session);
      const currentMs = now();
      if (step !== 1 && lastAt !== undefined && !needsTimeRefresh(lastAt, currentMs, config.timeZone)) return decision;
      if (state) state.lastTimeAt = currentMs;
      return { ...decision, messages: [...decision.messages, createTimeNoticeMessage(new Date(currentMs), config.timeZone)] };
    }, { prepend: true });
  }

  /** `fresh` is set when resuming a paused world and skips what was said during the pause. */
  async function start({ fresh = false, resumeAt }: { fresh?: boolean; resumeAt?: number | undefined } = {}): Promise<void> {
    try {
      if (fresh || resumeAt !== undefined) archive.resumeAt(resumeAt ?? Date.now(), fresh);
      if (sessionNews && world?.elsewhere) disposers.push(world.elsewhere.register(sessionNews.source));
      prependTimeNotice();
      disposers.push(() => disposeTimeNotice?.());
      disposers.push(ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
        const result = await next();
        if (!stopped && agent && included(agent.session)) prependTimeNotice();
        return result;
      }));
      disposers.push(ctx.on('session/event', (session, event) => {
        if (event.type === 'agent-preset/selected') {
          const agent = ctx.agents.get(session.id);
          if (agent) { prompts?.add(agent); syncTools(agent); }
        }
        const state = memory.get(session);
        const compacted = event.type === 'compaction/end' && event.data.error === undefined;
        if (state && event.type === 'user/message' && event.data.id === state.pendingId) { state.reload = false; state.pendingId = undefined; }
        if (state && compacted) { state.lastTimeAt = undefined; world?.elsewhere?.retell(session); }
        // The host assembles the system prompt after turn/start, so a cold session's first request already has both.
        const cold = !!state && event.type === 'turn/start' && state.lastRequestAt !== undefined && now() - state.lastRequestAt >= coldHours() * 60 * 60_000;
        if (cold) state.cold = true;
        if (compacted || cold) refreshContext(session);
        if (!isOrdinarySession(session.header)) return;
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
        if (decision.kind !== 'enter' || (step === 1 && !decision.messages.length) || signal.aborted || !mayCarryWorld(agent.session)) return decision;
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
        if (turnPrompt) head.push(turnNotice(turnPromptSource, `【每轮提示】\n${turnPrompt}`));
        if (news && step === 1) head.push(news);
        if (startsChat && service && world?.notes) head.push(turnNotice(lookBackSource, LOOK_BACK));
        const tail = [...(news && step > 1 ? [news] : []), ...(gone ? [gone] : [])];
        if (head.length || tail.length) decision = { ...decision, messages: [...head, ...decision.messages, ...tail] };
        if (!state.reload) return decision;
        // A block that cannot be built leaves the old one in place; she talks on, the fault shows, and the next step tries again.
        let block: UserMessage | undefined, built = true;
        await faults.track(`memory:${agent.id}`, `会话 ${agent.id} 记忆刷新失败`, async () => { block = await freshBlock(agent.session, state); }).catch(() => { built = false; });
        if (!included(agent.session)) return leave();
        signal.throwIfAborted();
        if (!built) return decision;
        if (!block) { state.reload = false; return decision; }
        state.pendingId = block.id;
        return { ...decision, messages: [block, ...decision.messages] };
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
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'DSH_WORLD_SCOPE_CHANGED', message: 'dsh-world: 会话已离开世界工作区，已阻止携带世界上下文的请求，请重新发送。' } } } satisfies StreamChunk;
          return;
        }
        for await (const chunk of next()) {
          if (owned && chunk.type === 'finish' && chunk.reason.kind === 'error' && chunk.reason.failure.code === 'CONTEXT_WINDOW_EXCEEDED') yield {
            ...chunk, reason: { ...chunk.reason, failure: { ...chunk.reason.failure, message: `dsh-world: 模型总容量不足，完整近期记忆未被裁剪。${chunk.reason.failure.message}` } },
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
      await archive.catchUp(signal);
      for (const agent of ctx.agents.list()) {
        if (signal.aborted) return;
        await attach(agent);
      }
    } catch (error) { await stop(); throw error; }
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
  return { scopeToken, start, retryCatchUp, cancelCatchUp, refreshContext, flush: archive.flush, stop, faults: () => [...faults.list(), ...archive.faults()] };
}
