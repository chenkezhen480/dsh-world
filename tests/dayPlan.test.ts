import assert from 'node:assert/strict';
import test from 'node:test';
import { dayPlanRows, makeDayPlan, nextDayItem, pendingDayItems, sameMinute } from 'dsh-world-core/internal/life/dayPlan';

const now = new Date('2026-10-23T00:00:00Z');
const zone = 'Asia/Seoul';
const schedule = { wake: '09:00', review: '23:00' };
test('daily plans use local future times, sorted and bounded by the existing schedule', () => {
  const plan = makeDayPlan([{ at: '15:00', note: 'later' }, { at: '12:00', note: 'lunch' }], now, zone, schedule);
  assert.deepEqual(plan.items.map(item => item.at), ['2026-10-23T03:00:00.000Z', '2026-10-23T06:00:00.000Z']);
  assert.throws(() => makeDayPlan([{ at: '23:00', note: 'late' }], now, zone, schedule));
  assert.throws(() => makeDayPlan([{ at: '08:00', note: 'past' }], now, zone, schedule));
  assert.throws(() => makeDayPlan([{ at: '12:00', note: 'a' }, { at: '12:00', note: 'b' }], now, zone, schedule));
  assert.equal(pendingDayItems(plan, new Date('2026-10-24T00:00:00Z'), zone, schedule).length, 0);
});
test('temporary alarm claims only the matching minute, cancellation restores it', () => {
  const plan = makeDayPlan([{ at: '12:00', note: 'lunch' }, { at: '15:00', note: 'later' }], now, zone, schedule);
  const alarm = { at: '2026-10-23T03:00:30Z', note: 'new', setAt: now.toISOString(), source: 'plan' as const };
  assert.equal(sameMinute(plan.items[0]!.at, alarm.at), true);
  assert.equal(nextDayItem(plan, now, zone, schedule, alarm)?.note, 'later');
  assert.equal(nextDayItem(plan, now, zone, schedule)?.note, 'lunch');
  plan.delivered.push(plan.items[0]!.at);
  assert.equal(nextDayItem(plan, now, zone, schedule)?.note, 'later');
});


test('review before noon belongs to the preceding day, regardless of wake clock', () => {
  const schedule = { wake: '05:00', review: '08:00' };
  const early = new Date('2026-10-22T20:00:00Z');
  const plan = makeDayPlan([{ at: '21:00', note: 'evening' }], early, zone, schedule);
  assert.equal(plan.items.length, 1);
  assert.throws(() => makeDayPlan([{ at: '21:00', note: 'evening' }], early, zone, { wake: '05:00', review: '12:00' }));
});
test('shared row status follows temporary alarm and review boundary', () => {
  const plan = makeDayPlan([{ at: '12:00', note: 'lunch' }, { at: '15:00', note: 'later' }], now, zone, schedule);
  const alarm = { at: '2026-10-23T03:00:30Z', note: 'new', setAt: now.toISOString(), source: 'plan' as const };
  const rows = dayPlanRows(plan, now, zone, { ...schedule, review: '13:00' }, alarm);
  assert.deepEqual(rows.map(row => row.status), ['overridden', 'skipped']);
  assert.equal(rows[0]?.effectiveNote, 'new');
  assert.equal(nextDayItem(plan, now, zone, { ...schedule, review: '13:00' }, alarm), undefined);
});
