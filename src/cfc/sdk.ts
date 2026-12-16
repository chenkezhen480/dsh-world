import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PureTSSemanticVAHead, VACfCEngineV3TS } from './engine.ts';
import type { CfcThresholds, SemanticVAHeadWeights, VACfCWeightsV3 } from './engine.ts';

function loadFactoryWeights() {
  const engineBytes = readFileSync(new URL('../../assets/cfc/va_cfc_v3_2_weights.json', import.meta.url));
  const headBytes = readFileSync(new URL('../../assets/cfc/semantic_va_head_v4_4_ctx_qwen3_mrl128.json', import.meta.url));
  return {
    engine: JSON.parse(engineBytes.toString('utf8')) as VACfCWeightsV3,
    head: JSON.parse(headBytes.toString('utf8')) as SemanticVAHeadWeights,
    weightsId: createHash('sha256').update(engineBytes).update(headBytes).digest('hex'),
  };
}

// Read the package data only when enabled; each world still owns a fresh engine state.
let factoryWeights: ReturnType<typeof loadFactoryWeights> | undefined;

export function createCfcSdk(sleepWindow?: [string, string], thresholds?: CfcThresholds) {
  const { engine, head, weightsId } = factoryWeights ??= loadFactoryWeights();
  return {
    engine: new VACfCEngineV3TS(engine, sleepWindow && [...sleepWindow], thresholds),
    head: new PureTSSemanticVAHead(head),
    weightsId,
    dimension: head.mrl_dim,
  };
}
