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
    size: 273_186,
    sha256: 'd5883d40de48dca0b6769cecbb492a5395f6cd4a2a42e2a6a02ad81fbb9ae1b4',
  },
  replay: {
    localName: 'dream-replay.jsonl',
    remotePath: 'v4_3/data/replay_v4_3.jsonl',
    size: 159_490,
    sha256: '596e07502b26506ab33b359702954d616359fc8a97aa5b5b0c976159617765ce',
  },
} as const satisfies Record<string, WeightManifestEntry>;
