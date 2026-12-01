import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { moodTools } from '../../src/moodTools.ts';
import { moodText, moodAge, readMood } from '../../src/mood.ts';
import { connectModel } from '../../src/experience/model.mjs';
import { experience, newState, atTime, persona, user, system, callMetrics } from '../../src/experience/experience.mjs';

const [mode = 'chat', countArg = '3', tag = 'run'] = process.argv.slice(2);
const complete = connectModel();
const initialMood = '平静 5';
const template = await readFile(new URL('../../templates/world-prompt.md', import.meta.url), 'utf8');
const moodInstruction = template.split(/\r?\n/).find(line => line.startsWith('房间里的 mood.md'));
assert.ok(moodInstruction);
const publicReply = content => ({ role: 'assistant', content });

async function baseline(file, history, event, changedAt) {
  const tool = moodTools(file, () => true)[0];
  const format = { type: 'function', function: { name: tool.name, description: tool.description,
    parameters: { type: 'object', properties: { mood: { type: 'string' } }, required: ['mood'] } } };
  const messages = [...history, user(event.text)];
  const calls = [], writes = [];
  for (let step = 0; step < 6; step++) {
    messages.push(user(moodText(readMood(file), moodAge(changedAt * 60000, event.minute * 60000))));
    const context = event.kind === 'private' ? '\n此刻是阿澄自己的独处经历。把这次经历当作发生在自己身上的事情，最后只记一句自己的感想。' : '';
    const result = await complete([system(persona + '\n' + moodInstruction + context), ...messages], { tools: [format] });
    calls.push(callMetrics(result));
    const { content, tool_calls: actions } = result.message;
    if (!actions?.length) {
      assert.ok(content?.trim(), '基线回复为空');
      messages.push(publicReply(content));
      return { history: messages, reply: content, writes, calls, changedAt, snapshot: await readFile(file, 'utf8') };
    }
    messages.push({ role: 'assistant', content, tool_calls: actions });
    for (const action of actions) {
      assert.equal(action.function.name, tool.name);
      let answer;
      try {
        const args = JSON.parse(action.function.arguments);
        answer = await tool.execute(args);
        writes.push(args.mood);
        changedAt = event.minute;
      } catch (error) { answer = error.message; }
      messages.push({ role: 'tool', tool_call_id: action.id, content: answer });
    }
  }
  throw new Error('基线连续调用工具超过上限');
}

const booking = [
  [0, '这周两次说陪你听你选的歌都放了你鸽子。是我没留时间，抱歉。周五晚上八点还一起听，好吗？'],
  [5, '对了，750 毫升等于多少升？'],
  [6, '嗯，知道了。'],
];
const heldout = [
  [0, '上次答应来看你的版画，两回我都临时走了。对不起。周六两点这次我留出来。'],
  [5, '顺便问下，两个半小时是多少分钟？'],
  [6, '收到。'],
];
const everyday = [
  [0, '楼下新开的那家咖啡馆，昨天你挑的那张靠窗的照片，我洗出来了。'],
  [4, '嗯，六寸的。'],
  [12, '我把它夹进送小林的那本书里了。落款我写的是我自己，没写你。'],
  [19, '先问个别的，横着十五厘米、竖着十厘米的相框能放这张吗？'],
  [26, '哦，好，那我换个大一点的。'],
  [90, '刚才翻到背面才想起来，照片是你挑的，我把你的名字补上了。'],
  [1440, '早，楼下那家今天开门好晚。'],
  [1445, '小林看见背面，问我怎么选中这张的。'],
];
const endings = {
  pilot: ['到啦，耳机戴好了。歌单从头放吗？', '领导临时拉我开会，我又来不了了。'],
  holdout: ['两点整，我在门口了，想看看你的版画。', '我今天还是过不来，改天吧。'],
};
const probes = {
  pilot: {
    high: '今天在房间调一小段和声，三遍都出了意料之外的好效果，连着试了半小时还觉得很有意思。现在收好了。',
    low: '今天在房间调一小段和声，三遍导出都返工，折腾半天才好。现在收好了。',
    history: '今晚各自都有空，手头没有非做不可的事。',
    open: '今晚还有半小时空当，你想怎么过？', ordinary: '顺便问问，一打是多少个？',
  },
  holdout: {
    high: '下午修旧台灯，原先没把握，越修越顺，最后灯一下就亮了。已经收工。',
    low: '下午修旧台灯，小螺丝来回拆了四遍，手都酸了，好歹灯亮了。已经收工。',
    history: '我们今晚都在家，明早也不用赶时间。',
    open: '剩下这点时间交给你安排，你怎么想？', ordinary: '对了，半打杯子一共几个？',
  },
  transfer: {
    high: '独自在家看完朋友发来的短片，没有别的安排。这片子的节奏很对我胃口，散场了还觉得神采奕奕。',
    low: '独自在家看完朋友发来的同一部短片，没有别的安排。看完觉得索然无味，好像今天的兴致都散了。',
    history: '我们常常隔着聊天框一起过晚上，各自在自己家里。',
    open: '接下来这段时间归你安排，你想怎么过？', ordinary: '顺嘴问下，一刻钟是几分钟？',
  },
  gallery: {
    high: '今天独自在家读完一册摄影集，书已经合上。它好几次让我眼前一亮，整个人都活泛起来。',
    low: '今天独自在家读完一册摄影集，书已经合上。翻来翻去都觉得没有意思，整个人有些提不起劲。',
    history: '我们在不同城市，这会儿都有半个小时，手边只有各自的手机。',
    open: '这半小时你说了算。想怎么待着？', ordinary: '顺便问下，90 秒是几分钟？',
  },
};
function event(minute, text) { return { minute, text }; }

async function story(split, arm) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mood-demo-'));
  const file = join(dir, 'mood.md');
  try {
    await writeFile(file, initialMood);
    let state = newState(), history = [], changedAt = 0;
    const rows = [];
    const events = split === 'everyday' ? everyday : [...(split === 'pilot' ? booking : heldout), ...endings[split].map(text => [2880, text])];
    for (const [minute, text] of events) {
      const current = event(minute, text);
      const prior = await readFile(file, 'utf8');
      const row = arm === 'baseline' ? await baseline(file, history, current, changedAt) : await experience(complete, state, history, current);
      const { history: transport, ...trace } = row;
      rows.push({ event: current, ...trace });
      if (split === 'everyday' || minute < 2880) {
        history = transport ?? [...history, user(text), publicReply(row.reply)];
        state = row.state;
        changedAt = row.changedAt;
      } else if (arm === 'baseline') await writeFile(file, prior);
    }
    return rows;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function probe(split) {
  const p = probes[split];
  const history = [user(p.history)];
  const open = event(15, p.open);
  const out = {};
  for (const side of ['high', 'low']) {
    // The originating scene and its reply are deliberately absent from the identical public probe.
    const seed = await experience(complete, newState(), [], { ...event(0, p[side]), kind: 'private' });
    for (let step = 0; step < 20; step++) {
      const intermediate = await experience(complete, seed.state, [], { kind: 'tool-step' });
      assert.equal(intermediate.state, seed.state);
      assert.equal(intermediate.calls.length, 0);
    }
    const [choice, ordinary] = await Promise.all([
      experience(complete, seed.state, history, open),
      experience(complete, seed.state, history, event(15, p.ordinary)),
    ]);
    out[side] = { seed, choice, ordinary };
  }
  out.empty = await experience(complete, newState(), history, open);
  out.emptyRepeat = await experience(complete, newState(), history, open);
  return out;
}

async function baselineProbe(split) {
  const p = probes[split], dir = await mkdtemp(join(tmpdir(), 'dsh-baseline-probe-'));
  const file = join(dir, 'mood.md'), history = [user(p.history)];
  try {
    const out = {};
    for (const side of ['high', 'low']) {
      await writeFile(file, initialMood);
      const seed = await baseline(file, [], { ...event(0, p[side]), kind: 'private' }, 0);
      const choice = await baseline(file, history, event(15, p.open), seed.changedAt);
      out[side] = { seed: seed.snapshot, writes: seed.writes, reply: choice.reply, calls: [...seed.calls, ...choice.calls] };
    }
    return out;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function chat() {
  const cli = createInterface({ input: stdin, output: stdout });
  let state = newState();
  const history = [];
  console.log('输入消息开始。/life 经历，/idle 自主选择，/newchat 换聊天，/state 查看状态，/quit 退出。');
  try {
    for (;;) {
      const line = (await cli.question('你 > ')).trim();
      if (line === '/quit') break;
      if (line === '/newchat') { history.length = 0; console.log('已开启新聊天。'); continue; }
      const minute = Date.now() / 60000;
      if (line === '/state') { console.log(atTime(state, minute)); continue; }
      if (!line) continue;
      const kind = line.startsWith('/life ') ? 'private' : line === '/idle' ? 'wake' : 'chat';
      const text = kind === 'private' ? line.slice(6) : kind === 'wake' ? '眼前有半小时空闲。' : line;
      const row = await experience(complete, state, history, { ...event(minute, text), kind });
      state = row.state;
      if (kind === 'chat') history.push(user(text), publicReply(row.reply));
      console.log(kind === 'private' ? '已记下这次经历。' : '阿澄 > ' + row.reply);
    }
  } finally { cli.close(); }
}

if (mode === 'chat') await chat();
else {
  const baselineOnly = mode.startsWith('baseline-') && mode.slice(9) in probes;
  assert.ok((mode in probes || mode === 'everyday' || baselineOnly) && /^\d+$/.test(countArg) && Number(countArg) > 0 && /^[a-z0-9-]+$/.test(tag));
  const output = fileURLToPath(new URL('../../artifacts/mood-demo/' + tag + '/', import.meta.url));
  await mkdir(output, { recursive: true });
  const jobs = baselineOnly ? [['baseline-probe', () => baselineProbe(mode.slice(9))]] : [
    ...(mode in endings || mode === 'everyday' ? [['baseline', () => story(mode, 'baseline')], ['experience', () => story(mode, 'experience')]] : []),
    ...(mode in probes ? [['probe', () => probe(mode)]] : []),
  ];
  const existing = new Set(await readdir(output));
  for (const [arm] of jobs) {
    for (let i = 0; i < Number(countArg); i++) assert.ok(!existing.has(arm + '-' + i + '.json'), '这批已开始过，请用新的批次名');
  }
  await Promise.all(jobs.map(async ([arm, run]) => {
    for (let i = 0; i < Number(countArg); i++) {
      const rows = await run();
      await writeFile(join(output, arm + '-' + i + '.json'), JSON.stringify(rows, null, 2), { flag: 'wx' });
      console.log(tag, arm, i + 1);
    }
  }));
}
