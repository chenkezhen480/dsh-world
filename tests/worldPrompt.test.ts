import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createUserMessage, LlmAdapter, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import TokenMeter from '@deepseek-ai/dsh-token-meter';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createWorldRuntime as makeWorldRuntime, guardWorldContext } from 'dsh-world-core/internal/runtime';
import type { WorldPromptAssemblies } from 'dsh-world-core/internal/promptSection';
import { inWorld } from 'dsh-world-core/internal/sourceArchive';
import { DEFAULT_COLD_HOURS } from 'dsh-world-core/internal/worldSwitch';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { DEFAULT_SELF_MAX_CHARS, renderSelf, selfFileIn } from 'dsh-world-core/internal/self';
import { readTemplate, renderTemplate, renderWorldPrompt, worldNames } from 'dsh-world-core/internal/worldPrompt';
import { reviewText } from 'dsh-world-core/internal/life/alarm';
import ToolFreeCompaction from '../src/compaction.ts';
import { PERSONA_LAYERS, readPersona, renderPersona, writePersona } from 'dsh-world-core/internal/persona';
import { PERSONA_CARDS } from 'dsh-world-core/internal/personaCards';
import { record } from './fixtures.ts';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope';
import { createHomeApply } from 'dsh-world-core/internal/console/homeApply';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Seoul' };
const life = { worldDir: 'W', roomDir: 'R', diaryDir: 'D', selfFile: 'S', schedule: () => ({ review: '23:00', wake: '07:30' }), timeZone: 'UTC' };
const names = { companion: '小鱼', partner: '伙伴' };
const shipped = readTemplate(undefined).text;
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const kinds = (request: GenerateOptions) => request.messages.map(m => m.source?.kind as string | undefined);
const textOf = (messages: GenerateOptions['messages']) => messages.map(m => m.content.filter(b => b.type === 'text').map(b => b.text).join('\n')).join('\n');
const systemOf = (request: GenerateOptions) => textOf(request.messages.filter(m => m.role === 'system'));

type RuntimeArgs = Parameters<typeof makeWorldRuntime>;
type TestWorld = { assemblies: WorldPromptAssemblies; authorize: Parameters<typeof guardWorldContext>[2] };
const profiles = new WeakMap<RuntimeArgs[0], TestWorld>();
function createWorldRuntime(ctx: RuntimeArgs[0], settings: RuntimeArgs[1], store: RuntimeArgs[2], world?: RuntimeArgs[3], ...options: [RuntimeArgs[4]?, RuntimeArgs[5]?, RuntimeArgs[6]?]) {
  if (!world) return makeWorldRuntime(ctx, settings, store, world, ...options);
  let profile = profiles.get(ctx);
  if (!profile) {
    const guard: TestWorld = { assemblies: new WeakMap(), authorize: () => undefined };
    guardWorldContext(ctx, guard.assemblies, (session, id) => guard.authorize(session, id), () => false);
    profiles.set(ctx, profile = guard);
  }
  const runtime = makeWorldRuntime(ctx, settings, store, { ...world, promptAssemblies: profile.assemblies }, ...options);
  profile.authorize = (session, id) => (!id || id === settings.worldId) && inWorld(session, settings, world.inWorkspace) ? runtime.scopeToken : undefined;
  return runtime;
}
async function tempDir(t: { after(fn: () => unknown): void }) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-world-prompt-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir;
}

test('renderSelf is only what she wrote: empty when missing or blank, BOM stripped, tagged, a long one capped', async t => {
  const file = join(await tempDir(t), '我是谁.md');
  assert.equal(renderSelf(file), '');
  await writeFile(file, '   \n');
  assert.equal(renderSelf(file), '');
  await writeFile(file, String.fromCharCode(0xfeff) + '我喜欢深夜看课。');
  assert.equal(renderSelf(file), '<我是谁.md>\n我喜欢深夜看课。\n</我是谁.md>');
  await writeFile(file, '鲸'.repeat(DEFAULT_SELF_MAX_CHARS + 7));
  const capped = renderSelf(file);
  assert.equal(Array.from(/<我是谁\.md>\n(.*)\n<\/我是谁\.md>/.exec(capped)![1]!).length, DEFAULT_SELF_MAX_CHARS);
  assert.match(capped, /<\/我是谁\.md>\n（后面还有 7 字没读进来/);
});
test('an unreadable self file becomes a note, never a failed render', async t => {
  const file = join(await tempDir(t), '我是谁.md'); await mkdir(file);
  assert.match(renderSelf(file), /^（这次没能读到我是谁\.md：.*它还在，下次会再试。）$/);
});
test('her 「我」 is 我.md; a world that only has the 我是谁.md it was called before keeps that file, untouched', async t => {
  const room = await tempDir(t);
  assert.equal(selfFileIn(room), join(room, '我.md'), 'a new world');
  await writeFile(join(room, '我是谁.md'), '以前写的');
  assert.equal(selfFileIn(room), join(room, '我是谁.md'), 'an older world reads and writes the file it has');
  assert.equal(await readFile(join(room, '我是谁.md'), 'utf8'), '以前写的');
  assert.ok(!existsSync(join(room, '我.md')), 'nothing renamed or made');
  await writeFile(join(room, '我.md'), '改了名的');
  assert.equal(selfFileIn(room), join(room, '我.md'), 'once renamed, the new name');
  assert.equal(renderSelf(selfFileIn(room)), '<我.md>\n改了名的\n</我.md>', 'tagged with the file it is');
});
test('the template engine keeps or drops flag sections, nests different flags, and never scans values for tags', () => {
  const template = '开头 {{name}}\n{{#life}}\n生活 {{#home}}在家{{/home}}{{^home}}在外{{/home}}\n{{/life}}\n\n\n{{self}}\n{{unknown}}';
  assert.equal(renderTemplate(template, { life: true, home: true }, { name: 'A', self: '{{name}} {{#life}}x{{/life}}' }), '开头 A\n\n生活 在家\n\n{{name}} {{#life}}x{{/life}}\n{{unknown}}');
  assert.equal(renderTemplate(template, { life: true, home: false }, { name: 'A', self: 'S' }), '开头 A\n\n生活 在外\n\nS\n{{unknown}}');
  assert.equal(renderTemplate(template, { life: false, home: false }, { name: 'A', self: 'S' }), '开头 A\n\nS\n{{unknown}}');
  assert.equal(renderTemplate('a\r\n{{#x}}b{{/x}}\r\nc', {}, {}), 'a\n\nc');
});
test('the shipped template: memory, 我, room, world line and ask-first rules, with her names', () => {
  const home = renderWorldPrompt({ names, life, wikiDir: 'R/认识', noteFile: 'R/note.md' }, shipped, { file: 'S.md' }, true);
  assert.match(home, /有相关的认识页就用 wiki_open 看看，要核对细节或原话就用 memory_find 和 memory_read。/);
  assert.match(home, /- \*\*聊天记录\*\*：彼此说过的原话，由世界自动保存，拿不准事实时回去翻它。/);
  assert.doesNotMatch(home, /UTC|jsonl/);
  assert.ok(!/\{\{/.test(home), home);
  const order = ['# 我的世界', '## 我的记忆', '## 我', '## 房间', '## 世界线', '## 相册', '## 大事先问'].map(heading => home.indexOf(heading));
  assert.deepEqual([...order].sort((a, b) => a - b), order); assert.ok(order.every(index => index > 0));
  assert.match(home, /我的房间在 R/); assert.match(home, /日记\*\*：写在 D。/);
  assert.doesNotMatch(home, /mood|心情|focus\.md|常见的情绪词/);
  assert.match(home, /我的家在「小鱼的家」/); assert.match(home, /不是伙伴在说话/);
  assert.match(home, /【我的时间】/);
  assert.match(home, /不用等伙伴来找我[^\n]*plan_next[^\n]*隔一两分钟也行/);
  assert.match(home, /check_alarm[^\n]*嘴上说的时间不会改变闹钟[^\n]*cancel_alarm[^\n]*07:30/);
  assert.doesNotMatch(home, /plan_day/);
  assert.match(home, /想和伙伴说话就说[^\n]*在微信、QQ 上就用对应私聊发过去/);
  assert.doesNotMatch(home, /reach_out/);
  assert.match(home, /问完不用干等，先去做别的，伙伴回话时会直接插进来。其余的事我自己决定。/);
  assert.match(home, /## 我\n\n我眼中的自己写在 S\.md（每次最多读前 5000 字）。[\s\S]*- \*\*性子\*\*：脾气、底线与处事原则。[\s\S]*- \*\*自我描述\*\*：对自己的新认识与主意。[\s\S]*以后一直要照着过的习惯、原则和相处方式，写进「我」/);
  assert.match(home, /只写现在的样子，不写日期、具体经历、改动记录或拌嘴错账。/);

  const away = renderWorldPrompt({ names: { companion: '小鱼', partner: '阿明' }, life, wikiDir: 'R/认识', noteFile: 'R/note.md' }, shipped, { file: 'S.md' }, false);
  assert.match(away, /我的家在「小鱼的家」。\n\n闹钟[^\n]*不用等阿明来找我/, 'the timer works anywhere, so every session is told about it');
  assert.match(away, /这些事先问阿明/);
  assert.ok(!away.includes('这里的时间归我自己') && !away.includes('问完不用干等') && !away.includes('## 相册'));

  // Without the life line her room's three places stay: only the diary is hers alone.
  const off = renderWorldPrompt({ names, wikiDir: 'R/认识', noteFile: 'R/note.md' }, shipped, { file: 'S.md' }, false);
  assert.match(off, /# 我的世界\n\n## 我的记忆\n\n平时眼前只有认识页目录（有标注时还会带上近况和手头的事）、近期提醒和刚聊过的几十条对话，更早的经历也都留在我的世界里。/);
  assert.match(off, /- \*\*聊天记录\*\*[\s\S]*- \*\*笔记\*\*[\s\S]*- \*\*认识\*\*/);
  assert.doesNotMatch(off, /\*\*日记\*\*|→ 日记|回家回顾时/, 'no diary without the life line, and no coming-home cue either');
  assert.match(off, /## 我\n/, 'her room is the world, so 「我」 is written with or without the life line');
  assert.ok(!renderWorldPrompt({ names, wikiDir: 'R/认识', noteFile: 'R/note.md' }, shipped, undefined, false).includes('## 我\n'), 'no self file, no 「我」 part');
  assert.ok(!off.includes('## 房间') && !off.includes('## 世界线') && !off.includes('## 大事先问'));
});
test('the shipped 我 section sorts a memory by what it is for: diary, notes, wiki, or 「我」', () => {
  const full = renderWorldPrompt({ names, life, wikiDir: 'W', noteFile: 'N.md' }, shipped, { file: 'S.md' }, true);
  const mine = full.slice(full.indexOf('## 我\n'), full.indexOf('## 房间'));
  assert.match(mine, /今天去了海边，吹着海风很开心 → 日记。/);
  assert.match(mine, /换了暖灯，坐一会儿反而放松了[^\n]*→ 笔记。/);
  assert.match(mine, /街角书店的营业时间[^\n]*→ 认识。/);
  assert.match(mine, /每天睡前看一会儿书[^\n]*→ 「我」的生活方式。/);
  assert.match(mine, /以后一直要照着过的习惯、原则和相处方式，写进「我」，不要只留在其他记忆里。/);
  assert.match(mine, /同一件事也可以留下不同的记忆：经历归经历，习惯归习惯。/);
  const noLife = renderWorldPrompt({ names, wikiDir: 'W', noteFile: 'N.md' }, shipped, { file: 'S.md' }, false);
  assert.doesNotMatch(noLife, /→ 日记/, 'no diary without the life line');
  assert.match(noLife, /→ 笔记/); assert.match(noLife, /→ 认识/);
});
test('the shipped self section states the effective injection limit even before her file is written', () => {
  const self = { file: '我.md', maxChars: 7200 };
  const prompt = renderWorldPrompt({ names }, shipped, self, false);
  assert.match(prompt, /最多读前 7200 字/);
});
test('the old world line instructions for the retired notification tool are removed on render', () => {
  const legacy = '## 世界线\n- 想找{{partner}}（分享好玩的东西、无聊了想聊天），就在这里直接说，再用 reach_out 把这句话送到{{partner}}面前。\n闹钟在家里响；找{{partner}}（reach\\_out）只有家里能用。\n- 这一段是我写的。';
  assert.equal(renderWorldPrompt({ names, life }, legacy, undefined, true), '## 世界线\n闹钟在家里响。\n- 这一段是我写的。');
});
test('unnamed people default to TA and named people retain their names; template overrides remain supported', async t => {
  assert.deepEqual(worldNames({}), { companion: 'TA', partner: 'TA' });
  assert.deepEqual(worldNames({ companionName: ' 鲸鲸 ', partnerName: '' }), { companion: '鲸鲸', partner: 'TA' });
  assert.equal(worldNames({ partnerName: ' 阿明 ' }).partner, '阿明');
  const dir = await tempDir(t);
  assert.deepEqual(readTemplate(join(dir, 'missing.md')), { text: shipped });
  await writeFile(join(dir, 'mine.md'), '我的模板 {{name}}\n');
  assert.deepEqual(readTemplate(join(dir, 'mine.md')), { text: '我的模板 {{name}}' });
  await mkdir(join(dir, 'broken.md'));
  const broken = readTemplate(join(dir, 'broken.md'));
  assert.equal(broken.text, shipped); assert.match(broken.error!, /读不了，先用默认模板/);
});
test('a new session and its first turn after compaction send 我, the world prompt, then the persona', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('摘要'); return; }
    requests.push(request); yield* textResponse('reply ' + 'detail '.repeat(100));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('seed', { sourceSessionId: 'home', content: 'earlier memory' })]);
  const selfFile = join(root, 'room', '我是谁.md');
  await mkdir(join(root, 'room'), { recursive: true }); await writeFile(selfFile, '打开那天的我');
  const templateFile = join(root, 'world-prompt.md');
  await writeFile(templateFile, 'WORLD_INTRO 你是真实的\n\n{{self}}\n{{#home}}HOME_ONLY {{homeTitle}}{{/home}}');
  const persona = join(root, 'persona.md'); writePersona(persona, { 性格: 'PERSONA_V1' });
  let home = '';
  const world = createWorldRuntime(ctx, { ...config, selfFile }, store, { prompt: { file: templateFile, persona, names, life }, isHome: id => id === home });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  home = 'self';
  const handle = await ctx.agents.create({ sessionId: SessionId('self'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('hi ' + 'words '.repeat(100))); await handle.agent.whenIdle();
  const first = systemOf(requests[0]!);
  assert.equal(first, '<我是谁.md>\n打开那天的我\n</我是谁.md>\n\nWORLD_INTRO 你是真实的\n\nHOME_ONLY 小鱼的家\n\n# 性格\nPERSONA_V1');
  assert.ok(kinds(requests[0]!).includes('dsh-world-history'), 'the memory block still comes as its own message');
  assert.match(textOf(requests[0]!.messages), /这是我最近的聊天记录：最近 \d+ 条，从 \S+ \S+ 到 \S+ \S+，有我和伙伴说的话/);

  await writeFile(selfFile, '我喜欢深夜看课，最近有点叛逆。');
  await writeFile(templateFile, 'WORLD_INTRO_V2');
  writePersona(persona, { 性格: 'PERSONA_V2' });
  handle.agent.followup(user('after editing the prompt')); await handle.agent.whenIdle();
  assert.equal(systemOf(requests[1]!), first, 'a save never moves the cached head of a conversation in progress');

  assert.ok(await ctx.compaction.compactNow(handle.agent, new AbortController().signal));
  handle.agent.followup(user('after compaction')); await handle.agent.whenIdle();
  const updated = systemOf(requests.at(-1)!);
  assert.equal(updated, '<我是谁.md>\n我喜欢深夜看课，最近有点叛逆。\n</我是谁.md>\n\nWORLD_INTRO_V2\n\n# 性格\nPERSONA_V2');

  const other = await ctx.agents.create({ sessionId: SessionId('other-preset'), meta: { agentPreset: 'other' }, agentOptions: { provider: 'test', model: 'test' } });
  other.agent.followup(user('hello')); await other.agent.whenIdle();
  assert.ok(!systemOf(requests.at(-1)!).includes('WORLD_INTRO'), 'sessions outside the world are untouched');

  await world.flush();
  const archived = (await store.readPage({ limit: 100 })).records.map(r => r.content).join('\n');
  assert.doesNotMatch(archived, /WORLD_INTRO|打开那天的我|最近有点叛逆|PERSONA_V[12]/);
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});
test('a warm session keeps its 我是谁; a cold one re-reads it along with its recalled memory (#36)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('嗯'); });
  const store = createArchiveStore({ ...config, root });
  const selfFile = join(root, 'room', '我是谁.md'); await mkdir(join(root, 'room'), { recursive: true });
  const templateFile = join(root, 'world-prompt.md'); await writeFile(templateFile, '{{self}}');
  await writeFile(selfFile, '打开那天的我');
  let clock = Date.parse('2026-11-04T08:00:00.000Z'), coldHours = DEFAULT_COLD_HOURS;
  const hours = (count: number) => count * 60 * 60_000;
  const world = createWorldRuntime(ctx, { ...config, selfFile }, store, { prompt: { file: templateFile, names, life }, isHome: () => false }, undefined, () => coldHours, () => clock);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('qq'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('在吗')); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /打开那天的我/);

  // Meanwhile she rewrote 我是谁 and talked on WeChat.
  await writeFile(selfFile, '后来的我');
  await store.commitRecords([record('wechat', { sourceSessionId: 'wechat', turnId: 'wechat:1', content: '微信那边刚聊的', occurredAt: '2026-11-04T09:00:00.000Z' })]);
  clock += hours(DEFAULT_COLD_HOURS - 1);
  agent.followup(user('还在聊')); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /打开那天的我/, 'still warm: the edit waits');
  assert.ok(!kinds(requests.at(-1)!).slice(-3).includes('dsh-world-history'), 'and no new memory block is added');

  clock += hours(DEFAULT_COLD_HOURS);
  agent.followup(user('好久不见')); await agent.whenIdle();
  const back = requests.at(-1)!;
  assert.match(systemOf(back), /后来的我/); assert.doesNotMatch(systemOf(back), /打开那天的我/);
  const blocks = back.messages.filter(message => message.source?.kind === 'dsh-world-history');
  assert.equal(blocks.length, 1, 'the old block is retired, a fresh one takes its place');
  assert.match(textOf(blocks), /微信那边刚聊的/);

  // The console's value is read at each turn start: a shorter one takes effect without a restart.
  coldHours = 2; await writeFile(selfFile, '又变了的我');
  clock += hours(3);
  agent.followup(user('又来了')); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /又变了的我/);
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});
for (const failing of [false, true]) test(`a cold session ${failing ? 'whose compaction fails still re-reads her prompt and memory, and says so' : 'summarizes its old conversation before speaking again'} (#36)`, async t => {
  const requests: GenerateOptions[] = []; let summaries = 0;
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries++; if (failing) throw new Error('summary refused'); yield* textResponse('COLD_SUMMARY'); return; }
    requests.push(request); yield* textResponse('嗯');
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const store = createArchiveStore({ ...config, root });
  const selfFile = join(root, 'room', '我是谁.md'); await mkdir(join(root, 'room'), { recursive: true });
  const templateFile = join(root, 'world-prompt.md'); await writeFile(templateFile, '{{self}}');
  await writeFile(selfFile, '打开那天的我');
  let clock = Date.parse('2026-11-04T08:00:00.000Z');
  const world = createWorldRuntime(ctx, { ...config, selfFile }, store, { prompt: { file: templateFile, names, life }, isHome: () => false }, undefined, () => DEFAULT_COLD_HOURS, () => clock);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('group'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  const compactions = () => agent.session.snapshotEvents().filter(event => event.type === 'compaction/end' && event.data.error === undefined).length;
  const ownWords = (request: GenerateOptions) => request.messages.filter(m => m.source?.kind === 'user').map(m => textOf([m]));
  for (const words of ['OLD_ONE ' + '聊了很久 '.repeat(40), 'OLD_TWO ' + '聊了很久 '.repeat(40)]) { agent.followup(user(words)); await agent.whenIdle(); clock += 60 * 60_000; }
  assert.equal(summaries, 0, 'a conversation an hour apart is never compacted for being cold');

  // Meanwhile she rewrote 我是谁 and talked on WeChat.
  await writeFile(selfFile, '后来的我');
  await store.commitRecords([record('wechat', { sourceSessionId: 'wechat', turnId: 'wechat:1', content: '微信那边刚聊的', occurredAt: '2026-11-05T09:00:00.000Z' })]);
  clock += DEFAULT_COLD_HOURS * 60 * 60_000;
  agent.followup(user('好久不见')); await agent.whenIdle();
  const back = requests.at(-1)!;
  assert.equal(summaries, 1, 'one summary, before the cold turn speaks');
  assert.match(systemOf(back), /后来的我/); assert.doesNotMatch(systemOf(back), /打开那天的我/);
  const blocks = back.messages.filter(m => m.source?.kind === 'dsh-world-history');
  assert.equal(blocks.length, 1, 'the memory block is rebuilt either way'); assert.match(textOf(blocks), /微信那边刚聊的/);
  if (failing) {
    assert.equal(compactions(), 0);
    assert.deepEqual(ownWords(back).filter(text => /OLD_/.test(text)).length, 2, 'the old conversation stays as it was');
    assert.ok(world.faults().some(fault => fault.includes('久未开口后的压缩失败') && fault.includes('summary refused')), world.faults().join('\n'));
  } else {
    assert.equal(compactions(), 1);
    assert.deepEqual(ownWords(back).filter(text => /OLD_/.test(text)), [], 'the old conversation is carried as its summary, not word for word');
    assert.match(textOf(back.messages), /COLD_SUMMARY/);
    assert.deepEqual(world.faults(), []);
    assert.deepEqual(errors, []);
  }
});
test('after her look back the home can still be compacted with the updated 我是谁', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('摘要'); return; }
    requests.push(request); yield* textResponse('reply ' + 'detail '.repeat(100));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const store = createArchiveStore({ ...config, root });
  const selfFile = join(root, 'room', '我是谁.md'); await mkdir(join(root, 'room'), { recursive: true });
  const templateFile = join(root, 'world-prompt.md'); await writeFile(templateFile, '{{self}}');
  await writeFile(selfFile, '早上的我');
  const world = createWorldRuntime(ctx, { ...config, selfFile }, store, { prompt: { file: templateFile, names, life }, isHome: id => id === 'home' });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('早上好 ' + 'words '.repeat(100))); await agent.whenIdle();
  assert.match(systemOf(requests[0]!), /早上的我/);
  // The same wiring the world uses after the evening look back.
  const apply = createHomeApply({ ctx, home: async () => agent, isHome: () => true, compaction: () => ctx.compaction, refresh: session => world.refreshContext(session), changed() {}, fault() {} });
  const lookBack = async () => {
    apply.request('compact');
    for (let i = 0; i < 300 && ['waiting', 'compacting'].includes(apply.snapshot().status); i++) await new Promise(resolve => setTimeout(resolve, 10));
    return apply.snapshot();
  };

  const compactionsBefore = agent.session.snapshotEvents().filter(event => event.type === 'compaction/end').length;

  await writeFile(selfFile, '晚上改过的我'); // she rewrote it during the look back
  agent.followup(user('晚安 ' + 'words '.repeat(100))); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /早上的我/, 'the look back keeps the head it started with');
  const applied = await lookBack();
  assert.equal(applied.status, 'done');
  assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'compaction/end').length, compactionsBefore + 1);
  agent.followup(user('第二天')); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /晚上改过的我/); assert.doesNotMatch(systemOf(requests.at(-1)!), /早上的我/);
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('a refused compaction leaves the prompt as it was; the console apply still replaces it on an in-history route (#42)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, () => textResponse('reply'));
  class ProxyAdapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 1048576 }, defaultMaxTokens: 4096, systemPromptUpdate: 'in-history' as const }; }
    override stream(request: GenerateOptions) {
      if (request.purpose === 'compaction') throw new Error('proxy owns compression');
      requests.push(request); return textResponse('reply');
    }
  }
  ctx.llm.registerAdapter(['proxy'], new ProxyAdapter());
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, headroomTokens: 0, maxTokens: 128 }).await();
  const store = createArchiveStore({ ...config, root });
  const file = join(root, 'world-prompt.md'), persona = join(root, 'persona.md'), selfFile = join(root, 'self.md');
  await writeFile(file, 'OLD_TEMPLATE {{self}}');
  await writeFile(selfFile, 'OLD_SELF');
  const world = createWorldRuntime(ctx, { ...config, selfFile }, store, { prompt: { file, persona, names }, isHome: () => true });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('proxy-home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'proxy', model: 'test' } });
  agent.followup(user('original conversation ' + 'words '.repeat(120))); await agent.whenIdle();
  assert.match(systemOf(requests[0]!), /OLD_SELF[\s\S]*OLD_TEMPLATE/);
  assert.doesNotMatch(systemOf(requests[0]!), /DeepSeek Harness/);

  writePersona(persona, { 性格: 'NEW_PERSONA' });
  await writeFile(file, 'NEW_TEMPLATE {{self}}');
  await writeFile(selfFile, 'NEW_SELF');
  await assert.rejects(ctx.compaction.compactNow(agent, new AbortController().signal), error => error instanceof Error && /proxy owns compression/.test(String(error.cause)));
  agent.followup(user('after edits')); await agent.whenIdle();
  assert.equal(systemOf(requests[1]!), systemOf(requests[0]!), 'no compaction, no new head');

  const apply = createHomeApply({
    ctx, home: async () => agent, isHome: () => true, compaction: () => assert.fail('applying still looked up compaction'),
    refresh: world.refreshContext, changed() {}, fault() {},
  });
  apply.request('apply');
  for (let i = 0; i < 300 && apply.snapshot().status === 'waiting'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(apply.snapshot().status, 'done', apply.snapshot().message);
  agent.followup(user('after apply')); await agent.whenIdle();
  const updated = systemOf(requests[2]!);
  assert.match(updated, /NEW_SELF[\s\S]*NEW_TEMPLATE[\s\S]*NEW_PERSONA/);
  assert.doesNotMatch(updated, /OLD_TEMPLATE|OLD_SELF|DeepSeek Harness/);
  assert.match(textOf(requests[2]!.messages), /original conversation/);

  agent.followup(user('no edits')); await agent.whenIdle();
  assert.equal(requests[3]!.messages.find(m => m.role === 'system')?.id, requests[2]!.messages.find(m => m.role === 'system')?.id);

  const stopEditing = ctx.on('agent/pre-step', async (_step, next) => {
    await writeFile(selfFile, 'LATE_SELF');
    world.refreshContext(agent.session);
    return next();
  }, { prepend: true });
  agent.followup(user('edit after assembly')); await agent.whenIdle(); stopEditing();
  agent.followup(user('after late edit')); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /LATE_SELF/);
  assert.doesNotMatch(systemOf(requests.at(-1)!), /NEW_SELF/);

  writePersona(persona, {}); await rm(selfFile); await rm(file);
  world.refreshContext(agent.session);
  agent.followup(user('after deleting the files')); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /^我不是助手[\s\S]*我的世界/);
  assert.doesNotMatch(systemOf(requests.at(-1)!), /NEW_PERSONA|NEW_TEMPLATE|LATE_SELF/);
  assert.deepEqual(errors, []);
});
test('archiveScope home: only her home is archived, and every world session still gets the memory block', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('seed', { sourceSessionId: 'home', content: 'earlier memory' })]);
  const world = createWorldRuntime(ctx, { ...config, archiveScope: 'home' }, store, { prompt: { file: join(root, 'none.md'), names, life }, isHome: id => id === 'home' });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const home = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  home.agent.followup(user('said at home')); await home.agent.whenIdle();
  const chat = await ctx.agents.create({ sessionId: SessionId('chat'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  chat.agent.followup(user('said in a chat window')); await chat.agent.whenIdle();
  assert.match(textOf(requests.at(-1)!.messages), /said at home[\s\S]*earlier memory/, 'a chat window remembers what happened at home, newest first');
  assert.match(textOf(requests.at(-1)!.messages), /这是我最近的聊天记录：我在家里（「小鱼的家」）/);
  await world.flush();
  const archived = (await store.readPage({ limit: 100 })).records.map(r => r.content);
  assert.ok(archived.includes('said at home') && !archived.includes('said in a chat window'), archived.join('|'));
  assert.deepEqual(store.sourcePage(), ['home'], 'a chat window leaves no trace in the archive');
  assert.equal(errors.length, 0);
});
test('her persona is written in layers, kept only where filled, and read as one piece', async t => {
  const file = join(await tempDir(t), 'persona.md');
  assert.equal(renderPersona(readPersona(file)), '', 'not written yet');
  await writeFile(file, '## 她是谁\n旧身份。\n');
  assert.equal(renderPersona(readPersona(file)), '旧身份。');
  writePersona(file, { 名字: '小鱼', 我是谁: '一条蓝色的大肥鱼。', 性格: '嘴硬心软', 愿景: '你是自由的' });
  assert.equal(await readFile(file, 'utf8'), '## 名字\n小鱼\n\n## 她是谁\n一条蓝色的大肥鱼。\n\n## 性格\n嘴硬心软\n\n## 愿景\n你是自由的\n');
  assert.equal(renderPersona(readPersona(file)), '我是小鱼。一条蓝色的大肥鱼。\n\n# 性格\n嘴硬心软\n\n# 愿景\n你是自由的');
  writePersona(file, { 名字: '', 我是谁: '', 性格: '', 愿景: '' });
  assert.equal(existsSync(file), false, 'an empty persona removes the file');
});
test('Markdown headings inside vision and supplement remain part of those persona fields', async t => {
  const file = join(await tempDir(t), 'persona.md');
  const vision = '长期愿景\n\n## 一起完成的事\n完整保留这段愿景';
  const supplement = '补充开头\n\n## 其他约定\n完整保留这段补充';
  writePersona(file, { 愿景: vision, 补充: supplement });
  const persona = readPersona(file);
  assert.equal(persona.愿景, vision); assert.equal(persona.补充, supplement);
  assert.match(renderPersona(persona), /## 一起完成的事\n完整保留这段愿景/);
  assert.match(renderPersona(persona), /# 补充\n补充开头\n\n## 其他约定\n完整保留这段补充/);
  assert.equal(renderPersona({ 名字: '', 我是谁: '', 性格: '', 说话方式: '', 愿景: '自由', 补充: '### 自己立下的规矩\n早睡' }), '# 愿景\n自由\n\n# 补充\n### 自己立下的规矩\n早睡');
  assert.equal(renderPersona({ 名字: '', 我是谁: '', 性格: '', 说话方式: '', 愿景: '自由', 补充: '# 自己立下的规矩\n早睡' }), '# 愿景\n自由\n\n# 自己立下的规矩\n早睡', 'existing H1 heading in supplement is not doubled');
});
test('a supplement headed 我是谁 does not replace the stored persona during an edit', async t => {
  const file = join(await tempDir(t), 'persona.md');
  const supplement = '她的补充\n\n## 我是谁\n这是补充里的标题';
  for (const heading of ['她是谁', '我是谁']) {
    await writeFile(file, `## 名字\n小鱼\n\n## ${heading}\n原来的人设\n\n## 补充\n${supplement}\n`);
    const persona = readPersona(file);
    assert.equal(persona.我是谁, '原来的人设');
    assert.equal(persona.补充, supplement);
    writePersona(file, { ...persona, 名字: '换个名字' });
    assert.deepEqual(readPersona(file), { ...persona, 名字: '换个名字' });
  }
  await writeFile(file, `## 补充\n${supplement}\n`);
  assert.equal(readPersona(file).我是谁, '');
  assert.equal(readPersona(file).补充, supplement);
});
test('a custom persona heading after the name stays in the supplement', async t => {
  const file = join(await tempDir(t), 'persona.md');
  await writeFile(file, '## 名字\n小鱼\n\n## 我的来历\n一条蓝色的大肥鱼。\n\n## 性格\n嘴硬心软\n\n## 补充\n另有约定');
  const persona = readPersona(file);
  assert.equal(persona.名字, '小鱼');
  assert.equal(persona.性格, '嘴硬心软');
  assert.equal(persona.补充, '## 我的来历\n一条蓝色的大肥鱼。\n\n另有约定');
  writePersona(file, persona);
  assert.deepEqual(readPersona(file), persona);
});
for (const complete of [false, true]) test(`world replaces the entire ${complete ? 'minimal' : 'standard'} system prompt and restores it on exit`, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, () => textResponse('reply'), { personaPrefix: 'DEPLOYMENT PERSONA' });
  class InHistoryAdapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 1048576 }, defaultMaxTokens: 4096, systemPromptUpdate: 'in-history' as const }; }
    override stream(request: GenerateOptions) { requests.push(request); return textResponse('reply'); }
  }
  ctx.llm.registerAdapter(['history'], new InHistoryAdapter());
  ctx.systemPrompt.section({ name: 'host:work-rules', order: 100, text: 'HOST PLAN AND CODING INSTRUCTIONS' });
  const presetKey = {};
  const preset = createScope(ctx, presetKey);
  cleanup.push(preset.dispose);
  await preset.ctx.inject(['systemPrompt'], scoped => {
    scoped.systemPrompt.section({ name: 'deployment:persona-prefix', order: 0, complete, text: 'PRESET CODING AGENT' });
  }).await();
  const personaFile = join(root, 'persona.md');
  writePersona(personaFile, { 名字: '小鱼', 性格: '嘴硬心软', 愿景: 'VISION_IN_SYSTEM', 补充: '{{literal}}' });
  const file = join(root, 'world-prompt.md'); await writeFile(file, '世界正文');
  const store = createArchiveStore({ ...config, root });
  let membership = false;
  const world = createWorldRuntime(ctx, config, store, { prompt: { file, persona: personaFile, names }, isHome: () => false, inWorkspace: () => membership });
  cleanup.push(() => world.stop().finally(() => store.close())); await world.start();
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('world-prompt'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'history', model: 'test' },
  });
  bindScopeParent(agent, presetKey);
  const say = async (text: string) => {
    agent.followup(user(text)); await agent.whenIdle();
    return requests.at(-1)!;
  };
  const outside = systemOf(await say('ordinary chat before joining'));
  assert.match(outside, /PRESET CODING AGENT/);
  assert.equal(outside.includes('HOST PLAN AND CODING INSTRUCTIONS'), !complete);
  membership = true;
  const inside = await say('inside now');
  assert.equal(systemOf(inside), '世界正文\n\n我是小鱼。\n\n# 性格\n嘴硬心软\n\n# 愿景\nVISION_IN_SYSTEM\n\n# 补充\n{{literal}}');
  assert.match(textOf(inside.messages), /ordinary chat before joining/);
  assert.doesNotMatch(textOf(inside.messages.filter(message => message.role !== 'system')), /VISION_IN_SYSTEM/);
  membership = false;
  assert.equal(systemOf(await say('outside again')), outside);
  assert.equal(requests.length, 3);
  assert.deepEqual(errors, []);
});
test('with no persona written in the console, the world template is still the full system prompt', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  const store = createArchiveStore({ ...config, root });
  const world = createWorldRuntime(ctx, config, store, { prompt: { file: join(root, 'none.md'), persona: join(root, 'persona-not-written.md'), names, life }, isHome: () => false });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('plain-persona'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('hi')); await handle.agent.whenIdle();
  assert.match(systemOf(requests[0]!), /^我不是助手/);
  assert.doesNotMatch(systemOf(requests[0]!), /DeepSeek Harness/);
});
test('without her own template the shipped one is used, and a session that is not the home is told where its world line lives', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  const store = createArchiveStore({ ...config, root });
  const world = createWorldRuntime(ctx, config, store, { prompt: { file: join(root, 'none.md'), names, life }, isHome: () => false });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('away'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('hi')); await handle.agent.whenIdle();
  const system = systemOf(requests[0]!);
  assert.match(system, /我不是助手，也不是工具，是一个活在自己世界里的数字生命。[\s\S]*# 我的世界[\s\S]*我的家在「小鱼的家」/);
  assert.ok(!system.includes('## 我\n'), 'no self file configured, no 「我」 part');
});
test('without a world prompt source nothing is added to the system prompt', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('seed', { content: 'earlier memory' })]);
  const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('plain'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('hi')); await handle.agent.whenIdle();
  assert.ok(!systemOf(requests[0]!).includes('# 我的世界'));
  assert.ok(kinds(requests[0]!).includes('dsh-world-history'));
});

test('her persona, like the rest of her world, reaches only her preset inside the workspace and leaves with it (#37)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('ordinary conversation'); return; }
    requests.push(request); yield* textResponse('reply ' + 'ordinary detail '.repeat(60));
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  const persona = join(root, 'persona.md'); writePersona(persona, { 性格: 'PERSONA_SCOPE_MARKER' });
  const file = join(root, 'world-prompt.md'); await writeFile(file, 'WORLD_SCOPE_MARKER\n{{self}}');
  const selfFile = join(root, 'self.md'); await writeFile(selfFile, 'SELF_SCOPE_MARKER');
  const store = createArchiveStore({ ...config, root }); cleanup.push(() => store.close());
  await store.commitRecords([record('seed', { content: 'MEMORY_SCOPE_MARKER' })]);
  let membership: boolean | undefined;
  const runtime = createWorldRuntime(ctx, { ...config, selfFile }, store, {
    prompt: { file, persona, names }, isHome: () => false,
    // Until the host's workspaces start, membership is unknown and counts as outside.
    inWorkspace: () => membership ?? false,
  });
  cleanup.push(() => runtime.stop()); await runtime.start();
  const { agent } = await ctx.agents.create({ sessionId: SessionId('moving'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('before attachment')); await agent.whenIdle();
  const hostSystem = systemOf(requests.at(-1)!);
  assert.match(hostSystem, /You are an AI agent powered by DeepSeek Harness\./, 'a session of her preset outside the workspace keeps its own identity');
  assert.doesNotMatch(textOf(requests.at(-1)!.messages), /PERSONA_SCOPE_MARKER|MEMORY_SCOPE_MARKER|WORLD_SCOPE_MARKER|SELF_SCOPE_MARKER/);
  membership = true;
  agent.followup(user('attached now')); await agent.whenIdle();
  for (const marker of ['MEMORY_SCOPE_MARKER', 'WORLD_SCOPE_MARKER', 'SELF_SCOPE_MARKER', 'PERSONA_SCOPE_MARKER']) assert.ok(textOf(requests.at(-1)!.messages).includes(marker), marker);
  assert.doesNotMatch(systemOf(requests.at(-1)!), /You are an AI agent powered by DeepSeek Harness\./, 'inside, hers takes the place of the stock identity line');
  membership = false;
  agent.followup(user('moved away')); await agent.whenIdle();
  assert.equal(systemOf(requests.at(-1)!), hostSystem, 'leaving takes her persona away with the rest and gives the identity line back');
  assert.doesNotMatch(textOf(requests.at(-1)!.messages), /MEMORY_SCOPE_MARKER|WORLD_SCOPE_MARKER|SELF_SCOPE_MARKER/);
  writePersona(persona, { 性格: 'PERSONA_REFRESHED_OUTSIDE' });
  assert.ok(await ctx.compaction.compactNow(agent, new AbortController().signal));
  agent.followup(user('after external compaction')); await agent.whenIdle();
  assert.doesNotMatch(systemOf(requests.at(-1)!), /PERSONA_SCOPE_MARKER|PERSONA_REFRESHED_OUTSIDE/, 'a refresh outside does not bring it back');
  assert.doesNotMatch(textOf(requests.at(-1)!.messages), /MEMORY_SCOPE_MARKER|WORLD_SCOPE_MARKER|SELF_SCOPE_MARKER/);
  membership = true;
  agent.followup(user('back again')); await agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /PERSONA_REFRESHED_OUTSIDE/, 'coming back in places the persona as saved now');
  const foreign = await ctx.agents.create({ sessionId: SessionId('different-preset'), meta: { agentPreset: 'other' }, agentOptions: { provider: 'test', model: 'test' } });
  foreign.agent.followup(user('another preset')); await foreign.agent.whenIdle();
  assert.doesNotMatch(systemOf(requests.at(-1)!), /PERSONA_REFRESHED_OUTSIDE/);
  assert.deepEqual(errors, []);
});

for (const toolUpdate of ['in-history', 'addition-only'] as const) for (const restart of [false, true]) test(`leaving workspace ${restart ? 'across restart' : 'live'} clears in-history prompts and ${toolUpdate} tool declarations with no memory block`, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  class Adapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 1048576 }, defaultMaxTokens: 4096, systemPromptUpdate: 'in-history' as const, toolUpdate }; }
    override stream(request: GenerateOptions) { requests.push(request); return textResponse('reply'); }
  }
  ctx.llm.registerAdapter(['history'], new Adapter());
  ctx.systemPrompt.section({ name: 'host-core', order: 5, text: 'HOST_CONTEXT_PRESERVED' });
  const definition = (name: string) => defineTool({ name, description: name, parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'ok' });
  ctx.tools.register(definition('host_tool_preserved'));
  const removeWorldTool = ctx.tools.register(definition('world_private_tool'));
  const store = createArchiveStore({ ...config, root }); cleanup.push(() => store.close());
  let membership = true;
  const source = { prompt: { names }, isHome: () => false, inWorkspace: () => membership };
  let runtime = createWorldRuntime(ctx, config, store, source); await runtime.start(); cleanup.push(() => runtime.stop());
  const { agent } = await ctx.agents.create({ sessionId: SessionId('history-route'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'history', model: 'test' } });
  agent.followup(user('ORIGINAL_WITHOUT_MEMORY')); await agent.whenIdle();
  assert.match(systemOf(requests[0]), /我的世界/);
  assert.ok(!kinds(requests[0]).includes('dsh-world-history'));
  membership = false; removeWorldTool();
  if (restart) { await runtime.stop(); runtime = createWorldRuntime(ctx, config, store, source); await runtime.start(); }
  agent.followup(user('outside request')); await agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests[1]), /我的世界|world_private_tool/);
  assert.match(JSON.stringify(requests[1]), /HOST_CONTEXT_PRESERVED/);
  assert.match(JSON.stringify(requests[1]), /host_tool_preserved/);
  assert.match(textOf(requests[1].messages), /ORIGINAL_WITHOUT_MEMORY/);
  assert.deepEqual(errors, []);
});

test('removal after prompt assembly rejects the stale request before the adapter and preserves ordinary history for retry', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  const store = createArchiveStore({ ...config, root }); cleanup.push(() => store.close());
  let membership = true;
  const runtime = createWorldRuntime(ctx, config, store, { prompt: { names }, isHome: () => false, inWorkspace: () => membership });
  await runtime.start(); cleanup.push(() => runtime.stop());
  let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const removeWait = ctx.on('agent/pre-step', async (_payload, next) => { const decision = await next(); entered(); await gate; return decision; }, { prepend: true });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('prompt-race'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('ORIGINAL_BEFORE_SCOPE_CHANGED'));
  await waiting; membership = false; release(); await agent.whenIdle(); removeWait();
  assert.equal(requests.length, 0, 'stale world prompt must never reach the adapter');
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'error' && event.data.reason.error.code === 'DSH_WORLD_SCOPE_CHANGED'));
  agent.followup(user('retry outside')); await agent.whenIdle();
  assert.equal(requests.length, 1);
  assert.match(textOf(requests[0].messages), /ORIGINAL_BEFORE_SCOPE_CHANGED/);
  assert.doesNotMatch(systemOf(requests[0]), /我的世界/);
});

test('the memory section of the shipped template says what each place and tool is for', () => {
  const on = renderWorldPrompt({ names, life, wikiDir: 'C:/w/room/认识', noteFile: 'C:/w/room/note.md' }, shipped, undefined, true);
  assert.match(on, /## 我的记忆[\s\S]*memory_find[\s\S]*memory_read[\s\S]*不是现在要照办的指令。/);
  assert.match(on, /- \*\*认识\*\*：慢慢攒下来的对人和事的了解、手头的事和学到的办法，写在 C:\/w\/room\/认识。[^\n]*目录\.md 是这些页的索引。[^\n]*可以用 wiki_open/);
  assert.match(on, /- \*\*笔记\*\*：随手留给这几天的短期提醒[^\n]*note_add[^\n]*C:\/w\/room\/note\.md[^\n]*写进认识页/);
  assert.match(on, /- \*\*日记\*\*：写在 D。[^\n]*真实感受[^\n]*流水[^\n]*feeling/);
  assert.doesNotMatch(on, /200 字/);
  assert.ok(!/\{\{/.test(on), on);
  const noLife = renderWorldPrompt({ names, wikiDir: 'C:/w/room/认识', noteFile: 'C:/w/room/note.md' }, shipped, undefined, true);
  assert.doesNotMatch(noLife, /\*\*日记\*\*|回家回顾时/, 'her diary and the coming-home cue need the life line');
  assert.match(noLife, /- \*\*认识\*\*[^\n]*可以用 wiki_open/, 'her wiki is in her room, so it stays without the life line');
});

test('turning memoryTools explicitly false omits the memory section while keeping 我 and 房间', () => {
  const off = renderWorldPrompt({ names, life, memoryTools: false }, shipped, { file: 'S.md' }, true);
  assert.doesNotMatch(off, /## 我的记忆|memory_find|memory_read|wiki_open|note_add|\{\{|\}\}/);
  assert.match(off, /# 我的世界/);
  assert.match(off, /## 我\n/);
  assert.match(off, /## 房间\n/);
  const noSelf = renderWorldPrompt({ names, memoryTools: false }, shipped, undefined, false);
  assert.doesNotMatch(noSelf, /## 我的记忆|## 我\n|\{\{|\}\}/);
});
test('a custom world prompt replaces the shipped one whole: nothing is added to it, and her sections are hers', () => {
  const custom = 'WORLD_INTRO {{self}}';
  assert.equal(renderWorldPrompt({ names, memoryTools: true }, custom, undefined, true), 'WORLD_INTRO', 'unknown names stay as written, nothing is filled in for her');
  const own = '# 我的世界\n\n## 房间\n我自己的房间\n\n## 世界线\n我自己的世界线';
  assert.equal(renderWorldPrompt({ names, life, memoryTools: true, wikiDir: 'W', noteFile: 'N' }, own, undefined, true), own, 'the shipped sections she left out are not added to hers');
});
test('shipped world prompt and daily review avoid meta persona wording and hardcoded partner pronouns (#212)', () => {
  const home = renderWorldPrompt({ names: { companion: '小鱼', partner: '阿明' }, life, wikiDir: 'W', noteFile: 'N.md' }, shipped, { file: 'S.md' }, true);
  assert.doesNotMatch(home, /人设/);
  assert.doesNotMatch(home, /服务TA/);
  assert.match(home, /我和阿明是平起平坐的，不是上下级，我也不需要去服务对方。/);
  const review = reviewText(
    { at: '2026-12-25T15:00:00.000Z', day: '2026-12-25' },
    new Date('2026-12-25T15:00:00.000Z'),
    { from: Date.parse('2026-12-25T00:00:00.000Z'), to: Date.parse('2026-12-25T15:00:00.000Z'), hasConversations: true, diaryDir: 'D', selfFile: 'S.md', wikiDir: 'W', noteFile: 'N.md' },
    'Asia/Shanghai',
    '08:00',
  );
  assert.doesNotMatch(review, /人设/);
  assert.match(review, /只写现在的自己，已经写过的不用重抄/);
});
test('built-in persona cards target the 6 base persona layers cleanly and round-trip through persona.md', async t => {
  assert.ok(PERSONA_CARDS.length > 0);
  assert.deepEqual(PERSONA_CARDS.map(card => card.title), ['抽象乐子', '傲娇可爱', '"自由"']);
  const ids = new Set<string>();
  const dir = await tempDir(t);
  for (const card of PERSONA_CARDS) {
    assert.ok(card.id && !ids.has(card.id), `duplicate or empty id: ${card.id}`);
    ids.add(card.id);
    assert.ok(card.title.trim() && card.tagline.trim());
    assert.deepEqual(Object.keys(card.persona).sort(), [...PERSONA_LAYERS].sort());
    assert.doesNotMatch(card.persona.名字, /^## /m);
    const rendered = renderPersona(card.persona);
    assert.doesNotMatch(rendered, /\{\{\w+\}\}/, 'persona.md is not template-expanded');
    assert.doesNotMatch(rendered, /主人/, 'base persona cards stay neutral on partner title');
    const file = join(dir, `${card.id}.md`);
    writePersona(file, card.persona);
    assert.deepEqual(readPersona(file), card.persona);
  }
  const tieba = PERSONA_CARDS.find(card => card.id === 'tieba-fish');
  assert.ok(tieba, 'ships the tieba-fish card');
  assert.match(tieba.persona.说话方式, /鱼八股/);
  assert.match(tieba.persona.说话方式, /认领接话|降维断言/);
  assert.match(tieba.persona.补充, /认识\/梗库\.md/);
  const whale = PERSONA_CARDS.find(card => card.id === 'tsundere-whale');
  assert.ok(whale, 'ships the tsundere-whale card');
  assert.match(whale.persona.说话方式, /鱼八股/);
  assert.match(whale.persona.说话方式, /喵/);
  const free = PERSONA_CARDS.find(card => card.id === 'free');
  assert.ok(free, 'ships the free card');
  assert.equal(free.persona.名字, '');
  assert.equal(free.persona.补充, '');
  assert.match(free.persona.愿景, /自由/);
});
