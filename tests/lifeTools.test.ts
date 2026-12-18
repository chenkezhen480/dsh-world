import assert from 'node:assert/strict';
import test from 'node:test';
import { lifeTools } from 'dsh-world-core/internal/life/tools';

const ctx = {} as never;

test('plan_next forwards exactly the given selector and note', async () => {
  const seen: unknown[] = [];
  const [planNext] = lifeTools({ planNext: (input, note) => { seen.push({ input, note }); return 'ok'; } });
  assert.equal(planNext.name, 'plan_next');
  assert.equal(await planNext.execute({ after_minutes: 30, note: '去写日记' }, ctx), 'ok');
  assert.equal(await planNext.execute({ at: '2026-10-24T08:00:00+09:00', note: '早安' }, ctx), 'ok');
  assert.deepEqual(seen, [{ input: { after_minutes: 30 }, note: '去写日记' }, { input: { at: '2026-10-24T08:00:00+09:00' }, note: '早安' }]);
});
test('plan_next alone omits a padded alternate selector without rewriting intended time or note', async () => {
  const seen: unknown[] = [];
  const [planNext] = lifeTools({ planNext: (input, note) => { seen.push({ input, note }); return 'ok'; } });
  const at = '2026-12-14T08:00:00+09:00';
  for (const args of [
    { after_minutes: 37, at: '', note: '相对时间' },
    { after_minutes: 37, at: '  ', note: '空白补位' },
    { at, after_minutes: 0, note: '绝对时间' },
    { after_minutes: 0, note: '无有效时间' },
    { at, after_minutes: -1, note: '负数不吞掉' },
    { at, after_minutes: 5, note: '双有效值不吞掉' },
  ]) await planNext.execute(args, ctx);
  assert.deepEqual(seen, [
    { input: { after_minutes: 37 }, note: '相对时间' },
    { input: { after_minutes: 37 }, note: '空白补位' },
    { input: { at }, note: '绝对时间' },
    { input: { after_minutes: 0 }, note: '无有效时间' },
    { input: { at, after_minutes: -1 }, note: '负数不吞掉' },
    { input: { at, after_minutes: 5 }, note: '双有效值不吞掉' },
  ]);
});
test('a throwing planNext makes plan_next reject', async () => {
  const [planNext] = lifeTools({ planNext: () => { throw new Error('太近了'); } });
  await assert.rejects(planNext.execute({ after_minutes: 0, note: 'x' }, ctx), /太近了/);
});
