// What stands outside: one drawing per kind of thing world.js places. Every drawing is at the origin of the Zone it is
// given (already moved to the thing's spot and turned by its rot); its look follows from its id, so a chunk that is
// dropped and built again looks the same.
import { IcosahedronGeometry, Matrix4, OctahedronGeometry } from "cottage/vendor/three/build/three.module.js";
import { PLACES } from "cottage/js/places.js";
import { GROUND, HOUSE, rngFrom, textSeed, yardThing } from "cottage/js/world.js";
import { createSet, tiltX, tiltY } from "cottage/js/kit.js";

const TAU = 2 * Math.PI;
/** The garden bed's greens: leaf size and fruit for each stage; 'kept' is the bed while she does not live here. */
const CROP = {
  kept: { leaf: 0.11, flowers: true },
  empty: { leaf: 0 },
  sprout: { leaf: 0.045 },
  growing: { leaf: 0.102 },
  ripe: { leaf: 0.11, ready: true },
};

// Shared low-poly shapes, cloned because Zone bakes transforms into each part.
const CLUSTER = new IcosahedronGeometry(1, 0);
const LEAF = new OctahedronGeometry(1, 0);
for (const shape of [CLUSTER, LEAF]) shape.setAttribute('normal', shape.attributes.position.clone());

export function foliage(z, at, scale, color, angle = 0) {
  z.put(CLUSTER.clone().scale(...scale), color, at, angle);
}
function leaf(z, at, scale, color, angle) {
  z.put(LEAF.clone().scale(...scale), color, at, angle);
}
function blossom(z, x, y, h, r, color, angle = 0) {
  for (let i=0; i<5; i++) {
    const a = angle + i * TAU / 5;
    leaf(z, [x+Math.cos(a)*r*0.54, y+Math.sin(a)*r*0.54, h], [r*0.72,r*0.47,r*0.33], color, a);
  }
  foliage(z,[x,y,h+r*0.21],[r*0.38,r*0.38,r*0.28],'honey');
}

// A pair of hanging fruits and pointed leaves keep the vine legible beside the round heads of lettuce.
function tomato(plant, ripe, dry, rng) {
  const h = rng.between(0.22, 0.3) * (dry ? 0.7 : 1);
  const green = dry ? 'leaf_dry' : 'green_dark';
  branch(plant, [0, 0, 0], [0, 0, h], 0.014, 0.009, green);
  for (let j = 0; j < 5; ++j) {
    const sprig = plant.at([0, 0, h * (0.19 + j * 0.19)], 2.4 * j).in(tiltY(dry ? 0.36 : -0.35));
    leaf(sprig, [0.066, 0, 0], [0.09, 0.053, 0.021], dry ? green : j % 2 ? 'leaf' : 'leaf_light', 0);
  }
  for (const side of [-1, 1]) {
    const x = side * 0.064, y = -0.036, top = h * (side < 0 ? 0.68 : 0.96);
    branch(plant, [0, 0, top], [x, y, top], 0.009, 0.006, green);
    if (ripe) {
      foliage(plant, [x, y, top - 0.048], [0.056, 0.055, 0.054], 'apple');
      leaf(plant, [x, y, top], [0.044, 0.036, 0.017], green, side);
    } else {
      leaf(plant, [x, y, top], [0.025, 0.026, 0.019], dry ? green : 'yellow', side);
    }
  }
}

// Small trees seen beyond the fence stay inexpensive, even when many chunks are loaded.
function crown(z, rng, s, at, colors) {
  const c = z.fused();
  foliage(c, at, [0.96*s,0.93*s,0.867*s],colors[0]);
  for (let i=0; i<6; ++i) {
    const a = TAU*i/6 + rng.between(-0.28,0.28), r = rng.between(0.44,0.68)*s;
    foliage(c,[at[0]+Math.cos(a)*0.53*s,at[1]+Math.sin(a)*0.53*s,at[2]+rng.between(-0.21,0.29)*s],
      [r,r*0.91,r*0.84],rng.pick(colors),a);
  }
}

function trunk(z, s, h) {
  z.cyl(0.141*s,h,[0,0,-0.05],'bark',{r2:0.068*s,segs:7});
}

// Every limb is tapered between two branch points in the tree's own frame.
function branch(z, from, to, r, r2, color = 'bark') {
  const x = to[0] - from[0], y = to[1] - from[1], h = to[2] - from[2];
  const d = Math.hypot(x, y);
  z.at(from, Math.atan2(y, x)).cyl(r, Math.hypot(d, h), [0, 0, 0], color,
    { r2, segs: r > 0.1 ? 8 : r < 0.02 ? 3 : 6, tilt: tiltY(Math.atan2(d, h)) });
}

// The tree holds the hinge. The moving ropes and plank are one mesh with its origin at the hinge.
const [sx, sy, sz] = PLACES.swing.seat;
const SWING_LENGTH = 2.04, ROPE_X = 0.53;
const hinge = [sx, sy, sz + SWING_LENGTH];

function cherryTree(z, rng) {
  const wood = z.fused(), pink = z.fused(), petals = z.fused();
  function limb(nodes) {
    for (let i = 1; i < nodes.length; ++i) {
      const a = nodes[i-1], b = nodes[i];
      branch(wood, a.slice(0,3), b.slice(0,3), a[3], b[3], 'sakura_bark');
      // Cover the elbow where the next limb turns sharply.
      if (i < nodes.length - 1) foliage(wood, b.slice(0,3), [b[3]*1.12,b[3]*1.12,b[3]*1.12], 'sakura_bark');
    }
  }
  for (let i = 0; i < 6; i++) {
    const a = TAU * i / 6 + 0.15;
    limb([[-0.02,0,0.27,0.157],[0.51*Math.cos(a),0.55*Math.sin(a),-0.025,0.028]]);
  }
  const fork = [-0.2,-0.12,1.12,0.21], elbow = [0.22,0,1.91,0.151];
  limb([[0,0,-0.09,0.319],[-0.22,0.04,0.56,0.239],fork,elbow,[-0.16,0.25,2.77,0.116],
    [0.11,0.4,3.38,0.086],[-0.34,0.55,3.64,0.033]]);
  limb([fork,[-0.68,-0.1,1.74,0.142],[-1.51,0.04,1.99,0.09],[-1.98,0.04,2.61,0.042]]);
  limb([[-0.75,-0.08,1.76,0.106],[-0.91,0.61,2.53,0.084],[-1.39,0.63,3.12,0.03]]);
  limb([elbow,[1.11,-0.24,2.21,0.116],[1.43,-0.28,2.62,0.068],[1.81,-0.42,2.69,0.035]]);
  limb([[1.03,-0.2,2.19,0.076],[1.29,-0.85,2.53,0.054],[1.17,-1.31,2.66,0.04]]);
  limb([[-0.1,0.24,2.62,0.111],[0.76,0.57,2.88,0.081],[1.06,0.49,3.29,0.027]]);
  const [tx,ty] = yardThing('blossom').at, x = sx-tx, y = sy-ty, h = hinge[2]-GROUND;
  limb([fork,[-0.27,-0.71,1.89,0.166],[-0.62,-1.18,2.21,0.143],[x+0.29,y,h,0.121]]);
  limb([[x+0.86,y+0.02,h+0.21,0.054],[x+0.36,y,h,0.12],[x-0.47,y,h,0.094],
    [x-0.92,y,h+0.02,0.077],[x-1.16,y+0.02,h+0.41,0.035]]);
  limb([[x-0.23,y,h,0.087],[x-0.49,y+0.35,h+0.44,0.054],[x-0.99,y+0.3,h+0.64,0.019]]);
  for (const side of [-1,1]) {
    for (const off of [-0.041,0,0.041]) {
      z.cyl(0.135,0.039,[x+side*ROPE_X+off-0.019,y,h],'tan',{segs:10,tilt:tiltY(Math.PI/2)});
    }
  }

  // Broken, overlapping fans, broader than they are tall. Leave windows onto the dark limbs.
  const fans = [
    [-1.89,0.02,2.46,0.74,0.56],[-1.15,0.62,3.07,0.92,0.69],[-0.48,0.53,3.59,1.08,0.8],
    [0.67,0.43,3.31,0.81,0.56],[1.43,-0.42,2.69,0.68,0.51],[1.16,-1.23,2.57,0.56,0.49],
    [0.06,-0.42,3.12,0.83,0.72],[-0.96,-0.57,2.77,0.63,0.51],
    [-1.75,-1.81,3.03,0.74,0.56],[-0.76,-1.67,3.16,0.76,0.53],[0.11,-1.9,2.88,0.55,0.42],
  ];
  for (const [cx,cy,cz,w,d] of fans) {
    foliage(pink,[cx,cy,cz-0.123],[w,d,0.35],'sakura_shade');
    for (let i=0; i<7; i++) {
      const angle = i*TAU/7 + rng.between(-0.21,0.21);
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const u = cx + w*dx*0.73, v = cy + d*dy*0.73, height = cz + rng.between(-0.126,0.123);
      foliage(pink,[u,v,height-0.023],[w*0.56,d*0.61,0.263],rng.pick(['sakura_mid','blossom','blossom','pink']),angle);
      if (i%2===0) foliage(pink,[u-0.06,v,height+0.126],[w*0.354,d*0.47,0.162],'blossom_light',angle);
      if (i===4 || i===1) blossom(petals,u,v,height+0.234,0.116,'petal',angle);
      if ((i===0 || i===4 || i===6) && (cy>-1.6 || Math.abs(u-x)>0.68)) {
        // Spray a few individual blooms on each slender, trailing twig.
        const len = rng.between(0.42,0.98), ax = u+0.19*dx, ay = v+0.16*dy;
        const tip = [ax+dx*0.134,ay+dy*0.151,height-len];
        branch(wood,[ax,ay,height],tip,0.017,0.009,'sakura_bark');
        for (let j=0; j<5; ++j) {
          const t = (j+1)/5, r = 0.12-t*0.054;
          const px = ax+dx*t*0.134 + (j%2 ? 0.052 : -0.041), py = ay+dy*t*0.151;
          if (j%2) foliage(pink,[px,py,height-t*len],[r*1.17,r,r*0.95],'sakura_mid',angle);
          else leaf(pink,[px,py,height-t*len],[r*1.21,r,r*1.1],'blossom',angle);
          if (j===3) blossom(petals.at([px,py-0.069,height-t*len]).in(tiltX(1.09)),0,0,0,0.094,'petal',angle);
        }
      }
    }
    foliage(pink,[cx,cy,cz+0.115],[w*0.91,d,0.29],'blossom');
    foliage(pink,[cx-0.06,cy,cz+0.249],[w*0.66,d*0.74,0.201],'blossom_light');
  }
  for (let i=0; i<76; i++) {
    const a=rng.between(0,TAU), r=rng.between(0.33,1.96), u=r*Math.cos(a), v=r*Math.sin(a)-0.41;
    leaf(petals,[u,v,0.011],[0.065,0.039,0.012],rng.pick(['pink','sakura_mid','blossom_light']),i);
  }
}

export function buildSwing(materials) {
  const set = createSet(), drop = SWING_LENGTH+0.096, z = set.zone('land').at([0,0,-drop]);
  z.box([1.29,0.441,0.082],[0,0,0],'walnut');
  for (const offset of [-0.111,0.111]) z.box([1.305,0.215,0.073],[0,offset,0.028],'wood_light');
  z.box([0.919,0.405,0.049],[0,0,0.102],'velvet');
  z.box([0.90,0.03,0.021],[0,-0.2,0.116],'gold');
  for (const side of [-1,1]) {
    const x=side*ROPE_X;
    z.cyl(0.028,drop,[x,0,0],'rope',{segs:7});
    for (const height of [0.098,0.455,SWING_LENGTH-0.216]) {
      z.cyl(0.044,0.087,[x,0,height],'honey',{segs:7});
      z.cyl(0.052,0.029,[x,0,height+0.03],'walnut',{segs:7});
    }
    for (const y of [-0.17,0.17]) branch(z,[x,y,0.015],[x,0,0.481],0.024,0.022,'rope');
    // A pair of blue ribbons with a gold centre.
    for (const k of [-1,1]) {
      leaf(z,[x+k*0.065,-0.041,1.835],[0.096,0.043,0.075],'slate_light',0);
      z.box([0.061,0.037,0.172],[x+k*0.092,-0.027,1.661],'velvet',{tilt:tiltY(-k*0.39)});
    }
    foliage(z,[x,-0.056,1.835],[0.052,0.053,0.056],'gold');
  }
  const pivot = set.build(materials).get('land');
  pivot.name = 'swing';
  pivot.position.set(...hinge);
  // The shared shadow map describes fixed objects only.
  pivot.children[0].castShadow = false;
  return pivot;
}

function appleTree(z, rng, s) {
  // Train each arm outwards from a low, open fork. Keep the southwest corner clear of the clothesline.
  const tree = z.in(new Matrix4().makeScale(s, s, s)), wood = tree.fused();
  const fork = [-0.07, 0, 0.59];
  for (let i = 0; i < 5; i++) {
    const a = i * TAU / 5 + 0.18;
    branch(wood, [0, 0, 0.21], [0.48 * Math.cos(a), 0.48 * Math.sin(a), -0.02], 0.137, 0.029);
  }
  branch(wood, [0.04, 0, -0.045], fork, 0.251, 0.148);
  const limbs = [
    // elbow, fruiting tip, size of the spray
    [[-0.65, 0.06, 0.96], [-0.91, 0.11, 1.51], 0.52],
    [[-0.43, 0.47, 1.09], [-0.62, 0.79, 1.91], 0.49],
    [[-0.13, 0.14, 1.39], [0.01, 0.29, 2.23], 0.53],
    [[0.59, 0.41, 1.14], [0.82, 0.57, 1.91], 0.55],
    [[0.69, -0.04, 0.85], [1.14, -0.12, 1.42], 0.49],
    [[0.21, -0.27, 1.03], [0.39, -0.56, 1.66], 0.43],
  ];
  for (const [elbow, tip, size] of limbs) {
    branch(wood, fork, elbow, 0.117, 0.087);
    branch(wood, elbow, tip, 0.09, 0.042);
    const [x, y, h] = tip;
    branch(wood, elbow, [x - 0.27, y - 0.15, h - 0.042], 0.053, 0.023);
    const tuft = tree.at(tip).fused();
    foliage(tuft, [0, 0, -0.097], [size, size * 0.86, size * 0.53], 'leaf_dark');
    for (let i = 0; i < 5; ++i) {
      const a = i * TAU / 5 + rng.between(-0.26, 0.26);
      const ray = tuft.at([0, 0, 0], a);
      const r = size * rng.between(0.45, 0.68), rise = rng.between(-0.02, 0.16);
      foliage(ray, [r, 0, rise], [size * 0.68, size * 0.64, size * 0.55], i % 2 ? 'green' : 'leaf');
      // The pointed ends of the sprays and the cooler undersides break up the silhouette.
      const fan = ray.at([r, 0, rise + 0.08]);
      for (const side of [-1, 1]) {
        const twig = fan.at([0, 0, 0], side * 0.44).in(tiltY(rng.between(-0.54, 0.37)));
        leaf(twig, [0.206, 0, 0], [0.208, 0.092, 0.048], side > 0 ? 'leaf_light' : 'pine_light', 0);
      }
      leaf(ray, [r, 0.026, rise + size * 0.479], [0.2, 0.095, 0.066], 'blade', 0.91);
    }
    foliage(tuft, [0, 0, 0.182], [size * 0.78, size * 0.72, size * 0.534], 'leaf');
    for (let i = 0; i < 3; ++i) {
      const tipLeaf = tuft.at([0, 0, 0.377], 2.09 * i).in(tiltY(-0.52));
      leaf(tipLeaf, [0.1, 0, 0], [0.171, 0.087, 0.047], i === 0 ? 'green' : 'leaf_light', 0);
    }
    fruit(x - 0.44 * size, y - 0.85 * size, h - 0.083);
    fruit(x + 0.74 * size, y - 0.66 * size, h + 0.056);
    if (y > 0) fruit(x + 0.14, y + 0.87 * size, h - 0.097);
  }

  function fruit(x, y, h) {
    const f = tree.at([x, y, h], rng.between(-0.24, 0.28)).fused();
    // A dimple at the stem and a round shoulder above the narrower base.
    f.lathe([[0, -0.091], [0.071, -0.103], [0.12, -0.014], [0.124, 0.055],
      [0.082, 0.108], [0, 0.078]], [0, 0, 0], 'apple', { segs: 8 });
    f.box([0.019, 0.02, 0.115], [0, 0, 0.073], 'brown', { tilt: tiltY(-0.22) });
    leaf(f, [0.048, 0, 0.158], [0.098, 0.053, 0.026], 'forest', 0.29);
    leaf(f, [-0.045, -0.089, 0.081], [0.023, 0.026, 0.024], 'cream', -0.46);
  }
  fruit(0.63, -0.62, 0.101);
  fruit(0.95, -0.46, 0.099);
  const litter = tree.fused();
  for (let i = 0; i < 21; i++) {
    const a = rng.between(0, TAU), r = rng.between(0.42, 1.32);
    leaf(litter, [r * Math.cos(a), r * Math.sin(a), 0.014], [0.106, 0.044, 0.017],
      rng.pick(['leaf', 'green_dark', 'leaf_dry']), a + 0.97);
  }
}

// Sample the pendulum on existing video/interaction frames. Empty seats never request a frame.
export function createSwingMotion() {
  let since, release, last = 0;
  const speed = Math.sqrt(9.81 / SWING_LENGTH);
  return (pivot, seated, now, reduced) => {
    if (seated) {
      since ??= now;
      const t = (now - since) / 1000;
      last = reduced ? 0 : 0.14 * Math.min(t, 1) * Math.sin(t * speed);
      release = now;
    } else {
      since = undefined;
      if (reduced || now - release >= 380) last = 0;
    }
    // As she hops down, carry the last displacement into the start of the hop.
    const angle = seated || !last ? last : last * (1 - (now - release) / 380);
    if (pivot) pivot.rotation.x = angle;
    return angle;
  };
}

const TREES = {
  round(z, rng, s) {
    trunk(z, s, 1.33*s);
    crown(z, rng, s, [0,0,1.732*s], ['leaf','leaf_dark','leaf_light','moss']);
  },
  blossom(z, rng, s) {
    trunk(z,s,1.35*s);
    crown(z,rng,s,[0,0,1.779*s],['blossom','cherry','blossom_light','blossom']);
  },
  apple: appleTree,
  pine(z, rng, s) {
    trunk(z, s, 0.6*s);
    const c=z.fused();
    for (const [r,at,h,mat] of [[0.96,0.43,1.05,'forest'],[0.764,0.91,0.98,'pine'],[0.554,1.469,0.918,'pine_light']])
      c.cyl(r*s,h*s,[0,0,at*s],mat,{r2:0.021,segs:9});
  },
};

function hydrangea(z,rng,s) {
  const b = z.fused();
  foliage(b,[0,0,0.286*s],[0.56*s,0.494*s,0.35*s],'forest');
  for (let i=0; i<11; i++) {
    const a = TAU*i/11;
    leaf(b,[0.418*s*Math.cos(a),0.418*s*Math.sin(a),0.257*s],[0.239*s,0.132*s,0.111*s],i%2?'leaf':'leaf_dark',a);
  }
  for (let i=0;i<7;i++) {
    const a = TAU*i/6, r = i===6 ? 0 : 0.33*s;
    const x = r*Math.cos(a), y=r*Math.sin(a), h=(i===6?0.675:rng.between(0.399,0.59))*s;
    foliage(b,[x,y,h],[0.241*s,0.227*s,0.197*s],rng.pick(['indigo','blue','peri']));
    for (let j=0; j<5; j++) {
      const t = j*TAU/5;
      foliage(b,[x+0.114*s*Math.cos(t),y+0.114*s*Math.sin(t),h+0.114*s],
        [0.095*s,0.094*s,0.092*s],rng.pick(['peri','welting','blue','glass']));
    }
  }
}

function border(z,rng,n,s) {
  const f = z.fused(), color=rng.pick(['yellow','blossom','rose','peri']);
  for (let i=0; i<n; i++) {
    const a=i*2.4, r=s*Math.sqrt((i+0.5)/n), x=r*Math.cos(a), y=r*Math.sin(a)*0.59;
    const h = rng.between(0.143,0.319);
    f.box([0.013,0.013,h],[x,y,0],'leaf_dark');
    leaf(f,[x+0.059*Math.cos(a),y+0.059*Math.sin(a),h*0.63],[0.132,0.059,0.048],'leaf',a);
    foliage(f,[x,y,0.066],[0.172,0.154,0.092],rng.pick(['moss','leaf','leaf_dark']),a);
    blossom(f,x,y,h+0.028,rng.between(0.057,0.093),i%3?color:'cream',a);
  }
}

/** A clear arch over the path. Both ends land just outside the original gap. */
function arbor(z, width) {
  const r=width/2+0.046;
  for (const side of [-1,1]) {
    const x = r*side;
    z.box([0.148,0.168,1.412],[x,0,0],'cream');
    z.box([0.219,0.212,0.232],[x,0,-0.025],'stone_dark');
    z.box([0.178,0.193,0.084],[x,0,0.201],'navy');
    z.box([0.202,0.198,0.075],[x,0,1.314],'gold');
    z.box([0.264,0.235,0.051],[x,0,1.377],'slate');
    for (const y of [-0.145,0.145]) {
      z.box([0.13,0.12,0.176],[x,y,0.881],'honey');
      z.box([0.163,0.148,0.043],[x,y,0.84],'walnut');
      z.box([0.18,0.166,0.055],[x,y,1.047],'slate_deep');
    }
  }
  for (let i=0; i<9; ++i) {
    const x=(i/4-1)*r;
    z.box([0.093,0.506,0.058],[x,0,1.429+0.385*Math.sqrt(Math.max(0,1-(x/(r+0.055))**2))],'wood_dark');
  }
  for (const y of [-0.192,0.261]) {
    const curve=[], line = (j,rise) => [0.771*Math.cos(Math.PI*j/16),rise*Math.sin(Math.PI*j/16)];
    for (let i=0;i<=16;i++) curve.push(line(i,0.465));
    for (let i=16;i>=0;i--) curve.push([line(i,0.407)[0],line(i,0.407)[1]-0.086]);
    z.slab(curve,0.078,[0,y,1.441],'slate');
  }
  const vine=z.fused();
  for (let i=0;i<=20;i++) {
    const a=i*Math.PI/20;
    const x=0.717*Math.cos(a), h=1.483+0.447*Math.sin(a);
    foliage(vine,[x,0.098*Math.sin(i),h],[0.164,0.242,0.118],i%3?'leaf':'forest',a);
    foliage(vine,[x,i%2 ? 0.165 : -0.124,h+0.065],[0.091,0.116,0.096],i%4<2?'rose':'pink');
  }
}

function pickets(z, thing, rng) {
  const L = thing.length, p=z.fused();
  const atGate = Math.abs(thing.at[0]-HOUSE.gate[0])<0.01 && Math.abs(thing.at[1]-HOUSE.gate[1])<L;
  if (atGate) arbor(z.at([-L,0,0]), L);
  else {
    z.box([0.113,0.107,0.604],[-L/2,0,-0.031],'fence');
    z.box([0.155,0.157,0.051],[-L/2,0,0.545],'slate');
    z.box([0.122,0.121,0.044],[-L/2,0,0.592],'fence');
  }
  for (const h of [0.156,0.396]) p.box([L,0.053,0.065],[0,0.022,h],'sand');
  const n=Math.max(2,Math.round(L/0.225));
  for (let i=0;i<n;i++) {
    const t=(i+0.5)/n, high=0.465+0.057*Math.cos(t*TAU);
    p.slab([[-0.052,0],[0.052,0],[0.052,high],[0,high+0.066],[-0.052,high]],0.045,[(t-0.5)*L,0,-0.033],'fence');
  }
  // Stagger small drifts of leaves on the inside edge, keeping the gate approach open.
  if (atGate || (thing.at[0]>9 && Math.abs(thing.at[1])<2.3) || rng.next()<0.46) return;
  const green=z.fused();
  for (let i=0;i<6;i++) {
    const x=(i/6-0.5)*L, r=rng.between(0.129,0.26);
    foliage(green,[x,0.123,r*0.483],[r*1.276,r,r],i%3?'leaf_dark':'leaf',i);
    if (i%2) foliage(green,[x,0.179,r*1.362],[0.086,0.101,0.089],rng.pick(['peri','cream','blossom']));
  }
}

function paver(z, thing, rng) {
  const edges = Array.from({length:9},(_,i)=>{
    const a=i*TAU/9,r=rng.between(0.258,0.321);
    return [Math.cos(a)*r,Math.sin(a)*r*0.89];
  });
  z.plate(edges,0.055,[0,0,-0.027],'stone_dark');
  z.plate(edges.map(([x,y])=>[x*0.941,y*0.941]),0.024,[0,0,0.026],rng.pick(['stone','path','sand']));
  if (rng.next()<0.49) z.plate([[-0.09,0],[0.12,0.056],[0.012,0.081]],0.006,[0,0,0.049],'fence');
}

function road(z, thing, rng) {
  // End the two banks on the same world-X lines at every join. Overlapping coplanar boxes flicker.
  const skew=Math.tan(thing.rot), half=0.8/Math.cos(thing.rot);
  const strip = (a,b) => [[-half+a*skew,a],[half+a*skew,a],[half+b*skew,b],[-half+b*skew,b]];
  z.plate(strip(-0.8,0.8),0.041,[0,0,-0.022],'dirt');
  z.plate(strip(-0.655,0.655),0.006,[0,0,0.018],'path');
  const gravel=z.fused();
  for(let i=0;i<9;i++) {
    const x=rng.between(-0.74,0.74), y=rng.between(-0.72,0.72);
    leaf(gravel,[x,y,0.023],[rng.between(0.048,0.121),0.041,0.009], i%2?'dirt':'sand',i*0.27);
  }
}

const DRAW = {
  tree(z, thing, rng) {
    if (thing.id === 'yard:blossom') cherryTree(z, rng);
    else (TREES[thing.variant] ?? TREES.round)(z,rng,thing.scale ?? 1);
  },
  bush(z, thing, rng) {
    const s = thing.scale ?? 1;
    if (thing.variant === 'hydrangea') { hydrangea(z, rng, s); return; }
    const b = z.fused();
    for (let i = 0; i < 4; i++) foliage(b,[rng.between(-0.3, 0.3) * s, rng.between(-0.25, 0.25) * s, 0.25 * s],
      [0.414*s,0.387*s,0.333*s],rng.pick(['leaf','leaf_dark','pine_light']));
  },
  flowers(z, thing, rng) {
    const scale = thing.scale ?? 1;
    if (thing.id.startsWith('yard:') || thing.id.startsWith('her:')) border(z,rng,13,0.628*scale);
    else border(z,rng,3,0.321*scale);
  },
  tufts(z, thing, rng) {
    const s = thing.scale ?? 1, t = z.fused();
    for (let i = 0; i < 5; i++) {
      const lean = tiltY(rng.between(-0.35, 0.35)).multiply(tiltX(rng.between(-0.35, 0.35)));
      t.cyl(0.04, rng.between(0.16, 0.3) * s, [rng.between(-0.18, 0.18) * s, rng.between(-0.18, 0.18) * s, -0.02], 'blade', { r2: 0.003, segs: 5, tilt: lean });
    }
  },
  rock(z, thing, rng) {
    const s = thing.scale ?? 1;
    z.ball(0.32 * s, [0, 0, 0.05], 'stone', [1.2, 0.95, 0.6], { detail: 1 });
    if (rng.next() < 0.6) z.ball(0.18 * s, [0.34 * s, 0.12 * s, 0.02], 'stone_dark', [1.1, 1, 0.6], { detail: 1 });
  },
  fence: pickets,
  stone: paver,
  road,
  /**
   * The garden bed under her window: a wooden box of soil. While she does not live here it holds greens and a few
   * flowers; while she does, it shows her crop as it is (variant: empty, sprout, growing, ripe), pale when thirsty.
   */
  bed(z, thing, rng) {
    z = z.in(new Matrix4().makeScale(1.18, 1.30, 1));
    const crop = CROP[thing.variant ?? 'kept'], dry = thing.thirsty === true;
    z.box([1.84, 0.56, 0.25], [0, 0, -0.04], 'wood_dark');
    z.box([1.79, 0.5, 0.035], [0, 0, 0.205], dry ? 'dirt' : 'soil');
    for (const side of [-1, 1]) {
      for (const h of [0.024, 0.133]) {
        z.box([1.9, 0.054, 0.101], [0, side * 0.28, h], 'wood');
        z.box([0.054, 0.58, 0.101], [side * 0.92, 0, h], 'wood');
      }
      z.box([1.94, 0.064, 0.035], [0, side * 0.28, 0.233], 'wood_light');
      z.box([0.064, 0.51, 0.035], [side * 0.92, 0, 0.233], 'wood_light');
      for (const x of [-0.9, 0.9]) {
        z.box([0.1, 0.1, 0.318], [x, side * 0.275, -0.025], 'walnut');
        z.box([0.105, 0.105, 0.023], [x, side * 0.275, 0.28], 'gold');
      }
    }
    for (const row of [-0.12, 0.12]) {
      z.box([1.66, 0.054, 0.015], [0, row, 0.233], dry ? 'tan' : 'bark');
      if (!crop.leaf) continue;
      const r = crop.leaf, leaf = [[0, 0], [0.72 * r, -0.6 * r], [1.18 * r, -0.42 * r],
        [1.38 * r, 0], [1.18 * r, 0.42 * r], [0.72 * r, 0.6 * r]];
      for (let i = 0; i < 6; i++) {
        const plant = z.at([-0.725 + i * 0.29, row, 0.248], rng.between(-0.45, 0.45)).fused();
        if (thing.variety === 'tomato' && (crop.ready || thing.variant === 'growing')) {
          tomato(plant, crop.ready, dry, rng);
          continue;
        }
        // As the soil dries the leaf blades settle flat without moving the roots.
        for (let j = 0; j < 4; ++j) {
          const blade = plant.at([0, 0, 0], j * Math.PI / 2).in(tiltY(dry ? -0.13 : -0.48 - 0.16 * j));
          blade.plate(leaf, 0.012, [0, 0, 0], dry ? 'leaf_dry' : j % 2 ? 'leaf' : 'leaf_light');
        }
        if (thing.variant === 'growing') {
          foliage(plant, [0, 0, dry ? 0.04 : 0.081], [0.05, 0.061, 0.053], dry ? 'leaf_dry' : 'moss');
        } else if (crop.ready && thing.variety !== 'berry') {
          // A rosette of pale inner leaves for greens, instead of fruit on a lettuce.
          for (let j = 0; j < 3; ++j) {
            const a = j * TAU / 3;
            foliage(plant, [0.035*Math.cos(a), 0.035*Math.sin(a), dry ? 0.052 : 0.093],
              [0.058, 0.072, dry ? 0.05 : 0.074], dry ? 'leaf_dry' : j ? 'leaf_light' : 'moss', a);
          }
        } else if (crop.ready || (crop.flowers && row > 0 && i % 2 === 0)) {
          plant.ball(0.062, [0, 0, dry ? 0.055 : 0.089],
            crop.ready ? 'apple' : rng.pick(['yellow', 'pink', 'peri']), [1, 1, 0.94], { detail: 0 });
        }
      }
    }
  },
  /** The hems fall from the line itself. A wet load keeps the same cut and peg positions. */
  laundry(z, thing, rng) {
    const wet = thing.variant === 'wet';
    const colors = wet ? ['indigo', 'velvet', 'navy_light', 'peri'] : ['lace', 'pink', 'velvet', 'cream'];
    for (let i = 0; i < 4; i++) {
      const shirt = i % 2 === 0, w = shirt ? 0.226 : 0.212, h = rng.between(0.46, 0.56);
      const cloth = z.at([-1.04 + i * 0.69, shirt ? -0.2 : 0.2, 1.506]);
      const outline = shirt ?
        [[-w, 0], [-0.34, -0.12], [-0.27, -0.238], [-0.198, -0.215], [-w, -h], [w, -h],
          [0.198, -0.215], [0.27, -0.238], [0.34, -0.12], [w, 0], [0.095, 0], [0, -0.055], [-0.095, 0]] :
        [[-w, 0], [-w, -h], [-0.063, -h + 0.018], [0.075, -h - 0.018], [w, -h], [w, 0]];
      const fabric = cloth.fused();
      fabric.slab(outline, 0.022, [0, 0.011, 0], colors[i]);
      for (const x of [-0.158, 0.158]) cloth.box([0.034, 0.045, 0.092], [x, 0, -0.047], 'wood_light');
      const trim = i === 2 || wet ? 'cream' : 'indigo';
      fabric.box([w * 1.95, 0.012, 0.025], [0, -0.013, -h + 0.045], trim);
      if (shirt) {
        fabric.slab([[-0.129, 0], [-0.084, -0.05], [0.018, -0.054], [0.073, -0.012],
          [0.13, 0.058], [0.088, 0.05], [0.059, 0.074], [0.048, 0.013], [-0.02, 0.046], [-0.093, 0.038]],
          0.008, [0, -0.012, -0.247], trim);
        fabric.disc(0.012, 0.008, [-0.073, -0.02, -0.245], colors[i], 6);
      } else {
        fabric.box([2 * w, 0.012, 0.068], [0, -0.012, -0.2], trim);
      }
      if (wet) cloth.slab([[-0.021, 0], [0, -0.025], [0.021, 0], [0, 0.042]], 0.024,
        [i % 2 ? 0.07 : -0.16, 0, -h - 0.096], 'glass');
    }
  },
  clothesline(z) {
    for (const x of [-1.5, 1.5]) {
      z.box([0.085, 0.085, 1.65], [x, 0, -0.05], 'wood');
      z.box([0.16, 0.16, 0.18], [x, 0, -0.014], 'stone_dark');
      z.box([0.122, 0.122, 0.057], [x, 0, 0.165], 'navy_light');
      z.box([0.1, 0.56, 0.068], [x, 0, 1.459], 'walnut');
      z.box([0.116, 0.116, 0.038], [x, 0, 1.577], 'gold');
      z.cyl(0.084, 0.094, [x, 0, 1.614], 'navy_light', { segs: 6, r2: 0.015 });
    }
    for (const y of [-0.2, 0.2]) z.box([3.0, 0.016, 0.014], [0, y, 1.499], 'lace');
  },
  bench(z) {
    // The west bench faces into the garden. Keep the central seat level with her landing.
    const b = z.at([0, 0, 0], Math.PI);
    for (const x of [-0.583, 0.583]) {
      for (const y of [-0.186, 0.186]) {
        b.box([0.071, 0.071, y > 0 ? 0.947 : 0.69], [x, y, -0.04], 'navy');
        b.box([0.089, 0.089, 0.042], [x, y, 0.056], 'gold');
      }
      b.box([0.083, 0.494, 0.074], [x, 0, 0.297], 'navy_light');
      b.box([0.1, 0.524, 0.05], [x, 0, 0.63], 'wood_light');
      b.box([0.09, 0.086, 0.042], [x, 0.186, 0.88], 'gold');
    }
    for (const y of [-0.18, -0.06, 0.06, 0.18]) b.box([1.094, 0.109, 0.048], [0, y, 0.371], 'wood');
    for (const h of [0.51, 0.632, 0.754]) b.box([1.103, 0.055, 0.105], [0, 0.186, h], 'wood_light');
    b.box([1.032, 0.36, 0.067], [0, -0.033, 0.405], 'velvet', { bevel: 0.025, soft: true });
    b.box([1.042, 0.363, 0.03], [0, -0.033, 0.394], 'cream');
    for (const x of [-0.44, 0.44]) b.box([0.044, 0.325, 0.004], [x, -0.033, 0.471], 'honey');
  },
  mailbox(z) {
    z.box([0.116, 0.116, 0.91], [0, 0, -0.04], 'wood_dark');
    z.box([0.22, 0.22, 0.119], [0, 0, -0.014], 'stone_dark');
    z.box([0.168, 0.168, 0.073], [0, 0, 0.1], 'gold');
    const box = z.at([0, 0, 0.83], -Math.PI / 2);
    const lid = [[-0.259, 0], [0.259, 0], [0.259, 0.229], [0.221, 0.324],
      [0.127, 0.387], [0, 0.402], [-0.127, 0.387], [-0.221, 0.324], [-0.259, 0.229]];
    box.box([0.55, 0.4, 0.049], [0, 0, -0.04], 'gold');
    box.slab(lid, 0.392, [0, 0.196, 0], 'navy');
    box.slab(lid, 0.033, [0, -0.194, 0], 'velvet');
    box.box([0.334, 0.025, 0.042], [0, -0.234, 0.26], 'gold');
    box.box([0.285, 0.009, 0.018], [0, -0.248, 0.272], 'navy');
    box.box([0.225, 0.012, 0.128], [0, -0.234, 0.066], 'cream');
    box.slab([[-0.113, 0], [0, -0.08], [0.113, 0]], 0.011, [0, -0.241, 0.194], 'tan');
    box.box([0.034, 0.043, 0.459], [0.268, 0.023, 0.129], 'gold');
    box.box([0.166, 0.04, 0.11], [0.346, 0.023, 0.48], 'apple');
  },
};

/** Draws one placed thing into the zone; a kind this page does not know is drawn as nothing and named once. */
export function drawThing(zone, thing, unknown) {
  const draw = DRAW[thing.kind];
  if (!draw) { unknown(thing.kind); return; }
  draw(zone.at(thing.at, thing.rot ?? 0), thing, rngFrom(textSeed(thing.id)));
}
