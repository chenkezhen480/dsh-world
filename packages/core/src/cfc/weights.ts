import { join } from 'node:path';

export const VA_CFC_WEIGHTS_REVISION = 'v4.4.0';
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
    remotePath: 'v4_4/weights/va_cfc_v4_4_weights.json',
    size: 414_993,
    sha256: '2e4b276b76eff802ed76f65217165e5a8b3c61b650168b03fd391cf9d20531ac',
  },
  replay: {
    localName: 'dream-replay.jsonl',
    remotePath: 'v4_4/data/replay_v4_4.jsonl',
    size: 254_263,
    sha256: 'f390fc9fa4d503e3594205e6ccaf94c28a657db1190521985e132d6233a05b82',
  },
} as const satisfies Record<string, WeightManifestEntry>;
