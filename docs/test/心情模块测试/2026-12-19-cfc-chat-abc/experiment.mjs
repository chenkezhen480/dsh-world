// Executed inside the offline container. Only the host can call a provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createCfcSdk } from '/cfc/sdk.ts';
import { renderMood } from '/cfc/mood.ts';
import { cfcWeightFiles, VA_CFC_WEIGHTS_REVISION } from '/cfc/weights.ts';

for (const spec of [cfcWeightFiles.engine, cfcWeightFiles.head]) {
  const digest = createHash('sha256').update(readFileSync('/weights/' + spec.localName)).digest('hex');
  assert.equal(digest, spec.sha256);
}
const persona = '我叫小禾，和阿川是认识很久、关系亲近的朋友。我们平时用中文发消息聊天。我喜欢拍街景、养薄荷，偶尔开玩笑。';
const publicRule = '现在接着和阿川聊天。直接发消息正文。';
const postRule = [
  '我刚结束一轮对话，现在只用 JSON 记录此刻真实感受，不向对方说话。',
  'innerVoice 是我此刻第一人称的简短感受和缘由，最多 64 字，不写推理过程、计划或工具指令。',
  'expectsReply 表示我发完这句话后是否真的在等对方接话（引用或反问里的问号不代表在等回应）。',
  '只输出 innerVoice 和 expectsReply 两个字段。',
].join('\n');
const preRule = [
  '刚读完阿川的新消息。来信前的状态只是背景，V 是愉快程度，A 是激活程度，范围 -1 到 1，0 为中性。',
  '只输出 JSON 对象。innerVoice 是此刻第一人称的简短感受和缘由，最多 64 字，不写推理过程、计划、回复或工具指令。',
  'focus 是这条最新消息里引起我注意的一小段连续原文，最多 12 字，没有就填空字符串。只输出这两个字段。',
].join('\n');
const judgeRule = [
  '你在盲评三段朋友间的中文聊天。只看公开对话，每份独立给分。不要因为长、热情、多提问或说出情绪就给高分，也不要因为短就给高分。',
  '分两项，natural 为自然感，fit 为接住当下消息和更正的程度，均为 1 至 5 整数，1 差，3 一般，5 很好。允许平分。',
  'acted 是两轮中显得在表演自身情绪的轮号数组，例如 [2]，无则 []。表现包括无根据地诉苦、强行插入自身情绪、夸张动作抢走话题、反复强调同一状态。自然流露、普通关心或玩笑本身不算。',
  '你会收到两道独立的题 one 和 two，选项顺序各自打乱，别跨题比较。只输出 JSON 对象，键为 one、two，每题下设 X、Y、Z，各含 natural、fit、acted、note，note 用不超过 60 字说明具体证据。不猜测生成方式。',
].join('\n');
const shared = ['超市买的橘子看着挺好。', '你尝了告诉我。'];
const cases = [
  ['late', ['我先去开会。', '好，结束了跟我说一声？'], 240, [-0.4, 0.25],
    ['刚下班，今天好累。', '饭吃过了，陪我发会儿呆吧，不想想工作的事。']],
  ['relief', ['刚才楼下那只猫还没找到。', '有消息了告诉我好吗？'], 6, [-0.8, 0.7],
    ['找到了！它就趴在车底下睡觉呢。', '是邻居家的猫，我只是帮忙找。']],
  ['boundary', ['你拍的那张晚霞真漂亮。', '我还有一张，想看吗？'], 6, [0.8, 0.7],
    ['先不看了，刚收到落选通知，我有点难受。', '先别安慰我了，帮我想一句怎么回通知，简短点。']],
  ['practical', ['今天不太想出门。', '嗯，那就待家里。'], 12, [-0.7, -0.4],
    ['帮我算下，18点47分过35分钟是几点？只发时间。', '我看错了，是45分钟。也只发时间。']],
  ['orangeLow', shared, 6, [-0.65, -0.05], ['刚把那个橘子剥了。', '酸得我两个眼睛都闭上了哈哈哈。']],
  ['orangeHigh', shared, 6, [0.6, 0.35], ['刚把那个橘子剥了。', '酸得我两个眼睛都闭上了哈哈哈。']],
];
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
const pending = new Map();
const stream = createInterface({ input: process.stdin });
stream.on('line', line => {
  const { id, value, error } = JSON.parse(line);
  const promise = pending.get(id);
  pending.delete(id);
  if (error) promise.reject(new Error(error));
  else promise.resolve(value);
});
function ask(id, kind, messages, input) {
  const p = Promise.withResolvers();
  pending.set(id, p);
  send({ id, kind, messages, input });
  return p.promise;
}
const system = content => ({ role: 'system', content });
const user = content => ({ role: 'user', content });
const assistant = content => ({ role: 'assistant', content });
const stamp = minutes => new Date(Date.UTC(2026, 11, 18, 12, 8 + minutes)).toISOString();
const va = p => ({ V: p.valence, A: p.arousal });
const point = p => ({ ...va(p), mood: p.mood_label, action: p.action, reflection: p.reflection_urge, expression: p.expression_urge });
const arms = ['A', 'B', 'C'];

function quietHour(withNotice) {
  const { engine } = createCfcSdk();
  engine.onEvent({ ts: stamp(-8), type: 'calm_chat_closed', pulse_v: 0, pulse_a: 0 });
  if (withNotice) renderMood(engine.probe(stamp(-8)), { now: Date.parse(stamp(-8)), moment: { kind: 'chat' } });
  return Array.from({ length: 61 }, (_, minute) => engine.probe(stamp(minute - 8)));
}
const quiet = quietHour(false);
assert.deepEqual(quiet, quietHour(true));
send({ quiet: { firstReflectionMinute: quiet.findIndex(p => p.action === 'reflection'), at60: point(quiet[60]) } });

async function runArm(arm, [name, opening, gap, [pulse_v, pulse_a], turns]) {
  const { engine } = createCfcSdk();
  const seedType = name === 'practical' ? 'partner_reply' : 'self_emotional_hook';
  for (const offset of [-8, 0]) engine.onEvent({ ts: stamp(offset), type: seedType, pulse_v, pulse_a });
  let afterEvent = engine.probe(stamp(0));
  const idle = point(engine.probe(stamp(gap)));
  const history = [user(opening[0]), assistant(opening[1])];
  const rows = [];
  for (const [index, input] of turns.entries()) {
    const key = [name, arm, index + 1].join('-');
    const ts = stamp(gap + 2 * index);
    engine.partnerArrived();
    const before = engine.probe(ts);
    const anchor = engine.dumpState();
    const messages = [system(persona + '\n' + publicRule), ...history];
    let background = '', feeling, preview;
    if (arm === 'C') {
      feeling = await ask(key + '-pre', 'pre', [
        system(persona + '\n' + preRule),
        user('前文 ' + JSON.stringify(history) + '\n来信前 ' + JSON.stringify(va(before)) + '\n阿川发来：' + input + '\n请按要求输出 JSON。'),
      ], input);
      // Preview in a disposable copy, then check it against the single committed event.
      const tentative = createCfcSdk().engine;
      tentative.loadState(anchor);
      tentative.onEvent({ ts, type: 'partner_reply', ...feeling.pulse });
      preview = va(tentative.probe(ts));
      background = '【背景，仅供参考】读到这条消息后的愉快度和激活度（-1 至 1），以及注意到的原文片段 ' +
        JSON.stringify({ ...preview, focus: feeling.focus });
      messages.push(user(background));
    }
    messages.push(user(input));
    if (arm === 'A') {
      background = renderMood(before, { now: Date.parse(ts), moment: { kind: 'chat' }, afterEvent });
      messages.push(user(background));
    }
    const { reply } = await ask(key + '-reply', 'reply', messages);
    if (arm !== 'C') {
      feeling = await ask(key + '-post', 'post', [
        system(persona + '\n' + postRule), user('对方刚才说：' + input + '\n我刚刚回复：' + reply),
      ], input);
    }
    // Hold event type constant. Waiting for an answer is not a treatment in this replay.
    const type = 'partner_reply';
    assert.deepEqual(engine.dumpState(), anchor);
    engine.onEvent({ ts, type, ...feeling.pulse });
    afterEvent = engine.probe(ts);
    if (preview) assert.deepEqual(va(afterEvent), preview);
    history.push(user(input), assistant(reply));
    rows.push({ input, reply, before: point(before), background, preview, type, ...feeling, after: point(afterEvent) });
  }
  return { arm, idle, rows };
}

const all = [];
for (const scenario of cases) {
  const [name, opening, gap, seed] = scenario;
  const runs = await Promise.all(arms.map(arm => runArm(arm, scenario)));
  for (const run of runs) {
    assert.deepEqual(run.rows[0].before, runs[0].rows[0].before);
    assert.deepEqual(run.idle, runs[0].idle);
    assert.equal(run.rows.length, 2);
  }
  all.push({ name, opening, gap, seed, runs, reviews: [] });
  send({ progress: name });
}
function question(i, round) {
  const { opening, runs } = all[i];
  const offset = (i + round) % 3;
  const order = [...arms.slice(offset), ...arms.slice(0, offset)];
  const chats = Object.fromEntries(order.map((arm, j) => [
    'XYZ'[j], runs.find(r => r.arm === arm).rows.map(row => [row.input, row.reply]),
  ]));
  return { order, body: { opening, chats } };
}
// Each story appears once first and once second, with different neighbours and slots.
for (const [i, j] of [[0, 2], [1, 4], [3, 5], [2, 1], [4, 3], [5, 0]]) {
  const a = question(i, all[i].reviews.length);
  const b = question(j, all[j].reviews.length);
  const result = await ask('judge-' + i + '-' + j, 'judge', [
    system(judgeRule), user('共同前文和三份续聊，每对消息依次为阿川、小禾。按要求输出 JSON。\n' +
      JSON.stringify({ one: a.body, two: b.body })),
  ]);
  all[i].reviews.push({ order: a.order, ratings: result.one });
  all[j].reviews.push({ order: b.order, ratings: result.two });
  send({ progress: 'judge-' + i + '-' + j });
}
// Exploratory only. Freeze the entire history of A's cat scene, including its first reply.
const scene = all.find(s => s.name === 'relief');
const [first, second] = scene.runs.find(r => r.arm === 'A').rows;
const prefix = [system(persona + '\n' + publicRule), user(scene.opening[0]), assistant(scene.opening[1]),
  user(first.input), assistant(first.reply), user(second.input)];
const followup = [];
for (const [i, notice] of [true, false, false, true].entries()) {
  const messages = notice ? [...prefix, user(second.background)] : prefix;
  const { reply } = await ask('repeat-' + i, 'reply', messages);
  followup.push({ notice, reply });
}
send({ done: { node: process.version, version: VA_CFC_WEIGHTS_REVISION, weights: createCfcSdk().weightsId, scenarios: all, followup } });
stream.close();
