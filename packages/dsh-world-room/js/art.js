// Shared by the offline texture baker and the room. Rectangles are in pixels from top left.
// Padding is painted all the way to each edge. Sample slightly inside to protect distant mip levels.
export const ATLAS = [1024, 768];
export const SWATCH = Object.freeze({
  whale: [8, 8, 336, 224], blossom: [344, 8, 336, 224], moon: [680, 8, 336, 224],
  oak: [0, 240, 512, 264], plaster: [512, 240, 288, 264], drape: [800, 240, 136, 264], glass: [936, 240, 88, 192],
  dining: [0, 504, 448, 264], living: [448, 504, 320, 264], quilt: [768, 504, 256, 264],
});
export const FLOOR = { left: -4.4, top: 2.5, width: 10, height: 5 };

export function textureFiles() {
  return { interior: './art/interior.webp', floor: './art/floor.webp', meadow: './art/meadow.webp' };
}

// Plain pieces share the print batch and sample the neutral white patch under the mirror.
export function paintUV(position, mat) {
  const n = position.count;
  const uv = new Uint16Array(2 * n);
  const wood = mat === 'wood' || mat === 'wood_dark' || mat === 'wood_light' || mat === 'beam';
  const rect = SWATCH[wood ? 'oak' : mat === 'wall' ? 'plaster' : mat];
  if (!rect) {
    const u = Math.round(980 / ATLAS[0] * 65535), v = Math.round((1 - 468 / ATLAS[1]) * 65535);
    for (let i = 0; i < n; i++) { uv[2 * i] = u; uv[2 * i + 1] = v; }
    return uv;
  }
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; ++i) for (let a = 0; a < 3; a++) {
    const v = position.getComponent(i, a);
    lo[a] = Math.min(lo[a], v);
    hi[a] = Math.max(hi[a], v);
  }
  const span = hi.map((h, a) => Math.max(0.0001, h - lo[a]));
  // Keep grain horizontal on nearly square panels, and lengthwise on beams and legs.
  const axes = [span[0] * 1.08, span[1], span[2]];
  const [u, v] = wood ? [0, 1, 2].sort((a, b) => axes[b] - axes[a])
    : [0, ['wall', 'drape', 'glass', 'whale', 'blossom', 'moon'].includes(mat) ? 2 : 1];
  const [x, y, w, h] = rect, edge = mat === 'moon' ? 4 : 8;
  for (let i = 0; i < n; i++) {
    const s = (position.getComponent(i, u) - lo[u]) / span[u];
    const t = (position.getComponent(i, v) - lo[v]) / span[v];
    uv[2 * i] = Math.round((x + edge + s * (w - 2 * edge)) * 65535 / ATLAS[0]);
    uv[2 * i + 1] = Math.round((1 - (y + h - edge - t * (h - 2 * edge)) / ATLAS[1]) * 65535);
  }
  return uv;
}
