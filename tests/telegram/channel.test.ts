import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { conversationKey, speakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import type { LifeHost } from 'dsh-world-core/internal/life/host';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createTelegramChannel } from '../../src/ecosystem/telegram/channel.ts';
import { hostFixture, textResponse } from '../hostFixture.ts';

const identity = speakerIdentity({
  channel: 'telegram', accountId: '999', conversationType: 'private', conversationId: '42',
  speakerId: 'telegram:42', speakerName: 'Camden', conversationName: 'Camden',
});

function telegramHost(ctx: Context, root: string) {
  let created = 0;
  const archived = new Set<string>();
  const titles: string[] = [];
  const host: LifeHost = {
    workspace: async () => ({ id: 'room', sessionIds: [], attachSession: async () => {} }),
    createSession: async (cwd, preset, workspace) => {
      assert.equal(cwd, root);
      assert.equal(preset, 'test');
      assert.equal(workspace, 'room');
      const id = SessionId('telegram-' + ++created);
      await ctx.agents.create({ sessionId: id, meta: { agentPreset: preset }, agentOptions: { provider: 'test', model: 'test' } });
      return id;
    },
    resolveAgent: async id => ctx.agents.get(SessionId(id)),
    isArchived: id => archived.has(id),
    rename: async (_id, title) => { titles.push(title); },
    origin: () => 'http://127.0.0.1',
  };
  return { host, archived, titles, created: () => created };
}

test('Telegram 会话：同一 identity 两次 open 同 session；store.channelSession 有值、bindChannelSession 只调一次', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const store = createArchiveStore({ root, worldId: 'test', agentPreset: 'test', timeZone: 'UTC' });
  cleanup.push(() => store.close());
  const fixture = telegramHost(ctx, root);
  let binds = 0;
  const storeView = {
    channelSession: (key: string) => store.channelSession(key),
    bindChannelSession: (key: string, sessionId: string) => { binds += 1; store.bindChannelSession(key, sessionId); },
  };
  const channel = createTelegramChannel({
    ctx, host: fixture.host, store: storeView, roomDir: root, roomTitle: '鲸鲸的房间', agentPreset: 'test',
  });
  cleanup.push(channel.stop);

  const [a, b] = await Promise.all([channel.open(identity), channel.open(identity)]);
  assert.equal(a.id, b.id);
  assert.equal(fixture.created(), 1, '同一会话只建一次 session');
  assert.equal(binds, 1, 'bindChannelSession 只调一次');
  assert.equal(store.channelSession(conversationKey(identity)), a.id);
  assert.match(fixture.titles.at(-1)!, /telegram.*Camden/i, '标题沿用 channelSessions 的映射（显示名 M5 再改）');

  const reopened = createTelegramChannel({
    ctx, host: fixture.host, store: storeView, roomDir: root, roomTitle: '鲸鲸的房间', agentPreset: 'test',
  });
  cleanup.push(reopened.stop);
  assert.equal((await reopened.open(identity)).id, a.id, '重开后还在原会话里');
  assert.equal(fixture.created(), 1);
  assert.equal(binds, 1);
});

test('Telegram 世界归档：一条 home.ask 后 node:sqlite 查 archive.sqlite 的 records 条数增加', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('在的，我在。'));
  const config = { root, worldId: 'test', agentPreset: 'test', timeZone: 'UTC', archiveScope: 'workspace' as const };
  const store = createArchiveStore(config);
  cleanup.push(() => store.close());
  const isHome = (id: string) => id === 'home';
  const world = createWorldRuntime(ctx, config, store, {
    prompt: { names: { companion: '鲸鲸', partner: '伙伴' } }, isHome, archiveSession: () => true,
  });
  await world.start();
  cleanup.push(() => world.stop());

  const fixture = telegramHost(ctx, root);
  const channel = createTelegramChannel({
    ctx, host: fixture.host, store, roomDir: root, roomTitle: '鲸鲸的房间', agentPreset: 'test', worldId: 'test',
  });
  cleanup.push(channel.stop);

  const db = new DatabaseSync(join(root, 'worlds', 'test', 'archive.sqlite'), { readOnly: true });
  db.exec('PRAGMA busy_timeout=5000');
  cleanup.push(() => db.close());
  const count = () => Number((db.prepare('SELECT count(*) AS n FROM records').get() as { n: number }).n);

  assert.equal(count(), 0);
  const reply = await channel.ask('在吗', identity);
  assert.equal(reply.text, '在的，我在。');
  await world.flush();
  const after = count();
  assert.equal(after, 2, '一条提问（user）+ 一条回复（assistant）各一条记录');

  const rows = db.prepare('SELECT body FROM records ORDER BY sequence').all() as { body: string }[];
  const bodies = rows.map(row => row.body).join('\n');
  assert.match(bodies, /在吗/);
  assert.match(bodies, /在的，我在。/);
  assert.match(bodies, /telegram:42/, '身份也进了归档');
  assert.match(bodies, /"speakerId":"telegram:42"/);
});
