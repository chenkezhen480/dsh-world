import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').trim();
const results = JSON.parse(read('results.json'));
const ledger = read('calls.jsonl').split('\n').map(line => JSON.parse(line));
const attempts = ledger.filter(r => r.attempt);
const completed = ledger.filter(r => r.seq);
const valid = completed.filter(r => r.value && !r.pilot);
assert(attempts.length <= 90);
assert.equal(completed.length, attempts.length);
assert.equal(new Set(completed.map(r => r.seq)).size, attempts.length);
assert.equal(new Set(valid.map(r => r.id)).size, 82);
assert.equal(valid.length, 82);
for (const row of completed) {
  const req = attempts[row.seq - 1];
  assert.equal(req.attempt, row.seq);
  assert.equal(req.id, row.id);
  assert.equal(req.hash, row.hash);
  assert.equal(row.model, 'deepseek-flash');
}
const calls = new Map(valid.map(r => [r.id, r]));
const { scenarios, followup } = results;
assert.equal(scenarios.length, 6);
const mean = xs => Number((xs.reduce((sum, x) => sum + x, 0) / xs.length).toFixed(3));
const median = xs => {
  const sorted = [...xs].sort((a, b) => a - b);
  return mean([sorted[Math.floor((xs.length - 1) / 2)], sorted[Math.floor(xs.length / 2)]]);
};
const scores = {};
for (const arm of 'ABC') {
  const ratings = [], rows = [], wall = [], pre = [], positions = [];
  for (const scene of scenarios) {
    const { name, runs, reviews } = scene;
    const run = runs.find(r => r.arm === arm);
    assert.deepEqual(run.idle, runs[0].idle);
    assert.deepEqual(run.rows[0].before, runs[0].rows[0].before);
    assert.equal(reviews.length, 2);
    assert.notEqual(reviews[0].order.indexOf(arm), reviews[1].order.indexOf(arm));
    for (const { order, ratings: group } of reviews) {
      const position = order.indexOf(arm);
      positions.push(position);
      ratings.push({ name, ...group['XYZ'[position]] });
    }
    for (const [i, row] of run.rows.entries()) {
      const key = [name, arm, i + 1].join('-');
      const chat = calls.get(key + '-reply');
      const observation = calls.get(key + (arm === 'C' ? '-pre' : '-post'));
      assert.equal(row.reply, chat.value.reply);
      assert.deepEqual(row.pulse, observation.value.pulse);
      assert.equal(row.input, runs[0].rows[i].input);
      assert.equal(row.type, 'partner_reply');
      assert(!/【此刻心境】|【背景|innerVoice|pulse_[va]/u.test(row.reply));
      assert.equal(row.background.includes('【此刻心境】'), arm === 'A');
      assert.equal(row.background === '', arm === 'B');
      if (arm === 'C') {
        assert(row.input.includes(row.focus) && [...row.focus].length <= 12);
        assert.deepEqual(row.preview, { V: row.after.V, A: row.after.A });
        pre.push(observation.ms);
      }
      if (name === 'practical') {
        const normalized = row.reply.replace('点', ':').replace('：', ':').replace(/分$/, '');
        assert.equal(normalized, ['19:22', '19:32'][i]);
      }
      rows.push(row);
      wall.push(chat.ms + (arm === 'C' ? observation.ms : 0));
    }
  }
  assert.equal(rows.length, 12);
  for (const index of [0, 1, 2]) assert.equal(positions.filter(x => x === index).length, 4);
  const chatOnly = ratings.filter(r => r.name !== 'practical');
  const avg = group => [mean(group.map(r => r.natural)), mean(group.map(r => r.fit))];
  scores[arm] = {
    all: avg(ratings), excludingTime: avg(chatOnly),
    actedMarks: ratings.reduce((n, r) => n + r.acted.length, 0),
    mintMentions: rows.filter(r => r.reply.includes('薄荷')).length,
    medianReplyMs: median(wall),
    ...(pre.length && { medianPreMs: median(pre), preMs: pre }),
  };
}
const count = key => completed.reduce((n, r) => n + r.usage[key], 0);
assert.equal(followup.length, 4);
for (const [i, row] of followup.entries()) {
  const call = calls.get('repeat-' + i);
  assert.equal(call.value.reply, row.reply);
  assert.equal(call.hash === calls.get('relief-A-2-reply').hash, row.notice);
}
assert.equal(calls.get('repeat-1').hash, calls.get('repeat-2').hash);
assert.equal(calls.get('orangeLow-B-1-reply').hash, calls.get('orangeHigh-B-1-reply').hash);
console.log(JSON.stringify({
  attempts: attempts.length, pilot: attempts.filter(r => r.pilot).length,
  invalidMain: completed.filter(r => r.invalid && !r.pilot).length,
  input: count('prompt_tokens'), output: count('completion_tokens'), scores,
  repeatedAttribution: followup.map(row => [row.notice, row.reply.includes('你坐不住')]),
}, null, 2));
