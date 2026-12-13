import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { createStickerLibrary } from '../src/ecosystem/wechat/stickerLibrary.ts';
import { createStickerTools } from '../src/ecosystem/wechat/stickerTools.ts';
import { speakerIdentity } from '../src/ecosystem/shared/identity.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

const identity = speakerIdentity({ channel: 'wechat', accountId: 'bot', speakerId: 'wechat:bot', conversationId: 'family@chatroom', conversationType: 'group', conversationName: '家人' });
const gif = (seed: string) => Buffer.concat([Buffer.from('GIF89a'), Buffer.from(seed.padEnd(16, '.'))]);
const context = { signal: new AbortController().signal } as ToolRunContext;

async function fixture(t: import('node:test').TestContext, answer: (fields: { chatId: string; stickerId: string }) => Promise<unknown> | unknown = () => { throw new Error('no adapter'); }) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sticker-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = createStickerLibrary(join(root, 'stickers'));
  const stagingDir = join(root, 'stickers', 'incoming');
  await mkdir(stagingDir, { recursive: true });
  const asked: unknown[] = [];
  const tools = createStickerTools({ library, stagingDir, target: id => { if (id !== identity.conversationId && id !== 'mom') throw new Error('聊天不在配置中'); return identity; },
    ask: async (_identity, fields) => { asked.push(fields); return JSON.stringify(await answer(fields)); } });
  const run = (name: string, args: object) => tools.find(tool => tool.name === name)!.execute(args as never, context) as Promise<string>;
  return { library, stagingDir, tools, run, asked };
}
const stage = async (dir: string, data: Buffer) => {
  const md5 = createHash('md5').update(data).digest('hex');
  await writeFile(join(dir, `${md5}.gif`), data);
  return { md5, file: `${md5}.gif`, mediaType: 'image/gif', bytes: data.length };
};

test('the sticker tools are few and their descriptions stay short', async t => {
  const { tools } = await fixture(t);
  assert.deepEqual(tools.map(tool => tool.name), ['sticker_search', 'sticker_save', 'sticker_edit', 'sticker_remove']);
  const words = tools.reduce((sum, tool) => sum + [...tool.description].length, 0);
  assert.ok(words < 420, `descriptions total ${words} characters`);
});

test('saving takes the fetched original into the library, labelled, and cleans up what the adapter staged', async t => {
  const data = gif('from-chat');
  let staged: Awaited<ReturnType<typeof stage>>;
  const f = await fixture(t, async () => staged);
  staged = await stage(f.stagingDir, data);
  const saved = await f.run('sticker_save', { chatId: 'family@chatroom', messageId: 'message_0:77', tags: ['无语', '翻白眼'], name: '白眼' });
  assert.match(saved, /已收进表情库：st_[a-f0-9]{12}「白眼」/);
  assert.deepEqual(f.asked, [{ chatId: 'family@chatroom', limit: 1, stickerId: 'message_0:77' }]);
  assert.equal(existsSync(join(f.stagingDir, staged.file)), false, 'the staged copy is removed');
  const [sticker] = await f.library.list();
  assert.deepEqual([sticker!.name, sticker!.tags, sticker!.md5], ['白眼', ['无语', '翻白眼'], staged.md5]);

  staged = await stage(f.stagingDir, data);
  assert.match(await f.run('sticker_save', { chatId: 'mom', messageId: 'message_0:78', tags: ['别的'] }), /库里已经有这张/);
  assert.equal((await f.library.list()).length, 1);
  assert.equal(existsSync(join(f.stagingDir, staged.file)), false);
});

test('saving refuses bad ids and labels, a staged file that is not what was checked, and leaves nothing behind', async t => {
  let staged: Awaited<ReturnType<typeof stage>> | undefined;
  const f = await fixture(t, async () => staged);
  for (const args of [{ messageId: '' }, { messageId: 'x' }, { messageId: 'm.db:x' }, { chatId: 'stranger' }]) {
    await assert.rejects(f.run('sticker_save', { chatId: 'mom', messageId: 'm.db:1', tags: ['x'], ...args }));
  }
  assert.equal(f.asked.length, 0, 'bad ids and chats never reach the adapter');
  const real = gif('real');
  staged = await stage(f.stagingDir, gif('no-labels'));
  await assert.rejects(f.run('sticker_save', { chatId: 'mom', messageId: 'm.db:2', tags: [] }), /标签/);
  assert.equal(existsSync(join(f.stagingDir, staged.file)), false, 'a refused file is removed');
  staged = { ...(await stage(f.stagingDir, real)), md5: '0'.repeat(32) };
  await assert.rejects(f.run('sticker_save', { chatId: 'mom', messageId: 'm.db:2', tags: ['x'] }), /md5/);
  assert.equal(existsSync(join(f.stagingDir, staged.file)), false, 'even a refused file is removed');
  assert.deepEqual(await f.library.list(), []);
});

test('search answers with a few compact lines and says plainly when there is nothing', async t => {
  const f = await fixture(t);
  assert.match(await f.run('sticker_search', {}), /还是空的/);
  await f.library.add(gif('a'), { name: '收到', tags: ['收到', '明白'] });
  await f.library.add(gif('b'), { name: '哼', tags: ['傲娇'] });
  const hit = await f.run('sticker_search', { query: '傲娇' });
  assert.match(hit, /^共 2 张，显示 1 张：\nst_[a-f0-9]{12}｜哼｜傲娇$/);
  assert.match(await f.run('sticker_search', { query: '不存在的词' }), /没有匹配「不存在的词」.*共 2 张/);
  assert.equal((await f.run('sticker_search', {})).split('\n').length, 3, 'a header and both stickers, newest first');
});

test('edit and remove work through the tools and say what they did', async t => {
  const f = await fixture(t);
  const { sticker } = await f.library.add(gif('c'), { name: '旧', tags: ['旧'] });
  assert.match(await f.run('sticker_edit', { id: sticker.id, tags: ['新'] }), /已更新.*新/);
  await assert.rejects(f.run('sticker_edit', { id: sticker.id }), /name 或 tags/);
  await assert.rejects(f.run('sticker_edit', { id: 'st_000000000000', name: 'x' }), /没有这个表情/);
  assert.match(await f.run('sticker_remove', { id: sticker.id }), /已移出/);
  assert.deepEqual(await f.library.list(), []);
});

test('sticker tools ignore empty/zero optional pads without clearing names or clamping limit 0 to 1, while refusing invalid edits safely', async t => {
  const data = gif('persist-check');
  let staged: Awaited<ReturnType<typeof stage>>;
  const f = await fixture(t, async () => staged);

  // Add 10 stickers to verify limit: 0 uses default 8 (not 1).
  for (let i = 0; i < 10; i++) {
    await f.library.add(gif(`seed-${i}`), { name: `名${i}`, tags: [`标${i}`, '统一'] });
  }
  const resDefault = await f.run('sticker_search', {});
  const resZeroLimit = await f.run('sticker_search', { query: '', limit: 0 });
  const resBlankQuery = await f.run('sticker_search', { query: '   ', limit: 0 });
  assert.equal(resZeroLimit, resDefault);
  assert.equal(resBlankQuery, resDefault);
  assert.equal(resZeroLimit.split('\n').length, 9, 'header + 8 default items');
  await assert.rejects(f.run('sticker_search', { limit: null }), /must be an integer/);
  await assert.rejects(f.run('sticker_search', { limit: -1 }), /limit/);
  await assert.rejects(f.run('sticker_search', { limit: 1.5 }), /limit|must be an integer/);

  // sticker_save: name: '' or '   ' falls back to tags[0]; tags: [] still rejected cleanly
  staged = await stage(f.stagingDir, data);
  assert.match(await f.run('sticker_save', { chatId: 'mom', messageId: 'm.db:10', tags: ['贴贴'], name: '' }), /st_[a-f0-9]{12}「贴贴」/);
  const secondData = gif('persist-check-2');
  staged = await stage(f.stagingDir, secondData);
  assert.match(await f.run('sticker_save', { chatId: 'mom', messageId: 'm.db:11', tags: ['开心'], name: '   ' }), /st_[a-f0-9]{12}「开心」/);
  const [saved1, saved2] = (await f.library.list()).slice(-2);
  assert.equal(saved1!.name, '贴贴');
  assert.equal(saved2!.name, '开心');
  staged = await stage(f.stagingDir, gif('bad-ctrl'));
  await assert.rejects(f.run('sticker_save', { chatId: 'mom', messageId: 'm.db:12', tags: ['坏'], name: '坏\x00名' }), /名称/);

  // sticker_edit: empty/whitespace name preserves existing name when editing tags; invalid edits leave index.json untouched
  await f.run('sticker_edit', { id: saved1!.id, name: '', tags: ['新标签A', '新标签B'] });
  let current = (await f.library.list()).find(s => s.id === saved1!.id)!;
  assert.equal(current.name, '贴贴');
  assert.deepEqual(current.tags, ['新标签A', '新标签B']);

  await f.run('sticker_edit', { id: saved1!.id, name: '   ', tags: ['只改标'] });
  current = (await f.library.list()).find(s => s.id === saved1!.id)!;
  assert.equal(current.name, '贴贴');
  assert.deepEqual(current.tags, ['只改标']);

  await f.run('sticker_edit', { id: saved1!.id, name: '改名不改标' });
  current = (await f.library.list()).find(s => s.id === saved1!.id)!;
  assert.equal(current.name, '改名不改标');
  assert.deepEqual(current.tags, ['只改标']);

  // sticker_edit: empty tags array is treated as omitted ONLY when name carries a valid edit; invalid edits still reject safely
  await f.run('sticker_edit', { id: saved1!.id, name: '改名带空数组', tags: [] });
  current = (await f.library.list()).find(s => s.id === saved1!.id)!;
  assert.equal(current.name, '改名带空数组');
  assert.deepEqual(current.tags, ['只改标']);
  await assert.rejects(f.run('sticker_edit', { id: saved1!.id, name: '坏\x01名', tags: [] }), /名称/);
  staged = await stage(f.stagingDir, gif('empty-tags-save'));
  await assert.rejects(f.run('sticker_save', { chatId: 'mom', messageId: 'm.db:13', tags: [], name: '有名字也不行' }), /标签/);

  // Pure empty edits, null schema violations, and standalone/blank-name tags: [] must reject and keep persisted sticker untouched
  for (const args of [{ id: saved1!.id, name: '' }, { id: saved1!.id, name: '   ' }]) {
    await assert.rejects(f.run('sticker_edit', args), /name 或 tags/);
  }
  await assert.rejects(f.run('sticker_edit', { id: saved1!.id, name: null }), /must be a string/);
  await assert.rejects(f.run('sticker_edit', { id: saved1!.id, name: '不该改', tags: null }), /must be an array/);
  await assert.rejects(f.run('sticker_edit', { id: saved1!.id, name: '坏\x01名' }), /名称/);
  await assert.rejects(f.run('sticker_edit', { id: saved1!.id, tags: [] }), /标签/);
  await assert.rejects(f.run('sticker_edit', { id: saved1!.id, name: '', tags: [] }), /标签/);
  await assert.rejects(f.run('sticker_edit', { id: saved1!.id, name: '   ', tags: [] }), /标签/);
  current = (await f.library.list()).find(s => s.id === saved1!.id)!;
  assert.equal(current.name, '改名带空数组');
  assert.deepEqual(current.tags, ['只改标']);
});

test('sticker tools handle empty/zero padding and sticker_edit tags: [] via real DSH tool dispatch', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 10; i++) {
    await f.library.add(gif(`dsh-${i}`), { name: `表情${i}`, tags: [`标${i}`] });
  }
  const target = (await f.library.list())[0]!;
  let step = 0;
  async function* call(name: string, args: object): AsyncIterable<StreamChunk> {
    const id = ToolCallId(`${name}-${step}`);
    const block = { type: 'tool-call' as const, id, name, arguments: JSON.stringify(args) };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: block.arguments };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
  const { ctx, cleanup, errors } = await hostFixture(t, () => {
    const idx = step++;
    if (idx === 0) return call('sticker_search', { query: '', limit: 0 });
    if (idx === 1) return call('sticker_edit', { id: target.id, name: '宿主改名', tags: [] });
    if (idx === 2) return call('sticker_edit', { id: target.id, tags: [] });
    return textResponse('好');
  });
  for (const tool of f.tools) cleanup.push(ctx.tools.register(tool));
  const agent = (await ctx.agents.create({ sessionId: SessionId('sticker-dsh-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '处理表情' }] }));
  await agent.whenIdle();

  assert.equal(errors.length, 0);
  const results = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 3);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, false);
  assert.equal(msgText(0).split('\n').length, 9);
  assert.equal(results[1]!.data.message.isError, false);
  assert.match(msgText(1), /宿主改名/);
  assert.equal(results[2]!.data.message.isError, true);
  assert.match(msgText(2), /标签/);
  const updated = (await f.library.list()).find(s => s.id === target.id)!;
  assert.equal(updated.name, '宿主改名');
  assert.deepEqual(updated.tags, ['标0']);
});
