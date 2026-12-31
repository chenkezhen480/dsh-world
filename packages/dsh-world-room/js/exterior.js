// The complete house is a second view of the same footprint. It is built only on a visit to the garden.
import { BufferGeometry, Float32BufferAttribute } from "cottage/vendor/three/build/three.module.js";
import { arch, gBox, offsetPolygon, tiltX, tiltY, wallFrame } from "cottage/js/kit.js";
import { FOOTPRINT } from "cottage/js/room.js";
import { stars, whale } from "cottage/js/props.js";
import { rngFrom } from "cottage/js/world.js";
import { boardView } from "cottage/js/weatherBoard.js";
import { foliage } from "cottage/js/outdoor.js";

// In room coordinates. Azimuth starts at south and turns east, elevation is above the horizon.
export const GARDEN_VIEWS = {
  weather: boardView,
  yard:   { target: [0.7, 0.7, 0.55], zoom: 0.57, azimuth: 0, elevation: 35 },
  house:  { target: [0.55, -0.84, 1.00], zoom: 0.66, azimuth: 19, elevation: 33 },
  cherry: { target: [-5.62, 2.96, 1.55], zoom: 0.80, azimuth: 10, elevation: 38 },
  swing:  { target: [-5.99, 2.33, 1.12], zoom: 1.70, azimuth: 10, elevation: 39 },
  apple:  { target: [7.39, 5.63, 1.02], zoom: 1.51, azimuth: 32, elevation: 32 },
  garden: { target: [3.12, -3.65, 0.12], zoom: 2.12, azimuth: -15, elevation: 40 },
  bench:  { target: [-5.58, -3.2, 0.38], zoom: 1.61, azimuth: 12, elevation: 33 },
  line:   { target: [6.04, 5.26, 1.14], zoom: 1.28, azimuth: 19, elevation: 35 },
  gate:   { target: [8.57, 0.48, 0.8], zoom: 1.53, azimuth: -29, elevation: 37 },
};

const EAVE = 2.24, PEAK = 3.84;
const mix = (a, b, t) => a.map((v, i) => v + t * (b[i] - v));

function quad(z, a, b, c, d, color) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
  geometry.computeVertexNormals();
  z.put(geometry, color);
}

// Rows of staggered slate. Each section tapers from the existing wall to its part of the ridge.
function roof(z, rng) {
  const edge = offsetPolygon(FOOTPRINT, 0.27).map(([x,y]) => [x,y,EAVE]);
  const ridge = [-2.14, 3.22, 3.22, 3.22, -1.07, -2.14, -2.14].map(x => [x,0,PEAK]);
  const face = z.fused(), tiles = ['slate', 'slate', 'slate_light', 'slate', 'slate_mid'];
  for (let i = 0; i < edge.length; i++) {
    const j = (i + 1) % edge.length;
    const a = edge[i], b = edge[j], c = ridge[j], d = ridge[i];
    const xy = (t, u) => mix(mix(a, d, t), mix(b, c, t), u);
    quad(face, a, b, c, d, 'slate_deep');
    for (let row = 0; row < 9; row++) {
      const t0 = row / 9, t1 = (row + 0.985) / 9;
      const [x0,y0] = xy(t0, 0), [x1,y1] = xy(t0, 1);
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 0.42));
      for (let tile = 0; tile < n; tile++) {
        const shift = row % 2 ? 0.36 : -0.08;
        const left = tile === 0 ? 0 : (tile + shift + 0.012) / n;
        const right = tile === n - 1 ? 1 : (tile + shift + 0.988) / n;
        const top = [xy(t1, left), xy(t1, right)];
        const low = [xy(t0, left), xy(t0, right)];
        for (const v of top) v[2] += 0.015;
        for (const v of low) v[2] += 0.062;
        quad(face, low[0], low[1], top[1], top[0], rng.pick(tiles));
        quad(face, xy(t0, left), xy(t0, right), low[1], low[0], 'slate_deep');
      }
    }
    const run = Math.hypot(d[0]-a[0], d[1]-a[1]);
    const hip = z.at(a, Math.atan2(d[1]-a[1], d[0]-a[0]));
    hip.cyl(0.076, Math.hypot(run, PEAK-EAVE)+0.06, [0,0,0.036], 'slate_light',
      { segs: 8, tilt: tiltY(Math.atan2(run, PEAK-EAVE)) });
  }
  z.cyl(0.105, 5.52, [-2.22, 0, PEAK+0.04], 'slate_mid', { tilt: tiltY(Math.PI/2), segs: 12 });
  for (const [growth, height, base, mat] of [[0.2,0.125,2.065,'walnut'], [0.26,0.035,2.18,'gold'], [0.29,0.077,2.214,'slate_deep']]) {
    z.plate(offsetPolygon(FOOTPRINT, growth), height, [0,0,base], mat);
  }
}

function gable(z, r, h, depth) {
  const slope = Math.hypot(r, h), pitch = Math.atan2(h, r);
  z.slab([[-r,0],[r,0],[0,h]], depth, [0,depth,0], 'wall');
  z.box([r*2,0.12,0.106], [0,-0.053,0], 'walnut');
  for (const side of [-1,1]) {
    const e = z.at([0,0,h]).in(tiltY(side*pitch));
    e.box([slope+0.19,depth+0.19,0.113], [side*slope/2,depth/2-0.058,0], 'slate_deep');
    for (let k = 0; k < 6; k++) {
      e.box([slope/6+0.042, depth+0.166, 0.052], [side*(k+0.5)*slope/6,depth/2-0.06,0.122-k*0.003],
        k%2 ? 'slate_mid' : 'slate_light');
    }
    e.box([slope+0.12,0.066,0.095], [side*slope/2,-0.156,-0.08], 'walnut');
    e.box([slope+0.115,0.022,0.03], [side*slope/2,-0.193,-0.016], 'honey');
  }
}

function chimney(z) {
  z.box([0.57,0.55,1.31], [0,0,0], 'brick');
  for (let i=0; i<6; i++) {
    z.box([0.58,0.56,0.022], [0,0,0.38+i*0.162], 'tan');
    z.box([0.018,0.014,0.146], [i%2 ? -0.085 : 0.095,-0.277,0.4+i*0.162], 'tan');
  }
  z.box([0.69,0.65,0.102], [0,0,1.29], 'walnut');
  z.box([0.74,0.7,0.07], [0,0,1.392], 'sand');
  for (const x of [-0.152,0.152]) {
    z.cyl(0.113,0.196,[x,0,1.46],'brick',{segs:10});
    z.cyl(0.138,0.062,[x,0,1.63],'walnut',{segs:10});
    z.cyl(0.099,0.01,[x,0,1.691],'slate_deep',{segs:10});
  }
}

function planter(z, rng, w, pink) {
  z.box([w,0.258,0.185], [0,-0.128,0], 'wood');
  z.box([w+0.07,0.285,0.044], [0,-0.13,0.154], 'walnut');
  for (const x of [-0.36*w,0.36*w]) z.box([0.042,0.275,0.18], [x,-0.13,0.004], 'gold');
  const clump = z.fused();
  for (let i=0; i<Math.round(w*8); i++) {
    const x = -w/2 + (i+0.5)*0.125;
    foliage(clump, [x,-0.16,0.23], [0.129,0.118,0.104], rng.pick(['leaf_dark','leaf','pine']));
    const h = rng.between(0.26,0.365);
    foliage(clump, [x,-0.22,h], [0.075,0.078,0.07], rng.pick(pink ? ['blossom','cream','rose'] : ['peri','blue','cream']));
    if (i%3 === 0) for (let j=0; j<3; j++)
      foliage(clump, [x+0.035*(j%2),-0.29,0.18-j*0.07], [0.066,0.046,0.068], j%2 ? 'leaf' : 'leaf_dark');
  }
}

function windowBay(z, rng, w, pink = false) {
  const h = 1.235;
  z.slab(arch(w+0.155,h+0.105), 0.075, [0,0,0], 'walnut');
  z.slab(arch(w+0.078,h+0.047), 0.018, [0,-0.074,0.018], 'honey');
  z.slab(arch(w,h), 0.018, [0,-0.092,0.035], 'shade');
  for (const side of [-1,1]) {
    const x = side * (w/2+0.239);
    z.box([0.288,0.067,0.91], [x,-0.036,0.016], 'slate_deep');
    for (let i=0; i<6; i++) z.box([0.251,0.04,0.106], [x,-0.077,0.096+i*0.131], 'slate_light');
    z.box([0.041,0.032,h-0.067*w-0.006], [side*w*0.251,-0.114,0.05], 'walnut');
  }
  z.box([0.052,0.046,h], [0,-0.116,0.03], 'walnut');
  for (const at of [0.417,0.83]) z.box([w,0.048,0.041], [0,-0.116,at], 'walnut');
  z.box([w+0.32,0.21,0.066],[0,-0.092,-0.026],'wood_light');
  planter(z.at([0,-0.102,-0.181]),rng,w+0.17,pink);
}

function trellis(z, rng) {
  for (const x of [-0.358,0,0.358]) z.box([0.035,0.034,1.477],[x,-0.021,0.247],'wood_light');
  for (let j = 0; j < 6; j++) z.box([0.906,0.043,0.031],[0,-0.049,0.384+j*0.243],'wood_dark');
  const vine = z.fused();
  for (let i = 0; i < 29; i++) {
    const x = 0.337*Math.sin(i*0.326), y = rng.between(-0.14,-0.098), h=0.154+i*0.061;
    foliage(vine, [x,y,h],[0.136,0.114,0.156],rng.pick(['forest','leaf','leaf_light']),i);
    if (i%3===0) foliage(vine,[x+0.047,y-0.091,h+0.064],[0.091,0.074,0.083],i%2?'rose':'blossom');
  }
  planter(z.at([0,-0.061,-0.079]),rng,0.896,true);
}

function entrance(z) {
  // The right hand wall has the same door opening and threshold as the cutaway.
  z.slab(arch(1.08,1.79),0.097,[0,0,0],'walnut');
  z.slab(arch(0.96,1.71),0.028,[0,-0.096,0],'honey');
  z.slab(arch(0.87,1.66),0.034,[0,-0.122,0],'slate');
  for (const x of [-0.188,0.188]) z.box([0.303,0.025,0.579],[x,-0.165,0.126],'slate_mid');
  z.disc(0.292,0.036,[0,-0.156,1.158],'gold');
  z.disc(0.244,0.017,[0,-0.19,1.158],'shade');
  z.box([0.48,0.035,0.035],[0,-0.215,1.14],'walnut');
  z.box([0.035,0.035,0.49],[0,-0.215,0.91],'walnut');
  z.ball(0.056,[0.32,-0.206,0.775],'honey');
  z.box([1.45,0.46,0.147],[0,-0.195,-0.147],'wood');
  z.box([1.61,0.759,0.139],[0,-0.35,-0.284],'stone');
  for (const side of [-1,1]) {
    z.box([0.113,0.105,1.79],[side*0.675,-0.332,0],'wood_dark');
    z.box([0.169,0.165,0.265],[side*0.675,-0.332,0],'walnut');
    z.box([0.177,0.165,0.047],[side*0.675,-0.332,0.249],'gold');
  }
  z.put(gBox(1.83,0.715,0.109),'slate',[0,-0.276,1.916],0,tiltX(0.319));
  z.box([1.86,0.102,0.086],[0,-0.634,1.798],'walnut');
  z.box([0.032,0.03,0.106],[0,-0.588,1.706],'walnut');
  z.lathe([[0,0],[0.081,0.048],[0.107,0.178],[0.046,0.239],[0,0.239]],[0,-0.588,1.47],'shade',{segs:8});
  z.cyl(0.12,0.065,[0,-0.588,1.642],'gold',{r2:0.044,segs:8});
  z.cyl(0.089,0.041,[0,-0.588,1.486],'walnut',{segs:8});
}

export function buildExterior(set) {
  const z = set.zone('exterior'), rng = rngFrom(4168);
  z.plate(offsetPolygon(FOOTPRINT,0.11),2.19,[0,0,0],'wall');
  z.plate(offsetPolygon(FOOTPRINT,0.192),0.303,[0,0,-0.3],'stone_dark');
  z.plate(offsetPolygon(FOOTPRINT,0.214),0.08,[0,0,-0.025],'walnut');
  const sides = FOOTPRINT.map(([x,y],i) => {
    const a = FOOTPRINT[i], b = FOOTPRINT[(i+1)%FOOTPRINT.length];
    const wall = z.in(wallFrame(a,b)).at([0,0.109,0],Math.PI);
    const span = Math.hypot(b[0]-x,b[1]-y);
    z.box([0.33,0.33,2.18],[x,y,0],'beam');
    wall.box([span+0.15,0.061,0.167],[0,-0.026,0.051],'beam');
    wall.box([span+0.12,0.055,0.065],[0,-0.025,1.943],'wood_dark');
    return wall;
  });
  const front = sides[0];
  for (const x of [-3.945,-2.22,-0.86,1.37,3.893]) front.box([0.121,0.104,2.1],[x,-0.039,0],'beam');
  for (const x of [-3.08,0.223,2.59]) windowBay(front.at([x,0,0.508]),rng,x < 0 ? 0.813 : 1.185,x>1);
  // A relief rather than another doorway under the little front gable.
  const plaque = front.at([-1.54,-0.04,1.171]);
  plaque.disc(0.457,0.071,[0,0,0],'walnut',32);
  plaque.disc(0.418,0.03,[0,-0.07,0],'honey',32);
  plaque.disc(0.37,0.027,[0,-0.098,0],'slate',32);
  whale(plaque,0.57,'cream',[0,-0.127,0],{ upright:true, th:0.019 });
  stars(plaque,[[0.135,-0.13,-0.193],[-0.19,-0.13,0.193]],0.043,{upright:true});
  planter(front.at([-1.54,-0.09,0.331]),rng,1.125,true);
  windowBay(sides[2].at([1.014,0,0.517]),rng,0.825);
  trellis(sides[1],rng);
  trellis(sides[6],rng);
  entrance(sides[2].at([-0.55,0,0]));
  for (const x of [-1.14,1.21]) windowBay(sides[3].at([x,0,0.505]),rng,1.087,true);
  windowBay(sides[4].at([0,0,0.505]),rng,0.786);
  windowBay(sides[5].at([0,0,0.505]),rng,1.18);
  roof(z,rng);
  const loft = front.at([-1.54,-0.278,2.096]);
  gable(loft,1.519,1.656,1.94);
  loft.disc(0.398,0.082,[0,-0.01,0.64],'walnut',36);
  loft.disc(0.336,0.032,[0,-0.092,0.64],'gold',36);
  loft.disc(0.287,0.019,[0,-0.122,0.64],'shade',32);
  for (const angle of [0, Math.PI/2]) loft.put(gBox(0.043,0.028,0.573),'walnut',
    [-0.286*Math.sin(angle),-0.15,0.64-0.286*Math.cos(angle)],0,tiltY(angle));
  stars(loft,[[0,-0.048,1.235]],0.117,{upright:true,mat:'gold'});
  const dormer = front.at([1.28,0.497,2.821]);
  dormer.box([1.208,1.079,0.726],[0,0.535,-0.282],'wall');
  gable(dormer.at([0,0,0.424]),0.715,0.622,1.294);
  for (const x of [-0.236,0.236]) {
    dormer.slab(arch(0.429,0.56),0.052,[x,-0.012,0.074],'walnut');
    dormer.slab(arch(0.318,0.475),0.026,[x,-0.064,0.104],'shade');
    dormer.box([0.326,0.026,0.033],[x,-0.099,0.292],'walnut');
  }
  dormer.box([1.31,0.175,0.087],[0,-0.053,0.028],'wood_dark');
  chimney(z.at([2.916,0.405,2.975]));
  const vane = z.at([-2.004,0,3.883]);
  vane.cyl(0.022,0.687,[0,0,0],'gold',{segs:8});
  vane.ball(0.086,[0,0,0.172],'walnut');
  vane.box([0.971,0.046,0.042],[0,0,0.318],'gold');
  vane.slab([[-0.579,0.339],[-0.388,0.248],[-0.388,0.432]],0.05,[0,0.026,0],'honey');
  whale(vane,0.674,'gold',[0,0,0.608],{upright:true,th:0.079});
  vane.ball(0.043,[0,0,0.798],'honey');
}
