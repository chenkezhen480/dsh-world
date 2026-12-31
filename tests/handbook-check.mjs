#!/usr/bin/env node
/*
 * 手账四本 · 自查 / 单测（零依赖，只读；不连真实数据）
 *
 *   node tests/handbook-check.mjs        （在仓库根运行）
 *
 * 做三件事：
 *   1) 私货扫描：对本次新增的界面文件做受控词 / 私有路径 / 旧计数扫描；
 *      词表以 Base64 保存，避免脚本自己命中（`node tests/handbook-check.mjs --list` 可打印）。
 *   2) 静态检查：运行文件不引用外部网络 / 外部图片 / 外部样式；HTML 样式内联；
 *      画册只用 <img loading="lazy">，声音只用带 controls 的 <audio>；不直接写未转义 HTML。
 *   3) 纯函数单测：Markdown 安全渲染、索引整理、四本/六类映射、URL 编码与白名单、
 *      文本响应解析、示例模型与筛选、世界名回退、空模型等。
 *
 * 浏览器里的真实交互 smoke 见 tests/handbook-smoke.mjs（需要本机有 Chromium / Edge）。
 * 脚本与运行文件都按仓库布局定位：运行文件在 packages/dsh-world-room/。
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as H from '../packages/dsh-world-room/js/handbook.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TESTS_DIR, '..', 'packages', 'dsh-world-room');
// 随包发布的界面 / 说明 / 清单（相对包根），以及仍在仓库 tests/ 里的两个自查脚本。
const SCAN_FILES = ['handbook.html', 'js/handbook.js', 'js/handbook-bridge.js', 'README.md', 'package.json'];
const EXTRA_SCAN_FILES = ['handbook-check.mjs', 'handbook-smoke.mjs'];
const RUNTIME_FILES = ['handbook.html', 'js/handbook.js', 'js/handbook-bridge.js'];
const SCAN_PATHS = new Map([
  ...SCAN_FILES.map((rel) => [rel, path.join(ROOT, rel)]),
  ...EXTRA_SCAN_FILES.map((rel) => [`tests/${rel}`, path.join(TESTS_DIR, rel)])
]);

const text = {};
for (const [rel, abs] of SCAN_PATHS) {
  try { text[rel] = await readFile(abs, 'utf8'); }
  catch (error) { console.error(`读不到 ${rel}：${error.message}`); process.exit(1); }
}

/* ---------- 1. 私货扫描（词表为 Base64，脚本本身不含明文） ---------- */

const PRIVATE_B64 = [
  '5YWu5YWu', '54i454i4', '54i454i455qE5bel5L2c5a6k', 'RzpcRFNILWhvbWU=', 'RFNILWhvbWU=',
  'QzpcVXNlcnNc', 'L1VzZXJzLw==', 'YXJ0LXJlYXNvbnM=', 'MzEz', 'Mjk0', '5bi454af',
  'd2hhbGUtZGlhcnktcHJpdmF0ZQ==', '5rWB5rC0LVFR', '5rWB5rC0LeahjOmdog==', '6K6h5YiSXzIwMjYtMTAtMjc=',
  '57uZ5Lmm5oi/6YeM55qE5YWu5YWu', 'QVJDSElWRV9NT05USA==', 'MjAyNi0xMQ==', 'YmlsaWJpbGk=', 'UVHlj7c=',
  '5Lmm5oi/6YeM55qE', '6bK46bG8', '5bCP6JuL57OV', '6IO95Luj'
];
const PRIVATE_TERMS = PRIVATE_B64.map((value) => Buffer.from(value, 'base64').toString('utf8'));

if (process.argv.includes('--list')) {
  console.log('受控词（仅用于本地核对，勿写入运行文件）：');
  for (const term of PRIVATE_TERMS) console.log('  - ' + term);
  process.exit(0);
}

const privateHits = [];
for (const rel of SCAN_PATHS.keys()) {
  const haystack = text[rel].toLowerCase();
  PRIVATE_TERMS.forEach((term, index) => {
    if (haystack.includes(term.toLowerCase())) privateHits.push(`${rel} ← 词条 #${index + 1}`);
  });
}

/* ---------- 2. 静态检查 ---------- */

const externalHits = [];
const EXTERNAL_RULES = [
  ['绝对地址', /https?:\/\//i],
  ['协议相对地址', /(?:src|href)\s*=\s*["']\/\//i],
  ['@import', /@import\b/i],
  ['XMLHttpRequest', /\bXMLHttpRequest\b/],
  ['WebSocket', /\bWebSocket\b/],
  ['sendBeacon', /\bsendBeacon\b/],
  ['EventSource', /\bEventSource\b/],
  ['动态 import()', /\bimport\s*\(/],
  ['CDN 关键词', /\/\/cdn|googleapis|unpkg|jsdelivr/i],
  ['外部样式表', /<link[^>]+rel=["']?stylesheet/i],
  ['外部脚本', /<script[^>]+src=["'](?!\.\/js\/handbook\.js["'])/i]
];
for (const rel of RUNTIME_FILES) {
  for (const rule of EXTERNAL_RULES) {
    if (rule[1].test(text[rel])) externalHits.push(`${rel}：${rule[0]}`);
  }
}

function runTest(name, fn) {
  try { fn(); return { name, ok: true }; }
  catch (error) { return { name, ok: false, error }; }
}

const html = text['handbook.html'];
const js = text['js/handbook.js'];
const bridge = text['js/handbook-bridge.js'];

const tests = [];
const add = (name, fn) => tests.push([name, fn]);

/* --- 静态 / 结构 --- */

add('HTML：样式与图标内联，不依赖 .css/.svg', () => {
  assert.match(html, /<style>[\s\S]*<\/style>/);
  assert.doesNotMatch(html, /(?:href|src)\s*=\s*["'][^"']*(?:handbook\.css|favicon\.svg|config\.js|app\.js)/);
  assert.doesNotMatch(html, /<link[^>]+rel=["']?stylesheet/i);
  assert.match(html, /<link rel="icon"[^>]+href="data:image\/svg\+xml,/);
  assert.match(html, /<script type="module" src="\.\/js\/handbook\.js"><\/script>/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<html lang="zh-CN">/);
});

add('HTML：带 app / live 挂点与跳过链接，noscript 有说明', () => {
  assert.match(html, /id="app"/);
  assert.match(html, /id="live"[^>]*aria-live="polite"/);
  assert.match(html, /class="skip-link"/);
  assert.match(html, /<noscript>/);
});

add('HTML：补充样式（真实画作 / 声音 / Markdown / 加载态）已内联', () => {
  for (const cls of ['.live-chip', '.art-fallback', '.audio-player', '.md-sign', '.diary-leave', '.text-state', '.boot-card']) {
    assert.ok(html.includes(cls), `缺少 ${cls}`);
  }
});

add('JS：自带真实接口与四本映射，无外部资源', () => {
  assert.match(js, /'\.\/shelf-index'/);
  assert.match(js, /'\.\.\/console\/snapshot'/);
  assert.match(js, /'\.\/shelf-text\?book='/);
  assert.match(js, /'\.\/shelf-audio\?path='/);
  assert.match(js, /'\.\/画\/'/);
  assert.ok(!js.includes('thumbs/'), '不应读 thumbs/');
  assert.doesNotMatch(js, /https?:\/\//i);
});

add('JS：不把未转义数据直接写进 innerHTML / 不 eval / 不 document.write', () => {
  assert.doesNotMatch(js, /\.(?:inner|outer)HTML\s*=\s*[A-Za-z_$]/);
  assert.doesNotMatch(bridge, /\.(?:inner|outer)HTML\s*=\s*[A-Za-z_$]/);
  assert.doesNotMatch(js, /insertAdjacentHTML|document\.write|eval\s*\(|new Function\b/);
  assert.ok(js.includes('export function escapeHtml'));
  assert.ok(js.includes('export function renderMarkdown'));
  assert.doesNotMatch(bridge, /insertAdjacentHTML|document\.write|eval\s*\(|new Function\b/);
});

add('JS：画册只用 <img loading="lazy">，声音只用带 controls 的 <audio>', () => {
  const images = js.match(/<img\b[^>]*>/g) || [];
  assert.ok(images.length >= 2, '应有画墙与画作详情两处 <img>');
  for (const tag of images) {
    assert.match(tag, /loading="lazy"/, tag);
    assert.doesNotMatch(tag, /\sonerror\s*=/, tag);
  }
  const audios = js.match(/<audio\b[^>]*>/g) || [];
  assert.ok(audios.length >= 1, '应有真实 <audio>');
  for (const tag of audios) {
    assert.match(tag, /\bcontrols\b/, tag);
    assert.ok(tag.includes('audioUrl('), '音频地址必须由 audioUrl() 编码生成');
  }
});

add('JS：真实模式默认、示例必须手动切换并标「示例」', () => {
  assert.match(js, /mode:\s*'live'/);
  assert.match(js, /state\.mode === 'sample' \? state\.sample : state\.live/);
  assert.match(js, /看看通用示例/);
  assert.match(js, /sample-chip">示例/);
  assert.ok(js.includes("sample: true"));
  assert.ok(js.includes('通用示例'));
  assert.ok(js.includes('空世界'));
});

add('JS：四本固定顺序 / 六类映射 / 文本接口 book 白名单', () => {
  assert.deepEqual(H.UI_BOOKS.map((book) => book.id), ['diary', 'gallery', 'notes', 'others']);
  assert.deepEqual(H.REAL_BOOK_IDS, ['diary', 'wiki', 'gallery', 'audio', 'notes', 'reading']);
  assert.deepEqual(H.OTHER_KIND, { wiki: 'people', audio: 'audio', reading: 'reading' });
  assert.deepEqual(H.TEXT_BOOKS, ['wiki', 'notes', 'reading']);
});

add('bridge：导出 openHandbook / closeHandbook / isHandbookOpen，幂等且带关闭按钮', () => {
  assert.match(bridge, /export function openHandbook\(options = \{\}\)/);
  assert.match(bridge, /export function closeHandbook\(\)/);
  assert.match(bridge, /export function isHandbookOpen\(\)/);
  assert.match(bridge, /REGISTRY_KEY/);
  assert.match(bridge, /'__DSH_HANDBOOK_OVERLAY__'/);
  assert.ok(bridge.length > 10_000, 'js/handbook-bridge.js 应是完整实现，而不是转发壳');
  assert.match(bridge, /new URL\('\.\.\/handbook\.html', import\.meta\.url\)/, 'bridge 在 js/ 下应指向包根的 ..\/handbook.html');
  assert.match(bridge, /role', 'dialog'|setAttribute\('role', 'dialog'\)/);
  assert.match(bridge, /aria-modal/);
  assert.match(bridge, /关闭手账/);
  assert.match(bridge, /Escape/);
  assert.match(bridge, /dsh-handbook:close-request/);
  assert.match(bridge, /\.inert\s*=/);
  assert.match(bridge, /returnFocus/);
  assert.match(bridge, /book/);
});

add('bridge：book 选项 → handbook.html?book=…（四本 + 旧 id 归一）', () => {
  assert.match(bridge, /handbook\.html\?book=/);
  assert.match(bridge, /BOOK_ALIASES/);
  assert.match(bridge, /diary: 'diary', gallery: 'gallery', notes: 'notes', others: 'others'/);
  assert.match(bridge, /wiki: 'others', audio: 'others', reading: 'others'/);
  assert.match(bridge, /existing\.frame\.src = requestedUrl/);
  assert.match(js, /URLSearchParams\(window\.location\.search\)\.get\('book'\)/);
  assert.match(js, /normalizeBookQuery/);
});

/* --- 纯函数：转义与 Markdown --- */

add('escapeHtml：& < > " \' 全部转义，null/undefined 变空串', () => {
  assert.equal(H.escapeHtml(`<a href="x" title='y'>&`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
  assert.equal(H.escapeHtml(null), '');
  assert.equal(H.escapeHtml(undefined), '');
});

add('renderMarkdown：标题 / 段落 / 列表 / 引用 / 落款 / 代码块', () => {
  const out = H.renderMarkdown([
    '# 标题',
    '',
    '正文第一行',
    '正文第二行',
    '',
    '- 甲',
    '- 乙',
    '',
    '1. 一',
    '2. 二',
    '',
    '> 引用一',
    '> 引用二',
    '',
    '**粗**和*斜*和`代码`',
    '',
    '```',
    '<script>x</script>',
    '```',
    '',
    '---',
    '',
    '—— 写于冬夜'
  ].join('\n'));
  assert.match(out, /^<h3>标题<\/h3>/);
  assert.ok(out.includes('<p>正文第一行<br>正文第二行</p>'));
  assert.ok(out.includes('<ul class="rich-list"><li>甲</li><li>乙</li></ul>'));
  assert.ok(out.includes('<ol class="rich-list rich-list--ordered"><li>一</li><li>二</li></ol>'));
  assert.ok(out.includes('<blockquote><p>引用一</p><p>引用二</p></blockquote>'));
  assert.ok(out.includes('<strong>粗</strong>和<em>斜</em>和<code>代码</code>'));
  assert.ok(out.includes('<pre class="md-code"><code>&lt;script&gt;x&lt;/script&gt;</code></pre>'));
  assert.ok(out.includes('<hr>'));
  assert.ok(out.includes('<p class="md-sign">写于冬夜</p>'));
});

add('renderMarkdown：HTML / 事件属性 / javascript: 链接一律转义，不产生可执行标签', () => {
  const evil = [
    '<script>alert(1)</script>',
    '',
    '<img src=x onerror=alert(1)>',
    '',
    '[点我](javascript:alert(1))',
    '',
    '<svg onload=alert(1)>',
    '',
    '<iframe src="//evil.example"></iframe>'
  ].join('\n');
  const out = H.renderMarkdown(evil);
  assert.ok(!/<script/i.test(out));
  assert.ok(!/<img/i.test(out));
  assert.ok(!/<svg/i.test(out));
  assert.ok(!/<iframe/i.test(out));
  assert.ok(!/<a\b/i.test(out));
  assert.ok(!/href\s*=/i.test(out));
  assert.ok(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // 去掉白名单标签后不应再有任何裸 <（说明所有原文都被转义了）。
  const stripped = out.replace(/<\/?(?:h[3-6]|p|ul|ol|li|blockquote|strong|em|code|pre|hr|br)(?:\s+class="[^"]*")?\s*\/?>/g, '');
  assert.ok(!stripped.includes('<'), stripped);
});

add('renderMarkdown：边界（空 / 非字符串 / 空行 / 未闭合代码块 / 下划线）', () => {
  assert.equal(H.renderMarkdown(null), '');
  assert.equal(H.renderMarkdown(undefined), '');
  assert.equal(H.renderMarkdown(42), '');
  assert.ok(H.renderMarkdown(' \n \n').includes('md-empty'));
  const fence = H.renderMarkdown('```\n<b>未闭合</b>');
  assert.ok(fence.includes('&lt;b&gt;未闭合&lt;/b&gt;'));
  assert.ok(!fence.includes('<b>'));
  assert.ok(H.renderMarkdown('__重点__').includes('<strong>重点</strong>'));
  assert.ok(H.renderMarkdown('第一段\n\n第二段').includes('<p>第一段</p>\n<p>第二段</p>'));
});

/* --- 纯函数：索引 / 模型 --- */

const RAW_INDEX = {
  schema: 1,
  world: 'demo',
  timezone: 'Asia/Shanghai',
  generatedAt: '2026-12-31 10:00:00',
  counts: { diary: 99, wiki: 99, gallery: 99, audio: 99, notes: 99, reading: 99 },
  total: 999,
  books: [
    {
      id: 'diary', title: '日记', kicker: '日子', unit: '篇', blurb: '真实日记简介', range: '2026.12.30 → 2026.12.31',
      items: [
        { path: '2026-12-30.md', title: '2026-12-30', folder: '', date: '2026-12-30', time: '09:00', size: 20, ext: 'md', mtime: '2026-12-30 09:00' },
        { path: '2026-12-31.md', title: '2026-12-31', folder: '', date: '2026-12-31', time: '10:00', size: 30, ext: 'md', mtime: '2026-12-31 10:00' }
      ]
    },
    { id: 'wiki', title: '认识', unit: '页', items: [{ path: '阿青.md', title: '阿青', date: '2026-12-20', time: '08:00', size: 100, ext: 'md' }] },
    { id: 'gallery', title: '画册', unit: '张', items: [{ path: '2026/窗花.png', title: '窗花', date: '2026-12-29', time: '11:00', size: 1234, ext: 'PNG' }] },
    { id: 'audio', title: '声音', unit: '段', items: [{ path: '雨声.wav', title: '雨声', date: '2026-12-28', time: '12:00', size: 4096, ext: 'wav' }] },
    { id: 'notes', title: '笔记', unit: '篇', items: [{ path: 'sub/随笔.md', title: '随笔', folder: 'sub', date: '2026-12-27', time: '13:00', size: 55, ext: 'md' }] },
    { id: 'reading', title: '书架', unit: '篇', items: [{ path: '读书.md', title: '读书', date: '2026-12-26', time: '14:00', size: 66, ext: 'md' }] },
    {
      id: 'unknown', title: '别的', items: [{ path: 'x.md', title: 'x' }]
    },
    {
      id: 'wiki', title: '认识（坏条目）', items: [
        { path: '../escape.md', title: '越界' },
        { path: 'a\\b.md', title: '反斜杠' },
        { path: '/abs.md', title: '绝对' },
        { path: '', title: '空' },
        { path: 'dir/无名.md', date: '不是日期', ext: '.MD' }
      ]
    }
  ]
};

add('normalizeIndex：null / 坏形状 → 空且 ok=false；空数组 → ok=true 空', () => {
  for (const bad of [null, undefined, 42, 'x', {}, { books: 'no' }]) {
    const out = H.normalizeIndex(bad);
    assert.equal(out.ok, false);
    assert.equal(out.total, 0);
    assert.deepEqual(Object.keys(out.books).sort(), ['audio', 'diary', 'gallery', 'notes', 'reading', 'wiki']);
    assert.equal(out.counts.diary, 0);
  }
  const empty = H.normalizeIndex({ books: [] });
  assert.equal(empty.ok, true);
  assert.equal(empty.total, 0);
});

add('normalizeIndex：计数只信 items；坏路径 / 坏类别 / 大小写与标题回退', () => {
  const out = H.normalizeIndex(RAW_INDEX);
  assert.equal(out.ok, true);
  assert.equal(out.world, 'demo');
  assert.equal(out.timezone, 'Asia/Shanghai');
  assert.equal(out.counts.diary, 2);
  assert.equal(out.counts.wiki, 1, '重复的 wiki 书应合并，坏条目被丢弃');
  assert.equal(out.counts.gallery, 1);
  assert.equal(out.counts.audio, 1);
  assert.equal(out.counts.notes, 1);
  assert.equal(out.counts.reading, 1);
  assert.equal(out.total, 7, '不采用响应里的假 counts / total');
  assert.equal(out.books.unknown, undefined);
  assert.equal(out.books.gallery[0].ext, 'png');
  assert.equal(out.books.notes[0].folder, 'sub');
  const wiki = out.books.wiki[0];
  assert.equal(wiki.title, '无名');
  assert.equal(wiki.date, '');
  assert.equal(wiki.ext, 'md');
  assert.deepEqual(out.books.diary.map((item) => item.date), ['2026-12-31', '2026-12-30'], '日记按日期倒序');
  assert.equal(out.defs.diary.blurb, '真实日记简介');
  assert.equal(out.defs.diary.range, '2026.12.30 → 2026.12.31');
});

add('buildLiveModel：四本映射（其他 = wiki + audio + reading，按日期时间倒序）', () => {
  const model = H.buildLiveModel(RAW_INDEX, { name: '演示世界', worldId: 'demo', timeZone: 'Asia/Shanghai' });
  assert.equal(model.live, true);
  assert.equal(model.worldName, '演示世界');
  assert.equal(model.empty, false);
  assert.deepEqual(model.counts, { diary: 2, gallery: 1, notes: 1, others: 3 });
  assert.deepEqual(model.books.others.map((entry) => entry.source), ['audio', 'reading', 'wiki']);
  assert.deepEqual(model.books.others.map((entry) => entry.kind), ['audio', 'reading', 'people']);
  assert.ok(model.books.others.every((entry) => entry.book === 'others' && entry.key.startsWith('live:')));
  assert.equal(model.books.diary[0].key, 'live:diary:2026-12-31.md');
  assert.equal(model.books.gallery[0].path, '2026/窗花.png');
});

add('buildLiveModel：空索引 / 坏索引 → 四本空态，世界名仍可来自快照', () => {
  const empty = H.buildLiveModel({ books: [] }, { name: '空白小世界' });
  assert.equal(empty.empty, true);
  assert.equal(empty.worldName, '空白小世界');
  assert.deepEqual(empty.counts, { diary: 0, gallery: 0, notes: 0, others: 0 });
  assert.deepEqual(empty.books, { diary: [], gallery: [], notes: [], others: [] });
  const broken = H.buildLiveModel(null, null);
  assert.equal(broken.empty, true);
  assert.equal(broken.ok, false);
  assert.equal(broken.worldName, '我的世界');
});

add('worldNameFrom：name → worldName → worldId（跳过 default）→ 我的世界', () => {
  assert.equal(H.worldNameFrom({ name: '晨光', worldId: 'fish' }, null), '晨光');
  assert.equal(H.worldNameFrom({ name: '  ', worldName: '海岸' }, null), '海岸');
  assert.equal(H.worldNameFrom({ worldId: 'fish' }, { world: 'default' }), 'fish');
  assert.equal(H.worldNameFrom({}, { world: 'tata' }), 'tata');
  assert.equal(H.worldNameFrom({ worldId: 'default' }, { world: 'default' }), '我的世界');
  assert.equal(H.worldNameFrom(null, null), '我的世界');
  assert.equal(H.brandName('我的世界'), '我的世界 · 手账');
  assert.equal(H.brandName('晨光'), '晨光 · 手账');
});

add('normalizeBookQuery：四本 + 旧 id 归一 + 非法回空', () => {
  assert.equal(H.normalizeBookQuery('gallery'), 'gallery');
  assert.equal(H.normalizeBookQuery(' Gallery '), 'gallery');
  assert.equal(H.normalizeBookQuery('diary'), 'diary');
  assert.equal(H.normalizeBookQuery('notes'), 'notes');
  assert.equal(H.normalizeBookQuery('others'), 'others');
  for (const alias of ['wiki', 'audio', 'reading', 'people', 'other']) assert.equal(H.normalizeBookQuery(alias), 'others', alias);
  for (const bad of ['', null, undefined, 'nope', '../x', '<script>']) assert.equal(H.normalizeBookQuery(bad), '', String(bad));
});

/* --- 纯函数：示例模型 / 筛选 --- */

add('createSampleModel：四本 4 / 6 / 3 / 6，全部 sample:true，画片为内联 SVG', () => {
  const sample = H.createSampleModel();
  assert.deepEqual(sample.counts, { diary: 4, gallery: 6, notes: 3, others: 6 });
  assert.equal(sample.total, 19);
  for (const list of Object.values(sample.books)) {
    assert.ok(list.length > 0);
    assert.ok(list.every((entry) => entry.sample === true && entry.key.startsWith('sample:')));
  }
  assert.ok(sample.books.gallery.every((art) => typeof art.art === 'string' && art.art.includes('<svg') && !art.art.includes('<img')));
  assert.equal(sample.books.diary[0].title, '今天学了做窗花');
  assert.equal(H.titleOf(sample.books.diary[0]), '今天学了做窗花', '示例日记保留文学标题');
});

add('filterOthers / otherCounts：认识 / 声音 / 书架', () => {
  const sample = H.createSampleModel();
  const others = sample.books.others;
  assert.deepEqual(H.otherCounts(others), { all: 6, people: 2, audio: 2, reading: 2 });
  assert.equal(H.filterOthers(others, 'all').length, 6);
  assert.equal(H.filterOthers(others, 'people').length, 2);
  assert.equal(H.filterOthers(others, 'audio').length, 2);
  assert.equal(H.filterOthers(others, 'reading').length, 2);
  assert.ok(H.filterOthers(others, 'audio').every((entry) => entry.kind === 'audio'));
  assert.deepEqual(H.filterOthers(others, 'nope'), []);
});

add('titleOf / rangeText / date / formatSize 小工具', () => {
  const liveDiary = { kind: 'diary', sample: false, date: '2026-12-31', title: '2026-12-31' };
  assert.equal(H.titleOf(liveDiary), '2026 年 12 月 31 日');
  assert.equal(H.titleOf({ kind: 'notes', title: '随手记' }), '随手记');
  assert.equal(H.dateLong('2026-12-31'), '2026 年 12 月 31 日 · 星期四');
  assert.equal(H.dateLong('2026-02-30'), '', '非法日期不硬算');
  assert.equal(H.dateShort('2026-12-31'), '12 月 31 日');
  assert.equal(H.dateDot('2026-12-31'), '2026.12.31');
  assert.equal(H.rangeText([{ date: '2026-12-30' }, { date: '2026-12-31' }]), '2026.12.30 — 12.31');
  assert.equal(H.rangeText([{ date: '2025-12-31' }, { date: '2026-01-02' }]), '2025.12.31 — 2026.01.02');
  assert.equal(H.rangeText([]), '');
  assert.equal(H.formatSize(0), '0 B');
  assert.equal(H.formatSize(1536), '1.5 KB');
  assert.equal(H.formatSize(10240), '10 KB');
  assert.equal(H.formatSize(2 * 1024 * 1024), '2.0 MB');
  assert.equal(H.formatSize(-1), '');
  assert.equal(H.formatSize('x'), '');
});

/* --- 纯函数：URL 构造与白名单 --- */

add('URL：画册 / 音频 / 正文都逐段 encodeURIComponent', () => {
  const path = '2026/窗 花#1?.png';
  const encoded = encodeURIComponent(path);
  assert.equal(H.imageUrl(path), './画/' + encoded);
  assert.ok(!H.imageUrl(path).slice('./画/'.length).includes('/'), '路径里的 / 也要编码');
  assert.equal(H.audioUrl('声音/雨 & 风.mp3'), './shelf-audio?path=' + encodeURIComponent('声音/雨 & 风.mp3'));
  assert.ok(!H.audioUrl('a&b=c').includes('&b='), '& 必须编码');
  assert.equal(H.textUrl('notes', 'sub/随 笔.md'), './shelf-text?book=notes&path=' + encodeURIComponent('sub/随 笔.md'));
  assert.equal(H.textUrl('wiki', '阿青.md'), './shelf-text?book=wiki&path=' + encodeURIComponent('阿青.md'));
  assert.equal(H.textUrl('reading', '书.md'), './shelf-text?book=reading&path=' + encodeURIComponent('书.md'));
  assert.equal(H.textUrl('diary', '2026-12-31.md'), '', '日记不开放正文接口');
  assert.equal(H.textUrl('audio', 'x.wav'), '');
  assert.equal(H.textUrl('notes', ''), '');
  assert.equal(H.imageUrl(''), '');
  assert.equal(H.audioUrl(null), '');
});

add('isAllowedRequestUrl：只认这五个同源相对地址', () => {
  const allowed = [
    H.REQUEST_URLS.index, H.REQUEST_URLS.snapshot,
    H.imageUrl('2026/a b.png'), H.audioUrl('雨 声.wav'), H.textUrl('notes', 'sub/随笔.md'),
    H.textUrl('wiki', '阿青.md'), H.textUrl('reading', '读 书.md')
  ];
  for (const url of allowed) assert.equal(H.isAllowedRequestUrl(url), true, url);
  for (const bad of [
    'https://evil.example/x', '//evil.example/x', '/shelf-index', './other', './shelf-index?x=1',
    './shelf-text?book=diary&path=x', './shelf-text?book=notes&path=a&b=1', './shelf-audio?path=',
    './画/', './画/a/b.png', './画/x.png?y=1', '../console/other', '', null, 42
  ]) assert.equal(H.isAllowedRequestUrl(bad), false, String(bad));
});

add('extractTextPayload：JSON / 纯文本兜底 / 错误 JSON / 空响应', () => {
  assert.deepEqual(H.extractTextPayload(JSON.stringify({ path: 'a.md', text: '# 你好', size: 5, mtime: 'x' }), true), { ok: true, text: '# 你好' });
  assert.deepEqual(H.extractTextPayload('纯文本兜底', true), { ok: true, text: '纯文本兜底' });
  assert.equal(H.extractTextPayload(JSON.stringify({ error: '没有这篇' }), false).ok, false);
  assert.equal(H.extractTextPayload(JSON.stringify({ error: '没有这篇' }), true).ok, false);
  assert.equal(H.extractTextPayload('', true).ok, false);
  assert.equal(H.extractTextPayload(null, true).ok, false);
  assert.equal(H.extractTextPayload(JSON.stringify({ text: 'x' }), false).ok, false, '非 2xx 不信 text');
  // 非 JSON 文本 + 非 2xx → 不展示
  assert.equal(H.extractTextPayload('<html>error</html>', false).ok, false);
});

/* ---------- 汇总 ---------- */

const results = tests.map(([name, fn]) => runTest(name, fn));
const failed = results.filter((result) => !result.ok);

console.log('== 手账四本 · 自查 / 单测 ==');
console.log(`扫描文件：${SCAN_PATHS.size} 个（js 界面 + 说明/清单 + 仓库 tests 里的两个自查脚本）`);
console.log(`私货 / 私有路径 / 旧计数扫描：${privateHits.length ? '命中 ' + privateHits.length + ' 处' : '0 处命中'}`);
if (privateHits.length) for (const hit of privateHits) console.log('  - ' + hit);
console.log(`外部网络 / 外部图片 / 外部样式静态扫描（${RUNTIME_FILES.length} 个运行文件）：${externalHits.length ? '命中 ' + externalHits.length + ' 处' : '0 处命中'}`);
if (externalHits.length) for (const hit of externalHits) console.log('  - ' + hit);
console.log(`纯函数 / 静态断言：${results.length - failed.length} / ${results.length} 通过`);
for (const result of failed) {
  console.log(`  ✗ ${result.name}`);
  console.log('    ' + String(result.error && result.error.message || result.error).split('\n').join('\n    '));
}
const ok = privateHits.length === 0 && externalHits.length === 0 && failed.length === 0;
console.log(ok ? '结果：通过' : '结果：未通过');
process.exit(ok ? 0 : 1);
