import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createMemory } from '/home/node/.dsh/profiles/web/node_modules/dsh-world/lib/memory.js';
import { createMemoryStore } from '/home/node/.dsh/profiles/web/node_modules/dsh-world/lib/memoryStore.js';

const db = new DatabaseSync(':memory:');
try {
    db.exec(`CREATE TABLE records (sequence INTEGER PRIMARY KEY, recordId TEXT, day TEXT, occurredAt TEXT, turnId TEXT, sourceSeq INTEGER, body TEXT)`);
    const insert = db.prepare('INSERT INTO records VALUES (?, ?, ?, ?, ?, ?, ?)');
    function line(seq, content, { sourceSessionId = 'lme-1', day = 2, turnId = `t:${seq}` } = {}) {
        const recordId = `r${seq}`, occurredAt = `2026-11-0${day}T12:00:00.000Z`;
        const body = { recordId, sourceSessionId, occurredAt, turnId, content, role: 'user' };
        insert.run(seq, recordId, occurredAt.slice(0, 10), occurredAt, turnId, seq, JSON.stringify(body));
    }
    line(1, '桂花', { day: 1 });
    for (let i = 2; i <= 13; i += 1) line(i, '茶不错');
    line(14, '老周说喜欢喝花茶');
    line(15, '桂花桂花茶茶', { sourceSessionId: 'hidden' });
    line(16, '桂花桂花茶茶', { turnId: 'active' });
    const timeZone = 'Asia/Shanghai';
    const store = createMemoryStore(db, { timeZone });
    const memory = createMemory({ store, timeZone, sources: {}, visible: id => id === 'lme-1' });
    const query = '茶 桂花';
    const corpus = store.corpus({ terms: ['茶', '桂花'], exceptTurnId: 'active' }, ['lme-1'], store.snapshot().head);
    assert.equal(corpus.docs, 14);
    assert.deepEqual(corpus.frequency, [13, 1]);
    const first = await memory.findText({ query }, 'active');
    const second = await memory.findText({ query, cursor: first.nextCursor }, 'active');
    assert.equal(first.items[0].content, '桂花', 'older rare partial hit beats the newer frequent partial hits');
    assert.deepEqual([first.items.length, first.remaining, second.items.length, second.remaining], [8, 6, 6, 0]);
    assert.equal(new Set([...first.items, ...second.items].map(item => item.ref)).size, 14);
    assert.equal((await memory.findText({ query: '老周' }, 'active')).items[0].content, '老周说喜欢喝花茶');
    assert.equal((await memory.findText({ query: '找不到' }, 'active')).remaining, 0);
    console.log('BM25 ranking, literal two-character query, scoped corpus and cursor verified');
} finally {
    db.close();
}
