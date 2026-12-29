import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTelegramApi, type TelegramMessage, type TelegramUpdate } from '../../src/ecosystem/telegram/api.ts';
import { BUBBLE_RETRY_DELAY_MS, createTelegramTextLine } from '../../src/ecosystem/telegram/index.ts';
import { BUBBLE_DELAY_MIN_MS } from '../../src/ecosystem/telegram/replies.ts';
import { openTelegramState } from '../../src/ecosystem/telegram/state.ts';
import { startFakeBotApi } from './fakeBotApi.ts';

function privateUpdate(updateId: number, messageId: number, text: string): TelegramUpdate {
  const message: TelegramMessage = {
    message_id: messageId,
    date: 1_700_000_000 + updateId,
    chat: { id: 42, type: 'private', first_name: 'Alice' },
    from: { id: 42, is_bot: false, first_name: 'Alice' },
    text,
  };
  return { update_id: updateId, message };
}

test('M1 私聊竖线：2 条 update → 拆 2 气泡回复（默认不引用）→ offset 前进 → 重复 update 不再处理', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const delays: number[] = [];
  const line = createTelegramTextLine({
    api,
    state,
    config: { allowUsers: ['42'] },
    reply: ({ text }) => text === '你好' ? '收到' : '第一段\n\n第二段',
    sleep: async ms => { delays.push(ms); },
    random: () => 0,
  });

  fake.pushUpdate(privateUpdate(100, 11, '你好'));
  fake.pushUpdate(privateUpdate(101, 12, '再来'));

  const first = await line.pollOnce({ timeout: 0 });
  assert.equal(first.fetched, 2);
  assert.equal(first.handled, 2);
  assert.equal(first.sent, 3);
  assert.deepEqual(first.errors, []);

  const sends = fake.requestsFor('sendMessage');
  assert.equal(sends.length, 3);
  const [m1, m2a, m2b] = sends;
  assert.equal(m1!.params.chat_id, 42);
  assert.equal(m1!.params.text, '收到');
  assert.equal('reply_parameters' in m1!.params, false);

  assert.equal(m2a!.params.text, '第一段');
  assert.equal('reply_parameters' in m2a!.params, false);
  assert.equal(m2b!.params.text, '第二段');
  assert.equal('reply_parameters' in m2b!.params, false);
  assert.deepEqual(delays, [BUBBLE_DELAY_MIN_MS]);

  assert.equal(state.data.offset, 102);
  assert.equal(state.data.recentIds.includes('update:100'), true);
  assert.equal(state.data.recentIds.includes('update:101'), true);
  assert.equal(state.data.counters.received, 2);
  assert.equal(state.data.counters.sent, 3);

  const reloaded = openTelegramState(join(dir, 'telegram.json'));
  assert.equal(reloaded.data.offset, 102);

  // 同一 update_id 再来（offset 已前进但被重放）→ 不重复回
  fake.pushUpdate(privateUpdate(101, 12, '再来'), { always: true });
  const second = await line.pollOnce({ timeout: 0 });
  assert.equal(second.duplicates, 1);
  assert.equal(second.sent, 0);
  assert.equal(fake.requestsFor('sendMessage').length, 3);

  const polls = fake.requestsFor('getUpdates');
  assert.equal(polls.length, 2);
  assert.equal(polls[0]!.params.offset, undefined);
  assert.equal(polls[1]!.params.offset, 102);
});

test('M1 私聊竖线：回复写 [[quote]] 才引用本条入站消息，只挂第一个发送步骤且正文无标记', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const line = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'] },
    reply: () => '[[quote]]第一段\n\n第二段',
    sleep: async () => {}, random: () => 0,
  });

  fake.pushUpdate(privateUpdate(110, 21, '引用这条'));
  const summary = await line.pollOnce({ timeout: 0 });
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.sent, 2);
  const [first, second] = fake.requestsFor('sendMessage');
  assert.equal(first!.params.text, '第一段');
  assert.deepEqual(first!.params.reply_parameters, { message_id: 21, allow_sending_without_reply: true });
  assert.equal(second!.params.text, '第二段');
  assert.equal('reply_parameters' in second!.params, false);
  assert.ok(!JSON.stringify(fake.calls).includes('[[quote]]'), '控制标记不能外泄');
});

test('getUpdates 401：停轮询并记 fault；之后的 pollOnce 直接返回', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  fake.failOnce('getUpdates', 401, 'Unauthorized');

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const line = createTelegramTextLine({ api, state, config: { allowUsers: ['42'] }, reply: () => 'x' });

  const summary = await line.pollOnce({ timeout: 0 });
  assert.equal(summary.stop, 'unauthorized');
  assert.equal(line.stopped, true);
  assert.match(line.fault ?? '', /token/);
  const after = await line.pollOnce({ timeout: 0 });
  assert.equal(after.fetched, 0);
  assert.equal(fake.requestsFor('getUpdates').length, 1);
});

test('F1：reply 抛错不提交 offset/recentIds，下次 pollOnce 重投还能处理', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  let attempts = 0;
  const line = createTelegramTextLine({
    api,
    state,
    config: { allowUsers: ['42'] },
    reply: () => {
      attempts += 1;
      if (attempts === 1) throw new Error('模拟瞬时失败：模型调用超时');
      return '好了';
    },
  });
  fake.pushUpdate(privateUpdate(500, 21, '在吗'));

  const first = await line.pollOnce({ timeout: 0 });
  assert.equal(first.handled, 0);
  assert.equal(first.errors.length, 1);
  assert.equal(state.data.offset, 0);
  assert.equal(state.data.recentIds.length, 0);
  assert.equal(state.data.counters.errors, 1);
  assert.equal(fake.requestsFor('sendMessage').length, 0);

  const second = await line.pollOnce({ timeout: 0 });
  assert.equal(second.handled, 1);
  assert.equal(second.sent, 1);
  assert.equal(attempts, 2);
  assert.equal(state.data.offset, 501);
  assert.deepEqual(state.data.recentIds, ['update:500']);
  assert.equal(fake.requestsFor('sendMessage').length, 1);
});

test('F1：同一批里前面的 update 失败，不能跳过它继续提交后面的 offset', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  let attempts = 0;
  const line = createTelegramTextLine({
    api,
    state,
    config: { allowUsers: ['42'] },
    reply: ({ text }) => {
      attempts += 1;
      if (text === '会失败' && attempts === 1) throw new Error('模拟失败');
      return '收到';
    },
  });
  fake.pushUpdate(privateUpdate(500, 21, '会失败'));
  fake.pushUpdate(privateUpdate(501, 22, '正常'));

  const first = await line.pollOnce({ timeout: 0 });
  assert.equal(first.fetched, 2);
  assert.equal(first.handled, 0);
  assert.equal(first.errors.length, 1);
  assert.equal(state.data.offset, 0);
  assert.equal(attempts, 1); // 第二条没处理
  assert.equal(fake.requestsFor('sendMessage').length, 0);

  const second = await line.pollOnce({ timeout: 0 });
  assert.equal(second.handled, 2);
  assert.equal(state.data.offset, 502);
});

test('F3：sendMessage 失败重试一次成功 → 不报错，2 次请求，[[quote]] 在重试时仍保留', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const delays: number[] = [];
  const line = createTelegramTextLine({
    api,
    state,
    config: { allowUsers: ['42'] },
    reply: () => '[[quote]]只有一条',
    sleep: async ms => { delays.push(ms); },
    random: () => 0,
  });
  fake.failOnce('sendMessage', 500, 'Internal Server Error');
  fake.pushUpdate(privateUpdate(600, 31, 'hi'));

  const result = await line.pollOnce({ timeout: 0 });
  assert.equal(result.handled, 1);
  assert.equal(result.sent, 1);
  assert.deepEqual(result.errors, []);
  const attempts = fake.requestsFor('sendMessage');
  assert.equal(attempts.length, 2);
  for (const attempt of attempts) {
    assert.equal(attempt.params.text, '只有一条');
    assert.deepEqual(attempt.params.reply_parameters, { message_id: 31, allow_sending_without_reply: true });
  }
  assert.deepEqual(delays, [BUBBLE_RETRY_DELAY_MS]);
});

test('F3：重试仍失败 → 报第 2/2 条，已发 1 条保留，offset 不前进', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const delays: number[] = [];
  const line = createTelegramTextLine({
    api,
    state,
    config: { allowUsers: ['42'] },
    reply: () => '第一段\n\n第二段',
    sleep: async ms => { delays.push(ms); },
    random: () => 0,
  });
  fake.failOnce('sendMessage', 500, 'boom', { skip: 1 }); // 第 1 条气泡放行
  fake.failOnce('sendMessage', 500, 'boom'); // 第 2 条气泡第一次失败
  fake.pushUpdate(privateUpdate(700, 41, 'hi'));

  const result = await line.pollOnce({ timeout: 0 });
  assert.equal(result.handled, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!, /第 2\/2 条/);
  assert.equal(state.data.counters.sent, 1);
  assert.equal(state.data.offset, 0);
  assert.equal(state.data.recentIds.length, 0);
  assert.equal(fake.requestsFor('sendMessage').length, 3);
  assert.deepEqual(delays, [BUBBLE_DELAY_MIN_MS, BUBBLE_RETRY_DELAY_MS]);
});

test('F1：onReplyTarget 在 reply 抛错时释放一次，后续成功回复重新登记并释放', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());

  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const events: string[] = [];
  let releases = 0;
  let fail = true;
  const line = createTelegramTextLine({
    api,
    state,
    config: { allowUsers: ['42'] },
    reply: ({ text }) => {
      events.push(`reply:${text}`);
      if (fail) {
        fail = false;
        throw new Error('模拟回复失败');
      }
      return '收到';
    },
    onReplyTarget: target => {
      events.push(`enter:${target}`);
      return () => {
        releases += 1;
        events.push(`release:${target}`);
      };
    },
    sleep: async () => {},
    random: () => 0,
  });
  fake.pushUpdate(privateUpdate(100, 11, 'boom'));

  const first = await line.pollOnce({ timeout: 0 });
  assert.equal(first.handled, 0);
  assert.match(first.errors[0] ?? '', /模拟回复失败/);
  assert.equal(releases, 1);
  assert.deepEqual(events, ['enter:private:42', 'reply:boom', 'release:private:42']);

  events.length = 0;
  const second = await line.pollOnce({ timeout: 0 });
  assert.equal(second.handled, 1);
  assert.equal(second.sent, 1);
  assert.equal(releases, 2);
  assert.deepEqual(events, ['enter:private:42', 'reply:boom', 'release:private:42']);
});
