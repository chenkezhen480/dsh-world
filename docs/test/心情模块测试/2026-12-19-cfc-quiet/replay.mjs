// Synthetic v4.1.0 probe replay. No stored world state or model provider is opened.
import { createCfcSdk } from 'dsh-world-core/internal/cfc/sdk';
import { formatLocalTime } from 'dsh-world-core/internal/timeContext';

const timeZone = 'Asia/Shanghai';
const start = Date.parse('2026-12-15T08:00:00+08:00');
const times = Array.from({ length: 24 }, (_, i) => start + i * 30 * 60_000);
const local = time => formatLocalTime(new Date(time), timeZone);

const { createEngine, engine, weightsId } = createCfcSdk(undefined, undefined, undefined, { loadHead: false });

function firstAction(time, type) {
  const engine = createEngine();
  engine.onEvent({ ts: local(time), type, pulse_v: 0, pulse_a: 0 });
  for (let minute = 1; minute <= 180; minute++) {
    const p = engine.probe(local(time + minute * 60_000));
    if (p.action !== 'none') return [p.action, minute, p.valence, p.arousal];
  }
  return ['none', null, null, null];
}

const noon = Date.parse('2026-12-15T12:00:00+08:00');
engine.onEvent({ ts: local(noon), type: 'self_emotional_hook', pulse_v: -.22, pulse_a: .55 });
const sampleAt = local(noon + 120 * 60_000);
function probe(ts, stage) {
  const raw = engine.evaluateRaw(ts);
  const point = engine.probe(ts);
  if (raw.expression_urge !== point.expression_urge || raw.reflection_urge !== point.reflection_urge) {
    throw new Error('The decision did not use the native CfC scores');
  }
  return { ts, stage, action: point.action, expression: point.expression_urge,
    reflection: point.reflection_urge, v: point.valence, a: point.arousal };
}
const samples = [probe(sampleAt, 'before')];
engine.onEvent({ ts: sampleAt, type: 'self_followup_sent', expectsReply: true, pulse_v: -.10, pulse_a: -.18 });
for (const minutes of [0, 15, 60, 120]) {
  samples.push(probe(local(noon + (120 + minutes) * 60_000), 'after'));
}

const rows = times.map(time => [local(time), ...firstAction(time, 'partner_reply'), ...firstAction(time, 'self_emotional_hook')]);
if (process.argv.includes('--csv')) {
  console.log('start,quietAction,quietMinutes,quietV,quietA,waitingAction,waitingMinutes,waitingV,waitingA');
  for (const row of rows) console.log(row.join(','));
} else {
  console.log({ weightsId, thresholds: engine.thresholds(), sampleAt });
  console.table(samples);
  console.table(rows.map(([start, quiet, quietMinutes, , , waiting, waitingMinutes]) =>
    ({ start, quiet, quietMinutes, waiting, waitingMinutes })));
}
