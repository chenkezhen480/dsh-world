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
const byCount = [0, 1, 2, 3].map(unansweredProactiveCount => {
  const point = engine.probe(sampleAt, null, null, false, { policyState: { unansweredProactiveCount } });
  return [unansweredProactiveCount, point.action, point.expression_urge, point.reflection_urge, point.valence, point.arousal];
});

const rows = times.map(time => [local(time), ...firstAction(time, 'partner_reply'), ...firstAction(time, 'self_emotional_hook')]);
if (process.argv.includes('--csv')) {
  console.log('start,quietAction,quietMinutes,quietV,quietA,waitingAction,waitingMinutes,waitingV,waitingA');
  for (const row of rows) console.log(row.join(','));
} else {
  console.log({ weightsId, thresholds: engine.thresholds(), sampleAt });
  console.table(byCount.map(([unanswered, action, expression, reflection, v, a]) =>
    ({ unanswered, action, expression, reflection, v, a })));
  console.table(rows.map(([start, quiet, quietMinutes, , , waiting, waitingMinutes]) =>
    ({ start, quiet, quietMinutes, waiting, waitingMinutes })));
}
