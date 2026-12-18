import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PureTSSemanticVAHead, VACfCEngineV3TS } from './engine.ts';
import type { CfcThresholds, SemanticVAHeadWeights, VACfCWeightsV3 } from './engine.ts';

export type CfcWeightKind = 'engine' | 'head' | 'replay';

const WEIGHT_CANDIDATES: Record<CfcWeightKind, readonly string[]> = {
  engine: ['va_cfc_v4_weights.json', 'v4/data/va_cfc_v4.json', 'va_cfc_v4.json'],
  head: ['semantic_va_head_v4_4_ctx_qwen3_mrl128.json', 'data/semantic_va_head_v4_4_ctx_qwen3_mrl128.json'],
  replay: ['dream-replay.jsonl', 'v4/data/trajectories_v4.jsonl', 'trajectories_v4.jsonl'],
};

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));

function candidateDirs(weightsDir?: string): string[] {
  const dirs: string[] = [];
  const push = (dir?: string) => {
    const trimmed = dir?.trim();
    if (!trimmed) return;
    const abs = resolve(trimmed);
    if (!dirs.includes(abs)) dirs.push(abs);
  };
  push(weightsDir);
  push(process.env.DSH_CFC_WEIGHTS_DIR);
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  push(join(dshHome, 'worlds', '.senses', 'cfc', 'weights'));
  // Local sibling VA-CFC checkout fallback for development and tests without bundling weights in dsh-world.
  push(join(packageRoot, '..', 'va-cfc'));
  push(join(packageRoot, '..', 'VA-CFC'));
  push(join(packageRoot, '..', '..', '..', 'va-cfc'));
  push(join(packageRoot, '..', '..', '..', 'VA-CFC'));
  return dirs;
}

export function resolveCfcWeightFile(kind: CfcWeightKind, weightsDir?: string): string {
  const names = WEIGHT_CANDIDATES[kind];
  for (const dir of candidateDirs(weightsDir)) {
    for (const rel of names) {
      const candidate = join(dir, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    `找不到 VA-CfC 权重文件（${names[0]}）；请在控制台安装 VA-CfC 本地环境，或设置 DSH_CFC_WEIGHTS_DIR 指向 VA-CFC 权重目录。`,
  );
}

interface LoadedWeights {
  engine: VACfCWeightsV3;
  head: SemanticVAHeadWeights;
  weightsId: string;
}

const weightCache = new Map<string, LoadedWeights>();

function loadFactoryWeights(weightsDir?: string): LoadedWeights {
  const enginePath = resolveCfcWeightFile('engine', weightsDir);
  const headPath = resolveCfcWeightFile('head', weightsDir);
  const key = `${enginePath}\0${headPath}`;
  const cached = weightCache.get(key);
  if (cached) return cached;
  const engineBytes = readFileSync(enginePath);
  const headBytes = readFileSync(headPath);
  const loaded: LoadedWeights = {
    engine: JSON.parse(engineBytes.toString('utf8')) as VACfCWeightsV3,
    head: JSON.parse(headBytes.toString('utf8')) as SemanticVAHeadWeights,
    weightsId: createHash('sha256').update(engineBytes).update(headBytes).digest('hex'),
  };
  weightCache.set(key, loaded);
  return loaded;
}

export function createCfcSdk(sleepWindow?: [string, string], thresholds?: CfcThresholds, weightsDir?: string) {
  const { engine, head, weightsId } = loadFactoryWeights(weightsDir);
  return {
    engine: new VACfCEngineV3TS(engine, sleepWindow && [...sleepWindow], thresholds),
    head: new PureTSSemanticVAHead(head),
    weightsId,
    dimension: head.mrl_dim,
  };
}
