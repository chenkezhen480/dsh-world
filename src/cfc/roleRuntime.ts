import type { PureTSSemanticVAHead } from './engine.ts';
import type { QwenEmbedding } from './embedding.ts';
import { prepareTurn, type Turn } from './turn.ts';

interface Options {
  head: Pick<PureTSSemanticVAHead, 'formatForEmbedding' | 'predictVA'>;
  dimension: number;
  embedding: QwenEmbedding;
  fault(): void;
}

const cancellation = () => Object.assign(new Error('CfC role turn cancelled'), { name: 'AbortError' });

/** The caller owns authorization and never writes the returned feeling to a public store. */
export function createCfcRoleRuntime({ head, dimension, embedding, fault }: Options) {
  let closed = false;
  return {
    async prepare(turn: Turn, raw: unknown, signal: AbortSignal) {
      if (closed || signal.aborted) throw cancellation();
      const prepared = await prepareTurn(turn, raw, {
        head, dimension,
        embedPair: (prev, curr) => embedding.embedPair(prev, curr, head.formatForEmbedding.bind(head), signal),
        reportEmbeddingFailure: () => { if (!closed && !signal.aborted) fault(); },
      });
      if (closed || signal.aborted) throw cancellation();
      return prepared;
    },
    close() {
      if (closed) return;
      closed = true;
      embedding.close();
    },
  };
}
