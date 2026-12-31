// Hover-only surface warmth boost for the seven real-geometry hotspots.
// Touches nothing except each `sheenMat.uniforms.uHoverStrength.value`: no outline edits, no DOM,
// no animation loop. Loaded as an ES module; the browser import executes the bootstrap below.
(function () {
  'use strict';

  const host = typeof window !== 'undefined' ? window : null;
  if (!host) return;

  const VERSION = '2.0.0';
  const WAIT_MS = 120;       // while the geometry API is not ready
  const WATCH_MS = 500;      // after it is ready, only to catch newly added/replaced records
  const MAX_WAIT_MS = 60000;
  const OBJECT_STRENGTH = 0.82;
  const WEATHER_STRENGTH = 0.52;
  const TARGETS = Object.freeze({
    bed: OBJECT_STRENGTH,
    frame: OBJECT_STRENGTH,
    mirror: OBJECT_STRENGTH,
    dresser: OBJECT_STRENGTH,
    computer: OBJECT_STRENGTH,
    shelf: OBJECT_STRENGTH,
    weather: WEATHER_STRENGTH,
  });
  const FALLBACK_STRENGTH = OBJECT_STRENGTH;

  // Public, inspectable record. Reuse it if this module is evaluated twice.
  let record = host.__dshHoverBoost;
  if (!record || typeof record !== 'object') record = {};
  host.__dshHoverBoost = record;
  if (!Array.isArray(record.kinds)) record.kinds = [];
  if (!record.values || typeof record.values !== 'object' || Array.isArray(record.values)) record.values = {};
  if (!Array.isArray(record.errors)) record.errors = [];
  const errors = record.errors;

  function note(where, error) {
    if (errors.length >= 20) return;
    try { errors.push(where + ': ' + String((error && error.message) || error)); }
    catch { errors.push(where + ': unknown error'); }
  }

  // One write per uniform object. Absolute values make repeated passes idempotent even after a
  // module re-evaluation; a fresh record's fresh sheen material gets boosted on a later pass.
  const boosted = new WeakSet();

  function strengthFor(kind) {
    return Object.prototype.hasOwnProperty.call(TARGETS, kind) ? TARGETS[kind] : FALLBACK_STRENGTH;
  }

  // Returns true once the v2.0.0 geometry API is present and has at least one usable item.
  // Missing/malformed individual items are skipped without throwing; later passes retry them.
  function apply() {
    const api = host.__dshHotspotGeometry;
    if (!api || api.version !== VERSION) return false;
    const items = Array.isArray(api.items) ? api.items : [];
    let found = false;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const kind = typeof item.kind === 'string' ? item.kind : '';
      const uniforms = item.sheenMat && item.sheenMat.uniforms;
      const hoverStrength = uniforms && uniforms.uHoverStrength;
      if (!kind || !hoverStrength || typeof hoverStrength !== 'object') continue;
      found = true;
      if (boosted.has(hoverStrength)) continue;
      const value = strengthFor(kind);
      try {
        hoverStrength.value = value;
        boosted.add(hoverStrength);
        record.values[kind] = value;
        if (!record.kinds.includes(kind)) record.kinds.push(kind);
      } catch (error) {
        note('apply-' + kind, error);
      }
    }
    return found;
  }

  const startedAt = Date.now();
  let ready = false;

  function tick() {
    try {
      if (apply()) ready = true;
    } catch (error) {
      note('tick', error);
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed >= MAX_WAIT_MS) {
      if (!ready) note('timeout', 'window.__dshHotspotGeometry v' + VERSION + ' not ready within ' + MAX_WAIT_MS + 'ms');
      return;
    }
    setTimeout(tick, ready ? WATCH_MS : WAIT_MS);
  }

  try {
    tick();
  } catch (error) {
    note('boot', error);
  }
})();
