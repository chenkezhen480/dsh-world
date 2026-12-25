import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VACfCEngineV3TS } from './engine.ts';
import type { CfcThresholds, VACfCWeightsV3 } from './engine.ts';
import { cfcWeightFiles, cfcWeightsDir } from './weights.ts';

export type CfcWeightKind = keyof typeof cfcWeightFiles;

export const OFFICIAL_V4_ENGINE_SHA256 = cfcWeightFiles.engine.sha256;
// Pre-split v4.1.0 engine + head only matches the exact v4.1.0 engine SHA, NEVER v4.2.0+.
const OFFICIAL_V41_ENGINE_SHA256 = 'fcb5316b6c9320fe57f05ed7b118692d4dc7b16f5e710f3b874dbd2ad73df930';
export const OFFICIAL_V4_LEGACY_COMBINED_SHA256 = '6f4106361ae77955055080f449a54894ef08d63a5e3cfbb290a048657f22cfd4';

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
  push(cfcWeightsDir(join(dshHome, 'worlds', '.senses', 'cfc')));
  // Local sibling VA-CFC checkout fallback for development and tests without bundling weights in dsh-world.
  push(join(packageRoot, '..', 'va-cfc'));
  push(join(packageRoot, '..', 'VA-CFC'));
  push(join(packageRoot, '..', '..', '..', 'va-cfc'));
  push(join(packageRoot, '..', '..', '..', 'VA-CFC'));
  return dirs;
}

export function tryResolveCfcWeightFile(kind: CfcWeightKind, weightsDir?: string): string | undefined {
  const { localName, remotePath } = cfcWeightFiles[kind];
  for (const dir of candidateDirs(weightsDir)) {
    for (const rel of [localName, remotePath]) {
      const candidate = join(dir, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export function resolveCfcWeightFile(kind: CfcWeightKind, weightsDir?: string): string {
  const found = tryResolveCfcWeightFile(kind, weightsDir);
  if (found) return found;
  const { localName } = cfcWeightFiles[kind];
  throw new Error(
    `找不到 VA-CfC 权重文件（${localName}）；请在控制台安装 VA-CfC 本地环境，或设置 DSH_CFC_WEIGHTS_DIR 指向 VA-CFC 权重目录。`,
  );
}

interface CachedEngine {
  mtimeMs: number;
  size: number;
  engine: VACfCWeightsV3;
  engineBytes: Buffer;
  engineWeightsId: string;
}

const engineCache = new Map<string, CachedEngine>();

export function loadEngineWeights(weightsDir?: string): { engine: VACfCWeightsV3; engineBytes: Buffer; engineWeightsId: string; path: string } {
  const enginePath = resolveCfcWeightFile('engine', weightsDir);
  const info = statSync(enginePath);
  const cached = engineCache.get(enginePath);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return { engine: cached.engine, engineBytes: cached.engineBytes, engineWeightsId: cached.engineWeightsId, path: enginePath };
  }
  const engineBytes = readFileSync(enginePath);
  const engine = JSON.parse(engineBytes.toString('utf8')) as VACfCWeightsV3;
  const engineWeightsId = createHash('sha256').update(engineBytes).digest('hex');
  engineCache.set(enginePath, { mtimeMs: info.mtimeMs, size: info.size, engine, engineBytes, engineWeightsId });
  return { engine, engineBytes, engineWeightsId, path: enginePath };
}

export function compatibleLegacyWeightsIds(engineWeightsId: string): ReadonlySet<string> {
  const ids = new Set<string>();
  if (engineWeightsId === OFFICIAL_V41_ENGINE_SHA256) ids.add(OFFICIAL_V4_LEGACY_COMBINED_SHA256);
  return ids;
}

export function createCfcSdk(
  sleepWindow?: [string, string],
  thresholds?: CfcThresholds,
  weightsDir?: string,
  options?: { timeZone?: string },
) {
  const { engine, engineWeightsId } = loadEngineWeights(weightsDir);
  const legacyWeightsIds = compatibleLegacyWeightsIds(engineWeightsId);
  const createEngine = () => new VACfCEngineV3TS(engine, sleepWindow && [...sleepWindow], thresholds, options?.timeZone);
  return {
    engine: createEngine(),
    createEngine,
    weightsId: engineWeightsId,
    engineWeightsId,
    legacyWeightsIds,
  };
}
