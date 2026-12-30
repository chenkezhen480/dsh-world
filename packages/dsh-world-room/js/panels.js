// 新小屋 3D 房间的「床 / 镜子 / 五斗柜」交互接线（第②路）。
//
// 热点脚本点中家具时派发：
//   window.dispatchEvent(new CustomEvent('cottage:action', { detail: { kind } }))
// 本模块只接管下面三个动作，且只在 `window.__newCottage` 就绪后挂一次监听：
//   bed     → window.parent.postMessage({ type: 'dsh-world:open-world-settings' }, '*')
//   mirror  → window.parent.postMessage({ type: 'dsh-world:open-memory' }, '*')
//   dresser → 打开中性的「归档暂不可读」空态提示（不读远端归档，不内置任何月份或条目）
// computer / frame / shelf / phone / weather 归其他路，这里不处理、不拦冒泡、不 preventDefault。
//
// 本模块无外部依赖；非浏览器环境（没有 window）下导入也不会抛错。

const KINDS = ['bed', 'mirror', 'dresser'];
const ACTION_EVENT = 'cottage:action';
const READY_EVENT = 'new-cottage-ready';
const POLL_MS = 120;

const NOTICE_ID = 'archive-quick-unavailable';
const NOTICE_STYLE_ID = 'archive-quick-unavailable-style';
const PARENT_RELIEF_CLASS = 'roomshelf-parent-open';
const PARENT_RELIEF_STYLE_ID = 'archive-notice-parent-relief';
const PARENT_RELIEF_CSS = `
html.roomshelf-parent-open .dw-cottage .dw-cottage-top,
html.roomshelf-parent-open .dw-cottage .dw-cottage-chat { display: none !important; }
html.roomshelf-parent-open .dw-cottage .dw-cottage-frame::before { opacity: 0 !important; }
`;

const NOTICE_CSS = `
#${NOTICE_ID}, #${NOTICE_ID} * { box-sizing: border-box; }
#${NOTICE_ID}[hidden] { display: none !important; }
#${NOTICE_ID} {
  position: fixed; inset: 0; z-index: 90;
  display: flex; align-items: center; justify-content: center;
  padding: clamp(12px, 3vh, 34px) clamp(10px, 3vw, 34px);
  background: radial-gradient(120% 120% at 50% 18%, rgba(72, 49, 33, .52), rgba(26, 18, 13, .80));
  -webkit-backdrop-filter: blur(3px) saturate(.9);
  backdrop-filter: blur(3px) saturate(.9);
  font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Segoe UI", sans-serif;
  color: #3c2a1e;
}
#${NOTICE_ID} .aqn-card {
  position: relative; width: min(440px, 100%);
  padding: 34px 36px 28px; text-align: center;
  background-color: #fbf3e2;
  background-image: radial-gradient(rgba(123, 86, 49, .06) .7px, transparent .8px), linear-gradient(180deg, #fdf6e8, #f6ebd6);
  background-size: 5px 5px, auto;
  border: 1px solid #d8b984; border-radius: 20px;
  box-shadow: 0 30px 80px rgba(22, 14, 9, .55), 0 0 0 6px rgba(255, 244, 222, .08), inset 0 1px 0 rgba(255, 255, 255, .85);
  animation: aqn-rise .22s ease-out both;
}
@keyframes aqn-rise { from { opacity: 0; transform: translateY(10px) scale(.985); } to { opacity: 1; transform: none; } }
#${NOTICE_ID} .aqn-kicker { margin: 0 0 10px; font-size: 11px; font-weight: 700; letter-spacing: .22em; color: #a07a50; }
#${NOTICE_ID} h2 {
  margin: 0 0 10px; font: 700 28px/1.3 "Songti SC", "Noto Serif SC", "STSong", "SimSun", Georgia, serif;
  letter-spacing: .06em; color: #3a2a1c;
}
#${NOTICE_ID} p { margin: 0 auto; max-width: 300px; font-size: 13px; line-height: 1.85; color: #80684f; letter-spacing: .02em; }
#${NOTICE_ID} .aqn-close {
  display: inline-flex; align-items: center; justify-content: center; margin-top: 20px;
  min-height: 38px; padding: 8px 26px; border-radius: 999px; border: 1px solid #d5b27a;
  background: #fff9ec; color: #5d4128; font: 600 13px/1.2 "Microsoft YaHei", "PingFang SC", sans-serif;
  cursor: pointer; transition: background .15s ease, color .15s ease, border-color .15s ease;
}
#${NOTICE_ID} .aqn-close:hover { background: #2d3364; color: #fff8ea; border-color: #2d3364; }
#${NOTICE_ID} .aqn-close:focus-visible { outline: 2px solid #2d3364; outline-offset: 3px; }
@media (prefers-reduced-motion: reduce) { #${NOTICE_ID} .aqn-card { animation: none; } }
`;

const NOTICE_HTML = `
<div class="aqn-card" role="document">
  <p class="aqn-kicker">五斗柜 · 旧纸箱</p>
  <h2 id="aqn-title">归档暂不可读</h2>
  <p>旧纸箱暂时翻不开，过一会儿再来看看。</p>
  <button type="button" class="aqn-close" data-aqn-close>回到小屋</button>
</div>
`;

const state = {
  attached: false,
  polling: false,
  timer: 0,
};

let win = null;
let api = null;
let notice = null;       // { root, close, lastFocus, keydown } while built
let noticeOpen = false;
let parentLink = null;   // { doc, html } of the embedding 小屋 dialog
let parentOwned = false;

function errorText(error) {
  try {
    if (error && typeof error.message === 'string') return error.message;
    return String(error);
  } catch {
    return 'unknown error';
  }
}

function getWindow() {
  try {
    return typeof window !== 'undefined' && window ? window : null;
  } catch {
    return null;
  }
}

/** 暴露 window.__dshPanels = { kinds, attached, bridgeReady, errors }，便于 lead / 测试查看。 */
function installApi(w) {
  let box = null;
  try { box = w.__dshPanels; } catch { /* ignore */ }
  if (!box || typeof box !== 'object') {
    box = {};
    try { w.__dshPanels = box; } catch { /* 被冻结也不影响功能 */ }
  }
  box.kinds = KINDS.slice();
  if (!Array.isArray(box.errors)) box.errors = [];
  if (typeof box.attached !== 'boolean') box.attached = false;
  if (typeof box.bridgeReady !== 'boolean') box.bridgeReady = false;
  if (typeof box.archiveNoticeOpen !== 'boolean') box.archiveNoticeOpen = false;
  return box;
}

function recordError(label, error) {
  const message = label + ': ' + errorText(error);
  try {
    if (api && Array.isArray(api.errors) && api.errors.length < 50) api.errors.push(message);
  } catch { /* ignore */ }
  try {
    if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
      console.warn('[cottage:panels] ' + message);
    }
  } catch { /* ignore */ }
}

function isBridgeReady() {
  try {
    const bridge = win && win.__newCottage;
    if (!bridge) return false;
    if (bridge.ready) return true;
    return typeof bridge.getReady === 'function' && !!bridge.getReady();
  } catch {
    return false;
  }
}

function stopWaiting() {
  if (!state.polling) return;
  state.polling = false;
  try { if (win) win.removeEventListener(READY_EVENT, onReadySignal); } catch { /* ignore */ }
  if (state.timer) {
    try { clearInterval(state.timer); } catch { /* ignore */ }
    state.timer = 0;
  }
}

function checkReady() {
  if (state.attached) { stopWaiting(); return; }
  if (!isBridgeReady()) return;
  stopWaiting();
  attach();
}

function onReadySignal() {
  checkReady();
}

function waitForReady() {
  if (state.polling || state.attached) return;
  state.polling = true;
  try { win.addEventListener(READY_EVENT, onReadySignal); } catch { /* ignore */ }
  // 事件可能已经错过（或别处实现只轮询），两种都兼容。
  state.timer = setInterval(checkReady, POLL_MS);
  // Node 测试环境下不要把进程吊住；浏览器里 setTimeout 返回数字，没有 unref。
  try {
    if (state.timer && typeof state.timer.unref === 'function') state.timer.unref();
  } catch { /* ignore */ }
}

/** 只在就绪后挂一次 `cottage:action`；即使模块被重复求值也不会重复监听。 */
function attach() {
  if (!win || state.attached) return;
  const box = api || installApi(win);
  if (box.attached) { // 另一个模块副本已经挂过了
    state.attached = true;
    box.bridgeReady = true;
    return;
  }
  win.addEventListener(ACTION_EVENT, onCottageAction);
  state.attached = true;
  box.attached = true;
  box.bridgeReady = true;
  stopWaiting();
}

function postToParent(type) {
  try {
    const target = win && win.parent ? win.parent : win;
    if (!target || typeof target.postMessage !== 'function') throw new Error('parent.postMessage 不可用');
    target.postMessage({ type }, '*');
  } catch (error) {
    recordError(type, error);
  }
}

/* ------------------------------------------------------------------ 父页让位
 * The room is embedded in the console's 小屋 dialog; while a full-screen overlay is open here, the parent's
 * floating top panel / chat bar is hidden. Only the class THIS module added is removed on close. */

function connectParent() {
  if (parentLink) return parentLink;
  try {
    if (win.parent === win) return null;
    const frameEl = win.frameElement;
    if (!frameEl || typeof frameEl.closest !== 'function') return null;
    const dialog = frameEl.closest('.dw-cottage');
    if (!dialog || dialog.classList.contains('dw-memory') || !frameEl.closest('.dw-cottage-frame')) return null;
    const pdoc = win.parent.document;
    if (!pdoc || !pdoc.documentElement) return null;
    let style = pdoc.getElementById(PARENT_RELIEF_STYLE_ID);
    if (!style) {
      style = pdoc.createElement('style');
      style.id = PARENT_RELIEF_STYLE_ID;
      style.textContent = PARENT_RELIEF_CSS;
      (pdoc.head || pdoc.documentElement).append(style);
    }
    parentLink = { doc: pdoc, html: pdoc.documentElement };
    return parentLink;
  } catch {
    return null;
  }
}

function setParentRelief(on) {
  try {
    if (on) {
      const link = connectParent();
      if (link) {
        parentOwned = !link.html.classList.contains(PARENT_RELIEF_CLASS);
        link.html.classList.add(PARENT_RELIEF_CLASS);
      }
    } else if (parentLink && parentOwned) {
      parentLink.html.classList.remove(PARENT_RELIEF_CLASS);
      parentOwned = false;
    } else {
      parentOwned = false;
    }
  } catch { /* the parent may already be gone */ }
}

/* ------------------------------------------------------------------ 归档暂不可读（中性空态） */

function onNoticeKeydown(event) {
  if (!noticeOpen) return;
  if (event.key !== 'Escape' && event.key !== 'Esc') return;
  try {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  } catch { /* ignore */ }
  closeArchiveNotice();
}

function buildNotice() {
  if (notice) return notice;
  const doc = win && win.document;
  if (!doc) return null;
  if (!doc.getElementById(NOTICE_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = NOTICE_STYLE_ID;
    style.textContent = NOTICE_CSS;
    (doc.head || doc.documentElement).append(style);
  }
  const stale = doc.getElementById(NOTICE_ID);
  if (stale) stale.remove();
  const root = doc.createElement('div');
  root.id = NOTICE_ID;
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'aqn-title');
  root.innerHTML = NOTICE_HTML;
  (doc.body || doc.documentElement).append(root);
  const close = root.querySelector('[data-aqn-close]');
  if (close) close.addEventListener('click', () => closeArchiveNotice());
  root.addEventListener('click', (event) => { if (event.target === root) closeArchiveNotice(); });
  notice = { root, close };
  return notice;
}

/** Close the other full-room layers before opening this notice, so only one overlay owns the screen. */
function closeOtherLayers() {
  try { win.__dshPhoneBooth?.close?.('switch'); } catch { /* ignore */ }
  try { win.__dshVault?.close?.('switch'); } catch { /* ignore */ }
  try { win.dispatchEvent(new CustomEvent('dsh-handbook:close')); } catch { /* ignore */ }
}

/** 五斗柜：打开中性的「归档暂不可读」空态（幂等；无网络请求、无月份、无归档条目）。 */
function openArchiveNotice() {
  const built = buildNotice();
  if (!built) return;
  if (noticeOpen) {
    try { built.close?.focus({ preventScroll: true }); } catch { /* noop */ }
    return;
  }
  closeOtherLayers();
  noticeOpen = true;
  built.lastFocus = win.document.activeElement || null;
  built.root.hidden = false;
  try { api.archiveNoticeOpen = true; } catch { /* ignore */ }
  setParentRelief(true);
  win.document.addEventListener('keydown', onNoticeKeydown, true);
  try { built.close?.focus({ preventScroll: true }); } catch { /* noop */ }
}

/** 关闭空态提示，并把焦点还给打开前的元素。 */
function closeArchiveNotice() {
  if (!noticeOpen || !notice) return;
  noticeOpen = false;
  try { api.archiveNoticeOpen = false; } catch { /* ignore */ }
  try { win.document.removeEventListener('keydown', onNoticeKeydown, true); } catch { /* ignore */ }
  notice.root.hidden = true;
  setParentRelief(false);
  const previous = notice.lastFocus;
  notice.lastFocus = null;
  if (previous && previous.isConnected && typeof previous.focus === 'function') {
    try { previous.focus({ preventScroll: true }); } catch { /* noop */ }
  }
}

/** 单个事件只认 detail.kind；detail 缺失或格式不对时安静忽略。 */
function onCottageAction(event) {
  try {
    let detail = null;
    try { detail = event && typeof event === 'object' ? event.detail : null; } catch { detail = null; }
    if (!detail || typeof detail !== 'object') return;
    const kind = detail.kind;
    // Any other room action takes the screen: the dresser notice must not stay underneath it.
    if (kind !== 'dresser' && noticeOpen) closeArchiveNotice();
    if (kind === 'bed') {
      postToParent('dsh-world:open-world-settings');
      return;
    }
    if (kind === 'mirror') {
      postToParent('dsh-world:open-memory');
      return;
    }
    if (kind === 'dresser') {
      openArchiveNotice();
      return;
    }
    // 其余 kind（computer / frame / shelf / phone / weather）归别的路，不碰。
  } catch (error) {
    recordError('action', error);
  }
}

function init() {
  try {
    const w = getWindow();
    if (!w || typeof w.addEventListener !== 'function' || typeof w.removeEventListener !== 'function') return;
    win = w;
    api = installApi(w);
    if (api.attached) { // 已有副本挂过监听（同一页面重复 import）
      state.attached = true;
      api.bridgeReady = true;
      return;
    }
    if (isBridgeReady()) {
      attach();
      return;
    }
    waitForReady();
  } catch (error) {
    try {
      if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
        console.warn('[cottage:panels] 初始化失败：' + errorText(error));
      }
    } catch { /* ignore */ }
  }
}

init();
