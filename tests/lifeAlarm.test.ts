import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserMessage, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { greetingText, isDaytime, unplannedText, nextReview, reviewOf, formatDuration, nextLocalTime, resolveAlarmTime, silenceText, wakeText } from '../src/life/alarm.ts';
import { readAlarmMessages } from '../src/life/messages.ts';
import { lifeTools } from '../src/life/tools.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

const now = new Date('2026-10-23T12:00:00.000Z');
test('alarm time accepts exactly one of an offset timestamp or minutes, at least one minute ahead', () => {
  assert.equal(resolveAlarmTime({ at: '2026-10-23T21:30:00+09:00' }, now).toISOString(), '2026-10-23T12:30:00.000Z');
  assert.equal(resolveAlarmTime({ after_minutes: 5 }, now).toISOString(), '2026-10-23T12:05:00.000Z');
  assert.throws(() => resolveAlarmTime({}, now), /只给/);
  assert.throws(() => resolveAlarmTime({ at: '2026-10-23T22:00:00+09:00', after_minutes: 5 }, now), /只给/);
  assert.throws(() => resolveAlarmTime({ at: '2026-10-23T22:00:00' }, now), /时区/);
  assert.throws(() => resolveAlarmTime({ after_minutes: 0.5 }, now), /1 分钟/);
  assert.throws(() => resolveAlarmTime({ at: '2026-10-23T20:00:00+09:00' }, now), /1 分钟/);
  assert.throws(() => resolveAlarmTime({ after_minutes: -3 }, now), /正数/);
});
test('alarm time rejects overflow, loose formats and honours the one-minute boundary', () => {
  assert.throws(() => resolveAlarmTime({ after_minutes: 1e12 }, now), /无法识别/);
  assert.equal(resolveAlarmTime({ at: '2026-10-23T21:30+09:00' }, now).toISOString(), '2026-10-23T12:30:00.000Z');
  assert.throws(() => resolveAlarmTime({ at: 'Oct 24 2026 21:00 GMT+09:00' }, now), /ISO 8601/);
  assert.equal(resolveAlarmTime({ after_minutes: 1 }, now).toISOString(), '2026-10-23T12:01:00.000Z');
  assert.equal(resolveAlarmTime({ at: '2026-10-23T12:01:00Z' }, now).toISOString(), '2026-10-23T12:01:00.000Z');
  assert.throws(() => resolveAlarmTime({ at: '2026-10-23T12:00:59Z' }, now), /1 分钟/);
});
test('long informal relative reminders vary earlier or later by eight to fifteen percent', t => {
  let sample = 0;
  const random = t.mock.method(Math, 'random', () => sample);
  const schedule = () => resolveAlarmTime({ after_minutes: 100 }, now, 'UTC', { note: '晚点看看群里' }).toISOString();
  assert.equal(schedule(), '2026-10-23T13:32:00.000Z');
  sample = 0.5;
  assert.equal(schedule(), '2026-10-23T13:48:00.000Z');
  sample = 0.25;
  assert.equal(schedule(), '2026-10-23T13:28:30.000Z');
  sample = 0.75;
  assert.equal(schedule(), '2026-10-23T13:51:30.000Z');
  assert.equal(random.mock.callCount(), 4, 'each relative reminder samples once');
});
test('absolute, short, and time-sensitive reminders keep their time', () => {
  const jitter = () => assert.fail('exact reminders do not sample a jitter');
  assert.equal(resolveAlarmTime({ at: '2026-10-23T12:30:00Z' }, now, 'UTC', { note: '歇会儿', jitter }).toISOString(), '2026-10-23T12:30:00.000Z');
  assert.equal(resolveAlarmTime({ after_minutes: 19 }, now, 'UTC', { note: '歇会儿', jitter }).toISOString(), '2026-10-23T12:19:00.000Z');
  for (const note of ['半小时后看看汤', '关火', '去看看饭熟了没', '看看锅里的汤好了没', '14:30 开会', '下午三点吃药', '提醒伙伴喝水', 'check the oven in 30 minutes']) {
    assert.equal(resolveAlarmTime({ after_minutes: 30 }, now, 'UTC', { note, jitter }).toISOString(), '2026-10-23T12:30:00.000Z', note);
  }
});
test('a wake carries its actual local time and the previous thought', () => {
  const plan = { at: '2026-10-23T05:18:00.000Z', note: '歇会儿，晚点看看汤', setAt: '2026-10-23T04:30:00.000Z', source: 'plan' as const };
  const text = wakeText(plan, new Date('2026-10-23T05:20:00.000Z'), 'Asia/Seoul', '09:00');
  assert.deepEqual(text.split('\n').slice(0, 2), ['【我的时间】周五 14:20', '上次留的念头：「歇会儿，晚点看看汤」。']);
  assert.doesNotMatch(text, /plan_next|做了多少|什么都不定/);
});
test('durations read naturally', () => {
  assert.equal(formatDuration(0), '0 分');
  assert.equal(formatDuration(133 * 60_000), '2 小时 13 分');
  assert.equal(formatDuration(26 * 3_600_000), '1 天 2 小时');
});
test('wake text shows the local time, the note, and any significant lateness', () => {
  const plan = { at: '2026-10-23T12:00:00.000Z', note: '打一小时游戏后去写日记', setAt: '2026-10-23T11:00:00.000Z', source: 'plan' as const };
  assert.equal(wakeText(plan, now, 'Asia/Seoul', '09:00'), '【我的时间】周五 21:00\n上次留的念头：「打一小时游戏后去写日记」。');
  assert.match(wakeText(plan, new Date('2026-10-23T14:13:00.000Z'), 'Asia/Seoul', '09:00'), /晚了 2 小时 13 分/);
  assert.equal(wakeText({ ...plan, source: 'fallback', note: '' }, now, 'UTC', '09:00'), '【我的时间】周五 12:00\n早上了，新的一天。我上次没说接下来做什么，就按平常的时间起来。');
  assert.match(wakeText({ ...plan, source: 'fallback', note: '' }, new Date('2026-10-23T14:13:00.000Z'), 'UTC', '09:00'), /晚了 2 小时 13 分/);
  assert.equal(greetingText('arrival', 'UTC', '09:00'), '【我的时间】这是我的家。从现在起，这里的时间属于我自己：做什么、做多久、怎么做，都由我决定。');
});
test('a wake with no previous thought has only the local time', () => {
  const plan = { at: '2026-10-23T12:00:00.000Z', note: '', setAt: '2026-10-23T11:00:00.000Z', source: 'plan' as const };
  assert.equal(wakeText(plan, now, 'UTC', '07:30'), '【我的时间】周五 12:00');
});
test('wake text shows lateness from exactly two minutes', () => {
  const plan = { at: '2026-10-23T12:00:00.000Z', note: '', setAt: '2026-10-23T11:00:00.000Z', source: 'plan' as const };
  assert.match(wakeText(plan, new Date('2026-10-23T12:02:00.000Z'), 'UTC', '09:00'), /晚了 2 分/);
  assert.doesNotMatch(wakeText(plan, new Date('2026-10-23T12:01:59.000Z'), 'UTC', '09:00'), /晚了/);
});

const next = (iso: string, hhmm: string, zone: string) => nextLocalTime(new Date(iso), hhmm, zone).toISOString();
test('nextLocalTime is the first instant strictly after now at that local time', () => {
  assert.equal(next('2026-10-22T23:59:00.000Z', '09:00', 'Asia/Seoul'), '2026-10-23T00:00:00.000Z');
  assert.equal(next('2026-10-23T00:00:00.000Z', '09:00', 'Asia/Seoul'), '2026-10-24T00:00:00.000Z');
  assert.equal(next('2026-10-23T14:30:00.000Z', '09:00', 'Asia/Seoul'), '2026-10-24T00:00:00.000Z');
  assert.equal(next('2026-10-23T12:00:00.000Z', '00:00', 'UTC'), '2026-10-24T00:00:00.000Z');
});
test('nextLocalTime handles DST gaps and repeated times', () => {
  // New York 2026-03-08: 02:00 EST jumps to 03:00 EDT (07:00Z); 02:30 does not exist.
  assert.equal(next('2026-03-08T06:30:00.000Z', '02:30', 'America/New_York'), '2026-03-08T07:00:00.000Z');
  assert.equal(next('2026-03-08T04:00:00.000Z', '09:00', 'America/New_York'), '2026-03-08T13:00:00.000Z');
  // 2026-11-01: 02:00 EDT falls back to 01:00 EST; 01:30 occurs twice, the earlier (05:30Z) wins.
  assert.equal(next('2026-11-01T04:00:00.000Z', '01:30', 'America/New_York'), '2026-11-01T05:30:00.000Z');
  assert.equal(next('2026-11-01T05:30:00.000Z', '01:30', 'America/New_York'), '2026-11-01T06:30:00.000Z');
  assert.equal(next('2026-11-01T06:30:00.000Z', '01:30', 'America/New_York'), '2026-11-02T06:30:00.000Z');
});
test('the word for an alarm turn closing with nothing planned carries the mark and her wake time; an emptied section says nothing', () => {
  assert.equal(unplannedText('07:30'), '【我的时间】还没留接下来的时间——想过会儿回来看看或接着干点啥，就用 plan_next 留个点；想直接歇着就不用管，明早 07:30 自然醒。');
  assert.equal(silenceText(now, 'UTC'), '【我的时间】周五 12:00');
  const shipped = readAlarmMessages(undefined);
  assert.equal(unplannedText('09:00', { sections: { ...shipped.sections, 没定闹钟: '{{#never}}只在开着时说{{/never}}\n' } }), '');
});
test('the next look back is the next 23:00 in her zone, for that local day', () => {
  assert.deepEqual(nextReview(new Date('2026-10-23T03:00:00Z'), 'Asia/Seoul'), { at: '2026-10-23T14:00:00.000Z', day: '2026-10-23' });
  assert.deepEqual(nextReview(new Date('2026-10-23T14:00:00Z'), 'Asia/Seoul'), { at: '2026-10-24T14:00:00.000Z', day: '2026-10-24' }, 'strictly after now');
  assert.deepEqual(nextReview(new Date('2026-10-23T15:30:00Z'), 'Asia/Seoul'), { at: '2026-10-24T14:00:00.000Z', day: '2026-10-24' }, 'after midnight it is tonight');
  assert.deepEqual(nextReview(new Date('2026-11-03T22:00:00Z'), 'UTC', '00:30'), { at: '2026-11-04T00:30:00.000Z', day: '2026-11-03' }, 'a look back before noon is on the day before');
});
test('a changed review time keeps the pending day: never skipped, never twice, due at once when moved before now', () => {
  const at = (iso: string) => new Date(iso);
  assert.deepEqual(reviewOf('2026-11-03', at('2026-11-03T20:00:00Z'), 'UTC', '22:00'), { at: '2026-11-03T22:00:00.000Z', day: '2026-11-03' });
  assert.deepEqual(reviewOf('2026-11-03', at('2026-11-03T22:00:00Z'), 'UTC', '00:30'), { at: '2026-11-04T00:30:00.000Z', day: '2026-11-03' }, 'later, past midnight');
  assert.deepEqual(reviewOf('2026-11-03', at('2026-11-03T22:00:00Z'), 'UTC', '21:00'), { at: '2026-11-03T22:00:00.000Z', day: '2026-11-03' }, 'earlier than now: today is not skipped');
  assert.deepEqual(reviewOf('2026-11-04', at('2026-11-04T00:10:00Z'), 'UTC', '00:30'), { at: '2026-11-05T00:30:00.000Z', day: '2026-11-04' }, 'the day already looked back on is not looked back on again');
});
test('legacy wake templates render did placeholders empty', () => {
  const messages = readAlarmMessages(undefined);
  messages.sections['闹钟响了'] = '记得「{{note}}」。{{did}}{{#did}}工具记录：{{did}}{{/did}}';
  const plan = { at: '2026-10-26T10:00:00.000Z', note: '读两篇文章', setAt: '2026-10-26T09:00:00.000Z', source: 'plan' as const };
  assert.equal(wakeText(plan, new Date(plan.at), 'UTC', '09:00', messages, { did: '不再显示' }), '【我的时间】记得「读两篇文章」。');
});

test('plan_next accepts only the reported alternate-selector padding via DSH dispatch', async t => {
  const fixedNow = new Date('2026-12-13T00:00:00.000Z');
  let step = 0;
  async function* call(name: string, args: object): AsyncIterable<StreamChunk> {
    const id = ToolCallId(`${name}-${step}`);
    const block = { type: 'tool-call' as const, id, name, arguments: JSON.stringify(args) };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: block.arguments };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
  const { ctx, cleanup, errors } = await hostFixture(t, () => {
    const idx = step++;
    if (idx === 0) return call('plan_next', { after_minutes: 30, at: '', note: '读一篇口述。' });
    if (idx === 1) return call('plan_next', { after_minutes: 0, at: '2026-12-13T08:30:00+08:00', note: '早上好' });
    if (idx === 2) return call('plan_next', { after_minutes: 0, note: '孤立零分钟' });
    if (idx === 3) return call('plan_next', { after_minutes: 10, at: '2026-12-13T08:30:00+08:00', note: '两个有效时间' });
    if (idx === 4) return call('plan_next', { after_minutes: 0, at: null, note: 'null时间' });
    if (idx === 5) return call('plan_next', { after_minutes: 30, note: '读一篇口述。' });
    if (idx === 6) return call('plan_next', { at: '2026-12-13T08:30:00+08:00', note: '早上好' });
    if (idx === 7) return call('plan_next', { after_minutes: -1, at: '2026-12-13T08:30:00+08:00', note: '负数' });
    if (idx === 8) return call('plan_next', { after_minutes: 0, at: 'not-a-time', note: '非法时间' });
    if (idx === 9) return call('plan_next', { after_minutes: 0, at: '', note: '均为空值' });
    return textResponse('好');
  });
  for (const tool of lifeTools({
    planNext: (input, note) => resolveAlarmTime(input, fixedNow, 'Asia/Shanghai', { note, jitter: () => 0 }).toISOString(),
  })) {
    cleanup.push(ctx.tools.register(tool));
  }
  const agent = (await ctx.agents.create({ sessionId: SessionId('alarm-dsh-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '定个闹钟' }] }));
  await agent.whenIdle();

  assert.equal(errors.length, 0);
  const results = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 10);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, false);
  assert.equal(msgText(0), '2026-12-13T00:30:00.000Z');
  assert.equal(results[1]!.data.message.isError, false);
  assert.equal(msgText(1), '2026-12-13T00:30:00.000Z');
  assert.equal(results[2]!.data.message.isError, true);
  assert.match(msgText(2), /正数/);
  assert.equal(results[3]!.data.message.isError, true);
  assert.match(msgText(3), /只给.*保留你原本想设置的时间和 note/);
  assert.equal(results[4]!.data.message.isError, true);
  assert.match(msgText(4), /must be a string/);
  assert.equal(results[5]!.data.message.isError, false);
  assert.equal(msgText(5), '2026-12-13T00:30:00.000Z');
  assert.equal(results[6]!.data.message.isError, false);
  assert.equal(msgText(6), '2026-12-13T00:30:00.000Z');
  assert.equal(results[7]!.data.message.isError, true);
  assert.match(msgText(7), /只给/);
  assert.equal(results[8]!.data.message.isError, true);
  assert.match(msgText(8), /ISO 8601/);
  assert.equal(results[9]!.data.message.isError, true);
});
test('isDaytime follows the configured wake start and evening review time, falling back to 23:30 when review is before noon', () => {
  const shanghai = (hhmm: string) => new Date(`2026-12-13T${hhmm}:00+08:00`);
  assert.equal(isDaytime(shanghai('07:59'), 'Asia/Shanghai'), false);
  assert.equal(isDaytime(shanghai('08:00'), 'Asia/Shanghai'), true);
  assert.equal(isDaytime(shanghai('23:29'), 'Asia/Shanghai'), true);
  assert.equal(isDaytime(shanghai('23:30'), 'Asia/Shanghai'), false);

  const earlyEvening = { review: '22:30', wake: '09:30' };
  assert.equal(isDaytime(shanghai('22:29'), 'Asia/Shanghai', earlyEvening), true);
  assert.equal(isDaytime(shanghai('22:30'), 'Asia/Shanghai', earlyEvening), false);
  assert.equal(isDaytime(shanghai('23:01'), 'Asia/Shanghai', earlyEvening), false);

  const earlyMorning = { review: '23:00', wake: '07:00' };
  assert.equal(isDaytime(shanghai('06:59'), 'Asia/Shanghai', earlyMorning), false);
  assert.equal(isDaytime(shanghai('07:00'), 'Asia/Shanghai', earlyMorning), true);
  assert.equal(isDaytime(shanghai('22:59'), 'Asia/Shanghai', earlyMorning), true);
  assert.equal(isDaytime(shanghai('23:00'), 'Asia/Shanghai', earlyMorning), false);

  const morningReview = { review: '09:30', wake: '09:00' };
  assert.equal(isDaytime(shanghai('15:00'), 'Asia/Shanghai', morningReview), true);
  assert.equal(isDaytime(shanghai('23:29'), 'Asia/Shanghai', morningReview), true);
  assert.equal(isDaytime(shanghai('23:30'), 'Asia/Shanghai', morningReview), false);

  const pastMidnightReview = { review: '00:30', wake: '09:00' };
  assert.equal(isDaytime(shanghai('00:15'), 'Asia/Shanghai', pastMidnightReview), false);
  assert.equal(isDaytime(shanghai('23:30'), 'Asia/Shanghai', pastMidnightReview), false);
});
