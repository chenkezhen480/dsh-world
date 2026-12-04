import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId, type Session } from '@deepseek-ai/dsh-session';
import { createPartnerContact, directPartnerInput, roomTurnMessage, type PartnerProgress } from '../src/life/partner.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

test('the newest partner input across channels resets both counts and updates the last speaker', () => {
  const progress: PartnerProgress = {};
  const contacts = createPartnerContact({ progress, accounts: () => new Set(['qq:42', 'wechat:friend']) });
  contacts.receive('wechat:friend', '早一点', 1_000);
  contacts.receive('qq:42', '最新一条', 3_000);
  contacts.receive('qq:99', '另一个群成员', 4_000);
  contacts.receive('qq:42', '延迟到达的旧消息', 2_000);
  assert.deepEqual(contacts.latest(7_000), { at: 3_000, text: '最新一条', channel: 'QQ' });
  contacts.sent('微信', '那你晚上想吃什么', 3_500);
  contacts.checked();
  assert.equal(progress.unansweredPings, 1);
  assert.equal(progress.silentChecks, 1);
  assert.match(contacts.fact('小伙伴', 6_000, undefined, false, true) ?? '', /最后一句是我在微信发的「那你晚上想吃什么」。这期间我发过 1 次消息，还没等到回信。这是第 2 次回来看/);
  contacts.receive(undefined, '我在 DSH 又聊了一句', 6_000);
  assert.match(contacts.fact('小伙伴', 7_000) ?? '', /最后一句是小伙伴在屋子里说的「我在 DSH 又聊了一句」/);
  assert.equal(progress.unansweredPings, 0);
  assert.equal(progress.silentChecks, 0);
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
  const contacts = createPartnerContact({ progress, accounts: () => new Set() });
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
  assert.match(contacts.fact('小伙伴', 4_500) ?? '', /我在微信发的「第二条」/);
  contacts.queuedWechat('three', '已经有新回话了', 4_600);
  contacts.receive(undefined, '回来了', 4_700);
  contacts.wechatReceipt('three', 'sent', 4_800);
  assert.equal(progress.unansweredPings, 0);
  assert.match(contacts.fact('小伙伴', 4_900) ?? '', /最后一句是小伙伴在屋子里说的「回来了」/);
});

test('the wake fact uses genuine, recent room gestures and leaving invalidates an older gesture', () => {
  const contacts = createPartnerContact({ accounts: () => new Set() });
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
  const deps = { accounts: () => new Set<string>(), legacyFile: file, progress, fault: (error: unknown) => faults.push(error) };
  writeFileSync(file, 'null');
  const contacts = createPartnerContact(deps);
  assert.equal(contacts.latest(3_000), undefined);
  assert.equal(faults.length, 1);
  contacts.receive(undefined, '我来啦', 1_000);
  contacts.sent('QQ', '回来了', 2_000);
  const restored = createPartnerContact({ ...deps, progress: JSON.parse(JSON.stringify(progress)) as PartnerProgress });
  assert.match(restored.fact('小伙伴', 3_000)!, /发过 1 次消息，还没等到回信/);
  assert.deepEqual(restored.latest(3_000), { at: 1_000, text: '我来啦', channel: '屋子里' });
});
