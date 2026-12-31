/* ============================================================
 * 手账 · handbook-bridge.js —— 供小屋调用的全屏手账覆盖层
 *
 * 用法（任意同源页面 / module）：
 *   import { openHandbook, closeHandbook, isHandbookOpen } from './handbook-bridge.js';
 *   const handle = openHandbook({ onClose: () => {} });
 *   handle.close();               // 也可以 closeHandbook()
 *
 * openHandbook(options?) 自己创建全屏覆盖层（固定定位，盖住整个视口）：
 *   - 顶部一条细栏：「手账」+ 关闭按钮（关闭手账 / Esc）；
 *   - 下面一个 100% 剩余高度的 iframe，加载包根的 handbook.html（相对本文件 ../handbook.html）；
 *   - 打开时把宿主的其他 body 子节点设为 inert，关闭后原样恢复；
 *   - 焦点先落在关闭按钮上；Tab 进入 iframe；关闭后焦点还给打开前的元素。
 *
 * 参数（都可省）：
 *   options.title      覆盖层标题，默认「手账」
 *   options.book       直接打开哪一册：'diary' | 'gallery' | 'notes' | 'others'
 *                      （也认 wiki / audio / reading → others；认不出就回默认册）。
 *                      会作为 handbook.html?book=... 传给 iframe；不传则用默认册。
 *   options.url        自定义 iframe 地址（仅允许同源 / file:），默认包根的 ../handbook.html
 *   options.onClose    关闭后调用；也可以 handle.onClose(fn) 追加
 *   options.returnFocus 关闭后要还焦点的元素，默认打开时的 document.activeElement
 *
 * 返回 handle：
 *   { close(), isOpen(), onClose(fn), element, iframe }
 *   element 是覆盖层根节点，iframe 是手账的 iframe 元素。
 * 同一个 window 内幂等：已经开着时再调用不会新建，返回同一个 handle，
 * 并更新标题 / 追加 onClose；若这次显式传了 book / url 且与当前不同，
 * 只把 iframe 导航到对应分册（不会叠第二层）。重复加载多份 bridge 模块也共用 window 上的实例。
 *
 * Esc：焦点在关闭按钮 / 宿主上 → bridge 直接收起；焦点在手账 iframe 里 →
 * 手账自己处理（详情里先返回目录 / 画墙；已在目录层时向父窗口 postMessage
 * { type: 'dsh-handbook:close-request' }，bridge 收到后收起）。
 *
 * 零外部依赖、零外部资源；样式由本文件注入一个 <style>（CSP 允许 inline style），
 * 不依赖 handbook.css / 任何 svg 文件，也不需要改动 roomRoute 的 TYPES。
 * ============================================================ */

const REGISTRY_KEY = '__DSH_HANDBOOK_OVERLAY__';
const STYLE_ID = 'dsh-handbook-bridge-style';

// The top「小屋」dialog (in the console host) hides its bottom chat bar while any full-room overlay
// is open. Phone, vault and the dresser notice already use this same class; the handbook layer must
// do the same, otherwise the host chat bar stays visible underneath the iframe.
const PARENT_RELIEF_CLASS = 'roomshelf-parent-open';
const PARENT_RELIEF_STYLE_ID = 'handbook-parent-relief';
const PARENT_RELIEF_CSS = `
html.roomshelf-parent-open .dw-cottage .dw-cottage-top,
html.roomshelf-parent-open .dw-cottage .dw-cottage-chat { display: none !important; }
html.roomshelf-parent-open .dw-cottage .dw-cottage-frame::before { opacity: 0 !important; }
`;
let parentReliefLink = null;
let parentReliefOwned = false;

let current = null;

function activeOverlay() {
  if (current && current.overlay && current.overlay.isConnected) return current;
  const registered = typeof window !== 'undefined' ? window[REGISTRY_KEY] : null;
  if (registered && registered.overlay && registered.overlay.isConnected) {
    current = registered;
    return registered;
  }
  current = null;
  return null;
}

function defaultUrl() {
  return new URL('../handbook.html', import.meta.url).href;
}

const BOOK_ALIASES = {
  diary: 'diary', gallery: 'gallery', notes: 'notes', others: 'others', other: 'others',
  wiki: 'others', audio: 'others', reading: 'others', people: 'others'
};

/** 把 book 选项变成包根 handbook.html?book=… 的地址；认不出的返回空串（回默认册，不改当前分册）。 */
function urlForBook(book) {
  const raw = String(book == null ? '' : book).trim().toLowerCase();
  const mapped = Object.prototype.hasOwnProperty.call(BOOK_ALIASES, raw) ? BOOK_ALIASES[raw] : '';
  return mapped ? `${defaultUrl()}?book=${encodeURIComponent(mapped)}` : '';
}

function resolveUrl(input) {
  const fallback = defaultUrl();
  if (typeof input !== 'string' || !input.trim()) return fallback;
  try {
    // 相对地址按包根解析（与旧版位于包根时一致），不随本文件搬到 js/ 而漂移。
    const url = new URL(input, defaultUrl());
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'file:') return fallback;
    if (url.protocol !== 'file:' && typeof window !== 'undefined' && url.origin !== window.location.origin) return fallback;
    return url.href;
  } catch {
    return fallback;
  }
}

const BRIDGE_CSS = `
.dsh-handbook-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  background: #efe0d5;
  color: #4a333d;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif;
  isolation: isolate;
}
.dsh-handbook-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 46px;
  padding: 0 12px 0 18px;
  background: linear-gradient(180deg, #fbf4ea, #f3e6d8);
  border-bottom: 1px solid #dcc6b7;
  box-shadow: 0 2px 8px rgba(89, 45, 48, .08);
  position: relative;
  z-index: 2;
}
.dsh-handbook-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-family: Georgia, "Times New Roman", "Noto Serif SC", serif;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: .16em;
  color: #6f3b4e;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-handbook-brand svg { width: 18px; height: 18px; flex: none; }
.dsh-handbook-hint {
  margin-left: 6px;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  font-size: 10px;
  font-weight: 400;
  letter-spacing: .04em;
  color: #9a8380;
}
.dsh-handbook-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid #d6bfb2;
  background: #fffaf3;
  color: #6f3b4e;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: .03em;
  line-height: 1;
  cursor: pointer;
  box-shadow: 0 3px 8px rgba(80, 45, 48, .12);
  transition: background .15s, border-color .15s, transform .15s;
}
.dsh-handbook-close:hover { background: #fff; border-color: #b99286; }
.dsh-handbook-close:active { transform: translateY(1px); }
.dsh-handbook-close:focus-visible { outline: 3px solid #7c394f; outline-offset: 3px; }
.dsh-handbook-close kbd {
  font-family: Georgia, "Times New Roman", serif;
  font-size: 10px;
  font-weight: 400;
  padding: 1px 5px;
  border: 1px solid rgba(142, 100, 99, .3);
  border-radius: 5px;
  background: rgba(255, 250, 241, .8);
  color: #8a6569;
}
.dsh-handbook-frame {
  flex: 1 1 auto;
  display: block;
  width: 100%;
  min-height: 0;
  border: 0;
  background: #efe0d5;
}
@media (max-width: 560px) {
  .dsh-handbook-bar { height: 42px; padding: 0 8px 0 12px; }
  .dsh-handbook-hint { display: none; }
  .dsh-handbook-close { height: 30px; padding: 0 11px; }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-handbook-close { transition: none; }
}
`;

function createBrand(title, hint) {
  const wrap = document.createElement('span');
  wrap.className = 'dsh-handbook-brand';
  const mark = document.createElement('span');
  mark.setAttribute('aria-hidden', 'true');
  // 静态、自绘的小书本图标；不含任何用户数据。
  mark.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 6.7C9.6 5 6 4.8 3 5.7v12c3-1 6.6-.7 9 1 2.4-1.7 6-2 9-1v-12c-3-1-6.6-.7-9 1Z"/><path d="M12 6.7v12"/></svg>';
  mark.style.display = 'inline-flex';
  mark.style.flex = 'none';
  const label = document.createElement('span');
  label.textContent = title;
  label.style.minWidth = '0';
  label.style.overflow = 'hidden';
  label.style.textOverflow = 'ellipsis';
  wrap.append(mark, label);
  if (hint) {
    const hintEl = document.createElement('span');
    hintEl.className = 'dsh-handbook-hint';
    hintEl.textContent = hint;
    wrap.append(hintEl);
  }
  return { wrap, label };
}

function createCloseButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dsh-handbook-close';
  button.setAttribute('aria-label', '关闭手账（Esc）');
  button.title = '关闭手账（Esc）';
  const label = document.createElement('span');
  label.textContent = '关闭手账';
  const kbd = document.createElement('kbd');
  kbd.setAttribute('aria-hidden', 'true');
  kbd.textContent = 'Esc';
  button.append(label, kbd);
  return button;
}

function ensureStyle() {
  let styleEl = document.getElementById(STYLE_ID);
  let created = false;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = BRIDGE_CSS;
    (document.head || document.documentElement).appendChild(styleEl);
    created = true;
  }
  return { styleEl, created };
}

/* ---------------------------------------------------------- parent chat relief
 * The room is framed inside the host's「小屋」dialog. While the handbook overlay is open, hide the
 * host's bottom chat bar and top controls with the same class the phone/vault/dresser layers use.
 * Only the top dialog embeds the room as .dw-cottage-scene; the console's 3:2 tab has no chat.
 * Top-level room pages (window.parent === window) are left untouched.
 */
function connectParentRelief() {
  if (parentReliefLink) return parentReliefLink;
  try {
    if (typeof window === 'undefined' || window.parent === window) return null;
    const frameEl = window.frameElement;
    if (!frameEl || typeof frameEl.closest !== 'function') return null;
    const dialog = frameEl.closest('.dw-cottage');
    if (!dialog || dialog.classList.contains('dw-memory') || !frameEl.closest('.dw-cottage-frame')) return null;
    const pdoc = window.parent.document;
    if (!pdoc || !pdoc.documentElement) return null;
    let style = pdoc.getElementById(PARENT_RELIEF_STYLE_ID);
    if (!style) {
      style = pdoc.createElement('style');
      style.id = PARENT_RELIEF_STYLE_ID;
      style.textContent = PARENT_RELIEF_CSS;
      (pdoc.head || pdoc.documentElement).appendChild(style);
    }
    parentReliefLink = { doc: pdoc, html: pdoc.documentElement, dialog };
    return parentReliefLink;
  } catch {
    return null;
  }
}

function setParentRelief(on) {
  try {
    if (on) {
      const link = connectParentRelief();
      if (link) {
        parentReliefOwned = !link.html.classList.contains(PARENT_RELIEF_CLASS);
        link.html.classList.add(PARENT_RELIEF_CLASS);
      }
    } else if (parentReliefLink && parentReliefOwned) {
      parentReliefLink.html.classList.remove(PARENT_RELIEF_CLASS);
      parentReliefOwned = false;
    } else {
      parentReliefOwned = false;
    }
  } catch { /* the parent may already be gone */ }
}

function releaseParentRelief() {
  try {
    if (parentReliefLink && parentReliefOwned) parentReliefLink.html.classList.remove(PARENT_RELIEF_CLASS);
  } catch { /* gone */ }
  parentReliefOwned = false;
}

try {
  if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', releaseParentRelief);
    window.addEventListener('beforeunload', releaseParentRelief);
    window.addEventListener('pageshow', function () { if (activeOverlay()) setParentRelief(true); });
    // Other room layers (the dresser notice, phone, vault) ask the handbook to step aside when they open.
    window.addEventListener('dsh-handbook:close', function () { closeHandbook(); });
  }
} catch { /* ignore */ }

function closeActive(active) {
  if (!active || active.closed) return;
  active.closed = true;
  try { document.removeEventListener('keydown', active.onKeydown, true); } catch { /* 忽略 */ }
  try { window.removeEventListener('message', active.onMessage); } catch { /* 忽略 */ }
  try { active.frame.removeEventListener('load', active.onLoad); } catch { /* 忽略 */ }
  try { active.closeButton.removeEventListener('click', active.onCloseClick); } catch { /* 忽略 */ }
  if (active.overlay && active.overlay.parentNode) active.overlay.parentNode.removeChild(active.overlay);
  for (const item of active.hidden) {
    if (item.el && item.el.isConnected) {
      try { item.el.inert = item.inert; } catch { /* 忽略 */ }
      if (item.ariaHidden === null) item.el.removeAttribute('aria-hidden');
      else item.el.setAttribute('aria-hidden', item.ariaHidden);
    }
  }
  try { document.documentElement.style.overflow = active.htmlOverflow; } catch { /* 忽略 */ }
  try { if (active.bodyOverflow !== null) document.body.style.overflow = active.bodyOverflow; } catch { /* 忽略 */ }
  setParentRelief(false);
  if (active.createdStyle && active.styleEl && active.styleEl.parentNode) active.styleEl.parentNode.removeChild(active.styleEl);
  if (window[REGISTRY_KEY] === active) {
    try { delete window[REGISTRY_KEY]; } catch { window[REGISTRY_KEY] = undefined; }
  }
  if (current === active) current = null;

  const previous = active.previousFocus;
  if (previous && previous.isConnected && !active.overlay.contains(previous) && typeof previous.focus === 'function') {
    try { previous.focus({ preventScroll: true }); } catch { try { previous.focus(); } catch { /* 忽略 */ } }
  }

  for (const callback of Array.from(active.callbacks)) {
    try { callback(); } catch { /* 回调失败不影响收起 */ }
  }
}

/**
 * 打开手账全屏覆盖层（幂等）。返回 { close, isOpen, onClose, element, iframe }。
 */
export function openHandbook(options = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('openHandbook 需要在浏览器里调用');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const title = typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : '手账';
  const byUrl = typeof opts.url === 'string' && opts.url.trim() ? resolveUrl(opts.url) : '';
  const byBook = opts.book !== undefined && opts.book !== null ? urlForBook(opts.book) : '';
  const requestedUrl = byUrl || byBook;
  const url = requestedUrl || defaultUrl();

  const existing = activeOverlay();
  if (existing) {
    if (existing.brandLabel) existing.brandLabel.textContent = title;
    existing.overlay.setAttribute('aria-label', title);
    if (typeof opts.onClose === 'function') existing.callbacks.add(opts.onClose);
    // 已经开着时再点别的分册：只把 iframe 换到那一册，不叠第二层。
    if (requestedUrl && existing.frame && existing.frame.src !== requestedUrl) {
      existing.loaded = false;
      existing.frame.src = requestedUrl;
    }
    return existing.handle;
  }

  const styleInfo = ensureStyle();

  const overlay = document.createElement('div');
  overlay.className = 'dsh-handbook-overlay';
  overlay.setAttribute('data-dsh-handbook', '');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', title);

  const bar = document.createElement('div');
  bar.className = 'dsh-handbook-bar';
  const brand = createBrand(title, '按 Esc 返回 / 收起');
  const closeButton = createCloseButton();
  bar.append(brand.wrap, closeButton);

  const frame = document.createElement('iframe');
  frame.className = 'dsh-handbook-frame';
  frame.title = title;
  frame.setAttribute('allow', 'fullscreen');
  frame.setAttribute('referrerpolicy', 'same-origin');
  frame.src = url;

  overlay.append(bar, frame);

  // 先记下打开前的焦点，再把宿主其余部分设为 inert（设 inert 会让原焦点掉到 body）。
  const previousFocus = opts.returnFocus && typeof opts.returnFocus.focus === 'function'
    ? opts.returnFocus
    : document.activeElement;

  // 先把宿主其余部分设为 inert，再把覆盖层挂到 body 最后。
  const hidden = [];
  if (document.body) {
    for (const el of Array.from(document.body.children)) {
      hidden.push({ el, inert: el.inert === true, ariaHidden: el.getAttribute('aria-hidden') });
      try { el.inert = true; } catch { el.setAttribute('inert', ''); }
      el.setAttribute('aria-hidden', 'true');
    }
  }
  const htmlOverflow = document.documentElement.style.overflow;
  const bodyOverflow = document.body ? document.body.style.overflow : null;
  document.documentElement.style.overflow = 'hidden';
  if (document.body) document.body.style.overflow = 'hidden';

  const callbacks = new Set();
  if (typeof opts.onClose === 'function') callbacks.add(opts.onClose);

  const active = {
    overlay, frame, closeButton, brandLabel: brand.label,
    styleEl: styleInfo.styleEl, createdStyle: styleInfo.created,
    previousFocus, callbacks, hidden, htmlOverflow, bodyOverflow,
    closed: false, loaded: false
  };

  active.onCloseClick = () => closeActive(active);
  active.onKeydown = (event) => {
    if (event.key !== 'Escape' && event.key !== 'Esc') return;
    if (event.isComposing) return;
    // 焦点在手账 iframe 里时由手账自己处理（详情 → 返回目录；根层 → postMessage 收起）。
    if (document.activeElement === frame && active.loaded) return;
    event.preventDefault();
    event.stopPropagation();
    closeActive(active);
  };
  active.onMessage = (event) => {
    if (!event || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'dsh-handbook:close-request') closeActive(active);
    else if (data.type === 'dsh-handbook:ready') active.loaded = true;
  };
  active.onLoad = () => { active.loaded = true; };
  active.handle = {
    element: overlay,
    iframe: frame,
    close() { closeActive(active); },
    isOpen() { return !active.closed && overlay.isConnected; },
    onClose(callback) {
      if (typeof callback !== 'function') return active.handle;
      if (active.closed) { try { callback(); } catch { /* 忽略 */ } }
      else callbacks.add(callback);
      return active.handle;
    }
  };

  closeButton.addEventListener('click', active.onCloseClick);
  frame.addEventListener('load', active.onLoad);
  document.addEventListener('keydown', active.onKeydown, true);
  window.addEventListener('message', active.onMessage);

  (document.body || document.documentElement).appendChild(overlay);
  current = active;
  window[REGISTRY_KEY] = active;
  setParentRelief(true);

  // 先让键盘焦点落在关闭按钮上（Tab 下一站进入 iframe）；不抢用户的滚动位置。
  try { closeButton.focus({ preventScroll: true }); } catch { try { closeButton.focus(); } catch { /* 忽略 */ } }

  return active.handle;
}

/** 收起当前手账覆盖层；没有打开时返回 false。 */
export function closeHandbook() {
  const active = activeOverlay();
  if (!active) return false;
  closeActive(active);
  return true;
}

/** 手账覆盖层是否正开着。 */
export function isHandbookOpen() {
  return Boolean(activeOverlay());
}
