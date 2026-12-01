// Run in the container after the host flushed its sessions. Export evidence without exporting private history.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const root = process.argv[2];
const words = m => m.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');
if (process.argv[3] === '--observe') {
  const observed = [];
  for (const file of globSync(join(root, 'sessions', '*', '*', 'session.v4.jsonl.zstd'))) {
    const log = zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(line => JSON.parse(line));
    for (const [i, e] of log.entries()) {
      if (e.type !== 'user/message' || e.data.source.kind !== 'user' || !e.data.source.rpcId) continue;
      const turn = log.slice(0, i).findLast(item => item.type === 'turn/start').data.turn;
      const answers = log.filter(item => item.type === 'assistant/message' && item.data.turn === turn);
      const end = log.find(item => item.type === 'turn/end' && item.data.turn === turn);
      const note = log.slice(0, i).findLast(item => item.type === 'user/message' && item.data.source.kind === 'dsh-world-mood');
      observed.push({ session: log[0].id, request: e.data.source.rpcId, text: words(e.data), turn, nativeEnd: end?.data.reason.kind ?? null,
        privateNote: note ? words(note.data) : '', firstReply: answers.map(item => words(item.data.message)).find(Boolean) ?? '',
        tools: answers.flatMap(item => item.data.message.content.filter(b => b.type === 'tool-call').map(b => b.name)) });
    }
  }
  console.log(JSON.stringify(observed, null, 2));
  process.exit(0);
}
const report = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
const partial = process.argv[3] === '--partial';
assert.ok(report.finished || (partial && report.error));
const verified = [];
for (const row of report.turns) {
  assert.match(row.sessionId, /^session-[a-f0-9-]+$/);
  const paths = globSync(join(root, 'sessions', '*', row.sessionId, 'session.v4.jsonl.zstd'));
  assert.equal(paths.length, 1);
  const events = zstdDecompressSync(readFileSync(paths[0])).toString().trim().split('\n').map(line => JSON.parse(line));
  const pos = events.findIndex(e => e.type === 'user/message' && e.data.source.rpcId === row.id);
  assert.ok(pos > 0);
  assert.equal(words(events[pos].data), row.text);
  const start = events.slice(0, pos).findLast(e => e.type === 'turn/start');
  const end = events.slice(pos).find(e => e.type === 'turn/end');
  assert.equal(end.data.reason.kind, partial || row.stoppedAfterReply ? row.turnEnd : 'completed');
  assert.equal(start.data.turn, end.data.turn);
  const replies = events.slice(pos).filter(e => e.type === 'assistant/message' && e.data.turn === end.data.turn);
  const reply = replies.map(e => words(e.data.message)).filter(Boolean).join('\n');
  assert.equal(reply, row.reply);
  verified.push({ session: row.sessionId, request: row.id, preset: events[0].agentPreset, turn: end.data.turn,
    seq: [start.seq, end.seq], nativeEnd: end.data.reason.kind, model: replies.at(-1).data.message.source.model, steps: replies.length,
    replySha256: createHash('sha256').update(reply).digest('hex') });
}
console.log(JSON.stringify(verified, null, 2));
