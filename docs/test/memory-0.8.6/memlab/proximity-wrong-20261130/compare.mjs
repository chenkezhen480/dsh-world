import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { answeredQuestion, questionTurn } from './answer.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const previous = '../full-text-wrong-20261130/results';
const oldWrong = json('../multi-term-20261130/results/rows.json').filter(row => row.arm === 'multi' && row.correct === false);
const oldJudgments = json(`${previous}/judged.json`);
const judgments = json('results/judged.json');
const status = json('results/status.json');
assert.equal(status.state, 'complete');
assert.equal(status.successful, 14);
assert.equal(oldWrong.length, 14);
assert.deepEqual(Object.keys(judgments).sort(), oldWrong.map(row => row.name).sort());
assert.deepEqual(readdirSync(new URL('results/', import.meta.url), { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => entry.name).sort(), Object.keys(judgments).sort());

function summarizeTurn(result) {
  assert.ok(answeredQuestion(result));
  const turn = questionTurn(result);
  const spend = result.spend.find(row => Math.abs(Date.parse(turn.at) - Date.parse(row.at)) < 1_000);
  assert.ok(spend, 'Missing usage for question turn');
  const memory = turn.calls.filter(call => call.name.startsWith('memory_'));
  const finds = memory.filter(call => call.name === 'memory_find').map(call => {
    const args = typeof call.args === 'string' ? JSON.parse(call.args) : (call.args ?? {});
    const page = !call.error && call.result ? JSON.parse(call.result) : undefined;
    const items = page?.items ?? [];
    return { args, count: items.length, remaining: page?.remaining, next: Boolean(page?.nextCursor),
      error: Boolean(call.error), chars: items.reduce((total, item) => total + (item.text?.length ?? 0), 0) };
  });
  return { answer: turn.said.join('\n\n'), calls: memory.length, finds, input: spend.hit + spend.miss, output: spend.out };
}

const rows = oldWrong.map(({ name, type }) => {
  const oldResult = json(`${previous}/${name}/result.json`);
  const newResult = json(`results/${name}/result.json`);
  const judge = judgments[name];
  assert.ok(!judge.error && typeof judge.correct === 'boolean');
  assert.equal(oldResult.question, newResult.question);
  assert.equal(oldResult.notes, newResult.notes);
  assert.deepEqual(oldResult.seeded, newResult.seeded);
  const before = summarizeTurn(oldResult), after = summarizeTurn(newResult);
  for (const page of after.finds.filter(page => !page.error)) {
    assert.ok(page.count <= 8);
    assert.ok(Number.isSafeInteger(page.remaining) && page.remaining >= 0);
    assert.equal(page.next, page.remaining > 0);
  }
  const oldJudge = oldJudgments[name];
  assert.ok(!oldJudge.error && typeof oldJudge.correct === 'boolean');
  return { name, type, before, after, previousVerdict: oldJudge.verdict, verdict: judge.verdict,
    previousCorrect: oldJudge.correct && !oldJudge.wrong, correct: judge.correct && !judge.wrong };
});

const sum = (list, get) => list.reduce((total, row) => total + get(row), 0);
function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
}
const stats = (group, side) => {
  const runs = group.map(row => row[side]);
  const finds = runs.flatMap(run => run.finds);
  return { calls: sum(runs, run => run.calls), finds: finds.length,
    usedMemory: runs.filter(run => run.calls > 0).length, blank: runs.filter(run => !run.answer.trim()).length,
    nonEmptyPages: finds.filter(page => page.count > 0).length, paginatable: finds.filter(page => page.next).length,
    continuations: finds.filter(page => typeof page.args.cursor === 'string').length,
    errors: finds.filter(page => page.error).length, meanInput: sum(runs, run => run.input) / runs.length,
    medianPageChars: median(finds.filter(page => page.count > 0).map(page => page.chars)) };
};
const groups = Object.fromEntries(['all', 'lme', 'own', 'common'].map(type => {
  const group = rows.filter(row => type === 'all' || row.type === type);
  return [type, { total: group.length, previousCorrect: group.filter(row => row.previousCorrect).length,
    correct: group.filter(row => row.correct).length,
    before: stats(group, 'before'), after: stats(group, 'after') }];
}));
const modelYuan = status.spent, judgeYuan = sum(Object.values(judgments), row => row.judgeYuan);
const summary = { groups, modelYuan, judgeYuan, yuan: modelYuan + judgeYuan };
assert.ok(summary.yuan < status.budget);
writeFileSync(new URL('results/comparison.json', import.meta.url), JSON.stringify({ ...summary, rows }, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
for (const row of rows) console.log(row.name, row.previousCorrect, '→', row.correct, row.verdict, row.before.calls, '→', row.after.calls);
