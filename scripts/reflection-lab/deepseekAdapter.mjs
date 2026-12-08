import {
  assertUsableApiKey,
  attributionHeaders,
  isContextWindowExceededError,
  isQuotaExceededError,
  LlmAdapter,
  LlmError,
  ProviderRequestId,
  ToolCallId,
} from '@deepseek-ai/dsh-llm';

export const DEFAULT_DEEPSEEK_ANTHROPIC_URL = 'https://api.deepseek.com/anthropic/v1/messages';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';
const DEFAULT_MAX_TOKENS = 4096;
const ANTHROPIC_VERSION = '2023-06-01';

function safeJsonObject(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed };
  } catch {
    return {};
  }
}

function renderContentText(blocks) {
  return (blocks ?? [])
    .flatMap(block => {
      if (block.type === 'text') return block.text ? [block.text] : [];
      if (block.type === 'image' || block.type === 'file') return [JSON.stringify({ type: block.type, attachment: block.attachment })];
      return [];
    })
    .join('\n');
}

function pushCoalesced(target, role, blocks) {
  if (!blocks.length) return;
  const prev = target.at(-1);
  if (prev && prev.role === role) {
    prev.content.push(...blocks);
    return;
  }
  target.push({ role, content: blocks });
}

/**
 * Translate a DSH `GenerateOptions` payload into a DeepSeek Anthropic Messages API request body.
 */
export function buildAnthropicRequest(options, defaultModel = DEFAULT_DEEPSEEK_MODEL, defaultMaxTokens = DEFAULT_MAX_TOKENS) {
  const systemParts = [];
  if (typeof options.system === 'string' && options.system.trim()) systemParts.push(options.system.trim());

  const rawMessages = options.messages ?? [];
  const messages = [];
  for (let i = 0; i < rawMessages.length; i++) {
    const msg = rawMessages[i];
    if (msg.role === 'system') {
      const text = renderContentText(msg.content).trim();
      if (text) systemParts.push(text);
      continue;
    }

    if (msg.role === 'user' || msg.role === 'developer') {
      const blocks = [];
      for (const block of msg.content ?? []) {
        if (block.type === 'text') {
          if (block.text) blocks.push({ type: 'text', text: block.text });
        } else if (block.type === 'image' || block.type === 'file') {
          blocks.push({ type: 'text', text: JSON.stringify({ type: block.type, attachment: block.attachment }) });
        }
      }
      pushCoalesced(messages, 'user', blocks);
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks = [];
      for (const block of msg.content ?? []) {
        if (block.type === 'text') {
          if (block.text) blocks.push({ type: 'text', text: block.text });
        } else if (block.type === 'tool-call') {
          blocks.push({
            type: 'tool_use',
            id: String(block.id),
            name: block.name,
            input: safeJsonObject(block.arguments),
          });
        }
      }
      if (!blocks.length && i < rawMessages.length - 1) {
        blocks.push({ type: 'text', text: ' ' });
      }
      pushCoalesced(messages, 'assistant', blocks);
      continue;
    }

    if (msg.role === 'tool') {
      const callId = String(msg.toolCallId ?? msg.source?.callId ?? '');
      const content = renderContentText(msg.content);
      pushCoalesced(messages, 'user', [
        {
          type: 'tool_result',
          tool_use_id: callId,
          content,
          ...(msg.isError ? { is_error: true } : {}),
        },
      ]);
    }
  }

  const tools = options.tools?.length
    ? options.tools.map(tool => ({
      name: tool.name,
      description: tool.description ?? '',
      input_schema: tool.parameters?.type === 'object'
        ? tool.parameters
        : { type: 'object', properties: {}, ...(tool.parameters ?? {}) },
    }))
    : undefined;

  return {
    model: options.model || defaultModel,
    max_tokens: options.maxTokens ?? defaultMaxTokens,
    stream: true,
    thinking: { type: 'disabled' },
    ...(systemParts.length ? { system: systemParts.join('\n\n') } : {}),
    messages,
    ...(tools ? { tools } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.stop?.length ? { stop_sequences: options.stop } : {}),
  };
}

function mapStopReason(stopReason, sawToolUse) {
  if (stopReason === 'tool_use' || (stopReason == null && sawToolUse)) return { kind: 'tool-calls' };
  if (stopReason === 'max_tokens') return { kind: 'max-tokens' };
  return { kind: 'stop' };
}

function classifyHttpCode(status, detail) {
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 429) return isQuotaExceededError(detail) ? 'QUOTA' : 'RATE_LIMIT';
  if (isContextWindowExceededError(detail)) return 'CONTEXT_WINDOW_EXCEEDED';
  if (isQuotaExceededError(detail)) return 'QUOTA';
  return 'PROVIDER_ERROR';
}

async function* iterateSseEvents(stream) {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let dataLines = [];

  const flushEvent = () => {
    if (!eventName && !dataLines.length) return null;
    const payload = { event: eventName || 'message', data: dataLines.join('\n') };
    eventName = '';
    dataLines = [];
    return payload;
  };

  const processLines = function* (text, final = false) {
    buffer += text;
    const lines = buffer.split(/\r?\n/);
    buffer = final ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      if (line === '') {
        const evt = flushEvent();
        if (evt) yield evt;
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') eventName = value;
      else if (field === 'data') dataLines.push(value);
    }
    if (final) {
      const evt = flushEvent();
      if (evt) yield evt;
    }
  };

  for await (const chunk of stream) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    yield* processLines(text, false);
  }
  const tail = decoder.decode();
  yield* processLines(tail, true);
}

/**
 * Parse an Anthropic Messages SSE byte/string stream into DSH `StreamChunk` objects.
 */
export async function* parseAnthropicSse(stream) {
  const blocks = new Map();
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens;
  let cacheWriteTokens;
  let stopReason;
  let sawToolUse = false;
  let sawMessageEvent = false;
  let finished = false;

  const mergeUsage = raw => {
    if (!raw || typeof raw !== 'object') return;
    if (typeof raw.input_tokens === 'number') inputTokens = raw.input_tokens;
    if (typeof raw.output_tokens === 'number') outputTokens = raw.output_tokens;
    if (typeof raw.cache_read_input_tokens === 'number') cacheReadTokens = raw.cache_read_input_tokens;
    if (typeof raw.cache_creation_input_tokens === 'number') cacheWriteTokens = raw.cache_creation_input_tokens;
  };

  const emitStopAndFinish = function* () {
    if (finished) return;
    finished = true;
    for (const [index, state] of blocks) {
      if (state.closed) continue;
      state.closed = true;
      if (state.blockType === 'text') yield { type: 'block-end', index, block: { type: 'text', text: state.text } };
      else if (state.blockType === 'reasoning') yield { type: 'block-end', index, block: { type: 'reasoning', text: state.text } };
      else if (state.blockType === 'tool-call') {
        yield {
          type: 'block-end',
          index,
          block: { type: 'tool-call', id: state.id, name: state.name, arguments: state.arguments || '{}' },
        };
      }
    }
    yield {
      type: 'usage',
      usage: {
        inputTokens,
        outputTokens,
        ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
        ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
      },
    };
    yield { type: 'finish', reason: mapStopReason(stopReason, sawToolUse) };
  };

  for await (const evt of iterateSseEvents(stream)) {
    if (!evt.data || evt.data === '[DONE]') continue;
    let payload;
    try {
      payload = JSON.parse(evt.data);
    } catch {
      continue;
    }

    const type = payload.type || evt.event;
    if (type === 'message_start') {
      sawMessageEvent = true;
      mergeUsage(payload.message?.usage);
      continue;
    }

    if (type === 'content_block_start') {
      sawMessageEvent = true;
      const index = Number(payload.index ?? 0);
      const cb = payload.content_block ?? {};
      if (cb.type === 'tool_use') {
        sawToolUse = true;
        const id = ToolCallId(String(cb.id ?? `call-${index}`));
        const name = String(cb.name ?? '');
        const initialArgs = cb.input && typeof cb.input === 'object' && !Array.isArray(cb.input) && Object.keys(cb.input).length > 0
          ? JSON.stringify(cb.input)
          : '';
        blocks.set(index, { blockType: 'tool-call', id, name, arguments: initialArgs, closed: false });
        yield { type: 'block-start', index, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index, id, name, argumentsDelta: initialArgs };
      } else if (cb.type === 'thinking') {
        const text = typeof cb.thinking === 'string' ? cb.thinking : '';
        blocks.set(index, { blockType: 'reasoning', text, closed: false });
        yield { type: 'block-start', index, blockType: 'reasoning' };
        if (text) yield { type: 'reasoning-delta', index, text };
      } else {
        const text = typeof cb.text === 'string' ? cb.text : '';
        blocks.set(index, { blockType: 'text', text, closed: false });
        yield { type: 'block-start', index, blockType: 'text' };
        if (text) yield { type: 'text-delta', index, text };
      }
      continue;
    }

    if (type === 'content_block_delta') {
      const index = Number(payload.index ?? 0);
      const delta = payload.delta ?? {};
      const state = blocks.get(index);
      if (!state || state.closed) continue;
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        state.text += delta.text;
        yield { type: 'text-delta', index, text: delta.text };
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        state.text += delta.thinking;
        yield { type: 'reasoning-delta', index, text: delta.thinking };
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        state.arguments += delta.partial_json;
        yield { type: 'tool-call-delta', index, id: state.id, name: state.name, argumentsDelta: delta.partial_json };
      }
      continue;
    }

    if (type === 'content_block_stop') {
      const index = Number(payload.index ?? 0);
      const state = blocks.get(index);
      if (!state || state.closed) continue;
      state.closed = true;
      if (state.blockType === 'text') yield { type: 'block-end', index, block: { type: 'text', text: state.text } };
      else if (state.blockType === 'reasoning') yield { type: 'block-end', index, block: { type: 'reasoning', text: state.text } };
      else if (state.blockType === 'tool-call') {
        yield {
          type: 'block-end',
          index,
          block: { type: 'tool-call', id: state.id, name: state.name, arguments: state.arguments || '{}' },
        };
      }
      continue;
    }

    if (type === 'message_delta') {
      sawMessageEvent = true;
      if (payload.delta?.stop_reason !== undefined) stopReason = payload.delta.stop_reason;
      mergeUsage(payload.usage);
      continue;
    }

    if (type === 'message_stop') {
      yield* emitStopAndFinish();
      continue;
    }

    if (type === 'error') {
      finished = true;
      const errMsg = payload.error?.message || payload.message || 'Anthropic SSE stream error';
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { message: String(errMsg), code: classifyHttpCode(undefined, String(errMsg)) } },
      };
      return;
    }
  }

  if (!finished) {
    if (sawMessageEvent && stopReason !== undefined) {
      yield* emitStopAndFinish();
    } else {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: sawMessageEvent
              ? 'Truncated Anthropic SSE stream before stop_reason/message_stop'
              : 'Empty Anthropic SSE stream',
            code: sawMessageEvent ? 'PROVIDER_ERROR' : 'EMPTY_RESPONSE',
          },
        },
      };
    }
  }
}

function parseRetryAfterMs(header) {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return undefined;
}

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class DeepSeekAnthropicAdapter extends LlmAdapter {
  #apiKey;
  #baseUrl;
  #model;
  #maxTokens;
  #maxRetries;
  #baseRetryDelayMs;
  #maxRetryDelayMs;
  #fetchImpl;

  constructor({
    apiKey,
    baseUrl = DEFAULT_DEEPSEEK_ANTHROPIC_URL,
    model = DEFAULT_DEEPSEEK_MODEL,
    maxTokens = DEFAULT_MAX_TOKENS,
    maxRetries = 4,
    baseRetryDelayMs = 500,
    maxRetryDelayMs = 10_000,
    fetchImpl = globalThis.fetch,
  }) {
    super();
    this.#apiKey = assertUsableApiKey(apiKey, 'reflection-lab', 'DEEPSEEK_API_KEY');
    this.#baseUrl = baseUrl;
    this.#model = model;
    this.#maxTokens = maxTokens;
    this.#maxRetries = maxRetries;
    this.#baseRetryDelayMs = baseRetryDelayMs;
    this.#maxRetryDelayMs = maxRetryDelayMs;
    this.#fetchImpl = fetchImpl;
  }

  providerInfo(provider) {
    return { id: provider, name: 'DeepSeek Anthropic (Reflection Lab)' };
  }

  async resolveModel(provider, model) {
    if (typeof model !== 'string' || !model.trim()) {
      throw new LlmError(`Invalid empty model id for provider "${provider}"`, 'INVALID_MODEL_INFO');
    }
    return {
      provider,
      id: model,
      name: model,
      context: { contextWindow: 131072 },
      defaultMaxTokens: this.#maxTokens,
    };
  }

  generate(options) {
    return this.stream(options);
  }

  async *stream(options) {
    const body = JSON.stringify(buildAnthropicRequest(options, this.#model, this.#maxTokens));
    const headers = {
      ...attributionHeaders(),
      'content-type': 'application/json',
      'anthropic-version': ANTHROPIC_VERSION,
      'x-api-key': this.#apiKey,
    };

    let response;
    for (let attempt = 0; ; attempt++) {
      if (options.signal?.aborted) {
        throw new LlmError('Request aborted', 'ABORTED');
      }
      try {
        response = await this.#fetchImpl(this.#baseUrl, {
          method: 'POST',
          headers,
          body,
          signal: options.signal,
        });
      } catch (error) {
        if (options.signal?.aborted) throw error;
        if (attempt >= this.#maxRetries) {
          throw new LlmError(error instanceof Error ? error.message : String(error), 'NETWORK_ERROR', { cause: error });
        }
        const delayMs = Math.min(this.#maxRetryDelayMs, this.#baseRetryDelayMs * 2 ** attempt);
        await sleepWithSignal(delayMs, options.signal);
        continue;
      }

      if (response.ok) break;

      const errorBody = await response.text().catch(() => '');
      const retryable = response.status === 429 || (response.status >= 500 && response.status <= 599);
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      const requestIdRaw = response.headers.get('request-id') || response.headers.get('x-request-id');

      if (retryable && attempt < this.#maxRetries) {
        const backoff = Math.min(this.#maxRetryDelayMs, this.#baseRetryDelayMs * 2 ** attempt);
        await sleepWithSignal(retryAfterMs !== undefined ? Math.min(this.#maxRetryDelayMs, retryAfterMs) : backoff, options.signal);
        continue;
      }

      const detail = errorBody.trim() || `HTTP ${response.status}`;
      const code = classifyHttpCode(response.status, detail);
      throw new LlmError(`DeepSeek API error (${response.status}): ${detail.slice(0, 300)}`, code, {
        status: response.status,
        ...(retryAfterMs !== undefined && retryAfterMs > 0 ? { providerRetryAfterMs: retryAfterMs } : {}),
        ...(requestIdRaw ? { requestId: ProviderRequestId(requestIdRaw) } : {}),
      });
    }

    if (!response?.body) {
      throw new LlmError('DeepSeek API returned an empty response body', 'PROVIDER_ERROR');
    }

    yield* parseAnthropicSse(response.body);
  }
}

export function createDeepSeekAdapter(config) {
  return new DeepSeekAnthropicAdapter(config);
}
