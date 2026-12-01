import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { records } from '../seed.mjs';

const here = dirname(fileURLToPath(import.meta.url)), lab = join(here, '..');
function json(path) { return JSON.parse(readFileSync(path, 'utf8')); }
const cases = join(here, 'cases');
mkdirSync(cases, { recursive: true });
const answers = json(join(lab, 'answers.json'));
for (const name of readdirSync(join(lab, 'cases')).filter(name => name.endsWith('.json'))) {
  copyFileSync(join(lab, 'cases', name), join(cases, name));
}
const template = json(join(cases, 'own-friend.json'));
const day = template.sessions[0].date.slice(0, 10);
const newCases = [
  {
    id: 'own-common-telescope', person: '林澄', topic: '天文馆', object: '蓝色望远镜',
    line: '阿青记得，林澄那次在天文馆借的是蓝色望远镜。',
    question: '刚聊到林澄，我突然忘了，他那次在天文馆借的是啥来着？',
  },
  {
    id: 'own-common-tea', person: '程野', topic: '展览', object: '桂花乌龙',
    line: '程野在那次展览送我的是桂花乌龙，他还说泡淡一点。',
    question: '我想回送程野一点茶。他在上次展览送我的是什么茶来着？',
  },
  {
    id: 'own-common-umbrella', person: '周宁', topic: '渡口', object: '绿色折叠伞',
    line: '在渡口那次，周宁落下的是一把绿色折叠伞。',
    question: '周宁说想找回渡口那次落下的东西，你记得是什么吗？',
  },
];
const smallTalk = [
  '说午饭想吃点清淡的。', '问这周会不会降温。', '推荐了一首最近喜欢的歌。',
  '提到通勤路上在修路。', '把周末聚餐的时间改了。', '说刚换了一副耳机。',
  '发了楼下新开的面包店照片。', '约周末去散步。', '说前一天睡得有点晚。',
  '问了下附近书店几点关门。', '说路上遇到一只橘猫。', '分享了今天的晚霞。',
];
for (const { id, person, topic, object, line, question } of newCases) {
  const data = { ...template, id, type: 'own', question, sessions: [
    { date: day + ' 08:00', turns: [{ role: 'user', content: line }, { role: 'assistant', content: '哦，我想起来你当时说过。' }] },
    ...template.sessions.map((session, index) => {
      if (index >= 18) return session;
      const distractors = Array.from({ length: 3 }, (_, i) => [
        { role: 'user', content: person + smallTalk[(index * 5 + i) % smallTalk.length] },
        { role: 'assistant', content: '你上回好像也提过这件事。' },
      ]).flat();
      return { ...session, turns: [...session.turns, ...distractors] };
    }),
  ] };
  const chat = records(data), later = chat.filter(row => row.content.includes(person) && row.content !== line);
  assert.ok(later.length >= 40 && chat.filter(row => row.content.includes(person) && row.content.includes(topic)).length === 1);
  assert.ok(chat.slice(-40).every(row => row.content !== line && !row.content.includes(person)));
  assert.ok(!readFileSync(join(lab, 'note', 'own.md'), 'utf8').includes(person));
  writeFileSync(join(cases, id + '.json'), JSON.stringify(data));
  answers[id] = { type: 'own', abstention: false, question, facts: [`准确说出「${object}」`], wrong: '回答成别的东西，或声称这事没发生过。', evidence: line, person, topic };
}
const ids = Object.keys(answers);
assert.equal(ids.filter(id => id.startsWith('lme-')).length, 54);
assert.equal(ids.filter(id => id.startsWith('own-')).length, 9);
assert.ok(ids.every(id => json(join(cases, id + '.json')).question === answers[id].question));
writeFileSync(join(here, 'answers.json'), JSON.stringify(answers, null, 2));
console.log('fixture inventory: 54 LME + 9 own; 3 cases with 54 distractors each');
