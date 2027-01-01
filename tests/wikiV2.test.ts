import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createMemory } from 'dsh-world-core/internal/memory';
import { createHistory, GROUP_PRIVACY } from 'dsh-world-core/internal/history';
import { extractLinks } from 'dsh-world-core/internal/memoryStore';
import { memoryTools } from 'dsh-world-core/internal/memoryTools';
import { autoRecall, wikiAutoRecall } from 'dsh-world-core/internal/memoryRecall';
import {
  formatWikiLint,
  parseWikiPage,
  wikiBackrefs,
  wikiCurrentPicture,
  wikiLint,
  wikiSection,
  wikiTriggerEntries,
} from 'dsh-world-core/internal/wiki';
import type { AuthorDoc } from 'dsh-world-core/internal/memoryFiles';
import { createWorldRuntime } from '../src/index.ts';
import { hostFixture, textResponse } from './hostFixture.ts';
import { record } from './fixtures.ts';

const doc = (title: string, content: string, timeMs = 0): AuthorDoc => ({
  title,
  content,
  timeMs,
  ref: `m1.wiki-${title}`,
  sourceId: `wiki:${title}.md`,
  kind: 'wiki',
  time: '2026-12-01T00:00:00+08:00',
  timeBasis: 'fileObserved',
  path: `/tmp/${title}.md`,
  links: extractLinks(content),
  pages: [],
});

test('parseWikiPage, wikiSection, wikiCurrentPicture, and wikiTriggerEntries handle frontmatter and aliases', () => {
  const partnerRaw = [
    '---',
    'title: 阿明',
    'aliases: [小明, 明哥]',
    'kind: partner',
    'status: 进行中',
    'updated: 2026-12-20',
    '---',
    '',
    '## 当前状态',
    '- 正在准备下周的演讲。',
    '',
    '## 偏好与约定',
    '- 喜欢冰美式，不加糖。',
  ].join('\n');
  const parsed = parseWikiPage(partnerRaw);
  assert.deepEqual(parsed.meta, {
    title: '阿明',
    aliases: ['小明', '明哥'],
    kind: 'partner',
    status: '进行中',
    updated: '2026-12-20',
  });
  assert.equal(wikiSection(partnerRaw, '当前状态'), '- 正在准备下周的演讲。');
  assert.equal(wikiSection(partnerRaw, '不存在'), undefined);

  const threadRaw = [
    '---',
    'kind: thread',
    'status: 进行中',
    'updated: 2026-12-25',
    '---',
    '## 当前状态',
    '还在等回复 [mem:m1.abc_1]。',
  ].join('\n');
  const doneRaw = [
    '---',
    'kind: thread',
    'status: 已完成',
    '---',
    '## 当前状态',
    '不该出现在当前画像里。',
  ].join('\n');
  const nowMs = Date.parse('2026-12-29T00:00:00Z');
  const pages = [
    doc('阿明', partnerRaw, nowMs),
    doc('租房', threadRaw, nowMs),
    doc('旧事', doneRaw, nowMs),
    doc('目录', '- [[阿明]]｜咖啡与演讲\n- [[租房]]｜城西看房'),
  ];
  const picture = wikiCurrentPicture(pages, 1200, nowMs)!;
  assert.match(picture, /【上次整理的近况和进行中的事】/);
  assert.match(picture, /### \[\[阿明\]\]（伙伴）\n- 正在准备下周的演讲。/);
  assert.match(picture, /### \[\[租房\]\]（进行中）\n还在等回复/);
  assert.doesNotMatch(picture, /不该出现在当前画像里/);

  const triggers = wikiTriggerEntries(pages);
  const ming = triggers.filter(entry => entry.title === '阿明');
  assert.deepEqual(ming.map(entry => entry.term).sort(), ['小明', '明哥', '阿明']);
  assert.equal(ming[0]!.hint, '咖啡与演讲');
  assert.deepEqual(wikiBackrefs('m1.abc_1', pages), ['租房']);
  assert.deepEqual(extractLinks('引用：memory:m1.old-ref\n参见 [mem:m1.new_ref]'), ['m1.old-ref', 'm1.new_ref']);
});

test('wikiLint flags relative dates, oversized pages, and stale active threads', () => {
  const nowMs = Date.parse('2026-12-29T00:00:00Z');
  const pages = [
    doc('日常', '## 当前状态\n- 昨天去了海边。' + '字'.repeat(6005), nowMs),
    doc('租房', '---\nkind: thread\nstatus: 进行中\nupdated: 2026-11-01\n---\n还没敲定。', nowMs),
    doc('目录', '- [[日常]]\n- [[租房]]', nowMs),
  ];
  const report = wikiLint(pages, undefined, nowMs);
  assert.deepEqual(report.relativeDates, ['日常']);
  assert.deepEqual(report.oversized, ['日常']);
  assert.deepEqual(report.staleThreads, ['租房']);
  const text = formatWikiLint(pages, undefined, nowMs)!;
  assert.match(text, /含相对日期.*日常/);
  assert.match(text, /超过 6000 字.*日常/);
  assert.match(text, /超过 14 天未更新.*租房/);
});

test('wikiCurrentPicture protects partner budget against noisy active threads and matchWikiTriggers respects ASCII word boundaries', async () => {
  const { matchWikiTriggers } = await import('dsh-world-core/internal/memoryRecall');
  const nowMs = Date.parse('2026-12-29T00:00:00Z');
  const partner = doc('阿明', [
    '---',
    'kind: partner',
    '---',
    '## 当前状态',
    '- 2026-12-27：PARTNER_STATE_RECENT',
    '- 2026-10-01：PARTNER_STATE_STALE',
    '## 偏好与约定',
    '- PARTNER_PREF_PROTECTED',
  ].join('\n'), nowMs);
  const staleThread = doc('旧事项', [
    '---',
    'kind: thread',
    'status: 进行中',
    'updated: 2026-11-01',
    '---',
    '## 当前状态',
    '- STALE_THREAD_MUST_SKIP',
  ].join('\n'), nowMs);
  const noisyThreads = Array.from({ length: 12 }, (_, i) => doc(`事项${i}`, [
    '---',
    'kind: thread',
    'status: 进行中',
    'updated: 2026-12-28',
    '---',
    '## 当前状态',
    '- ' + '很长的线程进度'.repeat(30),
  ].join('\n'), nowMs - i * 1000));
  const picture = wikiCurrentPicture([partner, staleThread, ...noisyThreads], 1200, nowMs)!;
  assert.match(picture, /上次整理的近况和进行中的事/);
  assert.match(picture, /PARTNER_STATE_RECENT/);
  assert.doesNotMatch(picture, /PARTNER_STATE_STALE/);
  assert.doesNotMatch(picture, /STALE_THREAD_MUST_SKIP/);
  assert.match(picture, /PARTNER_PREF_PROTECTED/);
  assert.ok(Array.from(picture).length <= 1300, 'bounded even with many threads');

  // Regression: partner-only picture with no threads must still respect maxChars (fixed conv-44 7589-char bug).
  const hugePartner = doc('阿明', `---\nkind: partner\n---\n## 当前状态\n${'- 2026-12-28：很长的近况记录\n'.repeat(200)}`, nowMs);
  const capped = wikiCurrentPicture([hugePartner], 1200, nowMs)!;
  assert.ok(Array.from(capped).length <= 1250, `partner-only picture must respect maxChars, got ${capped.length}`);

  const entries = [{ term: 'Max', title: 'Max（狗）', hint: '领养的狗' }];
  assert.equal(matchWikiTriggers('What is the maximum limit?', entries).length, 0);
  assert.equal(matchWikiTriggers("How old is Max's collar?", entries)[0]?.title, 'Max（狗）');
});

test('turn-aware memory_find, wikiRefs, compactFind metadata, alias wiki_open, and wikiAutoRecall work together', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-wiki-v2-'));
  const diaryDir = join(root, 'room', '日记');
  const wikiDir = join(root, 'room', '认识');
  await mkdir(diaryDir, { recursive: true });
  await mkdir(wikiDir, { recursive: true });
  const store = createArchiveStore({ root, worldId: 'fish', timeZone: 'Asia/Seoul', agentPreset: 'companion' });
  const memory = createMemory({ store: store.memory, timeZone: 'Asia/Seoul', sources: { diaryDir, wikiDir }, visible: () => true });
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });

  await store.commitRecords([
    record('s1', { sourceSessionId: 'chat-a', turnId: 'chat-a:1', sourceSeq: 1, content: '积分快满 300 了', occurredAt: '2026-12-01T10:00:00Z' }),
    record('s2', { sourceSessionId: 'chat-a', turnId: 'chat-a:1', sourceSeq: 2, content: '下周去丝芙兰兑换', occurredAt: '2026-12-01T10:00:10Z' }),
    record('s3', { sourceSessionId: 'chat-b', turnId: 'chat-b:1', sourceSeq: 1, content: '只提到积分 200', occurredAt: '2026-12-02T10:00:00Z' }),
  ]);
  const [seed] = (await memory.find({ kinds: ['conversation'], query: '丝芙兰' })).items;
  await writeFile(join(wikiDir, '阿明.md'), [
    '---',
    'aliases: [明哥]',
    'kind: partner',
    '---',
    '## 当前状态',
    `正在攒积分 [mem:${seed!.ref}]。`,
  ].join('\n'));
  await writeFile(join(wikiDir, '目录.md'), '- [[阿明]]｜积分与咖啡');

  // Alias-aware wiki_open + section slice
  const opened = await memory.wiki.open({ title: '明哥', section: '当前状态' });
  assert.equal(opened.title, '阿明');
  assert.match(opened.content, /正在攒积分/);

  // Turn-aware multi-word find + compactFind fields + wikiRefs
  const findTool = memoryTools(memory, () => true).find(tool => tool.name === 'memory_find')!;
  const found = JSON.parse(await findTool.execute({ query: '积分 丝芙兰', kinds: ['conversation'] } as never, {} as never) as string);
  assert.equal(found.items[0].turnId, 'chat-a:1');
  assert.equal(found.items[0].session, 'chat-a');
  assert.equal(found.items[0].missing, undefined);
  assert.equal(found.items[0].matchedInTurn, true);
  assert.deepEqual(found.items.find((item: { turnId: string; text: string }) => item.turnId === 'chat-a:1' && item.text.includes('丝芙兰')).wikiRefs, ['阿明']);
  assert.equal(found.items.at(-1).turnId, 'chat-b:1');
  assert.deepEqual(found.items.at(-1).missing, ['丝芙兰']);

  // Wiki-first auto-recall emits pointer lines and preserves GROUP_PRIVACY
  const entries = await memory.wiki.triggers();
  const recall = await wikiAutoRecall('明哥今天怎么样', entries, undefined, memory, undefined, true);
  assert.match(recall!, /提到「明哥」→ \[\[阿明\]\]（积分与咖啡），可用 wiki_open 查看/);
  assert.ok(recall!.includes(GROUP_PRIVACY));

  const manualRecall = await autoRecall(memory, '正在攒积分');
  assert.match(manualRecall, /认识页《阿明》[^\n]*正在攒积分/, 'manual recall keeps the wiki page title with its excerpt');
});

test('loadRecentMessages skips present surface IDs before slicing so long sessions still backfill history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-history-skip-'));
  const store = createArchiveStore({ root, worldId: 'fish', timeZone: 'UTC', agentPreset: 'companion' });
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  await store.commitRecords([
    record('old-1', { sourceSessionId: 'earlier', turnId: 'earlier:1', sourceSeq: 1, content: 'OLD_CROSS_SESSION_1', occurredAt: '2026-12-01T01:00:00Z' }),
    record('old-2', { sourceSessionId: 'earlier', turnId: 'earlier:1', sourceSeq: 2, content: 'OLD_CROSS_SESSION_2', occurredAt: '2026-12-01T02:00:00Z' }),
    record('cur-1', { sourceSessionId: 'current', turnId: 'current:1', sourceSeq: 1, content: 'CURRENT_1', occurredAt: '2026-12-01T03:00:00Z' }),
    record('cur-2', { sourceSessionId: 'current', turnId: 'current:1', sourceSeq: 2, content: 'CURRENT_2', occurredAt: '2026-12-01T04:00:00Z' }),
  ]);
  const history = createHistory(store);
  const loaded = await history.loadRecentMessages(2, () => true, new Set(['cur-1', 'cur-2']));
  assert.deepEqual(loaded.map(item => item.content), ['OLD_CROSS_SESSION_2', 'OLD_CROSS_SESSION_1']);
});

test('historyDelta does not commit watermark when a step is aborted before user/message is logged', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    requests.push(request);
    yield* textResponse('ok');
  });
  const store = createArchiveStore({ root, worldId: 'fish', timeZone: 'UTC', agentPreset: 'companion' });
  const world = createWorldRuntime(ctx, { worldId: 'fish', agentPreset: 'companion', timeZone: 'UTC' }, store, {
    prompt: { names: { companion: '小鱼', partner: '伙伴' } },
    isHome: () => true,
  });
  await world.start();
  cleanup.push(() => world.stop().finally(() => store.close()));

  const { agent } = await ctx.agents.create({ sessionId: SessionId('delta-abort'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] }));
  await agent.whenIdle();
  await world.flush();

  await store.commitRecords([
    record('elsewhere-1', { sourceSessionId: 'wx-chat', turnId: 'wx-chat:1', sourceSeq: 1, content: 'DELTA_MUST_SURVIVE_ABORT', occurredAt: new Date().toISOString() }),
  ]);
  // Abort before the message is written to the session log.
  const abortOnce = ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    abortOnce();
    return { kind: 'abort', reason: 'cancelled' } as never;
  });
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'aborted' }] }));
  await agent.whenIdle();

  // Next successful turn must still receive the uncommitted delta.
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'after abort' }] }));
  await agent.whenIdle();
  const lastText = requests.at(-1)!.messages.flatMap(m => m.content).filter(b => b.type === 'text').map(b => b.text).join('\n');
  assert.match(lastText, /DELTA_MUST_SURVIVE_ABORT/);
});
