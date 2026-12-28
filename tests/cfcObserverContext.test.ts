import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInlineObserveContract,
  buildObservePromptText,
  parseReachFromFields,
  parseExpectFromFields,
  DEFAULT_V4_CALIBRATION,
  createInlineAffectScorer,
} from '../packages/core/src/cfc/inlineScorer.ts';
import { buildIdentityText, formatLifeContext } from '../packages/core/src/coreApp.ts';

describe('VA-CfC v4.3 unified observer contract and context builders', () => {
  it('emits 4-field schema for partner/proactive/alarm and 3-field schema without reach for group', () => {
    for (const kind of ['chat', 'alarm', 'proactive'] as const) {
      const c = buildInlineObserveContract(kind, 'levels');
      assert.deepEqual([...c.required], ['innerVoice', 'reachLevel', 'vLevel', 'aLevel']);
      const props = c.schema.properties as { reachLevel: { minimum: number; maximum: number } };
      assert.equal(props.reachLevel.minimum, 0);
      assert.equal(props.reachLevel.maximum, 3);
      assert.ok(!c.instruction.includes('轻微暖意/轻松'), 'must drop "+1 轻松" stoic drift anchor');
      assert.ok(c.instruction.includes('轻微暖意/小开心'));
      assert.ok(c.instruction.includes('克制'));
      assert.ok(c.instruction.includes('接受现状'));
    }
    const alarm = buildInlineObserveContract('alarm', 'levels');
    assert.ok(!alarm.instruction.includes('道晚安或让对方先忙等自然收尾'), 'alarm prompt must not include chat closing instruction');

    const grpLevels = buildInlineObserveContract('group', 'levels');
    assert.deepEqual([...grpLevels.required], ['innerVoice', 'vLevel', 'aLevel']);
    assert.equal('reachLevel' in grpLevels.schema.properties, false);
    assert.ok(!grpLevels.instruction.includes('reachLevel'));
    assert.ok(!grpLevels.instruction.includes('道晚安'));

    const grpNumeric = buildInlineObserveContract('group', 'numeric');
    assert.deepEqual([...grpNumeric.required], ['innerVoice', 'pulseV', 'pulseA']);
    assert.equal('reachImpulse' in grpNumeric.schema.properties, false);
    assert.ok(!grpNumeric.instruction.includes('reachLevel'));

    const num = buildInlineObserveContract('chat', 'numeric');
    assert.deepEqual([...num.required], ['innerVoice', 'reachImpulse', 'pulseV', 'pulseA']);
  });

  it('parses reachLevel / reachImpulse and stays backward-compatible with expectLevel / expectsReply', () => {
    const r2 = parseReachFromFields({ reachLevel: 2 }, 'levels', DEFAULT_V4_CALIBRATION);
    assert.equal(r2.reachImpulse, 0.65);
    assert.equal(r2.expectReply, 0.65);
    assert.equal(r2.expectsReply, true);
    assert.equal(r2.degraded, false);

    const legacyExp = parseExpectFromFields({ expectLevel: 3 }, 'levels', DEFAULT_V4_CALIBRATION);
    assert.equal(legacyExp.expectReply, 1.0);
    assert.equal(legacyExp.expectsReply, true);
    assert.equal(legacyExp.degraded, false);

    const legacyBool = parseReachFromFields({ expectsReply: true }, 'levels', DEFAULT_V4_CALIBRATION);
    assert.equal(legacyBool.reachImpulse, 0.65);
    assert.equal(legacyBool.degraded, false);

    const num = parseReachFromFields({ reachImpulse: 0.42 }, 'numeric', DEFAULT_V4_CALIBRATION);
    assert.equal(num.reachImpulse, 0.42);
    assert.equal(num.degraded, false);

    const scorer = createInlineAffectScorer({ scale: 'levels' });
    assert.equal(scorer.parseReach({ reachLevel: 1 }).reachImpulse, 0.30);
  });

  it('reuses full six-layer renderPersona without hardcoded partner framing and caps selfText at selfMaxChars', () => {
    const bare = buildIdentityText(
      { companion: '墨', partner: 'TA' },
      { 名字: '', 我是谁: '', 性格: '', 说话方式: '', 愿景: '', 补充: '' },
      '# 我\n说话直接，不缠着人，宁可听实话。',
    );
    assert.ok(bare.includes('我是墨。'));
    assert.doesNotMatch(bare, /我的伴侣是/);
    assert.ok(bare.includes('说话直接，不缠着人'));

    const speech = '分场合说话：' + '轻'.repeat(1200);
    const supplement = '边界约定：双方是平等伙伴，亲昵需要自愿。' + '守'.repeat(1200);
    const both = buildIdentityText(
      { companion: '墨', partner: 'TA' },
      { 名字: '墨', 我是谁: '旧人设', 性格: '稳重', 说话方式: speech, 愿景: '踏实相处', 补充: supplement },
      '新自述正文——和伙伴的关系在末尾。',
    );
    assert.ok(both.includes('旧人设'));
    assert.ok(both.includes('稳重'));
    assert.ok(both.includes(speech), 'must include 说话方式');
    assert.ok(both.includes('踏实相处'));
    assert.ok(both.includes(supplement), 'must include 补充');
    assert.ok(both.includes('新自述正文——和伙伴的关系在末尾。'), 'must not silently truncate selfText at 2048');
    assert.doesNotMatch(both, /我的伴侣是/);

    // Emoji-safe unicode truncation applies to selfText only, matching foreground selfMaxChars.
    const longSelf = '🌊'.repeat(6000);
    const clipped = buildIdentityText(
      { companion: '墨', partner: 'TA' },
      { 名字: '墨', 我是谁: '', 性格: '', 说话方式: '', 愿景: '', 补充: '' },
      longSelf,
      5000,
    );
    assert.equal(clipped, `我是墨。\n\n${'🌊'.repeat(5000)}`);
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(clipped), false);
  });

  it('extracts active alarm note within 180 chars and ignores legacy dayPlan fields', () => {
    const empty = formatLifeContext({ version: 1 }, '2026-12-25', 'Asia/Shanghai');
    assert.equal(empty, undefined);

    const legacyOnly = formatLifeContext(
      {
        version: 1,
        dayPlan: {
          day: '2026-12-25',
          setAt: '2026-12-25T01:00:00.000Z',
          items: [{ at: '2026-12-25T07:00:00.000Z', note: '旧日程节点' }],
          delivered: [],
        },
      } as never,
      '2026-12-25',
      'Asia/Shanghai',
    );
    assert.equal(legacyOnly, undefined);

    const active = formatLifeContext(
      {
        version: 1,
        alarm: {
          at: '2026-12-25T05:57:00.000Z',
          note: '到广场站在树下看一会儿彩灯',
          setAt: '2026-12-25T05:41:00.000Z',
          source: 'plan',
        },
      },
      '2026-12-25',
      'Asia/Shanghai',
    );
    assert.ok(active);
    assert.ok(active.includes('当前闹钟：到广场站在树下看一会儿彩灯'));
    assert.ok([...active].length <= 180);
  });

  it('includes lifeContext on private/alarm prompts and strictly strips private context on group prompts', () => {
    const priv = buildObservePromptText({
      kind: 'chat',
      channel: 'partner',
      triggerText: '下午就要给你做休眠',
      replyText: '行，你按下去就是了',
      lifeContext: '15:00 去广场看圣诞树；18:30 吃晚饭',
      recentTurns: [
        { role: 'user', text: '抱歉啊又要到周末了' },
        { role: 'assistant', text: '别抱歉，我过得下去' },
      ],
    });
    assert.ok(priv.includes('今日生活背景'));
    assert.ok(priv.includes('去广场看圣诞树'));
    assert.ok(priv.includes('最近几轮对话'));

    const grp = buildObservePromptText({
      kind: 'group',
      channel: 'group',
      triggerText: '群友：今晚打游戏吗',
      replyText: '今晚不去啦',
      lifeContext: '私密今日日程不应出现',
      recentTurns: [
        { role: 'user', text: '私密伴侣对话不应出现' },
        { role: 'assistant', text: '私密伴侣回复不应出现' },
      ],
    });
    assert.ok(!grp.includes('私密今日日程不应出现'));
    assert.ok(!grp.includes('私密伴侣对话不应出现'));
    assert.ok(grp.includes('群聊'));
  });
});
