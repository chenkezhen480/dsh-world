// Picks the questions this experiment runs: 8 of each question type (answerable ones) and 6 that have no answer
// (_abs), with a fixed seed, and writes only those to sample.json so nothing else needs the 277 MB file.
import { readFileSync, writeFileSync } from 'node:fs';

const SEED = 20261127, PER_TYPE = 8, ABSTAIN = 6;
let state = SEED;
/** mulberry32: the same picks on every machine. */
const random = () => { state |= 0; state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = (list, n) => { const copy = [...list]; for (let i = copy.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; } return copy.slice(0, n); };

const all = JSON.parse(readFileSync('longmemeval_s_cleaned.json', 'utf8'));
const abstains = all.filter(q => q.question_id.endsWith('_abs'));
const types = [...new Set(all.map(q => q.question_type))].sort();
const chosen = [...types.flatMap(type => pick(all.filter(q => q.question_type === type && !q.question_id.endsWith('_abs')), PER_TYPE)), ...pick(abstains, ABSTAIN)];
writeFileSync('sample.json', JSON.stringify(chosen));

const chars = q => q.haystack_sessions.flat().reduce((sum, turn) => sum + turn.content.length, 0);
const rows = chosen.map(q => ({ id: q.question_id, type: q.question_type, sessions: q.haystack_sessions.length, turns: q.haystack_sessions.flat().length, chars: chars(q), days: new Set(q.haystack_dates.map(d => d.slice(0, 10))).size }));
const avg = key => Math.round(rows.reduce((sum, row) => sum + row[key], 0) / rows.length);
console.log('chosen', chosen.length, 'by type', Object.fromEntries(types.map(t => [t, chosen.filter(q => q.question_type === t).length])));
console.log('per question: sessions', avg('sessions'), 'turns', avg('turns'), 'chars', avg('chars'), 'distinct days', avg('days'));
console.log('chars min/max', Math.min(...rows.map(r => r.chars)), Math.max(...rows.map(r => r.chars)));
