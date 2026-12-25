import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { formatReviewConversations, parseChannelKey } from 'dsh-world-core/internal/life/reviewConversations';
import { WORLD_CHANNEL_REGISTRY } from '../src/channels.ts';
import { reviewWindow } from 'dsh-world-core/internal/life/alarm';
import { type LifeHost } from 'dsh-world-core/internal/life/host';
import { createLifeRuntime } from 'dsh-world-core/internal/life/runtime';
import { createLifeStore } from 'dsh-world-core/internal/life/lifeStore';
import { createMemory } from 'dsh-world-core/internal/memory';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createSourceArchive } from 'dsh-world-core/internal/sourceArchive';
import { formatLocalTime } from 'dsh-world-core/internal/timeContext';
import type { ConversationRecord, WorldConfig } from 'dsh-world-core/internal/types';
import { hostFixture, mountCompaction, textResponse } from './hostFixture.ts';

function fakeTimers(clock: { value: Date }) {
  let pending: { fn: () => void; at: number }[] = [];
  return {
    set(fn: () => void, ms: number) { const entry = { fn, at: clock.value.getTime() + ms }; pending.push(entry); return entry; },
    clear(handle: unknown) { pending = pending.filter(entry => entry !== handle); },
    advance(ms: number) {
      clock.value = new Date(clock.value.getTime() + ms);
      const due = pending.filter(entry => entry.at <= clock.value.getTime());
      pending = pending.filter(entry => !due.includes(entry));
      for (const entry of due) entry.fn();
    },
  };
}

function rec(id: string, overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    schemaVersion: 1,
    worldId: 'fish',
    recordId: id,
    sourceSessionId: 'home-1',
    sourceMessageId: `msg-${id}`,
    sourceSeq: 1,
    turnId: 'home-1:1',
    role: 'user',
    occurredAt: '2026-12-07T06:00:00.000Z',
    content: `msg-${id}`,
    status: 'complete',
    ...overrides,
  };
}

const names = { companion: '鲸鲸', partner: '科臻' };
const partnerAccounts = new Set(['wechat:wxid_partner', 'qq:10001']);

test('formatReviewConversations formats channels chronologically, drops system noise, and skips live home messages', () => {
  const records: ConversationRecord[] = [
    rec('alarm', { content: '【我的时间】早上了，新的一天。', occurredAt: '2026-12-07T01:00:00.000Z' }),
    rec('legacy-alarm', { content: '【你的时间】早上了。', occurredAt: '2026-12-07T01:05:00.000Z' }),
    rec('home-old-a', { role: 'assistant', occurredAt: '2026-12-07T02:16:00.000Z', content: '好嘞，我去热菜' }),
    rec('home-old-u', { role: 'user', occurredAt: '2026-12-07T02:15:00.000Z', content: '中午记得吃饭' }),
    rec('wx-u', {
      channel: 'wechat', accountId: 'wxid_bot', conversationType: 'private', conversationId: 'wxid_partner',
      speakerId: 'wechat:wxid_partner', speakerName: 'Kevin', occurredAt: '2026-12-07T06:20:00.000Z',
      content: '下午三点到家 {"type":"image","attachment":{"attachmentId":"sha256:abcdef01","mediaType":"image/png","width":10,"height":10,"bytes":123}}',
    }),
    rec('wx-a', {
      role: 'assistant', channel: 'wechat', accountId: 'wxid_bot', conversationType: 'private', conversationId: 'wxid_partner',
      speakerId: 'wechat:wxid_bot', occurredAt: '2026-12-07T06:21:00.000Z',
      content: '微信回复给 wxid_partner（已确认发送 1/1；整批已确认）：\n嗯嗯等你回来',
      wechatDelivery: { status: 'sent', confirmed: 1, total: 1 },
    }),
    rec('wx-fail', {
      role: 'assistant', channel: 'wechat', accountId: 'wxid_bot', conversationType: 'private', conversationId: 'wxid_partner',
      speakerId: 'wechat:wxid_bot', occurredAt: '2026-12-07T06:22:00.000Z',
      content: '微信回复给 wxid_partner（已确认发送 0/1；整批未发送）：\n顺便带瓶可乐',
      wechatDelivery: { status: 'failed', confirmed: 0, total: 1 },
    }),
    rec('other-win', {
      sourceSessionId: 'session-side1234', turnId: 'session-side1234:1', occurredAt: '2026-12-07T09:30:00.000Z',
      content: '帮我查个书名',
    }),
    rec('qq-friend', {
      sourceSessionId: 'qq-li', turnId: 'qq-li:1', channel: 'qq', accountId: 'bot',
      conversationType: 'private', conversationId: '20002', speakerId: 'qq:20002', speakerName: '小李',
      occurredAt: '2026-12-07T12:10:00.000Z', content: '周末去打球吗',
    }),
    rec('home-live-u', { occurredAt: '2026-12-07T14:00:00.000Z', content: '刚刚眼前聊的话' }),
  ];

  const out = formatReviewConversations(records, {
    timeZone: 'Asia/Shanghai',
    names,
    homeSessionId: 'home-1',
    partnerAccounts,
    presentMessageIds: new Set(['msg-home-live-u']),
    channels: WORLD_CHANNEL_REGISTRY,
  })!;

  assert.equal(out.startsWith('【今日对话摘录】\n'), true);
  assert.doesNotMatch(out, /【我的时间】|【你的时间】|刚刚眼前聊的话|已确认发送/);
  const lines = out.split('\n').slice(1);
  assert.deepEqual(lines, [
    '[10:15 家里] 科臻：中午记得吃饭',
    '[10:16 家里] 鲸鲸：好嘞，我去热菜',
    '[14:20 微信] 科臻：下午三点到家 [图片 sha256:abcdef01 image/png 10×10 123字节]',
    '[14:21 微信] 鲸鲸：嗯嗯等你回来',
    '[14:22 微信] 鲸鲸：顺便带瓶可乐（未发出）',
    '[17:30 窗口 side1234] 科臻：帮我查个书名',
    '[20:10 QQ「小李」] 小李：周末去打球吗',
  ]);
});

test('when every non-noise message today is already live in the home session, says so without duplicating', () => {
  const records = [
    rec('u1', { occurredAt: '2026-12-07T13:00:00.000Z', content: '晚饭吃了啥' }),
    rec('a1', { role: 'assistant', occurredAt: '2026-12-07T13:01:00.000Z', content: '吃了面条' }),
  ];
  const out = formatReviewConversations(records, {
    timeZone: 'Asia/Shanghai',
    names,
    homeSessionId: 'home-1',
    presentMessageIds: new Set(['msg-u1', 'msg-a1']),
  });
  assert.equal(out, '【今日对话摘录】\n今天的对话都还在眼前这轮里，没有另外被收起或别的会话里的今日记录。');
});

test('group chat filtering skips quiet groups and keeps only ±2 context around replies, mentions, or quotes', () => {
  const groupA = Array.from({ length: 6 }, (_, i) => rec(`ga-${i}`, {
    sourceSessionId: 'qq-ga', turnId: `qq-ga:${i + 1}`, channel: 'qq', accountId: 'bot',
    conversationType: 'group', conversationId: 'g-quiet', conversationName: '摸鱼闲聊群',
    speakerId: `qq:${100 + i}`, speakerName: `群友${i}`, occurredAt: `2026-12-07T03:0${i}:00.000Z`,
    content: `闲聊第 ${i} 句`,
  }));
  const groupB: ConversationRecord[] = [
    ...Array.from({ length: 9 }, (_, i) => rec(`gb-${i}`, {
      sourceSessionId: 'qq-gb', turnId: i === 4 ? 'qq-gb:hit' : `qq-gb:${i + 1}`, channel: 'qq', accountId: 'bot',
      conversationType: 'group', conversationId: 'g-active', conversationName: '开发群',
      speakerId: `qq:${200 + i}`, speakerName: `路人${i}`, occurredAt: `2026-12-07T04:0${i}:00.000Z`,
      content: i === 4 ? '@bot 脚本在哪' : `开发讨论 ${i}`,
      ...(i === 4 ? { mentionIds: ['qq:bot'] } : {}),
    })),
    // Dedicated QQ group assistant reply carries no channel fields of its own; resolved via channelOf / turnMeta.
    rec('gb-reply', {
      sourceSessionId: 'qq-gb', turnId: 'qq-gb:hit', role: 'assistant',
      occurredAt: '2026-12-07T04:04:30.000Z', content: '我放桌上了',
    }),
  ];
  const groupC: ConversationRecord[] = [
    rec('gc-0', {
      sourceSessionId: 'home-1', channel: 'wechat', accountId: 'wxid_bot', conversationType: 'group',
      conversationId: 'g-wx@chatroom', conversationName: '家庭群', speakerId: 'wechat:u1', speakerName: '表哥',
      occurredAt: '2026-12-07T05:00:00.000Z', content: '今天下雨吗',
    }),
    rec('gc-1', {
      sourceSessionId: 'home-1', channel: 'wechat', accountId: 'wxid_bot', conversationType: 'group',
      conversationId: 'g-wx@chatroom', conversationName: '家庭群', speakerId: 'wechat:u2', speakerName: '姑姑',
      occurredAt: '2026-12-07T05:01:00.000Z',
      content: '对呀【引用 {"id":"99","speakerId":"wechat:wxid_bot","speakerName":"鲸鲸","type":"text"}】\n> 记得带伞',
    }),
  ];

  const out = formatReviewConversations([...groupA, ...groupB, ...groupC], {
    timeZone: 'Asia/Shanghai',
    names,
    homeSessionId: 'home-1',
    channelOf: id => id === 'qq-gb' ? parseChannelKey(JSON.stringify(['qq', 'bot', 'group', 'g-active'])) : undefined,
    channels: WORLD_CHANNEL_REGISTRY,
  })!;

  assert.doesNotMatch(out, /摸鱼闲聊群|闲聊第/);
  assert.doesNotMatch(out, /开发讨论 0|开发讨论 1|开发讨论 7|开发讨论 8/);
  assert.match(out, /\[12:02 QQ群「开发群」\] 路人2：开发讨论 2/);
  assert.match(out, /\[12:04 QQ群「开发群」\] 路人4：@bot 脚本在哪/);
  assert.match(out, /\[12:04 QQ群「开发群」\] 鲸鲸：我放桌上了/);
  assert.match(out, /\[12:06 QQ群「开发群」\] 路人6：开发讨论 6/);
  assert.match(out, /\[13:01 微信群「家庭群」\] 姑姑：对呀【引用 鲸鲸】\n  > 记得带伞/);
});

test('overflow drops earlier low-priority group and non-partner chats first while preserving partner private dialogue', () => {
  const records: ConversationRecord[] = [
    rec('partner-early', {
      channel: 'wechat', conversationType: 'private', conversationId: 'wxid_partner',
      speakerId: 'wechat:wxid_partner', occurredAt: '2026-12-07T02:00:00.000Z', content: '伙伴早上的嘱咐一定要留着',
    }),
    rec('group-mid-hit', {
      sourceSessionId: 'qq-g', channel: 'qq', accountId: 'bot', conversationType: 'group',
      conversationId: 'g1', conversationName: '吵闹群', speakerId: 'qq:9', speakerName: '群友',
      occurredAt: '2026-12-07T04:00:00.000Z', mentionIds: ['qq:bot'], content: '群里占篇幅的聊天 '.repeat(8),
    }),
    rec('friend-mid', {
      sourceSessionId: 'qq-f', channel: 'qq', accountId: 'bot', conversationType: 'private',
      conversationId: '333', speakerId: 'qq:333', speakerName: '同学',
      occurredAt: '2026-12-07T06:00:00.000Z', content: '同学闲聊也要占不少字数 '.repeat(6),
    }),
    rec('partner-late', {
      channel: 'wechat', conversationType: 'private', conversationId: 'wxid_partner',
      speakerId: 'wechat:wxid_partner', occurredAt: '2026-12-07T10:00:00.000Z', content: '晚上记得早点休息',
    }),
  ];

  const out = formatReviewConversations(records, {
    timeZone: 'Asia/Shanghai',
    names,
    homeSessionId: 'home-1',
    partnerAccounts,
    maxChars: 140,
  })!;

  assert.ok(out.length <= 140, `length ${out.length} exceeds 140`);
  assert.match(out, /^【今日对话摘录】\n更早的对话还在归档里，需要时再翻。/);
  assert.doesNotMatch(out, /吵闹群|同学闲聊/);
  assert.match(out, /伙伴早上的嘱咐一定要留着[\s\S]*晚上记得早点休息/);
});

test('end-to-end review attaches compacted home, group snippets, omits live context, tool calls, alarms, and stays absent on quiet days', async t => {
  const requests: GenerateOptions[] = [];
  let script: Array<{ name: string; args: Record<string, unknown> } | undefined> = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('白天聊过要去买草莓。'); return; }
    requests.push(request);
    const next = script.shift();
    if (next) {
      const block = { type: 'tool-call' as const, id: ToolCallId(`${next.name}-${requests.length}`), name: next.name, arguments: JSON.stringify(next.args) };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield* textResponse('记好啦');
  });
  await mountCompaction(ctx, false);
  ctx.tools.register(defineTool({
    name: 'peek_fridge', description: 'test', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    execute: async () => 'TOOL_INTERNAL_FRIDGE_SECRET',
  }));

  const config: WorldConfig = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Shanghai', companionName: '鲸鲸', partnerName: '科臻' };
  const today = formatLocalTime(new Date(), config.timeZone).slice(0, 10);
  const { from, to } = reviewWindow(today, config.timeZone);
  const reviewAt = to - 60_000;
  const worldDir = await mkdtemp(join(tmpdir(), 'dsh-world-review-digest-'));
  t.after(() => rm(worldDir, { recursive: true, force: true }));
  await mkdir(join(worldDir, 'diary'), { recursive: true });
  await mkdir(join(worldDir, 'room'), { recursive: true });
  await writeFile(join(worldDir, 'life.json'), JSON.stringify({
    version: 1, homeSessionId: 'home-e2e',
    review: { at: new Date(reviewAt).toISOString(), day: today },
    alarm: { at: new Date(to + 33 * 3_600_000).toISOString(), note: '', setAt: new Date(from + 2 * 3_600_000).toISOString(), source: 'fallback' },
  }));

  const archive = createArchiveStore({ ...config, root });
  cleanup.push(() => archive.close());
  const sourceArchive = createSourceArchive(ctx, config, archive, () => true);

  const memory = createMemory({
    store: archive.memory,
    timeZone: config.timeZone,
    sources: { diaryDir: join(worldDir, 'diary') },
    visible: () => true,
  });

  const now = { value: new Date(from + 2 * 3_600_000) };
  const timers = fakeTimers(now);
  const lifeStore = createLifeStore(worldDir, config.timeZone);
  const home = (await ctx.agents.create({ sessionId: SessionId('home-e2e'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const host: LifeHost = {
    createSession: async () => home.id,
    workspace: async () => ({ id: 'ws-1', sessionIds: [home.id], attachSession: async () => {} }),
    resolveAgent: async id => ctx.agents.get(SessionId(id)),
    isArchived: () => false,
    rename: async () => {},
    origin: () => 'http://127.0.0.1:0',
  };
  const life = createLifeRuntime({
    ctx,
    config,
    options: { worldDir, roomDir: join(worldDir, 'room'), diaryDir: join(worldDir, 'diary'), selfFile: join(worldDir, 'room', '我.md'), schedule: () => ({ review: '23:59', wake: '09:00' }), timeZone: config.timeZone },
    store: lifeStore,
    host,
    clock: () => now.value,
    timers,
    alarmJitter: () => 0,
    reviewHasConversations: memory.hasConversations,
    reviewConversations: (winFrom, winTo, present, homeSessionId) => formatReviewConversations(memory.conversationsBetween(winFrom, winTo), {
      timeZone: config.timeZone,
      names: { companion: '鲸鲸', partner: '科臻' },
      homeSessionId,
      partnerAccounts,
      presentMessageIds: present,
      channelOf: id => parseChannelKey(archive.channelKey(id)),
      channels: WORLD_CHANNEL_REGISTRY,
    }),
  });
  await life.start();
  cleanup.push(() => life.stop());

  // Turn 1 in home (uses a tool, then compacts away during the day).
  script = [{ name: 'peek_fridge', args: {} }];
  home.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '白天第一句：晚上买草莓吗 ' + '补充闲聊 '.repeat(80) }] }));
  await home.whenIdle();
  await ctx.sessions.flush(home.session);
  await sourceArchive.schedule(home.id);
  assert.ok(await ctx.compaction.compactNow(home, new AbortController().signal));

  // Turn 2 in home (remains live on home surface at review time).
  home.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '睡前这句还在眼前' }] }));
  await home.whenIdle();
  await ctx.sessions.flush(home.session);
  await sourceArchive.schedule(home.id);

  // Separate noisy QQ group + hit archived into the same day.
  archive.bindChannelSession(JSON.stringify(['qq', 'bot', 'group', '999']), 'qq-group-999');
  const qAt = (offsetMinutes: number) => new Date(from + 16 * 3_600_000 + offsetMinutes * 60_000).toISOString();
  await archive.commitRecords([
    rec('q0', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:1', channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '999', conversationName: '周末群', speakerId: 'qq:1', speakerName: '阿明', occurredAt: qAt(0), content: '完全无关的群灌水0' }),
    rec('q1', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:2', channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '999', conversationName: '周末群', speakerId: 'qq:2', speakerName: '小红', occurredAt: qAt(1), content: '群消息1' }),
    rec('q2', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:3', channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '999', conversationName: '周末群', speakerId: 'qq:2', speakerName: '小红', occurredAt: qAt(2), content: '群消息2' }),
    rec('q3', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:4', channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '999', conversationName: '周末群', speakerId: 'qq:3', speakerName: '小张', mentionIds: ['qq:bot'], occurredAt: qAt(3), content: '@bot 周末来吗' }),
    rec('q4', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:4', role: 'assistant', occurredAt: new Date(Date.parse(qAt(3)) + 30_000).toISOString(), content: '看天气情况呀' }),
    rec('q5', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:5', channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '999', conversationName: '周末群', speakerId: 'qq:3', speakerName: '小张', occurredAt: qAt(4), content: '行，周六再说' }),
    rec('q6', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:6', channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '999', conversationName: '周末群', speakerId: 'qq:1', speakerName: '阿明', occurredAt: qAt(5), content: '群消息6' }),
    rec('q7', { sourceSessionId: 'qq-group-999', turnId: 'qq-group-999:7', channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: '999', conversationName: '周末群', speakerId: 'qq:1', speakerName: '阿明', occurredAt: qAt(6), content: '完全无关的群灌水7' }),
  ]);

  // Trigger review for today (23:59 Asia/Shanghai).
  timers.advance(reviewAt - now.value.getTime());
  await life.settled();
  await home.whenIdle();

  const reviewMsg = requests.at(-1)!.messages.filter(m => m.source?.kind === 'dsh-world-life').at(-1)!;
  const reviewText = reviewMsg.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  assert.match(reviewText, /不必用 memory_find 重查今天的记录/);
  assert.match(reviewText, /【今日对话摘录】/);
  assert.match(reviewText, /\[\d{2}:\d{2} 家里\] 科臻：白天第一句：晚上买草莓吗/);
  assert.match(reviewText, /\[16:03 QQ群「周末群」\] 小张：@bot 周末来吗/);
  assert.match(reviewText, /\[16:03 QQ群「周末群」\] 鲸鲸：看天气情况呀/);
  assert.doesNotMatch(reviewText, /睡前这句还在眼前/, 'live home messages stay out of the appended digest');
  assert.doesNotMatch(reviewText, /TOOL_INTERNAL_FRIDGE_SECRET|peek_fridge|完全无关的群灌水0|完全无关的群灌水7/);

  // Next day (quiet, zero records and zero activity): sends quiet review with no digest block.
  timers.advance(24 * 3_600_000);
  await life.settled();
  await home.whenIdle();
  const quietMsg = requests.at(-1)!.messages.filter(m => m.source?.kind === 'dsh-world-life').at(-1)!;
  const quietText = quietMsg.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  assert.match(quietText, /今天挺清静/);
  assert.doesNotMatch(quietText, /今日对话摘录/);
});
