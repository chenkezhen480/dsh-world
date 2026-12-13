// tests/computerTools.test.ts
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { computerTools } from '../src/ecosystem/computer/tools.ts';
import { createDesktop } from '../src/ecosystem/computer/desktop/desktop.ts';
import { createProcedureLibrary } from '../src/ecosystem/computer/procedures/library.ts';
import type { Page } from '../src/ecosystem/computer/browser/page.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

function setup(t: test.TestContext, record?: () => Promise<never>, failRun?: Error, pageOverrides: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'computer-tools-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls: string[] = [];
  const page = {
    open: async (url: string) => { calls.push(`open ${url}`); }, read: async () => '页 · u\n[1] button 发送', brief: async () => '页 · u',
    click: async (target: unknown, hold?: number) => { calls.push(`click ${JSON.stringify(target)}${hold ? ` hold ${hold}` : ''}`); }, type: async () => {}, press: async () => {}, scroll: async () => {},
    wait: async () => {}, has: async () => true, extract: async () => [{ uid: '42', id: 'm1', text: '你好' }], evaluate: async () => 2, shot: async () => Buffer.from('png'), bringToFront: async () => {},
    ...pageOverrides,
  } as unknown as Page;
  let runs = 0;
  const browser = { run: <T>(work: (p: Page, signal: AbortSignal) => Promise<T>) => { runs++; return failRun ? Promise.reject(failRun) : work(page, new AbortController().signal); } };
  const library = createProcedureLibrary(dir);
  const recorded: unknown[] = [];
  const agent = { id: 'home-1' } as unknown as Agent;
  const desktop = { act: async () => ({ text: '后台' }) };
  const screen = { act: async () => ({ text: '前台' }) };
  const tools = (mode: 'off' | 'back' | 'front' = 'back') => computerTools({ agent, browser, library, recorder: { record: async (_agent, _map, rows) => { if (record) return record(); recorded.push(...rows); return { written: rows.length, skipped: 0, outOfScope: false }; } }, attachments: () => undefined, ...(mode === 'off' ? {} : { desktop }), ...(mode === 'front' ? { screen } : {}) });
  const run = (list: ToolDefinition[], name: string, args: object = {}) => list.find(tool => tool.name === name)!.execute(args as never, { signal: new AbortController().signal, deferContext() {} } as never) as Promise<string>;
  return { calls, library, tools, run, recorded, runs: () => runs };
}

test('page tools act on her page and answer briefly', async t => {
  const s = setup(t);
  const tools = s.tools('off');
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['computer_use', 'page_click', 'page_eval', 'page_open', 'page_press', 'page_read', 'page_scroll', 'page_shot', 'page_type', 'page_wait']);
  assert.doesNotMatch(await s.run(tools, 'computer_use'), /procedure_|desktop/);
  assert.match(await s.run(tools, 'page_open', { url: 'https://www.bilibili.com/' }), /\[1\] button 发送/);
  assert.match(await s.run(tools, 'page_click', { ref: 1 }), /^已点击 \[1\]。现在：/);
  // A long press, in the words and within the limit her desktop tool has.
  assert.match(await s.run(tools, 'page_click', { ref: 1, hold: 1.5 }), /^已长按 \[1\]，按住 1\.5 秒。现在：/);
  assert.deepEqual(s.calls, ['open https://www.bilibili.com/', 'click {"ref":1}', 'click {"ref":1} hold 1500']);
  const runs = s.runs();
  await assert.rejects(s.run(tools, 'page_click', { ref: 1, hold: 30 }), /hold 是按住的秒数，大于 0、最多 10/);
  assert.equal(s.runs(), runs, 'refused before the browser is touched');
  await assert.rejects(s.run(tools, 'page_scroll', { direction: 'left' }), /up 或 down/);
  await assert.rejects(s.run(tools, 'page_shot'), /宿主图片存储不可用/);
});

test('a refused save explains itself', async t => {
  const s = setup(t);
  await assert.rejects(s.run(s.tools(), 'procedure_save', { json: '{"name":"a/b"}' }), /没有保存：name：/);
});

test('a bad number is refused before the browser is touched', async t => {
  const s = setup(t);
  const tools = s.tools();
  await assert.rejects(s.run(tools, 'page_click', { ref: 0 }), /编号/);
  await assert.rejects(s.run(tools, 'page_read', { page: -1 }), /page/);
  await assert.rejects(s.run(tools, 'page_read', { ref: -1 }), /编号/);
  await assert.rejects(s.run(tools, 'page_wait', { text: '' }), /text/);
  assert.equal(s.runs(), 0);
});

test('page_open refuses anything but web addresses before the browser is touched', async t => {
  const s = setup(t);
  for (const url of ['file:///C:/', 'javascript:alert(1)', 'data:text/html,x', 'edge://settings']) await assert.rejects(s.run(s.tools(), 'page_open', { url }), /只能打开 http 或 https 地址/);
  assert.equal(s.runs(), 0);
  assert.deepEqual(s.calls, []);
});

test('page_type says the box content is replaced', t => {
  assert.match(setup(t).tools().find(tool => tool.name === 'page_type')!.description, /replacing/i);
});

const dm = (extra: object = {}) => JSON.stringify({
  name: '读私信', category: 'bilibili', description: '读阿明的私信', params: { uid: { type: 'string', required: true } },
  steps: [{ open: 'https://message.bilibili.com/#/whisper/mid{{uid}}' }, { extract: { list: { css: '.msg' }, fields: { id: { css: '.msg', attr: 'data-id' }, text: { css: '.text' } } } }],
  messages: { channel: 'bilibili', accountId: 'me', conversationType: 'private', conversationId: '{{uid}}', messageId: '{{id}}', speakerId: '{{uid}}', content: '{{text}}' }, ...extra,
});

test('a saved operation is found with computer_use and run with procedure_run, without the model', async t => {
  const s = setup(t);
  assert.match(await s.run(s.tools(), 'procedure_save', { json: dm() }), /^已保存 bilibili\/读私信（第 1 版）/);
  assert.match(await s.run(s.tools(), 'procedure_note', { category: 'bilibili', text: '网站：bilibili.com（B站）' }), /^已写好 bilibili 的说明（第 1 版）/);
  assert.equal(s.tools().length, 14, 'saving never adds a tool');
  assert.match(await s.run(s.tools(), 'computer_use', { target: 'B站' }), /^bilibili\n网站：bilibili\.com（B站）\n操作：读私信\n/);
  assert.match(await s.run(s.tools(), 'computer_use', {}), /^现在能用：page_\*（你自己的浏览器）、desktop（[^）]+）、procedure_\*（学会的操作）。\n学会的操作：bilibili（1 个）/, 'asked without a target, her modules come first');
  const out = await s.run(s.tools(), 'procedure_run', { path: 'bilibili/读私信', args: { uid: '42' } });
  assert.match(out, /"rows":\[\{"uid":"42","id":"m1","text":"你好"\}\]/);
  assert.match(out, /新记进归档 1 条/);
  await assert.rejects(s.run(s.tools(), 'procedure_run', { path: 'bilibili/读私信', args: {} }), /缺少参数 uid/);
  await assert.rejects(s.run(s.tools(), 'procedure_run', { path: 'bilibili/没有' }), /没有 bilibili\/没有 这个操作/);
});

test('a failing archive write is told after the result, never in its place', async t => {
  const s = setup(t, async () => { throw new Error('找不到这一轮的开始，没有记进归档'); });
  s.library.save(dm());
  const out = await s.run(s.tools(), 'procedure_run', { path: 'bilibili/读私信', args: { uid: '42' } });
  assert.match(out, /"rows":\[/);
  assert.match(out, /（没能记进归档：找不到这一轮的开始，没有记进归档）/);
});

test('a run that is cut off is noted as failed before the error goes on', async t => {
  const s = setup(t, undefined, new Error('操作等得太久'));
  s.library.save(dm());
  await assert.rejects(s.run(s.tools(), 'procedure_run', { path: 'bilibili/读私信', args: { uid: '1' } }), /操作等得太久/);
  assert.match(s.library.lastRun('bilibili/读私信')?.detail ?? '', /操作等得太久/);
});

test('a broken newest version falls back to a kept one, and she is told her newest failed', async t => {
  const s = setup(t, undefined, undefined, { extract: async (spec: { list: { css: string } }) => spec.list.css === '.new' ? [] : [{ uid: '42', id: 'm1', text: '你好' }] });
  const version = (css: string) => JSON.stringify({ name: '读私信', category: 'bilibili', description: '读私信', params: {}, steps: [{ open: 'https://example.com/' }, { extract: { list: { css }, fields: { id: { css, attr: 'data-id' } } } }] });
  s.library.save(version('.msg'));
  s.library.save(version('.new'));
  const out = await s.run(s.tools(), 'procedure_run', { path: 'bilibili/读私信' });
  assert.match(out, /^\{"rows":\[\{"uid":"42","id":"m1","text":"你好"\}\]\}\n（最新版第 2 步（提取 选择器 \.new）没跑通：一条都没有提取到.*这次退回第 1 版跑通了。/);
});

test('procedure_run reports the kept version that may have sent something and stops retrying', async t => {
  const opened: string[] = [];
  const s = setup(t, undefined, undefined, {
    open: async (url: string) => {
      opened.push(url);
      if (url.endsWith('/new')) throw new Error('新版打不开');
      if (url.endsWith('/check')) throw new Error('提交后的确认页打不开');
    },
  });
  const save = (steps: object[]) => s.library.save(JSON.stringify({ name: '存档', category: '测试', description: '保存测试表单', params: {}, steps }));
  save([{ open: 'https://example.com/oldest' }]);
  save([{ open: 'https://example.com/form' }, { click: { role: 'button', name: '提交' }, outward: true }, { open: 'https://example.com/check' }]);
  save([{ open: 'https://example.com/new' }]);
  const path = '测试/存档';
  const out = await s.run(s.tools(), 'procedure_run', { path });
  assert.deepEqual(opened, ['https://example.com/new', 'https://example.com/form', 'https://example.com/check']);
  assert.equal(s.calls.length, 1);
  assert.match(out, /第 2 版.*第 3 步.*提交后的确认页打不开/);
  assert.match(out, /可能已经发出.*不要直接重跑/);
  assert.doesNotMatch(out, /还没有任何向外的动作/);
  assert.match(s.library.lastRun(path)?.detail ?? '', /第 2 版.*第 3 步/);
});

test('the desktop tool is there only when her switch is on; its screenshot goes into the next message', async t => {
  const s = setup(t);
  assert.equal(s.tools('off').some(tool => tool.name === 'desktop'), false);
  const dir = mkdtempSync(join(tmpdir(), 'computer-tools-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const library = createProcedureLibrary(dir);
  const saved: unknown[] = [], deferred: unknown[] = [];
  const desktop = { act: async (input: { action: string }) => input.action === 'shot' ? { text: '微信 的截图附在下一条消息里', image: { data: Buffer.from('png'), mediaType: 'image/png' as const } } : { text: '已按 tab。' } };
  const make = (attachments: unknown) => computerTools({ agent: { id: 'home-1' } as unknown as Agent, browser: { run: async () => { throw new Error('no browser'); } }, library, recorder: { record: async () => ({ written: 0, skipped: 0, outOfScope: false }) }, attachments: () => attachments as never, desktop });
  const store = { saveImages: async (images: unknown[]) => { saved.push(...images); return [{ id: 'a1' }]; } };
  const context = { signal: new AbortController().signal, deferContext: (message: unknown) => { deferred.push(message); } } as never;
  const tool = make(store).find(item => item.name === 'desktop')!;
  assert.equal(await tool.execute({ action: 'shot' } as never, context), '微信 的截图附在下一条消息里');
  assert.equal(saved.length, 1);
  assert.match(JSON.stringify(deferred), /这是伙伴电脑上当前窗口的截图/);
  assert.equal(await tool.execute({ action: 'press', key: 'tab' } as never, context), '已按 tab。');
  assert.equal(deferred.length, 1, 'no image, nothing deferred');
  const blind = make(undefined).find(item => item.name === 'desktop')!;
  assert.match(await blind.execute({ action: 'shot' } as never, context) as string, /^微信 的截图附在下一条消息里（宿主图片存储不可用，看不到截图）$/);
});

test('desktop describes and operates only the selected mode', async t => {
  const s = setup(t);
  const [back, front] = [s.tools('back'), s.tools('front')];
  assert.equal(back.find(tool => tool.name === 'desktop')!.description, 'Inspect the current window screenshot and interact by pixel coordinates. Always inspect the screen before acting.');
  assert.deepEqual(front.filter(tool => tool.name === 'desktop').map(tool => tool.description), ['Inspect the full screen and control the real mouse and keyboard; double-pressing Esc or clicking Stop halts access. Always inspect the screen before acting.']);
  assert.match(await s.run(back, 'desktop'), /open.*shot/);
  assert.match(await s.run(front, 'desktop'), /shot/);
  assert.equal(await s.run(front, 'desktop', { action: 'shot' }), '前台');
});

test('page_* and desktop tools ignore zero/empty/null optional pads without losing valid zero semantics or validation', async t => {
  const readCalls: Array<{ page?: number; ref?: number }> = [];
  const waitCalls: Array<{ condition: unknown; timeoutMs: number }> = [];
  const scrollCalls: Array<{ direction: string; target?: unknown }> = [];
  const s = setup(t, undefined, undefined, {
    read: async (opts: { page?: number; ref?: number } = {}) => {
      readCalls.push(opts);
      return opts.ref !== undefined ? `[${opts.ref}] button 确定` : `页${opts.page ?? 1} · u`;
    },
    wait: async (condition: unknown, timeoutMs: number) => { waitCalls.push({ condition, timeoutMs }); },
    scroll: async (direction: string, target?: unknown) => { scrollCalls.push({ direction, target }); },
  });
  const tools = s.tools('off');

  // page_read: page: 0 -> default page 1; ref: 0 -> whole page; null blocked by dsh-tools schema
  assert.equal(await s.run(tools, 'page_read', { page: 0, ref: 0 }), '页1 · u');
  assert.equal(await s.run(tools, 'page_read', { page: 2, ref: 0 }), '页2 · u');
  assert.equal(await s.run(tools, 'page_read', { page: 0, ref: 3 }), '[3] button 确定');
  assert.deepEqual(readCalls.slice(0, 3), [{}, { page: 2 }, { ref: 3 }]);
  await assert.rejects(s.run(tools, 'page_read', { page: null, ref: null }), /must be an integer/);
  await assert.rejects(s.run(tools, 'page_read', { page: 1.5 }), /page|must be an integer/);

  // page_click: hold: 0 -> plain click; ref: 0 or negative hold still rejected
  assert.match(await s.run(tools, 'page_click', { ref: 1, hold: 0 }), /^已点击 \[1\]。现在：/);
  assert.deepEqual(s.calls.slice(-1), ['click {"ref":1}']);
  await assert.rejects(s.run(tools, 'page_click', { ref: 0, hold: 0 }), /编号/);
  await assert.rejects(s.run(tools, 'page_click', { ref: 1, hold: -1 }), /hold 是按住的秒数/);

  // page_scroll: ref: 0 -> viewport scroll; empty direction or negative ref rejected
  await s.run(tools, 'page_scroll', { direction: 'down', ref: 0 });
  assert.deepEqual(scrollCalls, [{ direction: 'down', target: undefined }]);
  await assert.rejects(s.run(tools, 'page_scroll', { direction: '', ref: 0 }), /up 或 down/);
  await assert.rejects(s.run(tools, 'page_scroll', { direction: 'down', ref: -1 }), /编号/);

  // page_wait: empty text with valid ref verifies ref; seconds: 0 defaults to 10; invalid cases rejected before browser
  readCalls.length = 0;
  assert.equal(await s.run(tools, 'page_wait', { ref: 3, text: '', seconds: 0 }), '[3] 还在。');
  assert.equal(await s.run(tools, 'page_wait', { ref: 3, text: '   ' }), '[3] 还在。');
  assert.equal(await s.run(tools, 'page_wait', { text: '完成', ref: 0, seconds: 0 }), '等到了「完成」。');
  assert.deepEqual(waitCalls, [{ condition: { text: '完成' }, timeoutMs: 10_000 }]);
  const runsBeforeErr = s.runs();
  await assert.rejects(s.run(tools, 'page_wait', { text: '', ref: 0 }), /text/);
  await assert.rejects(s.run(tools, 'page_wait', { text: 'ok', seconds: -1 }), /seconds/);
  await assert.rejects(s.run(tools, 'page_wait', { text: 'ok', seconds: 61 }), /seconds/);
  await assert.rejects(s.run(tools, 'page_wait', { text: 'ok', ref: -1 }), /编号/);
  assert.equal(s.runs(), runsBeforeErr);

  // computer_use / procedure_save / page_open: empty string handled, null blocked by dsh-tools schema
  assert.equal(await s.run(tools, 'computer_use', { target: '' }), await s.run(tools, 'computer_use', {}));
  await assert.rejects(s.run(tools, 'computer_use', { target: null as never }), /must be a string/);
  await assert.rejects(s.run(tools, 'page_open', { url: null as never }), /must be a string/);

  // desktop tool wired to real createDesktop: blank action -> guide, zero coordinates preserved, optional hold/seconds/every normalized
  const dir = mkdtempSync(join(tmpdir(), 'computer-desktop-pad-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const driverCalls: Array<[string, Record<string, unknown>]> = [];
  const win = { hwnd: 101, pid: 1, exe: 'Weixin', title: '微信', minimized: false, width: 1280, height: 1024 };
  const realDesktop = createDesktop({
    settleMs: 0,
    appearMs: 50,
    secondMs: 4,
    driver: {
      call: async (op, args = {}) => {
        driverCalls.push([op, args]);
        if (op === 'windows') return { windows: [win], foreground: 101 };
        if (op === 'shot') {
          writeFileSync(String(args.file), 'png');
          return { width: 1280, height: 1024, clientWidth: 1280, clientHeight: 1024 };
        }
        if (op === 'sheet') {
          writeFileSync(String(args.file), 'jpg');
          return {};
        }
        return {};
      },
    },
  });
  const dTools = computerTools({
    agent: { id: 'home-pad' } as unknown as Agent,
    browser: { run: async () => { throw new Error('unused'); } },
    library: createProcedureLibrary(dir),
    recorder: { record: async () => ({ written: 0, skipped: 0, outOfScope: false }) },
    attachments: () => undefined,
    desktop: realDesktop,
  });
  assert.match(await s.run(dTools, 'procedure_save', { json: '' }), /^操作文件的格式/);

  const guide = await s.run(dTools, 'desktop', {});
  assert.equal(await s.run(dTools, 'desktop', { action: '' }), guide);
  assert.equal(await s.run(dTools, 'desktop', { action: '   ', x: 0, y: 0, seconds: 0 }), guide);
  assert.equal(driverCalls.length, 0, 'blank desktop action returns guide without calling driver');
  await assert.rejects(s.run(dTools, 'desktop', { action: 'bogus' }), /不认识的 action/);

  // Open window (empty app lists windows), then click at valid (0, 0) with hold: 0 -> plain click
  assert.match(await s.run(dTools, 'desktop', { action: 'open', app: '' }), /微信/);
  await s.run(dTools, 'desktop', { action: 'open', app: '微信' });
  const clickZero = await s.run(dTools, 'desktop', { action: 'click', x: 0, y: 0, hold: 0 });
  assert.match(clickZero, /^已点击。/);
  assert.deepEqual(driverCalls.filter(([op]) => op === 'click').at(-1)![1], { hwnd: 101, x: 0, y: 0, right: false, count: 1, hold: 0 });

  const pressZero = await s.run(dTools, 'desktop', { action: 'press', key: 'w', hold: 0 });
  assert.match(pressZero, /^已按 w。/);
  await assert.rejects(s.run(dTools, 'desktop', { action: 'click', x: 1, y: 1, hold: -1 }), /hold 是按住的秒数/);

  // swipe with seconds: 0 uses length-based duration; seconds: -1 still rejects
  await s.run(dTools, 'desktop', { action: 'swipe', path: [[0, 0], [300, 0]], seconds: 0 });
  assert.equal(driverCalls.filter(([op]) => op === 'stroke').at(-1)![1].ms, 300);
  await assert.rejects(s.run(dTools, 'desktop', { action: 'swipe', path: [[0, 0], [300, 0]], seconds: -1 }), /seconds/);

  // type: x: 0, y: 0 preserved as click-before-type; omitted x/y avoids click; empty text rejects
  await s.run(dTools, 'desktop', { action: 'type', text: 'abc' });
  const clicksAfterPlainType = driverCalls.filter(([op]) => op === 'click').length;
  await s.run(dTools, 'desktop', { action: 'type', text: 'xyz', x: 0, y: 0 });
  assert.equal(driverCalls.filter(([op]) => op === 'click').length, clicksAfterPlainType + 1, 'pixel (0, 0) is a real target coordinate');
  await assert.rejects(s.run(dTools, 'desktop', { action: 'type', text: '' }), /text 不能是空的/);

  // record: every: 0 defaults to 1, seconds: 0 remains rejected; review: at: 0 & from: 0, to: 0 succeed while from > 0, to: 0 rejects
  await assert.rejects(s.run(dTools, 'desktop', { action: 'record', seconds: 0 }), /seconds 要在 1 到/);
  const recOut = await s.run(dTools, 'desktop', { action: 'record', seconds: 1, every: 0 });
  assert.match(recOut, /^录好了。/);
  assert.match(await s.run(dTools, 'desktop', { action: 'review', at: 0 }), /^下一条消息里是第 0s 的那一帧。/);
  assert.match(await s.run(dTools, 'desktop', { action: 'review', from: 0, to: 0 }), /2 帧/);
  await assert.rejects(s.run(dTools, 'desktop', { action: 'review', from: 5, to: 0 }), /to 要比 from 大/);
});

test('representative computer tools normalize padding safely through real DSH tool dispatch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'computer-dsh-dispatch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const driverCalls: Array<[string, Record<string, unknown>]> = [];
  const win = { hwnd: 202, pid: 2, exe: 'Calc', title: '计算器', minimized: false, width: 800, height: 600 };
  const pageCalls: string[] = [];
  const fakePage = {
    read: async (opts: { page?: number; ref?: number } = {}) => { pageCalls.push(`read:${JSON.stringify(opts)}`); return `页${opts.page ?? 1}`; },
    wait: async (_c: unknown, ms: number) => { pageCalls.push(`wait:${ms}`); },
    click: async (target: unknown, hold?: number) => { pageCalls.push(`click:${JSON.stringify(target)}:${hold ?? 0}`); },
    brief: async () => '页 · u',
  } as unknown as Page;
  const mockDesktop = createDesktop({
    settleMs: 0,
    appearMs: 20,
    secondMs: 4,
    driver: {
      call: async (op, args = {}) => {
        driverCalls.push([op, args]);
        if (op === 'windows') return { windows: [win], foreground: 202 };
        if (op === 'shot') {
          writeFileSync(String(args.file), 'png');
          return { width: 800, height: 600, clientWidth: 800, clientHeight: 600 };
        }
        return {};
      },
    },
  });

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
    if (idx === 0) return call('page_read', { page: 0, ref: 0 });
    if (idx === 1) return call('page_wait', { ref: 3, text: '', seconds: 0 });
    if (idx === 2) return call('desktop', { action: '   ', x: 0, y: 0, seconds: 0 });
    if (idx === 3) return call('desktop', { action: 'open', app: '' });
    if (idx === 4) return call('desktop', { action: 'open', app: '计算器' });
    if (idx === 5) return call('desktop', { action: 'click', x: 0, y: 0, hold: 0 });
    if (idx === 6) return call('page_click', { ref: 0, hold: 0 });
    if (idx === 7) return call('desktop', { action: 'record', seconds: 0 });
    if (idx === 8) return call('page_read', { page: null });
    return textResponse('完成');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('computer-dsh-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const tools = computerTools({
    agent,
    browser: { run: work => work(fakePage, new AbortController().signal) },
    library: createProcedureLibrary(dir),
    recorder: { record: async () => ({ written: 0, skipped: 0, outOfScope: false }) },
    attachments: () => undefined,
    desktop: mockDesktop,
  });
  for (const tool of tools) cleanup.push(ctx.tools.register(tool));

  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '操作一下' }] }));
  await agent.whenIdle();

  assert.equal(errors.length, 0);
  const results = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 9);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, false);
  assert.equal(msgText(0), '页1');
  assert.equal(results[1]!.data.message.isError, false);
  assert.equal(msgText(1), '[3] 还在。');
  assert.equal(results[2]!.data.message.isError, false);
  assert.match(msgText(2), /先用 open 选窗口/);
  assert.equal(results[3]!.data.message.isError, false);
  assert.match(msgText(3), /计算器/);
  assert.equal(results[4]!.data.message.isError, false);
  assert.equal(results[5]!.data.message.isError, false);
  assert.match(msgText(5), /^已点击。/);
  assert.deepEqual(driverCalls.filter(([op]) => op === 'click'), [['click', { hwnd: 202, x: 0, y: 0, right: false, count: 1, hold: 0 }]]);
  assert.equal(pageCalls.some(c => c.startsWith('click:')), false);
  assert.equal(results[6]!.data.message.isError, true);
  assert.match(msgText(6), /编号/);
  assert.equal(results[7]!.data.message.isError, true);
  assert.match(msgText(7), /seconds 要在 1 到/);
  assert.equal(results[8]!.data.message.isError, true);
  assert.match(msgText(8), /must be an integer/);
});
