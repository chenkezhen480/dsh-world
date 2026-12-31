// 新 3D 小屋 · 八处热区 hover 手账纸签（新增书桌手机「手机」）。
// Self-contained ES module (side effects only). Creates just #dsh-hot-label + its style.
// Public API for verification: window.__dshHoverLabels = { items, visible, errors, ... }.
//
// z-index note: this runs inside the room iframe. Room header/nav sit at z 2 / auto, while the
// weather panel is z 56 and the archive notice is z 90; the handbook / phone / vault overlays carry
// their own higher z-index. 50 is therefore above the room UI and below every overlay, so a newly
// opened panel can never be covered even before the next overlay poll. The full-screen console lives
// in the parent document and already covers the whole iframe. Panels also actively hide the tag
// through blocked/overlay checks.
(function () {
  'use strict';

  const host = typeof window !== 'undefined' ? window : null;
  const doc = typeof document !== 'undefined' ? document : null;
  if (!host || !doc) return;

  // Idempotent: a previous evaluation already installed the singleton.
  if (host.__dshHoverLabels && host.__dshHoverLabels.version) return;

  const VERSION = '1.0.0';
  const LAYER_ID = 'dsh-hot-label';
  const STYLE_ID = 'dsh-hot-label-style';
  const MAX_WAIT_MS = 60000;
  const WAIT_MS = 120;
  const OVERLAY_POLL_MS = 80;
  const VIEW_PAD = 8;
  const ANCHOR_GAP = 14;
  const FALLBACK_ABOVE = 18;
  const POINTER_GAP = 16;
  const POINTER_MARGIN = 10;

  // 热区名字（界面文案）。
  const LABELS = Object.freeze({
    bed: '世界控制台·设置',
    mirror: '照照镜子·记忆',
    frame: '画册',
    dresser: '归档速查',
    computer: '用户资料',
    shelf: '翻开手账',
    weather: '七日天气',
    phone: '手机',
  });
  const KINDS = Object.keys(LABELS);

  // 手账小纸签：奶粉/纸白底、深玫红字、细玫红边、10px 圆角、小纸影、细胶带 + 小圆点。
  const CSS = `
#${LAYER_ID} {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 50;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  margin: 0;
  padding: 5px 11px 5px 9px;
  border: 1px solid rgba(177, 98, 120, .52);
  border-radius: 10px;
  background: linear-gradient(180deg, #fffdf8 0%, #fff5ec 100%);
  color: #8e3a56;
  font-family: "Kaiti SC", "STKaiti", "KaiTi", "FangSong", "Songti SC", "SimSun", serif;
  font-size: 12.5px;
  font-weight: 600;
  font-style: normal;
  line-height: 1.2;
  letter-spacing: .04em;
  white-space: nowrap;
  text-align: left;
  text-shadow: 0 1px 0 rgba(255, 255, 255, .7);
  box-shadow: 0 5px 12px rgba(91, 44, 57, .2), 0 1px 2px rgba(91, 44, 57, .14), inset 0 1px 0 rgba(255, 255, 255, .92);
  opacity: 0;
  visibility: hidden;
  pointer-events: none !important;
  user-select: none;
  -webkit-user-select: none;
  transform: translate(-50%, -100%);
  transition: opacity .16s ease, visibility 0s linear .16s;
  will-change: left, top, opacity;
}
#${LAYER_ID}::before {
  content: "";
  flex: none;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #c47a8c;
  box-shadow: 0 0 0 1.5px rgba(196, 122, 140, .16);
  pointer-events: none;
}
#${LAYER_ID}::after {
  content: "";
  position: absolute;
  left: 50%;
  top: -4px;
  width: 22px;
  height: 6px;
  border-radius: 1px;
  background: linear-gradient(90deg, rgba(223, 171, 165, .62), rgba(243, 213, 190, .7));
  box-shadow: 0 1px 1px rgba(91, 44, 57, .08);
  transform: translateX(-50%) rotate(-1.5deg);
  pointer-events: none;
}
#${LAYER_ID}.is-on {
  opacity: 1;
  visibility: visible;
  transition: opacity .16s ease, visibility 0s linear 0s;
}
@media (prefers-reduced-motion: reduce) {
  #${LAYER_ID} { transition: none; }
}
`;

  const errors = [];
  const items = KINDS.map((kind) => ({
    kind, text: LABELS[kind], visible: false, x: null, y: null, below: false,
  }));
  const byKind = Object.fromEntries(items.map((item) => [item.kind, item]));

  let layer = null;
  let styleEl = null;
  let resizeObs = null;
  let bodyObs = null;
  let waitTimer = 0;
  let rafId = 0;
  let started = false;
  let running = false;
  let destroyed = false;
  const bootedAt = Date.now();

  let shownKind = null;
  let shownX = null;
  let shownY = null;
  let shownBelow = false;
  let pointer = null;
  let size = { text: '', w: 0, h: 0 };
  let overlayDirty = true;
  let overlayBlocked = false;
  let lastOverlayCheck = -1e9;

  function note(where, error) {
    try {
      if (errors.length >= 24) return;
      const message = error && error.message ? error.message : String(error);
      errors.push(where + ': ' + message);
    } catch { /* never throw from diagnostics */ }
  }

  // Keep the public shape JSON-friendly: items / visible / errors are enumerable; debug handles
  // (layer, style, byKind, ...) are reachable but non-enumerable so they never serialize.
  const api = {
    version: VERSION,
    items,
    errors,
    get visible() { return shownKind !== null; },
  };
  Object.defineProperties(api, {
    byKind: { value: byKind, enumerable: false },
    kind: { get() { return shownKind; }, enumerable: false },
    text: { get() { return shownKind ? LABELS[shownKind] : ''; }, enumerable: false },
    position: {
      get() { return shownKind ? { x: shownX, y: shownY, below: shownBelow } : null; },
      enumerable: false,
    },
    layer: { get() { return layer; }, enumerable: false },
    style: { get() { return styleEl; }, enumerable: false },
    started: { get() { return started; }, enumerable: false },
    refresh: { value: refresh, enumerable: false },
    destroy: { value: destroy, enumerable: false },
  });
  host.__dshHoverLabels = api;

  function refresh() {
    overlayDirty = true;
    lastOverlayCheck = -1e9;
  }

  function labelFor(kind) {
    return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(LABELS, kind) ? LABELS[kind] : '';
  }

  // ---------------------------------------------------------------- readiness / lifecycle
  function readyToStart() {
    try {
      const bridge = host.__newCottage;
      const hotspots = host.__dshHotspots;
      return !!(bridge && bridge.ready && hotspots && hotspots.version && hotspots.byKind);
    } catch (error) {
      note('ready-check', error);
      return false;
    }
  }

  function poke() {
    if (destroyed || started) return;
    if (waitTimer) {
      try { host.clearTimeout(waitTimer); } catch { /* noop */ }
      waitTimer = 0;
    }
    wait();
  }

  function wait() {
    if (destroyed || started) return;
    try {
      if (readyToStart()) {
        try {
          start();
        } catch (error) {
          note('start', error);
          if (Date.now() - bootedAt < MAX_WAIT_MS) waitTimer = host.setTimeout(wait, WAIT_MS);
        }
        return;
      }
      if (Date.now() - bootedAt >= MAX_WAIT_MS) {
        note('timeout', 'window.__newCottage.ready / window.__dshHotspots not ready within 60000ms');
        return;
      }
      waitTimer = host.setTimeout(wait, WAIT_MS);
    } catch (error) {
      note('wait', error);
    }
  }

  function ensureStyle() {
    if (styleEl && styleEl.isConnected) return;
    let el = doc.getElementById(STYLE_ID);
    if (!el) {
      el = doc.createElement('style');
      el.id = STYLE_ID;
      (doc.head || doc.documentElement).appendChild(el);
    }
    if (el.textContent !== CSS) el.textContent = CSS;
    styleEl = el;
  }

  function ensureLayer() {
    if (!layer) {
      let el = doc.getElementById(LAYER_ID);
      if (!el) {
        el = doc.createElement('div');
        el.id = LAYER_ID;
        el.setAttribute('aria-hidden', 'true');
        el.setAttribute('role', 'presentation');
        (doc.body || doc.documentElement).appendChild(el);
      }
      el.classList.remove('is-on');
      el.textContent = '';
      layer = el;
      size = { text: '', w: 0, h: 0 };
    } else if (!layer.isConnected) {
      (doc.body || doc.documentElement).appendChild(layer);
    }
    if (typeof ResizeObserver === 'function' && !resizeObs) {
      try {
        resizeObs = new ResizeObserver(() => { size = { text: '', w: 0, h: 0 }; });
        resizeObs.observe(layer);
      } catch (error) {
        note('resize-observer', error);
        resizeObs = null;
      }
    }
  }

  function start() {
    if (started || destroyed) return;
    ensureStyle();
    ensureLayer();
    started = true;
    running = true;
    overlayDirty = true;
    lastOverlayCheck = -1e9;
    host.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
    doc.addEventListener('toggle', markOverlayDirty, true);
    if (typeof MutationObserver === 'function' && doc.body) {
      try {
        bodyObs = new MutationObserver(markOverlayDirty);
        bodyObs.observe(doc.body, { childList: true });
      } catch (error) {
        note('body-observer', error);
        bodyObs = null;
      }
    }
    rafId = host.requestAnimationFrame(frame);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    running = false;
    if (waitTimer) {
      try { host.clearTimeout(waitTimer); } catch { /* noop */ }
      waitTimer = 0;
    }
    if (rafId) {
      try { host.cancelAnimationFrame(rafId); } catch { /* noop */ }
      rafId = 0;
    }
    try { host.removeEventListener('new-cottage-ready', poke); } catch { /* noop */ }
    try { host.removeEventListener('cottage-integration-ready', poke); } catch { /* noop */ }
    try { host.removeEventListener('pointermove', onPointerMove, true); } catch { /* noop */ }
    try { doc.removeEventListener('toggle', markOverlayDirty, true); } catch { /* noop */ }
    if (resizeObs) {
      try { resizeObs.disconnect(); } catch { /* noop */ }
      resizeObs = null;
    }
    if (bodyObs) {
      try { bodyObs.disconnect(); } catch { /* noop */ }
      bodyObs = null;
    }
    if (layer) {
      try { layer.classList.remove('is-on'); layer.remove(); } catch { /* noop */ }
      layer = null;
    }
    if (styleEl) {
      try { styleEl.remove(); } catch { /* noop */ }
      styleEl = null;
    }
    shownKind = null;
    shownX = null;
    shownY = null;
    pointer = null;
    size = { text: '', w: 0, h: 0 };
    if (host.__dshHoverLabels === api) {
      try { delete host.__dshHoverLabels; } catch { host.__dshHoverLabels = undefined; }
    }
  }

  // ---------------------------------------------------------------- pointer + overlay guards
  function onPointerMove(e) {
    try {
      if (!e || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      pointer = { x: e.clientX, y: e.clientY };
    } catch (error) {
      note('pointermove', error);
    }
  }

  function markOverlayDirty() {
    overlayDirty = true;
  }

  function isShown(el) {
    if (!el || el.hidden) return false;
    try {
      const cs = host.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      if (Number(cs.opacity) < 0.02) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    } catch { return false; }
  }

  // Mirrors hotspots.js's own overlay list + body-child scan so the label can hide immediately,
  // even during the brief gap before api.blocked refreshes. The handbook overlay carries
  // role="dialog" + aria-modal; vault / phone / archive notice have their own ids.
  const KNOWN_OVERLAYS = '#dsh-vault-layer, #dsh-phone-layer, #weather-forecast, details[open], dialog[open], [role="dialog"], [aria-modal="true"], #archive-quick-unavailable, #world-settings, #memory-layer';
  const SKIP_OVERLAY_SCAN = 'header, nav, #orbit, #garden-tools, #home, #fault, .bubble, canvas, script, style, link, #dsh-hotspots, #dsh-hot-label';

  function overlayOpen() {
    try {
      const nodes = doc.querySelectorAll(KNOWN_OVERLAYS);
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i] !== layer && isShown(nodes[i])) return true;
      }
    } catch (error) {
      note('overlay-known', error);
    }
    try {
      const kids = doc.body ? doc.body.children : [];
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i];
        if (!el || el === layer || el === styleEl) continue;
        if (el.matches && el.matches(SKIP_OVERLAY_SCAN)) continue;
        const cs = host.getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
        const z = parseInt(cs.zIndex, 10);
        if (!(z >= 10) || !isShown(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height > 8000) return true;
      }
    } catch (error) {
      note('overlay-scan', error);
    }
    return false;
  }

  function controlsUsable() {
    try {
      const bridge = host.__newCottage;
      return !bridge || !bridge.controls || bridge.controls.enabled !== false;
    } catch { return true; }
  }

  // ---------------------------------------------------------------- anchors + geometry
  function anchorScreen(a) {
    if (!a) return null;
    const s = a.screen;
    if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) return s;
    // Fallback to the live projection only when an anchor has no screen coordinates yet.
    if (a.world && a.world.length === 3) {
      try {
        const bridge = host.__newCottage;
        if (bridge && typeof bridge.project === 'function') {
          const p = bridge.project(a.world);
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
        }
      } catch (error) { note('project-anchor', error); }
    }
    return null;
  }

  function pickAnchor(item, ptr) {
    const list = item && Array.isArray(item.anchors) ? item.anchors : [];
    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a || a.visible === false) continue;
      const s = anchorScreen(a);
      if (!s) continue;
      let score = i;
      if (ptr) {
        const dx = s.x - ptr.x;
        const dy = s.y - ptr.y;
        score = dx * dx + dy * dy;
      }
      if (score < bestScore) {
        bestScore = score;
        best = { s, halfH: a.halfH };
      }
    }
    return best;
  }

  function itemFallback(item) {
    if (!item) return null;
    const s = item.screen;
    if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) return { s, halfH: item.halfH };
    if (item.world && item.world.length === 3) {
      try {
        const bridge = host.__newCottage;
        if (bridge && typeof bridge.project === 'function') {
          const p = bridge.project(item.world);
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { s: p, halfH: item.halfH };
        }
      } catch (error) { note('project-item', error); }
    }
    return null;
  }

  // ---------------------------------------------------------------- measurement + placement
  function measure(text) {
    if (!layer) return size;
    if (layer.textContent !== text) {
      layer.textContent = text;
      size = { text, w: 0, h: 0 };
    }
    if (size.text !== text || !size.w || !size.h) {
      const w = layer.offsetWidth || 0;
      const h = layer.offsetHeight || 0;
      if (w > 0 && h > 0) size = { text, w, h };
    }
    return size;
  }

  function computePlacement(item, text) {
    const vw = host.innerWidth || doc.documentElement.clientWidth || 0;
    const vh = host.innerHeight || doc.documentElement.clientHeight || 0;
    if (!(vw > 0 && vh > 0)) return null;

    const dim = measure(text);
    const w = dim.w || 0;
    const h = dim.h || 0;
    const ptr = pointer;

    let anchor = pickAnchor(item, ptr);
    if (!anchor) anchor = itemFallback(item);

    let x = 0;
    let y = 0;
    let below = false;

    if (anchor) {
      const ax = Number(anchor.s.x);
      const ay = Number(anchor.s.y);
      if (!Number.isFinite(ax) || !Number.isFinite(ay)) anchor = null;
      else {
        const halfH = Math.max(0, Number(anchor.halfH) || 36);
        const aboveY = ay - halfH - ANCHOR_GAP;
        const belowY = ay + halfH + ANCHOR_GAP;
        x = ax;
        if (aboveY - h >= VIEW_PAD) {
          y = aboveY; below = false;
        } else if (belowY + h <= vh - VIEW_PAD) {
          y = belowY; below = true;
        } else if (aboveY - h >= 0) {
          y = aboveY; below = false;
        } else if (belowY + h <= vh) {
          y = belowY; below = true;
        } else {
          // Neither side fits fully; keep it above the object and clamp into the viewport below.
          y = aboveY; below = false;
        }
      }
    }

    if (!anchor) {
      // No anchors/screen: float 18px above the mouse, flipping below when there is no room.
      if (!ptr) return null;
      x = ptr.x;
      y = ptr.y - FALLBACK_ABOVE;
      below = false;
      if (y - h < VIEW_PAD) {
        y = ptr.y + FALLBACK_ABOVE;
        below = true;
      }
    }

    // Horizontal clamp: keep the whole tag 8px inside the viewport (x is the tag's center).
    const minX = VIEW_PAD + w / 2;
    const maxX = vw - VIEW_PAD - w / 2;
    x = maxX >= minX ? Math.min(Math.max(x, minX), maxX) : vw / 2;

    // Vertical clamp: y is the bottom edge when above, the top edge when below.
    if (below) {
      if (y + h > vh - VIEW_PAD) y = vh - VIEW_PAD - h;
      if (y < VIEW_PAD) y = VIEW_PAD;
    } else {
      if (y - h < VIEW_PAD) y = VIEW_PAD + h;
      if (y > vh - VIEW_PAD) y = vh - VIEW_PAD;
    }

    // Avoid covering the mouse (10px margin). The anchor placement already leaves a 14px gap;
    // this only kicks in for odd anchors/tiny viewports, and tries above / below / beside.
    if (ptr && w > 0 && h > 0) {
      const rectAt = (cx, cy, isBelow) => ({
        left: cx - w / 2, top: isBelow ? cy : cy - h, width: w, height: h,
      });
      const overlaps = (r) => (
        ptr.x >= r.left - POINTER_MARGIN && ptr.x <= r.left + r.width + POINTER_MARGIN &&
        ptr.y >= r.top - POINTER_MARGIN && ptr.y <= r.top + r.height + POINTER_MARGIN
      );
      if (overlaps(rectAt(x, y, below))) {
        const abovePtrY = ptr.y - POINTER_GAP;
        if (abovePtrY - h >= VIEW_PAD && !overlaps(rectAt(x, abovePtrY, false))) {
          y = abovePtrY;
          below = false;
        } else {
          const belowPtrY = ptr.y + POINTER_GAP;
          if (belowPtrY + h <= vh - VIEW_PAD && !overlaps(rectAt(x, belowPtrY, true))) {
            y = belowPtrY;
            below = true;
          } else {
            // Last resort: put the tag beside the pointer, vertically centered on it.
            const sideTop = Math.min(Math.max(ptr.y - h / 2, VIEW_PAD), Math.max(VIEW_PAD, vh - VIEW_PAD - h));
            const sideRightX = ptr.x + POINTER_GAP + w / 2;
            const sideLeftX = ptr.x - POINTER_GAP - w / 2;
            if (sideRightX + w / 2 <= vw - VIEW_PAD) {
              x = sideRightX; y = sideTop; below = true;
            } else if (sideLeftX - w / 2 >= VIEW_PAD) {
              x = sideLeftX; y = sideTop; below = true;
            }
          }
        }
      }
    }

    return {
      x: Math.round(x * 2) / 2,
      y: Math.round(y * 2) / 2,
      below,
    };
  }

  // ---------------------------------------------------------------- show / hide / sync
  function syncItems() {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const on = it.kind === shownKind;
      it.visible = on;
      if (on) {
        it.x = shownX;
        it.y = shownY;
        it.below = shownBelow;
      }
    }
  }

  function hide() {
    if (shownKind === null && (!layer || !layer.classList.contains('is-on'))) return;
    shownKind = null;
    shownX = null;
    shownY = null;
    shownBelow = false;
    if (layer) layer.classList.remove('is-on');
    syncItems();
  }

  function sync(now) {
    if (destroyed || !layer) return;
    if (!layer.isConnected) {
      try { (doc.body || doc.documentElement).appendChild(layer); } catch (error) { note('reattach', error); }
    }

    const t = Number.isFinite(now) ? now : ((host.performance && host.performance.now) ? host.performance.now() : Date.now());
    if (overlayDirty || t - lastOverlayCheck >= OVERLAY_POLL_MS) {
      overlayDirty = false;
      lastOverlayCheck = t;
      overlayBlocked = overlayOpen();
    }

    const hotspots = host.__dshHotspots;
    const kind = hotspots && typeof hotspots.hovered === 'string' ? hotspots.hovered : null;
    const text = labelFor(kind);
    const item = kind && hotspots && hotspots.byKind ? hotspots.byKind[kind] : null;

    const ok = !!(
      text && item && hotspots.version &&
      item.visible !== false &&
      hotspots.blocked !== true &&
      !overlayBlocked &&
      controlsUsable()
    );

    if (ok) {
      const pos = computePlacement(item, text);
      if (pos) {
        layer.style.left = pos.x + 'px';
        layer.style.top = pos.y + 'px';
        layer.style.transform = pos.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)';
        if (!layer.classList.contains('is-on')) layer.classList.add('is-on');
        shownKind = kind;
        shownX = pos.x;
        shownY = pos.y;
        shownBelow = pos.below;
        syncItems();
        return;
      }
    }
    hide();
  }

  function frame(now) {
    if (!running || destroyed) return;
    try {
      sync(now);
    } catch (error) {
      note('frame', error);
      try { hide(); } catch { /* noop */ }
    }
    if (running && !destroyed) rafId = host.requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- boot
  try {
    host.addEventListener('new-cottage-ready', poke);
    host.addEventListener('cottage-integration-ready', poke);
    wait();
  } catch (error) {
    note('boot', error);
  }
})();
