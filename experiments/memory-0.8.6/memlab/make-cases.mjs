// Turns the sampled LongMemEval questions (../longmemeval/sample.json) into one case file each in cases/, holding only
// what a run needs: the question, its date, the sessions with their dates and turns. Session ids, the evidence
// marks (has_answer) and which sessions hold the answer stay out, so nothing she can see points at the answer.
// The gold answer goes to answers.json, read by the judge only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const sample = JSON.parse(readFileSync(join(here, '..', 'longmemeval', 'sample.json'), 'utf8'));
mkdirSync(join(here, 'cases'), { recursive: true });
const answers = {};
for (const q of sample) {
  const id = `lme-${q.question_id}`;
  const sessions = q.haystack_sessions.map((turns, i) => ({ date: q.haystack_dates[i], turns: turns.map(turn => ({ role: turn.role, content: turn.content })) }));
  writeFileSync(join(here, 'cases', `${id}.json`), JSON.stringify({ id, source: 'longmemeval', type: q.question_type, question: q.question, questionDate: q.question_date, sessions }));
  answers[id] = { type: q.question_type, abstention: q.question_id.endsWith('_abs'), question: q.question, answer: q.answer, questionDate: q.question_date };
}
writeFileSync(join(here, 'answers.json'), JSON.stringify(answers, null, 2));
console.log('cases', sample.length);
