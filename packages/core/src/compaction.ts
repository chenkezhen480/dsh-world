import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type {} from '@deepseek-ai/dsh-agent-loop';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { isCompactCheckpointSource, toolPairingBalancedAfter, type CompactionResult } from '@deepseek-ai/dsh-compaction';
import BasicCompactionEngine, { type BasicCompactionConfig, type ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic';
import { BlockAssembler, CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, createUserMessage, type ContentBlock, type LlmFailure, type Message, type RequestMessage, type TokenUsage } from '@deepseek-ai/dsh-llm';
import { SessionSeq, type Session } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-token-meter';
import { visibleText } from './archive.ts';
import { formatTimeContext, isTimeContextSource } from './timeContext.ts';
import { appendPluginRecord } from './hostContract.ts';

// Mirrors BasicCompactionEngine's sole subclass hook so this package stays compatible across DSH 0.3 and 0.4.
interface SummaryInput {
  readonly tools?: readonly NonNullable<Parameters<Context['llm']['stream']>[0]['tools']>[number][];
  readonly messages: readonly RequestMessage[];
}
type SummaryOutput = {
  summary: ContentBlock[];
  provider: string;
  model: string;
  maxTokens?: number;
  usage?: TokenUsage;
} & (
  | { rawOutput: ContentBlock[]; llmStreamCall: true }
  | { rawOutput?: ContentBlock[]; llmStreamCall?: never }
);

const summaryInstruction = [
  '现在暂停对话，改为执行上下文压缩：把上面这段会话中双方的交流整理成一段精炼的中文摘要，供你之后接着对话使用。',
  '按时间顺序整理这次压缩范围内的对话，从头到尾覆盖，不要合并或续写此前的旧摘要。保留用户的意图、情绪与关系进展、明确要求、重要事实、已作决定、未完成事项和最近进展；最后一条用户发言尽量按原意完整保留。',
  '按原文保留行动的状态。已经完成的事写为已完成，明确还没做的事才写为未完成。有后续更正时保留最新状态。',
  '以【我的时间】（较早的是【你的时间】）开头的消息是你自己定的闹钟和留给自己的话，不是用户说的话；把它们当作你自己的安排来记，不要算作用户发言。',
  '开头写着“这是我最近的聊天记录”（较早的写着“这是我们最近的聊天记录”、“最近的聊天记忆”或“最近的相处记忆”）的记忆资料、以【别处的近期记录】开头的跨会话同步记录和以【我记着的事】开头的笔记、系统提示里的自述和世界提示词、以【别处的动静】开头的未读计数、以“Time sampled”开头或含“我的时间没有限制”的时间块，以及以【每轮提示】、【我的闹钟】、“对话里的关键词不清楚的话”（旧版留下的提醒）或“笔记中没有的”开头的提醒，都不要写进摘要。以【我的心情值】开头的是已经不用的旧心情快照，也不要写进摘要。工具调用过程已从会话中删除，不要提及工具。',
  '保留准确的姓名、日期、数字和标识，分清每件事是谁说的、谁做的。以第一人称「我」来写我自己说过的话、做过的事、想法和感受，不要用「她」「他」或我自己的名字以第三人称旁白指代自己；对方用对方名字或「对方」，不要把交流写成替角色排台词的旁观记录。不要标题、列表或分段，不要开头语，不要补写原文没有的事实，不要调用任何工具，直接输出摘要正文。',
].join('\n');
// The model tends to echo the checkpoint lead it saw on earlier summaries; the frame adds it once.
const leadEcho = /^以下是此前交流的摘要[^：:]{0,40}[：:]\s*/;
// Re-injected after every successful compaction by the memory runtime (her mood snapshots, gone since 0.8.4, only linger in
// older sessions); replayed only as cacheable prefix.
export const injectedSources: ReadonlySet<string> = new Set([
  'time-context', 'dsh-world-history', 'dsh-world-history-delta', 'dsh-world-mood', 'dsh-world-cfc-mood', 'dsh-world-cfc-trigger', 'dsh-world-elsewhere', 'dsh-world-look-back',
  'dsh-world-auto-recall', 'dsh-world-turn-prompt', 'dsh-world-alarm-state',
  'cua-activity', 'cua-held-inputs', 'cua-inputs-released',
]);
const hasSource = (message: RequestMessage): message is Message => 'source' in message && message.source !== undefined;
/** Narrowly identifies the English `<system-reminder>` emitted by host `PtcToolRegistry` for `cua_run_code` on resumed sessions. */
export function isPtcModeReminder(message: Pick<Message, 'source' | 'content'>): boolean {
  if ((message.source?.kind as string | undefined) !== 'ptc-mode') return false;
  if (!message.content.length || !message.content.every(block => block.type === 'text')) return false;
  const text = message.content.map(block => block.text).join('\n').trim();
  return /^<system-reminder>\s*This session has a fresh persistent PTC environment for `cua_run_code`\./.test(text);
}
export const isInjectedRuntimeMessage = (message: RequestMessage): boolean =>
  hasSource(message) && (injectedSources.has(message.source.kind) || isPtcModeReminder(message));

type SummaryStage = 'fragment' | 'merge';
interface SummaryAudit { policyVersion: 2; provider: string; model: string; maxTokens: number; instruction: string; timeContext: string; replayedMessageIds: string[]; stage?: SummaryStage }
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap { 'plugin:dsh-world/compaction-request': SummaryAudit }
}

export type ToolFreeCompactionConfig = BasicCompactionConfig & {
  timeZone?: string;
  /** Legacy field ignored on DSH 0.3/0.4, where BasicCompactionEngine reads contextWindow from the adapter. */
  defaultContextWindow?: number;
  /** DSH 0.4+ option kept here so consumers can pass it cleanly while compiling against 0.3 types. */
  retainTail?: boolean;
  quoteRatio?: number;
  quoteTokens?: number;
  quoteBeforeSummary?: boolean;
  includeFailedToolCalls?: boolean;
};
interface Target { provider: string; model: string }

const FALLBACK_BASIC_KEYS: ReadonlySet<string> = new Set([
  'thresholdRatio', 'headroomTokens', 'retainRatio', 'retainTokens',
  'summarizationProvider', 'summarizationModel', 'maxTokens',
  'compactionRetries', 'maxOverflowRetries', 'modelPolicies', 'auto',
]);
const basicConfigDict = ((BasicCompactionEngine as unknown as { Config?: { dict?: Record<string, unknown> } }).Config?.dict) ?? {};
const acceptedBasicKeys: ReadonlySet<string> = Object.keys(basicConfigDict).length
  ? new Set(Object.keys(basicConfigDict))
  : FALLBACK_BASIC_KEYS;

function pickAccepted(raw: Record<string, unknown>, accepted: ReadonlySet<string>, extra: readonly string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && (accepted.has(key) || extra.includes(key))) out[key] = value;
  }
  return out;
}

/**
 * Translates world compaction config into the exact keys the installed BasicCompactionEngine accepts.
 * Defaults to tool-free summary checkpoints (`quoteTokens: 0` on 0.4+, `retainTokens: 0` on 0.2/0.3)
 * unless the caller explicitly opts into retaining raw tail messages or quoting them.
 */
export function toBasicConfig(config: ToolFreeCompactionConfig, accepted: ReadonlySet<string> = acceptedBasicKeys): BasicCompactionConfig & { quoteTokens?: number } {
  const filtered = pickAccepted(config as Record<string, unknown>, accepted);
  if (Array.isArray(config.modelPolicies)) {
    filtered.modelPolicies = config.modelPolicies.map(entry =>
      pickAccepted(entry as unknown as Record<string, unknown>, accepted, ['provider', 'model']));
  }
  if (accepted.has('quoteTokens')) {
    if (config.retainTail === undefined && config.retainRatio === undefined && config.retainTokens === undefined
      && config.quoteTokens === undefined && config.quoteRatio === undefined) {
      filtered.quoteTokens = 0;
    }
  } else if (accepted.has('retainTokens') && config.retainTokens === undefined && config.retainRatio === undefined) {
    filtered.retainTokens = 0;
  }
  return filtered as BasicCompactionConfig & { quoteTokens?: number };
}

/** Fold quiet runs in the summary request only. The session keeps every original message. */
export function foldQuietWakes(messages: readonly RequestMessage[], isSendTool: (name: string) => boolean = () => false): readonly RequestMessage[] {
  const folded: RequestMessage[] = [];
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
        const kind = hasSource(next) ? next.source.kind : undefined;
        if (!isInjectedRuntimeMessage(next) || kind === 'dsh-world-life' || kind === 'dsh-world-cfc-trigger') break;
        continue;
      }
      if (next.role === 'assistant' && visibleText(next.content).trim()) return true;
    }
    return false;
  };
  for (const [index, message] of messages.entries()) {
    const source = hasSource(message) ? message.source : undefined;
    if (message.role === 'user' && source?.kind === 'dsh-world-life' && source.quietWake) {
      if (!count) finish(index);
      current = index;
      count++;
    } else if (count && message.role === 'user' && source?.kind === 'dsh-world-cfc-trigger') {
      // Preserve real visible CfC proactive replies: end the preceding quiet-wake run right before this trigger.
      if (hasVisibleCfcReply(index)) finish(index, true);
    } else if (count && message.role === 'user' && !(source?.kind === 'dsh-world-life' && source.wakeClosing)) {
      const externalNews = source?.kind === 'dsh-world-elsewhere' || source?.kind === 'dsh-world-history-delta';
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
export function toolFreeMessages(messages: readonly RequestMessage[]): RequestMessage[] {
  const kept: RequestMessage[] = [];
  for (const message of messages) {
    if (message.role === 'tool') continue;
    // Strip transient CfC mood/trigger prompt injections from compaction summarization input while keeping visible replies.
    if (message.role === 'user' && hasSource(message) && (message.source.kind === 'dsh-world-cfc-mood' || message.source.kind === 'dsh-world-cfc-trigger')) continue;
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
export function toolsUsed(messages: readonly RequestMessage[]): string | undefined {
  const names = new Set(messages.flatMap(message => message.role === 'assistant' ? message.content.flatMap(block => block.type === 'tool-call' ? [block.name] : []) : []));
  return names.size ? `${TOOLS_LEAD}${[...names].sort().join('、')}` : undefined;
}

export function hasConversation(messages: readonly RequestMessage[]): boolean {
  return messages.some(message =>
    (message.role === 'user' || message.role === 'assistant')
    && hasSource(message)
    && !isInjectedRuntimeMessage(message)
    && !isTimeContextSource(message.source)
    && !(message.role === 'user' && isCompactCheckpointSource(message.source))
    && visibleText(message.content).trim());
}

function routedTarget(session: Session): Target | undefined {
  const config = session.requestHeader()?.config;
  return config?.provider && config.model ? { provider: config.provider, model: config.model } : undefined;
}

/** Matches BasicCompactionEngine's answered-route rule without touching its private projection. */
function latestAnsweredRoute(session: Session): Target | undefined {
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    const event = session.eventAt(SessionSeq(seq));
    if (event?.type !== 'assistant/message') continue;
    const source = event.data.message.source as { provider?: unknown; model?: unknown } | undefined;
    if (typeof source?.provider === 'string' && source.provider && typeof source.model === 'string' && source.model) {
      return { provider: source.provider, model: source.model };
    }
  }
  return undefined;
}

function resolveSummaryPolicy(config: ResolvedConfig, target: Target | undefined): { summarizationProvider: string; summarizationModel: string; maxTokens: number } {
  const override = target && config.modelPolicies.find(policy => policy.provider === target.provider && policy.model === target.model);
  return {
    summarizationProvider: override?.summarizationProvider ?? config.summarizationProvider,
    summarizationModel: override?.summarizationModel ?? config.summarizationModel,
    maxTokens: override?.maxTokens ?? config.maxTokens,
  };
}

/** Everything after the system head through the newest cut that splits no tool call from its result. */
function selectWholeRange(session: Session): { start: SessionSeq; end: SessionSeq } | null {
  const nodes = session.surface.nodes;
  if (!nodes.length) return null;
  const firstIdx = session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0;
  let endIdx = nodes.length - 1;
  while (endIdx >= firstIdx && !toolPairingBalancedAfter(session, nodes[endIdx])) endIdx -= 1;
  return endIdx < firstIdx ? null : { start: nodes[firstIdx], end: nodes[endIdx] };
}

/**
 * Raises a failure with its own code, ours or a provider's. DSH 0.2.2-rc.3 narrows the constructor's code to its built-in
 * ones (only `LlmError.fromFailure`, which 0.2.1 lacks, takes any); the runtime check is unchanged.
 */
export const llmError = (failure: LlmFailure) => new LlmError(failure.message, failure.code as ConstructorParameters<typeof LlmError>[1], failure);

const MAX_SUMMARY_REQUESTS = 32;
const exceedsContextWindow = (error: unknown) => error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE;
type SummaryText = { text: string; rawOutput: ContentBlock[] };
type SummarySplit = [RequestMessage[], RequestMessage[]];

function splitSummaryMessage(message: RequestMessage): [RequestMessage, RequestMessage] | undefined {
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

function splitSummaryMessages(messages: RequestMessage[], estimate: (message: RequestMessage) => number): SummarySplit | undefined {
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

/**
 * Reuses DSH's official BasicCompactionEngine for scheduling, thresholds, overflow recovery,
 * model-switch checks, locking, and checkpoint commits; overrides only `summarize()` to keep
 * tool-free first-person Chinese summaries with quiet-wake folding and split/merge fallback.
 */
export default class ToolFreeCompaction extends BasicCompactionEngine {
  static override Config = z.object({ ...basicConfigDict, timeZone: z.string() }) as unknown as z<ToolFreeCompactionConfig>;
  private readonly timeZone: string;

  constructor(ctx: Context, config: ToolFreeCompactionConfig = {}) {
    super(ctx, toBasicConfig(config));
    this.timeZone = config.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  /**
   * Summarizes the whole conversation inside the running turn, before its next request; null when there is nothing to
   * summarize. Used by the world runtime on a cold session's first step (#36).
   */
  async compactWhole(agent: Agent, signal: AbortSignal): Promise<CompactionResult | null> {
    if (!routedTarget(agent.session)) return null;
    const range = selectWholeRange(agent.session);
    return range && this.compactRegion(range.start, range.end, agent, signal);
  }

  protected isSendTool(_name: string): boolean {
    return false;
  }

  protected override async summarize(input: SummaryInput, agent: Agent, signal?: AbortSignal): Promise<SummaryOutput> {
    signal?.throwIfAborted();
    const { session } = agent;
    const fallbackRoute = agent.options.provider && agent.options.model
      ? { provider: agent.options.provider, model: agent.options.model }
      : undefined;
    const conversation = latestAnsweredRoute(session) ?? routedTarget(session) ?? fallbackRoute;
    const policy = resolveSummaryPolicy(this.config, conversation);
    const provider = policy.summarizationProvider || conversation?.provider;
    const model = policy.summarizationModel || conversation?.model;
    const { maxTokens } = policy;
    if (!provider || !model) throw new Error('dsh-world: no provider/model configured for compaction');

    const system = input.messages[0]?.role === 'system' ? input.messages[0] : undefined;
    const body = system ? input.messages.slice(1) : input.messages;
    // Only summarize messages since the last checkpoint; older history stays in archive.sqlite and diaries.
    const replayed = toolFreeMessages(
      foldQuietWakes(body, name => this.isSendTool(name))
        .filter(message => !(message.role === 'user' && hasSource(message) && isCompactCheckpointSource(message.source))),
    );
    if (!hasConversation(replayed)) throw new Error('dsh-world: no visible conversation remains to summarize');

    const timeContext = formatTimeContext(new Date(), this.timeZone);
    const estimate = (message: RequestMessage) => this.ctx.tokenMeter.estimateMessage(message as Message);
    let requests = 0;
    let usage: TokenUsage | undefined;
    const summaryMessage = (text: string) => createUserMessage({ source: { kind: 'dsh-world-summary-input' }, content: [{ type: 'text', text }] });
    const requestSummary = async (span: RequestMessage[], stage?: SummaryStage, note?: string): Promise<SummaryText> => {
      signal?.throwIfAborted();
      if (++requests > MAX_SUMMARY_REQUESTS) throw new Error('dsh-world: compaction exceeded its summary request limit');
      const extra = stage === 'merge'
        ? '按时间顺序合并较早和较晚两段摘要：较早摘要里的重要事实、人物、决定与未完成事项必须保留，不要丢弃或整段跳过；若有重复或后续更正，保留最新状态。合并时继续用第一人称「我」指代自己，不要退回第三人称「她」或名字旁白。'
        : note;
      const instruction = extra ? `${summaryInstruction}\n${extra}` : summaryInstruction;
      appendPluginRecord(session, 'plugin:dsh-world/compaction-request', {
        policyVersion: 2, provider, model, maxTokens, instruction, timeContext,
        replayedMessageIds: stage === 'merge' ? [] : span.flatMap(message => 'id' in message && typeof message.id === 'string' ? [message.id] : []),
        ...(stage === undefined ? {} : { stage }),
      });
      await this.ctx.sessions.flush(session);
      const request: RequestMessage[] = [
        ...(system ? [system] : []),
        ...(span[0]?.role === 'assistant' ? [summaryMessage('以下是要整理的一段较早对话。')] : []),
        ...span,
        summaryMessage(`${instruction}\n\n${timeContext}`),
      ];
      const assembler = new BlockAssembler();
      for await (const chunk of this.ctx.llm.stream({
        provider, model, maxTokens, messages: request,
        ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
        toolHistory: session.toolHistory(), sessionId: session.id, purpose: 'compaction',
        ...(signal === undefined ? {} : { signal }),
      })) assembler.push(chunk);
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
    async function summarizeFragment(span: RequestMessage[]): Promise<SummaryText> {
      try { return await requestSummary(span, 'fragment'); }
      catch (error) {
        if (signal?.aborted || !exceedsContextWindow(error)) throw error;
        const parts = splitSummaryMessages(span, estimate);
        if (!parts) throw error;
        return combine(parts);
      }
    }
    let result: SummaryText;
    try { result = await requestSummary(replayed); }
    catch (error) {
      if (signal?.aborted || !exceedsContextWindow(error)) throw error;
      const visible = replayed.filter(message =>
        (message.role === 'user' || message.role === 'assistant')
        && hasSource(message)
        && !isInjectedRuntimeMessage(message)
        && !isTimeContextSource(message.source));
      const parts = splitSummaryMessages(visible, estimate);
      if (!parts) throw error;
      result = await combine(parts);
    }
    const tools = toolsUsed(body);
    return {
      summary: [{ type: 'text', text: tools ? `${result.text}\n\n${tools}` : result.text }],
      rawOutput: result.rawOutput,
      ...(requests === 1 ? { llmStreamCall: true as const } : {}),
      provider, model, maxTokens,
      ...(usage ? { usage } : {}),
    };
  }
}
