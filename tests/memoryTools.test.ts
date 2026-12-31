import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createMemory, normalizeFind, type MemoryService } from 'dsh-world-core/internal/memory';
import { excerptOf } from 'dsh-world-core/internal/memoryStore';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { record } from './fixtures.ts';
import { NO_LITERAL_MATCH } from 'dsh-world-core/internal/memoryTools';
import { GROUP_PRIVACY } from 'dsh-world-core/internal/history';
import { createRecallTriggers, recallQuery, recallExcerpt, DEFAULT_RECALL_TRIGGERS } from 'dsh-world-core/internal/memoryRecall';
import { WORLD_CHANNEL_REGISTRY } from '../src/channels.ts';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Seoul' };
const names = { companion: '小鱼', partner: '伙伴' };
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const toolNames = (request: GenerateOptions) => request.tools?.map(tool => tool.name) ?? [];
const memoryToolNames = (request: GenerateOptions) => toolNames(request).filter(name => name.startsWith('memory_'));
const create = async (ctx: Awaited<ReturnType<typeof hostFixture>>['ctx'], id: string, preset = 'companion') => (await ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: preset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
async function* call(name: string, args: object, id = `${name}-call`): AsyncIterable<StreamChunk> {
  const block = { type: 'tool-call' as const, id: ToolCallId(id), name, arguments: JSON.stringify(args) };
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments };
  yield { type: 'block-end', index: 0, block };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}
const lastToolResult = (request: GenerateOptions) => request.messages.filter(message => message.role === 'tool').at(-1)?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') ?? '';

async function setup(t: test.TestContext, script: (request: GenerateOptions, index: number) => AsyncIterable<StreamChunk>, options: { inWorkspace?: (id: string) => boolean; memory?: (real: MemoryService) => MemoryService; partnerAccounts?: ReadonlySet<string>; memoryEnabled?: () => boolean; autoRecall?: boolean; autoRecallEnabled?: () => boolean; wiki?: boolean } = {}) {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return script(request, requests.length - 1); });
  const store = createArchiveStore({ ...config, root });
  const room = join(root, 'room'); await mkdir(room, { recursive: true });
  const wikiDir = join(room, '认识');
  if (options.wiki) await mkdir(wikiDir, { recursive: true });
  const real = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { diaryDir: join(room, '日记'), ...(options.wiki ? { wikiDir } : {}) }, visible: () => true });
  const service = options.memory?.(real) ?? real;
  const world = createWorldRuntime(ctx, config, store, { prompt: { names }, channels: WORLD_CHANNEL_REGISTRY, isHome: () => false, ...(options.inWorkspace ? { inWorkspace: options.inWorkspace } : {}), memory: service, ...(options.memoryEnabled ? { memoryEnabled: options.memoryEnabled } : {}), ...(options.autoRecall ? { recallTriggers: createRecallTriggers(join(root, 'memory-triggers.json')), ...(options.autoRecallEnabled ? { autoRecallEnabled: options.autoRecallEnabled } : {}) } : {}), ...(options.partnerAccounts ? { partnerAccounts: () => options.partnerAccounts! } : {}) });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  return { ctx, store, world, requests, errors, room, memory: real };
}

test('the memory tools reach every world session with no life line at all, not other presets, and a lookup goes end to end', async t => {
  const s = await setup(t, (request, index) => index === 0 ? call('memory_find', { query: '潮汐' }) : index === 1 ? call('memory_read', { ref: JSON.parse(lastToolResult(request)).items[0].ref }) : textResponse('好'));
  await s.store.commitRecords([record('a1', { role: 'user', speakerName: '老周', occurredAt: '2026-11-26T12:00:00Z', content: '我们聊过潮汐', sourceSessionId: 'earlier', turnId: 'earlier:1' })]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests[0]!), ['memory_find', 'memory_image', 'memory_read']);
  const find = s.requests[0]!.tools!.find(tool => tool.name === 'memory_find')!;
  assert.equal(
    find.description,
    [
      'Search past conversations, diary entries, and wiki pages. ',
      'When the user mentions past events, people, preferences, or promises—or before making a past-claim or denial (e.g., "从没", "没有", "第一次", "不记得", "以前说过") or asking the user to remind you—call this tool immediately before replying; not recalling does not mean it never happened. ',
      'Pass 1 to 5 space-separated terms in query (multi-word chat matching also counts words split across the same turn; session and turnId are returned so you can pull the full turn), or omit both query and feeling to browse by time or kind. ',
      'Use feeling only when you want a diary by its optional feeling cues (1 to 5 space-separated terms); a cue can match even without a body keyword hit. Use memory_read for the full original text. ',
      'Each call returns at most 8 results; follow nextCursor when more remain, and for list/count questions ("all", "which", "how many") also check kinds: ["wiki"] or a follow-up query instead of stopping at the first few hits.',
    ].join(''),
  );
  const properties = (find.parameters as { properties: Record<string, unknown> }).properties;
  const query = properties.query as { type: string; description: string };
  assert.equal(query.type, 'string');
  assert.match(query.description, /\{"query":"[^"]+ [^"]+"\}/);
  assert.ok(!('limit' in properties), 'the page size belongs to the program, so the schema never offers limit');
  assert.deepEqual((properties.role as { enum: string[] }).enum, ['user', 'assistant']);
  const found = JSON.parse(lastToolResult(s.requests[1]!));
  assert.equal(found.items[0].kind, 'conversation'); assert.equal(found.coverage, undefined, 'a ready index adds nothing to the result'); assert.equal(found.items[0].text, '我们聊过潮汐');
  const read = JSON.parse(lastToolResult(s.requests[2]!));
  assert.equal(read.content, '我们聊过潮汐');
  assert.deepEqual([found.items[0].time, read.time], ['2026-11-26 21:00:00+09:00', '2026-11-26 21:00:00+09:00']);
  assert.deepEqual([found.items[0].who, read.who], ['老周', '老周']);
  const other = await create(s.ctx, 'elsewhere', 'other');
  other.followup(user('hi')); await other.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests.at(-1)!), []);
  assert.equal(s.errors.length, 0);
});

test('memory_find accepts an optional diary feeling cue through the host tool and returns a readable ref', async t => {
  const diary = '把没布置完的小屋给人看。\n<!-- 感受：松了口气｜不用辩解 -->';
  const s = await setup(t, (request, index) => {
    if (index === 0) return call('memory_find', { query: '今天的话题', feeling: '不用辩解' });
    if (index === 1) return call('memory_read', { ref: JSON.parse(lastToolResult(request)).items[0]?.ref });
    return textResponse('好');
  });
  const dir = join(s.room, '日记');
  await mkdir(dir);
  await writeFile(join(dir, '2026-10-09.md'), diary);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  const find = s.requests[0]!.tools!.find(tool => tool.name === 'memory_find')!;
  const schema = find.parameters as { properties: Record<string, unknown>; required?: string[] };
  assert.equal((schema.properties.feeling as { type?: string }).type, 'string');
  assert(!schema.required?.includes('feeling'));
  assert.match(find.description!, /Use feeling only when you want a diary by its optional feeling cues/);
  const [matched] = JSON.parse(lastToolResult(s.requests[1]!)).items;
  assert.equal(matched.matchedFeeling, '松了口气｜不用辩解');
  assert.match(matched.excerpt, /没布置完的小屋/);
  assert.equal(JSON.parse(lastToolResult(s.requests[2]!)).content, diary);
  assert.deepEqual(s.errors, []);
});

test('her memory block names the partner’s own WeChat as the partner and, with her memory tools, says how to reach further back', async t => {
  const s = await setup(t, () => textResponse('好'), { partnerAccounts: new Set(['wechat:wxid_partner']) });
  await s.store.commitRecords([record('w1', { role: 'user', channel: 'wechat', accountId: 'wxid_me', conversationId: 'wxid_partner', conversationType: 'private', conversationName: 'viva', speakerId: 'wechat:wxid_partner', speakerName: 'viva', content: '微信上说的', sourceSessionId: 'chat', turnId: 'chat:1' }),
    record('w2', { role: 'assistant', content: '嗯', sourceSessionId: 'chat', turnId: 'chat:1' })]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  const block = JSON.stringify(s.requests[0]!.messages.filter(message => message.source?.kind === 'dsh-world-history'));
  assert.match(block, /\\"role\\":\\"伙伴\\",\\"time\\":\\"[^"\\]+\\",\\"via\\":\\"微信\\"/);
  assert.ok(!block.includes('viva'));
  assert.match(block, /但都还在长期记忆里：[^"]*memory_find 找到原话再说/);
});

test('invalid arguments and unreadable refs come back as tool errors, not as empty results', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_find', { kinds: ['nowhere'] }) : index === 1 ? call('memory_read', { ref: 'nonsense' }) : textResponse('好'));
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  assert.match(lastToolResult(s.requests[1]!), /kinds 只能是/);
  assert.match(lastToolResult(s.requests[2]!), /引用无效/);
});

test('after a source changes, both pagination and the old reference tell how to start again', async t => {
  let ref: string;
  const s = await setup(t, (request, index) => {
    if (index === 0) return call('memory_find', {});
    if (index === 1) {
      const page = JSON.parse(lastToolResult(request));
      ref = page.items[0].ref;
      return (async function* () {
        await s.store.updateRecord('second', () => ({ content: '改过了' }));
        yield* call('memory_find', { cursor: page.nextCursor }, 'older');
      })();
    }
    if (index === 2) return call('memory_read', { ref });
    return textResponse('好');
  });
  await s.store.commitRecords([
    record('first', { occurredAt: '2026-11-25T12:00:00Z' }), record('second', { occurredAt: '2026-11-26T12:00:00Z' }),
    ...Array.from({ length: 8 }, (_, i) => record(`older${i}`, { occurredAt: `2026-11-0${i + 1}T12:00:00Z` })),
  ]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  assert.match(lastToolResult(s.requests[2]!), /去掉 cursor.*重新/);
  assert.doesNotMatch(lastToolResult(s.requests[2]!), /cursorExpired/);
  assert.match(lastToolResult(s.requests[3]!), /memory_find.*新 ref/);
  assert.doesNotMatch(lastToolResult(s.requests[3]!), /sourceChanged/);
});

test('leaving the workspace removes the tools, and a lookup that is waiting while the session leaves returns nothing', async t => {
  let inside = true; let release!: () => void; let entered!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_find', { query: '秘密' }) : textResponse('好'), {
    inWorkspace: id => id === 'chat' && inside,
    memory: real => ({ ...real, findText: async (input, turnId) => { const page = await real.findText(input, turnId); entered(); await gate; return page; } }),
  });
  await s.store.commitRecords([record('a1', { content: '一个秘密', sourceSessionId: 'chat' })]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('找找')); await reached; // the lookup has run and is waiting
  inside = false; release(); await agent.whenIdle();
  const result = lastToolResult(s.requests[1]!);
  assert.match(result, /会话不在世界工作区内/); assert.ok(!result.includes('一个秘密'));
  agent.followup(user('再来')); await agent.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests.at(-1)!), [], 'the schemas are gone as well');
});

test('stopping the world takes the tools away and starting again registers them once', async t => {
  const s = await setup(t, () => textResponse('好'));
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('一')); await agent.whenIdle();
  assert.equal(memoryToolNames(s.requests.at(-1)!).length, 3);
  await s.world.stop();
  agent.followup(user('二')); await agent.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests.at(-1)!), []);
  const again = createWorldRuntime(s.ctx, config, s.store, { prompt: { names }, isHome: () => false, memory: s.memory });
  await again.start();
  const reopened = await create(s.ctx, 'chat-2');
  for (const text of ['三', '四']) { reopened.followup(user(text)); await reopened.whenIdle(); }
  agent.followup(user('五')); await agent.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests.at(-1)!), ['memory_find', 'memory_image', 'memory_read'], 'once, not twice');
  await again.stop();
});

test('a lookup returns complete items, always eight per page whatever limit the caller sends, and says exactly how many are left', async t => {
  const s = await setup(t, (request, index) => {
    if (index === 0) return call('memory_find', { query: '潮汐' });
    if (index === 1) return call('memory_find', { query: '潮汐', limit: 3, cursor: JSON.parse(lastToolResult(request)).nextCursor }, 'find-1');
    return textResponse('好');
  });
  const content = `潮汐${'很长'.repeat(300)}。最后一句。`;
  await s.store.commitRecords(Array.from({ length: 12 }, (_, i) => record(`b${i}`, { content, sourceSessionId: 'earlier', turnId: `earlier:${i}` })));
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  const found = JSON.parse(lastToolResult(s.requests[1]!));
  const rest = JSON.parse(lastToolResult(s.requests[2]!));
  assert.deepEqual([found, rest].map(page => [page.items.length, page.remaining]), [[8, 4], [4, 0]]);
  assert.ok(found.nextCursor);
  assert.match(found.note, /还有 4 条.*cursor/);
  assert.equal(rest.nextCursor, undefined);
  assert.equal(rest.note, undefined);
  assert.equal(found.items[0].text, content);
  const all = await s.memory.find({ query: '潮汐' });
  assert.deepEqual([...found.items, ...rest.items].map((item: { ref: string }) => item.ref), all.items.map(item => item.ref), 'page by page, nothing repeated or skipped');
  const legacy = await s.memory.findText({ query: '潮汐', limit: 3 });
  assert.deepEqual([legacy.items.length, legacy.remaining], [8, 4], 'a limit from an older caller changes nothing');
  for (const key of ['sourceId', 'timeBasis', 'current', 'search']) assert.ok(!(key in found.items[0]) && !(key in found), key);
});

test('memory_find isolates the requested chat role before its fixed eight-result limit', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_find', { query: '潮汐', role: 'user' }) : textResponse('好'));
  await s.store.commitRecords(Array.from({ length: 24 }, (_, i) => record(`mixed${i}`, {
    sourceSessionId: 'past', turnId: `past:${i}`, role: i < 11 ? 'user' : 'assistant',
    occurredAt: new Date(Date.parse('2026-10-22T12:00Z') + i * 60000).toISOString(), content: `潮汐 ${i}`,
  })));
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  const found = JSON.parse(lastToolResult(s.requests[1]!));
  assert.equal(found.remaining, 3);
  assert.deepEqual(found.items.map((item: { text: string }) => item.text), Array.from({ length: 8 }, (_, i) => `潮汐 ${10 - i}`));
});

test('what was said in the turn under way is not found again while it lasts, and is found from the next turn on', async t => {
  const s = await setup(t, (_request, index) => index % 2 === 0 ? call('memory_find', { query: '老周' }) : textResponse('好'));
  // The partner's words of this turn, archived as they arrived, and the time she first heard of him.
  await s.store.commitRecords([
    record('n1', { content: '今晚跟老周吃火锅去了', sourceSessionId: 'chat', turnId: 'chat:1', role: 'user', occurredAt: '2026-11-26T12:25:00.000Z' }),
    record('o1', { content: '老周是我大学室友', sourceSessionId: 'chat', turnId: 'chat:0', role: 'user', occurredAt: '2026-11-02T14:24:00.000Z' }),
  ]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('你看')); await agent.whenIdle();
  assert.deepEqual(JSON.parse(lastToolResult(s.requests[1]!)).items.map((item: { text: string }) => item.text), ['老周是我大学室友']);
  agent.followup(user('再看')); await agent.whenIdle();
  assert.deepEqual(JSON.parse(lastToolResult(s.requests[3]!)).items.map((item: { text: string }) => item.text), ['今晚跟老周吃火锅去了', '老周是我大学室友']);
  assert.equal(s.errors.length, 0);
});

test('several words come back best first, and a partial match says which words it lacks', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_find', { query: '老周 火锅' }) : index === 1 ? call('memory_find', { query: '吃 鱼' }) : textResponse('好'));
  await s.store.commitRecords([
    record('m1', { content: '老周说想你', sourceSessionId: 'earlier', turnId: 'earlier:2', occurredAt: '2026-11-26T12:00:00.000Z' }),
    record('m2', { content: '和老周吃火锅', sourceSessionId: 'earlier', turnId: 'earlier:1', occurredAt: '2026-11-01T12:00:00.000Z' }),
  ]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  assert.deepEqual(JSON.parse(lastToolResult(s.requests[1]!)).items.map((item: { text: string; missing?: string[] }) => [item.text, item.missing]), [['和老周吃火锅', undefined], ['老周说想你', ['火锅']]]);
  assert.deepEqual(JSON.parse(lastToolResult(s.requests[2]!)).items.map((item: { text: string; missing?: string[] }) => [item.text, item.missing]), [['和老周吃火锅', ['鱼']]], 'one word right of two is still found, and says so');
  assert.equal(s.errors.length, 0);
});

test('a multiword lookup returns the full line, including evidence near the end', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_find', { query: 'Spotify playlist' }) : textResponse('好'));
  const content = `I want a new playlist. ${'Here are some ideas. '.repeat(11)}I have 20 playlists on Spotify already. ${'Then we talked. '.repeat(15)}`;
  await s.store.commitRecords([record('m1', { content, sourceSessionId: 'earlier', turnId: 'earlier:1' })]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  const [{ text }] = JSON.parse(lastToolResult(s.requests[1]!)).items as { text: string }[];
  assert.equal(text, content);
});

test('words that find nothing distinguish literal misses, empty windows, and dates before the earliest record', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_find', { query: '房子' })
    : index === 1 ? call('memory_find', { kinds: ['diary'] })
      : index === 2 ? call('memory_find', { from: '2025-01-01T00:00:00+09:00', to: '2025-01-02T00:00:00+09:00' })
        : textResponse('好'));
  await s.store.commitRecords([record('b1', { content: '他说周六去看城西那套两居室', sourceSessionId: 'earlier', turnId: 'earlier:1' })]);
  const agent = await create(s.ctx, 'chat');
  agent.followup(user('想想')); await agent.whenIdle();
  assert.deepEqual(JSON.parse(lastToolResult(s.requests[1]!)), { items: [], remaining: 0, note: NO_LITERAL_MATCH });
  assert.deepEqual(JSON.parse(lastToolResult(s.requests[2]!)), { items: [], remaining: 0, note: '这段时间里没有对应的聊天、日记或认识页记录。' });
  assert.match(JSON.parse(lastToolResult(s.requests[3]!)).note, /早于记忆库最早一条/);
});

test('in a group what she finds and reads is still hers, and comes with the reminder that it is not for telling there (#71)', async t => {
  const s = await setup(t, (request, index) => index % 3 === 0 ? call('memory_find', { query: '两居室' }) : index % 3 === 1 ? call('memory_read', { ref: JSON.parse(lastToolResult(request)).items[0].ref }) : textResponse('好'));
  await s.store.commitRecords([record('b1', { content: '他说周六去看城西那套两居室', sourceSessionId: 'home', turnId: 'home:1' })]);
  s.store.bindChannelSession(JSON.stringify(['wechat', 'bot', 'group', 'family@chatroom']), 'family');
  const group = await create(s.ctx, 'family');
  group.followup(user('他最近在忙啥')); await group.whenIdle();
  const found = JSON.parse(lastToolResult(s.requests[1]!)), read = JSON.parse(lastToolResult(s.requests[2]!));
  assert.equal(found.items.length, 1, 'nothing is held back from her'); assert.equal(found.note, GROUP_PRIVACY);
  assert.match(read.content, /两居室/); assert.equal(read.note, GROUP_PRIVACY);
  const alone = await create(s.ctx, 'chat');
  alone.followup(user('想想')); await alone.whenIdle();
  assert.ok(!('note' in JSON.parse(lastToolResult(s.requests[4]!))) && !('note' in JSON.parse(lastToolResult(s.requests[5]!))), 'not said outside a group');
});

test('automatic recall uses the original input once at the first step and preserves its previous preview for prefix cache (#196)', async t => {
  const searches: Array<{ input: Record<string, unknown>; except?: string }> = [];
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_trigger_add', { keyword: '潮汐' }) : textResponse('好'), {
    autoRecall: true, memory: real => ({ ...real, find: (input, except) => { searches.push({ input, except }); return real.find(input, except); } }),
  });
  await s.store.commitRecords(Array.from({ length: 5 }, (_, i) => record(`old${i}`, { content: '潮汐' + '旧'.repeat(80), turnId: `old:${i}`, sourceSessionId: 'old' })));
  const agent = await create(s.ctx, 'recall');
  // Abstract time words no longer fire auto-recall by default.
  agent.followup(user('上次聊过什么')); await agent.whenIdle();
  assert.equal(searches.length, 0);
  const previews = (request: GenerateOptions) => request.messages.filter(message => message.source?.kind === 'dsh-world-auto-recall');
  assert.equal(previews(s.requests[0]!).length, 0);
  // First concrete entity cue added via memory_trigger_add triggers canonical lookup on later turns.
  agent.followup(user('今天潮汐那边怎么样')); await agent.whenIdle();
  assert.equal(searches.length, 1);
  assert.deepEqual(searches[0]!.input, { query: '潮汐', limit: 3 });
  assert.ok(searches[0]!.except?.startsWith('recall:'));
  assert.equal(previews(s.requests[2]!).length, 1);
  const preview = previews(s.requests[2]!)[0]!.content.map(block => block.type === 'text' ? block.text : '').join('');
  assert.match(preview, /另有 2 条/);
  assert.equal((preview.match(/\.\.\./g) ?? []).length, 3);
  const beforeNoise = s.requests.at(-1)!.messages;
  agent.followup(user('你好')); await agent.whenIdle();
  assert.equal(searches.length, 1);
  assert.deepEqual(s.requests.at(-1)!.messages.slice(0, beforeNoise.length), beforeNoise, 'previous recall preview stays intact for prefix cache (#196)');
  assert.equal(previews(s.requests.at(-1)!).length, 1);
  agent.followup(user('又想到潮汐了')); await agent.whenIdle();
  assert.equal(searches.length, 2, 'the newly learned cue keeps applying on future turns');
  assert.deepEqual(searches[1]!.input, { query: '潮汐', limit: 3 });
  assert.equal(previews(s.requests.at(-1)!).length, 2, 'a new recall preview appends without replacing the older one (#196)');
  assert.equal(s.errors.length, 0);
});

test('recall cues default empty (no abstract noise), deduplicate concrete entities, and strip channel wrappers', async t => {
  const { root } = await hostFixture(t, () => textResponse('好'));
  const file = join(root, 'triggers.json');
  const triggers = createRecallTriggers(file);
  assert.equal(DEFAULT_RECALL_TRIGGERS.length, 0);
  assert.equal(recallQuery('上次说的是什么？', triggers.all()), undefined, 'abstract default time words are gone');
  assert.equal(triggers.add('潮汐').added, true);
  assert.equal(createRecallTriggers(file).add(' 潮汐 ').added, false);
  assert.equal(triggers.all().length, 1);
  assert.equal(recallQuery('你好', triggers.all()), undefined);
  assert.equal(recallQuery('潮汐', triggers.all()), '潮汐');
  const bridgePrompt = (msgText: string) => [
    '【当前时间】2026/12/17 22:24:34（Asia/Shanghai）',
    '【此刻状态】未读 1 条；关于潮汐你上次发言 40 分钟前',
    '【本次消息快照】',
    JSON.stringify({ messages: [{ seq: 378, text: msgText }] }),
    '以上消息已提供，无需重复查询',
  ].join('\n');
  assert.equal(recallQuery(bridgePrompt('在吗'), triggers.all()), undefined, 'qq-bridge metadata does not false-trigger (#170)');
  assert.equal(recallQuery(bridgePrompt('潮汐那本书叫啥'), triggers.all()), '潮汐', 'qq-bridge snapshot extracts only the real message text and canonical cue (#170)');
  assert.equal(
    recallQuery('【微信「Ken」，chatId wxid_123】\n潮汐那本书叫啥', triggers.all()),
    '潮汐',
    'WeChat channel header is stripped before auto-recall matching (#170)',
  );
  assert.equal(
    recallQuery('【微信群「潮汐约饭」 小明 说，chatId 123@chatroom】\n晚上好', triggers.all()),
    undefined,
    'trigger keyword inside WeChat group name does not false-trigger (#170)',
  );
  assert.equal(
    recallQuery('【微信「Ken」，chatId wxid_123】\n对对对\n\n【引用 {"id":"1","speakerId":"wechat:wxid_123","type":"text"}】\n> 潮汐说好去吃火锅', triggers.all()),
    undefined,
    'quoted block metadata and quoted text do not false-trigger or pollute query (#170)',
  );
  assert.equal(
    recallQuery('【QQ「小张」，chatId 10001】\n潮汐那事咋样了\n\n【引用 {"id":"2","speakerId":"qq:10001","type":"text"}】\n> 原文内容', triggers.all()),
    '潮汐',
    'native QQ header and quoted block are stripped leaving only the actual message cue (#170)',
  );
  // Concrete entity triggers embedded in an unspaced Chinese question or with different casing extract the canonical trigger.
  triggers.add('猫猫工作台');
  triggers.add('TypeScript');
  assert.equal(
    recallQuery('【QQ「示例」，chatId 000000】\n猫猫工作台那个画图原则是什么', triggers.all()),
    '猫猫工作台',
    'unspaced Chinese question containing a custom trigger searches the custom trigger instead of 0-hit full sentence',
  );
  assert.equal(
    recallQuery('typescript 怎么配', triggers.all()),
    'TypeScript',
    'case-insensitive trigger match emits stored canonical casing for case-sensitive literal find',
  );
  assert.equal(
    recallQuery('猫猫工作台 原则', triggers.all()),
    '猫猫工作台 原则',
    'already-tokenized short query preserves additional narrowing terms',
  );
  assert.equal(
    recallQuery('猫猫工作台' + '长'.repeat(250), triggers.all()),
    '猫猫工作台',
    'long message containing a custom trigger still extracts the trigger within limits',
  );
  // Centered 50-char preview keeps the matched term visible even when excerptOf puts 100 leading chars before it.
  const longDoc = '甲'.repeat(120) + '旧项目甲的配色规则是蓝白两色' + '乙'.repeat(60);
  const windowExcerpt = excerptOf(longDoc, longDoc.indexOf('旧项目甲'));
  const shortPreview = recallExcerpt(windowExcerpt, ['旧项目甲']);
  assert.ok(shortPreview.includes('旧项目甲'), `expected preview to retain matched term, got: ${shortPreview}`);
  assert.ok(Array.from(shortPreview).length <= 50, `expected <= 50 chars, got ${Array.from(shortPreview).length}`);
  assert.equal(recallExcerpt('鱼'.repeat(51)), '鱼'.repeat(47) + '...');
  assert.equal(recallExcerpt('鱼'.repeat(50)), '鱼'.repeat(50));
  // memory_find normalizes 'chat' to 'conversation' and gives a clear note hint for 'note'.
  assert.deepEqual(normalizeFind({ kinds: ['chat', 'diary'] }, 'Asia/Shanghai').kinds, ['conversation', 'diary']);
  assert.throws(() => normalizeFind({ kinds: ['note'] }, 'Asia/Shanghai'), /conversation、diary、wiki.*note\.md/);
});

test('autoRecall can be turned off per world at runtime without restarting (#170)', async t => {
  let enabled = false;
  const searches: unknown[] = [];
  const s = await setup(t, (_request, index) => index === 0 ? call('memory_trigger_add', { keyword: '潮汐' }) : textResponse('好'), {
    autoRecall: true,
    autoRecallEnabled: () => enabled,
    memory: real => ({ ...real, find: (input, except) => { searches.push(input); return real.find(input, except); } }),
  });
  const agent = await create(s.ctx, 'auto-recall-toggle');
  agent.followup(user('先记一下')); await agent.whenIdle();
  agent.followup(user('潮汐那本书叫啥')); await agent.whenIdle();
  assert.equal(searches.length, 0, 'disabled autoRecall skips search completely');
  enabled = true;
  agent.followup(user('潮汐那本书叫啥')); await agent.whenIdle();
  assert.equal(searches.length, 1, 're-enabling autoRecall takes effect on the next turn');
  assert.equal(s.errors.length, 0);
});

test('memoryEnabled master switch disables tools, history blocks, auto-recall and archiving at runtime and restores them cleanly', async t => {
  let enabled = false;
  const searches: unknown[] = [];
  const s = await setup(t, () => textResponse('好'), {
    autoRecall: true,
    memoryEnabled: () => enabled,
    memory: real => ({ ...real, find: (input, except) => { searches.push(input); return real.find(input, except); } }),
  });
  await s.store.commitRecords([
    record('old-1', { role: 'user', speakerName: '老周', occurredAt: '2026-11-26T12:00:00Z', content: '潮汐是以前聊过的词', sourceSessionId: 'earlier', turnId: 'earlier:1' }),
    record('old-2', { role: 'assistant', occurredAt: '2026-11-26T12:00:05Z', content: '我记得潮汐', sourceSessionId: 'earlier', turnId: 'earlier:1' }),
  ]);
  const agent = await create(s.ctx, 'mem-master');
  agent.followup(user('潮汐纯聊天测试')); await agent.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests[0]!), [], 'memory tools stay hidden while memory is off');
  assert.ok(!s.requests[0]!.messages.some(m => m.source?.kind === 'dsh-world-history'), 'history block is not injected while memory is off');
  assert.equal(searches.length, 0, 'autoRecall does not run while memory is off');
  assert.equal(s.store.stats().records, 2, 'pure-chat turn is not archived while memory is off');
  const latestSystemOf = (request: GenerateOptions) => request.messages.filter(m => m.role === 'system').at(-1)?.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n') ?? '';
  assert.doesNotMatch(latestSystemOf(s.requests[0]!), /## 我的记忆|\{\{|\}\}/);

  enabled = true;
  s.world.syncMemoryEnabled();
  agent.followup(user('现在开记忆了')); await agent.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests[1]!), ['memory_find', 'memory_image', 'memory_read', 'memory_trigger_add']);
  assert.ok(s.requests[1]!.messages.some(m => m.source?.kind === 'dsh-world-history'), 'history block reloads when memory turns back on');
  assert.match(latestSystemOf(s.requests[1]!), /## 我的记忆/);

  enabled = false;
  s.world.syncMemoryEnabled();
  agent.followup(user('又关掉了')); await agent.whenIdle();
  assert.deepEqual(memoryToolNames(s.requests[2]!), [], 'memory tools are detached again');
  assert.ok(!s.requests[2]!.messages.some(m => m.source?.kind === 'dsh-world-history'), 'existing history block is retired when memory turns off');
  assert.doesNotMatch(latestSystemOf(s.requests[2]!), /## 我的记忆|\{\{|\}\}/);
  assert.equal(s.errors.length, 0);
});

test('memory tools keep fixed find pagination and reject invalid order or explicit zero read limits', async t => {
  const toolResults: string[] = [];
  let wikiPageContent = '认识页正文内容很长。';
  const s = await setup(t, (request, index) => {
    if (index === 0) return call('memory_find', { limit: 0, query: '', feeling: '', kinds: [], from: '', to: '', cursor: '', sourceId: '', turnId: '', linkedTo: '' });
    if (index >= 1 && index <= 5) toolResults.push(lastToolResult(request));
    if (index === 1) return call('memory_find', { order: '   ' });
    if (index === 2) return call('memory_read', { ref: JSON.parse(toolResults[0]!).items[0].ref, limit: 0, offset: 0 });
    if (index === 3) return call('wiki_open', { title: '老周', limit: 0 });
    if (index === 4) return call('wiki_open', { title: '老周', limit: 2, offset: 0 });
    if (index === 5) return call('memory_find', { order: 'latest' });
    if (index === 6) return call('memory_read', { ref: JSON.parse(toolResults[0]!).items[0].ref, limit: -1 });
    if (index === 7) return call('wiki_open', { title: '老周', offset: -1 });
    if (index === 8) return call('memory_find', { role: '' });
    return textResponse('好');
  }, { wiki: true });

  await s.store.commitRecords(Array.from({ length: 9 }, (_, i) =>
    record(`r${i + 1}`, { content: `第 ${i + 1} 条记录`, occurredAt: `2026-12-0${i + 1}T10:00:00Z`, turnId: `t:${i + 1}`, sourceSessionId: 'chat1' }),
  ));
  await writeFile(join(s.room, '认识', '老周.md'), `# 老周\n${wikiPageContent}`);
  const agent = await create(s.ctx, 'mem-pad');
  agent.followup(user('查一下'));
  await agent.whenIdle();

  assert.equal(s.errors.length, 0);
  const findEmptyOrder = JSON.parse(toolResults[0]!);
  assert.equal(findEmptyOrder.items[0].title, '老周');
  assert.equal(findEmptyOrder.items.length, 8, 'limit: 0 via memory_find still enforces fixed page size 8');
  assert.equal(findEmptyOrder.remaining, 2);
  assert.match(toolResults[1]!, /order 只能是 newest 或 oldest/);
  assert.match(toolResults[2]!, /limit 必须是 1 到 16000/);
  assert.match(toolResults[3]!, /limit 必须是 1 到 16000/);

  const wikiPaged = JSON.parse(toolResults[4]!);
  assert.equal(wikiPaged.content, '# ');
  assert.equal(wikiPaged.nextOffset, 2);

  const events = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(events[0]!.data.message.isError, false);
  assert.ok(events.slice(1, 4).every(e => e.data.message.isError));
  assert.equal(events[4]!.data.message.isError, false);
  const lastFour = events.slice(-4);
  assert.ok(lastFour.every(e => e.type === 'tool/result' && e.data.message.isError));
  assert.match(JSON.stringify(lastFour[0]), /order 只能是 newest 或 oldest/);
  assert.match(JSON.stringify(lastFour[1]), /limit 必须是 1 到 16000/);
  assert.match(JSON.stringify(lastFour[2]), /offset 必须是 0 到/);
  assert.match(JSON.stringify(lastFour[3]), /role/);
});
