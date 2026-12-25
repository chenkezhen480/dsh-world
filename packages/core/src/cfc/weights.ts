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
    size: 273_169,
    sha256: '14fd32cfa6efde73f3c2c33d8343849cdb5dfd717ca4065cfe4e30fdf801e9a1',
  },
  replay: {
    localName: 'dream-replay.jsonl',
    remotePath: 'v4_3/data/replay_v4_3.jsonl',
    size: 153_488,
    sha256: 'e86501da0696e0eae2fd89b092fbe0d97ad3c3c16b70af7f7066c65379c5e117',
  },
} as const satisfies Record<string, WeightManifestEntry>;
