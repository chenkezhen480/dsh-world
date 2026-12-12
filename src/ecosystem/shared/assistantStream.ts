import type { AssistantStreamRecord, RawStreamChunkType, StreamChunk } from '@deepseek-ai/dsh-llm';

/**
 * The host's `@deepseek-ai/dsh-llm` no longer exports this reader, and a named import of a symbol it no longer exports
 * fails at module load, so keep the one read this plugin makes locally. Same semantics as the removed helper: scan
 * backwards and stop at the stream's last raw chunk of that type; packed delta runs never carry one.
 */
export function lastAssistantStreamChunk<T extends RawStreamChunkType>(stream: readonly AssistantStreamRecord[], type: T): Extract<StreamChunk, { type: T }> | undefined {
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]!;
    if (record.type === 'chunk' && record.chunk.type === type) return record.chunk as Extract<StreamChunk, { type: T }>;
  }
  return undefined;
}
