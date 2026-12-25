import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createUserMessage, freezeMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createChannelRegistry, EMPTY_CHANNEL_REGISTRY } from 'dsh-world-core';
import { foldQuietWakes as foldCoreQuietWakes } from 'dsh-world-core/compaction';
import { extractConversationRecords } from 'dsh-world-core/internal/archive';
import { identityPrefix } from 'dsh-world-core/internal/channelIdentity';
import 'dsh-world-core/internal/hostContract';
import { summarizeCall } from 'dsh-world-core/internal/life/activity';
import { partnerChannel, roomTurnMessage } from 'dsh-world-core/internal/life/partner';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createToolCatalog, offerToolGroup } from 'dsh-world-core/internal/toolCatalog';
import { WORLD_CHANNELS, WORLD_CHANNEL_REGISTRY } from '../src/channels.ts';
import { foldQuietWakes } from '../src/compaction.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

test('createChannelRegistry exposes labels, aliases, sendTools, partner channels, tool labels, and rejects duplicates', () => {
  const custom = createChannelRegistry([
    {
      id: 'discord',
      label: 'Discord',
      aliases: ['discord-bot'],
      sendTools: ['discord_send'],
      partnerPrivate: true,
      toolGroupLabel: 'Discord servers and DMs',
      activityLabels: { discord_send: () => '给 Discord 发了消息' },
    },
    { id: 'mail', label: '邮件' },
  ]);

  assert.equal(custom.label('discord'), 'Discord');
  assert.equal(custom.label('discord-bot'), 'Discord');
  assert.equal(custom.label('unknown'), 'unknown');
  assert.equal(custom.has('discord-bot'), true);
  assert.equal(custom.has('unknown'), false);
  assert.equal(custom.isSendTool('discord_send'), true);
  assert.equal(custom.isSendTool('telegram_send'), false);
  assert.deepEqual(custom.partnerChannelIds(), ['discord']);
  assert.deepEqual(custom.toolGroupLabels(), { discord: 'Discord servers and DMs' });
  assert.equal(custom.activityLabel('discord_send'), '给 Discord 发了消息');
  assert.equal(custom.activityLabel('other'), undefined);

  assert.equal(EMPTY_CHANNEL_REGISTRY.label('wechat'), 'wechat');
  assert.equal(EMPTY_CHANNEL_REGISTRY.isSendTool('wechat_send'), false);
  assert.deepEqual(EMPTY_CHANNEL_REGISTRY.partnerChannelIds(), []);

  assert.throws(() => createChannelRegistry([
    { id: 'a', label: 'A', aliases: ['b'] },
    { id: 'b', label: 'B' },
  ]), /duplicate channel id or alias/);
  assert.throws(() => createChannelRegistry([
    { id: 'a', label: 'A', sendTools: ['dup_send'] },
    { id: 'b', label: 'B', sendTools: ['dup_send'] },
  ]), /duplicate channel sendTool/);
  assert.throws(() => createChannelRegistry([
    { id: 'a', label: 'A', activityLabels: { dup_tool: () => 'x' } },
    { id: 'b', label: 'B', activityLabels: { dup_tool: () => 'y' } },
  ]), /duplicate channel activityLabel/);
});

test('store.latestPartnerMessage and partnerChannel read partner channels from the injected registry', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-world-channels-'));
  const stores: ReturnType<typeof createArchiveStore>[] = [];
  t.after(() => {
    for (const s of stores) s.close();
    rmSync(root, { recursive: true, force: true });
  });

  const store = createArchiveStore(
    { worldId: 'fish', agentPreset: 'test', timeZone: 'UTC', root },
    undefined,
    WORLD_CHANNEL_REGISTRY,
  );
  stores.push(store);

  const at = (iso: string) => iso;
  await store.commitRecords([
    {
      schemaVersion: 1, worldId: 'fish', recordId: 'tg-1',
      sourceSessionId: 's-tg', sourceMessageId: 'm1', sourceSeq: 1, turnId: 's-tg:1',
      role: 'user', occurredAt: at('2026-12-25T08:00:00Z'), content: '早安',
      status: 'complete', channel: 'telegram', accountId: '999', conversationId: '42',
      conversationType: 'private', speakerId: 'telegram:42',
    },
    {
      schemaVersion: 1, worldId: 'fish', recordId: 'tg-group',
      sourceSessionId: 's-tg-g', sourceMessageId: 'm2', sourceSeq: 1, turnId: 's-tg-g:1',
      role: 'user', occurredAt: at('2026-12-25T08:05:00Z'), content: '群里说的',
      status: 'complete', channel: 'telegram', accountId: '999', conversationId: '-1001',
      conversationType: 'group', speakerId: 'telegram:42',
    },
    {
      schemaVersion: 1, worldId: 'fish', recordId: 'unreg-1',
      sourceSessionId: 's-other', sourceMessageId: 'm3', sourceSeq: 1, turnId: 's-other:1',
      role: 'user', occurredAt: at('2026-12-25T08:10:00Z'), content: '未登记渠道',
      status: 'complete', channel: 'other', accountId: '1', conversationId: '42',
      conversationType: 'private', speakerId: 'other:42',
    },
  ]);

  const accounts = new Set(['telegram:42', 'other:42']);
  const latest = store.latestPartnerMessage(accounts, new Date('2026-12-25T09:00:00Z'));
  assert.deepEqual(latest, { at: Date.parse('2026-12-25T08:00:00Z'), text: '早安', channel: 'Telegram' });

  assert.equal(partnerChannel('telegram', WORLD_CHANNEL_REGISTRY), 'Telegram');
  assert.equal(partnerChannel('unknown', WORLD_CHANNEL_REGISTRY), '屋子里');
  assert.equal(partnerChannel('telegram'), '屋子里');

  const emptyStore = createArchiveStore({ worldId: 'empty', agentPreset: 'test', timeZone: 'UTC', root });
  stores.push(emptyStore);
  await emptyStore.commitRecords([
    {
      schemaVersion: 1, worldId: 'empty', recordId: 'tg-only',
      sourceSessionId: 's-tg', sourceMessageId: 'm1', sourceSeq: 1, turnId: 's-tg:1',
      role: 'user', occurredAt: at('2026-12-25T08:00:00Z'), content: '早安',
      status: 'complete', channel: 'telegram', accountId: '999', conversationId: '42',
      conversationType: 'private', speakerId: 'telegram:42',
    },
  ]);
  assert.equal(emptyStore.latestPartnerMessage(accounts, new Date('2026-12-25T09:00:00Z')), undefined);
});

test('foldQuietWakes breaks on registered send tools in dsh-world while core stays decoupled', () => {
  const wake = (text: string) => createUserMessage({ source: { kind: 'dsh-world-life', quietWake: true }, content: [{ type: 'text', text }] });
  const send = (name: string) => ({
    id: name, role: 'assistant', source: { kind: 'model' },
    content: [{ type: 'tool-call', id: ToolCallId(name), name, arguments: '{}' }],
  }) as never;

  const first = wake('第一回'), second = wake('第二回'), third = wake('第三回');
  const messages = [first, send('telegram_send'), second, third];

  assert.deepEqual(foldQuietWakes(messages).map(m => m.id), [first.id, 'telegram_send', second.id]);
  assert.deepEqual(foldCoreQuietWakes(messages).map(m => m.id), [first.id]);
  assert.deepEqual(foldCoreQuietWakes(messages, name => name === 'telegram_send').map(m => m.id), [first.id, 'telegram_send', second.id]);
});

test('roomTurnMessage treats injected sendTools as external sends', () => {
  const events = [
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 1, time: 2, surfaceOp: 'append', data: createUserMessage({ source: { kind: 'dsh-world-life', alarmWake: true }, content: [{ type: 'text', text: '醒了' }] }) },
    { type: 'assistant/message', seq: 2, time: 3, surfaceOp: 'append', data: { turn: 1, step: 1, stream: [], message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'tool-call', id: ToolCallId('t1'), name: 'telegram_send', arguments: '{}' }] }) } },
    { type: 'assistant/message', seq: 3, time: 4, surfaceOp: 'append', data: { turn: 1, step: 2, stream: [], message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text: '我发了条消息' }] }) } },
  ];
  const session = {
    seq: events.length,
    snapshotEvents: (from: number, to: number) => events.slice(from, to),
  } as never;

  assert.equal(roomTurnMessage(session, WORLD_CHANNEL_REGISTRY.isSendTool), undefined);
  assert.deepEqual(roomTurnMessage(session), { text: '我发了条消息', proactive: true });
});

test('summarizeCall reads channel activityLabels from the injected registry', () => {
  assert.deepEqual(
    summarizeCall('wechat_send', '{"text":"hi"}', 'Z:/room', WORLD_CHANNEL_REGISTRY),
    { summary: '给微信那边发了消息', outside: false },
  );
  assert.deepEqual(
    summarizeCall('wechat_send', '{"text":"hi"}', 'Z:/room'),
    { summary: '{"text":"hi"}', outside: false },
  );
});

test('createToolCatalog exposes toolGroupLabel entries from the injected registry', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('ok'));
  const catalog = createToolCatalog(ctx, WORLD_CHANNEL_REGISTRY);
  const agent = (await ctx.agents.create({ sessionId: SessionId('home-cat'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const tool = defineTool({
    name: 'telegram_ping', description: 'ping', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value: string) => [{ type: 'text', text: value }] },
    execute: async () => 'pong',
  });
  cleanup.push(offerToolGroup(catalog, agent, 'telegram', [tool], () => true));
  const openTool = (ctx as Context).tools.get('open_tool_group', agent);
  assert.ok(openTool);
  const descriptor = WORLD_CHANNELS.find(channel => channel.id === 'telegram')!;
  assert.ok(openTool.description.includes(`telegram: ${descriptor.toolGroupLabel}`));
});

test('extractConversationRecords strips channel headers even without a channel registry', () => {
  const identity = {
    channel: 'wechat', accountId: 'wxid_bot', conversationType: 'private' as const,
    conversationId: 'wxid_ken', speakerId: 'wechat:wxid_ken', speakerName: 'Ken',
  };
  const header = identityPrefix(identity, WORLD_CHANNEL_REGISTRY);
  const msg = freezeMessage(
    createUserMessage({ source: { kind: 'user', identity }, content: [{ type: 'text', text: `${header}在吗` }] }),
  );
  const records = extractConversationRecords(
    { type: 'user/message', seq: 1, time: 1000, surfaceOp: 'append', data: msg } as never,
    { worldId: 'fish', header: { id: SessionId('s1'), origin: 'user', cwd: 'Z:/room' } as never, inheritedEventCount: SessionLogOffset(0), turn: 1 },
  );
  assert.equal(records[0]?.content, '在吗');
});
