// Only the private model response is simulated. No provider or saved world is opened.
import assert from 'node:assert/strict';
import { createInlineAffectScorer } from 'dsh-world-core/internal/cfc/inlineScorer';
import { reflect } from 'dsh-world-core/internal/cfc/reflection';
import { createCfcSdk } from 'dsh-world-core/internal/cfc/sdk';
import { formatLocalTime } from 'dsh-world-core/internal/timeContext';

const local = time => formatLocalTime(new Date(time), 'Asia/Shanghai');
const base = Date.parse('2026-12-17T08:00:00+08:00');
const scorer = createInlineAffectScorer();
const { createEngine, weightsId, engine } = createCfcSdk(undefined, undefined, undefined, { loadHead: false });

function syntheticRoom(shareLevel) {
  const text = JSON.stringify({
    innerVoice: '窗外的云慢慢散开了。', summary: '我在窗边看云。',
    vLevel: 0, aLevel: -1, clueVLevel: null, shareLevel,
  });
  return {
    allowed: () => true, identity: () => '合成角色', provider: 'test', model: 'test', memory: {},
    host: {
      supports: () => true,
      async *dispatch() {
        yield { type: 'block-start', blockType: 'text', index: 0 };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
}

async function replay(start, level) {
  const model = createEngine();
  const room = syntheticRoom(level);
  const signal = new AbortController().signal;
  const row = { start: local(start), level, firstThought: null, firstExpression: null, thoughts: 0 };
  model.onEvent({ ts: row.start, type: 'partner_reply', pulse_v: 0, pulse_a: 0 });
  for (let minute = 1; minute <= 180; minute++) {
    const ts = local(start + minute * 60_000);
    const point = { ts, ...model.probe(ts) };
    if (point.action === 'expression') {
      row.firstExpression = minute;
      break;
    }
    if (point.action !== 'reflection') continue;
    row.firstThought ??= minute;
    row.thoughts++;
    const result = await reflect(room, point, signal, () => true, new Set(), undefined, scorer);
    assert.equal(result.ref, null);
    assert.equal(result.pulseDegraded, false);
    assert.equal(result.inlinePulse.clue_urgency, scorer.calibration.shareLevels[level]);
    model.onEvent({ ts, type: 'reflected', clue_id: result.ref, ...result.inlinePulse });
  }
  return row;
}

const rows = [];
for (const level of [0, 1, 2, 3]) {
  for (let i = 0; i < 24; i++) rows.push(await replay(base + i * 30 * 60_000, level));
}
if (process.argv.includes('--csv')) {
  console.log(Object.keys(rows[0]).join(','));
  for (const row of rows) console.log(Object.values(row).join(','));
} else {
  console.log(JSON.stringify({ weightsId, thresholds: engine.thresholds(), rows }, null, 2));
}
