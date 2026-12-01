import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { answeredQuestion, questionTurn } from './answer.mjs';

const json = name => JSON.parse(readFileSync(name, 'utf8'));
const arms = ['base', 'multi'];
const gold = json('answers.json');
const results = 'results';
const judged = json(results + '/judged.json');
const rows = json(results + '/rows.json');
const status = json(results + '/status.json');
const summary = json(results + '/summary.json');
const attempts = readFileSync(results + '/attempts.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
const pilotCost = attempts.reduce((sum, row) => sum + row.cost, 0);
assert.equal(status.state, 'complete');
assert.equal(rows.length, 198);
assert.equal(Object.keys(judged).length, 198);
assert.equal(Math.abs(status.spent - summary.spend - pilotCost) < 0.000001, true);
let examined = 0;
for (const [id, key] of Object.entries(gold)) for (let rep = 1; rep <= (id.startsWith('lme-') ? 1 : 5); rep++) {
  const pair = arms.map(arm => {
    const stem = arm + '-' + id + '-r' + rep;
    const result = json(results + '/' + stem + '/result.json');
    assert.equal(result.arm, arm);
    assert.equal(result.case, id);
    assert.equal(result.question, key.question);
    assert.equal(Boolean(answeredQuestion(result)), true);
    assert.ok(questionTurn(result));
    assert.equal(typeof judged[stem].correct, 'boolean');
    return result;
  });
  assert.equal(pair[0].notes, pair[1].notes);
  assert.deepEqual(pair[0].seeded, pair[1].seeded);
  examined += 1;
}
assert.equal(examined, 99);
const cost = status.spent + summary.costOfJudging;
assert.ok(cost <= status.budget);
console.log(JSON.stringify({ validPairs: examined, estimatedCostYuan: cost, pilotCostYuan: pilotCost, judgedCostYuan: summary.costOfJudging,
  blankAnswers: rows.filter(row => row.blank).map(row => row.name), passesLabGate: summary.pass }));
