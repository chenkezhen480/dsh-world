// 新小屋 3D 房间 · 第③路 album：手账 / 画册 / 手机 / 用户资料。
//
// 热点脚本点中物件时派发：
//   window.dispatchEvent(new CustomEvent('cottage:action', { detail: { kind } }))
// 本模块接管 frame / shelf / computer / phone；bed / mirror / dresser（第②路）与 weather（第④路）不碰、不拦。
//
// 启动：integration.js 在 window.__newCottage 就绪后 import 本文件。
// 依赖（同目录、扁平部署）：
//   ./handbook-bridge.js  四本手账真界面（handbook-bridge.js / handbook.js 在 js/，handbook.html 在包根），openHandbook(options?)；
//                         frame → openHandbook({ book: 'gallery' })；shelf → openHandbook()
//   ./phone-shell.js      书桌手机屏幕层（主屏 + 空信箱），openPhone()
//   ./vault.js            书桌电脑的通用「保险箱，还没打开」占位层，openVault()
// 同一时刻只开一层：打开任一入口前先把另外两层合上。
//
// 仍把 window.__dshAlbum 暴露给自检/联调；旧的 window.__shelfUi 手柄不再提供。

import { openHandbook, closeHandbook } from './handbook-bridge.js';
import { openPhone, closePhone, getPhoneState } from './phone-shell.js';
import { openVault, closeVault, isVaultOpen } from './vault.js';

const ACTION_EVENT = 'cottage:action';
const KINDS = ['frame', 'shelf', 'computer', 'phone'];

const state = {
  attached: false,   // window 上的 cottage:action 监听已挂
  headerTimer: 0,
  ui: null,          // 最近一次 openHandbook() 返回的 handle（仅供自检）
};

let win = null;
let doc = null;
let api = null;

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

function recordError(label, error) {
  const message = label + ': ' + errorText(error);
  try {
    if (api && Array.isArray(api.errors) && api.errors.length < 50) api.errors.push(message);
  } catch { /* ignore */ }
  try {
    if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
      console.warn('[cottage:album] ' + message);
    }
  } catch { /* ignore */ }
}

function installApi(w) {
  let box = null;
  try { box = w.__dshAlbum; } catch { /* ignore */ }
  if (!box || typeof box !== 'object') {
    box = {};
    try { w.__dshAlbum = box; } catch { /* 被冻结也不影响功能 */ }
  }
  box.kinds = KINDS.slice();
  if (!Array.isArray(box.errors)) box.errors = [];
  box.actions = {
    frame: () => handleAction('frame'),
    shelf: () => handleAction('shelf'),
    computer: () => handleAction('computer'),
    phone: () => handleAction('phone'),
  };
  box.getUi = () => state.ui;
  return box;
}

/* ------------------------------------------------------------------ header buttons
   Append 「手账」「画册」 to the new room's existing <header>; never touch its #day / details#notes.
   class="paper action" matches the room's own buttons. Only ever appended once (by id). */

function injectHeaderStyle(d) {
  try {
    if (d.getElementById('album-head-style')) return;
    const style = d.createElement('style');
    style.id = 'album-head-style';
    style.textContent = [
      '#album-handbook, #album-gallery { white-space: nowrap; flex: none; }',
      '#album-handbook:hover, #album-gallery:hover { background: #f5e9ce; }',
      '@media (max-width: 620px) {',
      '  #album-handbook, #album-gallery { min-height: 42px; padding: 7px 10px; border-radius: 13px; font-size: 13px; }',
      '}',
      '@media (max-width: 380px) {',
      '  #album-handbook, #album-gallery { min-height: 40px; padding: 7px 8px; }',
      '}',
    ].join('\n');
    (d.head || d.documentElement).append(style);
  } catch { /* style is cosmetic; ignore */ }
}

function makeHeaderButton(d, id, label, title, aria, kind) {
  const btn = d.createElement('button');
  btn.id = id;
  btn.type = 'button';
  btn.className = 'paper action';
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute('aria-label', aria);
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.addEventListener('click', (event) => {
    try { event.preventDefault(); } catch { /* ignore */ }
    void handleAction(kind);
  });
  return btn;
}

function ensureHeaderButtons() {
  const d = doc || (win && win.document);
  if (!d || typeof d.querySelector !== 'function') return false;
  const header = d.querySelector('header');
  if (!header) return false;
  if (!d.getElementById('album-handbook')) {
    header.append(makeHeaderButton(d, 'album-handbook', '手账', '翻开手账 · 日记、画册、笔记与其他', '翻开手账', 'shelf'));
  }
  if (!d.getElementById('album-gallery')) {
    header.append(makeHeaderButton(d, 'album-gallery', '画册', '翻开手账的画册', '打开画册', 'frame'));
  }
  injectHeaderStyle(d);
  return true;
}

function stopHeaderWait() {
  if (state.headerTimer) {
    try { clearInterval(state.headerTimer); } catch { /* ignore */ }
    state.headerTimer = 0;
  }
}

function installHeaderButtons() {
  if (ensureHeaderButtons()) { stopHeaderWait(); return; }
  if (state.headerTimer) return;
  let tries = 0;
  state.headerTimer = setInterval(() => {
    tries += 1;
    if (ensureHeaderButtons() || tries > 300) stopHeaderWait(); // 最多等约 60s，绝不留下永久定时器
  }, 200);
  try { if (state.headerTimer && typeof state.headerTimer.unref === 'function') state.headerTimer.unref(); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ actions */

function phoneOpen() {
  try { return getPhoneState().open === true; } catch { return false; }
}

function closeOtherLayers(except) {
  if (except !== 'phone' && phoneOpen()) { try { closePhone('switch'); } catch (error) { recordError('phone-close', error); } }
  if (except !== 'vault' && isVaultOpen()) { try { closeVault('switch'); } catch (error) { recordError('vault-close', error); } }
  if (except !== 'handbook') { try { closeHandbook(); } catch (error) { recordError('handbook-close', error); } }
}

function handleAction(kind) {
  if (kind !== 'frame' && kind !== 'shelf' && kind !== 'computer' && kind !== 'phone') return;
  try {
    if (kind === 'phone') {
      closeOtherLayers('phone');
      openPhone();
      return;
    }
    if (kind === 'computer') {
      closeOtherLayers('vault');
      openVault();
      return;
    }
    closeOtherLayers('handbook');
    if (kind === 'frame') {
      state.ui = openHandbook({ book: 'gallery' });
    } else {
      state.ui = openHandbook();
    }
  } catch (error) {
    recordError(kind, error);
  }
}

function onCottageAction(event) {
  try {
    let detail = null;
    try { detail = event && typeof event === 'object' ? event.detail : null; } catch { detail = null; }
    let kind = null;
    if (typeof detail === 'string') kind = detail;
    else if (detail && typeof detail === 'object') kind = detail.kind;
    // The contract is detail={kind}; also tolerate an event-level kind for hand-fired test events.
    if (!kind && event && typeof event === 'object') { try { kind = event.kind; } catch { kind = null; } }
    if (kind !== 'frame' && kind !== 'shelf' && kind !== 'computer' && kind !== 'phone') return;
    void handleAction(kind);
  } catch (error) {
    recordError('action', error);
  }
}

function attachActions() {
  if (state.attached) return;
  try {
    win.addEventListener(ACTION_EVENT, onCottageAction);
    state.attached = true;
  } catch { /* ignore */ }
}

function init() {
  try {
    const w = getWindow();
    if (!w || typeof w.addEventListener !== 'function') return;
    win = w;
    doc = w.document || null;
    api = installApi(w);
    attachActions(); // 早挂监听：即使动作在初始化完成前到达也不会丢
    installHeaderButtons();
  } catch (error) {
    try {
      if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
        console.warn('[cottage:album] 初始化失败：' + errorText(error));
      }
    } catch { /* ignore */ }
  }
}

init();
