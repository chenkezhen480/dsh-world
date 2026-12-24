import { join } from 'node:path';

export const VA_CFC_WEIGHTS_REVISION = 'v4.2.0';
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
    remotePath: 'v4_2/weights/va_cfc_v4_2_weights.json',
    size: 117_069,
    sha256: 'c7c0e83a0d23b950c9a2d8382be19199d20c4aa5978a71f12821e21cd6602810',
  },
  replay: {
    localName: 'dream-replay.jsonl',
    remotePath: 'v4/data/trajectories_v4.jsonl',
    size: 361_528,
    sha256: '71f772b25816a48c98feac409b0fef4fbb21a9b9f850549dc0d886eabaea7907',
  },
} as const satisfies Record<string, WeightManifestEntry>;
