import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId, type Session } from '@deepseek-ai/dsh-session';
import { createPartnerContact, directPartnerInput, roomTurnMessage, type PartnerProgress } from '../src/life/partner.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

test('a new message from the partner in any channel clears pending outreach', () => {
  const progress: PartnerProgress = {};
  const contacts = createPartnerContact({ progress, timeZone: 'Asia/Taipei', accounts: () => new Set(['qq:42', 'wechat:friend']) });
  contacts.receive('wechat:friend', '早一点', 1_000);
  contacts.receive('qq:42', '最新一条', 3_000);
  contacts.receive('qq:99', '另一个群成员', 4_000);
  contacts.receive('qq:42', '延迟到达的旧消息', 2_000);
  assert.deepEqual(contacts.latest(7_000), { at: 3_000, text: '最新一条', channel: 'QQ' });
  contacts.sent('微信', '那你晚上想吃什么', 3_500);
  assert.equal(progress.unansweredPings, 1);
  contacts.receive('qq:99', '旁人刚发的消息', 4_000);
  contacts.receive('qq:42', '延迟到达的旧消息', 2_000);
  assert.equal(progress.unansweredPings, 1);
  for (const [i, speakerId] of [undefined, 'wechat:friend', 'qq:42'].entries()) {
    const at = 6_000 + 2_000 * i;
    contacts.sent('QQ', '还在吗', at - 500);
    contacts.receive(speakerId, '我又说了一句', at);
    assert.equal(progress.unansweredPings, 0);
    assert.equal(contacts.latest(at)?.text, '我又说了一句');
    assert.doesNotMatch(contacts.fact('小伙伴', at) ?? '', /还没回|还在吗|第 \d+ 次/);
  }
});

test('wake wording follows elapsed time and the world’s local clock, without repeating outreach', () => {
  const at = (clock: string) => Date.parse(`2026-12-06T${clock}:00+08:00`);
  const contacts = createPartnerContact({ timeZone: 'Asia/Taipei', accounts: () => new Set(['wechat:friend']) });
  contacts.receive('wechat:friend', '**刚进门**。\n这一段别摘。', at('08:00'));
  const wake = (clock: string) => contacts.fact('TA', at(clock));
  assert.equal(wake('08:10'), undefined);
  assert.equal(wake('08:30'), '【TA这边】\n上次在微信收到TA的话是 30 分钟前：「刚进门。」');
  contacts.sent('QQ', '去忙了吗', at('08:30'));
  assert.equal(wake('08:59'), undefined);
  assert.equal(wake('09:00'), '【TA这边】\n上次在微信收到TA的话是 1 小时前；30 分钟前发过一句，还没回。要不再问问？');
  assert.match(wake('09:30')!, /刚才那句也还没回音。TA去干嘛了？要不抬头看一眼？$/);
  contacts.sent('微信', '再说一句', at('09:31'));
  assert.equal(wake('09:32'), undefined);
  assert.match(wake('10:01')!, /TA去干嘛了？/);
  assert.equal(wake('14:00'), '【TA这边】\n离TA上次说话已经过了 6 小时，前面发的话一直空着没回音，屋里静悄悄的。');
  assert.match(wake('20:00')!, /12 小时，前面发的话一直空着没回音/);
  assert.equal(wake('20:01'), '【TA这边】\n距上次收到TA的话过了 12 小时，前面发的话还没回音，屋里挺安静的。');
  contacts.receive('wechat:friend', '晚一点再聊', at('22:00'));
  contacts.sent('QQ', '你忙完了吗', at('22:30'));
  assert.match(wake('23:29')!, /要不再问问？$/);
  assert.match(wake('23:30')!, /屋里挺安静的。$/);
  assert.match(wake('23:29')!, /^【TA这边】\n[^\n]+$/);
  contacts.receive('wechat:friend', '早呀', at('22:00') + 9 * 3_600_000);
  contacts.sent('QQ', '早', at('22:00') + 9.5 * 3_600_000 - 60_000);
  assert.match(contacts.fact('TA', at('22:00') + 10 * 3_600_000 - 1)!, /屋里挺安静的。$/);
  assert.match(contacts.fact('TA', at('22:00') + 10 * 3_600_000)!, /要不再问问？$/);
});

test('the room uses the same wake timing as other channels, and an ordinary reply never starts outreach', () => {
  const progress: PartnerProgress = {};
  const at = Date.parse('2026-12-06T12:00:00+08:00');
  const contacts = createPartnerContact({ progress, timeZone: 'Asia/Taipei', accounts: () => new Set() });
  contacts.receive(undefined, '刚聊完', at);
  contacts.sent('屋子里', '知道了', at + 1_000, false);
  const halfHour = 30 * 60_000;
  assert.equal(contacts.fact('TA', at + halfHour - 1, undefined, true), undefined);
  assert.equal(progress.unansweredPings, 0);
  assert.match(contacts.fact('TA', at + halfHour)!, /刚聊完/);
  contacts.sent('屋子里', '后来呢', at + halfHour);
  assert.equal(contacts.fact('TA', at + 2 * halfHour - 1), undefined);
  assert.match(contacts.fact('TA', at + 2 * halfHour)!, /上次在屋子里收到TA的话是 1 小时前；30 分钟前发过一句，还没回。要不再问问？/);
});

test('trusted bridge and DSH input count as partner messages, while life wake text does not', () => {
  assert.equal(directPartnerInput({ kind: 'user' }), true);
  assert.equal(directPartnerInput({ kind: 'user', bridgeInput: true }), true);
  assert.equal(directPartnerInput({ kind: 'user', identity: { channel: 'qq' } }), false);
  assert.equal(directPartnerInput({ kind: 'dsh-world-life' }), false);
});

test('the home only observes final direct replies and unprompted alarm speech', async t => {
  const replies: ReturnType<typeof roomTurnMessage>[] = [];
  const { ctx } = await hostFixture(t, () => textResponse('知道了'));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } });
  ctx.on('session/event', (session: Session, event) => {
    if (session.id === agent.id && event.type === 'turn/end') replies.push(roomTurnMessage(session));
  });
  const content = [{ type: 'text' as const, text: '这是一条消息' }];
  agent.followup(createUserMessage({ source: { kind: 'user', identity: { channel: 'wechat' } }, content }));
  await agent.whenIdle();
  agent.followup(createUserMessage({ source: { kind: 'user', bridgeInput: true }, content }));
  await agent.whenIdle();
  agent.followup(createUserMessage({ source: { kind: 'dsh-world-life', alarmWake: true }, content }));
  await agent.whenIdle();
  agent.followup(createUserMessage({ source: { kind: 'user' }, content }));
  await agent.whenIdle();
  assert.deepEqual(replies, [undefined, { text: '知道了', proactive: false }, { text: '知道了', proactive: true }, { text: '知道了', proactive: false }]);
});

test('only a confirmed WeChat receipt counts as outreach', () => {
  const progress: PartnerProgress = {};
  const contacts = createPartnerContact({ progress, timeZone: 'UTC', accounts: () => new Set() });
  contacts.receive(undefined, '你好', 1_000);
  contacts.queuedWechat('one', '第一条', 2_000);
  contacts.wechatReceipt('unrelated', 'sent', 2_500);
  assert.equal(progress.unansweredPings, 0);
  contacts.wechatReceipt('one', 'uncertain', 2_500);
  assert.equal(progress.unansweredPings, 0);
  contacts.queuedWechat('two', '第二条', 3_000);
  contacts.wechatReceipt('two', 'sent', 4_000);
  contacts.wechatReceipt('two', 'sent', 4_200);
  assert.equal(progress.unansweredPings, 1);
  assert.equal(contacts.fact('小伙伴', 4_500), undefined);
  assert.match(contacts.fact('小伙伴', 4_000 + 30 * 60_000)!, /前面发的话还没回音/);
  contacts.queuedWechat('three', '已经有新回话了', 4_600);
  contacts.receive(undefined, '回来了', 4_700);
  contacts.wechatReceipt('three', 'sent', 4_800);
  assert.equal(progress.unansweredPings, 0);
  assert.equal(contacts.fact('小伙伴', 4_900), undefined);
});

test('the wake fact uses genuine, recent room gestures and leaving invalidates an older gesture', () => {
  const contacts = createPartnerContact({ timeZone: 'Asia/Taipei', accounts: () => new Set() });
  assert.equal(contacts.roomActive(1_000), false);
  contacts.roomActivity('room', 1, true, 2_000);
  assert.equal(contacts.roomActive(2_000), true);
  assert.equal(contacts.fact('小伙伴', 2_000, undefined, contacts.roomActive(2_000)), '【小伙伴这边】\n小伙伴刚才在小屋里有过操作。');
  contacts.roomActivity('room', 3, false, 3_000);
  contacts.roomActivity('room', 2, true, 4_000);
  assert.equal(contacts.roomActive(4_000), false);
  contacts.roomActivity('room', 4, true, 5_000);
  assert.equal(contacts.roomActive(5_000), true);
  assert.equal(contacts.roomActive(125_000), false);
});

test('partner contact survives reopening, while corrupt input reports a fault', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-partner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'partner.json'), faults: unknown[] = [];
  const progress: PartnerProgress = {};
  const deps = { accounts: () => new Set<string>(), timeZone: 'UTC', legacyFile: file, progress, fault: (error: unknown) => faults.push(error) };
  writeFileSync(file, 'null');
  const contacts = createPartnerContact(deps);
  assert.equal(contacts.latest(3_000), undefined);
  assert.equal(faults.length, 1);
  contacts.receive(undefined, '我来啦', 1_000);
  contacts.sent('QQ', '回来了', 2_000);
  const restored = createPartnerContact({ ...deps, progress: JSON.parse(JSON.stringify(progress)) as PartnerProgress });
  assert.match(restored.fact('小伙伴', 2_000 + 30 * 60_000)!, /前面发的话还没回音/);
  assert.deepEqual(restored.latest(3_000), { at: 1_000, text: '我来啦', channel: '屋子里' });
});

test('group chatter labels its source without clearing unanswered outreach, while @ mentions and private chats do (#116)', () => {
  const progress: PartnerProgress = {};
  const changedCalls: boolean[] = [];
  const t0 = Date.parse('2026-12-08T10:00:00+08:00');
  const contacts = createPartnerContact({
    progress,
    timeZone: 'Asia/Taipei',
    accounts: () => new Set(['qq:42']),
    changed: (received = false) => changedCalls.push(received),
  });
  contacts.receive('qq:42', '早安', t0, { kind: 'private', label: 'QQ私聊', direct: true });
  contacts.sent('QQ', '在忙吗', t0 + 10_000);
  assert.equal(progress.unansweredPings, 1);

  // 群里闲聊（没有叫她）：显示具体群名，但不清零未回计数，也不丢掉待回提醒
  contacts.receive('qq:42', '不如换模型', t0 + 20_000, { kind: 'group', label: 'QQ群「欧拉鲸喵」', direct: false });
  assert.equal(progress.unansweredPings, 1);
  assert.equal(changedCalls.at(-1), false);
  const wakeAfterGroup = contacts.fact('小伙伴', t0 + 40 * 60_000);
  assert.match(wakeAfterGroup!, /在QQ群「欧拉鲸喵」收到小伙伴的话/);
  assert.match(wakeAfterGroup!, /还没回/);

  // 群里 @ 她：算回信并清零未回计数
  contacts.receive('qq:42', '刚才说错了', t0 + 45 * 60_000, { kind: 'group', label: 'QQ群「欧拉鲸喵」', direct: true });
  assert.equal(progress.unansweredPings, 0);
  assert.equal(changedCalls.at(-1), true);
  assert.match(contacts.fact('小伙伴', t0 + 80 * 60_000)!, /^【小伙伴这边】\n上次在QQ群「欧拉鲸喵」收到小伙伴的话/);
});
