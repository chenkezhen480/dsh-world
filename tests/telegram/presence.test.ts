import assert from 'node:assert/strict';
import test from 'node:test';
import type { Session } from '@deepseek-ai/dsh-session';
import { createElsewhere } from 'dsh-world-core/internal/elsewhere';
import {
  createTelegramPresence,
  telegramElsewhereSource,
  TELEGRAM_ELSEWHERE_LOOK,
} from '../../src/ecosystem/telegram/presence.ts';

const session = { id: 'session-1' } as Session;
const groupKey = '["telegram","999","group","-100123"]';
const privateKey = '["telegram","999","private","42"]';

test('Telegram 未读：record → news() 返回 Telegram 未读项（key/mark/text 只报事实）', () => {
  const presence = createTelegramPresence();
  const now = new Date('2026-12-19T12:00:00.000Z');
  presence.record({ kind: 'group', id: '-100123', conversationKey: groupKey, name: '测试群', speaker: '小明', at: now.getTime() - 5 * 60_000, unread: true });
  presence.record({ kind: 'private', id: '42', conversationKey: privateKey, name: 'Camden', speaker: 'Camden', at: now.getTime() - 60_000, unread: true });

  const news = presence.news(now);
  assert.equal(news.length, 2);
  assert.deepEqual(news.map(item => item.key), ['telegram:private:42', 'telegram:group:-100123']);
  assert.match(news[0]!.text, /^Telegram 私聊「Camden」1 条我还没看到，最后是Camden（1 分钟前）$/);
  assert.match(news[1]!.text, /^Telegram 群「测试群」1 条我还没看到，最后是小明（5 分钟前）$/);
  assert.equal(news[0]!.mark, '1:2', 'mark 随新消息变');
  assert.deepEqual(presence.unread(now), news, 'unread 是同一个列表');
  assert.equal(presence.totalUnread(), 2);
  assert.equal(presence.unreadCount('group', '-100123'), 1);
});

test('Telegram 未读：当前会话不报自己的新闻；ElsewhereSource 的 look 是 telegram_history 占位', () => {
  const presence = createTelegramPresence();
  const now = new Date('2026-12-19T12:00:00.000Z');
  presence.record({ kind: 'group', id: '-100123', conversationKey: groupKey, name: '测试群', speaker: '小明', at: now.getTime(), unread: true });
  presence.record({ kind: 'private', id: '42', conversationKey: privateKey, name: 'Camden', speaker: 'Camden', at: now.getTime() - 1000, unread: true });

  const source = telegramElsewhereSource(presence, id => id === 'session-1' ? privateKey : undefined);
  assert.equal(source.look, TELEGRAM_ELSEWHERE_LOOK);
  assert.equal(source.look, 'Telegram 用 telegram_history 看');
  assert.deepEqual(source.news(now, session).map(item => item.key), ['telegram:group:-100123'], '她在这个私聊里，不报这个私聊自己的未读');

  const elsewhere = createElsewhere();
  elsewhere.register(telegramElsewhereSource(presence));
  const text = elsewhere.take(session, now);
  assert.match(text!, /【别处的动静】/);
  assert.match(text!, /Telegram 群「测试群」1 条我还没看到/);
  assert.match(text!, /（Telegram 用 telegram_history 看）$/);
  assert.equal(elsewhere.take(session, now), undefined, '同一份未读只说一次');
});

test('Telegram 未读：acknowledge 只清掉开轮前的未读；markRead 归零；非 unread 不计数', () => {
  const presence = createTelegramPresence();
  const entry = { kind: 'private' as const, id: '1', name: '测试', speaker: '小鱼', at: Date.now(), unread: true };
  presence.record(entry);
  const finishTurn = presence.acknowledge('private', '1');
  presence.record(entry);
  finishTurn();
  assert.equal(presence.totalUnread(), 1);
  assert.match(presence.news(new Date())[0]!.text, /1 条我还没看到/);

  presence.markRead('private', '1');
  assert.equal(presence.unreadCount('private', '1'), 0);
  assert.deepEqual(presence.news(new Date()), []);

  presence.record({ kind: 'group', id: '2', name: '闲聊', speaker: '某人', at: Date.now(), unread: false });
  assert.equal(presence.totalUnread(), 0, 'record(unread:false) 只更新最近一条，不算未读');
  presence.clear();
  assert.equal(presence.totalUnread(), 0);
});
