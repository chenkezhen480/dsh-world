import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { createQwenEmbedding } from '../src/cfc/embedding.ts';
import { PureTSSemanticVAHead } from '../src/cfc/engine.ts';
import { resolveCfcWeightFile } from '../src/cfc/sdk.ts';

const { values } = parseArgs({ options: { model: { type: 'string' }, python: { type: 'string' }, weights: { type: 'string' } } });
if (!values.model) throw new Error('Use --model <local Qwen3-Embedding-0.6B directory> [--python <venv Python>] [--weights <weights dir>]');
const weights = resolveCfcWeightFile('head', values.weights);
const head = new PureTSSemanticVAHead(JSON.parse(readFileSync(weights, 'utf8')));
const provider = createQwenEmbedding({ modelPath: values.model, pythonPath: values.python, timeoutMs: 120_000 });
const format = head.formatForEmbedding.bind(head);

try {
  const start = performance.now();
  const short = await provider.embedPair('示例用户还在加班。', '我有一点舍不得，想等他回来。', format);
  const first = performance.now();
  const previous = '无关示例内容。'.repeat(400);
  const positive = await provider.embedPair(previous, '我很开心，终于能一起吃饭了。', format);
  const second = performance.now();
  const negative = await provider.embedPair(previous, '我真的很失落，特别难过。', format);
  const end = performance.now();
  const vectors = [short, positive, negative];
  assert.ok(vectors.every(vector => vector.length === 128 && Math.abs(Math.hypot(...vector) - 1) <= 1e-6));
  const longPairDistance = Math.hypot(...positive.map((value, i) => value - negative[i]));
  assert.ok(longPairDistance > 0.01, 'the protected Curr must still affect a long-Prev embedding');
  const pulses = vectors.map(vector => head.predictVA(vector));
  assert.ok(pulses.every(pulse => Number.isFinite(pulse.pulse_v) && Number.isFinite(pulse.pulse_a)));
  console.log(JSON.stringify({
    dimension: short.length, normalized: true, finitePulses: true, longPairDistance,
    coldMs: Math.round(first - start), warmMs: [Math.round(second - first), Math.round(end - second)],
  }));
} finally {
  provider.close();
}
