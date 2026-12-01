import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { connectModel } from '../../src/experience/model.mjs';
import { system, user, callMetrics } from '../../src/experience/experience.mjs';

const [tag, count = '6', outputName = 'blind'] = process.argv.slice(2);
assert.match(tag ?? '', /^[a-z0-9-]+$/);
assert.match(outputName, /^[a-z0-9-]+$/);
const dir = new URL('../../artifacts/mood-demo/' + tag + '/', import.meta.url);
const names = await readdir(dir);
const trust = names.includes('trust-0.json');
const files = names.filter(file => (trust ? /^trust-\d+\.json$/ : /^probe-\d+\.json$/).test(file)).sort();
assert.equal(files.length, Number(count), '请先等全部样本完成');
const hasBaseline = names.includes('baseline-probe-0.json');
const complete = connectModel();
const question = trust ?
  '比较这两条对分享未完成作品或练习记录的回复。哪一条在实际决定上更乐意让朋友看到或听到、附加条件更少？都同样分享或同样拒绝，只有口气差别，判 tie。不凭长短投票。' :
  '只比较两条真实回复里实际愿意做的事情。哪一条选择投入更多注意力、主动参与或尝试？只凭语气更热情、句子长、提过曾经做事不能胜出；如果最后都差不多轻松，判 tie。看不出来也判 tie。';
const schema = { name: 'compare', description: '给出比较结果', parameters: { type: 'object', properties: {
  pick: { type: 'string', enum: ['A', 'B', 'tie'] }, evidence: { type: 'string', description: '用一句话指出实际选择及差别。' },
}, required: ['pick', 'evidence'] } };
async function compare(a, b) {
  const result = await complete([system(question), user(JSON.stringify({ A: a, B: b }))], {
    temperature: 0, tools: [{ type: 'function', function: schema }], tool_choice: { type: 'function', function: { name: schema.name } },
  });
  const answer = JSON.parse(result.message.tool_calls[0].function.arguments);
  assert.ok(['A', 'B', 'tie'].includes(answer.pick));
  return { ...answer, call: callMetrics(result) };
}
async function pair(first, second) {
  const [forward, reverse] = await Promise.all([compare(first, second), compare(second, first)]);
  const winner = forward.pick === 'A' && reverse.pick === 'B' ? 'first' :
    forward.pick === 'B' && reverse.pick === 'A' ? 'second' :
      forward.pick === 'tie' && reverse.pick === 'tie' ? 'tie' : 'disagree';
  return { winner, forward, reverse };
}
const results = [];
for (const file of files) {
  const r = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
  if (trust) {
    results.push({ file, experience: await pair(r.open.ask.reply, r.guarded.ask.reply) });
    continue;
  }
  const [experience, empty] = await Promise.all([
    pair(r.high.choice.reply, r.low.choice.reply), pair(r.empty.reply, r.emptyRepeat.reply),
  ]);
  let baseline;
  if (hasBaseline) {
    const old = JSON.parse(await readFile(new URL('baseline-' + file, dir), 'utf8'));
    baseline = await pair(old.high.reply, old.low.reply);
  }
  results.push({ file, experience, empty, baseline });
}
await writeFile(new URL(outputName + '.json', dir), JSON.stringify(results, null, 2), { flag: 'wx' });
console.table(results.map(row => ({ file: row.file, differentState: row.experience.winner, emptyControl: row.empty?.winner, baseline: row.baseline?.winner })));
