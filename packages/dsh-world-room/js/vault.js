// 新小屋 · 书桌电脑 · 用户资料（vault.js）
//
// 一个独立的通用占位层：书桌上的电脑点开后只显示「保险箱，还没打开」的纸卡，不读凭据、不请求网络、
// 不内置任何用户资料。原来的手账内含保险箱视图已退役，这里把它抽成单独的小模块。
//
// 对外：
//   export function openVault()          打开（幂等；已开则把焦点放回关闭按钮）
//   export function closeVault(reason)   合上（安全幂等；reason 默认 'close'）
//   export function isVaultOpen()
//   export function getVaultState()      { open, lastReason }
//   window.__dshVault = { open, close, isOpen, get state(), get layer() }
//
// 约定：首次打开懒创建 #dsh-vault-layer；点蒙层 / 点「回到小屋」/ Esc 都合上并把焦点还回去；
// 嵌入父页「小屋」dialog 时沿用 roomshelf-parent-open 让父页底部聊天栏暂时让位，关闭后恢复。
// 全部样式与图标内联，无外部图片 / 字体 / 脚本 / 请求。

const LAYER_ID = 'dsh-vault-layer';
const STYLE_ID = 'dsh-vault-style';
const Z_INDEX = 120;
const PARENT_RELIEF_CLASS = 'roomshelf-parent-open';
const PARENT_RELIEF_STYLE_ID = 'dsh-vault-parent-relief';
const PARENT_RELIEF_CSS = `
html.roomshelf-parent-open .dw-cottage .dw-cottage-top,
html.roomshelf-parent-open .dw-cottage .dw-cottage-chat { display: none !important; }
html.roomshelf-parent-open .dw-cottage .dw-cottage-frame::before { opacity: 0 !important; }
`;

const CSS = `
#${LAYER_ID}, #${LAYER_ID} * { box-sizing: border-box; }
#${LAYER_ID}[hidden] { display: none !important; }
#${LAYER_ID} {
  position: fixed; inset: 0; z-index: ${Z_INDEX};
  display: flex; align-items: center; justify-content: center;
  padding: clamp(16px, 4vh, 42px) clamp(12px, 4vw, 42px);
  background:
    radial-gradient(80% 70% at 50% 38%, rgba(255, 238, 226, .20) 0%, rgba(255, 238, 226, 0) 70%),
    rgba(38, 24, 34, .62);
  -webkit-backdrop-filter: blur(9px) saturate(.92);
  backdrop-filter: blur(9px) saturate(.92);
  color: #4b313b;
  font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
  opacity: 0; transition: opacity .2s ease;
}
#${LAYER_ID}.is-lit { opacity: 1; }
#${LAYER_ID} .vault-stage { position: relative; display: flex; align-items: center; justify-content: center; width: 100%; max-width: 100%; }
#${LAYER_ID} .vault-card {
  position: relative; width: min(680px, 100%); padding: 38px 46px 32px; text-align: center;
  border: 1px solid rgba(143, 95, 84, .24); border-radius: 16px;
  background:
    radial-gradient(620px 280px at 50% 0%, rgba(255, 253, 248, .96), transparent 72%),
    linear-gradient(162deg, #fffbf4 0%, #faf1e7 100%);
  box-shadow: 0 30px 56px rgba(36, 18, 24, .38), inset 0 0 0 1px rgba(255, 255, 255, .7);
  overflow: hidden;
}
#${LAYER_ID} .vault-card::before { content: ""; position: absolute; inset: 9px; border-radius: 10px; border: 1px dashed rgba(152, 77, 98, .22); pointer-events: none; }
#${LAYER_ID} .vault-card::after {
  content: ""; position: absolute; left: 50%; top: -10px; width: 96px; height: 21px;
  transform: translateX(-50%) rotate(-1.8deg);
  background: repeating-linear-gradient(90deg, rgba(255, 248, 232, .3) 0 5px, transparent 5px 10px), linear-gradient(90deg, rgba(205, 143, 135, .9), rgba(234, 190, 168, .84));
  box-shadow: 0 3px 5px rgba(80, 45, 39, .16);
  clip-path: polygon(2% 6%, 9% 0, 92% 3%, 100% 10%, 97% 92%, 89% 100%, 7% 96%, 0 86%);
}
#${LAYER_ID} .vault-mark {
  position: relative; z-index: 1; width: 68px; height: 68px; margin: 0 auto 14px;
  display: grid; place-items: center; border-radius: 50%; color: #a04f65;
  border: 1px solid rgba(166, 99, 113, .36); background: rgba(249, 229, 220, .72);
  box-shadow: 0 6px 14px rgba(105, 55, 62, .12), inset 0 0 0 4px rgba(255, 253, 248, .7);
}
#${LAYER_ID} .vault-mark svg { width: 30px; height: 30px; display: block; }
#${LAYER_ID} .vault-kicker { position: relative; z-index: 1; margin: 0 0 8px; font-size: 10px; font-weight: 700; letter-spacing: .22em; color: #a05166; }
#${LAYER_ID} h1 { position: relative; z-index: 1; margin: 0 0 10px; font: 700 32px/1.35 "Songti SC", "Noto Serif SC", "STSong", "SimSun", Georgia, serif; letter-spacing: .06em; color: #3f2934; }
#${LAYER_ID} .vault-lead { position: relative; z-index: 1; margin: 0 auto 16px; max-width: 440px; font-size: 14.5px; line-height: 1.9; color: #6d5a60; letter-spacing: .02em; }
#${LAYER_ID} .vault-stamp { position: relative; z-index: 1; display: inline-block; padding: 5px 16px 4px; border: 1.2px solid rgba(163, 81, 101, .38); border-radius: 999px; font: 600 11.5px/1.6 "Kaiti SC", "STKaiti", "KaiTi", "Songti SC", serif; letter-spacing: .18em; color: #9c4d63; }
#${LAYER_ID} .vault-close {
  position: relative; z-index: 1; display: block; margin: 20px auto 0; padding: 9px 28px 10px;
  border: 1px solid rgba(130, 65, 84, .3); border-radius: 999px;
  background: linear-gradient(145deg, #a4566b, #823e55); color: #fff8ed;
  font: 600 14px/1.4 "Kaiti SC", "STKaiti", "KaiTi", "Songti SC", serif; letter-spacing: .08em;
  box-shadow: 0 8px 18px rgba(97, 45, 57, .22); cursor: pointer;
  transition: filter .18s ease, transform .18s ease;
}
#${LAYER_ID} .vault-close:hover { filter: brightness(1.05); transform: translateY(-1px); }
#${LAYER_ID} .vault-close:focus-visible { outline: 2px solid #e4a53f; outline-offset: 3px; }
@media (max-width: 560px) {
  #${LAYER_ID} .vault-card { padding: 30px 22px 24px; }
  #${LAYER_ID} h1 { font-size: 26px; }
  #${LAYER_ID} .vault-lead { font-size: 13.5px; }
}
@media (prefers-reduced-motion: reduce) {
  #${LAYER_ID}, #${LAYER_ID} .vault-close { transition: none !important; }
  #${LAYER_ID} { opacity: 1; }
}
`;

const LOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="5" y="10" width="14" height="10.2" rx="2.4"/><path d="M8.2 10V7.5a3.8 3.8 0 0 1 7.6 0V10"/><circle cx="12" cy="14.8" r="1.15" fill="currentColor" stroke="none"/><path d="M12 15.7v1.8"/><path d="M3.1 14.8h1.9M19 14.8h1.9"/></svg>';

const LAYER_HTML = `
<div class="vault-stage">
  <section class="vault-card" role="document" aria-labelledby="dsh-vault-title">
    <span class="vault-mark" aria-hidden="true">${LOCK_ICON}</span>
    <p class="vault-kicker">书桌上的电脑 · 用户资料</p>
    <h1 id="dsh-vault-title">保险箱，还没打开</h1>
    <p class="vault-lead">先空着。等做好了，再往里放东西。</p>
    <span class="vault-stamp">尚未启用</span>
    <button class="vault-close" type="button" data-vault-close>回到小屋</button>
  </section>
</div>
`;

const state = { open: false, lastReason: '' };
let layer = null;
let closeBtn = null;
let returnFocus = null;
let bodyLock = null;
let listenersBound = false;
let parentReliefLink = null;
let parentReliefOwned = false;

function warn(label, error) {
  try {
    if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
      console.warn('[cottage:vault] ' + label + ': ' + ((error && error.message) || error));
    }
  } catch { /* ignore */ }
}

function getDoc() {
  try { return typeof document !== 'undefined' ? document : null; } catch { return null; }
}

function ensureStyle(doc) {
  let style = doc.getElementById(STYLE_ID);
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    (doc.head || doc.documentElement).appendChild(style);
  }
  if (style.textContent !== CSS) style.textContent = CSS;
}

function ensureLayer() {
  if (layer && layer.isConnected) return true;
  const doc = getDoc();
  if (!doc || !doc.body) return false;
  ensureStyle(doc);
  const stale = doc.getElementById(LAYER_ID);
  if (stale) stale.remove();
  const root = doc.createElement('div');
  root.id = LAYER_ID;
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'dsh-vault-title');
  root.innerHTML = LAYER_HTML;
  doc.body.appendChild(root);
  layer = root;
  closeBtn = root.querySelector('[data-vault-close]');
  try {
    root.addEventListener('click', (event) => {
      if (event.target === root) closeVault('backdrop');
    });
    closeBtn?.addEventListener('click', () => closeVault('close'));
  } catch (error) { warn('bind', error); }
  return true;
}

/* ------------------------------------------------------------------ focus / scroll / parent relief */

function focusClose() {
  try { closeBtn?.focus({ preventScroll: true }); } catch { /* noop */ }
}

function onKeydown(event) {
  if (!state.open) return;
  try {
    if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      closeVault('escape');
      return;
    }
    if (event.key === 'Tab') {
      // The close button is the only focusable control here: keep focus inside the dialog.
      event.preventDefault();
      focusClose();
    }
  } catch { /* ignore */ }
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const doc = getDoc();
  try { doc.addEventListener('keydown', onKeydown, true); } catch { /* ignore */ }
  try { window.addEventListener('pagehide', () => { if (state.open) closeVault('pagehide'); }); } catch { /* ignore */ }
}

function lockScroll(on) {
  const doc = getDoc();
  if (!doc) return;
  if (on) {
    if (bodyLock) return;
    bodyLock = { html: doc.documentElement.style.overflow, body: doc.body.style.overflow };
    doc.documentElement.style.overflow = 'hidden';
    doc.body.style.overflow = 'hidden';
  } else if (bodyLock) {
    const saved = bodyLock;
    bodyLock = null;
    try { doc.documentElement.style.overflow = saved.html; doc.body.style.overflow = saved.body; } catch { /* gone */ }
  }
}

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
    parentReliefLink = { doc: pdoc, html: pdoc.documentElement };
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
  } catch { /* parent may be gone */ }
}

/* ------------------------------------------------------------------ public API */

/** 打开书桌电脑的「用户资料」占位层。幂等；已开时只把焦点放回关闭按钮。 */
export function openVault() {
  const doc = getDoc();
  if (!doc || !doc.body) return false;
  if (state.open) { focusClose(); return true; }
  if (!ensureLayer()) return false;
  bindListeners();
  state.open = true;
  state.lastReason = '';
  try { returnFocus = doc.activeElement || null; } catch { returnFocus = null; }
  layer.hidden = false;
  try { layer.dataset.state = 'open'; } catch { /* ignore */ }
  lockScroll(true);
  setParentRelief(true);
  focusClose();
  // Paint the opening state, then lift it; reduced-motion users get the final state immediately.
  try {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { layer?.classList.add('is-lit'); } catch { /* noop */ } });
    else layer.classList.add('is-lit');
  } catch { /* noop */ }
  return true;
}

/** 合上占位层（按钮 / 蒙层 / Esc / 外部调用都走这里）。 */
export function closeVault(reason = 'close') {
  if (!state.open) return;
  state.open = false;
  state.lastReason = typeof reason === 'string' ? reason : 'close';
  try { layer?.classList.remove('is-lit'); } catch { /* ignore */ }
  try { if (layer) { layer.hidden = true; layer.dataset.state = 'closed'; } } catch { /* ignore */ }
  lockScroll(false);
  setParentRelief(false);
  const previous = returnFocus;
  returnFocus = null;
  if (previous && previous.isConnected && typeof previous.focus === 'function') {
    try { previous.focus({ preventScroll: true }); } catch { /* noop */ }
  }
}

export function isVaultOpen() {
  return state.open;
}

export function getVaultState() {
  return { open: state.open, lastReason: state.lastReason };
}

try {
  if (typeof window !== 'undefined' && window) {
    window.__dshVault = {
      open: openVault,
      close: closeVault,
      isOpen: isVaultOpen,
      get state() { return getVaultState(); },
      get layer() { return layer; },
    };
    window.addEventListener('pagehide', () => {
      if (!state.open) return;
      try { if (parentReliefLink && parentReliefOwned) parentReliefLink.html.classList.remove(PARENT_RELIEF_CLASS); } catch { /* gone */ }
    });
  }
} catch { /* ignore */ }
