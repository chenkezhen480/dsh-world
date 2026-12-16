import { BlockAssembler, isAgentLoopRequest, LlmRuntime, type GenerateOptions, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm';
import { parseRole, roleInstruction, roleSchema } from './turn.ts';

const maxOutputChars = 64 * 1024;
const maxChunks = 32 * 1024;
const privateCapability = 'dsh-world-cfc-private-v1' as const;
const instructions = `${roleInstruction}\nJSON Schema: ${JSON.stringify(roleSchema)}`;

export type CfcRoleOutput = ReturnType<typeof parseRole>;
export type CfcPrivateFault = 'capability' | 'dispatch' | 'output' | 'callback';
export interface CfcPrivateReservation {
  signal: AbortSignal;
  current(): boolean;
  onRole(role: CfcRoleOutput, signal: AbortSignal): void | Promise<void>;
}
export interface CfcPrivateHost {
  readonly protocol: typeof privateCapability;
  readonly finalOnly?: boolean;
  supports(provider: string, model: string): boolean;
  /** Calls the same provider/model once, below public middleware. Must not log its request or raw response. */
  dispatch(request: GenerateOptions, role: { instruction: string; schema: typeof roleSchema }): AsyncIterable<StreamChunk>;
}

/** Verifies the internal adapterStream boundary directly on LlmRuntime without pinning a single package release string. */
export function createLockedDshPrivateHost(
  runtime: unknown, allowsRoute: (provider: string, model: string) => boolean,
  options: { finalOnly?: boolean | (() => boolean) } = {},
): CfcPrivateHost | undefined {
  if (!(runtime instanceof LlmRuntime)) return;
  const raw = Reflect.get(LlmRuntime.prototype, 'adapterStream');
  if (typeof raw !== 'function') return;
  return Object.freeze({
    protocol: privateCapability,
    get finalOnly() {
      return typeof options.finalOnly === 'function' ? options.finalOnly() === true : options.finalOnly === true;
    },
    supports: allowsRoute,
    dispatch(request: GenerateOptions, role: { instruction: string; schema: typeof roleSchema }): AsyncIterable<StreamChunk> {
      const text = role.instruction === roleInstruction && role.schema === roleSchema
        ? instructions : `${role.instruction}\nJSON Schema: ${JSON.stringify(role.schema)}`;
      const privateRequest: GenerateOptions = { ...request, messages: [...request.messages, {
        role: 'user', content: [{ type: 'text', text }],
      }] };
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

function unwrapPrivateJson(raw: string): string {
  const trimmed = raw.trim();
  // Strip only one outer Markdown code fence wrapping the whole payload; surrounding prose must still fail JSON.parse.
  const fenced = /^```(?:json)?(?:\s+|(?=\{))([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function normalizedPrivateResult(assembler: BlockAssembler): CfcRoleOutput {
  const text = unwrapPrivateJson(assembler.blocks().map(block => block.type === 'text' ? block.text : '').join(''));
  const result = parseRole(JSON.parse(text));
  // An otherwise valid reply must not simply copy the private field verbatim.
  if (result.reply?.replace(/\s+/gu, ' ').includes(result.innerVoice)) throw new Error('private field copied into reply');
  return result;
}

/** Ordinary calls pass unchanged. Once a private call starts, never fall back to original chunks or a second generation. */
export async function* streamCfcPrivateOutput(
  request: GenerateOptions, next: () => AsyncIterable<StreamChunk>, host: CfcPrivateHost | undefined,
  reserve: () => CfcPrivateReservation | undefined, fault: (code: CfcPrivateFault) => void,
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
  const assembler = new BlockAssembler();
  let role: CfcRoleOutput, count = 0, chars = 0, finished = false;
  let failure: CfcPrivateFault = 'dispatch';
  try {
    // With explicit final-only approval, strip tool declarations from this dispatch only.
    // A provider that returns a tool call anyway is rejected below before the host can execute it.
    const { tools: _tools, toolHistory: _history, ...privateRequest } = request;
    for await (const chunk of host.dispatch({ ...privateRequest, signal }, { instruction: roleInstruction, schema: roleSchema })) {
      if (!valid()) { yield aborted(); return; }
      if (++count > maxChunks || finished) throw new Error('invalid private stream');
      switch (chunk.type) {
        case 'usage': assembler.push(chunk); break;
        case 'reasoning-delta': break;
        case 'block-start':
          if (chunk.blockType === 'text') assembler.push(chunk);
          else if (chunk.blockType !== 'reasoning') throw new Error('unexpected private block');
          break;
        case 'block-end':
          if (chunk.block.type === 'reasoning') break;
          if (chunk.block.type !== 'text') throw new Error('unexpected private block');
          chars += chunk.block.text.length;
          if (chars > maxOutputChars) throw new Error('private response too long');
          assembler.push(chunk);
          break;
        case 'text-delta':
          chars += chunk.text.length;
          if (chars > maxOutputChars) throw new Error('private response too long');
          assembler.push(chunk);
          break;
        case 'finish':
          if (chunk.reason.kind !== 'stop') throw new Error('private response did not finish');
          finished = true;
          break;
        default: throw new Error('unexpected private stream event');
      }
    }
    failure = 'output';
    if (!finished) throw new Error('missing private stream finish');
    role = normalizedPrivateResult(assembler);
    if (!valid()) { yield aborted(); return; }
    failure = 'callback';
    await turn.onRole(role, signal);
    if (!valid()) { yield aborted(); return; }
  } catch {
    if (signal.aborted) { yield aborted(); return; }
    fault(failure);
    yield fail();
    return;
  }
  const usage = publicUsage(assembler.usage);
  if (usage) yield { type: 'usage', usage };
  if (role.reply !== null) {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: role.reply };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: role.reply } };
  }
  yield { type: 'finish', reason: { kind: 'stop' } };
}
