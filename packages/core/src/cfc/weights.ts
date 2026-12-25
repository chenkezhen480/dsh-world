import { join } from 'node:path';

export const VA_CFC_WEIGHTS_REVISION = 'v4.3.0';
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
    remotePath: 'v4_3/weights/va_cfc_v4_3_weights.json',
    size: 414_389,
    sha256: 'cc20f3989a15f6c7dc7e44c8099d18943b2c837aceb0b0b11cb71ac2c56480bf',
  },
  replay: {
    localName: 'dream-replay.jsonl',
    remotePath: 'v4_3/data/replay_v4_3.jsonl',
    size: 145_942,
    sha256: 'b6f93752f9f5dff563919f95f7cd086ec50e1be4b2d5f9e55da8338842bcfb6e',
  },
} as const satisfies Record<string, WeightManifestEntry>;
