import { BlockAssembler, isAgentLoopRequest, LlmRuntime, type GenerateOptions, type LlmResolvedModelInfo, type ReasoningEffortId, type RequestMessage, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { AffectPulse } from './backends.ts';
import { parseRole, roleInstruction, roleSchema } from './turn.ts';

export const CFC_PRIVATE_SESSION_ID = SessionId('dsh-world-cfc');

const maxOutputChars = 64 * 1024;
const maxChunks = 32 * 1024;
const privateCapability = 'dsh-world-cfc-private-v1' as const;
const instructions = `${roleInstruction}\nJSON Schema: ${JSON.stringify(roleSchema)}`;

export type CfcRoleOutput = ReturnType<typeof parseRole> & {
  expectReply?: number;
  pulse?: AffectPulse;
  pulseDegraded?: boolean;
};
export interface CfcRoleContract {
  instruction: string;
  schema: object;
  parse(raw: unknown): CfcRoleOutput;
}
export type CfcPrivateFault = 'capability' | 'dispatch' | 'output' | 'callback';
export interface CfcPrivateReservation {
  signal: AbortSignal;
  current(): boolean;
  onRole(role: CfcRoleOutput, signal: AbortSignal): void | Promise<void>;
}
export type ReasoningPreset = 'off' | 'least' | 'low' | 'medium' | 'high' | 'inherit' | (string & {});
export interface PrivateCallControls {
  reasoningEffort?: ReasoningEffortId;
  maxTokens?: number;
}
export interface CfcPrivateHost {
  readonly protocol: typeof privateCapability;
  readonly finalOnly?: boolean;
  supports(provider: string, model: string): boolean;
  /** Resolve exact model info for provider/model when supported by host runtime. */
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo | undefined>;
  /** Calls the same provider/model once, below public middleware. Must not log its request or raw response. */
  dispatch(request: GenerateOptions, role: { instruction: string; schema: object }): AsyncIterable<StreamChunk>;
  withContext?(request: GenerateOptions, text: string): AsyncIterable<StreamChunk>;
}

/** Resolve preset effort (using exact adapter effort `.id`) and safe output cap without hardcoded 2048 ceiling. */
export async function resolvePrivateCallControls(
  host: Pick<CfcPrivateHost, 'resolveModelInfo'>,
  provider: string,
  model: string,
  options: {
    preset?: ReasoningPreset;
    inheritEffort?: ReasoningEffortId;
    requestedMaxTokens?: number;
    fallbackMaxTokens?: number;
    signal?: AbortSignal;
  } = {},
): Promise<PrivateCallControls> {
  let info: LlmResolvedModelInfo | undefined;
  try { info = await host.resolveModelInfo?.(provider, model, options.signal); }
  catch { info = undefined; }

  let reasoningEffort: ReasoningEffortId | undefined;
  const preset = options.preset;
  const efforts = info?.reasoning?.efforts ?? [];
  if (preset === 'inherit') {
    if (options.inheritEffort && (!efforts.length || efforts.some(e => e.id === options.inheritEffort))) {
      reasoningEffort = options.inheritEffort;
    }
  } else if (preset && efforts.length) {
    if (preset === 'off') {
      const off = efforts.find(e => /^(none|off|minimal|disabled)$/i.test(String(e.id)) || /^(none|off|minimal|disabled)$/i.test(e.name));
      reasoningEffort = (off ?? efforts[0])?.id;
    } else if (preset === 'least') {
      reasoningEffort = efforts[0]?.id;
    } else if (preset === 'low') {
      reasoningEffort = efforts[Math.min(1, efforts.length - 1)]?.id;
    } else if (preset === 'medium') {
      reasoningEffort = efforts[Math.floor((efforts.length - 1) / 2)]?.id;
    } else if (preset === 'high') {
      reasoningEffort = efforts[efforts.length - 1]?.id;
    } else {
      const exact = efforts.find(e => e.id === preset);
      if (exact) reasoningEffort = exact.id;
    }
  }

  let maxTokens: number | undefined;
  if (typeof options.requestedMaxTokens === 'number' && Number.isSafeInteger(options.requestedMaxTokens) && options.requestedMaxTokens > 0) {
    maxTokens = options.requestedMaxTokens;
  } else if (typeof info?.defaultMaxTokens === 'number' && Number.isSafeInteger(info.defaultMaxTokens) && info.defaultMaxTokens > 0) {
    maxTokens = info.defaultMaxTokens;
  } else if (typeof options.fallbackMaxTokens === 'number' && Number.isSafeInteger(options.fallbackMaxTokens) && options.fallbackMaxTokens > 0) {
    maxTokens = options.fallbackMaxTokens;
  }
  return {
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
}

function mergeAdjacentUsers(messages: readonly RequestMessage[]): RequestMessage[] {
  const out: RequestMessage[] = [];
  for (const msg of messages) {
    const prev = out[out.length - 1];
    if (msg.role === 'user' && prev?.role === 'user') {
      out[out.length - 1] = {
        role: 'user',
        content: [...prev.content, { type: 'text', text: '\n' }, ...msg.content],
      };
    } else {
      out.push(msg);
    }
  }
  return out;
}

/**
 * Strip tool-protocol structures (tool-call blocks, tool result messages, developer tool updates)
 * and merge adjacent user messages so strict providers accept tool-free private role requests.
 */
export function projectPrivateRoleMessages(messages: readonly RequestMessage[]): RequestMessage[] {
  const projected: RequestMessage[] = [];
  for (const msg of messages) {
    if (msg.role === 'developer') continue;
    if (msg.role === 'tool') {
      const summary = msg.content
        .map(block => block.type === 'text' ? block.text : `[${block.type}]`)
        .join(' ')
        .replace(/\s+/gu, ' ')
        .trim();
      const clipped = [...summary].slice(0, 240).join('');
      if (clipped) {
        projected.push({ role: 'user', content: [{ type: 'text', text: `[工具结果摘要] ${clipped}` }] });
      }
      continue;
    }
    if (msg.role === 'assistant') {
      const textBlocks = msg.content.filter(block => block.type === 'text');
      const toolCalls = msg.content.filter(block => block.type === 'tool-call');
      if (!toolCalls.length) {
        if (textBlocks.length) projected.push({ ...msg, content: textBlocks });
        continue;
      }
      const names = [...new Set(toolCalls.map(b => b.name).filter(Boolean))];
      const note = names.length ? `[曾调用工具：${names.join('、')}]` : '[曾调用工具]';
      const content = [...textBlocks, { type: 'text' as const, text: note }];
      projected.push({ ...msg, content });
      continue;
    }
    projected.push(msg);
  }
  return mergeAdjacentUsers(projected);
}

// Only the provider sees this copy. The frozen session surface and the inbox stay untouched.
function withThoughts(request: GenerateOptions, text?: string, beforePartner = false): GenerateOptions {
  if (!text) return request;
  const messages = [...request.messages];
  const partner = beforePartner
    ? messages.findLastIndex(message => message.role === 'user' && message.source?.kind === 'user') : -1;
  const lastInput = partner >= 0 ? partner : messages.findLastIndex(message => message.role === 'user');
  messages.splice(lastInput < 0 ? messages.length : lastInput, 0, { role: 'user', content: [{ type: 'text', text }] });
  return { ...request, messages: mergeAdjacentUsers(messages) };
}

function getPrivateAdapterStream(runtime: unknown): ((options: GenerateOptions) => AsyncIterable<StreamChunk>) | undefined {
  if (runtime instanceof LlmRuntime) {
    const raw = Reflect.get(LlmRuntime.prototype, 'adapterStream');
    return typeof raw === 'function' ? raw as (options: GenerateOptions) => AsyncIterable<StreamChunk> : undefined;
  }
  // Structural capability check across dual package copies of @deepseek-ai/dsh-llm without weakening private boundary.
  if (!runtime || typeof runtime !== 'object') return undefined;
  const proto = Object.getPrototypeOf(runtime);
  if (!proto || proto === Object.prototype) return undefined;
  const raw = Reflect.get(proto, 'adapterStream');
  const stream = Reflect.get(proto, 'stream');
  const resolveModelInfo = Reflect.get(proto, 'resolveModelInfo');
  if (typeof raw === 'function' && typeof stream === 'function' && typeof resolveModelInfo === 'function') {
    return raw as (options: GenerateOptions) => AsyncIterable<StreamChunk>;
  }
  return undefined;
}

/** Verifies the internal adapterStream boundary directly on LlmRuntime without pinning a single package release string. */
export function createLockedDshPrivateHost(
  runtime: unknown, allowsRoute: (provider: string, model: string) => boolean,
  options: { finalOnly?: boolean | (() => boolean) } = {},
): CfcPrivateHost | undefined {
  const raw = getPrivateAdapterStream(runtime);
  if (!raw) return;
  const resolver = Reflect.get(runtime as object, 'resolveModelInfo');
  return Object.freeze({
    protocol: privateCapability,
    get finalOnly() {
      return typeof options.finalOnly === 'function' ? options.finalOnly() === true : options.finalOnly === true;
    },
    supports: allowsRoute,
    async resolveModelInfo(provider: string, model: string, signal?: AbortSignal) {
      if (typeof resolver !== 'function') return undefined;
      try { return await Reflect.apply(resolver, runtime, [provider, model, signal]) as LlmResolvedModelInfo; }
      catch { return undefined; }
    },
    async *withContext(request: GenerateOptions, text: string): AsyncIterable<StreamChunk> {
      if (!allowsRoute(request.provider, request.model) || request.signal?.aborted) { yield aborted(); return; }
      // Only the first chat step sees the preview. Preserve its tools and response format.
      const chunks = Reflect.apply(raw, runtime, [withThoughts(request, text, true)]) as AsyncIterable<StreamChunk>;
      for await (const chunk of chunks) {
        if (chunk.type !== 'finish') { yield chunk; continue; }
        // Keep replayState on tool-calls turns so providers such as Gemini retain thought_signature
        // for the next step; strip it on other finishes that may carry preview-bound metadata.
        if (chunk.reason.kind === 'tool-calls') { yield chunk; continue; }
        const { replayState: _replay, ...finish } = chunk;
        yield finish;
      }
    },
    dispatch(request: GenerateOptions, role: { instruction: string; schema: object }): AsyncIterable<StreamChunk> {
      const text = role.instruction === roleInstruction && role.schema === roleSchema
        ? instructions : `${role.instruction}\nJSON Schema: ${JSON.stringify(role.schema)}`;
      const messages = mergeAdjacentUsers([
        ...request.messages,
        { role: 'user', content: [{ type: 'text', text }] },
      ]);
      const privateRequest: GenerateOptions = { ...request, messages };
      return Reflect.apply(raw, runtime, [privateRequest]) as AsyncIterable<StreamChunk>;
    },
  });
}

function containsTools(request: GenerateOptions): boolean {
  return !!(request.tools?.length || request.toolHistory?.tools.length || request.toolHistory?.updates.some(update => update.additions.length));
}

const optionalUsage = ['totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const;
const isTokenCount = (n: number | undefined): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
function publicUsage(usage: TokenUsage | undefined): TokenUsage | undefined {
  if (!usage || !isTokenCount(usage.inputTokens) || !isTokenCount(usage.outputTokens)) return;
  const result: TokenUsage = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
  for (const key of optionalUsage) if (isTokenCount(usage[key])) result[key] = usage[key];
  return result;
}

const fail = (): StreamChunk => ({ type: 'finish', reason: {
  kind: 'error', failure: { code: 'DSH_WORLD_CFC_PRIVATE_OUTPUT', message: 'CfC 角色输出未通过校验，没有转发原始内容。' },
} });
const aborted = (): StreamChunk => ({ type: 'finish', reason: {
  kind: 'aborted', failure: { code: 'ABORTED', message: 'CfC 角色回合已过期，没有转发原始内容。' },
} });

export function unwrapPrivateJson(raw: string): string {
  let trimmed = raw.trim();
  // Strip leading complete <think>...</think> reasoning blocks if a provider leaked them into text content.
  while (/^<think>[\s\S]*?<\/think>\s*/i.test(trimmed)) {
    trimmed = trimmed.replace(/^<think>[\s\S]*?<\/think>\s*/i, '').trim();
  }
  // Strip only one outer Markdown code fence wrapping the whole payload; surrounding prose must still fail JSON.parse.
  const fenced = /^```(?:json)?(?:\s+|(?=\{))([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function normalizedPrivateResult(assembler: BlockAssembler, contract?: CfcRoleContract): CfcRoleOutput {
  const text = unwrapPrivateJson(assembler.blocks().map(block => block.type === 'text' ? block.text : '').join(''));
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('角色输出格式无效');
  const rawInner = typeof (parsed as Record<string, unknown>).innerVoice === 'string'
    ? ((parsed as Record<string, unknown>).innerVoice as string).replace(/\s+/gu, ' ').trim()
    : '';
  const rawReply = typeof (parsed as Record<string, unknown>).reply === 'string'
    ? ((parsed as Record<string, unknown>).reply as string).replace(/\s+/gu, ' ').trim()
    : '';
  // Check leak against untruncated innerVoice BEFORE any clipping or normalization.
  if (rawReply && rawInner && rawReply.includes(rawInner)) throw new Error('private field copied into reply');
  const result = contract ? contract.parse(parsed) : parseRole(parsed);
  if (result.reply?.replace(/\s+/gu, ' ').includes(result.innerVoice)) throw new Error('private field copied into reply');
  return result;
}

interface CollectResult {
  assembler?: BlockAssembler;
  usage?: TokenUsage;
  error?: Error;
  aborted?: boolean;
}

async function collectPrivate(chunks: AsyncIterable<StreamChunk>, valid: () => boolean): Promise<CollectResult> {
  const assembler = new BlockAssembler();
  const blockChars = new Map<number, number>();
  let totalChars = 0;
  let count = 0, finished = false;
  let lastUsage: TokenUsage | undefined;
  const setBlockLength = (index: number, nextLen: number) => {
    const prevLen = blockChars.get(index) ?? 0;
    if (nextLen > prevLen) {
      totalChars += nextLen - prevLen;
      blockChars.set(index, nextLen);
    }
    if (totalChars > maxOutputChars) throw new Error('private response too long');
  };
  try {
    for await (const chunk of chunks) {
      // Capture usage BEFORE checking valid() so cancellation racing with the final usage chunk never drops accounting.
      if (chunk.type === 'usage') {
        lastUsage = chunk.usage;
        assembler.push(chunk);
        if (!valid()) return { aborted: true, usage: publicUsage(lastUsage ?? assembler.usage) };
        continue;
      }
      if (!valid()) return { aborted: true, usage: publicUsage(lastUsage ?? assembler.usage) };
      if (++count > maxChunks || finished) throw new Error('invalid private stream');
      switch (chunk.type) {
        case 'reasoning-delta': break;
        case 'block-start':
          if (chunk.blockType === 'text') assembler.push(chunk);
          else if (chunk.blockType !== 'reasoning') throw new Error('unexpected private block');
          break;
        case 'block-end':
          if (chunk.block.type === 'reasoning') break;
          if (chunk.block.type !== 'text') throw new Error('unexpected private block');
          setBlockLength(chunk.index, chunk.block.text.length);
          assembler.push(chunk);
          break;
        case 'text-delta':
          setBlockLength(chunk.index, (blockChars.get(chunk.index) ?? 0) + chunk.text.length);
          assembler.push(chunk);
          break;
        case 'finish':
          if (chunk.reason.kind !== 'stop') throw new Error(`private response did not finish (${chunk.reason.kind})`);
          finished = true;
          break;
        default: throw new Error('unexpected private stream event');
      }
    }
    if (!finished) throw new Error('missing private stream finish');
    return { assembler, usage: publicUsage(lastUsage ?? assembler.usage) };
  } catch (error) {
    return {
      usage: publicUsage(lastUsage ?? assembler.usage),
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}

export async function privateJson(host: CfcPrivateHost, request: GenerateOptions, instruction: string, schema: object,
  valid: () => boolean, spent: (usage: TokenUsage, model: string, provider?: string) => void): Promise<unknown> {
  if (!valid() || !host.supports(request.provider, request.model) || containsTools(request)) throw new Error('Private route unavailable');
  // Providers such as opencode-go require a per-session routing header (e.g. x-opencode-session);
  // private calls without a sessionId fail with HTTP 400 before producing JSON.
  const routed = request.sessionId ? request : { ...request, sessionId: CFC_PRIVATE_SESSION_ID };
  const collected = await collectPrivate(host.dispatch(routed, { instruction, schema }), valid);
  // Idempotent call-level accounting: record valid usage once even when truncated, aborted, or invalid JSON.
  if (collected.usage) spent(collected.usage, request.model, request.provider);
  if (collected.error) throw collected.error;
  if (collected.aborted || !collected.assembler || !valid()) throw new Error('Expired private call');
  const parsed: unknown = JSON.parse(unwrapPrivateJson(collected.assembler.blocks().map(b => b.type === 'text' ? b.text : '').join('')));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('Private JSON must be an object');
  return parsed;
}

/** Ordinary calls pass unchanged. Once a private call starts, never fall back to original chunks or a second generation. */
export async function* streamCfcPrivateOutput(
  request: GenerateOptions, next: () => AsyncIterable<StreamChunk>, host: CfcPrivateHost | undefined,
  reserve: () => CfcPrivateReservation | undefined, fault: (code: CfcPrivateFault) => void,
  recent?: string,
  options?: { role?: CfcRoleContract; reasoningPreset?: ReasoningPreset },
): AsyncIterable<StreamChunk> {
  if (!host || host.protocol !== privateCapability || !isAgentLoopRequest(request) || !request.signal ||
      (containsTools(request) && !host.finalOnly)) { yield* next(); return; }

  let turn: CfcPrivateReservation | undefined;
  try { if (host.supports(request.provider, request.model)) turn = reserve(); }
  catch { fault('capability'); }
  if (!turn) { yield* next(); return; }

  const signal = AbortSignal.any([request.signal, turn.signal]);
  const valid = () => !signal.aborted && turn.current();
  if (!valid()) { yield aborted(); return; }
  let usage: TokenUsage | undefined;
  let role: CfcRoleOutput;
  let failure: CfcPrivateFault = 'dispatch';
  try {
    // With explicit final-only approval, strip tool declarations and fold historical tool protocol blocks.
    // A provider that returns a tool call anyway is rejected below before the host can execute it.
    const { tools: _tools, toolHistory: _history, ...privateRequest } = request;
    let effortPatch: { reasoningEffort?: ReasoningEffortId } = {};
    if (options?.reasoningPreset && options.reasoningPreset !== 'inherit') {
      const resolved = await resolvePrivateCallControls(host, request.provider, request.model, {
        preset: options.reasoningPreset,
        inheritEffort: request.reasoningEffort,
        signal,
      });
      if (resolved.reasoningEffort !== undefined) effortPatch = { reasoningEffort: resolved.reasoningEffort };
    }
    const projected: GenerateOptions = {
      ...privateRequest,
      ...effortPatch,
      messages: projectPrivateRoleMessages(privateRequest.messages),
      signal,
    };
    const contract = options?.role;
    const stream = host.dispatch(
      withThoughts(projected, recent),
      contract ? { instruction: contract.instruction, schema: contract.schema } : { instruction: roleInstruction, schema: roleSchema },
    );
    const collected = await collectPrivate(stream, valid);
    usage = collected.usage;
    if (collected.error) throw collected.error;
    if (collected.aborted || !collected.assembler) {
      if (usage) yield { type: 'usage', usage };
      yield aborted();
      return;
    }
    failure = 'output';
    role = normalizedPrivateResult(collected.assembler, contract);
    if (!valid()) {
      if (usage) yield { type: 'usage', usage };
      yield aborted();
      return;
    }
    failure = 'callback';
    await turn.onRole(role, signal);
    if (!valid()) {
      if (usage) yield { type: 'usage', usage };
      yield aborted();
      return;
    }
  } catch {
    if (usage) yield { type: 'usage', usage };
    if (signal.aborted) { yield aborted(); return; }
    fault(failure);
    yield fail();
    return;
  }
  if (usage) yield { type: 'usage', usage };
  if (role.reply !== null) {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: role.reply };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: role.reply } };
  }
  yield { type: 'finish', reason: { kind: 'stop' } };
}
