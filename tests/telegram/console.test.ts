import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appName, chatLabel } from 'dsh-world-core/internal/channelIdentity';
import { createChannelSessions } from 'dsh-world-core/internal/channelSessions';
import { handleConsole, type ConsoleActions, type ConsoleSources } from 'dsh-world-core/internal/console/routes';
import { consoleSources } from 'dsh-world-core/internal/console/snapshot';
import { createWorldSwitch } from 'dsh-world-core/internal/worldSwitch';
import * as worldPlugin from '../../src/index.ts';
import { resolveTelegramConfig } from '../../src/ecosystem/telegram/config.ts';
import { WORLD_CHANNEL_REGISTRY } from '../../src/channels.ts';

test('Telegram 显示名：appName / chatLabel / 会话标题（Telegram · 名）', async () => {
  assert.equal(appName('telegram', WORLD_CHANNEL_REGISTRY), 'Telegram');
  assert.equal(appName('wechat', WORLD_CHANNEL_REGISTRY), '微信');
  assert.equal(chatLabel('telegram', 'group', '测试群', WORLD_CHANNEL_REGISTRY), 'Telegram群「测试群」');
  assert.equal(chatLabel('telegram', 'private', 'Alice', WORLD_CHANNEL_REGISTRY), 'Telegram「Alice」');

  const titles: string[] = [];
  const ctx = { on: () => () => {} } as never;
  const host = {
    workspace: async () => ({ id: 'room', sessionIds: [], attachSession: async () => {} }),
    createSession: async () => 'tg-1',
    resolveAgent: async () => ({ id: 'tg-1' }),
    isArchived: () => false,
    rename: async (_id: string, title: string) => { titles.push(title); },
    origin: () => 'http://127.0.0.1',
  } as never;
  const store = { channelSession: () => undefined, bindChannelSession: () => {} } as never;
  const sessions = createChannelSessions({ ctx, host, store, roomDir: 'Z:/room', roomTitle: '房间', agentPreset: 'test', channels: WORLD_CHANNEL_REGISTRY });
  await sessions.open({
    channel: 'telegram', accountId: '777', conversationType: 'group', conversationId: '-100123',
    conversationName: '测试群', speakerId: 'telegram:7',
  });
  assert.ok(titles.some(title => title.startsWith('Telegram · ')), JSON.stringify(titles));
  assert.ok(titles.some(title => title.includes('测试群')));
  sessions.stop();
});

test('worldSwitch：telegramEnabled 默认关，getter 与 setModules 照 qq 同款持久化', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-telegram-switch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const power = createWorldSwitch(dir);
  assert.equal(power.telegramEnabled(), false);
  power.setModules({ telegram: true });
  assert.equal(createWorldSwitch(dir).telegramEnabled(), true);
  power.setModules({ qq: true });
  assert.equal(createWorldSwitch(dir).telegramEnabled(), true, '其他开关不影响 telegram');
  assert.equal(createWorldSwitch(dir).qqEnabled(), true);
  power.setModules({ telegram: false });
  assert.equal(createWorldSwitch(dir).telegramEnabled(), false);
  const saved = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')) as Record<string, unknown>;
  assert.equal('telegramEnabled' in saved, false, '关掉不写字段，和 qq 一样');
  power.setModules({ telegram: true });
  assert.equal(JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')).telegramEnabled, true);
});

function snapshotSources(telegram?: () => unknown) {
  const archive = {
    readPage: async () => ({ records: [], nextCursor: undefined }),
    readTurn: async () => [],
    stats: () => ({ records: 0, sessions: 0 }),
  };
  return consoleSources({
    ctx: { agents: { get: () => undefined } } as never,
    config: { worldId: 'w', timeZone: 'UTC' } as never,
    archive: archive as never,
    names: () => ({ companion: '小鱼', partner: '伙伴' }),
    life: () => undefined,
    diaryDir: 'Z:/no/such/dir',
    running: () => true,
    dailyBudget: () => undefined,
    memoryBlock: () => 50,
    faults: () => [],
    ...(telegram === undefined ? {} : { telegram }),
  });
}

test('console snapshot 含 telegram 字段：没有模块时是 null，有就是它的状态', async () => {
  const quiet = await snapshotSources().snapshot() as { telegram?: unknown };
  assert.equal(quiet.telegram, null);
  const state = { available: true, enabled: true, running: true };
  const shown = await snapshotSources(() => state).snapshot() as { telegram?: unknown };
  assert.deepEqual(shown.telegram, state);
});

test('console /console/modules 白名单接受 telegram，非法值 400 不进 actions', async () => {
  const seen: unknown[] = [];
  const actions = {
    setModules: async (modules: unknown) => { seen.push(modules); return undefined; },
  } as unknown as ConsoleActions;
  const sources = {
    snapshot: async () => ({}), activity: () => [], diary: () => undefined,
    diaryDates: () => ({ dates: [], nextCursor: null }),
  } as unknown as ConsoleSources;
  const post = (body: Record<string, unknown>) => handleConsole('/dsh-world/worlds/fish', sources, actions, {
    method: 'POST', url: '/dsh-world/worlds/fish/console/modules', write: true, body,
  });
  assert.equal((await post({ telegram: true })).status, 200);
  assert.deepEqual(seen, [{ telegram: true }]);
  assert.equal((await post({ telegram: 'yes' })).status, 400);
  assert.equal((await post({ telegram: false, qq: true })).status, 200);
  assert.deepEqual(seen[1], { telegram: false, qq: true });
  assert.equal(seen.length, 2, '非法体不会到 actions');
});

test('Config 的 telegram 段有 v6 §5 的默认值，resolveTelegramConfig 会 trim 并规范化 owner', () => {
  const parsed = worldPlugin.Config({ worldId: 'w', agentPreset: 'p', timeZone: 'UTC' } as never) as unknown as { telegram: Record<string, unknown> };
  assert.equal(parsed.telegram.enabled, false);
  assert.equal(parsed.telegram.botToken, '');
  assert.deepEqual(parsed.telegram.allowUsers, []);
  assert.equal(parsed.telegram.ownerTelegramId, '');
  assert.deepEqual(parsed.telegram.allowGroups, []);
  assert.equal(parsed.telegram.autoReply, true);
  assert.equal(parsed.telegram.forwardOwn, true);
  assert.equal(parsed.telegram.contextMessages, 6);
  assert.equal(parsed.telegram.batchQuietMs, 10_000);
  assert.equal(parsed.telegram.groupTrigger, 'mention');
  assert.deepEqual(parsed.telegram.groupTriggers, {});
  assert.deepEqual(parsed.telegram.groupKeywords, []);
  assert.equal(parsed.telegram.mutedUntil, '');
  assert.equal(parsed.telegram.bindHomeSession, 'owner');

  const resolved = resolveTelegramConfig({ botToken: '  123:abc  ', ownerTelegramId: ' telegram:42 ' });
  assert.equal(resolved.botToken, '123:abc');
  assert.equal(resolved.ownerTelegramId, '42');
  assert.equal(resolved.enabled, false);
});
