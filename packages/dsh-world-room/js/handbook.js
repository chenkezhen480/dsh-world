/* ============================================================
 * 手账 · handbook.js
 *
 * 「手账四本」真界面：日记 / 画册 / 笔记 / 其他。零外部网络、零外部图片、
 * 零第三方依赖；只读同源接口，所有内容都来自调用方所在的世界：
 *
 *   ../console/snapshot                          世界名（name / worldId / timeZone）
 *   ./shelf-index                                六类目录索引（diary, wiki, gallery, audio, notes, reading）
 *   ./shelf-text?book=wiki|notes|reading&path=…  Markdown 原文（日记不开放正文）
 *   ./shelf-audio?path=…                         音频（Range 由后端处理）
 *   ./画/<encodeURIComponent(item.path)>         画册原图
 *
 * 四本映射：日记=diary；画册=gallery；笔记=notes；其他=wiki+audio+reading
 * （其他里按「认识 / 声音 / 书架」筛选）。索引为空或失败时显示四本空态，
 * 不报错、不弹窗；「通用示例」完全虚构并始终标「示例」，只有用户点了才展示。
 *
 * 本文件是 ES module：纯函数具名导出，便于 tests/handbook-check.mjs 在 Node 里自查；
 * 只有在浏览器（有 window/document）里才会启动界面。样式与图标全部内联在
 * handbook.html / 本文件里，不引用 .css、.svg 或任何外部资源。
 * ============================================================ */

export const UI_BOOKS = [
  {
    id: 'diary', title: '日记', kicker: '卷一 · 日子', unit: '篇', icon: 'diary',
    lede: '一天一天写下来的日子，按日期倒着排。',
    emptyTitle: '还没有日记', emptyMain: '第一篇日记，会从哪一天开始呢？', emptySub: '这里会按日期收好每一篇写下的话。'
  },
  {
    id: 'gallery', title: '画册', kicker: '卷二 · 画页', unit: '幅', icon: 'gallery',
    lede: '自己画的、慢慢练的，都像小画片一样贴在墙上。',
    emptyTitle: '还没有画', emptyMain: '第一张画，会从什么颜色开始？', emptySub: '画好的小画片，会一张张贴在这面画墙上。'
  },
  {
    id: 'notes', title: '笔记', kicker: '卷三 · 随手记', unit: '篇', icon: 'notes',
    lede: '学到的、试过的、还没想明白的，都先记在这里。',
    emptyTitle: '还没有笔记', emptyMain: '读到的、试过的、还没想明白的，都可以先记下来。', emptySub: '这里会收好每一则随手记。'
  },
  {
    id: 'others', title: '其他', kicker: '卷四 · 零碎收藏', unit: '则', icon: 'others',
    lede: '认识的人、存下的声音、读过的书，混在一起收着。',
    emptyTitle: '这里还空着', emptyMain: '认识的人、存下的声音、读过的书，之后都会混排在这里。', emptySub: '每一条都会带上一枚小标记，方便一眼分清。'
  }
];

export const REAL_BOOK_IDS = ['diary', 'wiki', 'gallery', 'audio', 'notes', 'reading'];
export const TEXT_BOOKS = ['wiki', 'notes', 'reading'];
export const TEXT_KINDS = ['notes', 'people', 'reading'];
export const OTHER_KIND = { wiki: 'people', audio: 'audio', reading: 'reading' };
export const OTHER_SOURCE = { people: 'wiki', audio: 'audio', reading: 'reading' };
export const FILTERS = ['all', 'people', 'audio', 'reading'];
export const REQUEST_URLS = { index: './shelf-index', snapshot: '../console/snapshot' };
export const SAMPLE = '示例';
export const DIALOG_TITLE = '手账';

/** ?book= 的别名：四本 id 直接认；六类旧 id / people 归到「其他」。 */
const QUERY_BOOKS = {
  diary: 'diary', gallery: 'gallery', notes: 'notes', others: 'others', other: 'others',
  wiki: 'others', audio: 'others', reading: 'others', people: 'others'
};
export function normalizeBookQuery(value) {
  const key = String(value == null ? '' : value).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(QUERY_BOOKS, key) ? QUERY_BOOKS[key] : '';
}

/* ---------- 基础工具 ---------- */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

export function pad2(n) {
  const num = Number(n);
  return String(Number.isFinite(num) ? num : 0).padStart(2, '0');
}

export function formatSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

/** YYYY-MM-DD（可带时间后缀）→ { y, m, d, weekday }；非法日期返回 null。 */
export function dateParts(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!match) return null;
  const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
  const at = new Date(y, m - 1, d);
  if (at.getFullYear() !== y || at.getMonth() !== m - 1 || at.getDate() !== d) return null;
  return { y, m, d, weekday: WEEKDAYS[at.getDay()] };
}

export function dateShort(iso) {
  const p = dateParts(iso);
  return p ? `${p.m} 月 ${p.d} 日` : '';
}

export function dateDot(iso) {
  return String(iso || '').replace(/-/g, '.');
}

export function dateLong(iso) {
  const p = dateParts(iso);
  return p ? `${p.y} 年 ${p.m} 月 ${p.d} 日 · ${p.weekday}` : '';
}

/** 条目在界面上显示的名字：真实日记按索引里的日期，其余用标题。 */
export function titleOf(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (entry.kind === 'diary' && !entry.sample && entry.date) {
    const p = dateParts(entry.date);
    if (p) return `${p.y} 年 ${p.m} 月 ${p.d} 日`;
  }
  return typeof entry.title === 'string' ? entry.title : '';
}

export function entryLabel(entry) {
  if (!entry) return '';
  const prefix = entry.sample ? '示例' : '';
  if (entry.kind === 'diary') return `${prefix}日记`;
  if (entry.kind === 'notes') return `${prefix}笔记`;
  if (entry.kind === 'gallery') return `${prefix}画作`;
  if (entry.sample) return '示例条目';
  const labels = { people: '认识', audio: '声音', reading: '书架' };
  return labels[entry.kind] || '条目';
}

/* ---------- 安全 Markdown 渲染（先转义，再成块；不执行原始 HTML） ---------- */

function renderInline(raw) {
  let text = escapeHtml(raw);
  const codes = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  text = text.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${codes[Number(n)] || ''}</code>`);
  return text;
}

const MD_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const MD_UL = /^\s{0,3}[-*+]\s+/;
const MD_OL = /^\s{0,3}\d{1,4}[.)]\s+/;
const MD_QUOTE = /^\s{0,3}>\s?/;
const MD_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const MD_SIGN = /^\s*(?:—{2,}|--)\s*(\S.*)$/;
const MD_FENCE = /^\s{0,3}(```+|~~~+)/;

function startsBlock(line) {
  return MD_HEADING.test(line) || MD_UL.test(line) || MD_OL.test(line) || MD_QUOTE.test(line) || MD_HR.test(line) || MD_SIGN.test(line) || MD_FENCE.test(line);
}

/**
 * 把 Markdown 原文渲染成安全的 HTML 字符串：支持标题、段落、无序/有序列表、引用、
 * 围栏代码、分隔线、落款（—— / -- 开头）、行内粗斜体与行内代码。所有原始文字先经
 * escapeHtml，不会把 <script>、事件属性、javascript: 链接等当成 HTML 执行。
 */
export function renderMarkdown(source) {
  if (typeof source !== 'string') return '';
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return '<p class="md-empty">（这一页还是空白）</p>';
  const lines = text.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i += 1; continue; }

    const fence = MD_FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const close = new RegExp(`^\\s{0,3}${marker[0] === '`' ? '```' : '~~~'}+\\s*$`);
      const code = [];
      i += 1;
      while (i < lines.length && !close.test(lines[i])) { code.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      out.push(`<pre class="md-code"><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = MD_HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length + 2);
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (MD_HR.test(line)) { out.push('<hr>'); i += 1; continue; }

    if (MD_QUOTE.test(line)) {
      const parts = [];
      while (i < lines.length && MD_QUOTE.test(lines[i])) {
        parts.push(lines[i].replace(MD_QUOTE, ''));
        i += 1;
      }
      const inner = parts.map((part) => part.trim()).filter(Boolean).map((part) => `<p>${renderInline(part)}</p>`).join('');
      out.push(`<blockquote>${inner}</blockquote>`);
      continue;
    }

    if (MD_UL.test(line)) {
      const items = [];
      while (i < lines.length && MD_UL.test(lines[i])) {
        items.push(renderInline(lines[i].replace(MD_UL, '')));
        i += 1;
      }
      out.push(`<ul class="rich-list">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`);
      continue;
    }

    if (MD_OL.test(line)) {
      const items = [];
      while (i < lines.length && MD_OL.test(lines[i])) {
        items.push(renderInline(lines[i].replace(MD_OL, '')));
        i += 1;
      }
      out.push(`<ol class="rich-list rich-list--ordered">${items.map((item) => `<li>${item}</li>`).join('')}</ol>`);
      continue;
    }

    const sign = MD_SIGN.exec(line);
    if (sign) {
      out.push(`<p class="md-sign">${renderInline(sign[1])}</p>`);
      i += 1;
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) {
      para.push(lines[i].trim());
      i += 1;
    }
    if (!para.length) { para.push(lines[i].trim()); i += 1; }
    out.push(`<p>${para.map(renderInline).join('<br>')}</p>`);
  }

  return out.join('\n');
}

/* ---------- 接口地址（只允许这五个同源相对地址） ---------- */

export function imageUrl(path) {
  if (typeof path !== 'string' || !path) return '';
  return './画/' + encodeURIComponent(path);
}

export function audioUrl(path) {
  if (typeof path !== 'string' || !path) return '';
  return './shelf-audio?path=' + encodeURIComponent(path);
}

export function textUrl(book, path) {
  if (!TEXT_BOOKS.includes(book)) return '';
  if (typeof path !== 'string' || !path) return '';
  return './shelf-text?book=' + book + '&path=' + encodeURIComponent(path);
}

export function isAllowedRequestUrl(url) {
  if (typeof url !== 'string') return false;
  return url === REQUEST_URLS.index
    || url === REQUEST_URLS.snapshot
    || /^\.\/shelf-text\?book=(wiki|notes|reading)&path=[^&#]+$/.test(url)
    || /^\.\/shelf-audio\?path=[^&#]+$/.test(url)
    || /^\.\/画\/[^/?#]+$/.test(url);
}

/**
 * 解析 shelf-text 的响应：优先 JSON { path, text, size, mtime }；也容忍纯文本。
 * 任何格式不对、非 2xx 或后端 { error } 都变成 { ok:false }，由界面展示温和的失败态。
 */
export function extractTextPayload(raw, ok) {
  const body = typeof raw === 'string' ? raw : '';
  if (body) {
    try {
      const data = JSON.parse(body);
      if (data && typeof data === 'object') {
        if (typeof data.text === 'string') {
          return ok === false ? { ok: false, text: '', error: 'text request failed' } : { ok: true, text: data.text };
        }
        if (typeof data.error === 'string') return { ok: false, text: '', error: data.error };
      }
    } catch { /* 不是 JSON：下面按纯文本处理 */ }
  }
  if (ok && body) return { ok: true, text: body };
  return { ok: false, text: '', error: '' };
}

/* ---------- 索引与模型 ---------- */

function str(value) {
  return typeof value === 'string' ? value : '';
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

const EMPTY_BOOKS = () => ({ diary: [], wiki: [], gallery: [], audio: [], notes: [], reading: [] });

/**
 * 把 ./shelf-index 的响应整理成界面用的结构。缺字段、坏条目、形状不对一律当空处理，
 * 计数只信 items 的实际条数（不采用响应里可能过期的 counts）。
 */
export function normalizeIndex(raw) {
  const result = {
    ok: false,
    world: '',
    timezone: '',
    generatedAt: '',
    books: EMPTY_BOOKS(),
    counts: { diary: 0, wiki: 0, gallery: 0, audio: 0, notes: 0, reading: 0 },
    total: 0,
    defs: {}
  };
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.books)) return result;

  result.ok = true;
  result.world = str(raw.world);
  result.timezone = str(raw.timezone);
  result.generatedAt = str(raw.generatedAt);

  for (const rawBook of raw.books) {
    if (!rawBook || typeof rawBook !== 'object' || !REAL_BOOK_IDS.includes(rawBook.id)) continue;
    const id = rawBook.id;
    const items = [];
    if (Array.isArray(rawBook.items)) {
      for (const rawItem of rawBook.items) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const path = str(rawItem.path);
        if (!path || path.startsWith('/') || path.includes('\\') || /[\u0000-\u001f]/.test(path)) continue;
        if (path.split('/').some((segment) => segment === '..' || segment === '.')) continue;
        const fallbackTitle = path.split('/').pop().replace(/\.[^.]+$/, '');
        const rawDate = str(rawItem.date);
        const date = dateParts(rawDate) ? rawDate.slice(0, 10) : '';
        items.push({
          title: str(rawItem.title).trim() || fallbackTitle,
          path,
          folder: str(rawItem.folder),
          date,
          time: str(rawItem.time),
          size: num(rawItem.size),
          ext: str(rawItem.ext).toLowerCase().replace(/^\./, ''),
          mtime: str(rawItem.mtime)
        });
      }
    }
    if (id === 'diary') {
      items.sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return a.path === b.path ? 0 : a.path < b.path ? 1 : -1;
      });
    }
    result.books[id] = items;
    result.defs[id] = {
      title: str(rawBook.title),
      kicker: str(rawBook.kicker),
      unit: str(rawBook.unit),
      blurb: str(rawBook.blurb),
      countLabel: str(rawBook.countLabel),
      kindLabel: str(rawBook.kindLabel),
      range: str(rawBook.range)
    };
  }

  for (const id of REAL_BOOK_IDS) result.counts[id] = result.books[id].length;
  result.total = REAL_BOOK_IDS.reduce((sum, id) => sum + result.counts[id], 0);
  return result;
}

/** 世界名：快照的 name 优先，其次 worldName / worldId（不用 "default"），最后「我的世界」。 */
export function worldNameFrom(snapshot, shelf) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const indexLike = shelf && typeof shelf === 'object' ? (shelf.world !== undefined ? shelf : shelf.shelf || {}) : {};
  const pick = (...values) => {
    for (const value of values) {
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  };
  const named = pick(snap.name, snap.worldName);
  if (named) return named;
  const fallback = pick(snap.worldId, indexLike.world);
  if (fallback && fallback.toLowerCase() !== 'default') return fallback;
  return '我的世界';
}

export function brandName(worldName) {
  return `${worldName || '我的世界'} · 手账`;
}

/** 「其他」的混排顺序：日期 + 时间从新到旧，再按路径稳定排序。 */
export function sortOthers(entries) {
  return [...entries].sort((a, b) => {
    const at = `${a.date || ''} ${a.time || ''}`.trim();
    const bt = `${b.date || ''} ${b.time || ''}`.trim();
    if (at !== bt) return at < bt ? 1 : -1;
    if (a.path !== b.path) return String(a.path || '') < String(b.path || '') ? -1 : 1;
    return 0;
  });
}

export function filterOthers(entries, filter) {
  if (filter === 'all') return entries;
  return entries.filter((entry) => entry.kind === filter);
}

export function otherCounts(entries) {
  const counts = { all: entries.length, people: 0, audio: 0, reading: 0 };
  for (const entry of entries) {
    if (entry.kind === 'people' || entry.kind === 'audio' || entry.kind === 'reading') counts[entry.kind] += 1;
  }
  return counts;
}

export function rangeText(entries) {
  const dates = entries.map((entry) => entry.date).filter((date) => dateParts(date)).sort();
  if (!dates.length) return '';
  const first = dateParts(dates[0]);
  const last = dateParts(dates[dates.length - 1]);
  const lastText = first.y === last.y ? `${pad2(last.m)}.${pad2(last.d)}` : `${last.y}.${pad2(last.m)}.${pad2(last.d)}`;
  return `${first.y}.${pad2(first.m)}.${pad2(first.d)} — ${lastText}`;
}

/**
 * 把 shelf-index 与 snapshot 变成界面模型：四本（日记/画册/笔记/其他），
 * 其他 = wiki + audio + reading 混排，并保留每条的来源与大类。
 */
export function buildLiveModel(index, snapshot) {
  const shelf = normalizeIndex(index);
  const worldName = worldNameFrom(snapshot, shelf);
  const timezone = shelf.timezone || (snapshot && typeof snapshot.timeZone === 'string' ? snapshot.timeZone : '');
  const all = [];
  for (const source of REAL_BOOK_IDS) {
    for (const item of shelf.books[source]) {
      const kind = source === 'diary' || source === 'gallery' || source === 'notes' ? source : OTHER_KIND[source];
      const book = source === 'diary' ? 'diary' : source === 'gallery' ? 'gallery' : source === 'notes' ? 'notes' : 'others';
      all.push({
        key: `live:${source}:${item.path}`,
        sample: false,
        book: book,
        source: source,
        kind: kind,
        title: item.title,
        path: item.path,
        folder: item.folder,
        date: item.date,
        time: item.time,
        size: item.size,
        ext: item.ext,
        mtime: item.mtime
      });
    }
  }
  const pick = (source) => all.filter((entry) => entry.source === source);
  const books = {
    diary: pick('diary'),
    gallery: pick('gallery'),
    notes: pick('notes'),
    others: sortOthers([...pick('wiki'), ...pick('audio'), ...pick('reading')])
  };
  const counts = {
    diary: books.diary.length,
    gallery: books.gallery.length,
    notes: books.notes.length,
    others: books.others.length
  };
  return {
    live: true,
    worldName: worldName,
    timezone: timezone,
    shelf: shelf,
    ok: shelf.ok,
    empty: shelf.total === 0,
    books: books,
    counts: counts,
    total: shelf.total
  };
}

/** 通用示例模型：与真实数据同形状，额外带 sample:true 与自绘内容。 */
export function createSampleModel() {
  const diary = DIARY.map((item) => ({
    key: `sample:diary:${item.id}`, sample: true, book: 'diary', source: 'diary', kind: 'diary',
    title: item.title, date: item.date, summary: item.summary,
    weather: item.weather, place: item.place, mood: item.mood, blocks: item.body
  }));
  const notes = NOTES.map((item) => ({
    key: `sample:notes:${item.id}`, sample: true, book: 'notes', source: 'notes', kind: 'notes',
    title: item.title, date: item.date, category: item.category, readTime: item.readTime,
    summary: item.summary, blocks: item.body
  }));
  const gallery = GALLERY.map((item) => ({
    key: `sample:gallery:${item.id}`, sample: true, book: 'gallery', source: 'gallery', kind: 'gallery',
    title: item.title, date: item.date, no: item.no, medium: item.medium, palette: item.palette,
    summary: item.summary, note: item.note, swatches: item.swatches, art: item.art
  }));
  const others = OTHERS.map((item) => ({
    key: `sample:others:${item.id}`, sample: true, book: 'others', source: OTHER_SOURCE[item.type], kind: item.type,
    title: item.title, date: item.date, summary: item.summary, subtitle: item.subtitle,
    teaser: item.teaser, duration: item.duration, bookTitle: item.bookTitle, author: item.author,
    blocks: item.body
  }));
  const books = { diary, gallery, notes, others: sortOthers(others) };
  const counts = { diary: diary.length, gallery: gallery.length, notes: notes.length, others: others.length };
  return {
    live: false, worldName: '', timezone: '', shelf: null, ok: true, empty: false,
    books: books, counts: counts, total: counts.diary + counts.gallery + counts.notes + counts.others
  };
}

/* ---------- 下面接：自绘图标、虚构示例数据与界面（由预览 app.js 的通用部分沿用） ---------- */

  /* ---------- 自绘图标 ---------- */
  const ICON_PATHS = {
    brand: '<path d="M12 7.2C9.7 5.6 6.2 5.3 3.4 6.2v11.4c2.8-.9 6.3-.6 8.6 1 2.3-1.6 5.8-1.9 8.6-1V6.2c-2.8-.9-6.3-.6-8.6 1Z"/><path d="M12 7.2v11.4"/><path d="M8 9.8h1.7M8 12.8h1.7M14.3 9.8H16M14.3 12.8H16"/>',
    diary: '<path d="M12 6.7C9.6 5 6 4.8 3 5.7v12c3-1 6.6-.7 9 1 2.4-1.7 6-2 9-1v-12c-3-1-6.6-.7-9 1Z"/><path d="M12 6.7v12"/>',
    gallery: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="8.8" cy="9.2" r="1.5"/><path d="M4.5 17l4.6-4.6 3.5 3.3 2.8-2.6 4.1 4.1"/>',
    notes: '<path d="M5 19l1.2-4.3L16.8 4.1a1.8 1.8 0 0 1 2.5 0l.6.6a1.8 1.8 0 0 1 0 2.5L9.3 17.8 5 19Z"/><path d="M14.9 6l3.1 3.1"/>',
    others: '<rect x="4.2" y="4.6" width="11.2" height="14.2" rx="2.4"/><path d="M9 9h4.2M9 12.2h3"/><path d="M8.2 19.4h9.2a2 2 0 0 0 2-2V8.5"/>',
    people: '<circle cx="9" cy="8.2" r="3.2"/><path d="M3.6 19.2c.5-3.3 2.5-5.2 5.4-5.2s4.9 1.9 5.4 5.2"/><circle cx="17.2" cy="9.6" r="2.5"/><path d="M15.6 14.6c2.8-.2 4.4 1.4 4.8 4.6"/>',
    audio: '<path d="M4 10v4M8 7v10M12 4.5v15M16 8v8M20 10v4"/>',
    reading: '<path d="M4 5.7c2.7-.7 5.4-.4 8 1.1 2.6-1.5 5.3-1.8 8-1.1v12c-2.7-.7-5.4-.4-8 1.1-2.6-1.5-5.3-1.8-8-1.1v-12Z"/><path d="M12 6.8v12"/>',
    arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    chevronRight: '<path d="M9.5 5.5l6.5 6.5-6.5 6.5"/>',
    sparkle: '<path d="M12 3.4l1.9 6.7 6.7 1.9-6.7 1.9L12 20.6l-1.9-6.7L3.4 12l6.7-1.9L12 3.4Z"/>',
    sparkleFill: '<path d="M12 3.4l1.9 6.7 6.7 1.9-6.7 1.9L12 20.6l-1.9-6.7L3.4 12l6.7-1.9L12 3.4Z" fill="currentColor" stroke="none"/>',
    play: '<path d="M8.4 5.7v12.6l10.2-6.3L8.4 5.7Z" fill="currentColor" stroke="none"/>',
    pin: '<path d="M12 21s6.2-5.3 6.2-10.1A6.2 6.2 0 0 0 5.8 10.9C5.8 15.7 12 21 12 21Z"/><circle cx="12" cy="10.8" r="2.1"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3.4v2M12 18.6v2M3.4 12h2M18.6 12h2M5.9 5.9l1.4 1.4M16.7 16.7l1.4 1.4M18.1 5.9l-1.4 1.4M7.3 16.7l-1.4 1.4"/>',
    heart: '<path d="M12 20s-7-4.4-7-9.2A4.1 4.1 0 0 1 12 8a4.1 4.1 0 0 1 7 2.8C19 15.6 12 20 12 20Z"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2"/><circle cx="12" cy="7.9" r=".9" fill="currentColor" stroke="none"/>',
    leaf: '<path d="M20 4C11.2 4 4.4 8.3 4.4 15.2c0 2.3 1.8 4.1 4.1 4.1C15.3 19.3 20 12.6 20 4Z"/><path d="M4.2 20c3.6-5.2 7.7-8 11.8-10"/>',
    globe: '<circle cx="12" cy="12" r="8.2"/><path d="M3.8 12h16.4M12 3.8c2.4 2.4 3.6 5.2 3.6 8.2s-1.2 5.8-3.6 8.2M12 3.8C9.6 6.2 8.4 9 8.4 12s1.2 5.8 3.6 8.2"/>'
  };

  function icon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ''}</svg>`;
  }

  /* ---------- 自绘示例插画（纯 SVG 几何色块，不含任何真实图片） ---------- */

  function svgArt(content) {
    return `<svg viewBox="0 0 400 500" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">${content}</svg>`;
  }

  function artRosette() {
    const petal = Array.from({ length: 6 }, (_, i) => `
      <g transform="rotate(${i * 60} 200 250)">
        <path d="M200 122C231 150 246 190 234 229C226 255 212 273 200 288C188 273 174 255 166 229C154 190 169 150 200 122Z" fill="#fbf1e0"/>
        <path d="M200 156C212 177 218 201 213 222C209 238 204 250 200 260C196 250 191 238 187 222C182 201 188 177 200 156Z" fill="#ae404c"/>
        <circle cx="200" cy="106" r="6.5" fill="#fbf1e0"/>
        <path d="M200 128l7 13-7 13-7-13Z" transform="rotate(30 200 250)" fill="#fbf1e0"/>
      </g>`).join('');
    return svgArt(`
      <rect width="400" height="500" fill="#f2e3cd"/>
      <circle cx="200" cy="250" r="174" fill="#eedbc1"/>
      <rect x="22" y="22" width="356" height="456" rx="14" fill="none" stroke="#d8bea0" stroke-width="1.5" stroke-dasharray="3 8"/>
      <circle cx="200" cy="250" r="145" fill="#a93f4a"/>
      <circle cx="200" cy="250" r="145" fill="none" stroke="#8d303b" stroke-width="3"/>
      ${petal}
      <circle cx="200" cy="250" r="46" fill="#fbf1e0"/>
      <circle cx="200" cy="250" r="29" fill="#a93f4a"/>
      <circle cx="200" cy="250" r="13" fill="#fbf1e0"/>
      <circle cx="200" cy="250" r="5.5" fill="#a93f4a"/>
      <g fill="#c2737b" opacity=".7">
        <circle cx="60" cy="72" r="5"/><circle cx="338" cy="82" r="4"/><circle cx="64" cy="430" r="4"/><circle cx="340" cy="424" r="5"/>
        <circle cx="292" cy="50" r="2.5"/><circle cx="106" cy="458" r="2.5"/>
      </g>
      <g fill="none" stroke="#b99b76" stroke-width="2" stroke-linecap="round" opacity=".65">
        <path d="M42 250h12M346 250h12"/>
      </g>
    `);
  }

  function artMint() {
    return svgArt(`
      <rect width="400" height="500" fill="#eef0e3"/>
      <circle cx="310" cy="98" r="62" fill="#f6ecd7"/>
      <circle cx="310" cy="98" r="43" fill="none" stroke="#e4d3b5" stroke-width="2" stroke-dasharray="2 7"/>
      <path d="M0 388C86 362 164 380 238 372C304 365 356 348 400 358V500H0Z" fill="#e0d2b6"/>
      <path d="M0 430C90 409 168 426 250 418C318 411 364 397 400 404V500H0Z" fill="#d5c4a4" opacity=".7"/>
      <ellipse cx="200" cy="422" rx="124" ry="24" fill="#bca88a" opacity=".45"/>
      <path d="M156 316H244L233 408C218 424 182 424 167 408Z" fill="#c5765d"/>
      <path d="M160 318H240L236 350C215 362 185 362 164 350Z" fill="#d3896e"/>
      <rect x="147" y="287" width="106" height="36" rx="14" fill="#d99175"/>
      <rect x="154" y="293" width="92" height="8" rx="4" fill="#e8a98c" opacity=".8"/>
      <ellipse cx="200" cy="289" rx="46" ry="11" fill="#74604c"/>
      <ellipse cx="200" cy="289" rx="38" ry="7" fill="#8b735b"/>
      <g fill="none" stroke="#5e7a5c" stroke-width="4" stroke-linecap="round">
        <path d="M198 288C196 246 188 200 166 156"/>
        <path d="M204 288C212 242 226 198 250 150"/>
        <path d="M200 286C201 236 204 180 201 126"/>
        <path d="M202 286C190 254 168 230 142 214"/>
        <path d="M204 286C222 252 248 230 274 218"/>
      </g>
      <g fill="#7f9b78">
        <ellipse cx="174" cy="200" rx="28" ry="12" transform="rotate(-34 174 200)"/>
        <ellipse cx="240" cy="190" rx="28" ry="12" transform="rotate(30 240 190)"/>
        <ellipse cx="148" cy="164" rx="25" ry="11" transform="rotate(-54 148 164)"/>
        <ellipse cx="260" cy="154" rx="25" ry="11" transform="rotate(48 260 154)"/>
        <ellipse cx="200" cy="128" rx="24" ry="11" transform="rotate(-6 200 128)"/>
        <ellipse cx="150" cy="218" rx="23" ry="10" transform="rotate(14 150 218)"/>
        <ellipse cx="266" cy="220" rx="23" ry="10" transform="rotate(-16 266 220)"/>
      </g>
      <g fill="#9db48e">
        <ellipse cx="160" cy="188" rx="19" ry="8" transform="rotate(-38 160 188)"/>
        <ellipse cx="236" cy="162" rx="20" ry="8" transform="rotate(22 236 162)"/>
        <ellipse cx="210" cy="114" rx="16" ry="7" transform="rotate(12 210 114)"/>
        <ellipse cx="174" cy="144" rx="18" ry="8" transform="rotate(-30 174 144)"/>
        <ellipse cx="252" cy="196" rx="18" ry="8" transform="rotate(38 252 196)"/>
      </g>
      <g fill="none" stroke="#5e7a5c" stroke-width="1.6" stroke-linecap="round" opacity=".55">
        <path d="M160 207L188 193M224 198L255 182M136 179L160 150M245 169L274 140M188 130L212 127"/>
      </g>
      <g fill="#f7f2df">
        <circle cx="122" cy="250" r="4"/><circle cx="132" cy="240" r="2.5"/><circle cx="282" cy="252" r="3.5"/><circle cx="272" cy="242" r="2.2"/>
      </g>
      <g fill="#b6a587">
        <ellipse cx="104" cy="428" rx="16" ry="6"/><ellipse cx="300" cy="430" rx="20" ry="7"/><ellipse cx="326" cy="414" rx="8" ry="4"/>
      </g>
      <g fill="none" stroke="#e9dcc4" stroke-width="1.5" opacity=".7">
        <path d="M58 98h30M66 111h22M312 420h28M328 430h18"/>
      </g>
    `);
  }

  function artNoodles() {
    return svgArt(`
      <rect width="400" height="500" fill="#f5e4cd"/>
      <circle cx="92" cy="104" r="48" fill="#f9efdc"/>
      <circle cx="92" cy="104" r="34" fill="none" stroke="#e7d3b5" stroke-width="2" stroke-dasharray="2 7"/>
      <path d="M0 398C102 372 196 392 280 384C336 379 372 366 400 372V500H0Z" fill="#e7d3b8"/>
      <path d="M0 442C108 418 204 437 296 428C344 424 376 415 400 420V500H0Z" fill="#dcc6a4"/>
      <ellipse cx="200" cy="396" rx="142" ry="28" fill="#bda889" opacity=".42"/>
      <path d="M66 300C75 370 127 416 200 416C273 416 325 370 334 300Z" fill="#f7edda"/>
      <path d="M72 300C84 357 127 396 200 396C273 396 316 357 328 300Z" fill="#ead8bd" opacity=".65"/>
      <ellipse cx="200" cy="300" rx="134" ry="47" fill="#fff9ee"/>
      <ellipse cx="200" cy="300" rx="134" ry="47" fill="none" stroke="#d8c4a7" stroke-width="2"/>
      <ellipse cx="200" cy="304" rx="114" ry="35" fill="#c85842"/>
      <ellipse cx="200" cy="306" rx="104" ry="28" fill="#d6674e"/>
      <g fill="none" stroke="#f1d28c" stroke-width="7" stroke-linecap="round">
        <path d="M102 306C126 279 152 326 180 304C204 285 224 326 250 304C274 284 292 310 304 300"/>
        <path d="M118 318C144 295 170 336 198 317C224 299 246 332 272 314C286 305 296 308 302 302"/>
        <path d="M132 288C152 273 172 303 194 292C218 279 238 303 260 288"/>
      </g>
      <g>
        <circle cx="152" cy="311" r="22" fill="#e57d5e"/>
        <circle cx="152" cy="311" r="15" fill="#f6b49c"/>
        <path d="M152 296v30M137 311h30M141 300l22 22M163 300l-22 22" stroke="#e57d5e" stroke-width="2.2"/>
        <circle cx="257" cy="299" r="19" fill="#e57d5e"/>
        <circle cx="257" cy="299" r="13" fill="#f6b49c"/>
        <path d="M257 286v26M244 299h26M248 290l18 18M266 290l-18 18" stroke="#e57d5e" stroke-width="2"/>
      </g>
      <g>
        <ellipse cx="194" cy="292" rx="17" ry="8" fill="#6d8b5e" transform="rotate(-24 194 292)"/>
        <ellipse cx="216" cy="306" rx="15" ry="7" fill="#7d9b6c" transform="rotate(28 216 306)"/>
        <path d="M195 292l-12-7M216 306l11 6" stroke="#506d47" stroke-width="1.6" stroke-linecap="round"/>
        <circle cx="181" cy="327" r="4.5" fill="#7e9b68"/><circle cx="232" cy="326" r="4" fill="#8ca676"/><circle cx="207" cy="336" r="3.3" fill="#7e9b68"/>
      </g>
      <g fill="none" stroke="#fffaf0" stroke-width="6" stroke-linecap="round" opacity=".86">
        <path d="M158 236C148 212 172 202 165 176"/>
        <path d="M200 230C190 204 214 192 208 164"/>
        <path d="M244 238C236 216 258 204 252 180"/>
      </g>
      <g fill="none" stroke="#b08b6f" stroke-width="4" stroke-linecap="round">
        <path d="M278 412L354 244"/>
        <path d="M296 418L368 256"/>
      </g>
      <g fill="none" stroke="#f8edd8" stroke-width="2" stroke-linecap="round" opacity=".8">
        <path d="M74 108h26M82 120h18M300 94h24M308 106h16"/>
      </g>
      <g fill="#d49b7a" opacity=".55">
        <circle cx="70" cy="438" r="4"/><circle cx="334" cy="446" r="5"/><circle cx="88" cy="462" r="2.5"/><circle cx="318" cy="470" r="2.5"/>
      </g>
    `);
  }

  function artLamp() {
    return svgArt(`
      <rect width="400" height="500" fill="#2f3c54"/>
      <circle cx="198" cy="250" r="186" fill="#384962" opacity=".65"/>
      <g fill="#f3e2b9">
        <circle cx="38" cy="64" r="2.5"/><circle cx="64" cy="118" r="1.8"/><circle cx="358" cy="128" r="2.4"/><circle cx="372" cy="208" r="1.8"/>
        <circle cx="30" cy="188" r="2"/><circle cx="46" cy="322" r="1.7"/><circle cx="360" cy="330" r="2.2"/>
        <path d="M44 146l2.2 6.3 6.3 2.2-6.3 2.2L44 163l-2.2-6.3-6.3-2.2 6.3-2.2L44 146Z" opacity=".8"/>
      </g>
      <path d="M346 36a28 28 0 1 0 0 54 22 22 0 1 1 0-54Z" fill="#f4e2b3"/>
      <rect x="70" y="90" width="260" height="310" rx="10" fill="#efdfc0"/>
      <rect x="86" y="106" width="228" height="282" rx="4" fill="#e7b36c"/>
      <ellipse cx="158" cy="302" rx="94" ry="116" fill="#f9d892" opacity=".85"/>
      <rect x="86" y="342" width="228" height="46" fill="#a66c4c"/>
      <rect x="86" y="338" width="228" height="8" fill="#d49a72"/>
      <circle cx="156" cy="268" r="42" fill="#fbe4a6" opacity=".36"/>
      <ellipse cx="156" cy="338" rx="27" ry="7" fill="#7d5a47"/>
      <rect x="153" y="274" width="5" height="66" rx="2.5" fill="#6e4f40"/>
      <path d="M130 234H184L174 272H140Z" fill="#d9865f"/>
      <path d="M137 238H177L170 268H144Z" fill="#f7dca0" opacity=".6"/>
      <path d="M267 342L263 319H299L295 342Z" fill="#d1886c"/>
      <rect x="260" y="314" width="42" height="8" rx="4" fill="#e19c80"/>
      <g fill="#789671">
        <ellipse cx="267" cy="298" rx="11" ry="21" transform="rotate(-28 267 298)"/>
        <ellipse cx="283" cy="292" rx="11" ry="23" transform="rotate(8 283 292)"/>
        <ellipse cx="296" cy="300" rx="10" ry="19" transform="rotate(34 296 300)"/>
        <ellipse cx="276" cy="311" rx="10" ry="16" transform="rotate(-8 276 311)"/>
      </g>
      <g fill="#94ad86">
        <ellipse cx="275" cy="280" rx="7" ry="15" transform="rotate(4 275 280)"/>
        <ellipse cx="293" cy="287" rx="6" ry="14" transform="rotate(38 293 287)"/>
      </g>
      <rect x="196" y="106" width="7" height="282" fill="#efdfc0"/>
      <rect x="86" y="242" width="228" height="7" fill="#efdfc0"/>
      <path d="M70 90H118C110 170 113 268 124 400H70Z" fill="#a9646d"/>
      <path d="M86 94C82 186 86 296 98 394" fill="none" stroke="#c78b92" stroke-width="3" opacity=".65"/>
      <path d="M100 96C96 194 100 292 110 396" fill="none" stroke="#8f4e59" stroke-width="2" opacity=".55"/>
      <path d="M330 90H282C290 170 287 268 276 400H330Z" fill="#9f5d67"/>
      <path d="M314 94C318 186 314 296 302 394" fill="none" stroke="#c4878e" stroke-width="3" opacity=".6"/>
      <path d="M300 96C304 194 300 292 290 396" fill="none" stroke="#874853" stroke-width="2" opacity=".55"/>
      <rect x="56" y="86" width="288" height="7" rx="3.5" fill="#c8a777"/>
      <circle cx="56" cy="89.5" r="5.5" fill="#d9ba8a"/>
      <circle cx="344" cy="89.5" r="5.5" fill="#d9ba8a"/>
      <rect x="58" y="398" width="284" height="17" rx="6" fill="#eedcbc"/>
      <rect x="58" y="406" width="284" height="9" rx="4" fill="#c9ae86" opacity=".55"/>
      <ellipse cx="200" cy="455" rx="140" ry="20" fill="#f4cf88" opacity=".1"/>
      <g fill="#f5e7c5" opacity=".7">
        <circle cx="332" cy="431" r="3"/><circle cx="350" cy="446" r="2"/><circle cx="52" cy="436" r="2.5"/>
      </g>
    `);
  }

  function artDumplings() {
    const dumpling = (x, y, rot, scale) => `
      <g transform="translate(${x} ${y}) rotate(${rot}) scale(${scale})">
        <ellipse cx="0" cy="18" rx="52" ry="11" fill="#bca57f" opacity=".35"/>
        <path d="M-48 10C-46 -14 -24 -33 0 -34C24 -33 46 -14 48 10C34 33 -34 33 -48 10Z" fill="#f3dfb7" stroke="#c7a574" stroke-width="2"/>
        <path d="M-34 -8C-27 -18 -14 -24 0 -24C14 -24 27 -18 34 -8" fill="none" stroke="#d9bd8e" stroke-width="2"/>
        <g fill="none" stroke="#bd9a68" stroke-width="2" stroke-linecap="round">
          <path d="M-31 -8c3 8 5 14 6 20M-20 -18c3 8 4 14 5 22M-7 -23c1 8 1 16 1 24M7 -23c-1 8-1 16-1 24M20 -18c-3 8-4 14-5 22M31 -8c-3 8-5 14-6 20"/>
        </g>
        <path d="M-26 7C-16 14 14 16 28 7" fill="none" stroke="#e0c69a" stroke-width="2" stroke-linecap="round"/>
      </g>`;
    return svgArt(`
      <rect width="400" height="500" fill="#f5e7cf"/>
      <circle cx="330" cy="86" r="52" fill="#f3d9b2" opacity=".7"/>
      <path d="M0 392C92 366 196 384 286 374C332 369 372 360 400 366V500H0Z" fill="#e1c9a6"/>
      <path d="M0 446C110 420 220 438 400 422V500H0Z" fill="#d6bc96" opacity=".8"/>
      <ellipse cx="196" cy="348" rx="170" ry="72" fill="#a98f6b" opacity=".3"/>
      <ellipse cx="196" cy="322" rx="168" ry="104" fill="#fbf7ec" stroke="#cfbc9d" stroke-width="2"/>
      <ellipse cx="196" cy="322" rx="146" ry="88" fill="none" stroke="#e3d5bd" stroke-width="2" stroke-dasharray="3 8"/>
      <ellipse cx="196" cy="322" rx="132" ry="76" fill="#f7f0e1"/>
      ${dumpling(136, 252, -7, 0.92)}
      ${dumpling(252, 246, 6, 0.92)}
      ${dumpling(112, 330, -12, 0.98)}
      ${dumpling(196, 350, 2, 1.02)}
      ${dumpling(280, 326, 11, 0.98)}
      <g fill="none" stroke="#fff9ee" stroke-width="6" stroke-linecap="round" opacity=".88">
        <path d="M156 196C146 172 168 158 160 134"/>
        <path d="M204 182C194 158 216 146 208 122"/>
        <path d="M252 192C244 170 264 158 258 138"/>
      </g>
      <g transform="translate(332 396)">
        <ellipse cx="0" cy="8" rx="42" ry="15" fill="#bca580" opacity=".35"/>
        <ellipse cx="0" cy="0" rx="40" ry="18" fill="#fbf4e6" stroke="#d4c1a2" stroke-width="2"/>
        <ellipse cx="0" cy="-2" rx="31" ry="12" fill="#74493a"/>
        <path d="M-20 -5C-10 -9 8 -10 20 -5" fill="none" stroke="#e7c08e" stroke-width="2" stroke-linecap="round"/>
        <circle cx="10" cy="-1" r="2.2" fill="#7e9b68"/><circle cx="-9" cy="1" r="1.8" fill="#e7c08e"/>
      </g>
      <g fill="#c79c72" opacity=".55">
        <circle cx="58" cy="232" r="3"/><circle cx="346" cy="224" r="2.5"/><circle cx="70" cy="448" r="3.5"/><circle cx="350" cy="460" r="2.8"/>
      </g>
    `);
  }

  function artBookTea() {
    return svgArt(`
      <rect width="400" height="500" fill="#dfe6d5"/>
      <circle cx="296" cy="116" r="82" fill="#f2ead7" opacity=".9"/>
      <path d="M0 350C98 330 212 340 300 334C340 331 376 322 400 326V500H0Z" fill="#cfc2a6"/>
      <path d="M0 408C108 386 232 402 400 382V500H0Z" fill="#c4b596"/>
      <ellipse cx="206" cy="404" rx="150" ry="24" fill="#a6987e" opacity=".32"/>
      <g transform="rotate(-4 190 380)">
        <path d="M62 358C110 334 162 332 207 350V430C162 414 110 416 64 440Z" fill="#fbf5e7" stroke="#d7c5a7" stroke-width="2"/>
        <path d="M207 350C252 332 304 334 352 358V440C306 416 254 414 207 430Z" fill="#fffaf0" stroke="#d7c5a7" stroke-width="2"/>
        <path d="M207 350V430" stroke="#c9b593" stroke-width="3"/>
        <path d="M62 358V440M352 358V440" stroke="#b8a17e" stroke-width="3"/>
        <g fill="none" stroke="#c9b9a1" stroke-width="2" stroke-linecap="round" opacity=".85">
          <path d="M88 368C120 356 150 354 180 364"/>
          <path d="M88 382C120 370 150 368 180 378"/>
          <path d="M88 396C120 384 150 382 180 392"/>
          <path d="M88 410C116 399 144 398 172 406"/>
          <path d="M230 364C260 354 296 356 328 368"/>
          <path d="M230 378C260 368 296 370 328 382"/>
          <path d="M230 392C260 382 296 384 328 396"/>
          <path d="M230 406C256 398 284 398 310 406"/>
        </g>
        <path d="M312 346l16 0-2 48-6 9-6-9Z" fill="#b45f68"/>
      </g>
      <g>
        <ellipse cx="307" cy="362" rx="58" ry="15" fill="#a6987e" opacity=".4"/>
        <ellipse cx="307" cy="350" rx="54" ry="14" fill="#fbf5e8" stroke="#d2c1a5" stroke-width="2"/>
        <ellipse cx="307" cy="350" rx="35" ry="8" fill="none" stroke="#dccfba" stroke-width="1.5"/>
        <path d="M272 286H342L334 340C328 354 286 354 280 340Z" fill="#f9f3e6" stroke="#d2c1a5" stroke-width="2"/>
        <ellipse cx="307" cy="286" rx="35" ry="10" fill="#8a6a4b"/>
        <ellipse cx="307" cy="286" rx="35" ry="10" fill="none" stroke="#d2c1a5" stroke-width="2"/>
        <path d="M341 300C368 298 370 330 340 332" fill="none" stroke="#d2c1a5" stroke-width="7" stroke-linecap="round"/>
        <path d="M341 300C368 298 370 330 340 332" fill="none" stroke="#f9f3e6" stroke-width="3" stroke-linecap="round"/>
        <path d="M292 310C296 320 298 330 299 338" fill="none" stroke="#e6dac9" stroke-width="3" stroke-linecap="round" opacity=".8"/>
        <g fill="none" stroke="#fffaf0" stroke-width="5" stroke-linecap="round" opacity=".9">
          <path d="M292 264C282 242 302 232 296 208"/>
          <path d="M316 260C308 240 328 228 322 206"/>
        </g>
      </g>
      <g>
        <path d="M72 304C102 276 116 246 122 212" fill="none" stroke="#6d8767" stroke-width="3" stroke-linecap="round"/>
        <ellipse cx="102" cy="260" rx="22" ry="9" fill="#819b79" transform="rotate(-46 102 260)"/>
        <ellipse cx="132" cy="234" rx="20" ry="8" fill="#93ab89" transform="rotate(24 132 234)"/>
        <ellipse cx="96" cy="222" rx="18" ry="8" fill="#93ab89" transform="rotate(-20 96 222)"/>
        <ellipse cx="118" cy="284" rx="17" ry="7" fill="#728d6d" transform="rotate(22 118 284)"/>
        <g fill="#faf4e8"><circle cx="124" cy="202" r="6"/><circle cx="136" cy="216" r="4.5"/><circle cx="112" cy="208" r="4"/></g>
      </g>
      <g fill="#f5edd9"><circle cx="64" cy="112" r="5"/><circle cx="86" cy="92" r="3"/><circle cx="346" cy="152" r="4"/><circle cx="364" cy="178" r="2.5"/></g>
      <g transform="rotate(28 172 456)">
        <rect x="118" y="450" width="76" height="8" rx="3" fill="#c8876f"/>
        <path d="M194 450l14 4-14 4Z" fill="#e9d3b8"/>
        <path d="M204 453l4 1-4 1Z" fill="#5c4a42"/>
        <rect x="118" y="450" width="12" height="8" rx="3" fill="#9a6a56"/>
      </g>
    `);
  }

  /* ---------- 通用示例数据（全部虚构） ---------- */

  const DIARY = [
    {
      id: 'd1', date: '2026-12-31', title: '今天学了做窗花', summary: '红纸、剪刀，和一扇变得柔软的窗。',
      weather: '晴', place: '窗边的小桌', mood: '满足',
      body: [
        { p: '年底的最后一天，我翻出一沓红纸和一把小剪刀，照着教程学做窗花。' },
        { p: '第一张剪得太急，展开时断了一个角，索性把它剪成两片小雪花。第二张慢下来：先折整齐，再沿着铅笔线一点点修，最后轻轻展开，竟然真的转出了一朵六瓣花。' },
        { p: '把它贴在窗上，屋里的光一下子柔和了。原来把一件小事认真做完，是会留下回声的。' },
        { p: '桌上的碎纸还没扫，先记下这一刻。新的一年，想多学几件这样安静的小事。' }
      ]
    },
    {
      id: 'd2', date: '2026-12-30', title: '给薄荷换了个新盆', summary: '阳台上多了一小片清凉的绿。',
      weather: '晴', place: '阳台', mood: '轻快',
      body: [
        { p: '阳台那盆薄荷已经挤满了原来的小陶盆，叶子也开始发黄。今天趁着有太阳，给它换了个大一点的住处。' },
        { p: '新土是松软的深褐色，带着一点潮气。把旧盆倒扣过来的时候，根须密密地缠成一团，像一小把白色的线。' },
        { p: '浇透水后，叶子慢慢舒展开来。等春天到了，应该又能摘几片泡水喝。' }
      ]
    },
    {
      id: 'd3', date: '2026-12-28', title: '一碗番茄面', summary: '汤要滚，面要筋道，葱花最后再撒。',
      weather: '阴', place: '厨房', mood: '踏实',
      body: [
        { p: '降温的晚上，最想吃的还是一碗热汤面。番茄先在锅里炒出沙，再加水慢慢煮开。' },
        { p: '面下锅三分钟，关火前撒一把葱花。汤是酸甜的，面吸饱了汁，吃完连碗底都暖手。' },
        { p: '做饭这件事，好像不用每天都很隆重。把一顿简单的晚饭认真吃完，就已经很好。' }
      ]
    },
    {
      id: 'd4', date: '2026-12-21', title: '冬至这天包了饺子', summary: '面粉沾在袖口上，水也正好开了。',
      weather: '晴', place: '餐桌边', mood: '热闹',
      body: [
        { p: '冬至这天，家里一起包了白菜猪肉馅的饺子。我负责擀皮，边缘总是擀得薄厚不一。' },
        { p: '锅里的水开了三次，点过两回凉水，饺子一个个鼓起来，浮在水面上。' },
        { p: '蘸一点醋和辣椒油，热气扑到脸上。窗外天黑得早，桌边却亮堂堂的。' }
      ]
    }
  ];

  const NOTES = [
    {
      id: 'n1', date: '2026-12-29', title: '剪窗花的三个小窍门', category: '手作', readTime: '约 2 分钟',
      summary: '折得齐、下剪稳、展开慢。',
      body: [
        { p: '第一次剪窗花，最容易在展开那一步前功尽弃。把今天的经验记下来，下次照着做。' },
        { list: ['折得齐：纸边对齐，折痕用指甲压实，剪出来的花纹才会对称。', '下剪稳：先剪大轮廓，再修小镂空；转弯处转动纸，不要转动剪刀。', '展开慢：从最外层开始，一点点把折痕展开，遇到卡住的地方先停下看看。'] },
        { quote: '慢一点，纸才愿意听话。' },
        { p: '下次可以试着把六瓣换成八瓣，或者加一圈小圆孔。' }
      ]
    },
    {
      id: 'n2', date: '2026-12-27', title: '给旧毛衣找新用途', category: '生活', readTime: '约 2 分钟',
      summary: '先别急着丢，剪开还有新用处。',
      body: [
        { p: '收拾衣柜时翻出一件起了球的旧毛衣。颜色还很好看，丢掉有点可惜，于是查了几种改法：' },
        { list: ['剪成圆片，锁边后做杯垫。', '袖子缝起来，就是一只暖手筒。', '袖口剪下两段，套在花盆外面，既保温又好看。'] },
        { p: '动剪刀之前先沿缝线拆开，布片会比直接剪整齐得多。' }
      ]
    },
    {
      id: 'n3', date: '2026-12-24', title: '冬天热饮笔记', category: '厨房', readTime: '约 1 分钟',
      summary: '三种不用出门就能做好的暖饮。',
      body: [
        { p: '最近常做的三种热饮，材料都很少，记在这里备用。' },
        { list: ['热可可：可可粉加一点糖，用少量热水先调成糊，再冲入温牛奶。', '桂花红茶：红茶泡好后加一小撮干桂花，焖两分钟。', '姜奶：两片姜煮出味道，倒入热牛奶，喜欢甜口可以加半勺蜂蜜。'] },
        { p: '蜂蜜要等温度降一点再加，太烫会把香气冲散。' }
      ]
    }
  ];

  const GALLERY = [
    {
      id: 'g1', no: '01', date: '2026-12-31', title: '六瓣窗花', medium: '彩纸 · 剪纸', palette: '朱红 · 米白',
      summary: '六瓣窗花贴在朝南的窗上，光透过来，像一小朵不会谢的花。',
      note: '用对称的六瓣轮廓做的一张剪纸小画。红色纸面上留出米白的镂空，边缘再点缀几颗小圆点。',
      swatches: ['#a93f4a', '#fbf1e0', '#f2e3cd', '#d8bea0'],
      art: artRosette()
    },
    {
      id: 'g2', no: '02', date: '2026-12-30', title: '薄荷的新盆', medium: '水彩 · 插画', palette: '陶土 · 豆绿',
      summary: '午后的一角，薄荷叶从陶盆里探出来，带着刚浇过水的亮。',
      note: '用几片深浅不同的绿叶围住陶盆，再添上零星的小白花，像是把阳台上的那点绿意收进了画里。',
      swatches: ['#eef0e3', '#7f9b78', '#c5765d', '#f6ecd7'],
      art: artMint()
    },
    {
      id: 'g3', no: '03', date: '2026-12-28', title: '一碗热汤面', medium: '彩铅 · 静物', palette: '番茄红 · 奶油白',
      summary: '番茄的红、葱花的绿，还有一缕慢慢升起来的热气。',
      note: '碗沿是暖米色，面条用弯曲的细线表现，番茄切成半圆，葱花散在上头，旁边搁着一双木筷。',
      swatches: ['#f5e4cd', '#c85842', '#f1d28c', '#fff9ee'],
      art: artNoodles()
    },
    {
      id: 'g4', no: '04', date: '2026-12-24', title: '窗边的一盏灯', medium: '水粉 · 夜景', palette: '靛蓝 · 暖黄',
      summary: '夜里回家，远远看见窗边亮着一盏小灯，脚步就会不自觉快一点。',
      note: '深蓝的夜色里嵌着一扇暖黄的窗，窗台有一盆小植物，窗外落着几颗星。灯亮着，屋子就不算空。',
      swatches: ['#2f3c54', '#efdfc0', '#e7b36c', '#a9646d'],
      art: artLamp()
    },
    {
      id: 'g5', no: '05', date: '2026-12-21', title: '冬至的饺子', medium: '彩铅 · 食物', palette: '麦芽黄 · 瓷白',
      summary: '刚出锅的饺子卧在白瓷盘里，热气把镜片都熏得雾蒙蒙的。',
      note: '五只胖乎乎的饺子挤在一只圆盘里，旁边放一小碟蘸料，桌面上留着几点面粉。',
      swatches: ['#f5e7cf', '#f3dfb7', '#c7a574', '#74493a'],
      art: artDumplings()
    },
    {
      id: 'g6', no: '06', date: '2026-12-20', title: '书页与茶', medium: '水粉 · 静物', palette: '鼠尾草绿 · 茶褐',
      summary: '翻开一半的书，一杯还冒着热气的茶，一个不用出门的下午。',
      note: '打开的书页上用细线代表文字，茶杯靠着书脊，旁边落了一小枝绿叶，还有一支铅笔躺在桌边。',
      swatches: ['#dfe6d5', '#fbf5e7', '#b45f68', '#8a6a4b'],
      art: artBookTea()
    }
  ];

  const OTHER_TYPES = {
    people: { label: '认识', icon: 'people', sampleLabel: '示例人物' },
    audio: { label: '声音', icon: 'audio', sampleLabel: '示例声音' },
    reading: { label: '书架', icon: 'reading', sampleLabel: '示例摘记' }
  };

  const TYPE_FILTERS = [
    { id: 'all', label: '全部' },
    { id: 'people', label: '认识' },
    { id: 'audio', label: '声音' },
    { id: 'reading', label: '书架' }
  ];

  const OTHERS = [
    {
      id: 'o1', type: 'people', date: '2026-12-30', title: '楼下面包店的阿姨', subtitle: '总记得熟客口味的邻居',
      summary: '每次去都不用开口，她就会问：还是老样子？', teaser: '每次去，她都会问：还是老样子？',
      body: [
        { p: '搬来这条街以后，去得最勤的就是楼下那家小面包店。阿姨总穿着一条浅色围裙，头发挽在脑后。' },
        { p: '她记得附近许多人的口味：谁喜欢少糖的吐司，谁总在傍晚来买最后一个豆沙包。今天结账时，她多夹了一小袋饼干给我，说是新烤的，让我尝尝。' },
        { p: '一句“还是老样子”，让人觉得自己在这条街上不是陌生的。' }
      ]
    },
    {
      id: 'o2', type: 'audio', date: '2026-12-29', title: '雨落在雨棚上的声音', subtitle: '环境录音 · 示例占位', duration: '00:42',
      summary: '细密的雨点敲在铁皮雨棚上，像有人在远处轻轻打拍子。', teaser: '雨点敲在铁皮雨棚上，轻轻的。',
      body: [
        { p: '傍晚下起小雨，站在窗边录了一小段。雨点落在雨棚上的声音很密，偶尔夹着屋檐滴水的声音。' },
        { p: '把音量调小一点听，会让人想把手里的事放慢。' }
      ]
    },
    {
      id: 'o3', type: 'reading', date: '2026-12-27', title: '读《把日子过慢一点》', subtitle: '林间 · 散文（虚构作者）',
      bookTitle: '把日子过慢一点', author: '林间',
      summary: '一本讲日常小事的小书，读完想把吃饭和走路都放慢一点。', teaser: '读完想把吃饭和走路都放慢一点。',
      body: [
        { p: '这本书写的都是很小的日常：煮一壶茶，整理一个抽屉，等一盆花慢慢开。没有讲什么大道理，读起来却让人安静。' },
        { quote: '日子不是赶出来的，是一寸一寸过出来的。' },
        { p: '最喜欢其中写“等水开”的那一段。原来站在灶台前等着，也是一种练习。' }
      ]
    },
    {
      id: 'o4', type: 'people', date: '2026-12-26', title: '修自行车的小周', subtitle: '巷口修车摊的师傅',
      summary: '手上总有洗不掉的机油，笑起来却很爽快。', teaser: '手上有机油，笑起来却很爽快。',
      body: [
        { p: '自行车后轮总是漏气，今天推到巷口请小周帮忙看看。他蹲下来捏了捏轮胎，三两下就找出了破口。' },
        { p: '补胎的时候，他顺口提醒我：车链别上太紧，雨天骑完记得擦一擦。临走还帮我把车铃拧正了。' },
        { p: '小摊不大，工具却摆得整整齐齐。能把手上的活儿做得这么利落，很让人佩服。' }
      ]
    },
    {
      id: 'o5', type: 'audio', date: '2026-12-24', title: '厨房里的水开了', subtitle: '生活录音 · 示例占位', duration: '00:28',
      summary: '水壶开始轻轻作响，接着是咕嘟咕嘟的声音。', teaser: '水壶轻轻作响，接着咕嘟咕嘟。',
      body: [
        { p: '烧水的时候把手机放在旁边，录下了水从安静到沸腾的过程。' },
        { p: '先是细小的沙沙声，后来气泡越来越大，壶盖也跟着轻轻跳动。很有烟火气的一小段。' }
      ]
    },
    {
      id: 'o6', type: 'reading', date: '2026-12-22', title: '《四季手作课》摘记', subtitle: '青禾 · 手作随笔（虚构作者）',
      bookTitle: '四季手作课', author: '青禾',
      summary: '按季节整理的手作小书，适合放在手边随手翻。', teaser: '按季节整理的手作小书，随手翻。',
      body: [
        { p: '春天做纸鸢，夏天染布，秋天编绳，冬天剪窗花。书里每一章都从一个很小的手作开始，材料也不难找。' },
        { list: ['先想清楚要做什么，再准备材料，不容易买多。', '做坏了也别急着扔，改一改常常会有别的用处。', '把过程记下来，下次就能少走一点弯路。'] },
        { p: '读到冬天那一章，又想去买几张红纸了。' }
      ]
    }
  ];

  const BOOKS = [
    {
      id: 'diary', title: '日记', kicker: '卷一 · 日子', unit: '篇', icon: 'diary',
      lede: '一天一天写下来的日子，按日期倒着排。',
      emptyTitle: '还没有日记', emptyMain: '第一篇日记，会从哪一天开始呢？', emptySub: '这里会按日期收好每一篇写下的话。'
    },
    {
      id: 'gallery', title: '画册', kicker: '卷二 · 画页', unit: '幅', icon: 'gallery',
      lede: '自己画的、慢慢练的，都像小画片一样贴在墙上。',
      emptyTitle: '还没有画', emptyMain: '第一张画，会从什么颜色开始？', emptySub: '画好的小画片，会一张张贴在这面画墙上。'
    },
    {
      id: 'notes', title: '笔记', kicker: '卷三 · 随手记', unit: '篇', icon: 'notes',
      lede: '学到的、试过的、还没想明白的，都先记在这里。',
      emptyTitle: '还没有笔记', emptyMain: '读到的、试过的、还没想明白的，都可以先记下来。', emptySub: '这里会收好每一则随手记。'
    },
    {
      id: 'others', title: '其他', kicker: '卷四 · 零碎收藏', unit: '则', icon: 'others',
      lede: '认识的人、存下的声音、读过的书，混在一起收着。',
      emptyTitle: '这里还空着', emptyMain: '认识的人、存下的声音、读过的书，之后都会混排在这里。', emptySub: '每一条都会带上一枚小标记，方便一眼分清。'
    }
  ];

  const WAVE = [24, 42, 58, 36, 72, 48, 86, 64, 38, 76, 54, 90, 66, 44, 70, 34, 82, 60, 40, 74, 52, 88, 62, 46, 78, 56, 30, 68, 50, 84, 58, 36, 72, 48, 80, 62, 42, 70, 54, 90, 66, 38, 76, 52, 34, 62, 44, 26];


/* ============================================================
 * 界面层：状态、渲染与交互
 * 默认永远是「真实手账」（live）；索引为空或读取失败时四本都是空态。
 * 「通用示例」只有用户主动切换后才展示，所有示例内容都带「示例」标记。
 * ============================================================ */

const state = {
  mode: 'live',          // 'live' 真实手账（默认）| 'sample' 通用示例
  loading: true,
  book: 'diary',
  selectedKey: null,
  otherFilter: 'all',
  live: null,
  sample: null,
  textCache: new Map(),  // key -> { status: 'loading' | 'ok' | 'error', text? }
  embedded: false,
  booted: false
};

let app = null;
let liveEl = null;
const esc = escapeHtml;

/* ---------- 模型访问 ---------- */

function currentModel() {
  return state.mode === 'sample' ? state.sample : state.live;
}

function currentBookDef() {
  return UI_BOOKS.find((book) => book.id === state.book) || UI_BOOKS[0];
}

function bookUnit(bookId) {
  const base = UI_BOOKS.find((book) => book.id === bookId) || UI_BOOKS[0];
  if (state.mode === 'sample') return base.unit;
  if (bookId === 'others') return '则';
  const def = state.live && state.live.shelf ? state.live.shelf.defs[bookId] : null;
  const fallback = { diary: '篇', gallery: '张', notes: '篇' }[bookId] || base.unit;
  return (def && def.unit) || fallback;
}

function bookLede(bookId) {
  const base = UI_BOOKS.find((book) => book.id === bookId) || UI_BOOKS[0];
  if (state.mode === 'live' && state.live && state.live.shelf) {
    const def = state.live.shelf.defs[bookId];
    if (def && def.blurb) return def.blurb;
  }
  return base.lede;
}

function listFor(bookId) {
  const model = currentModel();
  if (!model) return [];
  if (bookId === 'others') return filterOthers(model.books.others || [], state.otherFilter);
  return model.books[bookId] || [];
}

function totalFor(bookId) {
  const model = currentModel();
  return model && model.counts ? model.counts[bookId] || 0 : 0;
}

function defaultSelection(bookId) {
  if (bookId === 'gallery') return null;
  const list = listFor(bookId);
  return list.length ? list[0].key : null;
}

function findEntry(key) {
  if (!key) return null;
  const model = currentModel();
  if (!model) return null;
  for (const list of Object.values(model.books || {})) {
    const hit = list.find((entry) => entry.key === key);
    if (hit) return hit;
  }
  return null;
}

/* ---------- 小工具 ---------- */

function setLive(message) {
  if (!liveEl) return;
  liveEl.textContent = '';
  window.setTimeout(() => { liveEl.textContent = message; }, 30);
}

function notify(type) {
  if (!state.embedded) return;
  try {
    const origin = window.location.origin;
    window.parent.postMessage({ type: `dsh-handbook:${type}` }, origin && origin !== 'null' ? origin : '*');
  } catch { /* 父页面不可达时忽略 */ }
}

function sampleChip() {
  return '<span class="sample-chip">示例</span>';
}

function otherSubText(entry) {
  if (entry.kind === 'audio') {
    const bits = [];
    if (entry.ext) bits.push(entry.ext.toUpperCase());
    const size = formatSize(entry.size);
    if (size) bits.push(size);
    return bits.join(' · ') || '声音片段';
  }
  return entry.folder ? `收在「${entry.folder}」` : 'Markdown 原文';
}

/* ---------- 渲染：外壳 ---------- */

function renderTopbar() {
  const worldName = state.live && state.live.worldName ? state.live.worldName : '我的世界';
  const brand = brandName(worldName);
  const modeButton = (mode, label) => `<button type="button" class="mode-btn" id="mode-${mode}" data-mode="${mode}" aria-pressed="${state.mode === mode}">${label}</button>`;
  return `
    <header class="topbar">
      <div class="brand">
        <div class="brand-seal" aria-hidden="true">${icon('brand')}</div>
        <div class="brand-text">
          <span class="brand-kicker">世界手账 · MY WORLD JOURNAL</span>
          <strong>${esc(brand)}</strong>
        </div>
      </div>
      <div class="topbar-right">
        <span class="world-pill" title="世界名来自这个世界的快照">
          ${icon('globe')}<span>世界</span><b>${esc(worldName)}</b>
        </span>
        <div class="mode-wrap">
          <span class="mode-label" id="modeLabel">数据模式</span>
          <div class="mode-switch" role="group" aria-labelledby="modeLabel">
            ${modeButton('live', '真实手账')}
            ${modeButton('sample', '通用示例')}
          </div>
        </div>
      </div>
    </header>`;
}

function renderNotice() {
  if (state.mode === 'sample') {
    return `
      <div class="notice notice--sample" role="note" aria-label="示例数据说明">
        <span class="notice-badge">${icon('sparkle')} 通用示例</span>
        <span class="notice-text">下面的人物、日期、文字与画作均为虚构示例，仅用于展示有内容时的版式。</span>
        <span class="notice-side" aria-hidden="true">SAMPLE DATA</span>
      </div>`;
  }
  const live = state.live;
  const empty = !live || live.empty;
  if (empty) {
    return `
      <div class="notice notice--empty" role="note" aria-label="空世界说明">
        <span class="notice-badge">${icon('leaf')} 空世界</span>
        <span class="notice-text">这个世界的手账还是空白的：没有预置任何内容，从一张白纸开始。</span>
        <span class="notice-side" aria-hidden="true">BLANK WORLD</span>
      </div>`;
  }
  return `
    <div class="notice notice--live" role="note" aria-label="真实手账说明">
      <span class="notice-badge">${icon('leaf')} 真实手账</span>
      <span class="notice-text">这里收着这个世界的手账：日记、画册、笔记与其他，全部只读展示。</span>
      <span class="notice-side" aria-hidden="true">LIVE SHELF</span>
    </div>`;
}

function renderTabs() {
  const buttons = UI_BOOKS.map((book, index) => {
    const active = state.book === book.id;
    const count = totalFor(book.id);
    return `
      <button type="button" class="book-tab${active ? ' is-active' : ''}" role="tab" id="tab-${book.id}"
        aria-selected="${active}" aria-controls="bookPanel" tabindex="${active ? '0' : '-1'}"
        data-book="${book.id}" aria-label="${esc(book.title)}，${count} ${esc(bookUnit(book.id))}">
        <span class="tab-icon" aria-hidden="true">${icon(book.icon)}</span>
        <span class="tab-text">
          <span class="tab-title">${esc(book.title)}</span>
          <span class="tab-count"><b>${pad2(count)}</b> ${esc(bookUnit(book.id))}</span>
        </span>
        <span class="tab-index" aria-hidden="true">0${index + 1}</span>
      </button>`;
  }).join('');
  return `<nav class="book-tabs" role="tablist" aria-label="手账分册" aria-orientation="horizontal">${buttons}</nav>`;
}

function bookStats(bookId) {
  const count = totalFor(bookId);
  const model = currentModel();
  if (state.mode === 'sample') {
    if (bookId === 'diary') return { count, caption: `示例条目 · ${rangeText(model.books.diary)}` };
    if (bookId === 'gallery') return { count, caption: '示例画片 · 全部为虚构插画' };
    if (bookId === 'notes') return { count, caption: `示例笔记 · ${rangeText(model.books.notes)}` };
    const counts = otherCounts(model.books.others || []);
    return { count, caption: `认识 ${counts.people} · 声音 ${counts.audio} · 书架 ${counts.reading}` };
  }
  if (!count) {
    const captions = {
      diary: '空白世界 · 还没有日记',
      gallery: '空白世界 · 还没有画',
      notes: '空白世界 · 还没有笔记',
      others: '认识 0 · 声音 0 · 书架 0'
    };
    return { count: 0, caption: captions[bookId] };
  }
  const shelf = state.live && state.live.shelf;
  const defs = shelf ? shelf.defs : {};
  const range = defs[bookId] && defs[bookId].range;
  if (bookId === 'diary') return { count, caption: range ? `真实目录 · ${range}` : '真实目录 · 按日期收好' };
  if (bookId === 'gallery') return { count, caption: range ? `真实画片 · ${range}` : '真实画片 · 来自画册' };
  if (bookId === 'notes') return { count, caption: range ? `真实笔记 · ${range}` : '真实笔记 · 随手记' };
  const counts = shelf ? shelf.counts : { wiki: 0, audio: 0, reading: 0 };
  return { count, caption: `认识 ${counts.wiki} · 声音 ${counts.audio} · 书架 ${counts.reading}` };
}

function renderBookHead(book) {
  const stats = bookStats(book.id);
  return `
    <div class="book-head">
      <div class="book-heading">
        <div class="eyebrow"><i></i>${esc(book.kicker)}</div>
        <h1>${esc(book.title)}</h1>
        <p class="lede">${esc(bookLede(book.id))}</p>
      </div>
      <div class="book-stats" aria-label="本册概况">
        <div class="stat-num"><b>${pad2(stats.count)}</b><span>${esc(bookUnit(book.id))}</span></div>
        <div class="stat-caption">${esc(stats.caption)}</div>
      </div>
    </div>`;
}

function renderFooter() {
  const escLabel = state.embedded ? '返回上一级 / 收起手账' : '返回上一级';
  return `
    <footer class="sheet-foot">
      <span class="foot-mark">手账 · 把日子、画和念头，慢慢收好</span>
      <span class="foot-keys"><kbd>Esc</kbd> ${escLabel} <span class="foot-dot">·</span> <kbd>Tab</kbd> 逐项浏览</span>
    </footer>`;
}

/* ---------- 渲染：空世界空态 ---------- */

function renderEmpty(bookId) {
  const book = UI_BOOKS.find((item) => item.id === bookId) || UI_BOOKS[0];
  const kinds = bookId === 'others' ? `
      <div class="empty-kinds" aria-label="可收录的类别，当前均为 0">
        <span class="kind kind--people">${icon('people')} 认识 <b>0</b></span>
        <span class="kind kind--audio">${icon('audio')} 声音 <b>0</b></span>
        <span class="kind kind--reading">${icon('reading')} 书架 <b>0</b></span>
      </div>` : '';
  return `
      <div class="empty-card">
        <div class="empty-visual" aria-hidden="true">
          <div class="empty-sheet">
            <span class="tape empty-tape"></span>
            <span class="empty-seal">空</span>
            <span class="empty-ico">${icon(book.icon)}</span>
            <span class="empty-line"></span>
            <span class="empty-line empty-line--short"></span>
            <span class="empty-scribble">···</span>
          </div>
          <span class="empty-star empty-star--a">${icon('sparkleFill')}</span>
          <span class="empty-star empty-star--b">${icon('sparkleFill')}</span>
        </div>
        <div class="empty-copy">
          <div class="eyebrow"><i></i>空白页 · EMPTY PAGE</div>
          <h2 id="emptyTitle">${esc(book.emptyTitle)}</h2>
          <p class="empty-main">${esc(book.emptyMain)}</p>
          <p class="empty-sub">${esc(book.emptySub)}</p>
          ${kinds}
          <div class="empty-actions">
            <button type="button" class="btn btn--primary" data-action="go-sample">${icon('sparkle')} 看看通用示例</button>
            <span class="empty-hint">示例内容均为虚构，只用来展示版式。</span>
          </div>
        </div>
      </div>`;
}

/* ---------- 渲染：目录列表 ---------- */

function renderFilters() {
  const entries = (currentModel() && currentModel().books.others) || [];
  const counts = otherCounts(entries);
  const buttons = TYPE_FILTERS.map((filter) => `
      <button type="button" class="filter-btn" id="filter-${filter.id}" data-filter="${filter.id}" aria-pressed="${state.otherFilter === filter.id}">
        ${filter.label}<b>${counts[filter.id] || 0}</b>
      </button>`).join('');
  return `<div class="filters" role="group" aria-label="按类别筛选其他收藏">${buttons}</div>`;
}

function renderTocItem(bookId, entry, selected) {
  const current = selected ? ' aria-current="true"' : '';
  const selectedClass = selected ? ' is-selected' : '';
  const key = esc(entry.key);
  const title = esc(titleOf(entry));
  const sample = !!entry.sample;
  const labelPrefix = sample ? '示例' : '';
  const arrow = `<span class="toc-arrow" aria-hidden="true">${icon('chevronRight')}</span>`;

  if (bookId === 'diary') {
    const p = dateParts(entry.date);
    const chip = p
      ? `<span class="date-chip" aria-hidden="true"><small>${p.m} 月</small><b>${pad2(p.d)}</b></span>`
      : `<span class="toc-mark" aria-hidden="true">${icon('diary')}</span>`;
    const sub = sample && entry.summary ? `<span class="toc-sub">${esc(entry.summary)}</span>` : '';
    const meta = sample
      ? `示例 · ${esc(dateDot(entry.date))}`
      : `原文 ${esc(formatSize(entry.size) || '—')}${entry.time ? ' · ' + esc(entry.time) : ''}`;
    return `
        <li>
          <button type="button" class="toc-item toc-item--diary${selectedClass}" data-open="${key}"${current}
            aria-label="打开${labelPrefix}日记：${title}，${esc(dateLong(entry.date))}">
            ${chip}
            <span class="toc-copy">
              <span class="toc-title">${title}</span>
              ${sub}
              <span class="toc-meta">${meta}</span>
            </span>
            ${arrow}
          </button>
        </li>`;
  }

  if (bookId === 'notes') {
    const tags = sample
      ? `<span class="kind kind--note">${esc(entry.category)}</span>${sampleChip()}`
      : `<span class="kind kind--note">${icon('notes')} 笔记</span>`;
    const subText = sample ? entry.summary : (entry.folder ? `收在「${entry.folder}」` : 'Markdown 原文');
    const sub = subText ? `<span class="toc-sub">${esc(subText)}</span>` : '';
    return `
        <li>
          <button type="button" class="toc-item toc-item--notes${selectedClass}" data-open="${key}"${current}
            aria-label="打开${labelPrefix}笔记：${title}，${esc(dateLong(entry.date))}">
            <span class="toc-mark" aria-hidden="true">${icon('notes')}</span>
            <span class="toc-copy">
              <span class="toc-tagrow">
                ${tags}
                <span class="toc-date-inline">${esc(dateShort(entry.date))}</span>
              </span>
              <span class="toc-title">${title}</span>
              ${sub}
            </span>
            ${arrow}
          </button>
        </li>`;
  }

  const type = OTHER_TYPES[entry.kind] || { label: '条目', icon: 'others', sampleLabel: '示例条目' };
  const tags = `<span class="kind kind--${entry.kind}">${esc(type.label)}</span>${sample ? sampleChip() : ''}`;
  const subText = sample ? (entry.teaser || entry.summary || '') : otherSubText(entry);
  const sub = subText ? `<span class="toc-sub">${esc(subText)}</span>` : '';
  return `
      <li>
        <button type="button" class="toc-item toc-item--others${selectedClass}" data-open="${key}"${current}
          aria-label="打开${labelPrefix}条目：${esc(type.label)}，${title}，${esc(dateLong(entry.date))}">
          <span class="toc-mark toc-mark--${entry.kind}" aria-hidden="true">${icon(type.icon)}</span>
          <span class="toc-copy">
            <span class="toc-tagrow">
              ${tags}
              <span class="toc-date-inline">${esc(dateShort(entry.date))}</span>
            </span>
            <span class="toc-title">${title}</span>
            ${sub}
          </span>
          ${arrow}
        </button>
      </li>`;
}

function renderToc(bookId, list, selectedKey) {
  const book = UI_BOOKS.find((item) => item.id === bookId) || UI_BOOKS[0];
  const sample = state.mode === 'sample';
  const footLeft = sample ? '示例内容 · 均为虚构' : '真实手账 · 只读';
  const footRight = bookId === 'diary' || bookId === 'gallery' ? '按日期倒序' : '新到旧';
  const body = list.length
    ? `<ul class="toc-list" role="list">${list.map((entry) => renderTocItem(bookId, entry, entry.key === selectedKey)).join('')}</ul>`
    : `<p class="toc-empty">这一格还没有内容。</p>`;
  return `
      <aside class="toc-card" aria-label="${esc(book.title)}目录">
        <div class="toc-top">
          <div class="toc-heading"><span class="toc-kicker">INDEX</span><b>目录</b></div>
          <span class="toc-count">共 ${list.length} ${esc(bookUnit(bookId))}</span>
        </div>
        ${bookId === 'others' ? renderFilters() : ''}
        ${body}
        <div class="toc-foot"><span>${footLeft}</span><span>${footRight}</span></div>
      </aside>`;
}

/* ---------- 渲染：正文与详情 ---------- */

function renderBlocks(blocks) {
  return (blocks || []).map((block) => {
    if (block.p) return `<p>${esc(block.p)}</p>`;
    if (block.list) return `<ul class="rich-list">${block.list.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`;
    if (block.quote) return `<blockquote>${esc(block.quote)}</blockquote>`;
    return '';
  }).join('');
}

function renderNav(sequence, key, isArt) {
  const index = sequence.findIndex((item) => item.key === key);
  if (index < 0) return '';
  const previous = sequence[index - 1] || null;
  const next = sequence[index + 1] || null;
  const prevLabel = isArt ? '上一幅' : '上一条';
  const nextLabel = isArt ? '下一幅' : '下一条';
  const prevName = previous ? esc(titleOf(previous)) : '';
  const nextName = next ? esc(titleOf(next)) : '';
  const prevAria = previous ? `${prevLabel}：${prevName}` : `已经是第一${isArt ? '幅' : '条'}`;
  const nextAria = next ? `${nextLabel}：${nextName}` : `已经是最后一${isArt ? '幅' : '条'}`;
  return `
      <div class="detail-nav" aria-label="切换${isArt ? '画作' : '条目'}">
        <button type="button" class="btn btn--ghost btn--small" data-goto="${previous ? esc(previous.key) : ''}"${previous ? '' : ' disabled'}
          aria-label="${prevAria}">
          ${icon('arrowLeft')} ${prevLabel}
        </button>
        <span class="detail-pos" aria-hidden="true">${pad2(index + 1)} / ${pad2(sequence.length)}</span>
        <button type="button" class="btn btn--ghost btn--small" data-goto="${next ? esc(next.key) : ''}"${next ? '' : ' disabled'}
          aria-label="${nextAria}">
          ${nextLabel} ${icon('arrowRight')}
        </button>
      </div>`;
}

function diaryLeave() {
  return `
        <div class="diary-leave">
          <span class="diary-leave-mark" aria-hidden="true">${icon('diary')}</span>
          <h3>这一天的手账，只收好了日期</h3>
          <p>日记正文留在世界自己的日记本里；手账这里按日期收好每一篇的目录、时间与存档。</p>
        </div>`;
}

function renderDiaryReader(entry, list) {
  const sample = !!entry.sample;
  const p = dateParts(entry.date);
  const day = p ? pad2(p.d) : '·';
  const dateCopy = p ? `<span class="entry-date-copy"><span>${p.m} 月 · ${p.weekday}</span><span>${p.y}</span></span>` : '';
  const crumbTail = sample ? (p ? `${p.m} 月 ${p.d} 日` : '示例') : esc(dateDot(entry.date));
  const badge = sample ? '<span class="sample-chip">示例日记</span>' : '<span class="live-chip">只读 · 日记</span>';
  const sub = sample && entry.summary ? `<p class="detail-sub">${esc(entry.summary)}</p>` : '';
  const meta = sample
    ? `<span class="meta-pill">${icon('sun')} ${esc(entry.weather)}</span>
       <span class="meta-pill">${icon('pin')} ${esc(entry.place)}</span>
       <span class="meta-pill">${icon('heart')} 心情：${esc(entry.mood)}</span>`
    : `<span class="meta-pill">${icon('info')} ${entry.time ? '记录 ' + esc(entry.time) : '按日期归档'}</span>
       <span class="meta-pill">${icon('leaf')} 原文 ${esc(formatSize(entry.size) || '未知')}</span>`;
  const body = sample ? renderBlocks(entry.blocks) : diaryLeave();
  const sign = sample
    ? `写于 ${dateLong(entry.date)}`
    : `写于 ${dateLong(entry.date)}${entry.time ? ' · ' + esc(entry.time) : ''}`;
  return `
      <article class="reader-card reader-card--diary" aria-labelledby="detailTitle">
        <div class="tape reader-tape" aria-hidden="true"></div>
        <div class="reader-bar">
          <button type="button" class="btn btn--ghost btn--small" id="backBtn" data-action="back">${icon('arrowLeft')} 返回目录</button>
          <span class="reader-crumb">日记 <i>/</i> <b>${crumbTail}</b></span>
        </div>
        <header class="detail-head">
          <div class="entry-date-row">
            <span class="entry-day" aria-hidden="true">${day}</span>
            ${dateCopy}
            <span class="detail-badges">${badge}</span>
          </div>
          <h2 class="detail-title" id="detailTitle" tabindex="-1">${esc(titleOf(entry))}</h2>
          ${sub}
          <div class="detail-meta">${meta}</div>
        </header>
        <div class="entry-body">${body}</div>
        <footer class="entry-sign"><span>${sign}</span><span class="seal" aria-hidden="true">${sample ? '示例' : '日记'}</span></footer>
        ${renderNav(list, entry.key, false)}
      </article>`;
}

function renderNotesReader(entry, list) {
  const sample = !!entry.sample;
  const p = dateParts(entry.date);
  const crumbTail = sample ? '示例笔记' : '随手记';
  const dateText = sample
    ? (p ? `${dateDot(entry.date)} · ${p.weekday}` : '')
    : `${dateDot(entry.date)}${p ? ' · ' + p.weekday : ''}${entry.time ? ' · ' + entry.time : ''}`;
  const kicker = sample
    ? `<span class="kind kind--note">${icon('notes')} ${esc(entry.category)}</span><span class="sample-chip">示例笔记</span>`
    : `<span class="kind kind--note">${icon('notes')} 笔记</span><span class="live-chip">只读</span>`;
  const sub = sample && entry.summary ? `<p class="detail-sub">${esc(entry.summary)}</p>` : '';
  const signText = sample
    ? `记于 ${dateLong(entry.date)} · ${esc(entry.readTime)}`
    : `记于 ${dateLong(entry.date)}${entry.time ? ' · ' + esc(entry.time) : ''}${entry.size ? ' · 原文 ' + esc(formatSize(entry.size)) : ''}`;
  return `
      <article class="reader-card reader-card--notes" aria-labelledby="detailTitle">
        <div class="tape reader-tape" aria-hidden="true"></div>
        <div class="reader-bar">
          <button type="button" class="btn btn--ghost btn--small" id="backBtn" data-action="back">${icon('arrowLeft')} 返回目录</button>
          <span class="reader-crumb">笔记 <i>/</i> <b>${crumbTail}</b></span>
        </div>
        <header class="detail-head">
          <div class="detail-kicker">
            ${kicker}
            <span class="detail-date-text">${esc(dateText)}</span>
          </div>
          <h2 class="detail-title" id="detailTitle" tabindex="-1">${esc(titleOf(entry))}</h2>
          ${sub}
        </header>
        ${renderReaderBody(entry)}
        <footer class="entry-sign"><span>${signText}</span><span class="seal" aria-hidden="true">${sample ? '示例' : '记'}</span></footer>
        ${renderNav(list, entry.key, false)}
      </article>`;
}

function renderOtherStrip(entry) {
  const sample = !!entry.sample;
  if (entry.kind === 'people') {
    if (sample) {
      return `
        <div class="type-strip type-strip--people">
          <span class="type-avatar" aria-hidden="true">${icon('people')}</span>
          <span class="type-strip-copy">
            <span class="type-strip-kicker">认识的人 · 虚构示例</span>
            <strong>${esc(entry.subtitle)}</strong>
          </span>
          <span class="type-strip-side">${esc(dateShort(entry.date))}</span>
        </div>`;
    }
    return `
        <div class="type-strip type-strip--people">
          <span class="type-avatar" aria-hidden="true">${icon('people')}</span>
          <span class="type-strip-copy">
            <span class="type-strip-kicker">认识 · 想记住的事与人</span>
            <strong>一页认识</strong>
            ${entry.folder ? `<span class="type-strip-author">收在「${esc(entry.folder)}」</span>` : ''}
          </span>
          <span class="type-strip-side">${esc(dateShort(entry.date))}</span>
        </div>`;
  }
  if (entry.kind === 'audio') {
    if (sample) {
      const bars = WAVE.map((height) => `<i style="height:${height}%"></i>`).join('');
      return `
        <div class="sound-card" role="img" aria-label="声音播放器版式示例，不含真实音频">
          <span class="sound-play" aria-hidden="true">${icon('play')}</span>
          <div class="sound-main">
            <div class="sound-top">
              <span class="type-strip-kicker">${icon('audio')} 声音片段 · 示例占位</span>
              <span class="sound-duration">${esc(entry.duration)}</span>
            </div>
            <div class="waveform" aria-hidden="true">${bars}</div>
          </div>
        </div>
        <p class="sound-note">${icon('info')} 这是播放器版式示例，预览中不含真实音频。</p>`;
    }
    return `
        <div class="sound-card sound-card--real">
          <span class="sound-play" aria-hidden="true">${icon('play')}</span>
          <div class="sound-main">
            <div class="sound-top">
              <span class="type-strip-kicker">${icon('audio')} 声音片段 · ${esc((entry.ext || 'audio').toUpperCase())}</span>
              <span class="sound-duration">${esc(formatSize(entry.size) || entry.time || '')}</span>
            </div>
            <audio class="audio-player" controls preload="metadata" src="${esc(audioUrl(entry.path))}" aria-label="播放声音：${esc(entry.title)}"></audio>
            <p class="sound-error" role="note">这段声音暂时放不出来，稍后再试。</p>
          </div>
        </div>
        <p class="sound-note">${icon('info')} 声音直接来自这个世界的声音收藏；播放器支持拖动进度。</p>`;
  }
  if (entry.kind === 'reading') {
    if (sample) {
      return `
        <div class="type-strip type-strip--reading">
          <span class="type-avatar type-avatar--book" aria-hidden="true">${icon('reading')}</span>
          <span class="type-strip-copy">
            <span class="type-strip-kicker">书架 · 虚构示例</span>
            <strong>${esc(entry.bookTitle)}</strong>
            <span class="type-strip-author">${esc(entry.author)}（虚构作者）</span>
          </span>
          <span class="type-strip-side">${esc(dateShort(entry.date))}</span>
        </div>`;
    }
    return `
        <div class="type-strip type-strip--reading">
          <span class="type-avatar type-avatar--book" aria-hidden="true">${icon('reading')}</span>
          <span class="type-strip-copy">
            <span class="type-strip-kicker">书架 · 读过的书，留下的页边与读后</span>
            <strong>一页读书笔记</strong>
            ${entry.folder ? `<span class="type-strip-author">收在「${esc(entry.folder)}」</span>` : ''}
          </span>
          <span class="type-strip-side">${esc(dateShort(entry.date))}</span>
        </div>`;
  }
  return '';
}

function renderOtherReader(entry, list) {
  const sample = !!entry.sample;
  const type = OTHER_TYPES[entry.kind] || { label: '条目', icon: 'others', sampleLabel: '示例条目' };
  const p = dateParts(entry.date);
  const dateText = sample
    ? (p ? `${dateDot(entry.date)} · ${p.weekday}` : '')
    : `${dateDot(entry.date)}${p ? ' · ' + p.weekday : ''}${entry.time ? ' · ' + entry.time : ''}`;
  const kicker = sample
    ? `<span class="kind kind--${entry.kind}">${icon(type.icon)} ${esc(type.label)}</span><span class="sample-chip">${esc(type.sampleLabel)}</span>`
    : `<span class="kind kind--${entry.kind}">${icon(type.icon)} ${esc(type.label)}</span><span class="live-chip">只读</span>`;
  const sub = sample && entry.summary ? `<p class="detail-sub">${esc(entry.summary)}</p>` : '';
  const verb = entry.kind === 'audio' ? '收于' : '记于';
  const signText = sample
    ? `记于 ${dateLong(entry.date)}`
    : `${verb} ${dateLong(entry.date)}${entry.time ? ' · ' + esc(entry.time) : ''}${entry.size ? ' · 原文 ' + esc(formatSize(entry.size)) : ''}`;
  const seal = sample ? '示例' : (entry.kind === 'audio' ? '声' : entry.kind === 'reading' ? '读' : '识');
  return `
      <article class="reader-card reader-card--others" aria-labelledby="detailTitle">
        <div class="tape reader-tape" aria-hidden="true"></div>
        <div class="reader-bar">
          <button type="button" class="btn btn--ghost btn--small" id="backBtn" data-action="back">${icon('arrowLeft')} 返回目录</button>
          <span class="reader-crumb">其他 <i>/</i> <b>${esc(type.label)}</b></span>
        </div>
        <header class="detail-head">
          <div class="detail-kicker">
            ${kicker}
            <span class="detail-date-text">${esc(dateText)}</span>
          </div>
          <h2 class="detail-title" id="detailTitle" tabindex="-1">${esc(titleOf(entry))}</h2>
          ${sub}
        </header>
        ${renderOtherStrip(entry)}
        ${renderReaderBody(entry)}
        <footer class="entry-sign"><span>${signText}</span><span class="seal" aria-hidden="true">${seal}</span></footer>
        ${renderNav(list, entry.key, false)}
      </article>`;
}

function renderReader(bookId, entry, list) {
  if (bookId === 'diary') return renderDiaryReader(entry, list);
  if (bookId === 'notes') return renderNotesReader(entry, list);
  return renderOtherReader(entry, list);
}

function renderPlaceholder(bookId, list) {
  const book = UI_BOOKS.find((item) => item.id === bookId) || UI_BOOKS[0];
  if (bookId === 'others' && !list.length) {
    return `
      <div class="reader-card reader-card--placeholder" aria-label="这一类还没有内容">
        <div class="tape reader-tape" aria-hidden="true"></div>
        <div class="reader-bar">
          <span class="reader-crumb">其他 <i>/</i> 目录</span>
          ${state.mode === 'sample' ? '<span class="sample-chip">示例条目</span>' : '<span class="live-chip">只读</span>'}
        </div>
        <div class="reader-placeholder">
          <span class="placeholder-mark" aria-hidden="true">${icon('others')}</span>
          <h2 class="placeholder-title">这一类还没有内容</h2>
          <p>换个分类看看，或者回到「全部」。</p>
          <button type="button" class="btn btn--ghost btn--small" data-filter="all">看全部</button>
        </div>
      </div>`;
  }
  return `
      <div class="reader-card reader-card--placeholder" aria-label="从目录选择一篇">
        <div class="tape reader-tape" aria-hidden="true"></div>
        <div class="reader-bar">
          <span class="reader-crumb">${esc(book.title)} <i>/</i> 目录</span>
          ${state.mode === 'sample' ? '<span class="sample-chip">示例条目</span>' : '<span class="live-chip">只读</span>'}
        </div>
        <div class="reader-placeholder">
          <span class="placeholder-mark" aria-hidden="true">${icon(book.icon)}</span>
          <h2 class="placeholder-title">挑一篇，慢慢读</h2>
          <p>从左边目录点开一条，正文就会在这里展开。</p>
        </div>
      </div>`;
}

function renderSpread(bookId, list, selected) {
  return `
      <div class="spread">
        ${renderToc(bookId, list, selected ? selected.key : null)}
        ${selected ? renderReader(bookId, selected, list) : renderPlaceholder(bookId, list)}
      </div>`;
}

/* ---------- 渲染：正文文本的加载 / 失败态 ---------- */

function renderTextState(entry) {
  const cached = state.textCache.get(entry.key);
  if (!cached || cached.status === 'loading') {
    return `<div class="text-state text-state--loading" role="status"><span class="text-spin" aria-hidden="true"></span>正在翻到这一页…</div>`;
  }
  if (cached.status === 'error') {
    return `<div class="text-state text-state--error" role="status">
        <span class="text-state-mark" aria-hidden="true">${icon('info')}</span>
        <p>这一页暂时读不出来。</p>
        <button type="button" class="btn btn--ghost btn--small" data-action="retry-text">再试一次</button>
      </div>`;
  }
  return `<div class="md-body">${renderMarkdown(cached.text || '')}</div>`;
}

function renderReaderBody(entry) {
  if (entry.sample) return `<div class="entry-body">${renderBlocks(entry.blocks)}</div>`;
  if (entry.kind === 'diary') return `<div class="entry-body">${diaryLeave()}</div>`;
  if (entry.kind === 'audio') return '';
  return `<div class="entry-body">${renderTextState(entry)}</div>`;
}

/* ---------- 渲染：画墙与画作详情 ---------- */

const TAPE_CLASSES = ['', 'tape--sage', 'tape--butter'];

function artFallback() {
  return `<span class="art-fallback">${icon('gallery')}<b>这张画暂时打不开</b></span>`;
}

function renderWall() {
  const model = currentModel();
  const list = model.books.gallery || [];
  const sample = state.mode === 'sample';
  const cards = list.map((art, index) => {
    if (sample) {
      return `
      <button type="button" class="art-card" data-open="${esc(art.key)}" aria-label="打开示例画作：${esc(art.title)}，${esc(dateLong(art.date))}">
        <span class="tape art-tape ${TAPE_CLASSES[index % 3]}" aria-hidden="true"></span>
        <span class="art-frame" aria-hidden="true">${art.art}</span>
        <span class="art-cap">
          <span class="art-cap-main"><span class="art-no">No.${art.no}</span><span class="art-name">${esc(art.title)}</span></span>
          <span class="art-cap-meta"><span>${esc(art.medium)}</span><span>${esc(dateShort(art.date))}</span></span>
        </span>
        <span class="sample-chip art-sample">示例</span>
      </button>`;
    }
    return `
      <button type="button" class="art-card" data-open="${esc(art.key)}" aria-label="打开画作：${esc(art.title)}，${esc(dateLong(art.date))}">
        <span class="tape art-tape ${TAPE_CLASSES[index % 3]}" aria-hidden="true"></span>
        <span class="art-frame" aria-hidden="true">
          <img class="art-img" loading="lazy" decoding="async" src="${esc(imageUrl(art.path))}" alt="">
          ${artFallback()}
        </span>
        <span class="art-cap">
          <span class="art-cap-main"><span class="art-no">No.${pad2(index + 1)}</span><span class="art-name">${esc(art.title)}</span></span>
          <span class="art-cap-meta"><span>${esc((art.ext || 'image').toUpperCase())}</span><span>${esc(dateShort(art.date))}</span></span>
        </span>
      </button>`;
  }).join('');

  const head = sample
    ? `<div>
            <div class="wall-kicker">示例画墙 · SAMPLE GALLERY</div>
            <h2 class="wall-title" id="wallTitle">六张虚构的小画片</h2>
          </div>
          <p class="wall-hint">点一张画片，凑近看看。<span>全部为自绘 SVG 示例插画</span></p>`
    : `<div>
            <div class="wall-kicker">画墙 · GALLERY</div>
            <h2 class="wall-title" id="wallTitle">画册里的画</h2>
          </div>
          <p class="wall-hint">点一张画片，凑近看看。<span>真实画作 · 来自这个世界的画册</span></p>`;
  const foot = sample
    ? `<span class="wall-foot-note">${icon('sparkle')} 画片均由几何色块与线条自绘，不使用任何真实照片或缩略图。</span>
       <span class="wall-foot-count">共 ${list.length} 幅 · 示例画墙</span>`
    : `<span class="wall-foot-note">${icon('sparkle')} 画片直接从画册读取原图；手账只读展示，不改动原文件。</span>
       <span class="wall-foot-count">共 ${list.length} 张 · 真实画册</span>`;
  return `
      <section class="wall" aria-labelledby="wallTitle">
        <div class="wall-head">${head}</div>
        <div class="wall-grid">${cards}</div>
        <div class="wall-foot">${foot}</div>
      </section>`;
}

function renderArtDetail(entry) {
  const model = currentModel();
  const list = model.books.gallery || [];
  const index = list.findIndex((item) => item.key === entry.key);
  const sample = !!entry.sample;
  const tapeClass = TAPE_CLASSES[(index < 0 ? 0 : index) % 3];

  if (sample) {
    return `
      <article class="art-detail" aria-labelledby="detailTitle">
        <div class="detail-bar">
          <button type="button" class="btn btn--ghost btn--small" id="backBtn" data-action="back">${icon('arrowLeft')} 返回画墙</button>
          <span class="detail-path">画册 <i>/</i> <b>示例画作 ${esc(entry.no)}</b></span>
        </div>
        <div class="art-spread">
          <div class="art-showcase">
            <span class="tape art-tape ${tapeClass}" aria-hidden="true"></span>
            <div class="art-frame" aria-hidden="true">${entry.art}</div>
            <div class="art-plate"><span>ILLUSTRATION · ${esc(entry.no)}</span><span>示例画作 · 虚构插画</span></div>
          </div>
          <div class="art-info">
            <div class="eyebrow"><i></i>示例画作 · SAMPLE PLATE</div>
            <h2 class="detail-title" id="detailTitle" tabindex="-1">${esc(entry.title)}</h2>
            <p class="art-desc">${esc(entry.summary)}</p>
            <dl class="meta-list">
              <div><dt>日期</dt><dd>${esc(dateLong(entry.date))}</dd></div>
              <div><dt>媒介</dt><dd>${esc(entry.medium)}</dd></div>
              <div><dt>色系</dt><dd>${esc(entry.palette)}</dd></div>
            </dl>
            <div class="note-card">
              <div class="note-label">${icon('sparkle')} 画片小记</div>
              <p>${esc(entry.note)}</p>
            </div>
            <p class="fictional-note">示例画作：画面由 SVG 色块与线条自绘，人物、场景与说明均为虚构，仅用于展示画墙与详情版式。</p>
            <div class="swatch-row" aria-label="画面取色">
              <span class="swatch-label">取色</span>
              <span class="swatch-dots" aria-hidden="true">${(entry.swatches || []).map((color) => `<i style="background:${color}"></i>`).join('')}</span>
              <span class="swatch-name">${esc(entry.palette)}</span>
            </div>
            ${renderNav(list, entry.key, true)}
          </div>
        </div>
      </article>`;
  }

  const no = pad2((index < 0 ? 0 : index) + 1);
  const dateText = `${dateLong(entry.date)}${entry.time ? ' · ' + entry.time : ''}`;
  const meta = [
    dateText ? `<div><dt>日期</dt><dd>${esc(dateText)}</dd></div>` : '',
    `<div><dt>格式</dt><dd>${esc((entry.ext || 'image').toUpperCase())}</dd></div>`,
    `<div><dt>大小</dt><dd>${esc(formatSize(entry.size) || '未知')}</dd></div>`,
    entry.folder ? `<div><dt>收藏</dt><dd>${esc(entry.folder)}</dd></div>` : ''
  ].join('');
  return `
      <article class="art-detail" aria-labelledby="detailTitle">
        <div class="detail-bar">
          <button type="button" class="btn btn--ghost btn--small" id="backBtn" data-action="back">${icon('arrowLeft')} 返回画墙</button>
          <span class="detail-path">画册 <i>/</i> <b>画作 ${no}</b></span>
        </div>
        <div class="art-spread">
          <div class="art-showcase">
            <span class="tape art-tape ${tapeClass}" aria-hidden="true"></span>
            <div class="art-frame art-frame--real">
              <img class="art-img" loading="lazy" decoding="async" src="${esc(imageUrl(entry.path))}" alt="${esc(entry.title)}">
              ${artFallback()}
            </div>
            <div class="art-plate"><span>ORIGINAL · ${no}</span><span>${esc((entry.ext || 'image').toUpperCase())} · ${esc(formatSize(entry.size) || '—')}</span></div>
          </div>
          <div class="art-info">
            <div class="eyebrow"><i></i>画作 · GALLERY PLATE</div>
            <h2 class="detail-title" id="detailTitle" tabindex="-1">${esc(entry.title)}</h2>
            <p class="art-desc">从这个世界画册里取来的一幅画。</p>
            <dl class="meta-list">${meta}</dl>
            <p class="fictional-note">画片直接来自画册原文件；手账只读展示，不改动原图。</p>
            ${renderNav(list, entry.key, true)}
          </div>
        </div>
      </article>`;
}

function renderBookBody(bookId) {
  const model = currentModel();
  if (bookId === 'gallery') {
    if (!(model.books.gallery || []).length) return renderEmpty('gallery');
    const art = (model.books.gallery || []).find((item) => item.key === state.selectedKey);
    return art ? renderArtDetail(art) : renderWall();
  }
  const all = model.books[bookId] || [];
  if (!all.length) return renderEmpty(bookId);
  const list = listFor(bookId);
  const selected = list.find((item) => item.key === state.selectedKey) || null;
  return renderSpread(bookId, list, selected);
}

/* ---------- 主渲染 ---------- */

function render(options = {}) {
  if (!app) return;
  const book = currentBookDef();
  const worldName = state.live && state.live.worldName ? state.live.worldName : '我的世界';
  const brand = brandName(worldName);
  app.innerHTML = `
      <div class="journal-tape tape" aria-hidden="true"></div>
      <div class="binding" aria-hidden="true">${'<i></i>'.repeat(9)}</div>
      ${renderTopbar()}
      ${renderNotice()}
      ${renderTabs()}
      <main class="book-panel book-panel--${book.id}" id="bookPanel" role="tabpanel" aria-labelledby="tab-${book.id}" tabindex="-1">
        ${renderBookHead(book)}
        ${renderBookBody(book.id)}
      </main>
      ${renderFooter()}`;
  document.title = `${book.title} · ${brand}`;
  if (options.focus) applyFocus(options.focus);
  if (options.announce) setLive(options.announce);
}

function renderBoot() {
  const brand = brandName(state.live && state.live.worldName ? state.live.worldName : '我的世界');
  document.title = brand;
  app.innerHTML = `
      <div class="journal-tape tape" aria-hidden="true"></div>
      <div class="binding" aria-hidden="true">${'<i></i>'.repeat(9)}</div>
      ${renderTopbar()}
      <main class="book-panel book-panel--loading" id="bookPanel">
        <div class="boot-card" role="status" aria-live="polite">
          <span class="boot-mark" aria-hidden="true">${icon('brand')}</span>
          <p class="boot-title">正在翻开手账…</p>
          <p class="boot-sub">只读收好这个世界的日子、画、笔记与零碎收藏。</p>
        </div>
      </main>
      ${renderFooter()}`;
}

function applyFocus(target) {
  if (!target || !app) return;
  let element = null;
  if (target === 'detail') {
    element = document.getElementById('detailTitle');
  } else if (typeof target === 'string') {
    element = document.getElementById(target);
  } else if (target && target.type === 'open') {
    element = Array.from(app.querySelectorAll('[data-open]')).find((node) => node.dataset.open === target.key) || null;
  }
  if (!element) element = document.getElementById('tab-' + state.book) || document.getElementById('bookPanel');
  if (!element) return;
  const keepScroll = target !== 'detail' && !(target && target.type === 'open');
  try { element.focus({ preventScroll: keepScroll }); } catch { element.focus(); }
}

/* ---------- 异步读取正文 ---------- */

function needsTextFetch(entry, retry) {
  if (!entry || entry.sample || state.mode !== 'live') return false;
  if (!TEXT_KINDS.includes(entry.kind)) return false;
  const cached = state.textCache.get(entry.key);
  if (!cached) return true;
  return retry ? cached.status === 'error' : false;
}

async function loadText(entry) {
  state.textCache.set(entry.key, { status: 'loading' });
  let result = { status: 'error' };
  const url = entry.source === 'wiki' || entry.source === 'notes' || entry.source === 'reading'
    ? textUrl(entry.source, entry.path)
    : '';
  if (url) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal
      });
      const raw = await response.text();
      const payload = extractTextPayload(raw, response.ok);
      if (payload.ok) result = { status: 'ok', text: payload.text };
    } catch { /* 读不到就是温和的失败态，不弹窗、不抛错 */ }
    finally { window.clearTimeout(timer); }
  }
  state.textCache.set(entry.key, result);
  if (state.mode === 'live' && state.selectedKey === entry.key) {
    render({ focus: 'detail' });
  }
}

async function fetchJsonSafe(url, timeoutMs) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/* ---------- 交互 ---------- */

function switchMode(mode) {
  if (state.loading) return;
  if (mode !== 'live' && mode !== 'sample') return;
  if (state.mode === mode) return;
  state.mode = mode;
  state.otherFilter = 'all';
  state.selectedKey = defaultSelection(state.book);
  const book = currentBookDef();
  const count = totalFor(book.id);
  let message;
  if (mode === 'sample') {
    message = `已切换到通用示例。当前为${book.title}，共 ${count} ${bookUnit(book.id)}，均为虚构内容。`;
  } else if (state.live && state.live.empty) {
    message = `已切换到真实手账。当前为${book.title}，还没有内容。`;
  } else {
    message = `已切换到真实手账。当前为${book.title}，共 ${count} ${bookUnit(book.id)}。`;
  }
  render({ focus: `mode-${mode}`, announce: message });
  const first = findEntry(state.selectedKey);
  if (first && needsTextFetch(first, false)) loadText(first);
}

function switchBook(bookId) {
  if (!UI_BOOKS.some((book) => book.id === bookId) || state.book === bookId) return;
  state.book = bookId;
  state.otherFilter = 'all';
  state.selectedKey = defaultSelection(bookId);
  const book = currentBookDef();
  const count = totalFor(bookId);
  let message;
  if (state.mode === 'sample') message = `已切换到${book.title}，共 ${count} ${bookUnit(bookId)}。`;
  else if (!count) message = `已切换到${book.title}，还没有内容。`;
  else message = `已切换到${book.title}，共 ${count} ${bookUnit(bookId)}。`;
  render({ focus: `tab-${bookId}`, announce: message });
  const first = findEntry(state.selectedKey);
  if (first && needsTextFetch(first, false)) loadText(first);
}

function openEntry(key) {
  const entry = findEntry(key);
  if (!entry) return;
  const message = `已打开${entryLabel(entry)}：${titleOf(entry)}。按 Esc 返回。`;
  if (needsTextFetch(entry, true)) {
    state.textCache.delete(entry.key);
    state.selectedKey = entry.key;
    render({ focus: 'detail', announce: message });
    loadText(entry);
    return;
  }
  state.selectedKey = entry.key;
  render({ focus: 'detail', announce: message });
}

function backToList() {
  if (state.selectedKey === null) return;
  const previous = state.selectedKey;
  state.selectedKey = null;
  const book = currentBookDef();
  const isGallery = book.id === 'gallery';
  const message = isGallery ? '已返回画墙。' : `已返回${book.title}目录。`;
  render({ focus: { type: 'open', key: previous }, announce: message });
}

function setFilter(filter) {
  if (!FILTERS.includes(filter) || state.otherFilter === filter) return;
  state.otherFilter = filter;
  const list = listFor('others');
  const label = (TYPE_FILTERS.find((item) => item.id === filter) || { label: filter }).label;
  let message = filter === 'all' ? `已显示全部其他收藏，共 ${list.length} 则。` : `已筛选「${label}」，共 ${list.length} 则。`;
  const keep = list.find((item) => item.key === state.selectedKey);
  const next = keep || list[0] || null;
  state.selectedKey = next ? next.key : null;
  if (next) message += `正在显示《${titleOf(next)}》。`;
  render({ focus: `filter-${filter}`, announce: message });
  if (next && needsTextFetch(next, false)) loadText(next);
}

function goSample() {
  if (state.mode === 'sample') return;
  switchMode('sample');
}

function retryText() {
  const key = state.selectedKey;
  const entry = findEntry(key);
  if (!entry || entry.sample) return;
  state.textCache.delete(key);
  render({ focus: 'detail', announce: `正在重新读取《${titleOf(entry)}》。` });
  loadText(entry);
}

function onAppClick(event) {
  const target = event.target;
  const button = target && target.closest ? target.closest('button') : null;
  if (!button || !app.contains(button) || button.disabled) return;
  if (button.dataset.mode) { switchMode(button.dataset.mode); return; }
  if (button.dataset.book) { switchBook(button.dataset.book); return; }
  if (button.dataset.filter) { setFilter(button.dataset.filter); return; }
  if (button.dataset.open) { openEntry(button.dataset.open); return; }
  if (button.dataset.goto) { openEntry(button.dataset.goto); return; }
  const action = button.dataset.action;
  if (action === 'back') { backToList(); return; }
  if (action === 'go-sample') { goSample(); return; }
  if (action === 'retry-text') { retryText(); }
}

function onAppError(event) {
  const target = event.target;
  if (!target || !target.tagName) return;
  if (target.tagName === 'IMG' && target.classList && target.classList.contains('art-img')) {
    const frame = target.closest ? target.closest('.art-frame') : null;
    if (frame) frame.classList.add('is-failed');
    return;
  }
  if (target.tagName === 'AUDIO' && target.classList && target.classList.contains('audio-player')) {
    const card = target.closest ? target.closest('.sound-card--real') : null;
    if (card) card.classList.add('is-failed');
  }
}

function onKeydown(event) {
  if (event.key === 'Escape') {
    if (state.selectedKey !== null) {
      event.preventDefault();
      backToList();
      return;
    }
    if (state.embedded) {
      event.preventDefault();
      notify('close-request');
    }
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const tab = event.target && event.target.closest ? event.target.closest('.book-tab') : null;
  if (!tab) return;
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  const ids = UI_BOOKS.map((book) => book.id);
  let index = ids.indexOf(state.book);
  if (event.key === 'ArrowLeft') index = (index - 1 + ids.length) % ids.length;
  else if (event.key === 'ArrowRight') index = (index + 1) % ids.length;
  else if (event.key === 'Home') index = 0;
  else if (event.key === 'End') index = ids.length - 1;
  switchBook(ids[index]);
}

function bindEvents() {
  if (state.booted) return;
  state.booted = true;
  app.addEventListener('click', onAppClick);
  app.addEventListener('error', onAppError, true);
  document.addEventListener('keydown', onKeydown);
}

/* ---------- 启动 ---------- */

async function start() {
  app = document.getElementById('app');
  liveEl = document.getElementById('live');
  if (!app) return;
  state.embedded = window.parent !== window;
  state.sample = createSampleModel();
  state.live = buildLiveModel(null, null);
  state.loading = true;
  state.book = normalizeBookQuery(new URLSearchParams(window.location.search).get('book')) || 'diary';
  state.selectedKey = null;
  state.otherFilter = 'all';
  renderBoot();
  bindEvents();

  const [indexRaw, snapshot] = await Promise.all([
    fetchJsonSafe(REQUEST_URLS.index, 9000),
    fetchJsonSafe(REQUEST_URLS.snapshot, 9000)
  ]);
  state.live = buildLiveModel(indexRaw, snapshot);
  state.loading = false;
  state.selectedKey = defaultSelection(state.book);
  render();
  notify('ready');
  const first = findEntry(state.selectedKey);
  if (first && needsTextFetch(first, false)) loadText(first);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { start(); }, { once: true });
  } else {
    start();
  }
}
