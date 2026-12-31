#!/usr/bin/env node
/*
 * 手账四本 · 浏览器真实交互 smoke（零夹具依赖：自带静态服务器 + 假数据）
 *
 *   PLAYWRIGHT_CORE_PATH=<playwright-core 所在目录> node tests/handbook-smoke.mjs   （在仓库根运行）
 *   可选：EDGE_PATH=<msedge.exe / chrome.exe>，HEADED=1，SMOKE_SHOTS=<截图输出目录>
 *
 * 说明：本脚本只起 127.0.0.1 的临时静态服务，数据全部是脚本内虚构夹具，
 * 不读取任何真实世界 / 私人目录。需要本机有 Edge 或 Chrome，以及 playwright-core；
 * 两者都不是包依赖（room 包本身零依赖）。CSP 与上游 roomRoute 保持一致，用来
 * 验证内联样式、截图、同源 iframe 与同源接口都在真实 CSP 下工作。
 *
 * 覆盖：空世界四本空态 → 通用示例切换 → 示例画墙/详情/Esc → 键盘分册；
 * 真实数据（四本 / 计数 / 日记只留日期 / Markdown 安全渲染 / 坏文本重试 /
 * 画墙与详情 / 真实声音 / 其他筛选 / 筛选空态）→ 坏索引容错 → 360/390 无横向溢出；
 * bridge：openHandbook 幂等、book 选项、关闭按钮、Esc 两级（详情回目录、再收起）、
 * 焦点归还、inert、无外部请求、无 console 错误 / 未捕获异常。
 */
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

// 脚本在仓库 tests/，被加载的包文件在 packages/dsh-world-room/。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'dsh-world-room');
const WORLD = '/dsh-world/worlds/demo';
const ROOM = WORLD + '/room';
const SNAPSHOT_URL = WORLD + '/console/snapshot';
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'self'";

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function makeWav(sampleRate = 8000, seconds = 0.18) {
  const count = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) data.writeInt16LE(Math.round(Math.sin(i / 9) * 1200), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
const WAV = makeWav();

const MD_NOTE = '# 随手记\n\n第一段带 **重点** 和 `行内代码`。\n\n- 第一条\n- 第二条\n\n> 引用一句\n\n—— 写于冬夜\n';
const MD_FLAKY = '# 终于读到了\n\n第二次就成功了。\n';
const MD_XSS = '# 转义测试\n\n<script>window.__xss = 1</script>\n\n<img src=x onerror="window.__xss = 1">\n\n[点我](javascript:window.__xss=1)\n';
const MD_WIKI = '# 阿青\n\n认识的一位朋友。\n\n- 喜欢散步\n- 爱喝茶\n\n—— 记于初见\n';
const MD_READING = '# 读过的书\n\n> 书里的一句话。\n\n读后的一点想法。\n';

const item = (pathValue, title, date, time, size, ext) => ({
  title, path: pathValue, folder: pathValue.includes('/') ? pathValue.slice(0, pathValue.lastIndexOf('/')) : '',
  date, time, size, ext, mtime: `${date} ${time}`
});

const EMPTY_INDEX = { schema: 1, world: 'demo', timezone: 'Asia/Shanghai', generatedAt: '2026-12-31 12:00:00', counts: {}, total: 0, books: [] };
EMPTY_INDEX.books = [
  { id: 'diary', title: '日记', kicker: '日子', unit: '篇', blurb: '一天一天写下来的日子，按日期倒着排。', countLabel: '篇日记', kindLabel: '日记', count: 0, range: '', items: [] },
  { id: 'wiki', title: '认识', kicker: '认识', unit: '页', blurb: '她认识的、想记住的事与人。', countLabel: '页认识', kindLabel: '认识页', count: 0, range: '', items: [] },
  { id: 'gallery', title: '画册', kicker: '画', unit: '张', blurb: '自己画的、和 AI 一起画的，按日子新到旧挂好。', countLabel: '张画', kindLabel: '画', count: 0, range: '', items: [] },
  { id: 'audio', title: '声音', kicker: '声音', unit: '段', blurb: '翻唱、录音和声音片段。', countLabel: '段声音', kindLabel: '声音', count: 0, range: '', items: [] },
  { id: 'notes', title: '笔记', kicker: '笔记', unit: '篇', blurb: '学来的、试过的、还没想明白的，都先记在这里。', countLabel: '篇笔记', kindLabel: '笔记', count: 0, range: '', items: [] },
  { id: 'reading', title: '书架', kicker: '读', unit: '篇', blurb: '读过的书，留下的页边与读后。', countLabel: '篇读书笔记', kindLabel: '读书笔记', count: 0, range: '', items: [] }
];
EMPTY_INDEX.counts = { diary: 0, wiki: 0, gallery: 0, audio: 0, notes: 0, reading: 0 };

function makeIndex(spec) {
  const ids = ['diary', 'wiki', 'gallery', 'audio', 'notes', 'reading'];
  const counts = {};
  for (const id of ids) counts[id] = (spec[id] || []).length;
  const total = ids.reduce((sum, id) => sum + counts[id], 0);
  return {
    schema: 1, world: 'demo', timezone: 'Asia/Shanghai', generatedAt: '2026-12-31 12:00:00', counts, total,
    books: EMPTY_INDEX.books.map((book) => ({
      ...book,
      count: counts[book.id],
      range: book.id === 'diary' && counts.diary ? '2026.12.30 → 2026.12.31' : '',
      items: spec[book.id] || []
    }))
  };
}

const REAL_INDEX = makeIndex({
  diary: [item('2026-12-31.md', '2026-12-31', '2026-12-31', '20:30', 312, 'md'), item('2026-12-30.md', '2026-12-30', '2026-12-30', '21:00', 280, 'md')],
  wiki: [item('阿青.md', '阿青', '2026-12-20', '08:00', 180, 'md')],
  gallery: [item('2026/窗 花.png', '窗花', '2026-12-29', '11:00', PNG.length, 'png'), item('sub/夜色.png', '夜色', '2026-12-28', '21:00', PNG.length, 'png')],
  audio: [item('雨 声.wav', '雨声', '2026-12-26', '12:00', WAV.length, 'wav')],
  notes: [item('sub/随手记.md', '随手记', '2026-12-27', '13:00', 160, 'md'), item('flaky.md', '读不到的一页', '2026-12-25', '09:00', 80, 'md'), item('xss.md', '转义测试', '2026-12-24', '10:00', 120, 'md')],
  reading: [item('书.md', '读过的书', '2026-12-22', '16:00', 90, 'md')]
});
const PARTIAL_INDEX = makeIndex({ wiki: [item('阿青.md', '阿青', '2026-12-20', '08:00', 180, 'md')] });
const BROKEN_INDEX = makeIndex({
  gallery: [item('坏掉.png', '坏掉的画', '2026-12-29', '11:00', 10, 'png')],
  audio: [item('坏声音.wav', '坏掉的声音', '2026-12-26', '12:00', 10, 'wav')]
});

const HOST_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>小屋 · 宿主</title><link rel="icon" href="data:,">
<style>body{margin:0;padding:28px;font-family:"Microsoft YaHei UI","Microsoft YaHei",sans-serif;background:#efe0d5;color:#4a333d}main{max-width:720px;margin:0 auto}h1{font-family:Georgia,serif;letter-spacing:.1em}button{height:34px;padding:0 14px;margin:6px 6px 6px 0;border-radius:999px;border:1px solid #d6bfb2;background:#fffaf3;color:#6f3b4e;font:600 12px "Microsoft YaHei UI","Microsoft YaHei",sans-serif;cursor:pointer}</style>
</head><body><main><h1>小屋 · 宿主页</h1><p>用来验证 handook bridge 的 iframe 覆盖层。</p>
<button id="open" type="button">打开手账</button><button id="open-gallery" type="button">打开画册</button><button id="open-notes" type="button">打开笔记</button>
<p id="status">宿主就绪</p></main>
<script type="module" src="./host.js"></script></body></html>`;

const HOST_JS = `import { openHandbook, closeHandbook, isHandbookOpen } from './js/handbook-bridge.js';
window.__bridge = { openHandbook, closeHandbook, isHandbookOpen };
document.getElementById('open').addEventListener('click', () => { window.__handle = openHandbook(); document.getElementById('status').textContent = '已打开'; });
document.getElementById('open-gallery').addEventListener('click', () => { window.__handle = openHandbook({ book: 'gallery' }); });
document.getElementById('open-notes').addEventListener('click', () => { window.__handle = openHandbook({ book: 'notes' }); });
`;

const FILES = {
  '/handbook.html': ['handbook.html', 'text/html; charset=utf-8'],
  '/js/handbook.js': ['js/handbook.js', 'text/javascript; charset=utf-8'],
  '/js/handbook-bridge.js': ['js/handbook-bridge.js', 'text/javascript; charset=utf-8']
};
const fileCache = {};
for (const [route, [file]] of Object.entries(FILES)) fileCache[route] = await readFile(path.join(ROOT, file));

const state = { fixture: 'real', flakySeen: new Set(), requests: [] };

function json(res, status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': CSP
  });
  res.end(text);
}
function send(res, status, body, type, extra = {}) {
  res.writeHead(status, {
    'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': CSP, ...extra
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;
  state.requests.push({ method: req.method, url: req.url, range: req.headers.range || '' });
  try {
    if (pathname === SNAPSHOT_URL) {
      if (state.fixture === 'invalid') return json(res, 200, 'oops snapshot is not json');
      const names = { empty: '空白', real: '晨光', partial: '只有一页', broken: '坏图测试' };
      return json(res, 200, { name: names[state.fixture] || '演示世界', worldId: 'demo', timeZone: 'Asia/Shanghai', now: '2026-12-31T04:00:00.000Z' });
    }
    if (pathname === ROOM + '/shelf-index') {
      if (state.fixture === 'invalid') return json(res, 200, 'oops index is not json');
      const index = { empty: EMPTY_INDEX, real: REAL_INDEX, partial: PARTIAL_INDEX, broken: BROKEN_INDEX }[state.fixture] || EMPTY_INDEX;
      return json(res, 200, index);
    }
    if (pathname === ROOM + '/shelf-text') {
      const book = url.searchParams.get('book') || '';
      const itemPath = url.searchParams.get('path') || '';
      if (book === 'diary' || !['wiki', 'notes', 'reading'].includes(book)) return json(res, 400, { error: '这个类别不提供正文' });
      if (book === 'notes' && itemPath === 'flaky.md' && !state.flakySeen.has(itemPath)) {
        state.flakySeen.add(itemPath);
        return json(res, 200, { error: '暂时读不到这一页' });
      }
      const map = {
        'wiki|阿青.md': MD_WIKI, 'notes|sub/随手记.md': MD_NOTE, 'notes|flaky.md': MD_FLAKY,
        'notes|xss.md': MD_XSS, 'reading|书.md': MD_READING
      };
      const text = map[`${book}|${itemPath}`];
      if (text == null) return json(res, 404, { error: '没有这一页' });
      return json(res, 200, { path: itemPath, text, size: Buffer.byteLength(text), mtime: '2026-12-27T13:00:00.000Z' });
    }
    if (pathname === ROOM + '/shelf-audio') {
      const itemPath = url.searchParams.get('path') || '';
      if (state.fixture === 'broken' || itemPath !== '雨 声.wav') return send(res, 200, 'not really audio', 'text/plain; charset=utf-8');
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (match) {
          const start = match[1] === '' ? Math.max(0, WAV.length - Number(match[2])) : Number(match[1]);
          const end = match[1] === '' || match[2] === '' ? WAV.length - 1 : Math.min(Number(match[2]), WAV.length - 1);
          if (start <= end && start < WAV.length) {
            return send(res, 206, WAV.subarray(start, end + 1), 'audio/wav', {
              'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${WAV.length}`, 'content-length': end - start + 1
            });
          }
        }
      }
      return send(res, 200, WAV, 'audio/wav', { 'accept-ranges': 'bytes', 'content-length': WAV.length });
    }
    const drawPrefix = ROOM + '/' + encodeURIComponent('画') + '/';
    if (pathname.startsWith(drawPrefix)) {
      let rel = '';
      try { rel = decodeURIComponent(pathname.slice(drawPrefix.length)); } catch { return json(res, 400, { error: 'bad path' }); }
      if (state.fixture === 'broken' || rel === '坏掉.png') return send(res, 200, 'not really an image', 'text/plain; charset=utf-8');
      if (rel === '2026/窗 花.png' || rel === 'sub/夜色.png') return send(res, 200, PNG, 'image/png', { 'content-length': PNG.length });
      return json(res, 404, { error: 'not found' });
    }
    if (pathname === ROOM + '/host.html') return send(res, 200, HOST_HTML, 'text/html; charset=utf-8');
    if (pathname === ROOM + '/host.js') return send(res, 200, HOST_JS, 'text/javascript; charset=utf-8');
    if (pathname === ROOM + '/' || pathname === ROOM + '/index.html') {
      return send(res, 200, '<!doctype html><meta charset="utf-8"><title>room stub</title><p>room stub</p>', 'text/html; charset=utf-8');
    }
    const file = FILES[pathname.slice(ROOM.length)];
    if (file) return send(res, 200, fileCache[pathname.slice(ROOM.length)], file[1]);
    return json(res, 404, { error: 'not found' });
  } catch (error) {
    return json(res, 500, { error: String(error && error.message || error) });
  }
});

function listen() {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

async function loadPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_CORE_PATH) candidates.push(pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE_PATH, 'index.mjs')).href);
  candidates.push('playwright-core');
  for (const candidate of candidates) {
    try { return await import(candidate); } catch { /* 试下一个 */ }
  }
  console.error('找不到 playwright-core：请设置 PLAYWRIGHT_CORE_PATH（其目录下应有 index.mjs）。');
  process.exit(2);
}

function findBrowser() {
  if (process.env.EDGE_PATH) return process.env.EDGE_PATH;
  for (const candidate of [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

const results = [];
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`  ✓ ${name}`); }
  catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  ✗ ${name}`);
    console.log('    ' + String(error && error.message || error).split('\n').join('\n    '));
  }
}

function watch(page) {
  const errors = [];
  const requests = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('requestfailed', (request) => errors.push(`requestfailed: ${request.url()} (${request.failure()?.errorText || ''})`));
  page.on('dialog', async (dialog) => { errors.push(`dialog: ${dialog.message()}`); await dialog.dismiss().catch(() => {}); });
  page.on('request', (request) => requests.push(request.url()));
  if (process.env.SMOKE_DEBUG) page.on('response', (response) => { if (response.status() >= 400) console.log(`  [HTTP ${response.status()}] ${response.url()}`); });
  return { errors, requests };
}

function assertNoExternal(requests, base, label) {
  const external = requests.filter((url) => !url.startsWith(base) && !url.startsWith('data:') && !url.startsWith('blob:'));
  assert.equal(external.length, 0, `${label} 发起了外部请求：${external.join(', ')}`);
}

async function clickEntry(page, key) {
  const ok = await page.evaluate((value) => {
    const element = Array.from(document.querySelectorAll('[data-open]')).find((node) => node.dataset.open === value);
    if (!element) return false;
    element.click();
    return true;
  }, key);
  assert.equal(ok, true, `找不到条目 ${key}`);
}

async function clickKey(page, key) {
  const ok = await page.evaluate((value) => {
    const element = Array.from(document.querySelectorAll('[data-goto]')).find((node) => node.dataset.goto === value);
    if (!element || element.disabled) return false;
    element.click();
    return true;
  }, key);
  assert.equal(ok, true, `找不到跳转 ${key}`);
}

async function main() {
  const playwright = await loadPlaywright();
  const executablePath = findBrowser();
  if (!executablePath) { console.error('找不到 Edge / Chrome：请设置 EDGE_PATH。'); process.exit(2); }
  const port = await listen();
  const base = `http://127.0.0.1:${port}`;
  const browser = await playwright.chromium.launch({ executablePath, headless: process.env.HEADED !== '1', args: ['--mute-audio', '--disable-background-timer-throttling'] });
  const shots = process.env.SMOKE_SHOTS || '';
  if (shots) await mkdir(shots, { recursive: true });
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: false }).catch(() => {}); };

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  console.log('== 手账四本 · 浏览器 smoke ==');
  console.log(`浏览器：${path.basename(executablePath)} / 临时服务：${base}`);

  /* ================= 空世界 ================= */
  console.log('\n[1] 空世界（真实索引全空）');
  state.fixture = 'empty';
  state.flakySeen.clear();
  const emptyPage = await context.newPage();
  const emptyWatch = watch(emptyPage);
  await emptyPage.goto(`${base}${ROOM}/handbook.html`);
  await emptyPage.waitForSelector('.book-tabs');
  const emptyTabCounts = (await emptyPage.locator('.book-tab .tab-count').allTextContents()).map((value) => value.replace(/\s+/g, ' ').trim());
  await step('默认是真实空世界：空态四本、计数全 0、不展示示例内容', async () => {
    assert.equal(await emptyPage.title(), '日记 · 空白 · 手账');
    assert.match(await emptyPage.locator('.notice').innerText(), /空世界/);
    assert.equal(await emptyPage.locator('#emptyTitle').innerText(), '还没有日记');
    assert.deepEqual(emptyTabCounts, ['00 篇', '00 张', '00 篇', '00 则']);
    const text = await emptyPage.locator('body').innerText();
    assert.ok(!text.includes('今天学了做窗花'), '空世界不应默认展示示例内容');
    assert.ok(!text.includes('通用示例') || text.includes('看看通用示例'));
    assert.equal(await emptyPage.locator('.sample-chip').count(), 0);
  });
  await shot(emptyPage, '01-empty-diary');
  await step('四本空态：还没有画 / 还没有笔记 / 这里还空着', async () => {
    await emptyPage.click('#tab-gallery');
    await emptyPage.waitForFunction(() => document.querySelector('#emptyTitle')?.textContent === '还没有画');
    await emptyPage.click('#tab-notes');
    await emptyPage.waitForFunction(() => document.querySelector('#emptyTitle')?.textContent === '还没有笔记');
    await emptyPage.click('#tab-others');
    await emptyPage.waitForFunction(() => document.querySelector('#emptyTitle')?.textContent === '这里还空着');
    assert.match(await emptyPage.locator('body').innerText(), /认识 0 · 声音 0 · 书架 0/);
    await emptyPage.click('#tab-diary');
  });
  await step('看看通用示例：四本示例出现且全部标「示例」，可切回真实空世界', async () => {
    await emptyPage.click('[data-action="go-sample"]');
    await emptyPage.waitForSelector('.notice--sample');
    assert.match(await emptyPage.locator('.notice').innerText(), /通用示例/);
    assert.match(await emptyPage.locator('.brand-text strong').innerText(), /空白 · 手账/);
    assert.ok((await emptyPage.locator('body').innerText()).includes('今天学了做窗花'));
    assert.ok((await emptyPage.locator('.sample-chip').count()) >= 1);
    const sampleTabs = (await emptyPage.locator('.book-tab .tab-count').allTextContents()).map((value) => value.replace(/\s+/g, ' ').trim());
    assert.deepEqual(sampleTabs, ['04 篇', '06 幅', '03 篇', '06 则']);
    assert.equal(await emptyPage.locator('.toc-item').count(), 4);
    await emptyPage.click('#tab-gallery');
    await emptyPage.waitForSelector('.wall');
    assert.equal(await emptyPage.locator('.art-card').count(), 6);
    await emptyPage.click('.art-card');
    await emptyPage.waitForSelector('.art-detail');
    assert.match(await emptyPage.locator('.art-detail').innerText(), /示例/);
    assert.match(await emptyPage.locator('.detail-title').innerText(), /窗花|薄荷|面|灯|饺|茶/);
    await emptyPage.keyboard.press('Escape');
    await emptyPage.waitForSelector('.wall');
    // 示例画作 Esc 后焦点回到刚才的画片
    const focusKey = await emptyPage.evaluate(() => document.activeElement?.dataset?.open || '');
    assert.ok(focusKey.startsWith('sample:gallery:'), `焦点应回到画片，实际 ${focusKey}`);
    await emptyPage.click('#mode-live');
    await emptyPage.waitForSelector('.notice--empty');
    assert.equal(await emptyPage.locator('#emptyTitle').innerText(), '还没有画', '切回真实时仍停在画册，显示画册空态');
    await emptyPage.click('#tab-diary');
    await emptyPage.waitForFunction(() => document.querySelector('#emptyTitle')?.textContent === '还没有日记');
    assert.ok(!(await emptyPage.locator('body').innerText()).includes('今天学了做窗花'));
  });
  await step('方向键 / Home / End 切换分册并保持焦点', async () => {
    await emptyPage.click('#tab-gallery');
    await emptyPage.waitForFunction(() => document.querySelector('.book-tab.is-active')?.dataset.book === 'gallery');
    await emptyPage.locator('#tab-gallery').focus();
    await emptyPage.keyboard.press('ArrowRight');
    await emptyPage.waitForFunction(() => document.querySelector('.book-tab.is-active')?.dataset.book === 'notes');
    assert.equal(await emptyPage.evaluate(() => document.activeElement.id), 'tab-notes');
    await emptyPage.keyboard.press('End');
    await emptyPage.waitForFunction(() => document.querySelector('.book-tab.is-active')?.dataset.book === 'others');
    await emptyPage.keyboard.press('Home');
    await emptyPage.waitForFunction(() => document.querySelector('.book-tab.is-active')?.dataset.book === 'diary');
    assert.equal(await emptyPage.evaluate(() => document.activeElement.id), 'tab-diary');
  });
  await step('空世界全程：无外部请求、无 console 错误 / 未捕获异常 / 弹窗', async () => {
    assertNoExternal(emptyWatch.requests, base, '空世界');
    const relevant = emptyWatch.errors.filter((line) => !line.includes('favicon'));
    assert.deepEqual(relevant, []);
  });
  await emptyPage.close();

  /* ================= 真实数据 ================= */
  console.log('\n[2] 真实数据（夹具：日记 2 / 画册 2 / 笔记 3 / 其他 3）');
  state.fixture = 'real';
  state.flakySeen.clear();
  state.requests.length = 0;
  const realPage = await context.newPage();
  const realWatch = watch(realPage);
  await realPage.goto(`${base}${ROOM}/handbook.html`);
  await realPage.waitForSelector('.book-tabs');
  await realPage.waitForSelector('.diary-leave');
  await step('世界名来自 ../console/snapshot；四本真实计数', async () => {
    assert.equal(await realPage.title(), '日记 · 晨光 · 手账');
    assert.match(await realPage.locator('.brand-text strong').innerText(), /晨光 · 手账/);
    assert.equal((await realPage.locator('.world-pill b').innerText()).trim(), '晨光');
    assert.match(await realPage.locator('.notice').innerText(), /真实手账/);
    const counts = (await realPage.locator('.book-tab .tab-count').allTextContents()).map((value) => value.replace(/\s+/g, ' ').trim());
    assert.deepEqual(counts, ['02 篇', '02 张', '03 篇', '03 则']);
  });
  await step('日记：默认打开首条（按日期倒序）；只展示日期 / 时间 / 存档，不请求正文', async () => {
    assert.equal(await realPage.locator('#detailTitle').innerText(), '2026 年 12 月 31 日');
    assert.match(await realPage.locator('.diary-leave').innerText(), /只收好了日期/);
    assert.equal(await realPage.locator('.md-body').count(), 0, '日记不应有 Markdown 正文');
    assert.equal(await realPage.locator('.toc-item').count(), 2);
    assert.equal(await realPage.locator('.toc-item').first().getAttribute('data-open'), 'live:diary:2026-12-31.md');
    const textRequests = state.requests.filter((request) => request.url.includes('shelf-text'));
    assert.equal(textRequests.filter((request) => request.url.includes('book=diary')).length, 0, '不得请求 diary 正文');
    await clickEntry(realPage, 'live:diary:2026-12-30.md');
    await realPage.waitForFunction(() => document.querySelector('#detailTitle')?.textContent === '2026 年 12 月 30 日');
    await realPage.keyboard.press('Escape');
    await realPage.waitForSelector('.reader-placeholder');
    assert.equal(await realPage.evaluate(() => document.activeElement?.dataset?.open || ''), 'live:diary:2026-12-30.md');
  });
  await shot(realPage, '02-real-diary');
  await step('笔记：Markdown 安全渲染（标题 / 粗体 / 行内代码 / 列表 / 引用 / 落款）', async () => {
    await realPage.click('#tab-notes');
    await realPage.waitForSelector('.md-body');
    assert.match(await realPage.locator('.md-body h3').innerText(), /随手记/);
    assert.equal((await realPage.locator('.md-body strong').innerText()).trim(), '重点');
    assert.equal((await realPage.locator('.md-body code').innerText()).trim(), '行内代码');
    assert.equal(await realPage.locator('.md-body ul.rich-list li').count(), 2);
    assert.match(await realPage.locator('.md-body blockquote').innerText(), /引用一句/);
    assert.match(await realPage.locator('.md-body .md-sign').innerText(), /写于冬夜/);
    assert.match(await realPage.locator('.entry-sign').innerText(), /记于 2026 年 12 月 27 日/);
    assert.match(await realPage.locator('.live-chip').first().innerText(), /只读/);
    assert.equal(await realPage.locator('.sample-chip').count(), 0, '真实模式不应出现示例标记');
  });
  await shot(realPage, '03-real-note');
  await step('正文读取失败：温和失败态 + 再试一次成功（不弹窗）', async () => {
    await clickEntry(realPage, 'live:notes:flaky.md');
    await realPage.waitForSelector('.text-state--error');
    assert.match(await realPage.locator('.text-state--error').innerText(), /这一页暂时读不出来/);
    assert.equal(await realPage.locator('#detailTitle').innerText(), '读不到的一页');
    await realPage.click('[data-action="retry-text"]');
    await realPage.waitForSelector('.md-body h3');
    assert.match(await realPage.locator('.md-body h3').innerText(), /终于读到了/);
    assert.ok(state.requests.filter((request) => request.url.includes('path=flaky.md')).length >= 2);
  });
  await step('转义测试：<script> / onerror / javascript: 都不执行、不产生标签', async () => {
    await clickEntry(realPage, 'live:notes:xss.md');
    await realPage.waitForFunction(() => document.querySelector('.md-body h3')?.textContent === '转义测试');
    assert.equal(await realPage.evaluate(() => window.__xss), undefined, '恶意脚本不得执行');
    assert.equal(await realPage.locator('.md-body script, .md-body img, .md-body iframe, .md-body a').count(), 0);
    const mdText = await realPage.locator('.md-body').innerText();
    assert.ok(mdText.includes('<script>window.__xss = 1</script>'), '原文应以文字形式显示');
    assert.ok(mdText.includes('<img src=x onerror="window.__xss = 1">'));
    assert.equal(await realPage.evaluate(() => document.querySelectorAll('.md-body *').length) > 0, true);
  });
  await step('其他：三类混排 + 筛选计数；真实声音播放器（带 controls）', async () => {
    await realPage.click('#tab-others');
    await realPage.waitForSelector('.sound-card--real');
    const filterCounts = (await realPage.locator('.filter-btn').allTextContents()).map((value) => value.replace(/\s+/g, ' ').trim());
    assert.deepEqual(filterCounts, ['全部3', '认识1', '声音1', '书架1']);
    assert.equal(await realPage.locator('.toc-item').count(), 3);
    const audio = realPage.locator('audio.audio-player');
    assert.equal(await audio.count(), 1);
    assert.equal(await audio.getAttribute('controls'), '');
    const src = await audio.getAttribute('src');
    assert.equal(src, './shelf-audio?path=' + encodeURIComponent('雨 声.wav'));
    assert.ok(state.requests.some((request) => request.url.includes('/room/shelf-audio?path=' + encodeURIComponent('雨 声.wav'))), '应请求 shelf-audio');
    assert.match(await realPage.locator('.sound-note').innerText(), /声音直接来自/);
    await realPage.click('#filter-people');
    await realPage.waitForFunction(() => document.querySelector('.md-body h3')?.textContent === '阿青');
    assert.equal(await realPage.locator('.toc-item').count(), 1);
    assert.equal(await realPage.locator('.type-strip--people').count(), 1);
    await realPage.click('#filter-reading');
    await realPage.waitForFunction(() => document.querySelector('.md-body h3')?.textContent === '读过的书');
    assert.equal(await realPage.locator('.type-strip--reading').count(), 1);
    assert.match(await realPage.locator('.md-body blockquote').innerText(), /书里的一句话/);
  });
  await shot(realPage, '04-real-others-reading');
  await step('画册：真实图片走 ./画/<encoded>，loading=lazy；画墙 / 详情 / 上一幅下一幅 / 返回画墙', async () => {
    await realPage.click('#tab-gallery');
    await realPage.waitForSelector('.wall');
    assert.equal(await realPage.locator('.art-card').count(), 2);
    const images = realPage.locator('.wall .art-card img.art-img');
    assert.equal(await images.count(), 2);
    for (const img of await images.all()) assert.equal(await img.getAttribute('loading'), 'lazy');
    assert.equal(await images.first().getAttribute('src'), './画/' + encodeURIComponent('2026/窗 花.png'));
    await realPage.waitForFunction(() => {
      const list = Array.from(document.querySelectorAll('.wall .art-card img.art-img'));
      return list.length === 2 && list.every((img) => img.complete && img.naturalWidth > 0);
    }, null, { timeout: 5000 });
    assert.equal(await realPage.locator('.art-frame.is-failed').count(), 0);
    await clickEntry(realPage, 'live:gallery:2026/窗 花.png');
    await realPage.waitForSelector('.art-detail');
    assert.equal(await realPage.locator('#detailTitle').innerText(), '窗花');
    assert.equal(await realPage.locator('.art-frame--real img.art-img').getAttribute('loading'), 'lazy');
    assert.equal(await realPage.locator('.art-frame--real img.art-img').getAttribute('alt'), '窗花');
    await realPage.waitForFunction(() => { const img = document.querySelector('.art-frame--real img.art-img'); return img && img.complete && img.naturalWidth > 0; });
    assert.match(await realPage.locator('.meta-list').innerText(), /PNG/);
    await clickKey(realPage, 'live:gallery:sub/夜色.png');
    await realPage.waitForFunction(() => document.querySelector('#detailTitle')?.textContent === '夜色');
    await clickKey(realPage, 'live:gallery:2026/窗 花.png');
    await realPage.waitForFunction(() => document.querySelector('#detailTitle')?.textContent === '窗花');
    await realPage.click('[data-action="back"]');
    await realPage.waitForSelector('.wall');
    assert.equal(await realPage.evaluate(() => document.activeElement?.dataset?.open || ''), 'live:gallery:2026/窗 花.png');
  });
  await shot(realPage, '05-real-gallery-detail');
  await step('真实模式全程：无外部请求、无 console 错误 / 未捕获异常 / 弹窗', async () => {
    assertNoExternal(realWatch.requests, base, '真实数据');
    assert.deepEqual(realWatch.errors, []);
  });
  await realPage.close();

  /* ================= 坏索引 / 空筛选 / 坏图坏声 ================= */
  console.log('\n[3] 容错（坏 JSON / 空筛选 / 坏图坏声）');
  state.fixture = 'invalid';
  const invalidPage = await context.newPage();
  const invalidWatch = watch(invalidPage);
  await invalidPage.goto(`${base}${ROOM}/handbook.html`);
  await invalidPage.waitForSelector('.book-tabs');
  await invalidPage.waitForSelector('#emptyTitle');
  await step('索引 / 快照返回坏 JSON：安静地显示四本空态，不抛错', async () => {
    assert.match(await invalidPage.locator('.notice').innerText(), /空世界/);
    assert.equal(await invalidPage.locator('#emptyTitle').innerText(), '还没有日记');
    assert.equal(await invalidPage.locator('.book-tab .tab-count b').first().innerText(), '00');
    assert.deepEqual(invalidWatch.errors, []);
    assertNoExternal(invalidWatch.requests, base, '坏索引');
  });
  await invalidPage.close();

  state.fixture = 'partial';
  const partialPage = await context.newPage();
  const partialWatch = watch(partialPage);
  await partialPage.goto(`${base}${ROOM}/handbook.html?book=others`);
  await partialPage.waitForSelector('.book-tabs');
  await partialPage.waitForFunction(() => document.querySelector('.book-tab.is-active')?.dataset.book === 'others');
  await step('?book=others 直接打开「其他」；空筛选显示「这一类还没有内容」+ 看全部', async () => {
    assert.equal(await partialPage.locator('.toc-item').count(), 1);
    assert.match(await partialPage.locator('.notice').innerText(), /真实手账/);
    const filterCounts = (await partialPage.locator('.filter-btn').allTextContents()).map((value) => value.replace(/\s+/g, ' ').trim());
    assert.deepEqual(filterCounts, ['全部1', '认识1', '声音0', '书架0']);
    await partialPage.click('#filter-audio');
    await partialPage.waitForSelector('.reader-placeholder');
    assert.match(await partialPage.locator('.reader-placeholder').innerText(), /这一类还没有内容/);
    assert.equal(await partialPage.locator('.toc-empty').count(), 1);
    assert.equal(await partialPage.locator('.toc-item').count(), 0);
    await partialPage.click('.reader-placeholder [data-filter="all"]');
    await partialPage.waitForFunction(() => document.querySelector('.md-body h3')?.textContent === '阿青');
    assert.equal(await partialPage.locator('.toc-item').count(), 1);
    assert.deepEqual(partialWatch.errors, []);
  });
  await partialPage.close();

  state.fixture = 'broken';
  const brokenPage = await context.newPage();
  const brokenWatch = watch(brokenPage);
  await brokenPage.goto(`${base}${ROOM}/handbook.html?book=gallery`);
  await brokenPage.waitForSelector('.wall');
  await brokenPage.waitForSelector('.art-frame.is-failed');
  await step('坏图：画墙显示占位「这张画暂时打不开」；详情同样有占位', async () => {
    assert.match(await brokenPage.locator('.art-fallback').innerText(), /这张画暂时打不开/);
    await brokenPage.click('.art-card');
    await brokenPage.waitForSelector('.art-detail');
    assert.equal(await brokenPage.locator('.art-frame--real.is-failed').count(), 1);
    assert.match(await brokenPage.locator('.art-frame--real .art-fallback').innerText(), /这张画暂时打不开/);
  });
  await brokenPage.click('#tab-others');
  await brokenPage.waitForSelector('.sound-card--real');
  await brokenPage.waitForSelector('.sound-card--real.is-failed', { timeout: 5000 }).catch(() => {});
  await step('坏声音：播放器显示占位文案，不弹窗、不崩溃', async () => {
    const failed = await brokenPage.locator('.sound-card--real.is-failed').count();
    assert.equal(failed, 1, '应标记 is-failed');
    assert.match(await brokenPage.locator('.sound-card--real .sound-error').innerText(), /这段声音暂时放不出来/);
    assert.equal(await brokenPage.evaluate(() => typeof window.__xss), 'undefined');
  });
  await brokenPage.close();

  /* ================= 窄屏 360 / 390 ================= */
  console.log('\n[4] 窄屏 360 / 390：无横向溢出');
  state.fixture = 'real';
  for (const width of [360, 390]) {
    const narrow = await context.newPage();
    await narrow.setViewportSize({ width, height: 800 });
    const narrowWatch = watch(narrow);
    await narrow.goto(`${base}${ROOM}/handbook.html`);
    await narrow.waitForSelector('.book-tabs');
    const noOverflow = async (label) => {
      const metrics = await narrow.evaluate(() => ({
        doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth,
        client: document.documentElement.clientWidth
      }));
      assert.ok(Math.max(metrics.doc, metrics.body) <= metrics.win + 1, `${label} 横向溢出：${JSON.stringify(metrics)}`);
    };
    await step(`${width}px：空/有内容各页（日记、笔记、其他、画墙、画作详情、示例）均无横向溢出`, async () => {
      await noOverflow('日记详情');
      await narrow.click('#tab-notes');
      await narrow.waitForSelector('.md-body');
      await noOverflow('笔记正文');
      await narrow.click('#tab-others');
      await narrow.waitForSelector('.sound-card--real');
      await noOverflow('其他-声音');
      await narrow.click('#filter-reading');
      await narrow.waitForSelector('.md-body');
      await noOverflow('其他-书架');
      await narrow.click('#tab-gallery');
      await narrow.waitForSelector('.wall');
      await noOverflow('画墙');
      await narrow.click('.art-card');
      await narrow.waitForSelector('.art-detail');
      await noOverflow('画作详情');
      await narrow.click('#tab-diary');
      await narrow.click('[data-action="back"]').catch(() => {});
      // 示例模式也检查一遍
      await narrow.click('#mode-sample');
      await narrow.waitForSelector('.notice--sample');
      await noOverflow('示例-日记');
      await narrow.click('#tab-gallery');
      await narrow.waitForSelector('.wall');
      await noOverflow('示例-画墙');
      await narrow.click('#tab-notes');
      await narrow.waitForSelector('.reader-card');
      await noOverflow('示例-笔记');
      await narrow.click('#tab-others');
      await narrow.waitForSelector('.reader-card');
      await noOverflow('示例-其他');
      await narrow.click('#mode-live');
      await narrow.waitForSelector('.notice--live');
      assert.deepEqual(narrowWatch.errors, []);
      assertNoExternal(narrowWatch.requests, base, `${width}px`);
    });
    if (width === 390) await shot(narrow, '06-narrow-390');
    await narrow.close();
  }

  /* ================= bridge ================= */
  console.log('\n[5] bridge：全屏 iframe 覆盖层 / 关闭 / Esc / book 选项 / 焦点');
  state.fixture = 'real';
  const hostPage = await context.newPage();
  const hostWatch = watch(hostPage);
  await hostPage.goto(`${base}${ROOM}/host.html`);
  await hostPage.waitForSelector('#open');
  await hostPage.click('#open');
  const frame = hostPage.frameLocator('.dsh-handbook-frame');
  await frame.locator('.book-tabs').waitFor();
  await step('openHandbook() 创建全屏层 + iframe，宿主被 inert；重复调用幂等只一层', async () => {
    const info = await hostPage.evaluate(() => {
      const h1 = window.__bridge.openHandbook();
      const h2 = window.__bridge.openHandbook();
      const overlay = document.querySelectorAll('[data-dsh-handbook]');
      return {
        same: h1 === h2, count: overlay.length, open: window.__bridge.isHandbookOpen(),
        modal: overlay[0]?.getAttribute('aria-modal'), role: overlay[0]?.getAttribute('role'),
        close: document.querySelectorAll('.dsh-handbook-close').length,
        inert: document.querySelector('main')?.inert === true,
        hostHidden: document.querySelector('main')?.getAttribute('aria-hidden') === 'true'
      };
    });
    assert.deepEqual(info, { same: true, count: 1, open: true, modal: 'true', role: 'dialog', close: 1, inert: true, hostHidden: true });
    assert.equal(await frame.locator('.notice').innerText().then((value) => value.includes('真实手账')), true);
  });
  await step('iframe 内 Esc：日记详情 → 目录（覆盖层还在）→ 再 Esc 由 postMessage 收起；焦点回到宿主按钮', async () => {
    await frame.locator('.brand').click();
    assert.equal(await hostPage.evaluate(() => window.__bridge.isHandbookOpen()), true);
    await hostPage.keyboard.press('Escape');
    await frame.locator('.reader-placeholder').waitFor();
    assert.equal(await hostPage.locator('[data-dsh-handbook]').count(), 1, '详情 Esc 只回目录，不应收起覆盖层');
    await hostPage.keyboard.press('Escape');
    await hostPage.waitForFunction(() => !document.querySelector('[data-dsh-handbook]'));
    assert.equal(await hostPage.evaluate(() => window.__bridge.isHandbookOpen()), false);
    assert.equal(await hostPage.evaluate(() => document.activeElement.id), 'open', '焦点应还给打开前的按钮');
    assert.equal(await hostPage.evaluate(() => document.querySelector('main')?.inert === false), true);
    assert.equal(await hostPage.evaluate(() => document.querySelector('main')?.hasAttribute('aria-hidden')), false);
    assert.deepEqual(hostWatch.errors, []);
  });
  await step('关闭按钮收起；book=gallery 直接打开画册；重复打开只换 iframe 不叠层', async () => {
    await hostPage.click('#open-gallery');
    await frame.locator('.wall').waitFor();
    assert.equal(await frame.locator('.book-tab.is-active').getAttribute('data-book'), 'gallery');
    assert.match(await frame.locator('.brand-text strong').innerText(), /晨光 · 手账/);
    assert.equal(await hostPage.locator('[data-dsh-handbook]').count(), 1);
    // 换分册：同一个覆盖层，iframe 导航到笔记
    const nav = await hostPage.evaluate(() => { const handle = window.__bridge.openHandbook({ book: 'notes' }); return { open: handle.isOpen(), count: document.querySelectorAll('[data-dsh-handbook]').length }; });
    assert.deepEqual(nav, { open: true, count: 1 });
    await frame.locator('.md-body').waitFor();
    assert.equal(await frame.locator('.book-tab.is-active').getAttribute('data-book'), 'notes');
    await hostPage.click('.dsh-handbook-close');
    await hostPage.waitForFunction(() => !document.querySelector('[data-dsh-handbook]'));
    assert.equal(await hostPage.evaluate(() => document.activeElement.id), 'open-gallery');
    // 再用 closeHandbook() 走一遍：手动打开、手动关闭
    await hostPage.click('#open');
    await frame.locator('.book-tabs').waitFor();
    await hostPage.evaluate(() => window.__bridge.closeHandbook());
    await hostPage.waitForFunction(() => !document.querySelector('[data-dsh-handbook]'));
    // 打开后焦点在关闭按钮上时，父页面直接按 Esc 也能收起
    await hostPage.click('#open');
    await frame.locator('.book-tabs').waitFor();
    assert.match(await hostPage.evaluate(() => document.activeElement.className), /dsh-handbook-close/);
    await hostPage.keyboard.press('Escape');
    await hostPage.waitForFunction(() => !document.querySelector('[data-dsh-handbook]'));
    assert.equal(await hostPage.evaluate(() => document.activeElement.id), 'open');
  });
  await shot(hostPage, '07-after-close');
  await step('Esc 两级：笔记详情里第一次回目录（覆盖层还在），第二次才收起', async () => {
    await hostPage.click('#open-notes');
    await frame.locator('.md-body').waitFor();
    await frame.locator('.detail-title').click();
    await hostPage.keyboard.press('Escape');
    await frame.locator('.reader-placeholder').waitFor();
    assert.equal(await hostPage.locator('[data-dsh-handbook]').count(), 1, '详情 Esc 不应收起覆盖层');
    const focusKey = await hostPage.evaluate(() => document.querySelector('.dsh-handbook-frame').contentDocument.activeElement?.dataset?.open || '');
    assert.ok(focusKey.startsWith('live:notes:'), `详情返回后焦点应在目录条目，实际 ${focusKey}`);
    await hostPage.keyboard.press('Escape');
    await hostPage.waitForFunction(() => !document.querySelector('[data-dsh-handbook]'));
    assert.equal(await hostPage.evaluate(() => document.activeElement.id), 'open-notes');
  });
  await step('js/handbook-bridge.js 是真实实现：从 js/ 导入默认打开 ../handbook.html，包根旧文件已移走', async () => {
    const bridgeUrl = `${base}${ROOM}/js/handbook-bridge.js`;
    const gone = await Promise.all(['/handbook.js', '/handbook-bridge.js'].map(async (route) => (await fetch(`${base}${ROOM}${route}`)).status));
    assert.deepEqual(gone, [404, 404], '包根 handbook.js / handbook-bridge.js 应已移走');
    const info = await hostPage.evaluate(async (url) => {
      const mod = await import(url);
      const handle = mod.openHandbook();
      return { open: handle.isOpen(), funcs: typeof mod.openHandbook === 'function' && typeof mod.closeHandbook === 'function' && typeof mod.isHandbookOpen === 'function' };
    }, bridgeUrl);
    assert.deepEqual(info, { open: true, funcs: true });
    await frame.locator('.book-tabs').waitFor();
    const src = await hostPage.evaluate(() => document.querySelector('.dsh-handbook-frame').getAttribute('src'));
    assert.equal(src, `${base}${ROOM}/handbook.html`, '默认 iframe 应指向包根的 ../handbook.html');
    assert.equal(await hostPage.locator('[data-dsh-handbook]').count(), 1);
    assert.equal(await hostPage.evaluate(() => window.__bridge.isHandbookOpen()), true, '动态导入与宿主模块共用同一实例');
    await hostPage.evaluate(async (url) => { const mod = await import(url); mod.closeHandbook(); }, bridgeUrl);
    await hostPage.waitForFunction(() => !document.querySelector('[data-dsh-handbook]'));
    assert.equal(await hostPage.evaluate(() => window.__bridge.isHandbookOpen()), false);
  });
  await step('bridge 全程：无外部请求、无 console 错误 / 未捕获异常', async () => {
    assertNoExternal(hostWatch.requests, base, 'bridge');
    assert.deepEqual(hostWatch.errors, []);
    // 所有 iframe 请求都在同源前缀下
    const bad = hostWatch.requests.filter((url) => !url.startsWith(base));
    assert.equal(bad.length, 0, bad.join(', '));
  });
  await hostPage.close();

  await browser.close();
  server.close();

  const failed = results.filter((result) => !result.ok);
  console.log(`\n== 结果：${results.length - failed.length} / ${results.length} 项通过 ==`);
  if (failed.length) {
    for (const result of failed) console.log(`  ✗ ${result.name}: ${String(result.error?.message || result.error).split('\n')[0]}`);
    process.exit(1);
  }
  console.log('结果：通过');
}

main().catch((error) => { console.error(error); process.exit(1); });
