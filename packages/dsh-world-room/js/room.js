import {counter as TOP, potCenter as FRONT, kettleCenter as KETTLE, cooktop as PLATE} from "cottage/js/cookTracks.js";
// Three spaces on one floor. Furniture keeps its own click targets inside each space.
import { Matrix4, Vector3 } from "cottage/vendor/three/build/three.module.js";
import {
  arch, ellipse, gBox, gCyl, gFrame, gPrism, gWall, offsetPolygon, roundedTop, tiltX, tiltY, wallFrame,
} from "cottage/js/kit.js";
import * as props from "cottage/js/props.js";
import { BED, PLACES, STOPS } from "cottage/js/places.js";

// floor plan, counter-clockwise
const F0 = [-3.6, -2.2], F1 = [4.6, -2.2];
const P5 = [5.3, -1.2], P4 = [4.1, 2.2], P3 = [2.35, 2.2], P2 = [-1.1, 2.2], P1 = [-2.2, 1.3], P0 = [-4.1, -0.7];      // the kitchen wall is splayed wide so its shelves face the viewer
/** The floor's outline, which the ceiling covers too: the house, for anything that must stay out of it. */
export const FOOTPRINT = [F0, F1, P5, P4, P2, P1, P0];
const H = 2.2, H_KITCHEN_FRONT = 1.15, H_DOOR_FRONT = 1.78;
const ENTRY = { x: 0.55, width: 0.74, height: 1.62 };
const T = 0.14;             // wall thickness
const PL = BED.floor;            // bed platform height
const PLAT_FRONT = 0.36;    // front edge of the bed platform
const scale = (x, y = x, z = x) => new Matrix4().makeScale(x, y, z);
const DIVIDER = 1.12;
/** Z-up targets, like the furniture. The table and stove share one dining view. */
export const ROOM_FOCUS = Object.freeze({
  bedroom: { target: [-0.4, 1.24, 1.05], zoom: 1.95 },
  dining: { target: [-1.48, -0.4, 1.0], zoom: 1.54 },
  living: { target: [3.02, 0.25, 1.06], zoom: 1.42 },
});
// Arched hole in the window wall, in that wall's frame. The sill is below her eyes (she is 1 tall), so she sees the garden.
const WINDOW = { width: 0.86, z0: 0.5, height: 1.1 };

/** Where the sunlight comes from and what it aims at, in room coordinates. */
export function sunThroughWindow() {
  const frame = wallFrame(P2, P1);
  return { from: new Vector3(0.85, 1.9, 2.6).applyMatrix4(frame), to: new Vector3(0.0, 0.07, WINDOW.z0 + WINDOW.height * 0.45).applyMatrix4(frame) };
}

/**
 * Where she goes and which clips she plays there (see routine.js). The lane runs along the open floor from the
 * kitchen mat, behind the dining table, past the armchair and up to the mirror; pastimes hang off its stops.
 */
export const HER_PLAN = {
  places: {
    work: { at: PLACES.desk.seat, clips: ['code'] },
    rest: { at: PLACES.bed.seat, clips: ['nap'] },                 // tucked behind the quilt
  },
  lane: [STOPS.kitchen, STOPS.center, STOPS.table, STOPS.sofa, STOPS.mirror],
  start: 1,
  things: { stool: { home: [-1.3, 0.02, 0], stand: [-1.3, -0.22], stop: 1, top: 0.33 } },      // the little stool she carries about
  pastimes: [
    { stop: 0, at: [-2.55, -0.65], clips: ['eat'] },
    { stop: 0, at: [-2.55, -0.65], clips: ['wipe'] },
    { stop: 1, at: [-1.0, -0.6], clips: ['idle', 'look'] },
    { stop: 1, at: [-1.0, -0.6], clips: ['hum'] },
    { stop: 1, at: [-1.0, -0.6], clips: ['cube'] },
    { stop: 1, at: [-0.7, -0.75], clips: ['cat'] },
    { stop: 1, at: [-1.0, -0.6], clips: ['stretch'] },
    { stop: 2, at: STOPS.table, clips: ['noodle'] },                                        // at the table, which hides her feet
    { stop: 3, at: PLACES.sofa.at, seat: PLACES.sofa.seat, clips: ['read'] },
    { stop: 4, at: [1.75, 1.25], clips: ['mirror'] },                                       // on the mirror's rug
    { stop: 3, at: PLACES.sofa.at, seat: PLACES.sofa.seat, clips: ['nap'] },             // curled up in the armchair
    { stop: 0, at: [-2.26, 0.0], carry: 'stool', clips: ['wipe'] },                        // on the stool at the stove
  ],
};
export const ANCHORS = { alarm: [PLACES.desk.seat[0], PLACES.desk.seat[1] + 0.75, 1.21], mirror: [2.27, 2.0, 1.2] };

// ---------------------------------------------------------------- shell

function wall(set, a, b, hB, hA, mat = 'wall', base = 'wood_dark', group = 'shell') {
  const hx = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
  const w = set.zone(group).in(wallFrame(a, b));
  if (group === 'entryWall') {
    // Cut the opening through the sloping wall, including the skirting below the arch.
    const { x, width, height } = ENTRY;
    const rim = [[-hx,0],[hx,0],[hx,hA],[-hx,hB]];
    const opening = arch(width, height - 0.02, 0.02).map(([u,v]) => [x+u,v]);
    w.put(gFrame(rim, opening, T), mat, [0,T,0]);
    for (const [lo,hi] of [[-hx,x-width/2],[x+width/2,hx]]) {
      w.put(gWall(lo, hi, -0.025, 0, 0, 0.1, 0, 0.1), base);
    }
  } else {
    w.put(gWall(-hx, hx, 0, T, 0, hB, 0, hA), mat);
    if (base) w.put(gWall(-hx, hx, -0.025, 0, 0, 0.1, 0, 0.1), base);
  }
  w.put(gWall(-hx, hx, -0.035, T + 0.035, hB, hB + 0.12, hA, hA + 0.12), 'beam');
}

function windowWall(set) {
  const hx = Math.hypot(P1[0] - P2[0], P1[1] - P2[1]) / 2, { width, z0, height } = WINDOW;
  const w = set.zone('windowWall').in(wallFrame(P2, P1));
  w.put(gFrame([[-hx, 0], [hx, 0], [hx, H], [-hx, H]], arch(width, height, z0), T), 'wall', [0, T, 0]);
  w.put(gWall(-hx, hx, -0.035, T + 0.035, H, H + 0.12, H, H + 0.12), 'beam');
  w.put(gWall(-hx, hx, -0.025, 0, 0, 0.1, 0, 0.1), 'wood_dark');
}

/** Curved timber knee where a post meets the beam above it: corner at loc, reaching along +X (side 1) or -X (side -1) and down. */
function brace(z, loc, reach, side = 1) {
  const curve = Array.from({ length: 9 }, (_, i) => { const a = Math.PI / 2 + Math.PI / 2 * i / 8; return [side * (reach + reach * Math.cos(a)), -reach + reach * Math.sin(a)]; });
  const outline = [[0, 0], ...curve];
  z.slab(side > 0 ? outline.reverse() : outline, 0.07, loc, 'beam');
}

function buildShell(set) {
  const z = set.zone('shell');
  z.put(gPrism(FOOTPRINT, 0.12), 'floor', [0, 0, -0.12]);
  z.put(gPrism(offsetPolygon(FOOTPRINT, 0.24), 0.24), 'beam', [0, 0, -0.36]);
  z.put(gPrism(offsetPolygon(FOOTPRINT, 0.17), 0.03), 'wood_dark', [0, 0, -0.125]);

  wall(set, P1, P0, H_KITCHEN_FRONT, H, 'wall', 'wood_dark', 'windowWall');
  for (const [p, h] of [[P0, H_KITCHEN_FRONT], [P1, H]]) {
    set.zone('windowWall').box([0.22, 0.22, h + 0.18], [...p, 0], 'beam');
  }
  windowWall(set);
  wall(set, P4, P2, H, H);
  // The entry wall and its fittings cut away together from an east-facing camera.
  wall(set, P5, P4, H, H_DOOR_FRONT, 'wall', 'wood_dark', 'entryWall');
  set.zone('entryWall').box([0.22, 0.22, H_DOOR_FRONT + 0.18], [...P5, 0], 'beam');

  for (const [[x, y], h] of [[P2, H], [P3, H], [P4, H]]) {
    z.box([0.22, 0.22, h + 0.18], [x, y, 0], 'beam');
  }
  z.box([0.16, 0.1, H], [1.2, 2.16, 0], 'beam');                          // pillar between bed nook and mirror
  brace(z, [P2[0] + 0.1, 2.2, H], 0.5);
  brace(z, [1.12, 2.2, H], 0.5, -1);
  brace(z, [1.28, 2.2, H], 0.42);
  brace(z, [P3[0] - 0.1, 2.2, H], 0.42, -1);
  for (const [x, y] of [[F0[0] + 0.12, F0[1] + 0.12], [F1[0] - 0.12, F1[1] + 0.12]]) {
    z.box([0.22, 0.22, 0.46], [x, y, 0], 'beam');
    z.box([0.27, 0.27, 0.05], [x, y, 0.46], 'wood_dark');
  }
}

// ---------------------------------------------------------------- zone: bed

/** Head toward +Y, against the wall; drawers in the side that faces the room. */
function bed(b) {
  b.box([1.0, 1.56, 0.26], [0, 0, 0], 'wood');
  for (const y of [-0.38, 0.38]) {                                        // drawers
    const d = b.at([0.5, y, 0.04], Math.PI / 2);
    d.box([0.62, 0.02, 0.17], [0, -0.01, 0], 'wood_light');
    for (const x of [-0.15, 0.15]) d.ball(0.018, [x, -0.028, 0.085], 'gold', [1, 1, 1], { detail: 1 });
  }
  // A carved footboard and brass-capped posts repeat the arch of the window.
  b.box([1.06, 0.068, 0.408], [0, -0.79, 0], 'wood');
  b.box([0.935, 0.018, 0.226], [0, -0.826, 0.095], 'walnut');
  b.box([0.886, 0.015, 0.184], [0, -0.84, 0.116], 'wood_light');
  b.box([1.1, 0.089, 0.043], [0, -0.79, 0.398], 'walnut', { soft: true, bevel: 0.017 });
  b.box([1.045, 0.018, 0.016], [0, -0.827, 0.381], 'honey');
  for (const x of [-0.302, 0.302]) b.box([0.2, 0.015, 0.013], [x, -0.847, 0.204], 'tan');
  b.slab(ellipse(0.159, 0.083), 0.015, [0, -0.85, 0.206], 'gold');
  b.slab(ellipse(0.137, 0.068), 0.009, [0, -0.864, 0.206], 'navy_light');
  props.stars(b, [[0, -0.873, 0.211]], 0.051, { upright: true, mat: 'honey' });
  b.slab(roundedTop(1.14, 1.197, 0.31), 0.07, [0, 0.82, 0], 'walnut');
  b.slab(roundedTop(1.072, 1.152, 0.28), 0.032, [0, 0.752, 0], 'wood_light');
  b.slab(roundedTop(0.966, 1.082, 0.242), 0.021, [0, 0.722, 0], 'gold');
  b.slab(roundedTop(0.913, 1.054, 0.232), 0.021, [0, 0.702, 0], 'navy_light');
  // Join the two arcs to form the crescent inlay.
  const crescent = [];
  for (let i = 0; i <= 18; ++i) {
    const angle = Math.PI * (1 + (i / 9 - 1) * 0.70);
    crescent.push([0.093 * Math.cos(angle), 0.093 * Math.sin(angle)]);
  }
  for (let i = 1; i < 13; ++i) {
    const angle = Math.PI * (1.5 - i / 13);
    crescent.push([0.055 + 0.075 * Math.cos(angle), 0.075 * Math.sin(angle)]);
  }
  b.slab(crescent, 0.012, [0, 0.682, 0.886], 'honey');
  props.stars(b, [[0.079, 0.681, 0.901], [-0.248, 0.681, 0.815], [0.248, 0.681, 0.815]], 0.042, { upright: true, mat: 'honey' });
  for (const sx of [-1, 1]) {
    for (const [x, y, h] of [[0.567, 0.786, 0.955], [0.53, -0.79, 0.458]]) {
      b.box([0.094, 0.09, h], [sx * x, y, 0], 'wood_dark');
      b.cyl(0.067, 0.029, [sx * x, y, h - 0.033], 'gold', { segs: 12 });
      b.ball(0.061, [sx * x, y, h + 0.042], 'walnut');
      b.ball(0.022, [sx * x, y, h + 0.108], 'honey');
    }
    props.scallops(b, [sx * 0.515, -0.74, 0.25], [sx * 0.515, 0.3, 0.25], 0.04, { th: 0.02 });   // lace under the quilt
  }
  b.box([0.96, 1.48, 0.15], [0, 0, 0.26], 'cream', { bevel: 0.04, soft: true });            // mattress
  b.box([1.04, 1.06, 0.09], [0, -0.25, 0.385], 'quilt', { bevel: 0.035, soft: true });        // quilt
  b.box([1.05, 0.16, 0.093], [0, 0.26, 0.384], 'cream', { bevel: 0.03, soft: true });        // turned-down sheet
  props.scallops(b, [-0.49, 0.35, 0.47], [0.49, 0.35, 0.47], 0.035);
  b.box([1.045, 0.016, 0.006], [0, 0.16, 0.4755], 'gold');
  b.box([1.045, 0.016, 0.006], [0, -0.6, 0.4755], 'gold');
  for (let i = 0; i < 9; i++) b.cyl(0.05, 0.005, [-0.44 + i * 0.11, -0.68, 0.4755], 'indigo', { segs: 12 });   // wave border
  props.whale(b, 0.5, 'cream', [0.02, -0.22, 0.4755]);
  props.stars(b, [[-0.36, -0.04, 0.4755], [0.38, 0.0, 0.4755], [-0.32, -0.44, 0.4755], [0.36, -0.42, 0.4755], [0.08, 0.06, 0.4755]], 0.03);
  b.box([0.78, 0.3, 0.15], [0, 0.56, 0.4], 'lace', { bevel: 0.06, soft: true });             // pillows, frilled
  props.scallops(b, [-0.4, 0.4, 0.44], [0.4, 0.4, 0.44], 0.035);
  b.box([0.5, 0.24, 0.13], [0, 0.42, 0.44], 'cream', { bevel: 0.05, soft: true });
  props.bow(b.at([0, 0.29, 0.52]), 0.22, 'indigo');
}

/** Low panelled wall along X, origin at its middle on the floor. */
function partition(z, length) {
  z.box([length, 0.09, 0.4], [0, 0, 0], 'wall');
  z.box([length + 0.02, 0.1, 0.05], [0, 0, 0], 'wood_dark');
  z.box([length + 0.06, 0.12, 0.045], [0, 0, 0.4], 'wood_dark');
  const n = Math.max(1, Math.round(length / 0.5));
  for (let i = 0; i < n; i++) z.box([length / n - 0.1, 0.012, 0.24], [-length / 2 + length / n * (i + 0.5), -0.048, 0.1], 'wall_low');
}

/** Low open battens on a timber plinth leave the paths and the sight line over her shoulder clear. */
function screen(z, length, height) {
  z.box([length, 0.1, 0.12], [0, 0, 0], 'wood_dark');
  const n = Math.ceil(length / 0.17);
  for (let i = 0; i <= n; i++) {
    const x = (i / n - 0.5) * (length - 0.08);
    z.box([0.055, 0.075, height - 0.12], [x, 0, 0.12], 'wood_light');
  }
  z.box([length + 0.04, 0.15, 0.055], [0, 0, height], 'walnut');
  z.box([length, 0.062, 0.01], [0, 0, height + 0.055], 'wood_light');
  for (const end of [-1, 1]) {
    const peg = end * (length / 2 - 0.048);
    z.cyl(0.066, 0.027, [peg, 0, height + 0.063], 'gold', { segs: 10 });
    z.ball(0.057, [peg, 0, height + 0.124], 'wood_dark');
  }
}

function post(z, h) {
  z.box([0.13, 0.13, h], [0, 0, 0], 'wood_dark');
  z.ball(0.07, [0, 0, h + 0.03], 'wood_dark');
}

function windowDressing(w) {
  const { width, z0, height } = WINDOW;
  w.put(gFrame(arch(width + 0.16, height + 0.08, z0 - 0.08), arch(width - 0.04, height - 0.02, z0 + 0.02), 0.2), 'wood', [0, T + 0.03, 0]);
  w.box([0.03, 0.05, height - 0.03], [0, 0.07, z0], 'wood');                              // muntins
  for (const h of [0.34, 0.62]) w.box([width - 0.04, 0.05, 0.03], [0, 0.07, z0 + height * h], 'wood');
  w.box([width + 0.34, 0.2, 0.045], [0, -0.08, z0 - 0.1], 'wood_dark');                   // sill
  w.box([1.36, 0.028, 0.028], [0, -0.12, 2.0], 'gold');                                   // curtain rod
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      w.ring(0.034, 0.007, [sx * (0.44 + i * 0.113), -0.12, 2.002], 'gold', 0, 2 * Math.PI, Math.PI / 2);
    }
    w.ball(0.035, [sx * 0.7, -0.12, 2.014], 'gold', [1, 1, 1], { detail: 1 });
    const drape = [[-0.13, 0], [0.19, 0], [0.15, 0.32], [0.05, 0.52], [0.13, 0.7], [0.14, 1.22], [-0.13, 1.22], [-0.13, 0.7], [-0.1, 0.52], [-0.15, 0.32]]
      .map(([x, y]) => [sx * x, y]);                                      // tied back, flaring away from the glass
    w.slab(drape, 0.08, [sx * 0.57, -0.08, 0.78], 'drape');
    w.box([0.21, 0.1, 0.055], [sx * 0.55, -0.12, 1.27], 'cream', { bevel: 0.02, soft: true });
    props.bow(w.at([sx * 0.55, -0.185, 1.302]), 0.154, 'gold');
    props.scallops(w, [sx * 0.43, -0.165, 0.79], [sx * 0.75, -0.165, 0.79], 0.032, { upright: true });
  }
  props.flowers(w.at([0.18, -0.09, z0 - 0.055]), 0.85);
  props.flowers(w.at([-0.14, -0.09, z0 - 0.055]), 0.6);
}

function buildBed(set) {
  const z = set.zone('zone_bed'), front = PLAT_FRONT;
  set.zone('shell').put(gPrism([[-1.7, front], [DIVIDER, front], [DIVIDER, 2.2], [-1.1, 2.2], [-1.7, 1.71]], PL), 'floor');
  z.box([2.86, 0.03, 0.03], [-0.29, front - 0.01, PL - 0.03], 'wood_dark');              // nosing on the step edge
  partition(z.at([-1.42, front + 0.045, PL]), 0.5);                                       // left of the bed, toward the kitchen
  post(z.at([-1.13, front + 0.045, PL]), 0.5);
  post(z.at([-1.72, front + 0.045, PL]), 0.5);
  screen(z.at([DIVIDER, 1.22, PL], Math.PI / 2), 1.56, 0.85);
  post(z.at([DIVIDER, front, PL]), 0.91);
  z.box([0.86, 0.24, 0.075], [0.5, front - 0.12, 0], 'wood_light');
  z.box([0.86, 0.035, 0.01], [0.5, front - 0.2, 0.075], 'gold');

  bed(z.at([BED.x, BED.y, PL]).in(scale(BED.scale)));

  const n = z.at([0.2, 1.98, PL]);                                                        // nightstand
  props.cabinet(n, 0.4, 0.36, 0.44, [[0.24, 1, 'side'], [0.16, 1, 'knob']]);
  n.box([0.45, 0.4, 0.03], [0, 0, 0.44], 'wood_dark');
  props.lamp(n.at([0.03, 0.02, 0.47]));
  n.box([0.12, 0.09, 0.02], [-0.12, -0.11, 0.47], 'navy', { rot: 0.3 });

  const d = z.at([0.78, 1.97, PL]);                                                       // dresser
  props.cabinet(d, 0.62, 0.4, 0.76, [[0.24, 1, 'two'], [0.24, 1, 'two'], [0.24, 2, 'knob']]);
  d.box([0.67, 0.44, 0.03], [0, 0, 0.76], 'wood_dark');
  props.flowers(d.at([0.16, 0, 0.79]));
  props.books(d.at([0, 0.05, 0.79]), -0.28, -0.05, { depth: 0.16 });

  props.roundRug(z.at([0.5, 1.1, PL]), 0.34);

  const back = z.at([0, 2.2, 0]);                                                         // on the back wall
  back.box([0.68, 0.035, 0.48], [0.4, -0.018, 1.36], 'wood_dark');
  back.box([0.62, 0.018, 0.42], [0.4, -0.04, 1.39], 'gold');
  back.box([0.58, 0.014, 0.38], [0.4, -0.054, 1.41], 'print_moon');
  // Suspend the stars just below the window beam.
  for (const [x, drop, r] of [[-0.879, 0.237, 0.061], [-0.64, 0.37, 0.094], [-0.393, 0.164, 0.05], [-0.202, 0.29, 0.069]]) {
    back.ball(0.022, [x, -0.085, 2.087], 'gold');
    back.box([0.009, 0.012, drop], [x, -0.083, 2.08 - drop], 'brown');
    const point = 2.08 - drop;
    back.disc(r * 0.29, 0.018, [x, -0.08, point], 'gold', 10);
    props.stars(back, [[x, -0.079, point - r * 1.04]], r, { upright: true, mat: 'gold', th: 0.016 });
    props.stars(back, [[x, -0.094, point - r * 1.04]], r * 0.62, { upright: true, mat: 'honey' });
  }

  windowDressing(set.zone('windowWall').in(wallFrame(P2, P1)));

  const k = z.at([-0.45, PLAT_FRONT - 0.2, 0]);                                           // basket of towels
  props.basket(k, 0.46, 0.3, 0.22);
  k.cyl(0.07, 0.3, [-0.1, 0.15, 0.25], 'cream', { tilt: tiltX(Math.PI / 2) });
  k.cyl(0.07, 0.3, [0.07, 0.15, 0.25], 'indigo', { tilt: tiltX(Math.PI / 2) });
  k.cyl(0.065, 0.3, [-0.02, 0.15, 0.34], 'linen', { tilt: tiltX(Math.PI / 2) });
  props.stars(k, [[0, -0.155, 0.1]], 0.045, { upright: true });
}

// ---------------------------------------------------------------- zone: kitchen + dining

function kettle(z) {
  z.lathe([[0, 0], [0.1, 0], [0.125, 0.045], [0.115, 0.1], [0.06, 0.15], [0, 0.155]], [0, 0, 0], 'navy');
  z.cyl(0.126, 0.02, [0, 0, 0.04], 'indigo');
  z.cyl(0.05, 0.015, [0, 0, 0.15], 'indigo');
  z.ball(0.02, [0, 0, 0.18], 'gold', [1, 1, 1], { detail: 1 });
  z.put(gCyl(0.02, 0.11, 0.012), 'navy', [0.08, 0, 0.06], 0, tiltY(0.9));
  z.ring(0.085, 0.011, [0, 0, 0.13], 'gold', 0.15, Math.PI - 0.15);
}

/** The whale teapot. */
function teapot(z) {
  z.ball(0.075, [0, 0, 0.062], 'cream', [1.25, 1.0, 0.82]);
  z.ball(0.07, [0, 0, 0.08], 'indigo', [1.22, 0.98, 0.55]);
  z.ball(0.016, [0, 0, 0.125], 'gold', [1, 1, 1], { detail: 1 });
  z.put(gCyl(0.016, 0.08, 0.01), 'cream', [-0.08, 0, 0.06], 0, tiltY(-0.9));
  z.ring(0.035, 0.008, [0.1, 0, 0.065], 'indigo', -Math.PI / 2, Math.PI / 2);
  props.whale(z, 0.085, 'navy', [0, -0.074, 0.066], { upright: true });
}

/** Where the stove's free burner is, in the kitchen's frame. */
const kitchenFrame = (set, name) => set.zone(name).in(wallFrame(P1, P0)).at([0.1, 0, 0]);                 // +x = toward the back of the room
const BURNER = [0.41, -0.3, 0.744];

/** Her pot on the free burner, and the steam over it once it is done: shown only while she is cooking. */
function pot(set, burner) {
  const p = kitchenFrame(set, 'thing_pot').at(burner);
  p.lathe([[0, 0], [0.085, 0], [0.095, 0.012], [0.095, 0.1], [0.1, 0.105], [0, 0.105]], [0, 0, 0], 'cream');
  p.cyl(0.098, 0.012, [0, 0, 0.1], 'navy');
  p.lathe([[0, 0], [0.09, 0], [0.05, 0.03], [0, 0.035]], [0, 0, 0.112], 'navy');
  if (burner === FRONT) {
    p.cyl(.01,.032,[0,-.041,.128],'gold');
    p.ball(.017,[0,-.041,.158],'gold');
  } else p.ball(0.016, [0, 0, 0.152], 'gold', [1, 1, 1], { detail: 1 });
  for (const side of [-1, 1]) p.box([0.05, 0.022, 0.016], [side * 0.112, 0, 0.085], 'navy');
  const steam = kitchenFrame(set, 'thing_steam').at(burner).fused();
  for (const [x, z, r] of [[0.01, 0.22, 0.035], [-0.03, 0.3, 0.045], [0.02, 0.4, 0.055]]) steam.ball(r, [x, 0, z], 'lace', [1, 1, 0.9], { detail: 1 });
}

// T88, Z up. One shallow drawer row, with the sink and hobs indexed
// from the same top face. The original kitchen remains available in classic.
function lowKitchen(set) {
  const k=kitchenFrame(set,'zone_kitchen'), w=kitchenFrame(set,'windowWall');
  const c=k.at([0,0,TOP]), h=TOP-.041;
  props.cabinet(k.at([-.3,-.284,0]),2.3,.55,h,[[h-.036,5,'bar']],
    {body:'navy',frame:'velvet',inset:'welting'});
  k.box([2.32,.025,.012],[-.3,-.568,h-.014],'gold');
  k.box([2.33,.04,.02],[-.3,-.557,0],'walnut');
  k.box([2.38,.63,.041],[-.3,-.3,h],'cream',{bevel:.014,soft:true});
  c.box([2.38,.02,.858-TOP],[-.3,-.01,0],'tiles_wall');
  c.box([2.37,.025,.034],[-.3,-.0325,0],'velvet');
  c.box([.44,.32,.011],[-1,-.34,0],'steel');
  c.box([.38,.266,.003],[-1,-.34,.011],'metal');
  c.cyl(.019,.14,[-1,-.108,0],'gold');
  c.at([-1,-.176,.14],Math.PI/2).ring(.068,.014,[0,0,0],'gold',0,Math.PI);
  for(const x of [-1.09,-.91])c.ball(.022,[x,-.108,.022],'gold',[1,1,1],{detail:1});
  props.plant(c.at([-1.354,-.347,0]),.74);
  // The towel hangs off a rail between pulls, above the plinth.
  k.box([.174,.016,.014],[-.984,-.62,.229],'gold');
  for(const x of [-1.06,-.908])k.box([.012,.063,.014],[x,-.59,.229],'gold');
  props.towel(k.at([-.984,-.629,.24]),.135,.174);

  // Stand the boards on independent feet, with their top edges toward the tiles.
  for(const [x,width,height,color] of [[-.367,.146,.218,'wood'],[-.167,.204,.31,'wood_light']]){
    c.put(gBox(width,.02,height),color,[x,-.118,.002],0,tiltX(-.177));
  }
  c.lathe([[0,0],[.05,0],[.105,.05],[.095,.055],[0,.02]],[-.495,-.349,0],'wood_light');
  for(const [dx,dy] of [[.039,.022],[-.039,.022],[0,-.043]])
    c.ball(.036,[-.495+dx,-.349+dy,.071],'yellow');

  // Pan on the left, kettle on the right, spout pointing away from the cook.
  c.box([PLATE.width,PLATE.depth,.02],[...PLATE.center,0],'metal',{soft:true,bevel:.006});
  for(const [x,y] of [FRONT,KETTLE]){
    c.cyl(.075,.012,[x,y,.02],'steel');
    c.cyl(.045,.014,[x,y,.02],'metal');
  }
  kettle(k.at(KETTLE,.43));

  // Keep jars out of the hanging pans and carry trailing vines past the shelf lip.
  const shelf=w.at([0,0,-.192]);
  shelf.box([.644,.028,.018],[-.62,-.053,1.474],'gold');
  for(const [x,r] of [[-.75,.086],[-.509,.057]]){
    const z=1.345;
    shelf.disc(.023,.039,[x,-.04,1.474],'walnut',10);
    shelf.box([.026,.021,.143],[x,-.08,z],'walnut');
    shelf.disc(r,.046,[x,-.064,z],'gold');
    shelf.disc(.8*r,.012,[x,-.109,z],'wood_dark');
    shelf.disc(.64*r,.008,[x,-.122,z],'tan');
  }
  for(const [x,z,length] of [[-.24,1.05,1.97],[.27,1.42,1.13]]){
    shelf.box([length,.218,.035],[x,-.116,z],'wood');
    shelf.box([length,.012,.011],[x,-.231,z],'gold');
    for(const sx of [-1,1])shelf.box([.035,.16,.1],[x+sx*(length/2-.12),-.108,z-.1],'wood_dark');
  }
  shelf.box([1.05,.04,.025],[-.23,-.148,1.024],'shade');
  set.lamps.push({at:shelf.world([-.23,-.66,1.22]),gain:1.05});
  props.ivyPot(shelf.at([-1.108,-.119,1.085]),.46,{s:.81,spread:.057,overhang:.169});
  for(const [x,color] of [[-.861,'tan'],[-.715,'linen']])props.jar(shelf.at([x,-.117,1.085]),color);
  for(const x of [-.56,-.425,-.29,-.155])props.cup(shelf.at([x,-.112,1.085]));
  props.jar(shelf.at([.05,-.117,1.085]),'brown','gold');
  shelf.disc(.085,.012,[.3,-.03,1.17],'cream');
  shelf.disc(.06,.014,[.3,-.044,1.17],'indigo');
  shelf.disc(.045,.016,[.3,-.06,1.17],'cream');
  shelf.box([.315,.014,.012],[.4,-.235,.995],'gold');
  for(const x of [.26,.54])shelf.box([.012,.072,.05],[x,-.196,.995],'walnut');
  props.towel(shelf.at([.4,-.243,1.006]),.148,.19);
  for(const [x,color] of [[-.192,'linen'],[-.049,'tan'],[.094,'brown']])props.jar(shelf.at([x,-.118,1.455]),color);
  for(const x of [.245,.385])props.cup(shelf.at([x,-.114,1.455]));
  props.ivyPot(shelf.at([.702,-.119,1.455]),.55,{s:.79,spread:.055,overhang:.17});
  k.box([1,.47,.01],[-.4,-1,0],'cream');
  k.box([.9,.37,.014],[-.4,-1,0],'stripes');
  buildPartition(set);
}

export const cooker = set => kitchenFrame(set,'zone_kitchen').at(FRONT);

function buildKitchen(set) {
  const k = kitchenFrame(set, 'zone_kitchen');
  props.cabinet(k.at([-0.3, -0.29, 0]), 2.3, 0.55, 0.66, [[0.44, 4, 'side'], [0.18, 4, 'bar']],
    { body: 'navy', frame: 'velvet', inset: 'welting' });
  k.box([2.32, 0.034, 0.027], [-0.3, -0.568, 0.632], 'gold');
  k.box([2.33, 0.06, 0.045], [-0.3, -0.557, 0], 'walnut');
  k.box([2.37, 0.03, 0.048], [-0.3, -0.03, 0.714], 'velvet');
  k.box([2.38, 0.63, 0.05], [-0.3, -0.3, 0.66], 'cream', { bevel: 0.018, soft: true });

  k.box([0.46, 0.34, 0.014], [-1.0, -0.32, 0.706], 'steel');                              // sink
  k.box([0.38, 0.26, 0.008], [-1.0, -0.32, 0.716], 'metal');
  k.cyl(0.02, 0.14, [-1.0, -0.1, 0.71], 'gold', { segs: 10 });
  k.at([-1.0, -0.16, 0.85], Math.PI / 2).ring(0.06, 0.013, [0, 0, 0], 'gold', 0, Math.PI);
  for (const x of [-1.09, -0.91]) k.ball(0.022, [x, -0.1, 0.735], 'gold', [1, 1, 1], { detail: 1 });

  const s = k.at([0.3, -0.3, 0.71]);                                                      // stove
  s.box([0.46, 0.36, 0.02], [0, 0, 0], 'metal');
  for (const x of [-0.11, 0.11]) {
    s.cyl(0.075, 0.012, [x, 0, 0.02], 'steel');
    s.cyl(0.045, 0.014, [x, 0, 0.02], 'metal');
  }
  kettle(s.at([-0.11, 0, 0.034]));

  k.lathe([[0, 0], [0.05, 0], [0.105, 0.05], [0.095, 0.055], [0, 0.02]], [-0.45, -0.3, 0.71], 'wood_light');   // fruit
  for (const [dx, dy] of [[0.035, 0], [-0.03, 0.025], [0, -0.035]]) k.ball(0.036, [-0.45 + dx, -0.3 + dy, 0.778], 'yellow');
  k.put(gBox(0.22, 0.02, 0.32), 'wood_light', [-0.06, -0.06, 0.71], 0, tiltX(0.18));
  k.put(gBox(0.16, 0.02, 0.24), 'wood', [-0.2, -0.07, 0.71], 0, tiltX(0.22));
  props.plant(k.at([-1.34, -0.33, 0.71]), 0.9);
  props.towel(k.at([-0.95, -0.578, 0.6]), 0.18, 0.3);

  buildShelves(kitchenFrame(set, 'windowWall'));
  k.box([1.0, 0.47, 0.01], [-0.4, -1.0, 0], 'cream');                                     // floor mat
  k.box([0.9, 0.37, 0.014], [-0.4, -1.0, 0], 'stripes');
  buildPartition(set);
}

function buildShelves(k) {
  k.box([2.38, 0.02, 0.34], [-0.3, -0.01, 0.71], 'tiles_wall');
  // Copper utensils hang above the washing area.
  k.box([0.64, 0.028, 0.018], [-0.62, -0.053, 1.442], 'gold');
  for (const [x, radius] of [[-0.75, 0.096], [-0.509, 0.053]]) {
    const h = 1.291;
    k.disc(0.023, 0.039, [x, -0.04, 1.441], 'walnut', 10);
    k.box([0.026, 0.021, 0.16], [x, -0.08, h], 'walnut');
    k.disc(radius, 0.046, [x, -0.064, h], 'gold');
    k.disc(radius * 0.8, 0.012, [x, -0.109, h], 'wood_dark');
    k.disc(radius * 0.64, 0.008, [x, -0.12, h], 'tan');
  }
  for (const [x, zh, length] of [[-0.2, 1.05, 2.0], [0.4, 1.42, 1.3]]) {                  // shelves
    k.box([length, 0.2, 0.035], [x, -0.1, zh], 'wood');
    k.box([length, 0.012, 0.011], [x, -0.201, zh], 'gold');
    for (const sx of [-1, 1]) k.box([0.035, 0.16, 0.1], [x + sx * (length / 2 - 0.12), -0.08, zh - 0.1], 'wood_dark');
  }
  // Light tucked beneath the shelf, on the same circuit as the other warm lamps.
  k.box([1.05, 0.04, 0.025], [-0.23, -0.13, 1.024], 'shade');
  k.set.lamps.push({ at: k.world([-0.23, -0.66, 1.22]), gain: 1.05 });
  props.ivyPot(k.at([-1.08, -0.1, 1.085]), 0.5);
  for (const [x, content] of [[-0.86, 'tan'], [-0.73, 'linen']]) props.jar(k.at([x, -0.1, 1.085]), content);
  for (const x of [-0.52, -0.4, -0.28, -0.16]) props.cup(k.at([x, -0.1, 1.085]));
  props.jar(k.at([0.05, -0.1, 1.085]), 'brown', 'gold');
  k.disc(0.085, 0.012, [0.3, -0.03, 1.17], 'cream');
  k.disc(0.06, 0.014, [0.3, -0.03, 1.17], 'indigo');
  k.disc(0.045, 0.016, [0.3, -0.03, 1.17], 'cream');
  k.box([0.52, 0.012, 0.012], [0.5, -0.19, 0.99], 'gold');                                // towel bar
  props.towel(k.at([0.5, -0.197, 0.99]), 0.16, 0.22);
  for (const [x, content] of [[0.0, 'linen'], [0.14, 'tan'], [0.28, 'brown']]) props.jar(k.at([x, -0.1, 1.455]), content);
  props.cup(k.at([0.5, -0.1, 1.455]));
  props.cup(k.at([0.62, -0.1, 1.455]));
  props.ivyPot(k.at([0.92, -0.1, 1.455]), 0.6);
}

function buildPartition(set) {
  const dining = set.zone('zone_kitchen');
  // The threshold faces the table. Its opening continues the walking lane to the armchair.
  screen(dining.at([DIVIDER, -1.56, 0], Math.PI / 2), 1.12, 0.46);
  dining.box([0.13, 1.36, 0.01], [DIVIDER, -0.32, 0], 'wood_dark');
  dining.box([0.07, 1.36, 0.014], [DIVIDER, -0.32, 0], 'wood_light');
  const d = dining.at([STOPS.table[0], STOPS.table[1] - 0.7, 0]);
  for (const sx of [-1, 1]) props.scallops(d, [sx * 1.37, -0.76, 0], [sx * 1.37, 0.76, 0], 0.045);
  d.box([2.7, 1.6, 0.012], [0, 0, 0], 'indigo');
  d.box([2.46, 1.36, 0.016], [0, 0, 0], 'navy');
  d.box([2.3, 1.2, 0.018], [0, 0, 0], 'gold');
  d.box([2.25, 1.15, 0.02], [0, 0, 0], 'dining');
  props.stars(d, [-1, 1].flatMap(sx => [-1, 1].map(sy => [sx * 1.0, sy * 0.45, 0.02])), 0.05);
  props.whale(d, 0.5, 'cream', [0.8, -0.42, 0.02], { flip: true });
  props.stars(d, [[-0.85, 0.05, 0.02], [0.45, -0.5, 0.02], [-0.6, -0.48, 0.02]], 0.028, { mat: 'cream' });

}

// Keep the carpet, divider, appliances, lights and walking lane independent of furniture changes.
export function buildTable(set, preset = 'round', art = 'whale') {
  const d = set.zone('zone_table').at([STOPS.table[0], STOPS.table[1] - 0.7, 0]);
  for (const side of [-1, 1]) props.chair(d.at([side * 0.74, -0.16, 0], -side * (Math.PI / 2 + 0.22)));
  if (preset === 'round') {
    d.lathe([[0, 0], [0.2, 0], [0.2, 0.03], [0.08, 0.08], [0.095, 0.115], [0.06, 0.16], [0.052, 0.29], [0.085, 0.34], [0.073, 0.38], [0.09, 0.5], [0, 0.5]], [0, 0, 0], 'wood');
    d.cyl(0.19, 0.018, [0, 0, 0.032], 'gold');
    d.cyl(0.09, 0.016, [0, 0, 0.337], 'gold');
    d.cyl(0.37, 0.034, [0, 0, 0.465], 'walnut', { segs: 32 });
    d.cyl(0.386, 0.015, [0, 0, 0.489], 'honey', { segs: 32 });
    d.lathe([[0, 0], [0.4, 0], [0.42, 0.015], [0.42, 0.035], [0.4, 0.05], [0, 0.05]], [0, 0, 0.5], 'wood', { segs: 32 });
  } else {
    for (const x of [-0.39, 0.39]) for (const y of [-0.24, 0.24]) props.leg(d, x, y, 0.49, 0.036);
    d.box([0.88, 0.55, 0.072], [0, 0, 0.428], 'wood');
    d.box([0.92, 0.615, 0.015], [0, 0, 0.48], 'gold');
    for (const x of [-0.215, 0.215]) {
      d.box([0.39, 0.02, 0.068], [x, -0.277, 0.421], 'walnut');
      d.disc(0.017, 0.018, [x, -0.288, 0.457], 'gold', 10);
    }
    d.box([0.98, 0.68, 0.05], [0, 0, 0.5], 'wood_light', { soft: true, bevel: 0.02 });
    if (preset === 'studio') {
      // Leave the centre clear for her face, with the palette within reach to the right.
      const easel = d.at([-0.17, -0.065, 0.55]);
      for (const side of [-1, 1]) {
        easel.put(gBox(0.032, 0.052, 0.455), 'walnut', [side * 0.201, 0.024, 0], 0, tiltY(-side * 0.145));
        easel.disc(0.014, 0.012, [side * 0.222, -0.094, 0.053], 'gold', 8);
      }
      easel.box([0.108, 0.056, 0.038], [0, 0, 0.445], 'wood');
      easel.box([0.116, 0.058, 0.023], [0, -0.031, 0.458], 'gold');
      easel.box([0.592, 0.03, 0.43], [0, -0.02, 0.046], 'wood_dark');
      easel.box([0.56, 0.008, 0.39], [0, -0.035, 0.066], 'cream');
      easel.box([0.523, 0.012, 0.348], [0, -0.044, 0.087], 'print_' + art);
      easel.box([0.616, 0.108, 0.035], [0, -0.035, 0.036], 'wood_dark');
      d.cyl(0.066, 0.14, [0.37, -0.02, 0.55], 'navy');
      props.whale(d, 0.094, 'cream', [0.37, -0.089, 0.622], { upright: true });
      for (const i of [-1, 0, 1]) d.put(gBox(0.016, 0.016, 0.21), 'gold', [0.37 + i * 0.024, -0.02, 0.6], 0, tiltY(i * 0.18));
      d.cyl(0.068, 0.015, [0.37, -0.02, 0.68], 'gold');
      const tray = d.at([0.246, -0.211, 0.55], 0.15);
      tray.plate(ellipse(0.197, 0.10), 0.018, [0, 0, 0], 'cream');
      tray.cyl(0.023, 0.002, [-0.126, -0.012, 0.018], 'wood_dark', { segs: 10 });
      for (const [c, x, y] of [['blue', -0.064, 0.031], ['green', 0.018, 0.047], ['yellow', 0.10, 0.025], ['pink', 0.076, -0.04], ['navy', -0.01, -0.035]]) {
        tray.ball(0.032, [x, y, 0.018], c, [1, 0.88, 0.34]);
      }
      const sketch = d.at([-0.24, -0.253, 0.55], -0.08);
      sketch.box([0.287, 0.136, 0.02], [0, 0, 0], 'navy');
      sketch.box([0.275, 0.13, 0.008], [0, 0, 0.02], 'cream');
      sketch.box([0.214, 0.016, 0.017], [0.012, 0.002, 0.028], 'gold', { rot: 0.216 });
      return;
    }
    d.box([0.32, 0.69, 0.012], [0, 0, 0.55], 'plaid');
    d.box([0.32, 0.02, 0.21], [0, -0.345, 0.35], 'plaid');
    for (const x of [-0.29, 0.29]) {
      d.cyl(0.124, 0.014, [x, 0, 0.55], 'navy');
      d.cyl(0.107, 0.003, [x, 0, 0.564], 'gold');
      d.cyl(0.096, 0.005, [x, 0, 0.567], 'cream');
    }
    for (const x of [-0.3, 0.3]) props.cup(d.at([x, 0.202, 0.55]));
    const runner = d.at([0, 0, 0.562]);
    props.flowers(runner, 0.74);
    props.scallops(d, [-0.14, -0.355, 0.354], [0.14, -0.355, 0.354], 0.02, { upright: true });
    return;
  }
  d.cyl(0.25, 0.006, [0, 0, 0.55], 'lace', { segs: 32 });
  props.scallopRing(d, 0.25, 0.03, { zc: 0.55, th: 0.004 });
  teapot(d.at([-0.06, -0.03, 0.556]));
  for (const [x, y] of [[0.14, -0.15], [-0.22, 0.12]]) {
    d.cyl(0.052, 0.006, [x, y, 0.556], 'cream', { segs: 14 });
    props.cup(d.at([x, y, 0.562]));
  }
  props.flowers(d.at([0.12, 0.14, 0.556]), 0.75);
}

// ---------------------------------------------------------------- zone: desk

/** Faces -Y. */
function armchair(a) {
  for (const x of [-0.34, 0.34]) for (const y of [-0.23, 0.23]) props.leg(a, x, y, 0.145, 0.046);
  a.box([0.88, 0.67, 0.2], [0, 0, 0.108], 'velvet', { bevel: 0.07, soft: true });
  a.box([0.84, 0.64, 0.034], [0, 0, 0.122], 'welting', { soft: true });
  // Curved crest, a contrasting welt and a deep padded back, visible around her silhouette.
  a.slab(roundedTop(0.88, 0.87, 0.235), 0.185, [0, 0.336, 0.18], 'navy');
  a.slab(roundedTop(0.84, 0.838, 0.22), 0.025, [0, 0.152, 0.18], 'honey');
  a.slab(roundedTop(0.807, 0.818, 0.215), 0.044, [0, 0.13, 0.18], 'velvet');
  for (const x of [-0.23, 0, 0.23]) {
    a.disc(0.018, 0.011, [x, 0.088, x ? 0.818 : 0.87], 'honey', 10);
  }
  for (const sx of [-1, 1]) {
    const x = sx * 0.382;
    a.box([0.145, 0.335, 0.55], [x, 0.14, 0.285], 'velvet', { bevel: 0.07, soft: true });
    a.box([0.17, 0.56, 0.24], [x, -0.068, 0.261], 'velvet', { bevel: 0.07, soft: true });
    a.cyl(0.093, 0.55, [x, 0.20, 0.493], 'welting', { tilt: tiltX(Math.PI / 2), segs: 14 });
    a.disc(0.074, 0.012, [x, -0.35, 0.493], 'velvet', 14);
    a.disc(0.023, 0.014, [x, -0.36, 0.493], 'honey', 10);
  }
  a.box([0.604, 0.505, 0.12], [0, -0.088, 0.277], 'cream', { bevel: 0.05, soft: true });
  a.box([0.54, 0.015, 0.012], [0, -0.337, 0.331], 'tan');
  const cushion = a.at([-0.035, 0.006, 0.391], 0.09);
  cushion.box([0.42, 0.146, 0.32], [0, 0, 0], 'linen', { bevel: 0.068, soft: true });
  props.whale(cushion, 0.296, 'navy', [0, -0.074, 0.151], { upright: true });
  props.stars(cushion, [[-0.116, -0.074, 0.226], [0.064, -0.074, 0.219]], 0.024, { upright: true });
  // A single plaid throw wraps the round bolster and drops outside the arm. Stop short of the upright.
  const arc = r => Array.from({ length: 13 }, (_, i) => {
    const angle = i * Math.PI / 12;
    return [r * Math.cos(angle), r * Math.sin(angle)];
  });
  const hem = [[0.099, -0.32], [0.115, -0.32], ...arc(0.115), ...arc(0.099).reverse()];
  a.slab(hem, 0.226, [0.382, -0.055, 0.493], 'plaid');
  a.box([0.018, 0.226, 0.018], [0.489, -0.168, 0.178], 'linen');
}

function monitor(m) {
  m.box([0.18, 0.11, 0.015], [0, 0, 0], 'metal');
  m.box([0.035, 0.03, 0.1], [0, 0.01, 0], 'metal');
  m.box([0.54, 0.03, 0.33], [0, 0, 0.08], 'metal', { bevel: 0.014, soft: true });
  m.box([0.49, 0.006, 0.28], [0, -0.016, 0.105], 'screen');
  m.box([0.49, 0.007, 0.035], [0, -0.016, 0.35], 'blue');
  m.box([0.22, 0.005, 0.06], [-0.1, -0.019, 0.27], 'lace');
  m.box([0.22, 0.005, 0.06], [0.1, -0.019, 0.19], 'peri');
  m.box([0.16, 0.005, 0.045], [-0.13, -0.019, 0.125], 'lace');
}

function buildDesk(set, shift) {
  const z = set.zone('zone_desk');
  // Bookcase and artwork share the bay between the mirror post and the sloping entry wall.
  const [dx, dy] = PLACES.desk.seat, [sx, sy] = PLACES.sofa.seat;
  const deskY = dy + 0.67, shelfX = dx + 0.07;
  seascape(z.at([shelfX, 2.2, 1.565]).in(scale(0.68)));
  const mat = z.at([2.61, -0.72, 0]);
  mat.box([2.49, 1.92, 0.009], [0, 0, 0], 'tan');
  mat.box([2.41, 1.84, 0.012], [0, 0, 0], 'living');
  for (const side of [-1, 1]) {
    mat.box([2.41, 0.036, 0.014], [0, side * 0.84, 0], 'velvet');
    mat.box([2.41, 0.016, 0.015], [0, side * 0.798, 0], 'gold');
  }
  const s = z.at([shelfX, deskY + 0.455, 0]).in(scale(0.9));                                                        // bookshelf
  s.box([1.5, 0.03, 1.25], [0, 0.135, 0], 'wood_dark');
  for (const sx of [-1, 1]) s.box([0.04, 0.3, 1.25], [sx * 0.73, 0, 0], 'wood');
  for (const zh of [0.0, 0.58, 0.9]) s.box([1.42, 0.28, 0.03], [0, 0, zh], 'wood');
  s.box([1.58, 0.34, 0.046], [0, 0, 1.25], 'wood_dark');
  s.box([1.62, 0.36, 0.025], [0, 0, 1.296], 'wood_light');
  s.box([1.54, 0.012, 0.014], [0, -0.173, 1.258], 'gold');
  for (const x of [-0.73, 0.73]) {
    s.box([0.068, 0.035, 1.25], [x, -0.16, 0], 'wood_dark');
    s.box([0.028, 0.012, 0.629], [x, -0.182, 0.59], 'wood_light');
  }
  for (const [x, z0] of [[0.145, 0.93], [-0.25, 0.61]]) s.box([0.025, 0.26, 0.315], [x, 0, z0], 'wood');
  s.slab(roundedTop(1.48, 0.205, 0.16), 0.042, [0, 0.142, 1.305], 'wood_dark');
  s.slab(roundedTop(1.36, 0.167, 0.137), 0.012, [0, 0.101, 1.31], 'wood_light');
  props.books(s.at([0, -0.03, 0.93]), -0.68, 0.12);
  props.whale(s, 0.32, 'blue', [0.42, 0.0, 1.005], { upright: true, th: 0.07 });
  props.books(s.at([0, -0.03, 0.61]), -0.1, 0.68);
  props.flowers(s.at([-0.42, -0.03, 0.61]), 0.8);
  props.ivyPot(s.at([-0.58, -0.075, 1.321]), 0.67, { s: 1.05, spread: 0.064, overhang: 0.16 });
  props.books(s.at([0.3, 0, 1.321]), 0.0, 0.3);
  props.bookStack(s.at([-0.05, 0, 1.321]));

  // Center the equipment and chair on the knee space between the left legs and the drawer unit.
  const d = z.at([dx + 0.15, deskY, 0]);                                                        // desk
  d.box([1.1, 0.54, 0.045], [0, 0, 0.5], 'wood', { bevel: 0.015, soft: true });
  props.cabinet(d.at([0.33, 0, 0]), 0.4, 0.46, 0.5, [[0.16, 1, 'bar'], [0.15, 1, 'bar'], [0.15, 1, 'bar']]);
  for (const sy of [-1, 1]) d.lathe([[0, 0], [0.02, 0], [0.03, 0.5], [0, 0.5]], [-0.47, sy * 0.2, 0], 'wood', { segs: 8 });
  d.box([0.62, 0.02, 0.26], [-0.19, 0.23, 0.22], 'wood');
  const work = z.at([dx, deskY, 0.545]);
  monitor(work.at([0, 0.155, 0]));
  work.box([0.39, 0.135, 0.018], [0, -0.088, 0], 'cream');
  for (let row = 0; row < 3; row++) {
    work.box([0.335, 0.022, 0.006], [0, -0.06 - row * 0.033, 0.018], row === 2 ? 'welting' : 'steel');
  }
  const mouse = base => base.ball(0.029, [0.253, -0.095, 0.012], 'cream', [0.8, 1.2, 0.5], { detail: 1 });
  if (shift == null) mouse(work);
  const phone = d.at([0.242, 0.079, 0.545], 0.16);
  phone.box([0.11, 0.08, 0.03], [0, 0, 0], 'navy');
  phone.box([0.09, 0.014, 0.17], [0, 0, 0.025], 'metal');
  phone.box([0.075, 0.004, 0.14], [0, -0.008, 0.04], 'screen');
  phone.box([0.05, 0.003, 0.025], [0, -0.011, 0.125], 'lace');
  props.flowers(d.at([0.433, 0.146, 0.545]), 0.65);
  const f = z.at([4.145, 1.105, 0]);                                                      // flowers beside the desk
  props.stool(f);
  f.cyl(0.11, 0.006, [0, 0, 0.33], 'lace', { segs: 16 });
  props.flowers(f.at([0, 0, 0.336]));
  const pens = d.at([-0.487, 0.012, 0.545]);
  pens.cyl(0.032, 0.07, [0, 0, 0], 'indigo', { segs: 12 });
  ['gold', 'blue', 'cream'].forEach((mat, i) => pens.put(gBox(0.008, 0.008, 0.1), mat, [0.012 * (i - 1), 0, 0.025], 0, tiltY(0.2 * (i - 1))));
  props.chair(z.at([dx, dy + (shift ?? 0), 0], Math.PI), 'plaid', true);
  armchair(z.at([sx, sy + 0.157, 0]));
  const o = z.at([sx - 0.22, -1.37, 0]);
  o.lathe([[0, 0.035], [0.2, 0.035], [0.245, 0.08], [0.245, 0.2], [0.2, 0.24], [0, 0.24]], [0, 0, 0], 'plaid');
  o.cyl(0.248, 0.023, [0, 0, 0.075], 'indigo');
  o.cyl(0.248, 0.012, [0, 0, 0.189], 'honey');
  o.cyl(0.025, 0.011, [0, 0, 0.24], 'navy', { segs: 12 });
  for (let i = 0; i < 4; i++) {
    const ang = Math.PI / 4 + i * Math.PI / 2;
    o.cyl(0.025, 0.045, [0.15 * Math.cos(ang), 0.15 * Math.sin(ang), 0], 'wood_dark', { segs: 8 });
  }

  const t = z.at([2.84, -0.18, 0]);                                                        // side table + lamp
  t.cyl(0.1, 0.02, [0, 0, 0], 'wood');
  t.lathe([[0, 0], [0.03, 0], [0.02, 0.2], [0.035, 0.4], [0, 0.4]], [0, 0, 0], 'wood', { segs: 10 });
  t.lathe([[0, 0], [0.18, 0], [0.19, 0.015], [0.18, 0.03], [0, 0.03]], [0, 0, 0.4], 'wood');
  props.lamp(t.at([-0.02, 0.066, 0.43], -0.86), 1.05, true);
  props.bookStack(t.at([0.04, -0.09, 0.43]), 2);
  if (shift != null) {
    const keys = z.at([dx,deskY,.569]);
    for (let r=0;r<3;r++) for (let i=0;i<11;i++) {
      keys.box([.025,.017,.002],[(i-5)*.03,-.06-.033*r,0],i===10?'gold':r===2?'navy_light':'velvet');
    }
    mouse(work);
    mouse(set.zone('mouse').at([dx,deskY,0.545]));
  }
}

// ---------------------------------------------------------------- zone: mirror

function buildMirror(set) {
  const z = set.zone('zone_mirror');
  const m = z.at([1.75, 2.2, 0]), base = 0.09;
  m.box([0.98, 0.28, 0.09], [0, -0.15, 0], 'cream');
  m.box([1.0, 0.29, 0.02], [0, -0.15, 0.075], 'gold');
  const oval = (rx, rz) => ellipse(rx, rz, 0, 0.95, 32);                                  // the glass is an upright oval
  m.put(gFrame(oval(0.47, 0.88), oval(0.33, 0.73), 0.11), 'cream', [0, -0.02, base]);
  m.put(gFrame(oval(0.37, 0.77), oval(0.32, 0.72), 0.014), 'gold', [0, -0.13, base]);
  m.put(gFrame(oval(0.49, 0.9), oval(0.455, 0.865), 0.05), 'indigo', [0, -0.04, base]);
  m.slab(oval(0.33, 0.73), 0.03, [0, -0.07, base], 'glass');
  for (const [x, zc] of [[-0.33, 0.33], [0.33, 0.33], [-0.33, 1.57], [0.33, 1.57]]) m.ball(0.06, [x, -0.1, base + zc], 'indigo', [1, 0.6, 1]);
  props.mirrorCrown(m.at([0, -0.075, base + 1.8]), 0.4);
  for (const sx of [-1, 1]) {
    m.box([0.16, 0.14, 0.24], [sx * 0.37, -0.085, base], 'indigo', { bevel: 0.045, soft: true });
    m.ball(0.045, [sx * 0.37, -0.13, base + 0.27], 'gold', [1, 1, 1], { detail: 1 });
    m.ball(0.035, [sx * 0.48, -0.1, base + 0.95], 'gold', [1, 1, 1], { detail: 1 });
  }
  m.box([0.16, 0.05, 0.1], [0.42, -0.14, 0.98], 'gold', { bevel: 0.02, soft: true });     // latch: the lock hangs here
  m.ring(0.03, 0.008, [0.42, -0.17, 0.98], 'gold');

  props.roundRug(z.at([1.75, 1.6, 0]), 0.5);
  props.sconce(z.at([1.2, 2.11, 1.45]));
  props.ivyPot(z.at([1.2, 2.06, 2.2]), 0.75, { s: 1.1, spread: 0.12 });                   // trailing down from the top beam
}

/** A print shares the same padded atlas and lighting as its wooden frame. */
function seascape(z) {
  z.box([1.28, 0.05, 0.88], [0, -0.025, 0], 'wood_dark');
  z.box([1.2, 0.015, 0.8], [0, -0.055, 0.04], 'gold');
  z.box([1.165, 0.01, 0.77], [0, -0.065, 0.055], 'linen');
  z.box([1.1, 0.014, 0.7], [0, -0.075, 0.09], 'print_whale');
}

// Angle follows the same foot position as the walk. No independent clock or idle frames.
const entryFrame = wallFrame(P5, P4);
const entryCenter = new Vector3(ENTRY.x, 0, 0).applyMatrix4(entryFrame);
export const hinge = new Vector3(ENTRY.x - ENTRY.width / 2, -0.07, 0).applyMatrix4(entryFrame);
export const OPEN_ANGLE = -110 * Math.PI / 180;
export function doorAngle(at, crossing, reduced) {
  if (!crossing) return 0;
  const dx = at.x - entryCenter.x, dy = at.y - entryCenter.y;
  const inside = dx * (P4[1]-P5[1]) < dy * (P4[0]-P5[0]);
  // Leave the inward swing and her feet clear in both directions.
  const distance = Math.hypot(dx,dy);
  const progress = inside ? (1.46 - distance) / 0.42 : (1.08 - distance) / 0.62;
  const t = Math.min(1, Math.max(0, progress));
  return t ? OPEN_ANGLE * (reduced ? 1 : t*t*(3-2*t)) : 0;
}

function buildEntry(set) {
  const base = set.zone('shell').in(wallFrame(P5, P4));
  const r = set.zone('entryWall').in(wallFrame(P5, P4));                                      // +x = toward the front
  const { x, width, height } = ENTRY;
  r.put(gFrame(arch(width + 0.16, height + 0.08), arch(width, height), 0.07), 'wood_dark', [x,0,0]);
  const door = set.zone('entryDoor').in(wallFrame(P5, P4)).at([x,0,0]);
  props.archedDoor(door.at([0,0,0.047]), width - 0.012, height - 0.053, 'navy', 'navy_light');
  const fan = Array.from({ length: 13 }, (_, i) => [0.25 * Math.cos(Math.PI * i / 12), 0.25 * Math.sin(Math.PI * i / 12)]);
  door.slab(fan, 0.076, [0, 0.018, 1.3], 'cream');
  door.slab(fan.map(([x, y]) => [x * 0.86, y * 0.86]), 0.08, [0, 0.02, 1.3], 'glass');
  for (let i = 1; i < 4; i++) door.put(gBox(0.02, 0.088, 0.22), 'cream', [0, -0.02, 1.3], 0, tiltY(Math.PI * i / 4 - Math.PI / 2));
  const threshold = base.at([x, 0, 0]);
  threshold.box([0.9, 0.2, 0.04], [0, -0.1, 0], 'wood_dark');                                  // threshold
  const mat = threshold.at([0, -0.45, 0]);
  for (const sx of [-1, 1]) props.scallops(mat, [sx * 0.36, -0.2, 0], [sx * 0.36, 0.2, 0], 0.035);
  mat.box([0.7, 0.44, 0.012], [0, 0, 0], 'cream');
  mat.box([0.6, 0.34, 0.016], [0, 0, 0], 'indigo');
  props.whale(mat, 0.3, 'cream', [0, 0, 0.016]);

  r.box([0.46, 0.03, 0.06], [1.42, -0.015, 1.25], 'wood_dark');                           // hooks, coat, umbrella
  for (const x of [1.27, 1.42, 1.57]) {
    r.box([0.02, 0.06, 0.02], [x, -0.05, 1.26], 'gold');
    r.ball(0.018, [x, -0.085, 1.27], 'gold', [1, 1, 1], { detail: 1 });
  }
  r.box([0.24, 0.08, 0.46], [1.3, -0.08, 0.8], 'navy', { bevel: 0.035, soft: true });
  r.box([0.25, 0.085, 0.06], [1.3, -0.08, 0.8], 'cream', { bevel: 0.02, soft: true });
  r.box([0.18, 0.09, 0.07], [1.3, -0.08, 1.2], 'cream', { bevel: 0.025, soft: true });
  r.lathe([[0, 0], [0.035, 0.08], [0.05, 0.55], [0, 0.6]], [1.57, -0.09, 0.62], 'indigo', { segs: 10 });
  r.ring(0.03, 0.008, [1.57, -0.09, 0.6], 'wood_dark', Math.PI, 2 * Math.PI);

  const s = base.at([1.45, -0.17, 0]);                                                       // shoe rack
  for (const sx of [-1, 1]) s.box([0.03, 0.3, 0.36], [sx * 0.29, 0, 0], 'wood');
  for (const zh of [0.04, 0.2, 0.36]) s.box([0.6, 0.3, 0.025], [0, 0, zh], 'wood');
  for (const [x, zh, m] of [[-0.16, 0.065, 'navy'], [0.02, 0.065, 'navy'], [-0.12, 0.225, 'cream'], [0.06, 0.225, 'cream'], [0.2, 0.065, 'tan']]) {
    s.box([0.09, 0.2, 0.06], [x, -0.02, zh], m, { bevel: 0.025, soft: true });
    s.box([0.085, 0.09, 0.05], [x, 0.04, zh + 0.03], m, { bevel: 0.02, soft: true });
  }
  props.basket(s.at([0.05, 0, 0.385]), 0.3, 0.22, 0.14);

  const p = set.zone('shell').at([4.25, -1.75, 0]);                                       // plant stand, front right
  p.box([0.3, 0.3, 0.42], [0, 0, 0], 'wood');
  p.box([0.26, 0.012, 0.3], [0, -0.152, 0.06], 'wood_light');
  p.box([0.35, 0.35, 0.035], [0, 0, 0.42], 'wood_dark');
  props.plant(p.at([0, 0, 0.455]), 1.5);
}

/**
 * What your cut-away view leaves open, so that from inside she is in a closed room: the front walls, the sloping wall
 * tops made up to full height and a ceiling. All of it is the group `enclosure`, which
 * the page puts on the stage's inside layer: only her eyes see it.
 */
function buildEnclosure(set) {
  const group = 'enclosure', top = H + 0.12;
  for (const [a, b] of [[F0, F1], [F1, P5], [P0, F0]]) wall(set, a, b, H, H, 'wall', 'wood_dark', group);
  // Above the low and sloping walls, up to the ceiling.
  for (const [a, b, hB, hA] of [[P1, P0, H_KITCHEN_FRONT, H], [P5, P4, H, H_DOOR_FRONT]]) {
    const hx = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
    set.zone(group).in(wallFrame(a, b)).put(gWall(-hx, hx, 0, T, hB + 0.12, top, hA + 0.12, top), 'wall');
  }
  const z = set.zone(group);
  // Full-height posts where your view has short ones, starting where those stop.
  for (const [[x, y], from] of [[[F0[0] + 0.12, F0[1] + 0.12], 0.51], [[F1[0] - 0.12, F1[1] + 0.12], 0.51], [P0, H_KITCHEN_FRONT + 0.18], [P5, H_DOOR_FRONT + 0.18]]) {
    z.box([0.22, 0.22, top + 0.06 - from], [x, y, from], 'beam');
  }
  z.put(gPrism(FOOTPRINT, 0.08), 'wall_low', [0, 0, top]);
  for (const x of [-1.0, 1.2, 3.4]) z.box([0.16, 4.4, 0.12], [x, 0.0, top - 0.12], 'beam');   // ceiling beams, front to back
}

export function buildRoom(set, shift, cooking = false) {
  props.stool(set.zone('thing_stool'), 0.15, 0.3);            // built at the origin: the routine moves it about
  pot(set, cooking ? FRONT : BURNER);
  buildShell(set);
  buildBed(set);
  if (cooking) lowKitchen(set); else buildKitchen(set);
  buildTable(set);
  buildDesk(set, shift);
  buildMirror(set);
  buildEntry(set);
  buildEnclosure(set);
}
