// Rain over the land round the view: short streaks falling past wherever you or she are looking, never inside the house.
import * as THREE from "cottage/vendor/three/build/three.module.js";
import { inkless } from "cottage/js/stage.js";

const DROPS = 1400;
const FALL = 9;                   // units a second
const STREAK = [0.05, 0.03, 0.38];  // a drop's length, leaning a little with the wind
const TOP = 7, BOTTOM = -1.5;
/** However far the view reaches, rain is only drawn this close to its middle. */
const NEAR = 16;

/** Keep both ends of a streak below the cutaway, including the narrow strip in front of
 * the threshold. Side and front slopes use the shallowest elevation and widest orbit.
 * Behind the back wall the normal depth test handles the occlusion. */
export function rainCeiling(x, y) {
  if (y > 2.4) return Infinity;
  const front = -2.44 - y, side = Math.max(x - 5.54, -4.34 - x);
  return Math.max(front * 0.44, side * 0.96) - 0.36 - STREAK[2] - 0.06;
}

/** Whether (x, y) is inside the polygon. */
export function inside([x, y], polygon) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/**
 * createRain(parent, house, ceiling) owns the falling drops; `house` is the floor's outline, kept dry, and
 * `ceiling(x, y)` how high a drop may start there (your view: low in front of the house, or the rain between you and
 * the room looks as if it fell inside). `set(on)` starts or stops it, `step(seconds, view)` moves the drops along
 * and keeps them round the view ({ x, y, reach }); `falling` says whether it needs another frame.
 */
export function createRain(parent, house, ceiling = () => Infinity) {
  const position = new Float32Array(DROPS * 6), drops = new Float32Array(DROPS * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: '#C6E1FF', transparent: true, opacity: 0.43, depthWrite: false }));
  lines.frustumCulled = false;
  lines.visible = false;
  lines.userData.surface = inkless();
  parent.add(lines);
  let on = false, middle = [0, 0], radius = NEAR;

  /** A new drop somewhere round the middle where rain may fall; height anywhere for a first fill, else at its top. */
  function spawn(i, anywhere) {
    let x, y, top;
    do {
      x = middle[0] + (Math.random() * 2 - 1) * radius; y = middle[1] + (Math.random() * 2 - 1) * radius;
      top = Math.min(TOP, ceiling(x, y));
    } while (top < BOTTOM + 1 || inside([x, y], house));
    drops.set([x, y, anywhere ? BOTTOM + Math.random() * (top - BOTTOM) : top], i * 3);
  }
  function fill() { for (let i = 0; i < DROPS; i++) spawn(i, true); }

  return {
    set(next) {
      if (next === on) return;
      on = next;
      lines.visible = on;
      if (on) fill();
    },
    step(seconds, view) {
      if (!on) return;
      const far = Math.hypot(view.x - middle[0], view.y - middle[1]) > radius / 2;
      middle = [view.x, view.y]; radius = Math.min(NEAR, view.reach);
      if (far) fill();                                // the view jumped: rain round it at once, not drop by drop
      for (let i = 0; i < DROPS; i++) {
        const k = i * 3;
        drops[k + 2] -= FALL * Math.min(seconds, 0.1);
        if (drops[k + 2] < BOTTOM) spawn(i, false);
        const j = i * 6;
        position[j] = drops[k]; position[j + 1] = drops[k + 1]; position[j + 2] = drops[k + 2];
        position[j + 3] = drops[k] + STREAK[0]; position[j + 4] = drops[k + 1] + STREAK[1]; position[j + 5] = drops[k + 2] + STREAK[2];
      }
      geometry.attributes.position.needsUpdate = true;
    },
    get falling() { return on; },
  };
}
