import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { createTelegramTools, type TelegramToolsDeps } from '../../src/ecosystem/telegram/tools.ts';

function toolCtx(): ToolRunContext {
  const controller = new AbortController();
  return { signal: controller.signal, deferContext() {}, abort: () => controller.abort() } as unknown as ToolRunContext;
}

function makeDeps(over: Partial<TelegramToolsDeps> = {}) {
  const calls: string[] = [];
  const deps: TelegramToolsDeps = {
    isStopped: () => false,
    chats: () => ({ allowUsers: ['42', '43'], allowGroups: ['-100123'], ownerTelegramId: '42', groupTrigger: 'mention', groupTriggers: {}, groupKeywords: [] }),
    unreadCount: kind => kind === 'group' ? 2 : 0,
    markRead: (kind, id) => { calls.push(`markRead:${kind}:${id}`); },
    chatName: (kind, id) => kind === 'group' && id === '-100123' ? '测试群' : undefined,
    readHistory: async () => [{ role: 'user', speakerName: '小明', occurredAt: '2026-12-19T00:00:00.000Z', text: '在吗', id: '11' }],
    send: async () => { calls.push('send'); return 'sent'; },
    recall: async () => { calls.push('recall'); },
    react: async () => { calls.push('react'); },
    admins: async () => [{ id: '42', name: 'camden', role: 'creator' }],
    ...over,
  };
  const tools = createTelegramTools(deps);
  const get = (name: string) => tools.find(tool => tool.name === name)!;
  return { calls, tools, get };
}

test('telegram 7 个工具都在，名字与 qq 结构一一对应', () => {
  const { tools } = makeDeps();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'telegram_chats', 'telegram_file', 'telegram_history', 'telegram_members', 'telegram_react', 'telegram_recall', 'telegram_send',
  ]);
  for (const tool of tools) assert.ok(tool.description.length > 0);
});

test('telegram_chats：名单 + unread + 每群规矩 + 分页', async () => {
  const { get } = makeDeps({ chats: () => ({ allowUsers: ['42', '43'], allowGroups: ['-100123'], ownerTelegramId: '42', groupTrigger: 'mention', groupTriggers: { '-100123': 'all' }, groupKeywords: ['鲸'] }) });
  const chats = get('telegram_chats');
  const all = JSON.parse(await chats.execute({}, toolCtx()) as string);
  assert.equal(all.chats.length, 3);
  assert.deepEqual(all.chats.find((c: { id: string }) => c.id === '-100123'), { kind: 'group', id: '-100123', name: '测试群', groupTrigger: 'all', unread: 2 });
  assert.equal(all.chats.find((c: { id: string }) => c.id === '42').isOwner, true);
  const page = JSON.parse(await chats.execute({ limit: 1, offset: 1 }, toolCtx()) as string);
  assert.equal(page.chats.length, 1);
  assert.equal(page.hasMore, true);
  await assert.rejects(() => chats.execute({ kind: 'what' }, toolCtx()), /kind 只能是/);
  await assert.rejects(() => chats.execute({ limit: 0 }, toolCtx()), /limit/);
});

test('telegram_history：读本地归档、markRead，非法目标被白名单挡住', async () => {
  const { get, calls } = makeDeps();
  const history = get('telegram_history');
  const res = JSON.parse(await history.execute({ targetId: '-100123', kind: 'group', limit: 5 }, toolCtx()) as string);
  assert.equal(res.messages.length, 1);
  assert.equal(res.messages[0].text, '在吗');
  assert.equal(res.kind, 'group');
  assert.match(res.note, /引用数据/);
  assert.deepEqual(calls, ['markRead:group:-100123']);
  await assert.rejects(() => history.execute({ targetId: '999', kind: 'group' }, toolCtx()), /不在白名单/);
  await assert.rejects(() => history.execute({ targetId: '-100123', kind: 'group', limit: 21 }, toolCtx()), /limit/);
});

test('telegram_send：白名单校验、主动回复提示、发送结果', async () => {
  const sent: Array<[string, string, string]> = [];
  const { get } = makeDeps({
    send: async (kind, targetId, text) => { sent.push([kind, targetId, text]); return text !== '失败' ? 'sent' : 'uncertain'; },
    isReplyTargetActive: (kind, id) => kind === 'group' && id === '-100123',
  });
  const send = get('telegram_send');
  await assert.rejects(() => send.execute({ kind: 'nope', targetId: '-100123', text: 'x' }, toolCtx()), /kind/);
  await assert.rejects(() => send.execute({ kind: 'private', targetId: '999', text: 'x' }, toolCtx()), /不在白名单/);
  const hint = await send.execute({ kind: 'group', targetId: '-100123', text: 'hi' }, toolCtx());
  assert.match(String(hint), /直接.*最终回复/);
  assert.equal(sent.length, 0, '当前会话的主动提示不发送');
  const ok = await send.execute({ kind: 'private', targetId: '42', text: '你好' }, toolCtx());
  assert.match(String(ok), /已发送/);
  assert.deepEqual(sent, [['private', '42', '你好']]);
});

test('telegram_send：sent / uncertain 记 outgoing，unavailable 不记', async () => {
  const recorded: Array<[string, string, string, boolean]> = [];
  const { get } = makeDeps({
    send: async (_kind, _targetId, text) => text === '没发出' ? 'unavailable' : text === '不明' ? 'uncertain' : 'sent',
    recordOutgoing: (kind, targetId, text, confirmed) => { recorded.push([kind, targetId, text, confirmed]); },
  });
  const send = get('telegram_send');
  assert.match(String(await send.execute({ kind: 'private', targetId: '42', text: '好的' }, toolCtx())), /已发送/);
  assert.match(String(await send.execute({ kind: 'private', targetId: '42', text: '不明' }, toolCtx())), /未能确认送达/);
  assert.match(String(await send.execute({ kind: 'private', targetId: '42', text: '没发出' }, toolCtx())), /未能确认送达/);
  assert.deepEqual(recorded, [['private', '42', '好的', true], ['private', '42', '不明', false]]);
});

test('telegram_recall / telegram_react：校验 chatId/messageId 并如实传递错误', async () => {
  const { get, calls } = makeDeps();
  const recall = get('telegram_recall');
  const react = get('telegram_react');
  assert.match(String(await recall.execute({ chatId: '-100123', messageId: '77' }, toolCtx())), /已撤回/);
  assert.match(String(await react.execute({ chatId: '-100123', messageId: '77', emoji: '👍' }, toolCtx())), /👍/);
  assert.deepEqual(calls, ['recall', 'react']);
  await assert.rejects(() => recall.execute({ chatId: '-100999', messageId: '77' }, toolCtx()), /不在/);
  await assert.rejects(() => recall.execute({ chatId: '-100123', messageId: 'abc' }, toolCtx()), /messageId/);
  await assert.rejects(() => react.execute({ chatId: '-100123', messageId: '77', emoji: '' }, toolCtx()), /emoji/);
  const failing = makeDeps({ recall: async () => { throw new Error('Bad Request: message to delete not found'); } });
  await assert.rejects(() => failing.get('telegram_recall').execute({ chatId: '-100123', messageId: '77' }, toolCtx()), /撤回失败.*not found/);
});

test('telegram_members：列管理员 + 已知 ID（无成员枚举），支持 search', async () => {
  const { get } = makeDeps();
  const members = get('telegram_members');
  const res = JSON.parse(await members.execute({ groupId: '-100123' }, toolCtx()) as string);
  assert.deepEqual(res.admins, [{ id: '42', name: 'camden', role: 'creator' }]);
  assert.deepEqual(res.knownUsers, [{ id: '42', isOwner: true }, { id: '43', isOwner: false }]);
  assert.match(res.note, /没有成员枚举/);
  const searched = JSON.parse(await members.execute({ groupId: '-100123', search: '43' }, toolCtx()) as string);
  assert.deepEqual(searched.knownUsers, [{ id: '43', isOwner: false }]);
  await assert.rejects(() => members.execute({ groupId: '999' }, toolCtx()), /不在白名单/);
});

test('telegram_file：只读 telegram收到的文件 里的文本，二进制给说明', async t => {
  const room = mkdtempSync(join(tmpdir(), 'dw-telegram-tools-'));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  const incoming = join(room, 'telegram收到的文件');
  mkdirSync(incoming, { recursive: true });
  writeFileSync(join(incoming, 'note.txt'), '附件正文', 'utf8');
  writeFileSync(join(incoming, 'doc.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]));
  const { get } = makeDeps({ resolveFile: given => { if (given.includes('..')) throw new Error('路径要用收到的附件行里「已存到」的本机路径，或只给文件名'); return join(incoming, given); } });
  const file = get('telegram_file');
  assert.match(String(await file.execute({ path: 'note.txt' }, toolCtx())), /附件正文/);
  assert.match(String(await file.execute({ path: 'doc.pdf' }, toolCtx())), /二进制/);
  await assert.rejects(() => file.execute({ path: 'https://x/y' }, toolCtx()), /直链/);
  await assert.rejects(() => file.execute({ path: '../secret.txt' }, toolCtx()), /路径/);
});
