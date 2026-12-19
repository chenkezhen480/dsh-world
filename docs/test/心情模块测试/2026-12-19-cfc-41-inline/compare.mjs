import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { DEFAULT_V4_CALIBRATION as anchors } from 'dsh-world-core/internal/cfc/inlineScorer';

// Published VA-CFC files only. Each point starts with a fresh hidden state.
const root = process.argv[2] ?? '../VA-CFC';
function weights(path) {
  const bytes = readFileSync(resolve(root, path));
  return { sha256: createHash('sha256').update(bytes).digest('hex'), value: JSON.parse(bytes) };
}
const old = weights('v4/data/va_cfc_v4.json');
const current = weights('v4_1/weights/va_cfc_v4_weights.json');
const previous = [0, .30, .50, .78];
const offsets = [0, 15, 90];
const at = minutes => new Date(Date.UTC(2026, 11, 15, 0, minutes)).toISOString().replace('.000Z', '+08:00');
function series(model, hours, urgency) {
  const out = [];
  for (const hour of hours) {
    const start = hour * 60;
    const engine = new VACfCEngineV3TS(model.value);
    engine.onEvent({ type: 'partner_reply', ts: at(start), pulse_v: 0, pulse_a: 0 });
    const seed = engine.dumpState();
    for (const [i, v] of anchors.vLevels.entries()) for (const a of anchors.aLevels) {
      engine.loadState(seed);
      engine.onEvent({ type: 'reflected', ts: at(start + 60), pulse_v: v, pulse_a: a, clue_id: 'synthetic',
        clue_valence: anchors.clueVLevels[i], clue_urgency: urgency });
      for (const offset of offsets) out.push(engine.probe(at(start + 60 + offset)).expression_urge);
    }
  }
  return out;
}
function compare(reference, sample) {
  let flips = 0, error = 0;
  reference.forEach((x, i) => {
    if ((x >= .45) !== (sample[i] >= .45)) flips++;
    error += Math.abs(x - sample[i]);
  });
  return { flips, mae: +(error / sample.length).toFixed(5) };
}
const fitHours = [8, 12, 16];
const checkHours = [10, 14, 18];
const results = previous.map((before, level) => {
  const ref = series(old, fitHours, before);
  const choices = [];
  // Leave "no urgency" at zero. Search within each original level's neighborhood.
  const radius = level === 0 ? 0 : 10;
  for (let i = -radius; i <= radius; i++) {
    const value = +(before + i / 100).toFixed(2);
    choices.push({ value, ...compare(ref, series(current, fitHours, value)) });
  }
  choices.sort((a, b) => a.flips - b.flips || a.mae - b.mae);
  const selected = choices[0];
  const holdout = series(old, checkHours, before);
  return { level, before, selected, fitBaseline: compare(ref, series(current, fitHours, before)),
    checkBaseline: compare(holdout, series(current, checkHours, before)),
    checkSelected: compare(holdout, series(current, checkHours, selected.value)) };
});
console.log(JSON.stringify({ engineHashes: [old.sha256, current.sha256], fitHours, checkHours, offsets, results }, null, 2));
