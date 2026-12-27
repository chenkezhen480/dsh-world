import assert from 'node:assert/strict';
import test from 'node:test';
import type { GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { identityPrefix, speakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { WORLD_CHANNEL_REGISTRY } from '../../src/channels.ts';
import { CONTEXT_END_NOTE, QUOTED_NOTE } from '../../src/ecosystem/shared/context.ts';
import {
  createTelegramHome,
  TELEGRAM_QUEUE_LIMIT,
  TELEGRAM_REPLY_TIMEOUT_MS,
  type TelegramAskOptions,
} from '../../src/ecosystem/telegram/home.ts';
import { hostFixture, textResponse } from '../hostFixture.ts';

function textOf(message: GenerateOptions['messages'][number]): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
}

const privateIdentity = speakerIdentity({
  channel: 'telegram', accountId: '999', conversationType: 'private', conversationId: '42',
  speakerId: 'telegram:42', speakerName: 'Alice',
});
const groupIdentity = speakerIdentity({
  channel: 'telegram', accountId: '999', conversationType: 'group', conversationId: '-100123',
  conversationName: '测试群', speakerId: 'telegram:7', speakerName: '小明',
});
const groupContext = [{ id: '9', occurredAt: '2026-10-28T00:00:00.000Z', text: '旧消息', identity: groupIdentity }];

test('Telegram home：ask 把带 identity 的 user message 交给会话，返回她的回复', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('收到啦'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);

  const reply = await home.ask('在吗', privateIdentity);
  assert.equal(reply.text, '收到啦');
  const user = requests[0]!.messages.filter(message => message.source?.kind === 'user').at(-1)!;
  assert.equal(user.id, reply.id);
  assert.deepEqual((user.source as { identity?: unknown }).identity, privateIdentity);
  assert.equal(textOf(user), identityPrefix(privateIdentity, WORLD_CHANNEL_REGISTRY) + '在吗');
  // v6 §8：全局单队列 limit 16 / timeout 10 分钟，同 QQ。
  assert.equal(TELEGRAM_QUEUE_LIMIT, 16);
  assert.equal(TELEGRAM_REPLY_TIMEOUT_MS, 10 * 60_000);
});

test('Telegram home：群聊 context 变成 recall（channelContext 校验、本地时间、结束说明），私聊传 context 会被忽略', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-group'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent, timeZone: 'Asia/Shanghai', worldId: 'test' });
  cleanup.push(home.stop);

  await home.ask('在吗', groupIdentity, { context: groupContext });
  const request = requests[0]!;
  const user = request.messages.filter(message => message.source?.kind === 'user').at(-1)!;
  const recall = request.messages.find(message => message.source?.kind === 'dsh-world-channel-context')!;
  assert.ok(recall);
  const recallText = textOf(recall);
  assert.match(recallText, /旧消息/);
  assert.match(recallText, /2026-10-28T08:00:00\+08:00/, '她世界里的本地时间');
  assert.ok(recallText.includes(CONTEXT_END_NOTE));
  assert.equal((recall.source as { forMessageId?: unknown }).forMessageId, user.id);
  assert.equal((recall.source as { worldId?: unknown }).worldId, 'test');

  const privateAgent = (await ctx.agents.create({ sessionId: SessionId('tg-group-private'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const privateHome = createTelegramHome({ ctx, home: async () => privateAgent });
  cleanup.push(privateHome.stop);
  await privateHome.ask('私聊带群上下文', privateIdentity, { context: groupContext });
  assert.ok(!requests[1]!.messages.some(message => message.source?.kind === 'dsh-world-channel-context'), '私聊不收群上下文');
});

test('Telegram home：quoted 附上 QUOTED_NOTE（M3 的引用接口），没有引用就不出现', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-quote'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);

  const options: TelegramAskOptions = { quoted: true };
  await home.ask('【引用】原话\n\n新话', privateIdentity, options);
  assert.ok(requests[0]!.messages.some(message => textOf(message).includes(QUOTED_NOTE + '。')));
  const other = (await ctx.agents.create({ sessionId: SessionId('tg-quote-plain'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const plainHome = createTelegramHome({ ctx, home: async () => other });
  cleanup.push(plainHome.stop);
  await plainHome.ask('新话', privateIdentity);
  assert.ok(!requests[1]!.messages.some(message => textOf(message).includes(QUOTED_NOTE)));
});

test('Telegram home：canQuote 才附按需引用提示，明确写 [[quote]] 才引用、不写照常回复', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-can-quote'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);

  await home.ask('在吗', privateIdentity, { canQuote: true });
  const recall = requests[0]!.messages.find(message => message.source?.kind === 'dsh-world-channel-context')!;
  assert.match(textOf(recall), /如果想引用本批最后一条可引用的 Telegram 消息，在回复中写 \[\[quote\]\]，无需填写消息 ID；不需要引用就照常回复。/);

  const other = (await ctx.agents.create({ sessionId: SessionId('tg-no-quote-hint'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const plainHome = createTelegramHome({ ctx, home: async () => other });
  cleanup.push(plainHome.stop);
  await plainHome.ask('在吗', privateIdentity);
  assert.ok(!JSON.stringify(requests[1]!.messages).includes('如果想引用本批最后一条可引用的 Telegram 消息'));
});

test('Telegram home：sentAt 晚到提示与 source.sentAt 保留', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-late'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);

  const sentAt = new Date(Date.now() - 30 * 60_000).toISOString();
  await home.ask('晚到的消息', privateIdentity, { sentAt });
  const user = requests[0]!.messages.filter(message => message.source?.kind === 'user').at(-1)!;
  assert.equal((user.source as { sentAt?: string }).sentAt, sentAt);
  assert.match(JSON.stringify(requests[0]!.messages), /这条是 30 分钟前发的，不是刚刚说的。/);
});

test('Telegram home：全局单队列 —— 前一条没说完，后一条不进场；满 16 条第 17 条被拒', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const asked: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, async function* (request) {
    const words = request.messages.filter(message => message.source?.kind === 'user').at(-1)!;
    const text = textOf(words).split('\n').at(-1) ?? '';
    asked.push(text);
    if (asked.length === 1) await gate;
    yield* textResponse(`回：${text}`);
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-queue'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);

  const first = home.ask('第一句', privateIdentity);
  for (let i = 0; i < 1000 && asked.length === 0; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(asked.length, 1);
  const second = home.ask('第二句', privateIdentity);
  for (let i = 0; i < 100; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(asked, ['第一句'], '前一条没说完，后一条不能进场');
  release();
  const replies = await Promise.all([first, second]);
  assert.deepEqual(replies.map(reply => reply.text), ['回：第一句', '回：第二句']);

  // 直接对排队逻辑施压：16 条挂在未决的 home 上，第 17 条立刻被拒。
  const stuck = createTelegramHome({ ctx, home: () => new Promise<never>(() => {}) });
  const waiting = Array.from({ length: TELEGRAM_QUEUE_LIMIT + 1 }, (_, i) => stuck.ask(`第 ${i} 句`, privateIdentity));
  const refused = waiting.pop()!;
  await assert.rejects(refused, /Telegram request queue is full/);
  await stuck.stop();
  await Promise.allSettled(waiting);
});

test('Telegram home：inWorld 不收的会话不注入消息', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns++; return textResponse('不该回复'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-outside'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent, inWorld: () => false });
  cleanup.push(home.stop);

  await assert.rejects(home.ask('在外面', privateIdentity), /工作区/);
  assert.equal(turns, 0);
});
