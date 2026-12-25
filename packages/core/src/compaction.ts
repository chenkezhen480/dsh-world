import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type {} from '@deepseek-ai/dsh-agent-loop';
import { CompactionEngine, ManualCompactionError, isCompactCheckpointSource, type CompactionAgentContext, type CompactionResult, type CompactionTrigger, type ManualCompactAgentContext } from '@deepseek-ai/dsh-compaction';
import type { CommandId } from '@deepseek-ai/dsh-commands';
import { BlockAssembler, CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, createUserMessage, type ContentBlock, type LlmFailure, type Message, type TokenUsage } from '@deepseek-ai/dsh-llm';
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-token-meter';
import { visibleText } from './archive.ts';
import { assertNoActiveCompaction, compactSurfaceRegion, selectWholeRange, type RegionAgent, type RegionDependencies, type SummaryResult } from './compactionRegion.ts';
import { formatTimeContext, isTimeContextSource } from './timeContext.ts';
import { appendPluginRecord } from './hostContract.ts';

const summaryInstruction = [
  '现在暂停对话，改为执行上下文压缩：把上面这段会话中双方的交流整理成一段精炼的中文摘要，供你之后接着对话使用。',
  '按时间顺序覆盖整段对话从头到尾，不要只写最后几天。保留用户的意图、情绪与关系进展、明确要求、重要事实、已作决定、未完成事项和最近进展；最后一条用户发言尽量按原意完整保留。以“以下是此前交流的摘要”开头的消息是更早的摘要，请与新内容合并为同一段。',
  '按原文保留行动的状态。已经完成的事写为已完成，明确还没做的事才写为未完成。有后续更正时保留最新状态。',
  '以【我的时间】（较早的是【你的时间】）开头的消息是你自己定的闹钟和留给自己的话，不是用户说的话；把它们当作你自己的安排来记，不要算作用户发言。',
  '开头写着“这是我最近的聊天记录”（较早的写着“这是我们最近的聊天记录”、“最近的聊天记忆”或“最近的相处记忆”）的记忆资料、以【别处的近期记录】开头的跨会话同步记录和以【我记着的事】开头的笔记、系统提示里的自述和世界提示词、以【别处的动静】开头的未读计数、以“Time sampled”开头或含“我的时间没有限制”的时间块，以及以【每轮提示】、【我的闹钟】、“对话里的关键词不清楚的话”（旧版留下的提醒）或“笔记中没有的”开头的提醒，都不要写进摘要。以【我的心情值】开头的是已经不用的旧心情快照，也不要写进摘要。工具调用过程已从会话中删除，不要提及工具。',
  '保留准确的姓名、日期、数字和标识，分清每件事是谁说的、谁做的。不要标题、列表或分段，不要开头语，不要补写原文没有的事实，不要调用任何工具，直接输出摘要正文。',
].join('\n');
// The model tends to echo the checkpoint lead it saw on earlier summaries; the frame adds it once.
const leadEcho = /^以下是此前交流的摘要[^：:]{0,40}[：:]\s*/;
const checkpointLead ='以下是此前交流的摘要，工具调用过程已省略；请把它当作已知背景，直接接着当前对话继续：';
// Re-injected after every successful compaction by the memory runtime (her mood snapshots, gone since 0.8.4, only linger in
// older sessions); replayed only as cacheable prefix.
export const injectedSources: ReadonlySet<string> = new Set([
  'time-context', 'dsh-world-history', 'dsh-world-history-delta', 'dsh-world-mood', 'dsh-world-cfc-mood', 'dsh-world-cfc-trigger', 'dsh-world-elsewhere', 'dsh-world-look-back',
  'dsh-world-auto-recall', 'dsh-world-turn-prompt', 'dsh-world-alarm-state',
  'cua-activity', 'cua-held-inputs', 'cua-inputs-released',
]);
/** Narrowly identifies the English `<system-reminder>` emitted by host `PtcToolRegistry` for `cua_run_code` on resumed sessions. */
export function isPtcModeReminder(message: Pick<Message, 'source' | 'content'>): boolean {
  if ((message.source?.kind as string | undefined) !== 'ptc-mode') return false;
  if (!message.content.length || !message.content.every(block => block.type === 'text')) return false;
  const text = message.content.map(block => block.text).join('\n').trim();
  return /^<system-reminder>\s*This session has a fresh persistent PTC environment for `cua_run_code`\./.test(text);
}
export const isInjectedRuntimeMessage = (message: Message): boolean => injectedSources.has(message.source.kind) || isPtcModeReminder(message);

type SummaryStage = 'fragment' | 'merge';
interface SummaryAudit { policyVersion: 2; provider: string; model: string; maxTokens: number; instruction: string; timeContext: string; replayedMessageIds: string[]; stage?: SummaryStage }
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap { 'plugin:dsh-world/compaction-request': SummaryAudit }
}
/**
 * `thresholdRatio`: compaction starts at this share of the context window. `defaultContextWindow`: the window assumed for a model
 * whose adapter declares none. `headroomTokens` no longer takes anything off the trigger; it only sizes the summary reply when
 * `maxTokens` is unset.
 */
interface Policy { thresholdRatio: number; defaultContextWindow: number; headroomTokens: number; summarizationProvider: string; summarizationModel: string; maxTokens: number; maxOverflowRetries: number }
export interface ToolFreeCompactionConfig extends Partial<Policy> { timeZone?: string; auto?: boolean; modelPolicies?: (Partial<Policy> & { provider: string; model: string })[] }
interface Target { provider: string; model: string }

/** Fold quiet runs in the summary request only. The session keeps every original message. */
export function foldQuietWakes(messages: readonly Message[], isSendTool: (name: string) => boolean = () => false): readonly Message[] {
  const folded: Message[] = [];
  let start = 0, count = 0, current = 0;
  const finish = (end: number, includeCurrent = true) => {
    const quiet = includeCurrent ? count : count - 1;
    if (quiet >= 2) {
      const wake = messages[start]!;
      folded.push({ ...wake, content: [{ type: 'text', text: `【我的时间】连续 ${quiet} 次醒来，没收到新消息，别处也没什么动静。` }] });
      if (!includeCurrent) folded.push(...messages.slice(current, end));
    } else {
      folded.push(...messages.slice(start, end));
    }
    start = end;
    count = 0;
  };
  const hasVisibleCfcReply = (fromIndex: number): boolean => {
    for (let i = fromIndex + 1; i < messages.length; i++) {
      const next = messages[i]!;
      if (next.role === 'user') {
        if (!isInjectedRuntimeMessage(next) || next.source.kind === 'dsh-world-life' || next.source.kind === 'dsh-world-cfc-trigger') break;
        continue;
      }
      if (next.role === 'assistant' && visibleText(next.content).trim()) return true;
    }
    return false;
  };
  for (const [index, message] of messages.entries()) {
    const { source } = message;
    if (message.role === 'user' && source.kind === 'dsh-world-life' && source.quietWake) {
      if (!count) finish(index);
      current = index;
      count++;
    } else if (count && message.role === 'user' && source.kind === 'dsh-world-cfc-trigger') {
      // Preserve real visible CfC proactive replies: end the preceding quiet-wake run right before this trigger.
      if (hasVisibleCfcReply(index)) finish(index, true);
    } else if (count && message.role === 'user' && !(source.kind === 'dsh-world-life' && source.wakeClosing)) {
      const externalNews = source.kind === 'dsh-world-elsewhere' || source.kind === 'dsh-world-history-delta';
      if (!isInjectedRuntimeMessage(message) || externalNews) finish(index, !externalNews);
    } else if (count && message.role === 'assistant' && message.content.some(block => block.type === 'tool-call' && isSendTool(block.name))) {
      finish(index, false);
    }
  }
  finish(messages.length);
  return folded;
}

/**
 * The compacted span in request order, without any
 * tool call and tool result, so the summary request shares the longest possible
 * provider-cached prefix. Assistant text split around a removed call is rejoined.
 */
export function toolFreeMessages(messages: readonly Message[]): Message[] {
  const kept: Message[] = [];
  for (const message of messages) {
    if (message.role === 'tool') continue;
    // Strip transient CfC mood/trigger prompt injections from compaction summarization input while keeping visible replies.
    if (message.role === 'user' && (message.source.kind === 'dsh-world-cfc-mood' || message.source.kind === 'dsh-world-cfc-trigger')) continue;
    // A mid-history update (memory block, tool change) may only follow a user turn on DeepSeek Messages. A tool result was
    // that turn after a tool call; with it removed, such an update would sit between two replies and the request is refused.
    // What these updates carry is provided again after compaction, so the summary loses nothing.
    if (message.role === 'system' || message.role === 'developer') {
      if (kept.findLast(previous => previous.role === 'user' || previous.role === 'assistant')?.role === 'user') kept.push(message);
      continue;
    }
    if (message.role !== 'assistant') { kept.push(message); continue; }
    const content = message.content.filter(block => block.type !== 'tool-call');
    // A step that only reasoned before calling a tool has nothing left to say.
    if (!content.some(block => block.type !== 'reasoning')) continue;
    const previous = kept.at(-1);
    if (previous?.role === 'assistant') kept[kept.length - 1] = { ...previous, content: [...previous.content, ...content] };
    else kept.push(content.length === message.content.length ? message : { ...message, content });
  }
  return kept;
}

export const TOOLS_LEAD = '【压缩前用过的工具】';
/**
 * The tools she called in the span a compaction removes, by name only, the way Claude Code lists them after its own
 * summary: enough to know there was work besides the talk. What came of it is in her files, and the recent talk comes
 * back with her memory block. Measured: a line of what each call did helped no more than this (she re-reads her files).
 */
export function toolsUsed(messages: readonly Message[]): string | undefined {
  const names = new Set(messages.flatMap(message => message.role === 'assistant' ? message.content.flatMap(block => block.type === 'tool-call' ? [block.name] : []) : []));
  return names.size ? `${TOOLS_LEAD}${[...names].sort().join('、')}` : undefined;
}

export function hasConversation(messages: readonly Message[]): boolean {
  return messages.some(message => (message.role === 'user' || message.role === 'assistant') && !isInjectedRuntimeMessage(message) && !isTimeContextSource(message.source) && !(message.role === 'user' && isCompactCheckpointSource(message.source)) && visibleText(message.content).trim());
}

/** Pulls earlier checkpoint prose out of a span so a dedicated merge step can keep it intact (#139). */
export function extractPriorSummary(messages: readonly Message[]): string | undefined {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role !== 'user' || !isCompactCheckpointSource(message.source)) continue;
    let text = visibleText(message.content).trim().replace(leadEcho, '').trim();
    const toolsIndex = text.indexOf(`\n\n${TOOLS_LEAD}`);
    if (toolsIndex !== -1) text = text.slice(0, toolsIndex).trim();
    if (text) parts.push(text);
  }
  return parts.length ? parts.join('\n') : undefined;
}

function routedTarget(session: Session): Target | undefined {
  const config = session.requestHeader()?.config;
  return config?.provider && config.model ? { provider: config.provider, model: config.model } : undefined;
}

function resolvePolicy(config: ToolFreeCompactionConfig): Policy {
  return {
    thresholdRatio: config.thresholdRatio ?? 0.75, defaultContextWindow: config.defaultContextWindow ?? 1_048_576, headroomTokens: config.headroomTokens ?? 65536,
    summarizationProvider: config.summarizationProvider ?? '', summarizationModel: config.summarizationModel ?? '',
    maxTokens: config.maxTokens ?? config.headroomTokens ?? 65536, maxOverflowRetries: config.maxOverflowRetries ?? 1,
  };
}

/** Compaction starts at `ratio` of the window, or earlier when a reply of `reserved` tokens would then no longer fit after the prompt. */
export function compactionThreshold(input: { contextWindow: number; ratio: number; reserved: number }): number {
  const fits = input.contextWindow - input.reserved;
  if (fits <= 0) throw new Error(`a ${input.reserved}-token reply leaves no room in a ${input.contextWindow}-token window`);
  return Math.floor(Math.min(input.contextWindow * input.ratio, fits));
}

/** Pressure failures specific to one routed model; warned once per target. */
class TargetConfigError extends Error {
  readonly targetKey: string;
  constructor(targetKey: string, message: string) { super(message); this.targetKey = targetKey; }
}

/**
 * Raises a failure with its own code, ours or a provider's. DSH 0.2.2-rc.3 narrows the constructor's code to its built-in
 * ones (only `LlmError.fromFailure`, which 0.2.1 lacks, takes any); the runtime check is unchanged.
 */
export const llmError = (failure: LlmFailure) => new LlmError(failure.message, failure.code as ConstructorParameters<typeof LlmError>[1], failure);

const MAX_SUMMARY_REQUESTS = 32;
const exceedsContextWindow = (error: unknown) => error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE;
type SummaryText = { text: string; rawOutput: ContentBlock[] };
type SummarySplit = [Message[], Message[]];

function splitSummaryMessage(message: Message): [Message, Message] | undefined {
  const split = Math.floor(message.content.length / 2);
  if (split) return [{ ...message, content: message.content.slice(0, split) }, { ...message, content: message.content.slice(split) }];
  const block = message.content[0];
  if (block?.type !== 'text' || block.text.length < 2) return undefined;
  let offset = Math.floor(block.text.length / 2);
  if (/[\uDC00-\uDFFF]/.test(block.text[offset]!)) offset--;
  if (!offset) return undefined;
  return [
    { ...message, content: [{ ...block, text: block.text.slice(0, offset) }] },
    { ...message, content: [{ ...block, text: block.text.slice(offset) }] },
  ];
}

function splitSummaryMessages(messages: Message[], estimate: (message: Message) => number): SummarySplit | undefined {
  const weights = messages.map(estimate);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let before = 0;
  const pivot = weights.findIndex(weight => {
    if (before + weight >= total / 2) return true;
    before += weight;
    return false;
  });
  const middle = messages[pivot];
  if (!middle) return undefined;
  const weight = weights[pivot]!;
  const boundary = pivot + (before + weight / 2 < total / 2 ? 1 : 0);
  const side = boundary === pivot ? before : before + weight;
  if (Math.min(side, total - side) < total / 4 || messages.length === 1) {
    // A single long message can dwarf the rest of a span. Cutting at its edge barely reduces the request.
    const parts = splitSummaryMessage(middle);
    if (parts) return [[...messages.slice(0, pivot), parts[0]], [parts[1], ...messages.slice(pivot + 1)]];
  }
  const cut = Math.min(Math.max(boundary, 1), messages.length - 1);
  return cut ? [messages.slice(0, cut), messages.slice(cut)] : undefined;
}

function combineUsage(total: TokenUsage | undefined, next: TokenUsage | undefined): TokenUsage | undefined {
  if (!total || !next) return total ?? next;
  const combined: TokenUsage = { inputTokens: total.inputTokens + next.inputTokens, outputTokens: total.outputTokens + next.outputTokens };
  if (total.totalTokens !== undefined && next.totalTokens !== undefined) combined.totalTokens = total.totalTokens + next.totalTokens;
  for (const key of ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const) {
    const a = total[key], b = next[key];
    if (a !== undefined || b !== undefined) combined[key] = (a ?? 0) + (b ?? 0);
  }
  return combined;
}

/** Whether a session's compaction service is this one, which can summarize inside a running turn; DSH's stock one cannot. */
export const compactsWhole = (engine: unknown): engine is Pick<ToolFreeCompaction, 'compactWhole'> => typeof (engine as Partial<ToolFreeCompaction> | undefined)?.compactWhole === 'function';

/** Replaces a conversation span with one paragraph summarized without tool calls and results. */
export default class ToolFreeCompaction extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions'];
  static Config = z.object({
    timeZone: z.string(), auto: z.boolean(),
    thresholdRatio: z.number(), defaultContextWindow: z.natural(), headroomTokens: z.natural(), summarizationProvider: z.string(), summarizationModel: z.string(),
    maxTokens: z.natural(), maxOverflowRetries: z.natural(),
    modelPolicies: z.array(z.object({ provider: z.string().required(), model: z.string().required(), thresholdRatio: z.number(), defaultContextWindow: z.natural(), headroomTokens: z.natural(), summarizationProvider: z.string(), summarizationModel: z.string(), maxTokens: z.natural(), maxOverflowRetries: z.natural() })),
  });
  private readonly policy: Policy;
  private readonly overrides: (Policy & Target)[];
  private readonly timeZone: string;
  private readonly warnedTargets = new Set<string>();
  private readonly assumedWindows = new Set<string>();
  private readonly overflowRetries = new WeakMap<object, number>();
  private readonly overflowAgents = new WeakMap<Session, object>();

  constructor(ctx: Context, config: ToolFreeCompactionConfig = {}) {
    super(ctx);
    const source = Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined)) as ToolFreeCompactionConfig;
    this.timeZone = source.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.policy = resolvePolicy(source);
    this.overrides = (source.modelPolicies ?? []).map(override => {
      const entry = Object.fromEntries(Object.entries(override).filter(([, value]) => value !== undefined)) as typeof override;
      const merged: ToolFreeCompactionConfig = { ...this.policy, ...entry };
      if (entry.maxTokens === undefined && entry.headroomTokens !== undefined && source.maxTokens === undefined) merged.maxTokens = entry.headroomTokens;
      return { ...resolvePolicy(merged), provider: entry.provider, model: entry.model };
    });
    if (source.auto ?? true) this.registerAutomaticCompaction();
  }

  private policyFor(target: Target | undefined): Policy {
    return (target && this.overrides.find(policy => policy.provider === target.provider && policy.model === target.model)) || this.policy;
  }

  private registerAutomaticCompaction(): void {
    const { ctx } = this;
    const log = (result: CompactionResult, trigger: string) => ctx.logger.info(`compaction (${trigger}): replaced ${result.shadowedSeqs.length} surface nodes with one tool-free summary (~${result.shadowedTokenCount} tokens)`);
    ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      if (!signal.aborted) try {
        const result = await this.compactIfNeeded(agent, 'pressure', signal);
        if (result) log(result, 'step pressure');
      } catch (error) {
        if (error instanceof TargetConfigError) {
          if (this.warnedTargets.has(error.targetKey)) return next();
          this.warnedTargets.add(error.targetKey);
        }
        ctx.logger.warn(`step compaction failed: ${error instanceof Error ? error.message : String(error)}; continuing the turn`);
      }
      return next();
    });
    ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') this.overflowRetries.delete(agent); });
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message') return;
      const agent = this.overflowAgents.get(session);
      if (agent) this.overflowRetries.delete(agent);
    });
    ctx.on('agent/request-error', async ({ agent, failure, signal }, next) => {
      if (failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal.aborted) return next();
      this.overflowAgents.set(agent.session, agent);
      const target = routedTarget(agent.session);
      if (!target) return next();
      const retries = this.overflowRetries.get(agent) ?? 0;
      if (retries >= this.policyFor(target).maxOverflowRetries) return next();
      const generation = agent.session.surface.replaceGeneration;
      let result: CompactionResult | null;
      try { result = await this.compactIfNeeded(agent, 'context-overflow', signal); } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!signal.aborted && agent.session.surface.replaceGeneration > generation) {
          ctx.logger.warn(`context-overflow compaction failed after durable surface progress: ${message}; retrying from the replacement surface`);
          this.overflowRetries.set(agent, retries + 1);
          return { kind: 'retry' };
        }
        ctx.logger.warn(`context-overflow compaction failed: ${message}; ${signal.aborted ? 'cancellation prevents retry' : 'preserving the original request error'}`);
        return next();
      }
      if (signal.aborted || agent.session.surface.replaceGeneration <= generation) return next();
      if (result) log(result, 'context overflow recovery');
      this.overflowRetries.set(agent, retries + 1);
      return { kind: 'retry' };
    });
  }

  async compactIfNeeded(agent: CompactionAgentContext, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    const target = routedTarget(agent.session);
    if (!target) return null;
    const meter = this.ctx.tokenMeter;
    if (trigger === 'context-overflow') return this.compactWhole(agent, signal);
    const policy = this.policyFor(target);
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal);
    const key = `${target.provider}/${target.model}`;
    let contextWindow = info.context?.contextWindow;
    if (contextWindow === undefined) {
      contextWindow = policy.defaultContextWindow;
      if (!this.assumedWindows.has(key)) {
        this.assumedWindows.add(key);
        this.ctx.logger.warn(`dsh-world/compaction: ${key} declares no contextWindow; assuming ${contextWindow} tokens, so compaction starts at ${Math.floor(contextWindow * policy.thresholdRatio)}. If its real window is smaller, set contextWindow on that adapter model, or defaultContextWindow for it in modelPolicies.`);
      }
    }
    const reserved = agent.session.requestHeader()?.config.maxTokens ?? info.defaultMaxTokens ?? 0;
    let threshold: number;
    try { threshold = compactionThreshold({ contextWindow, ratio: policy.thresholdRatio, reserved }); }
    catch (error) { throw new TargetConfigError(key, `dsh-world/compaction: ${key}: ${error instanceof Error ? error.message : String(error)}`); }
    if (meter.measure(agent.session).totalTokens < threshold) return null;
    assertNoActiveCompaction(agent.session, 'automatic pressure compaction');
    const result = await this.compactWhole(agent, signal);
    if (!result) return null;
    const after = meter.measure(agent.session).totalTokens;
    if (after >= threshold) throw new Error(`compaction still above threshold after summarizing the whole conversation (${after} estimated tokens >= threshold ${threshold})`);
    return result;
  }

  /**
   * Summarizes the whole conversation inside the running turn, before its next request; null when there is nothing to
   * summarize. Besides pressure and overflow, the world runtime calls it on a cold session's first step (#36).
   */
  async compactWhole(agent: CompactionAgentContext, signal: AbortSignal): Promise<CompactionResult | null> {
    if (!routedTarget(agent.session)) return null;
    const range = selectWholeRange(agent.session, this.ctx.tokenMeter.measure(agent.session));
    return range && this.compactRegion(range.start, range.end, agent, signal);
  }

  compactRegion(start: SessionSeq, end: SessionSeq, agent: CompactionAgentContext, signal?: AbortSignal): Promise<CompactionResult> {
    return compactSurfaceRegion(this.dependencies(), agent, start, end, { owner: 'current-turn', stability: 'whole-surface' }, signal);
  }

  compactNow(agent: ManualCompactAgentContext, signal: AbortSignal, sourceCommandId?: CommandId): Promise<CompactionResult | null> {
    signal.throwIfAborted();
    try {
      return agent.runMaintenance(async agentSignal => {
        const operationSignal = AbortSignal.any([agentSignal, signal]);
        try {
          operationSignal.throwIfAborted();
          const range = selectWholeRange(agent.session, this.ctx.tokenMeter.measure(agent.session));
          if (!range) return null;
          return await compactSurfaceRegion(this.dependencies(), agent, range.start, range.end, {
            owner: null, stability: 'selected-span', ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
            flush: async () => { await this.ctx.sessions.flush(agent.session); },
          }, operationSignal);
        } catch (error) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) throw new ManualCompactionError('cancelled', 'manual compaction was cancelled', { cause: error });
          operationSignal.throwIfAborted();
          throw error;
        }
      });
    } catch (error) {
      throw new ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work', { cause: error });
    }
  }

  private dependencies(): RegionDependencies {
    return {
      meter: this.ctx.tokenMeter,
      summarize: (messages, agent, signal) => this.summarize(messages, agent, signal),
      frame: summary => [{ type: 'text', text: `${checkpointLead}${summary.map(block => block.type === 'text' ? block.text : '').join('')}` }],
      recover: (error, agent, sourceEventSeqs, signal) => this.ctx.waterfall('compaction/summary-error', { session: agent.session, sourceEventSeqs, error, ...(signal === undefined ? {} : { signal }) }, () => false),
    };
  }

  protected isSendTool(_name: string): boolean {
    return false;
  }

  protected async summarize(messages: Message[], agent: RegionAgent, signal?: AbortSignal): Promise<SummaryResult> {
    signal?.throwIfAborted();
    const routed = routedTarget(agent.session) ?? (agent.options.provider && agent.options.model ? { provider: agent.options.provider, model: agent.options.model } : undefined);
    const policy = this.policyFor(routed);
    const provider = policy.summarizationProvider || routed?.provider;
    const model = policy.summarizationModel || routed?.model;
    const { maxTokens } = policy;
    if (!provider || !model) throw new Error('dsh-world: no provider/model configured for compaction');
    const replayed = toolFreeMessages(foldQuietWakes(messages, name => this.isSendTool(name)));
    if (!hasConversation(replayed)) throw new Error('dsh-world: no visible conversation remains to summarize');
    const priorSummary = extractPriorSummary(replayed);
    const { session } = agent;
    const head = session.surface.nodes[0] === undefined ? undefined : session.eventAt(session.surface.nodes[0]);
    const system = head?.type === 'system/message' ? session.deriveEventMessage(head) : null;
    const header = session.requestHeader();
    const timeContext = formatTimeContext(new Date(), this.timeZone);
    const estimate = (message: Message) => this.ctx.tokenMeter.estimateMessage(message);
    let requests = 0;
    let usage: TokenUsage | undefined;
    const summaryMessage = (text: string) => createUserMessage({ source: { kind: 'dsh-world-summary-input' }, content: [{ type: 'text', text }] });
    const requestSummary = async (span: Message[], stage?: SummaryStage, note?: string): Promise<SummaryText> => {
      signal?.throwIfAborted();
      if (++requests > MAX_SUMMARY_REQUESTS) throw new Error('dsh-world: compaction exceeded its summary request limit');
      const extra = stage === 'merge'
        ? '按时间顺序合并较早和较晚两段摘要：较早摘要里的重要事实、人物、决定与未完成事项必须保留，不要丢弃或整段跳过；若有重复或后续更正，保留最新状态。'
        : note;
      const instruction = extra ? `${summaryInstruction}\n${extra}` : summaryInstruction;
      appendPluginRecord(session, 'plugin:dsh-world/compaction-request', { policyVersion: 2, provider, model, maxTokens, instruction, timeContext,
        replayedMessageIds: stage === 'merge' ? [] : span.map(message => message.id), ...(stage === undefined ? {} : { stage }) });
      await this.ctx.sessions.flush(session);
      const request = [
        ...(system ? [system] : []),
        ...(stage === 'fragment' && span[0]?.role === 'assistant' ? [summaryMessage('以下是要整理的一段较早对话。')] : []),
        ...span, summaryMessage(`${instruction}\n\n${timeContext}`),
      ];
      const assembler = new BlockAssembler();
      for await (const chunk of this.ctx.llm.stream({ provider, model, maxTokens, messages: request, ...(header?.tools === undefined ? {} : { tools: [...header.tools] }), toolHistory: session.toolHistory(), sessionId: session.id, purpose: 'compaction', ...(signal === undefined ? {} : { signal }) })) assembler.push(chunk);
      signal?.throwIfAborted();
      usage = combineUsage(usage, assembler.usage);
      const finish = assembler.finish;
      if (finish.kind === 'error' || finish.kind === 'aborted') throw llmError(finish.failure);
      if (finish.kind !== 'stop') throw new Error(`dsh-world: compaction summary truncated or invalid (${finish.kind})`);
      const rawOutput: ContentBlock[] = assembler.blocks();
      const text = rawOutput.flatMap(block => block.type === 'text' ? [block.text.trim()] : []).join(' ').replace(/\s*\r?\n\s*/g, ' ').trim().replace(leadEcho, '').trim();
      if (!text) throw new Error('dsh-world: summarizer returned no paragraph');
      return { text, rawOutput };
    };
    const combine = async ([older, newer]: SummarySplit): Promise<SummaryText> => {
      const left = await summarizeFragment(older);
      const right = await summarizeFragment(newer);
      return requestSummary([summaryMessage(`较早的摘要：${left.text}\n\n较晚的摘要：${right.text}`)], 'merge');
    };
    async function summarizeFragment(span: Message[]): Promise<SummaryText> {
      try { return await requestSummary(span, 'fragment'); }
      catch (error) {
        if (signal?.aborted || !exceedsContextWindow(error)) throw error;
        const parts = splitSummaryMessages(span, estimate);
        if (!parts) throw error;
        return combine(parts);
      }
    }
    const newOnlyNote = priorSummary
      ? '以“以下是此前交流的摘要”开头的更早摘要会在下一步单独合并；这里请按时间顺序整理该摘要之后的全部新增对话，从最早的新消息写到最后，不要跳过较早几天。'
      : undefined;
    let result: SummaryText;
    try { result = await requestSummary(replayed, undefined, newOnlyNote); }
    catch (error) {
      if (signal?.aborted || !exceedsContextWindow(error)) throw error;
      const visible = replayed.filter(message => (message.role === 'user' || message.role === 'assistant') && !isInjectedRuntimeMessage(message) && !isTimeContextSource(message.source) && !(message.role === 'user' && isCompactCheckpointSource(message.source)));
      const parts = splitSummaryMessages(visible, estimate);
      if (!parts) throw error;
      result = await combine(parts);
    }
    if (priorSummary) {
      result = await requestSummary([summaryMessage(`较早的摘要：${priorSummary}\n\n较晚的摘要：${result.text}`)], 'merge');
    }
    const tools = toolsUsed(messages);
    return { summary: [{ type: 'text', text: tools ? `${result.text}\n\n${tools}` : result.text }], rawOutput: result.rawOutput, provider, model, maxTokens, ...(usage ? { usage } : {}) };
  }
}
