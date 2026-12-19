import { join } from 'node:path';

export const VA_CFC_WEIGHTS_REVISION = 'v4.1.0';
export const cfcWeightsDir = (sharedDir: string) => join(sharedDir, 'weights', VA_CFC_WEIGHTS_REVISION);

export interface WeightManifestEntry {
  localName: string;
  remotePath: string;
  size: number;
  sha256: string;
}

export const cfcWeightFiles = {
  engine: {
    localName: 'va_cfc_v4_weights.json',
    remotePath: 'v4_1/weights/va_cfc_v4_weights.json',
    size: 112_514,
    sha256: 'fcb5316b6c9320fe57f05ed7b118692d4dc7b16f5e710f3b874dbd2ad73df930',
  },
  head: {
    localName: 'semantic_va_head_v4_4_ctx_qwen3_mrl128.json',
    remotePath: 'v4_1/weights/semantic_va_head_v4_4_ctx_qwen3_mrl128.json',
    size: 138_107,
    sha256: '26e2a1a016f3d4704cea2c5470088626f28e5ffcea3a23bb719a4d3a119306b4',
  },
  replay: {
    localName: 'dream-replay.jsonl',
    remotePath: 'v4/data/trajectories_v4.jsonl',
    size: 361_528,
    sha256: '71f772b25816a48c98feac409b0fef4fbb21a9b9f850549dc0d886eabaea7907',
  },
} as const satisfies Record<string, WeightManifestEntry>;
