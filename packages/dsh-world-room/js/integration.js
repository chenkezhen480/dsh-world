// Entry point for the ported interactions in the new 3D cottage room.
// Each stream is a self-contained ES module; failures are recorded, never thrown into the page.
const errors = [];
window.__dshIntegrationErrors = errors;

function ready() {
  if (window.__newCottage && window.__newCottage.ready) return Promise.resolve(window.__newCottage);
  return new Promise((resolve) => {
    const hit = () => { if (window.__newCottage && window.__newCottage.ready) resolve(window.__newCottage); };
    window.addEventListener('new-cottage-ready', hit, { once: true });
    const timer = setInterval(() => {
      hit();
      if (window.__newCottage && window.__newCottage.ready) clearInterval(timer);
    }, 120);
    setTimeout(() => clearInterval(timer), 60000);
  });
}

async function load(label, path) {
  try {
    const mod = await import(path);
    return mod;
  } catch (error) {
    errors.push({ label, message: String((error && error.message) || error) });
    try { console.warn('[cottage] ' + label + ' 未加载：' + ((error && error.message) || error)); } catch { /* noop */ }
    return null;
  }
}

async function boot() {
  const bridge = await ready();
  // Start the light bridges and heavy modules in parallel; each module waits for the bridge on its own too.
  const jobs = [
    load('chat-bridge', './chat-bridge.js'),
    load('panels', './panels.js'),
    load('album', './album-bridge.js'),
    load('weather', './weather-live.js'),
    load('hotspots', './hotspots.js'),
    load('hotspot-geometry', './hotspot-geometry.js'),
    load('hover-boost', './hover-boost.js'),
    load('hover-labels', './hover-labels.js'),
  ];
  const loaded = await Promise.all(jobs);
  window.__dshIntegration = {
    loaded: loaded.map(Boolean),
    errors,
    bridge,
    whenLoaded: Promise.resolve(loaded),
  };
  // Tell any module that was waiting (event is harmless if already loaded).
  window.dispatchEvent(new CustomEvent('cottage-integration-ready'));
}

boot();
