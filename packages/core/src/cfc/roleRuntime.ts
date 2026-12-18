import type { PureTSSemanticVAHead } from './engine.ts';
import type { QwenEmbedding } from './embedding.ts';
import { prepareTurn, scoreFeeling, type Turn } from './turn.ts';

interface Options {
  head: Pick<PureTSSemanticVAHead, 'formatForEmbedding' | 'predictVA' | 'predictClueTone'>;
  dimension: number;
  embedding: QwenEmbedding;
  fault(): void;
}

const cancellation = () => Object.assign(new Error('CfC role turn cancelled'), { name: 'AbortError' });

/** The caller owns authorization and never writes the returned feeling to a public store. */
export function createCfcRoleRuntime({ head, dimension, embedding, fault }: Options) {
  let closed = false;
  const scoring = (signal: AbortSignal) => ({
    head, dimension,
    embedPair: (prev: string, curr: string) => embedding.embedPair(prev, curr, head.formatForEmbedding.bind(head), signal),
    reportEmbeddingFailure: () => { if (!closed && !signal.aborted) fault(); },
  });
  return {
    async reflection(context: string, feeling: string, hasMemory: boolean, signal: AbortSignal) {
      if (closed || signal.aborted) throw cancellation();
      const { pulse, vector } = await scoreFeeling(scoring(signal), context, feeling);
      if (closed || signal.aborted) throw cancellation();
      return { ...pulse, ...(hasMemory && head.predictClueTone(vector)) };
    },
    async feel(context: string, feeling: string, signal: AbortSignal, onFailure?: () => void) {
      if (closed || signal.aborted) throw cancellation();
      try {
        const { pulse } = await scoreFeeling(scoring(signal), context, feeling);
        if (closed || signal.aborted) throw cancellation();
        return pulse;
      } catch (error) {
        if (closed || signal.aborted) throw cancellation();
        onFailure?.();
        if (!closed && !signal.aborted) fault();
        return { pulse_v: 0, pulse_a: 0 };
      }
    },
    async prepare(turn: Turn, raw: unknown, signal: AbortSignal) {
      if (closed || signal.aborted) throw cancellation();
      const prepared = await prepareTurn(turn, raw, scoring(signal));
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
