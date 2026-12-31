// 新 3D 小屋 · 七处物件热区 + 细暖金贴体线 + hover 表面暖光 + 斜向扫光。
// Self-contained ES module: no imports, all CSS injected inline. Loaded for side effects by agents/integration.js.
//
// Public API for verification: window.__dshHotspots = { items, hovered, hitAt, ... }.
// Actions are delivered as window CustomEvent('cottage:action', { detail: { kind } }) with
// kind in bed / mirror / computer / phone / dresser / frame / shelf / weather.
//
// The screen overlay is inserted right after #room with position:static and no z-index/transform, so its
// positioned children take part in the page stacking context (they sit above the canvas and below every
// later-positioned UI card). That is what lets mix-blend-mode:screen actually blend with the canvas.
(function () {
  'use strict';

  if (window.__dshHotspots && window.__dshHotspots.version) return;

  const ROOT_ID = 'dsh-hotspots';
  const STYLE_ID = 'dsh-hotspots-style';
  const AXIS_STEP = 0.3;                       // probe the same +/-0.3 world step the anchors were measured with
  const AXIS_ORIGIN = [0, 0, 0];
  const CLICK_SLOP = 5;                        // pointerdown -> pointerup must stay under 5px
  const errors = [];
  const noteError = (where, error) => {
    if (errors.length >= 16) return;
    try { errors.push(where + ': ' + String((error && error.message) || error)); }
    catch { errors.push(where + ': unknown'); }
  };

  // Anchors are SCENE coordinates, as bridge.project() wants them. The interior anchors came from the
  // screen -> raycaster reverse lookup. The weather anchor was measured in the room's Z-up frame
  // ([7.98, -4.24, 0.58] = x east, y north, z up); the upright scene point is [x, z, -y] = [7.98, 0.58, 4.24].
  // (At the yard view that projects to ~1253.5, 655.9; projecting the Z-up numbers literally lands 135px
  // below the board, where the raycaster does not hit the board face at all.)
  //
  // radius = world half-extents [x, up, depth] of the object; pad = extra screen pixels (CSS px).
  // Half screen size = |project(axis) - project(origin)| per unit * radius, summed over the 3 axes.
  // The camera is orthographic, so that screen vector is the same everywhere in one frame; probing it from
  // the origin gives exactly what per-anchor +/-0.3 probes would, at 13 projections per frame instead of 63.
  const DEFS = [
    { kind: 'bed', shape: 'ellipse', radius: [0.55, 0.30, 0.35], pad: 9, r: '50%', phase: 0.35,
      anchors: [[-0.37, 0.60, -1.74]] },
    { kind: 'frame', shape: 'rect', radius: [0.27, 0.24, 0.06], pad: 5, r: '9px', phase: 1.05,
      anchors: [[3.23, 1.84, -2.14]] },
    { kind: 'mirror', shape: 'ellipse', radius: [0.44, 0.92, 0.10], pad: 10, r: '50%', phase: 2.0,
      anchors: [[1.76, 0.97, -2.10]] },
    { kind: 'dresser', shape: 'round', radius: [0.34, 0.50, 0.12], pad: 7, r: '15px', phase: 2.85,
      anchors: [[0.92, 0.83, -1.75]] },
    // Computer: the real monitor + stand + keyboard box is world x 2.85–3.45, y 0.545–1.074, z -1.949..-1.62.
    // Its full padded hit rect is 10px larger than the device; inside the shelf overlap only the unpadded
    // core stays with the computer, so the rim of the overlap is reserved for clicking the shelf behind it.
    { kind: 'computer', shape: 'rect', hitShape: 'rect', radius: [0.30, 0.30, 0.112], pad: 10, r: '8px', phase: 3.65,
      core: { x: 0.76, top: 0.70, bottom: 0.85 },
      anchors: [[3.15, 0.8095, -1.7845]] },
    // Desk phone: the little phone ALREADY painted in the room art beside the monitor. No extra prop image
    // or DOM layer is added (same principle as the painted monitor + hotspot for the computer). The anchor
    // solves to screen centre ~(1071, 363) and the world extents + 1.2px pad project to ~(1062..1080,
    // 347..379) at 1440x900, matching the painted handset. Inside the old computer/shelf boxes, hitAt
    // gives the phone priority only while the pointer is actually within this small painted-phone rect.
    { kind: 'phone', shape: 'rect', hitShape: 'rect', radius: [0.0607, 0.1405, 0.0], pad: 1.2, r: '6px', phase: 3.1,
      anchors: [[3.530, 0.665, -1.68]] },
    // Shelf: the whole hutch / bookcase body behind the desk, including the wooden frame and upper cubbies:
    // world x 2.55–3.95, y 0.55–1.62, z -2.2..-1.45. A rect hit region (not an inscribed ellipse) is used so
    // the top corners, both wooden side posts and the lower bookshelves are all clickable.
    { kind: 'shelf', shape: 'rect', hitShape: 'rect', radius: [0.70, 0.535, 0.375], pad: 2, r: '8px', phase: 4.4,
      anchors: [[3.25, 1.085, -1.825]] },
    { kind: 'weather', shape: 'round', radius: [0.68, 0.55, 0.20], pad: 8, r: '12px', phase: 5.25,
      anchors: [[7.98, 0.58, 4.24]] },
  ];

  // state shared with the public API
  const items = [];
  let bridge = null, root = null, style = null, canvas = null;
  let hovered = null;
  let blocked = false, overlayDirty = true, lastOverlayCheck = -1e9, eyeMode = false;
  let pointerInside = false, pressing = false, down = null, last = null;
  let raf = 0, started = false, destroyed = false;
  let anyVisible = false, off = true;

  // ---------------------------------------------------------------- CSS
  const CSS = `
#${ROOT_ID} {
  position: static;
  display: block;
  width: 0;
  height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  overflow: visible;
  opacity: 1;
  pointer-events: none;
  transition: opacity .22s ease;
  font: 0/0 system-ui, sans-serif;
  -webkit-user-select: none;
  user-select: none;
}
#${ROOT_ID}.is-off { opacity: 0; }
#${ROOT_ID} .dsh-hot {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  border-radius: var(--r, 50%);
  pointer-events: none !important;
}
#${ROOT_ID} .dsh-hot > span {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none !important;
}
#${ROOT_ID} .dsh-hot__edge {
  border: 1px solid rgba(255, 222, 166, .30);
  box-shadow:
    0 0 0 1px rgba(255, 242, 212, .045),
    0 0 10px rgba(255, 192, 112, .07),
    inset 0 0 0 1px rgba(255, 242, 212, .045),
    inset 0 0 18px rgba(255, 200, 124, .055);
  transition: border-color .24s ease, box-shadow .28s ease;
}
#${ROOT_ID} .dsh-hot.is-hover .dsh-hot__edge {
  border-color: rgba(255, 238, 200, .92);
  box-shadow:
    0 0 0 1px rgba(255, 246, 220, .20),
    0 0 2px rgba(255, 230, 180, .55),
    0 0 18px rgba(255, 184, 94, .32),
    inset 0 0 0 1px rgba(255, 246, 220, .28),
    inset 0 0 24px rgba(255, 199, 123, .22);
}
#${ROOT_ID} .dsh-hot__wash {
  background:
    radial-gradient(62% 58% at 50% 40%, rgba(255, 236, 194, .62) 0%, rgba(255, 214, 150, .37) 36%, rgba(255, 185, 104, .13) 64%, rgba(255, 170, 84, 0) 82%),
    linear-gradient(180deg, rgba(255, 246, 222, .22), rgba(255, 197, 122, .05) 56%, rgba(255, 180, 100, 0));
  mix-blend-mode: screen;
  opacity: 0;
  transition: opacity .26s ease;
}
#${ROOT_ID} .dsh-hot.is-hover .dsh-hot__wash { opacity: .82; }
#${ROOT_ID} .dsh-hot__sweep {
  overflow: hidden;
  mix-blend-mode: screen;
  opacity: .52;
  transition: opacity .3s ease;
}
#${ROOT_ID} .dsh-hot.is-hover .dsh-hot__sweep { opacity: 1; }
#${ROOT_ID} .dsh-hot__sweep::before {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: 38%;
  height: 240%;
  background: linear-gradient(90deg,
    rgba(255, 232, 188, 0) 0%,
    rgba(255, 220, 158, .14) 26%,
    rgba(255, 246, 220, .46) 50%,
    rgba(255, 220, 158, .14) 74%,
    rgba(255, 232, 188, 0) 100%);
  filter: blur(1.2px);
  transform: translate(-50%, -50%) translateX(-260%) rotate(-35deg);
  animation: dsh-hot-sweep 7.2s cubic-bezier(.42, .05, .38, 1) infinite;
  animation-delay: calc(var(--phase, 0) * -1s);
  will-change: transform, opacity;
}
@keyframes dsh-hot-sweep {
  0%, 7% { transform: translate(-50%, -50%) translateX(-260%) rotate(-35deg); opacity: 0; }
  16% { opacity: 1; }
  60% { opacity: .9; }
  78%, 100% { transform: translate(-50%, -50%) translateX(260%) rotate(-35deg); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  #${ROOT_ID}, #${ROOT_ID} .dsh-hot__edge, #${ROOT_ID} .dsh-hot__wash, #${ROOT_ID} .dsh-hot__sweep { transition: none; }
  #${ROOT_ID} .dsh-hot__sweep::before { animation: none; opacity: 0; }
}
`;

  // ---------------------------------------------------------------- tiny helpers
  function injectStyle() {
    const old = document.getElementById(STYLE_ID);
    if (old) old.remove();
    style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function isShown(el) {
    if (!el || el.hidden) return false;
    try {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      if (Number(cs.opacity) < 0.02) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    } catch { return false; }
  }

  // Any open sheet / dialog / full overlay fades the hotspots out and disables hit testing. Known ids cover
  // the ported panels; the body-child scan below catches other high-z fixed overlays the other streams add.
  // The handbook overlay carries role="dialog" + aria-modal; vault / phone / archive notice have their own ids.
  const KNOWN_OVERLAYS = '#dsh-vault-layer, #dsh-phone-layer, #weather-forecast, details[open], dialog[open], [role="dialog"], [aria-modal="true"], #archive-quick-unavailable, #world-settings, #memory-layer';
  function overlayOpen() {
    try {
      for (const el of document.querySelectorAll(KNOWN_OVERLAYS)) if (isShown(el)) return true;
    } catch (error) { noteError('overlay', error); }
    try {
      const skip = 'header, nav, #orbit, #garden-tools, #home, #fault, .bubble, script, style, link, #' + ROOT_ID;
      for (const el of document.body.children) {
        if (el === canvas || el === root || el.matches(skip)) continue;
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
        const z = parseInt(cs.zIndex, 10);
        if (!(z >= 10) || !isShown(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height > 8000) return true;
      }
    } catch (error) { noteError('overlay-scan', error); }
    return false;
  }

  function controlsUsable() {
    try { return !bridge.controls || bridge.controls.enabled !== false; } catch { return true; }
  }
  function indoorsNow() {
    try {
      if (typeof bridge.indoor === 'function') return bridge.indoor() !== false;
      return !document.body.classList.contains('covered');
    } catch { return true; }
  }
  function weatherAvailable() {
    try {
      // The sign now stands at the front-right of the house and is visible in the default full-house
      // cutaway too; do not require the yard focus any more. Visibility is decided per-frame by its
      // real projected position instead (projectAll checks the viewport and depth).
      const wb = bridge.weatherBoard;
      return !!(wb && wb.board && wb.board.visible !== false);
    } catch { return false; }
  }

  // ---------------------------------------------------------------- setup
  function start(b) {
    if (started) return;
    started = true;
    bridge = b;
    canvas = bridge.canvas || document.getElementById('room') || document.querySelector('canvas');
    if (!canvas) throw new Error('no #room canvas');
    injectStyle();

    root = document.createElement('div');
    root.id = ROOT_ID;
    root.setAttribute('aria-hidden', 'true');
    root.dataset.hover = '';

    // The weather board moved to the house front-right; derive its click anchor from the real face mesh
    // instead of a hard-coded point so the in-page board geometry and the hotspot stay together.
    let weatherAnchor = null;
    try {
      const face = b.weatherBoard && b.weatherBoard.face;
      if (face && face.geometry) {
        face.updateWorldMatrix(true, false);
        const geo = face.geometry;
        if (!geo.boundingBox) geo.computeBoundingBox();
        const bb = geo.boundingBox;
        const c = face.position.clone();
        c.set((bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, (bb.min.z + bb.max.z) / 2);
        c.applyMatrix4(face.matrixWorld);
        if ([c.x, c.y, c.z].every(Number.isFinite)) weatherAnchor = [c.x, c.y, c.z];
      }
    } catch (error) { noteError('weather-anchor', error); }

    DEFS.forEach((def, order) => {
      const anchorList = def.kind === 'weather' && weatherAnchor ? [weatherAnchor] : def.anchors;
      const item = {
        kind: def.kind, order, shape: def.shape,
        anchors: [], visible: false, hovered: false,
        world: anchorList[0].slice(),
        screen: { x: 0, y: 0, z: 0 },
        halfW: def.pad, halfH: def.pad,
        rect: { left: 0, top: 0, width: 0, height: 0 },
        radius: def.radius.slice(), pad: def.pad,
        hitShape: def.hitShape || 'ellipse', core: def.core || null,
      };
      anchorList.forEach((world, index) => {
        const el = document.createElement('div');
        el.className = 'dsh-hot';
        el.dataset.kind = def.kind;
        el.dataset.shape = def.shape;
        el.dataset.anchor = String(index);
        el.style.setProperty('--r', def.r);
        // stagger the sweep: one slot per anchor, frame gets a second, slightly later pass
        el.style.setProperty('--phase', String((def.phase + index * 0.75) % 7.2));
        el.style.display = 'none';
        for (const cls of ['dsh-hot__wash', 'dsh-hot__sweep', 'dsh-hot__edge']) {
          const part = document.createElement('span');
          part.className = cls;
          el.appendChild(part);
        }
        root.appendChild(el);
        item.anchors.push({
          world: world.slice(), el, index,
          screen: { x: 0, y: 0, z: 0 }, halfW: 0, halfH: 0, visible: false,
          box: { left: NaN, top: NaN, width: NaN, height: NaN, shown: false },
        });
      });
      // The first anchor drives the convenience fields; every anchor is in .anchors.
      item.screen = item.anchors[0].screen;
      items.push(item);
    });

    // Directly after the canvas, before every UI element: the children paint above the canvas and below
    // the header/nav/bubbles/overlays. Root itself stays static so it introduces no stacking context.
    canvas.insertAdjacentElement('afterend', root);

    const api = {
      version: '1.0.0', root, items,
      kinds: items.map(item => item.kind),
      byKind: Object.fromEntries(items.map(item => [item.kind, item])),
      get bridge() { return bridge; },
      get hovered() { return hovered; },
      get blocked() { return blocked; },
      get active() { return !off; },
      get visible() { return anyVisible; },
      get errors() { return errors.slice(); },
      get style() { return style; },
      hitAt(x, y) {
        try {
          if (destroyed || !started) return null;
          const hold = eyeMode || overlayOpen();
          blocked = hold;
          if (hold) return null;
          return hitAtInternal(Number(x), Number(y));
        } catch (error) { noteError('hitAt', error); return null; }
      },
      trigger(kind) {
        try { if (items.some(item => item.kind === kind)) fire(kind); } catch (error) { noteError('trigger', error); }
      },
      refresh() { overlayDirty = true; lastOverlayCheck = -1e9; },
      destroy,
    };
    window.__dshHotspots = api;

    bindPointer();
    bindObservers();
    updateHover(null);
    sync(performance.now());
    raf = requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- projection
  function projectAll(now) {
    if (!bridge || typeof bridge.project !== 'function') return false;
    let box;
    try { box = canvas.getBoundingClientRect(); } catch { return false; }
    if (!box || box.width < 2 || box.height < 2) return false;
    const W = window.innerWidth || box.width, H = window.innerHeight || box.height;

    // Per-unit screen vectors for the 3 scene axes, from the same +/-0.3 probe at the origin.
    // (Orthographic camera: identical at every anchor in the frame.)
    let c0, cx, cy, cz;
    try {
      c0 = bridge.project(AXIS_ORIGIN);
      cx = bridge.project([AXIS_STEP, 0, 0]);
      cy = bridge.project([0, AXIS_STEP, 0]);
      cz = bridge.project([0, 0, AXIS_STEP]);
    } catch (error) { noteError('project-axes', error); return false; }
    if (![c0, cx, cy, cz].every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
    const ax = { x: [(cx.x - c0.x) / AXIS_STEP, (cx.y - c0.y) / AXIS_STEP], y: [(cy.x - c0.x) / AXIS_STEP, (cy.y - c0.y) / AXIS_STEP], z: [(cz.x - c0.x) / AXIS_STEP, (cz.y - c0.y) / AXIS_STEP] };

    eyeMode = !controlsUsable();
    const indoor = indoorsNow();
    const weatherOk = weatherAvailable();
    let any = false;

    for (const item of items) {
      const [rx, ry, rz] = item.radius;
      const pad = item.pad;
      let itemVisible = false;
      let firstOn = null;
      for (const a of item.anchors) {
        let p;
        try { p = bridge.project(a.world); } catch (error) { noteError('project', error); continue; }
        a.screen.x = p.x; a.screen.y = p.y; a.screen.z = p.z;
        const halfW = Math.abs(ax.x[0]) * rx + Math.abs(ax.y[0]) * ry + Math.abs(ax.z[0]) * rz + pad;
        const halfH = Math.abs(ax.x[1]) * rx + Math.abs(ax.y[1]) * ry + Math.abs(ax.z[1]) * rz + pad;
        a.halfW = Math.max(4, halfW);
        a.halfH = Math.max(4, halfH);

        const inViewport = p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom && p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
        const inDepth = p.z >= -1.001 && p.z <= 1.001;
        const kindOk = item.kind === 'weather' ? weatherOk : (indoor && !eyeMode);
        const on = !eyeMode && kindOk && inDepth && inViewport;
        a.visible = on;
        if (on) {
          itemVisible = true;
          if (!firstOn) firstOn = a;
        }
        // position (top-left) + size; the root is static so these are viewport/client pixels.
        const left = p.x - a.halfW, top = p.y - a.halfH, width = a.halfW * 2, height = a.halfH * 2;
        const b = a.box;
        if (on) {
          if (!b.shown || Math.abs(b.left - left) > 0.04 || Math.abs(b.top - top) > 0.04 || Math.abs(b.width - width) > 0.04 || Math.abs(b.height - height) > 0.04) {
            a.el.style.left = (Math.round(left * 20) / 20) + 'px';
            a.el.style.top = (Math.round(top * 20) / 20) + 'px';
            a.el.style.width = (Math.round(width * 20) / 20) + 'px';
            a.el.style.height = (Math.round(height * 20) / 20) + 'px';
            b.left = left; b.top = top; b.width = width; b.height = height;
          }
          if (!b.shown) { a.el.style.display = ''; b.shown = true; }
        } else if (b.shown) {
          a.el.style.display = 'none'; b.shown = false;
        }
      }
      item.visible = itemVisible;
      if (firstOn) {
        item.screen.x = firstOn.screen.x; item.screen.y = firstOn.screen.y; item.screen.z = firstOn.screen.z;
        item.halfW = firstOn.halfW; item.halfH = firstOn.halfH;
        item.rect.left = firstOn.screen.x - firstOn.halfW;
        item.rect.top = firstOn.screen.y - firstOn.halfH;
        item.rect.width = firstOn.halfW * 2; item.rect.height = firstOn.halfH * 2;
      }
      any = any || itemVisible;
    }
    anyVisible = any;
    return true;
  }

  // Optional future real-geometry picker: when hotspot-geometry.js exposes hitAt(x, y) returning
  // { kind, ... }, prefer it over the screen-space fallback. It is only read here, never required.
  let inGeometryHit = false;
  function geometryHitInternal(x, y) {
    if (inGeometryHit) return null;
    const g = window.__dshHotspotGeometry;
    if (!g || typeof g.hitAt !== 'function') return null;
    let raw;
    try {
      inGeometryHit = true;
      raw = g.hitAt(x, y);
    } catch (error) {
      noteError('geometry-hit', error);
      return null;
    } finally {
      inGeometryHit = false;
    }
    if (!raw) return null;
    const kind = typeof raw === 'string' ? raw : raw.kind;
    const item = kind ? items.find(it => it.kind === kind) : null;
    if (!item || !item.visible) return null;
    const a = item.anchors[0];
    const world = Array.isArray(raw.world) && raw.world.length === 3 ? raw.world.slice() : a.world.slice();
    const screen = raw.screen && Number.isFinite(raw.screen.x) && Number.isFinite(raw.screen.y)
      ? { x: raw.screen.x, y: raw.screen.y, z: Number.isFinite(raw.screen.z) ? raw.screen.z : a.screen.z }
      : { x: a.screen.x, y: a.screen.y, z: a.screen.z };
    const norm = Number.isFinite(raw.normalized) ? raw.normalized : (Number.isFinite(raw.norm) ? raw.norm : 0);
    return {
      kind: item.kind,
      anchor: Number.isInteger(raw.anchor) ? raw.anchor : 0,
      world,
      screen,
      halfW: Number.isFinite(raw.halfW) ? raw.halfW : a.halfW,
      halfH: Number.isFinite(raw.halfH) ? raw.halfH : a.halfH,
      distance: Number.isFinite(raw.distance) ? raw.distance : Math.sqrt((x - screen.x) ** 2 + (y - screen.y) ** 2),
      normalized: norm,
      norm,
      source: 'geometry',
    };
  }

  // Computer core inside the shelf overlap: the monitor / keyboard centre stays computer, while the
  // outer rim of the computer hit rect (and all exposed shelf around it) resolves to shelf.
  function inComputerCore(c, x, y) {
    if (!c.core) return true;
    const cw = c.halfW * c.core.x;
    const top = c.halfH * c.core.top;
    const bottom = c.halfH * c.core.bottom;
    return Math.abs(x - c.screen.x) <= cw + 1e-9
      && y >= c.screen.y - top - 1e-9
      && y <= c.screen.y + bottom + 1e-9;
  }

  function hitAtInternal(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (eyeMode || blocked) return null;

    const geoHit = geometryHitInternal(x, y);
    if (geoHit) return geoHit;

    const hits = [];
    for (const item of items) {
      for (const a of item.anchors) {
        if (!a.visible) continue;
        const dx = (x - a.screen.x) / a.halfW;
        const dy = (y - a.screen.y) / a.halfH;
        const norm = Math.sqrt(dx * dx + dy * dy);
        // Rect hit regions cover the full projected box (shelf corners / side posts); every other item
        // keeps the original inscribed-ellipse test.
        const inside = item.hitShape === 'rect' ? Math.max(Math.abs(dx), Math.abs(dy)) <= 1 : norm <= 1;
        if (!inside) continue;
        hits.push({
          kind: item.kind,
          anchor: a.index,
          world: a.world.slice(),
          screen: { x: a.screen.x, y: a.screen.y, z: a.screen.z },
          halfW: a.halfW,
          halfH: a.halfH,
          distance: Math.sqrt((x - a.screen.x) ** 2 + (y - a.screen.y) ** 2),
          normalized: norm,
          norm,
          core: item.core,
        });
      }
    }
    if (!hits.length) return null;

    // Region split for the one intentionally overlapping pair: the bookshelf body sits behind the
    // computer, so the computer only claims its monitor/keyboard core and the rest of the overlap
    // stays a clickable shelf zone. All other overlaps keep the existing normalized-distance rule.
    let pool = hits;
    const phoneHit = hits.find(c => c.kind === 'phone');
    const shelfHit = hits.find(c => c.kind === 'shelf');
    const computerHit = hits.find(c => c.kind === 'computer');
    if (phoneHit) {
      // The painted phone sits inside the computer/shelf rectangles; it wins only within its own small
      // painted-phone rect (see DEF). Every other point keeps the original computer/shelf split.
      pool = [phoneHit];
    } else if (shelfHit && computerHit) {
      const winner = inComputerCore(computerHit, x, y) ? computerHit : shelfHit;
      pool = hits.filter(c => c !== shelfHit && c !== computerHit);
      pool.push(winner);
    }

    let best = null;
    for (const c of pool) {
      if (!best || c.normalized < best.normalized - 1e-9) best = c;
    }
    if (!best) return null;
    return {
      kind: best.kind,
      anchor: best.anchor,
      world: best.world,
      screen: best.screen,
      halfW: best.halfW,
      halfH: best.halfH,
      distance: best.distance,
      normalized: best.normalized,
      norm: best.norm,
    };
  }

  // ---------------------------------------------------------------- hover + cursor
  function setPointerCursor(on) {
    try {
      if (!canvas) return;
      if (on) {
        if (canvas.style.cursor !== 'pointer') canvas.style.cursor = 'pointer';
      } else if (canvas.style.cursor === 'pointer') {
        canvas.style.cursor = '';
      }
    } catch (error) { noteError('cursor', error); }
  }

  function updateHover(hit) {
    const next = hit ? hit.kind : null;
    if (next === hovered) {
      if (hit) setPointerCursor(true);
      return;
    }
    hovered = next;
    try {
      root.dataset.hover = next || '';
      for (const item of items) {
        const on = item.kind === next;
        if (item.hovered === on) continue;
        item.hovered = on;
        for (const a of item.anchors) a.el.classList.toggle('is-hover', on);
      }
      setPointerCursor(!!next && pointerInside && !pressing && !blocked && !eyeMode);
    } catch (error) { noteError('hover', error); }
  }

  function computeHover() {
    if (blocked || eyeMode || !pointerInside || pressing || !last) return null;
    if (last.pointerType === 'touch' || last.buttons) return null;
    return hitAtInternal(last.x, last.y);
  }

  // ---------------------------------------------------------------- frame loop
  function frame(now) {
    if (destroyed) return;
    try { sync(now); } catch (error) { noteError('frame', error); }
    if (!destroyed) raf = requestAnimationFrame(frame);
  }

  function sync(now) {
    if (destroyed || !root || !root.isConnected) return;
    const t = Number.isFinite(now) ? now : performance.now();
    if (overlayDirty || t - lastOverlayCheck > 140) {
      overlayDirty = false;
      lastOverlayCheck = t;
      let nextBlocked = false;
      try { nextBlocked = overlayOpen(); } catch (error) { noteError('overlay-check', error); }
      blocked = nextBlocked;
    }
    eyeMode = !controlsUsable();
    const projected = projectAll(t);
    if (!projected) {
      anyVisible = false;
    }
    const isOff = blocked || eyeMode || !anyVisible;
    if (isOff !== off) {
      off = isOff;
      root.classList.toggle('is-off', off);
      root.style.pointerEvents = 'none';
    }
    if (blocked || eyeMode) {
      updateHover(null);
      return;
    }
    updateHover(computeHover());
  }

  // ---------------------------------------------------------------- pointer handling
  function onPointerDown(e) {
    try {
      if (destroyed || !e || e.isPrimary === false) return;
      pressing = true;
      pointerInside = true;
      if (e.button === 0 || e.pointerType === 'touch') {
        down = { x: e.clientX, y: e.clientY, pointerId: e.pointerId, button: e.button, t: performance.now() };
      } else {
        down = null;
      }
      updateHover(null);
      // no preventDefault / stopPropagation here: OrbitControls and wheel zoom must keep working
    } catch (error) { noteError('pointerdown', error); }
  }

  function onPointerMove(e) {
    try {
      if (destroyed || !e) return;
      pointerInside = true;
      last = { x: e.clientX, y: e.clientY, buttons: e.buttons || 0, pointerType: e.pointerType || 'mouse' };
      if (pressing || last.buttons || last.pointerType === 'touch') updateHover(null);
      // the rAF loop recomputes the hit for this new position on the next frame
    } catch (error) { noteError('pointermove', error); }
  }

  function onPointerLeave(e) {
    try {
      if (pressing) return;
      pointerInside = false;
      last = null;
      updateHover(null);
    } catch (error) { noteError('pointerleave', error); }
  }

  function onPointerEnter(e) {
    try { pointerInside = true; } catch { /* noop */ }
  }

  function onPointerCancel(e) {
    try {
      pressing = false; down = null;
      pointerInside = false; last = null;
      updateHover(null);
    } catch (error) { noteError('pointercancel', error); }
  }

  /** Let OrbitControls finish the click's down/up bookkeeping even though we stopped the native pointerup. */
  function releaseOrbit(e) {
    let done = false;
    try {
      const c = bridge && bridge.controls;
      const tracked = c && Array.isArray(c._pointers) ? c._pointers.includes(e.pointerId) : true;
      if (tracked && c && typeof c._onPointerUp === 'function') {
        c._onPointerUp(e);
        done = true;
      }
    } catch (error) { noteError('orbit-release', error); }
    if (done) return;
    // Fallback for a future OrbitControls without the bound private handler: a synthetic pointerup on
    // document reaches its document-level listener without passing through the canvas (and watchClicks).
    try {
      if (!window.PointerEvent) return;
      const ev = new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, composed: true,
        pointerId: e.pointerId, pointerType: e.pointerType || 'mouse', isPrimary: e.isPrimary !== false,
        button: e.button, buttons: 0, clientX: e.clientX, clientY: e.clientY,
        screenX: e.screenX, screenY: e.screenY,
        ctrlKey: !!e.ctrlKey, shiftKey: !!e.shiftKey, altKey: !!e.altKey, metaKey: !!e.metaKey,
      });
      document.dispatchEvent(ev);
    } catch (error) { noteError('orbit-release-fallback', error); }
  }

  function weatherConfirmed(x, y) {
    try {
      if (!weatherAvailable()) return false;
      if (typeof bridge.raycastAt !== 'function') return true;
      const hits = bridge.raycastAt(x, y);
      if (!Array.isArray(hits)) return true;
      // bridge.raycastAt returns the board first (and only) when the weathering-sign face is under the ray.
      return hits.length > 0 && hits[0] && hits[0].group === 'weatherBoard';
    } catch (error) { noteError('weather-ray', error); return true; }
  }

  function fire(kind) {
    try {
      // 天气木牌点击只派发 open-panel action；不切镜头、不推近、不 focus 天气牌。
      window.dispatchEvent(new CustomEvent('cottage:action', { detail: { kind } }));
    } catch (error) { noteError('fire', error); }
  }

  function onPointerUp(e) {
    try {
      if (destroyed || !e) return;
      const d = down;
      pressing = false;
      down = null;
      let inside = false;
      try {
        const r = canvas.getBoundingClientRect();
        inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      } catch { inside = false; }
      pointerInside = inside && e.pointerType !== 'touch';
      last = e.pointerType === 'touch' ? null : { x: e.clientX, y: e.clientY, buttons: 0, pointerType: e.pointerType || 'mouse' };

      if (!d) return;                                      // not a click we tracked; let native handlers finish
      if ((e.button !== 0 && e.pointerType !== 'touch') || (d.pointerId !== undefined && e.pointerId !== undefined && e.pointerId !== d.pointerId)) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) >= CLICK_SLOP) return;   // a drag: leave OrbitControls alone

      // Check blocking fresh: a panel may have opened between down and up.
      let hold = false;
      try { eyeMode = !controlsUsable(); hold = eyeMode || overlayOpen(); } catch (error) { noteError('up-overlay', error); }
      blocked = hold;
      if (hold) return;
      const hit = hitAtInternal(e.clientX, e.clientY);
      if (!hit) return;
      if (hit.kind === 'weather' && !weatherConfirmed(e.clientX, e.clientY)) return;

      // We own this click: keep main.js watchClicks from focusing/handling the same pointerup.
      e.preventDefault();
      e.stopImmediatePropagation();

      // Finish the orbit gesture first (releases pointer capture, clears state, dispatches 'end').
      releaseOrbit(e);
      updateHover(null);
      // Then open the action. If a listener opens an overlay, the next frame fades hotspots away.
      fire(hit.kind);
      overlayDirty = true;
      lastOverlayCheck = -1e9;
    } catch (error) { noteError('pointerup', error); }
  }

  function onBlur() {
    pressing = false; down = null; pointerInside = false; last = null;
    try { updateHover(null); } catch { /* noop */ }
  }

  // Safety net for a pointerup/cancel that never reaches the canvas (e.g. capture lost). It only clears
  // transient state; it never suppresses or handles a click. Intercepted clicks stop before reaching window.
  function onWindowPointerEnd(e) {
    if (pressing || down) {
      pressing = false; down = null;
      if (e && e.pointerType === 'touch') { pointerInside = false; last = null; }
    }
  }

  function bindPointer() {
    // Capture on the canvas: target-phase capture listeners run before main.js's bubble-phase watchClicks.
    canvas.addEventListener('pointerdown', onPointerDown, true);
    canvas.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
    canvas.addEventListener('pointerenter', onPointerEnter, true);
    canvas.addEventListener('pointerleave', onPointerLeave, true);
    canvas.addEventListener('pointerup', onPointerUp, true);
    canvas.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('pointerup', onWindowPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onWindowPointerEnd, { passive: true });
    window.addEventListener('blur', onBlur);
  }

  let mutationObserver = null;
  let toggleHandler = null;
  function bindObservers() {
    try {
      mutationObserver = new MutationObserver(() => { overlayDirty = true; });
      mutationObserver.observe(document.body, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'hidden', 'open', 'style', 'aria-hidden', 'data-open', 'data-state'],
      });
    } catch (error) { noteError('mutation', error); }
    try {
      toggleHandler = () => { overlayDirty = true; lastOverlayCheck = -1e9; };
      document.addEventListener('toggle', toggleHandler, true);
      document.addEventListener('visibilitychange', toggleHandler, true);
    } catch (error) { noteError('toggle', error); }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelAnimationFrame(raf);
    try { mutationObserver && mutationObserver.disconnect(); } catch { /* noop */ }
    try { document.removeEventListener('toggle', toggleHandler, true); document.removeEventListener('visibilitychange', toggleHandler, true); } catch { /* noop */ }
    try {
      canvas.removeEventListener('pointerdown', onPointerDown, true);
      canvas.removeEventListener('pointermove', onPointerMove, true);
      canvas.removeEventListener('pointerenter', onPointerEnter, true);
      canvas.removeEventListener('pointerleave', onPointerLeave, true);
      canvas.removeEventListener('pointerup', onPointerUp, true);
      canvas.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
      window.removeEventListener('blur', onBlur);
    } catch { /* noop */ }
    try { if (canvas && canvas.style.cursor === 'pointer') canvas.style.cursor = ''; } catch { /* noop */ }
    try { root && root.remove(); } catch { /* noop */ }
    try { style && style.remove(); } catch { /* noop */ }
    if (window.__dshHotspots === apiRef) delete window.__dshHotspots;
  }

  // filled by makeStart() so destroy() can tell whether window.__dshHotspots is still this instance
  let apiRef = null;

  // ---------------------------------------------------------------- boot
  function makeStart(b) {
    start(b);
    apiRef = window.__dshHotspots;
    return true;
  }

  function boot() {
    const attempt = () => {
      if (destroyed) return true;
      const b = window.__newCottage;
      if (!b || typeof b.project !== 'function' || !b.stage || !b.canvas) return false;
      if (b.ready === false) return false;
      try {
        makeStart(b);
        return true;
      } catch (error) {
        noteError('boot', error);
        try { console.warn('[dsh-hotspots] 未能初始化：' + ((error && error.message) || error)); } catch { /* noop */ }
        return true;                                        // do not retry a half-built layer
      }
    };
    if (attempt()) return;
    let tries = 0;
    let timer = 0;
    const retry = () => {
      if (attempt() || ++tries > 600) {
        clearInterval(timer);
        window.removeEventListener('new-cottage-ready', retry);
      }
    };
    window.addEventListener('new-cottage-ready', retry);
    timer = setInterval(retry, 100);
  }

  try { boot(); } catch (error) { noteError('outer', error); }

  // Expose errors if the API could not be created at all; otherwise they sit on __dshHotspots.errors.
  if (!window.__dshHotspots) {
    try { window.__dshHotspotErrors = errors; } catch { /* noop */ }
  }
})();
