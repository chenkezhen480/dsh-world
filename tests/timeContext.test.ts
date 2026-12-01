import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createWorldRuntime } from '../src/runtime.ts';
import { createArchiveStore } from '../src/store.ts';
import { formatTimeContext } from '../src/timeContext.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

test('request time is exactly two lines in the configured zone', () => {
  assert.equal(formatTimeContext(new Date('2026-10-23T12:30:00Z'), 'Asia/Seoul'), '当前时间：2026-10-23T21:30:00+09:00\n时区：Asia/Seoul');
});
test('UTC, fractional offsets and daylight saving follow the named zone', () => {
  for (const [input, zone, expected] of [
    ['2026-10-23T12:30:00Z', 'UTC', '2026-10-23T12:30:00+00:00'],
    ['2026-10-23T12:30:00Z', 'Asia/Kathmandu', '2026-10-23T18:15:00+05:45'],
    ['2026-01-23T12:30:00Z', 'America/New_York', '2026-01-23T07:30:00-05:00'],
    ['2026-07-23T12:30:00Z', 'America/New_York', '2026-07-23T08:30:00-04:00'],
  ]) assert.equal(formatTimeContext(new Date(input), zone), `当前时间：${expected}\n时区：${zone}`);
});

test('the sampled time is rewritten in place for world requests, with the local weekday and holidays', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('好'); });
  const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'America/Los_Angeles' };
  const sample = (stamp: string, zone = 'Asia/Taipei') => `Time sampled while preparing turn 1, step 1: ${stamp}[${zone}]\nBrowser time zone for this request: ${zone}. Interpret otherwise-unqualified dates and times in this zone.\nElapsed since the preceding model-visible message: 42s.`;
  let text = sample('2026-11-30T23:11:51+08:00');
  const hostTime = () => ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    if (decision.kind === 'reject') return decision;
    const source = { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text }] } as const;
    return { ...decision, messages: [...decision.messages, createUserMessage({ source: source as never, content: [{ type: 'text', text }] })] };
  }, { prepend: true });
  const removeHostTime = hostTime();
  const store = createArchiveStore({ ...config, root });
  const workspace = new Set<string>();
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '她', partner: '伙伴' } }, isHome: () => false, inWorkspace: id => workspace.has(id),
  });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));

  async function ask(id: string, inside = true) {
    const sessionId = SessionId(id);
    const agent = ctx.agents.get(sessionId) ?? (await ctx.agents.create({ sessionId, meta: { agentPreset: config.agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
    if (inside) workspace.add(agent.id);
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }));
    await agent.whenIdle();
    return requests.at(-1)!.messages.at(-1)!;
  }
  const ordinary = await ask('ordinary');
  const expected = '现在是 2026-11-30 23:11:51。我的时间没有限制，不用着急做什么。今天是星期一。';
  assert.deepEqual(ordinary.content, [{ type: 'text', text: expected }]);
  assert.deepEqual(ordinary.source, { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text: expected }] });

  removeHostTime();
  hostTime(); // A later preset can load the host clock after the world runtime.
  text = sample('2027-01-01T00:03:05+08:00');
  const holiday = await ask('ordinary');
  assert.match(JSON.stringify(holiday.content), /现在是 2027-01-01 00:03:05。我的时间没有限制，不用着急做什么。今天是星期五。今天还是个特殊的日子，是.*。/);
  text = sample('2026-01-05T12:00:00+08:00', 'Asia/Shanghai');
  assert.deepEqual((await ask('ordinary')).content, [{ type: 'text', text: '现在是 2026-01-05 12:00:00。我的时间没有限制，不用着急做什么。今天是星期一。' }]);
  text = sample('2026-03-03T12:00:00+08:00', 'Asia/Shanghai');
  assert.match(JSON.stringify((await ask('ordinary')).content), /今天还是个特殊的日子，是元宵节。/);
  assert.deepEqual((await ask('outside', false)).content, [{ type: 'text', text }]);
  await world.stop();
  assert.deepEqual((await ask('ordinary')).content, [{ type: 'text', text }]);
});
