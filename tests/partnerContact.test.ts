import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId, type Session } from '@deepseek-ai/dsh-session';
import { createPartnerContact, directPartnerInput, roomTurnMessage, type PartnerMessageInput, type PartnerProgress } from 'dsh-world-core/internal/life/partner';
import { hostFixture, textResponse } from './hostFixture.ts';
import { WORLD_CHANNEL_REGISTRY } from '../src/channels.ts';

const privateChat = (speakerId: string): PartnerMessageInput => ({ speakerId, conversationType: 'private' });

test('a new message from the partner in any channel clears pending outreach', () => {
  const progress: PartnerProgress = {};
  const contacts = createPartnerContact({ progress, timeZone: 'Asia/Taipei', accounts: () => new Set(['qq:42', 'wechat:friend']), channels: WORLD_CHANNEL_REGISTRY });
  contacts.receive(privateChat('wechat:friend'), '早一点', 1_000);
  contacts.receive(privateChat('qq:42'), '最新一条', 3_000);
  contacts.receive(privateChat('qq:99'), '另一个群成员', 4_000);
  contacts.receive(privateChat('qq:42'), '延迟到达的旧消息', 2_000);
  assert.deepEqual(contacts.latest(7_000), { at: 3_000, text: '最新一条', channel: 'QQ' });
  contacts.sent('微信', '那你晚上想吃什么', 3_500);
  assert.equal(progress.unansweredPings, 1);
  contacts.receive(privateChat('qq:99'), '旁人刚发的消息', 4_000);
  contacts.receive(privateChat('qq:42'), '延迟到达的旧消息', 2_000);
  assert.equal(progress.unansweredPings, 1);
  for (const [i, speakerId] of [undefined, privateChat('wechat:friend'), privateChat('qq:42')].entries()) {
    const at = 6_000 + 2_000 * i;
    contacts.sent('QQ', '还在吗', at - 500);
    contacts.receive(speakerId, '我又说了一句', at);
    assert.equal(progress.unansweredPings, 0);
    assert.equal(contacts.latest(at)?.text, '我又说了一句');
    assert.doesNotMatch(contacts.fact('小伙伴', at) ?? '', /还没回|还在吗|第 \d+ 次/);
  }
});

test('only a private chat with the partner updates the contact state; a group never does, even when it calls her', () => {
  const progress: PartnerProgress = {};
  const contacts = createPartnerContact({ progress, timeZone: 'UTC', accounts: () => new Set(['wechat:friend', 'qq:42']), channels: WORLD_CHANNEL_REGISTRY });
  contacts.receive(privateChat('wechat:friend'), '私聊一句', 1_000);
  contacts.sent('微信', '回你', 1_500);
  assert.equal(progress.unansweredPings, 1);

  const groupLines = [
    { speakerId: 'wechat:friend', conversationType: 'group' as const },
    { speakerId: 'qq:42', conversationType: 'group' as const, mentionIds: ['qq:bot'] },
  ];
  for (const identity of groupLines) contacts.receive(identity, '群里说的', 3_000);
  assert.deepEqual(contacts.latest(7_000), { at: 1_000, text: '私聊一句', channel: '微信' });
  assert.equal(progress.unansweredPings, 1, 'a group line never answers her outreach');

  contacts.receive(privateChat('wechat:friend'), '私聊回了', 4_000);
  assert.equal(progress.unansweredPings, 0);
  contacts.receive(privateChat('wechat:stranger'), '陌生人的私聊', 5_000);
  assert.deepEqual(contacts.latest(7_000), { at: 4_000, text: '私聊回了', channel: '微信' });
});

test('old contact state is cleaned once: only native input stays, and a clean state is never cleared again', t => {
  const progress: PartnerProgress = {
    unansweredPings: 2,
    partnerContact: {
      incoming: { dsh: { at: 1_000, text: '屋里说的' }, 'wechat:friend': { at: 3_000, text: '群里被当成私聊的一句' } },
      outgoing: { at: 2_000, text: '我发的一句', channel: '微信' },
    },
  };
  const writes: boolean[] = [];
  const noteChanged = (received?: boolean) => { writes.push(received === true); };
  const accounts = () => new Set(['wechat:friend']);
  const contacts = createPartnerContact({ progress, timeZone: 'UTC', accounts, changed: noteChanged, channels: WORLD_CHANNEL_REGISTRY });
  assert.deepEqual(progress.partnerContact, {
    incoming: { dsh: { at: 1_000, text: '屋里说的' } }, outgoing: { at: 2_000, text: '我发的一句', channel: '微信' }, version: 2,
  }, 'the untrusted external line is dropped, DSH and her own words stay');
  assert.deepEqual(writes, [false], 'the cleanup reaches life.json once');
  assert.equal(progress.unansweredPings, 2, 'an unknown history never invents a new count');
  assert.deepEqual(contacts.latest(7_000, { at: 5_000, text: '归档里的私聊', channel: '微信' }), { at: 5_000, text: '归档里的私聊', channel: '微信' }, 'a trusted private line comes back from the archive');

  contacts.receive(privateChat('wechat:friend'), '真私聊', 4_000);
  assert.deepEqual(contacts.latest(7_000), { at: 4_000, text: '真私聊', channel: '微信' });
  assert.deepEqual(writes, [false, true], 'a real private line still updates as usual');

  const reopened = createPartnerContact({ progress: JSON.parse(JSON.stringify(progress)) as PartnerProgress, timeZone: 'UTC', accounts, changed: noteChanged, channels: WORLD_CHANNEL_REGISTRY });
  assert.equal(writes.length, 2, 'a clean state is left alone on every later start');
  assert.deepEqual(reopened.latest(7_000), { at: 4_000, text: '真私聊', channel: '微信' });
});

test('timing decisions start from the archived private line, so migration never leaves her judging by an older word', () => {
  const progress: PartnerProgress = {
    unansweredPings: 2,
    partnerContact: { incoming: { dsh: { at: 1_000, text: '屋里说的' }, 'wechat:friend': { at: 9_000, text: '群里被当成私聊的一句' } } },
  };
  let reads = 0;
  const archived = () => { reads += 1; return { at: 5_000, text: '归档里的私聊', channel: '微信' as const }; };
  const contacts = createPartnerContact({ progress, timeZone: 'UTC', accounts: () => new Set(['wechat:friend']), archived, channels: WORLD_CHANNEL_REGISTRY });
  assert.deepEqual(progress.partnerContact, { incoming: { dsh: { at: 1_000, text: '屋里说的' } }, version: 2 });
  assert.deepEqual(contacts.latest(9_000), { at: 5_000, text: '归档里的私聊', channel: '微信' }, 'what the alarm sees is what the rest of her reads');
  assert.equal(reads, 1, 'the archive is read once for this account set, not on every decision');
  assert.equal(progress.unansweredPings, 2, 'an unknown history never invents a count');

  contacts.receive(privateChat('wechat:friend'), '晚到的旧话', 4_000);
  assert.equal(progress.unansweredPings, 2, 'a delayed line older than the archived one answers nothing');
  assert.deepEqual(contacts.latest(9_000), { at: 5_000, text: '归档里的私聊', channel: '微信' });
  assert.deepEqual(contacts.latest(4_500), { at: 4_000, text: '晚到的旧话', channel: '微信' }, 'the time bound still holds');

  contacts.queueOutgoing('wechat', 'late', '我早就想说的', 4_500);
  contacts.outgoingReceipt('late', 'sent', 4_600);
  assert.equal(progress.unansweredPings, 2, 'a receipt that began before the archived line is a reply, not new outreach');
  contacts.sent('微信', '新的一句话', 6_000);
  assert.equal(progress.unansweredPings, 3, 'a genuinely newer send still counts');

  contacts.receive(privateChat('wechat:friend'), '真的回了', 7_000);
  assert.equal(progress.unansweredPings, 0);
  assert.deepEqual(contacts.latest(9_000), { at: 7_000, text: '真的回了', channel: '微信' }, 'a live private line still wins');
  assert.equal(reads, 1, 'a whole conversation never asks the archive again');
});

test('the archive floor is reread when the partner accounts change, so an unbound account stops counting', () => {
  let accounts = new Set(['wechat:friend']);
  const asked: string[][] = [];
  const archived = () => {
    asked.push([...accounts].sort());
    return accounts.has('wechat:friend') ? { at: 5_000, text: '他的私聊', channel: '微信' as const } : undefined;
  };
  const progress: PartnerProgress = { partnerContact: { incoming: { dsh: { at: 1_000, text: '屋里说的' } }, version: 2 } };
  const contacts = createPartnerContact({ progress, timeZone: 'UTC', accounts: () => accounts, archived });
  assert.deepEqual(contacts.latest(9_000), { at: 5_000, text: '他的私聊', channel: '微信' });
  assert.equal(asked.length, 1);

  accounts = new Set(['wechat:friend']);
  assert.deepEqual(contacts.latest(9_000), { at: 5_000, text: '他的私聊', channel: '微信' });
  assert.equal(asked.length, 1, 'the same accounts are never asked twice');

  accounts = new Set(['wechat:someone']);
  assert.deepEqual(contacts.latest(9_000), { at: 1_000, text: '屋里说的', channel: '屋子里' }, 'the old account’s line stops being her last contact');
  assert.equal(asked.length, 2);
  accounts = new Set(['wechat:someone', 'qq:7']);
  assert.equal(contacts.latest(9_000)?.at, 1_000);
  assert.equal(asked.length, 3, 'adding an account rereads too');
});

test('an unreadable archive is a fault, never a reason the line fails to start', () => {
  const faults: unknown[] = [];
  const progress: PartnerProgress = {};
  const contacts = createPartnerContact({
    progress, timeZone: 'UTC', accounts: () => new Set(['wechat:friend']), channels: WORLD_CHANNEL_REGISTRY,
    archived: () => { throw new Error('归档读不了'); }, fault: error => faults.push(error),
  });
  assert.equal(contacts.latest(500), undefined);
  assert.equal(faults.length, 1, 'the first read reports the fault once');
  contacts.receive(privateChat('wechat:friend'), '照常', 1_000);
  assert.deepEqual(contacts.latest(2_000), { at: 1_000, text: '照常', channel: '微信' });
  assert.equal(faults.length, 1, 'and the same account set is not asked again');
});

test('lines that land on the same millisecond keep both speakers, and a replace never moves whose word wins', () => {
  const progress: PartnerProgress = {};
  const contacts = createPartnerContact({ progress, timeZone: 'UTC', accounts: () => new Set(['wechat:friend', 'qq:42']), channels: WORLD_CHANNEL_REGISTRY });
  const keys = () => Object.keys(progress.partnerContact!.incoming);
  contacts.receive(privateChat('wechat:friend'), '微信这句', 1_000);
  contacts.receive(privateChat('qq:42'), 'QQ 这句', 1_000);
  assert.deepEqual(keys(), ['wechat:friend', 'qq:42'], 'a tie keeps every speaker, in the order they first wrote');
  assert.deepEqual(contacts.latest(2_000), { at: 1_000, text: 'QQ 这句', channel: 'QQ' });

  contacts.receive(privateChat('wechat:friend'), '微信又一句', 1_000);
  assert.deepEqual(keys(), ['wechat:friend', 'qq:42'], 'an update stays where it was instead of jumping the queue');
  assert.deepEqual(contacts.latest(2_000), { at: 1_000, text: 'QQ 这句', channel: 'QQ' }, 'so the tie still follows arrival order, not the last write');

  contacts.receive(privateChat('qq:42'), 'QQ 更晚', 1_001);
  assert.equal(contacts.latest(2_000)?.text, 'QQ 更晚', 'a later word still wins outright');
});

test('a legacy partner.json is cleaned the same way', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-partner-legacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'partner.json');
  writeFileSync(file, JSON.stringify({ incoming: { dsh: { at: 1_000, text: '屋里说的' }, 'qq:42': { at: 2_000, text: '群里说的' } } }));
  const progress: PartnerProgress = {};
  createPartnerContact({ progress, timeZone: 'UTC', accounts: () => new Set(['qq:42']), legacyFile: file });
  assert.deepEqual(progress.partnerContact, { incoming: { dsh: { at: 1_000, text: '屋里说的' } }, version: 2 });
});

test('wake wording follows elapsed time and the world’s local clock, without repeating outreach', () => {
  const at = (clock: string) => Date.parse(`2026-12-06T${clock}:00+08:00`);
  const contacts = createPartnerContact({ timeZone: 'Asia/Taipei', accounts: () => new Set(['wechat:friend']), channels: WORLD_CHANNEL_REGISTRY });
  contacts.receive(privateChat('wechat:friend'), '**刚进门**。\n这一段别摘。', at('08:00'));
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
  contacts.receive(privateChat('wechat:friend'), '晚一点再聊', at('22:00'));
  contacts.sent('QQ', '你忙完了吗', at('22:30'));
  assert.match(wake('23:29')!, /要不再问问？$/);
  assert.match(wake('23:30')!, /屋里挺安静的。$/);
  assert.match(wake('23:29')!, /^【TA这边】\n[^\n]+$/);
  contacts.receive(privateChat('wechat:friend'), '早呀', at('22:00') + 9 * 3_600_000);
  contacts.sent('QQ', '早', at('22:00') + 9.5 * 3_600_000 - 60_000);
  assert.match(contacts.fact('TA', at('22:00') + 10 * 3_600_000 - 1)!, /屋里挺安静的。$/);
  assert.match(contacts.fact('TA', at('22:00') + 10 * 3_600_000)!, /要不再问问？$/);
});

test('wake wording respects the configured schedule review boundary when provided', () => {
  const at = (clock: string) => Date.parse(`2026-12-13T${clock}:00+08:00`);
  const contacts = createPartnerContact({
    timeZone: 'Asia/Shanghai',
    accounts: () => new Set(['wechat:friend']),
    schedule: () => ({ review: '22:30', wake: '09:30' }),
  });
  contacts.receive(privateChat('wechat:friend'), '刚聊几句', at('21:00'));
  contacts.sent('QQ', '去洗了吗', at('21:30'));
  assert.match(contacts.fact('TA', at('22:29'))!, /要不再问问？$/);
  assert.match(contacts.fact('TA', at('22:30'))!, /屋里挺安静的。$/);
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

test('only a confirmed async outgoing receipt counts as outreach, including legacy queuedWechat entries', () => {
  const progress: PartnerProgress = {};
  const channels = { has: (id: string) => id === 'wechat', label: (id: string) => id === 'wechat' ? '微信' : id };
  const contacts = createPartnerContact({ progress, timeZone: 'UTC', accounts: () => new Set(), channels: channels as never });
  contacts.receive(undefined, '你好', 1_000);
  contacts.queueOutgoing('wechat', 'one', '第一条', 2_000);
  contacts.outgoingReceipt('unrelated', 'sent', 2_500);
  assert.equal(progress.unansweredPings, 0);
  contacts.outgoingReceipt('one', 'uncertain', 2_500);
  assert.equal(progress.unansweredPings, 0);
  contacts.queueOutgoing('wechat', 'two', '第二条', 3_000);
  contacts.outgoingReceipt('two', 'sent', 4_000);
  contacts.outgoingReceipt('two', 'sent', 4_200);
  assert.equal(progress.unansweredPings, 1);
  assert.equal(contacts.lastChannel(4_500), '微信');
  assert.equal(contacts.fact('小伙伴', 4_500), undefined);
  assert.match(contacts.fact('小伙伴', 4_000 + 30 * 60_000)!, /前面发的话还没回音/);
  contacts.queueOutgoing('wechat', 'three', '已经有新回话了', 4_600);
  contacts.receive(undefined, '回来了', 4_700);
  contacts.outgoingReceipt('three', 'sent', 4_800);
  assert.equal(progress.unansweredPings, 0);
  assert.equal(contacts.fact('小伙伴', 4_900), undefined);

  // Legacy queuedWechat numeric timestamp still resolves cleanly across upgrade.
  const legacyProgress: PartnerProgress = {
    partnerContact: { version: 2, incoming: {}, queuedWechat: { legacy: 5_000 } },
    unansweredPings: 0,
  };
  const legacy = createPartnerContact({ progress: legacyProgress, timeZone: 'UTC', accounts: () => new Set(), channels: channels as never });
  legacy.outgoingReceipt('legacy', 'sent', 6_000);
  assert.equal(legacyProgress.unansweredPings, 1);
  assert.equal(legacy.lastChannel(6_500), '微信');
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

test('lastChannel picks the newest trusted incoming or proactive outgoing channel without future entries', () => {
  const at = (clock: string) => Date.parse(`2026-12-28T${clock}:00+08:00`);
  const channels = {
    has: (id: string) => id === 'wechat' || id === 'qq',
    label: (id: string) => id === 'wechat' ? '微信' : 'QQ',
  };
  const contacts = createPartnerContact({
    timeZone: 'Asia/Shanghai',
    accounts: () => new Set(['wechat:friend', 'qq:friend']),
    channels: channels as never,
  });
  assert.equal(contacts.lastChannel(at('10:00')), undefined);
  assert.equal(contacts.lastChannel(at('10:00'), { at: at('09:30'), text: '存档里的微信', channel: '微信' }), '微信');
  contacts.receive(undefined, '屋里说一句', at('10:00'));
  assert.equal(contacts.lastChannel(at('10:05'), { at: at('09:30'), text: '存档里的微信', channel: '微信' }), '屋子里');
  contacts.receive(privateChat('wechat:friend'), '微信再说一句', at('10:10'));
  assert.equal(contacts.lastChannel(at('10:15')), '微信');
  // A newer proactive send overrides the incoming channel, while a future send is ignored.
  contacts.sent('QQ', '主动去QQ问一句', at('10:20'));
  assert.equal(contacts.lastChannel(at('10:15')), '微信');
  assert.equal(contacts.lastChannel(at('10:25')), 'QQ');
  // A newer incoming reply overrides the earlier proactive outgoing channel.
  contacts.receive(undefined, '我回屋里啦', at('10:30'));
  assert.equal(contacts.lastChannel(at('10:35')), '屋子里');
});
