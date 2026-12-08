import assert from 'node:assert/strict';
import test from 'node:test';
import { alarmSignature, formatStateBlock, reflectionText, summarizeToolArgs } from '../src/life/reflection.ts';

test('reflectionText omits stateBlock in blind mode and includes objective state facts in state mode', () => {
  const alarm = { at: '2026-10-23T12:00:00.000Z', setAt: '2026-10-23T03:00:00.000Z', note: '看下群里', source: 'plan' as const };
  const input = {
    alarm,
    alarmChangedExternally: false,
    timeZone: 'Asia/Seoul',
    tools: [
      { callId: 'c1', name: 'memory_find', argsSummary: '{"query":"山羊"}', status: 'ok' as const },
      { callId: 'c2', name: 'plan_next', argsSummary: '{"after_minutes":30}', status: 'error' as const, detail: '闹钟至少要定在 1 分钟之后' },
      { callId: 'c3', name: 'note_add', argsSummary: '{}', status: 'pending' as const },
    ],
  };

  const blind = reflectionText('blind', input);
  assert.match(blind, /^\*\*收尾前的念头\*\*\n刚才说的和实际上发生的是一回事吗？/);
  assert.doesNotMatch(blind, /\[客观状态\]|当前闹钟|本轮实际调用工具|memory_find/);
  assert.match(blind, /没什么就到这里，不用再开口。$/);

  const stated = reflectionText('state', input);
  assert.match(stated, /^\*\*收尾前的念头\*\*\n\[客观状态\]\n/);
  assert.match(stated, /当前闹钟：plan，2026-10-23T21:00:00\+09:00，念头「看下群里」，落盘正常/);
  assert.match(stated, /- memory_find\(\{"query":"山羊"\}\) -> 成功/);
  assert.match(stated, /- plan_next\(\{"after_minutes":30\}\) -> 失败: 闹钟至少要定在 1 分钟之后/);
  assert.match(stated, /- note_add\(\{\}\) -> 执行中/);
  assert.match(stated, /没什么就到这里，不用再开口。$/);
});

test('formatStateBlock reports no tools, external alarm update, and alarm fault accurately', () => {
  const block = formatStateBlock({
    alarm: undefined,
    alarmChangedExternally: true,
    alarmFault: '闹钟没能保存：disk full',
    timeZone: 'Asia/Seoul',
    tools: [],
  });
  assert.match(block, /当前闹钟：无（注意：本轮期间已有其他会话或调度更新过闹钟；落盘异常：闹钟没能保存：disk full）/);
  assert.match(block, /本轮实际调用工具：本轮未调用任何工具/);

  const quietBlock = formatStateBlock({
    alarm: undefined,
    alarmChangedExternally: false,
    timeZone: 'Asia/Seoul',
    tools: [],
  });
  assert.equal(quietBlock, '[客观状态]\n当前闹钟：无\n本轮实际调用工具：本轮未调用任何工具');
});

test('summarizeToolArgs handles whitespace-only input and formatStateBlock ignores whitespace-only error detail', async t => {
  await t.test('summarizeToolArgs compacts long strings and maps empty/whitespace to {}', () => {
    const long = JSON.stringify({ text: 'a'.repeat(200) });
    assert.ok(summarizeToolArgs(long).length <= 81);
    assert.equal(summarizeToolArgs(''), '{}');
    assert.equal(summarizeToolArgs('   \n\t  '), '{}');
    assert.notEqual(
      alarmSignature({ at: '2026-10-23T12:00:00.000Z', setAt: '2026-10-23T03:00:00.000Z', note: 'a', source: 'plan' }),
      alarmSignature({ at: '2026-10-23T12:30:00.000Z', setAt: '2026-10-23T03:01:00.000Z', note: 'a', source: 'plan' }),
    );
    assert.equal(alarmSignature(undefined), 'none');
  });

  await t.test('formatStateBlock ignores whitespace-only error detail', () => {
    const block = formatStateBlock({
      alarm: undefined,
      alarmChangedExternally: false,
      timeZone: 'Asia/Seoul',
      tools: [
        { callId: 'c1', name: 'plan_next', argsSummary: '{}', status: 'error', detail: '   \n\t  ' },
      ],
    });
    assert.match(block, /- plan_next\(\{\}\) -> 失败$/m);
    assert.doesNotMatch(block, /-> 失败:/);
  });
});
