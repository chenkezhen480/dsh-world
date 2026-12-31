// 小屋 · 书桌手机 · 屏幕界面弹出层（phone-shell.js）
//
// 照电脑一页界面的做法：打开直接呈现手机屏幕本身，不画手机机身/外壳/侧键/蝴蝶结/挂坠。
// 这一块只负责弹出层、开合、键盘/焦点与两个屏幕视图之间的切换：
//   · 主屏内容由 ./phone-home.js 的 mountHome(host, { onOpenMail }) 填入 host（#dsh-phone-screen）。
//   · 信箱内容由 ./phone-mail.js 的 mountMail(host, { onBack }) 填入同一个 host。
//   · 不自绘主屏/信箱内容，不引外部图片、字体、脚本，也不发任何网络请求；装饰全是内嵌 CSS + 内联 SVG。
//   · 只有一份 <style id="dsh-phone-shell-style">，全部选择器限定在 #dsh-phone-layer 之下。
//   · 嵌入父页「小屋」dialog 时，沿用宿主既有的 roomshelf-parent-open 让位类：隐藏父页底部
//     「和家里说话」聊天栏与左上控制块，关闭后恢复（展开态由父页既有逻辑记住）；顶层独立打开不受影响。
//
// 对外 API：
//   export function openPhone()            打开（幂等；已开则不动、不重复 mount）
//   export function closePhone(reason)     合上（安全幂等；reason 默认 'close'）
//   export function getPhoneState()        快照 { open, view, mounted, lastReason }
//   window.__dshPhoneBooth = { open, close, get state(), get layer() }
//
// 开合约定：
//   · 首次 open 时懒创建 #dsh-phone-layer 并 append 到 document.body；关闭时 hidden（display:none）。
//   · 点蒙层（手机与关闭按钮之外的任何地方）= 关闭，reason 'backdrop'；点手机内部不关。
//   · Escape 在 window/document 捕获阶段直接关闭（home 或 mail 都一样），reason 'escape'。
//   · Tab / Shift+Tab 在层内可见可聚焦元素之间手动循环；关闭后键盘事件不再被拦截。
//   · 打开时记住 document.activeElement；关闭时若仍 connected 就恢复它。
//   · 打开期间锁 html/body 的 overflow，关闭时还原原值；监听器只在首次打开时绑定一次。
//   · 挂载后聚焦 host 内 [data-phone-autofocus]；没有/不可聚焦则聚焦 [data-phone-close]。
//   · 动效只有开合时一次很短的 opacity / transform 过渡；prefers-reduced-motion: reduce 下关闭。
//     没有 keyframes 常驻动画、没有 setInterval 装饰。

import { mountHome } from './phone-home.js';
import { mountMail } from './phone-mail.js';

const LAYER_ID = 'dsh-phone-layer';
const SCREEN_ID = 'dsh-phone-screen';
const STYLE_ID = 'dsh-phone-shell-style';
const AUTOFOCUS_SEL = '[data-phone-autofocus]';
const Z_INDEX = 120;

// 与书架/归档速查同一套「父页让位」：房间嵌在父页 .dw-cottage iframe 里时，屏幕弹层不能被
// 父页底部「和家里说话」聊天栏/左上控制块压住。沿用既有的 roomshelf-parent-open 类，
// 父页 dsh-world 已经会处理它的聊天展开态记忆与恢复；CSS 隐藏规则见下方。
const PARENT_RELIEF_CLASS = 'roomshelf-parent-open';
const PARENT_RELIEF_STYLE_ID = 'dsh-phone-parent-relief';
const PARENT_RELIEF_CSS = `
html.roomshelf-parent-open .dw-cottage .dw-cottage-top,
html.roomshelf-parent-open .dw-cottage .dw-cottage-chat { display: none !important; }
html.roomshelf-parent-open .dw-cottage .dw-cottage-frame::before { opacity: 0 !important; }
`;

/** 逻辑状态；对外只给快照（getPhoneState / booth.state），外部改不到内部。 */
const state = {
  open: false,
  view: 'home',
  mounted: false,
  lastReason: '',
};

let layer = null;
let screenEl = null;
let closeBtn = null;
let handsetEl = null;
let homeCleanup = null;
let mailCleanup = null;
let returnFocus = null;
let switching = false;
let listenersBound = false;
let bodyLock = null;
let handledEvents = null;
let focusRetryRaf = 0;
let parentReliefLink = null;   // { doc, html, dialog } of the embedding 小屋 dialog
let parentReliefOwned = false; // true when THIS module added roomshelf-parent-open (not another overlay)
/**
 * 记录「这次 click 的目标原本在手机内部」的事件。
 * 必须用捕获阶段记录：点「信」/「回主屏」时视图会在冒泡到层之前被换掉，
 * 等事件冒泡到层时 event.target 已脱离文档，单看 contains() 会把这次点击误判成蒙层点击而关掉手机。
 */
const clicksInsidePhone = new WeakSet();

/* ------------------------------------------------------------------ style */

const SHELL_CSS = `
/* ==========================================================================
   小屋 · 书桌手机 · 弹出层直接呈现手机屏幕界面
   —— 照电脑那一页的做法：不画手机机身/外壳/侧键/蝴蝶结/挂坠，打开就是屏幕本身。
   —— 只注入一次（#dsh-phone-shell-style）；全部规则限定在 #dsh-phone-layer 下。
   ========================================================================== */

#dsh-phone-layer,
#dsh-phone-layer *,
#dsh-phone-layer *::before,
#dsh-phone-layer *::after { box-sizing: border-box; }

#dsh-phone-layer {
  --dsh-ph-ink: #4c2033;
  --dsh-ph-ink-soft: #7d4a5e;
  --dsh-ph-rose: #a93860;
  --dsh-ph-rose-deep: #7d2746;
  --dsh-ph-cream: #fff7f0;
  --dsh-ph-sans: "PingFang SC", "HarmonyOS Sans SC", "MiSans", "Microsoft YaHei", "Noto Sans SC", system-ui, -apple-system, "Segoe UI", sans-serif;
  --dsh-ph-hand: "LXGW WenKai", "Xiaolai SC", "Kaiti SC", "STKaiti", "KaiTi", "楷体", "Noto Serif SC", "Songti SC", "SimSun", serif;
  /* 屏幕是页面本身：竖屏比例，桌面最高 760px；空间不够时按高度收窄，始终保持约 2:1。 */
  --dsh-ph-screen-h: min(760px, calc(100vh - 96px));
  --dsh-ph-screen-w: min(380px, calc(100vw - 32px), calc(var(--dsh-ph-screen-h) * 0.5));
  position: fixed;
  inset: 0;
  z-index: ${Z_INDEX};
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: max(8px, env(safe-area-inset-top, 0px)) 12px max(8px, env(safe-area-inset-bottom, 0px));
  overflow: hidden;
  isolation: isolate;
  color: var(--dsh-ph-ink);
  font-family: var(--dsh-ph-sans);
  font-size: 14px;
  line-height: 1.45;
  text-align: left;
  color-scheme: light;
  -webkit-tap-highlight-color: transparent;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  background-color: rgba(33, 12, 25, .68);
  background-image:
    radial-gradient(82% 62% at 50% 40%, rgba(255, 198, 220, .22) 0%, rgba(255, 198, 220, 0) 64%),
    radial-gradient(70% 52% at 10% 98%, rgba(246, 138, 178, .18) 0%, rgba(246, 138, 178, 0) 72%),
    radial-gradient(58% 48% at 92% 2%, rgba(255, 214, 228, .16) 0%, rgba(255, 214, 228, 0) 70%);
  -webkit-backdrop-filter: blur(10px) saturate(.94);
  backdrop-filter: blur(10px) saturate(.94);
  opacity: 0;
  transition: opacity .2s ease;
}
#dsh-phone-layer.is-lit { opacity: 1; }
#dsh-phone-layer[hidden] { display: none !important; }
#dsh-phone-layer:focus { outline: none; }

@supports (height: 100dvh) {
  #dsh-phone-layer {
    --dsh-ph-screen-h: min(760px, calc(100dvh - 96px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px)));
  }
}

/* 蒙层上的细点纸纹 + 屏幕背后的一团玫粉柔光（纯装饰，不接鼠标） */
#dsh-phone-layer::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background-image:
    radial-gradient(rgba(255, 236, 243, .5) .7px, transparent 1px),
    radial-gradient(rgba(255, 214, 228, .36) .7px, transparent 1px);
  background-size: 28px 28px, 46px 46px;
  background-position: 0 0, 14px 19px;
  opacity: .26;
}
#dsh-phone-layer::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 0;
  width: min(86vw, 860px);
  height: min(86vw, 860px);
  transform: translate(-50%, -50%);
  pointer-events: none;
  background: radial-gradient(circle, rgba(255, 170, 202, .2) 0%, rgba(255, 170, 202, 0) 62%);
}

/* ── 舞台：关闭工具条在屏幕外侧上方；屏幕页面本身居中 ───────────────────── */
#dsh-phone-layer .dsh-phone-stage {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  max-width: 100%;
  max-height: 100%;
}
#dsh-phone-layer .dsh-phone-stage::before {
  content: "";
  position: absolute;
  left: 50%;
  top: 55%;
  z-index: 0;
  width: 150%;
  height: 88%;
  transform: translate(-50%, -50%);
  pointer-events: none;
  background: radial-gradient(closest-side, rgba(255, 132, 180, .36) 0%, rgba(255, 132, 180, .13) 48%, rgba(255, 132, 180, 0) 74%);
  filter: blur(6px);
}

#dsh-phone-layer .dsh-phone-tools {
  position: relative;
  z-index: 5;
  align-self: flex-end;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
}
#dsh-phone-layer .dsh-phone-esc {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: rgba(255, 238, 244, .8);
  font-family: var(--dsh-ph-sans);
  font-size: 10.5px;
  line-height: 1;
  letter-spacing: .08em;
  white-space: nowrap;
  -webkit-user-select: none;
  user-select: none;
  text-shadow: 0 1px 2px rgba(10, 2, 6, .5);
}
#dsh-phone-layer .dsh-phone-esc kbd {
  display: inline-block;
  padding: 3px 6px;
  border: 1px solid rgba(255, 238, 244, .34);
  border-radius: 5px;
  background: rgba(255, 244, 248, .1);
  box-shadow: 0 1px 0 rgba(8, 2, 6, .35);
  font-family: ui-monospace, "SFMono-Regular", "Cascadia Mono", "Consolas", monospace;
  font-size: 10px;
  line-height: 1;
  letter-spacing: .02em;
  color: rgba(255, 243, 247, .92);
}

/* 关闭按钮：奶油纸色胶囊，右上、屏幕外侧，窄屏也完整可见可点 */
#dsh-phone-layer .dsh-phone-close {
  position: relative;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  margin: 0;
  padding: 5px 13px 5px 6px;
  border: 1px solid rgba(163, 53, 88, .36);
  border-radius: 999px;
  background: linear-gradient(180deg, #fffbf7 0%, #fff2ec 55%, #ffe4e6 100%);
  color: #7a2746;
  font-family: var(--dsh-ph-sans);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: .04em;
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-appearance: none;
  appearance: none;
  -webkit-user-select: none;
  user-select: none;
  box-shadow:
    0 10px 22px -10px rgba(8, 2, 6, .8),
    0 2px 6px rgba(8, 2, 6, .28),
    inset 0 1px 0 rgba(255, 255, 255, .95),
    inset 0 -1px 0 rgba(186, 104, 126, .22);
  transition: transform .14s ease, box-shadow .14s ease;
}
#dsh-phone-layer .dsh-phone-close:hover {
  transform: translateY(-1px);
  background: linear-gradient(180deg, #ffffff 0%, #fff6f1 55%, #ffe9ea 100%);
  box-shadow:
    0 14px 26px -10px rgba(8, 2, 6, .82),
    0 2px 6px rgba(8, 2, 6, .26),
    inset 0 1px 0 #fff,
    inset 0 -1px 0 rgba(186, 104, 126, .22);
}
#dsh-phone-layer .dsh-phone-close:active { transform: translateY(0) scale(.975); }
#dsh-phone-layer .dsh-phone-close:focus,
#dsh-phone-layer .dsh-phone-close:focus-visible {
  outline: 2px solid #fff5e9;
  outline-offset: 3px;
}
#dsh-phone-layer .dsh-phone-close__icon {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: radial-gradient(circle at 34% 28%, #fff0f5 0%, #ffc9db 55%, #f59bbe 100%);
  color: #9a2f56;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .75), 0 1px 2px rgba(124, 42, 70, .28);
}
#dsh-phone-layer .dsh-phone-close__icon svg { display: block; width: 14px; height: 14px; }
#dsh-phone-layer .dsh-phone-close__text { display: inline-block; line-height: 1.1; }

/* ── 直接呈现的手机屏幕（页面本体）：没有机身、没有厚壳、没有硬件装饰 ───── */
#dsh-phone-layer .dsh-phone-screen-page {
  position: relative;
  z-index: 1;
  flex: 0 0 auto;
  width: var(--dsh-ph-screen-w);
  height: var(--dsh-ph-screen-h);
  max-width: calc(100vw - 32px);
  margin: 0;
  border-radius: 36px;
  overflow: hidden;
  background: #221627;
  box-shadow:
    0 34px 70px -26px rgba(6, 1, 5, .88),
    0 18px 36px -18px rgba(28, 7, 18, .66),
    0 0 0 1px rgba(255, 231, 239, .30),
    0 0 48px rgba(255, 151, 188, .17);
  opacity: .001;
  transform: translateY(14px) scale(.985);
  transition: transform .24s cubic-bezier(.2, .85, .3, 1), opacity .2s ease;
  isolation: isolate;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}
#dsh-phone-layer.is-lit .dsh-phone-screen-page { opacity: 1; transform: translateY(0) scale(1); }

/* 内屏：home / mail 的 host（尺寸确定；容器查询单位由 home 自己使用） */
#dsh-phone-layer .dsh-phone-screen {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  overflow: hidden;
  overscroll-behavior: contain;
  border-radius: inherit;
  background: #221627;
  color: var(--dsh-ph-ink);
  font-family: var(--dsh-ph-sans);
  font-size: 14px;
  line-height: 1.5;
  text-align: left;
  isolation: isolate;
  container-type: size;
  container-name: dsh-phone-screen;
  scrollbar-width: thin;
  scrollbar-color: rgba(168, 58, 91, .34) transparent;
}

/* 极端兜底：视图挂载抛错时才出现的两行小提示（不写旧占位文案） */
#dsh-phone-layer .dsh-phone-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  width: 100%;
  height: 100%;
  padding: 24px;
  text-align: center;
  color: var(--dsh-ph-ink);
  background: linear-gradient(170deg, #ffe8ef 0%, #fff6f0 100%);
  font-family: var(--dsh-ph-sans);
  font-size: 13px;
}
#dsh-phone-layer .dsh-phone-fallback p { margin: 0; font-weight: 600; letter-spacing: .02em; }
#dsh-phone-layer .dsh-phone-fallback button {
  min-height: 34px;
  margin: 0;
  padding: 7px 16px;
  border: 1px solid rgba(163, 53, 88, .36);
  border-radius: 999px;
  background: linear-gradient(180deg, #fffbf7 0%, #ffe9e6 100%);
  color: #7a2746;
  font-family: var(--dsh-ph-sans);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: .04em;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
}
#dsh-phone-layer .dsh-phone-fallback button:focus,
#dsh-phone-layer .dsh-phone-fallback button:focus-visible {
  outline: 2px solid #a93860;
  outline-offset: 3px;
}

/* 屏幕内的焦点环由 phone-home（金色 box-shadow 环）与 phone-mail（奶油描边环）各自绘制，
   外壳不覆盖它们；外壳只负责自己的关闭按钮与兜底按钮的焦点环。 */

/* ── 动效收口：reduced motion 下全部关掉；没有常驻循环动画 ─────────────── */
@media (prefers-reduced-motion: reduce) {
  #dsh-phone-layer {
    transition: none !important;
    opacity: 1 !important;
  }
  #dsh-phone-layer .dsh-phone-screen-page,
  #dsh-phone-layer .dsh-phone-close,
  #dsh-phone-layer .dsh-phone-fallback button {
    transition: none !important;
  }
  #dsh-phone-layer .dsh-phone-screen-page { transform: none !important; opacity: 1 !important; }
  #dsh-phone-layer .dsh-phone-close:hover,
  #dsh-phone-layer .dsh-phone-close:active { transform: none !important; }
}
`;

/* ------------------------------------------------------------------ markup */

const LAYER_HTML = `
  <div class="dsh-phone-stage">
    <div class="dsh-phone-tools">
      <span class="dsh-phone-esc" aria-hidden="true"><kbd>Esc</kbd></span>
      <button type="button" class="dsh-phone-close" data-phone-close aria-label="合上手机，回到小屋">
        <span class="dsh-phone-close__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true"><path d="M3.4 11.4 12 4l8.6 7.4M5.5 9.8v9.4h13V9.8M9.7 19.2v-5.4h4.6v5.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
        <span class="dsh-phone-close__text">回到小屋</span>
      </button>
    </div>
    <div class="dsh-phone-screen-page">
      <div id="dsh-phone-screen" class="dsh-phone-screen" role="group" aria-label="手机屏幕"></div>
    </div>
  </div>
`;

/* ------------------------------------------------------------------ helpers */

function warn(label, error) {
  try {
    if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
      console.warn('[cottage:phone] ' + label + '：' + ((error && error.message) || error));
    }
  } catch { /* ignore */ }
}

function getDoc() {
  try { return typeof document !== 'undefined' && document ? document : null; } catch { return null; }
}

function normalizeReason(reason, fallback) {
  if (typeof reason === 'string' && reason.trim()) return reason.trim().slice(0, 40);
  return fallback;
}

function injectStyle(doc) {
  if (!doc) return;
  let el = null;
  try { el = doc.getElementById(STYLE_ID); } catch { el = null; }
  if (!el) {
    try {
      el = doc.createElement('style');
      el.id = STYLE_ID;
      el.textContent = SHELL_CSS;
      (doc.head || doc.documentElement).appendChild(el);
    } catch (error) {
      warn('style', error);
    }
    return;
  }
  // 同一 id 的样式已存在（例如模块被重复加载）：以最新内容为准，始终只保留这一份。
  if (el.textContent !== SHELL_CSS) {
    try { el.textContent = SHELL_CSS; } catch { /* ignore */ }
  }
}

function ensureLayer() {
  const doc = getDoc();
  if (!doc) return false;
  if (layer && layer.isConnected) return true;
  const mountPoint = doc.body || doc.documentElement;
  if (!mountPoint) return false;
  injectStyle(doc);

  // 绝不留下两个同 id 的层；若发现残留旧层（极少见的重复加载），先清掉。
  let stale = null;
  try { stale = doc.getElementById(LAYER_ID); } catch { stale = null; }
  if (stale && stale !== layer) {
    try { stale.remove(); } catch { /* ignore */ }
  }

  const el = doc.createElement('div');
  el.id = LAYER_ID;
  el.className = 'dsh-phone-layer';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '书桌上的手机');
  el.setAttribute('tabindex', '-1');
  el.hidden = true;
  el.setAttribute('aria-hidden', 'true');
  el.dataset.phoneView = 'home';
  el.dataset.phoneState = 'closed';
  el.innerHTML = LAYER_HTML;
  mountPoint.appendChild(el);

  layer = el;
  screenEl = el.querySelector('#' + SCREEN_ID);
  closeBtn = el.querySelector('[data-phone-close]');
  handsetEl = el.querySelector('.dsh-phone-screen-page');
  if (!screenEl || !closeBtn) {
    warn('layer', '屏幕或关闭按钮缺失');
    try { el.remove(); } catch { /* ignore */ }
    layer = null;
    screenEl = null;
    closeBtn = null;
    handsetEl = null;
    return false;
  }

  el.addEventListener('click', onLayerClickCapture, true);
  el.addEventListener('click', onLayerClick);
  closeBtn.addEventListener('click', onCloseClick);
  try { el.inert = true; } catch { /* ignore */ }
  return true;
}

/** 把内部 state 同步到 layer 的 hidden / aria / data 属性上。 */
function syncLayerAttrs() {
  if (!layer) return;
  layer.dataset.phoneView = state.view === 'mail' ? 'mail' : 'home';
  layer.dataset.phoneState = state.open ? 'open' : 'closed';
  layer.hidden = !state.open;
  if (state.open) layer.removeAttribute('aria-hidden');
  else layer.setAttribute('aria-hidden', 'true');
  try { layer.inert = !state.open; } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ scroll lock */

function lockScroll() {
  if (bodyLock) return;
  const doc = getDoc();
  if (!doc || !doc.documentElement) return;
  const html = doc.documentElement;
  const body = doc.body || null;
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
  bodyLock = {
    htmlOverflow: html.style.overflow || '',
    htmlOverscroll: html.style.overscrollBehavior || '',
    bodyOverflow: body ? (body.style.overflow || '') : '',
    bodyOverscroll: body ? (body.style.overscrollBehavior || '') : '',
    scrollX: win ? (win.scrollX || 0) : 0,
    scrollY: win ? (win.scrollY || 0) : 0,
  };
  html.style.overflow = 'hidden';
  html.style.overscrollBehavior = 'none';
  if (body) {
    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';
  }
}

function unlockScroll() {
  if (!bodyLock) return;
  const lock = bodyLock;
  bodyLock = null;
  const doc = getDoc();
  if (!doc) return;
  const html = doc.documentElement;
  const body = doc.body || null;
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
  try {
    if (html) {
      html.style.overflow = lock.htmlOverflow;
      html.style.overscrollBehavior = lock.htmlOverscroll;
    }
    if (body) {
      body.style.overflow = lock.bodyOverflow;
      body.style.overscrollBehavior = lock.bodyOverscroll;
    }
    if (win && (Math.abs((win.scrollX || 0) - lock.scrollX) > 1 || Math.abs((win.scrollY || 0) - lock.scrollY) > 1)) {
      win.scrollTo(lock.scrollX, lock.scrollY);
    }
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ focus */

function focusElement(el) {
  if (!el || !el.isConnected) return false;
  try {
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    else return false;
  } catch (error) {
    try { el.focus(); } catch (error2) { return false; }
  }
  const doc = getDoc();
  try { return !!doc && doc.activeElement === el; } catch { return false; }
}

/** 挂载后首选焦点：host 里的 [data-phone-autofocus]；不可用/没有则回 close 按钮。 */
function focusInitial() {
  if (!state.open || !layer) return null;
  let preferred = null;
  try { preferred = screenEl ? screenEl.querySelector(AUTOFOCUS_SEL) : null; } catch { preferred = null; }
  if (preferred && focusElement(preferred)) return preferred;
  if (closeBtn && focusElement(closeBtn)) return closeBtn;
  if (focusElement(layer)) return layer;
  return null;
}

function scheduleFocusRetry() {
  cancelFocusRetry();
  let win = null;
  try { win = typeof window !== 'undefined' ? window : null; } catch { win = null; }
  if (!win || typeof win.requestAnimationFrame !== 'function') return;
  try {
    focusRetryRaf = win.requestAnimationFrame(() => {
      focusRetryRaf = 0;
      if (!state.open || !layer) return;
      const doc = getDoc();
      const active = doc ? doc.activeElement : null;
      if (active && active !== doc.body && active !== doc.documentElement && layer.contains(active)) return;
      focusInitial();
    });
  } catch { focusRetryRaf = 0; }
}

function cancelFocusRetry() {
  if (!focusRetryRaf) return;
  try {
    const win = typeof window !== 'undefined' ? window : null;
    if (win && typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(focusRetryRaf);
  } catch { /* ignore */ }
  focusRetryRaf = 0;
}

function restoreFocus() {
  const target = returnFocus;
  returnFocus = null;
  if (!target) return;
  try {
    if (target.isConnected && typeof target.focus === 'function') target.focus({ preventScroll: true });
  } catch (error) {
    try {
      if (target.isConnected && typeof target.focus === 'function') target.focus();
    } catch { /* ignore */ }
  }
}

function getFocusables() {
  if (!layer || layer.hidden) return [];
  const selector = 'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"], audio[controls], video[controls]';
  let nodes;
  try { nodes = layer.querySelectorAll(selector); } catch { return []; }
  const out = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    try {
      if (!el || el === layer) continue;
      if (el.hidden) continue;
      if (el.tabIndex < 0) continue;
      if (el.matches && el.matches(':disabled')) continue;
      if (el.closest && el.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
      const win = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== 'undefined' ? window : null);
      if (!win) continue;
      const cs = win.getComputedStyle(el);
      if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') continue;
      if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) continue;
      out.push(el);
    } catch { /* 单个节点异常不影响其余 */ }
  }
  return out;
}

/* ------------------------------------------------------------------ keyboard */

function alreadyHandled(event) {
  if (!handledEvents) handledEvents = new WeakSet();
  try {
    if (handledEvents.has(event)) return true;
    handledEvents.add(event);
    return false;
  } catch { return false; }
}

function stopEvent(event) {
  try { event.preventDefault(); } catch { /* ignore */ }
  try { event.stopPropagation(); } catch { /* ignore */ }
  try { event.stopImmediatePropagation(); } catch { /* ignore */ }
}

function onKeydown(event) {
  if (!state.open || !event || !layer) return;
  const key = event.key;
  const isEscape = key === 'Escape' || key === 'Esc';
  const isTab = key === 'Tab';
  if (!isEscape && !isTab) return;
  if (alreadyHandled(event)) return;

  if (isEscape) {
    // 不论当前是主屏还是信箱，Esc 都直接合上、回到小屋；不让房间/其他层再收到这个 Esc。
    stopEvent(event);
    closePhone('escape');
    return;
  }

  // 带系统修饰键的 Tab（Ctrl+Tab / Alt+Tab 等）留给浏览器，不抢。
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  // Tab / Shift+Tab：所有可聚焦元素都在层内按 DOM 顺序循环，焦点永不出层。
  stopEvent(event);
  const list = getFocusables();
  if (!list.length) {
    if (layer) {
      try { layer.focus({ preventScroll: true }); } catch { try { layer.focus(); } catch { /* ignore */ } }
    }
    return;
  }
  const doc = getDoc();
  const current = doc ? doc.activeElement : null;
  const index = list.indexOf(current);
  let next = null;
  if (event.shiftKey) next = index <= 0 ? list[list.length - 1] : list[index - 1];
  else next = index < 0 || index >= list.length - 1 ? list[0] : list[index + 1];
  try { next.focus(); } catch { /* ignore */ }
}

/** 焦点被脚本/其它层挪出弹层时拉回来（打开期间生效；关闭流程先置 state.open=false 再还原焦点）。 */
function onFocusIn(event) {
  if (!state.open || !layer || switching) return;
  const target = event && event.target;
  if (target && layer.contains(target)) return;
  focusInitial();
}

function bindListeners() {
  if (listenersBound) return;
  const doc = getDoc();
  if (!doc) return;
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
  if (!win) return;
  listenersBound = true;
  if (!handledEvents) handledEvents = new WeakSet();
  // window + document 都挂捕获：无论事件派发在 window、document 还是当前焦点元素上都能先拦到。
  win.addEventListener('keydown', onKeydown, true);
  doc.addEventListener('keydown', onKeydown, true);
  doc.addEventListener('focusin', onFocusIn, true);
}

/* ------------------------------------------------------------------ clicks */

function onLayerClickCapture(event) {
  // 捕获阶段先记下「点击从手机内部出发」：后续视图切换可能把 target 从 DOM 里换掉。
  try {
    const target = event && event.target;
    if (target && handsetEl && handsetEl.contains && handsetEl.contains(target)) clicksInsidePhone.add(event);
  } catch { /* ignore */ }
}

function onCloseClick(event) {
  try { if (event && typeof event.stopPropagation === 'function') event.stopPropagation(); } catch { /* ignore */ }
  closePhone('close');
}

function onLayerClick(event) {
  if (!state.open || !event) return;
  const target = event.target;
  let insidePhone = false;
  try { insidePhone = clicksInsidePhone.has(event); } catch { insidePhone = false; }
  // 兜底：没有经过捕获（例如直接对层派发 click）时，仍按当前 DOM 判断。
  if (!insidePhone && target && handsetEl && handsetEl.contains && handsetEl.contains(target)) insidePhone = true;
  if (target) {
    const inClose = !!(closeBtn && (target === closeBtn || (closeBtn.contains && closeBtn.contains(target))));
    if (inClose) { closePhone('close'); return; }
    if (target.closest && target.closest('[data-phone-retry]')) { retryCurrentView(); return; }
  }
  // 屏幕页面内部（界面本身）不触发关闭——哪怕点完以后视图已经把 target 换掉了。
  if (insidePhone) return;
  // 其余都是蒙层背景：关掉回小屋。
  closePhone('backdrop');
}

/* ---------------------------------------------------------- parent chat relief
 * Same-origin parent 小屋 dialog: while the direct phone screen is open, hide the parent's bottom
 * chat bar + small top control block with the SAME class/CSS that the other full-screen room overlays use.
 * The existing dsh-world parent knows roomshelf-parent-open: it remembers a chat that was expanded
 * before the click and restores it once the class is removed. No host-client change is needed and
 * top-level room pages (window.parent === window) are left untouched.
 */
function connectParentRelief() {
  if (parentReliefLink) return parentReliefLink;
  try {
    if (typeof window === 'undefined' || window.parent === window) return null; // opened on its own
    const frameEl = window.frameElement;
    if (!frameEl || typeof frameEl.closest !== 'function') return null;
    // Only the top「小屋」dialog embeds the room as .dw-cottage-scene; the console's 3:2 tab has no chat.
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
    return null; // cross-origin / detached / no parent: leave parent untouched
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
    window.addEventListener('pageshow', function () { if (state.open) setParentRelief(true); }); // bfcache restore
  }
} catch { /* ignore */ }

/* ------------------------------------------------------------------ views */

function clearHost() {
  if (!screenEl) return;
  try {
    if (typeof screenEl.replaceChildren === 'function') screenEl.replaceChildren();
    else screenEl.textContent = '';
  } catch (error) {
    try { screenEl.textContent = ''; } catch { /* ignore */ }
  }
}

function safeCleanup(fn, label) {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch (error) {
    warn('cleanup:' + label, error);
  }
}

/** 收掉当前视图：先安全调 cleanup（可为 undefined），再清空 host 里可能残留的节点。 */
function disposeCurrentView() {
  const view = state.view === 'mail' ? 'mail' : 'home';
  let cleanup = null;
  if (view === 'mail') { cleanup = mailCleanup; mailCleanup = null; }
  else { cleanup = homeCleanup; homeCleanup = null; }
  safeCleanup(cleanup, view);
  clearHost();
  state.mounted = false;
}

function showFallback(view) {
  if (!screenEl) return;
  clearHost();
  try {
    const doc = screenEl.ownerDocument || getDoc();
    if (!doc) return;
    const box = doc.createElement('div');
    box.className = 'dsh-phone-fallback';
    const text = doc.createElement('p');
    text.textContent = view === 'mail' ? '信箱没有打开' : '主屏没有亮起来';
    const retry = doc.createElement('button');
    retry.type = 'button';
    retry.setAttribute('data-phone-retry', '');
    retry.textContent = '再试一次';
    box.appendChild(text);
    box.appendChild(retry);
    screenEl.appendChild(box);
  } catch (error) {
    warn('fallback', error);
  }
}

/** 按 state.view 挂载当前视图（host 会先被清空），并聚焦首选元素。 */
function mountCurrentView() {
  if (!state.open || !screenEl) return;
  const view = state.view === 'mail' ? 'mail' : 'home';
  clearHost();
  state.mounted = false;
  let cleanup = null;
  let failed = false;
  try {
    cleanup = view === 'mail'
      ? mountMail(screenEl, { onBack: handleBack })
      : mountHome(screenEl, { onOpenMail: handleOpenMail });
  } catch (error) {
    failed = true;
    warn('mount:' + view, error);
  }
  // 约定：mount 返回 cleanup 函数，也可能为 undefined —— 只接函数，清理时安全调用。
  if (view === 'mail') {
    mailCleanup = typeof cleanup === 'function' ? cleanup : null;
    homeCleanup = null;
  } else {
    homeCleanup = typeof cleanup === 'function' ? cleanup : null;
    mailCleanup = null;
  }
  state.mounted = !failed;
  syncLayerAttrs();
  if (failed) {
    showFallback(view);
    if (closeBtn) focusElement(closeBtn);
    else focusElement(layer);
  } else {
    focusInitial();
  }
  scheduleFocusRetry();
}

/** 主屏里的「信」被点开：清掉 home cleanup → 清 host → mountMail → 聚焦信箱首选焦点。 */
function handleOpenMail() {
  if (!state.open || switching) return;
  if (state.view === 'mail') return;
  switching = true;
  try {
    disposeCurrentView(); // 清掉 home 的 cleanup + host 内容
    state.view = 'mail';
    state.mounted = false;
    syncLayerAttrs();
    mountCurrentView();
  } finally {
    switching = false;
  }
}

/** 信箱里的「回主屏」被点：清掉 mail cleanup → 清 host → 重新 mountHome → 聚焦主屏首选焦点。 */
function handleBack() {
  if (!state.open || switching) return;
  if (state.view === 'home') return;
  switching = true;
  try {
    disposeCurrentView(); // 清掉 mail 的 cleanup + host 内容
    state.view = 'home';
    state.mounted = false;
    syncLayerAttrs();
    mountCurrentView();
  } finally {
    switching = false;
  }
}

function retryCurrentView() {
  if (!state.open || switching) return;
  switching = true;
  try {
    clearHost();
    mountCurrentView();
  } finally {
    switching = false;
  }
}

/* ------------------------------------------------------------------ public API */

/**
 * 打开书桌上的手机。幂等：已经开着时什么都不做（不会重复 mount / 重复绑监听）。
 * @returns {{open:boolean, view:'home'|'mail', mounted:boolean, lastReason:string}}
 */
export function openPhone() {
  const doc = getDoc();
  if (!doc || state.open) return getPhoneState();
  if (!ensureLayer()) return getPhoneState();

  // 记住打开前的焦点（打开期间焦点都在层里；关闭时若它还连着就还回去）。
  try { returnFocus = doc.activeElement || null; } catch { returnFocus = null; }

  bindListeners();
  lockScroll();

  state.open = true;
  state.view = 'home';
  state.mounted = false;
  state.lastReason = 'open';
  syncLayerAttrs();
  setParentRelief(true); // hide parent 小屋 chat bar / top controls while the phone screen is open

  // 进场：hidden 去掉后强制一帧从起始态过渡到 is-lit（只有 opacity / transform；reduced-motion 下没有过渡）。
  if (layer) {
    layer.classList.remove('is-lit');
    try { void layer.offsetWidth; } catch { /* ignore */ }
    layer.classList.add('is-lit');
  }

  clearHost();
  mountCurrentView();
  return getPhoneState();
}

/**
 * 合上手机（默认 reason='close'）。安全幂等：没开时也安全，不重复 cleanup、不重复还原焦点。
 * @param {string} [reason] 'close' | 'escape' | 'backdrop' | 其他调用方自定义
 */
export function closePhone(reason = 'close') {
  const normalized = normalizeReason(reason, 'close');
  if (state.open) {
    // 先把逻辑状态置为关闭：cleanup / 还原焦点过程中触发的 focusin 不再被弹层拦。
    state.open = false;
    state.mounted = false;
    state.lastReason = normalized;

    disposeCurrentView(); // 安全清理当前视图（home 或 mail）并清 host
    homeCleanup = null;
    mailCleanup = null;
    state.view = 'home'; // 复位：下次打开总是从主屏开始

    cancelFocusRetry();
    syncLayerAttrs(); // hidden=true + aria-hidden + inert + data-phone-state=closed + view=home
    if (layer) layer.classList.remove('is-lit');
    setParentRelief(false); // restore parent 小屋 chat bar / top controls (chat expanded state is preserved by host)
    unlockScroll();
    restoreFocus();
  } else {
    // 未打开：仍兜底把可能失同步的层藏好、滚动锁释放掉；不碰焦点、不重复还原。
    cancelFocusRetry();
    if (layer && (!layer.hidden || layer.classList.contains('is-lit'))) {
      layer.classList.remove('is-lit');
      syncLayerAttrs();
    }
    setParentRelief(false);
    unlockScroll();
  }
  return getPhoneState();
}

/**
 * 当前状态的只读快照：{ open, view, mounted, lastReason }。
 * 视图切换/开合后立即可读；外部修改返回值不会影响内部。
 */
export function getPhoneState() {
  return {
    open: state.open === true,
    view: state.view === 'mail' ? 'mail' : 'home',
    mounted: state.mounted === true,
    lastReason: state.lastReason || '',
  };
}

/* ------------------------------------------------------------------ global handle */

try {
  if (typeof window !== 'undefined' && window) {
    window.__dshPhoneBooth = {
      open: openPhone,
      close: closePhone,
      get state() { return getPhoneState(); },
      get layer() { return layer; },
    };
  }
} catch { /* ignore */ }
