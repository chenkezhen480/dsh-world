import assert from 'node:assert/strict';
import test from 'node:test';
import { lifeTools } from '../src/life/tools.ts';

const ctx = {} as never;

test('plan_next forwards exactly the given selector and note', async () => {
  const seen: unknown[] = [];
  const [planNext] = lifeTools({ planNext: (input, note) => { seen.push({ input, note }); return 'ok'; } });
  assert.equal(planNext.name, 'plan_next');
  assert.equal(await planNext.execute({ after_minutes: 30, note: '去写日记' }, ctx), 'ok');
  assert.equal(await planNext.execute({ at: '2026-10-24T08:00:00+09:00', note: '早安' }, ctx), 'ok');
  assert.deepEqual(seen, [{ input: { after_minutes: 30 }, note: '去写日记' }, { input: { at: '2026-10-24T08:00:00+09:00' }, note: '早安' }]);
});
test('a throwing planNext makes plan_next reject', async () => {
  const [planNext] = lifeTools({ planNext: () => { throw new Error('太近了'); } });
  await assert.rejects(planNext.execute({ after_minutes: 0, note: 'x' }, ctx), /太近了/);
});
