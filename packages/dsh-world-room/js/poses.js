// Only the observer uses this layout. Saved places and routes remain in the original coordinate system.
import { BED, PLACES, STOPS, route } from "cottage/js/places.js";
import { yardThing } from "cottage/js/world.js";

// Only an action arrival or a requested detail changes to the shared action scale.
export function focusZoom(base, { seat, shot, playing }) {
  if (shot || (seat && playing)) return 2.5;
  return seat ? 2.26 : base;
}

// Authoring angles are yaw and elevation in degrees. OrbitControls measures polar from above.
export const gardenAction = action => action === 'plant' || action === 'water' || action === 'harvest';
const rad = Math.PI / 180;
export function orbitRange(outside, action) {
  const bounds = action === 'cook' ? [-35, 8, 21, 36] : gardenAction(action) ? [-96, -72, 30, 42] : null;
  if (bounds) {
    const [left, right, low, high] = bounds;
    return { minAzimuthAngle: left * rad, maxAzimuthAngle: right * rad,
      minPolarAngle: (90 - high) * rad, maxPolarAngle: (90 - low) * rad };
  }
  return { minAzimuthAngle: outside ? -Infinity : -Math.PI / 3, maxAzimuthAngle: outside ? Infinity : Math.PI / 3,
    minPolarAngle: outside ? 0.61 : 0.55, maxPolarAngle: outside ? 1.06 : 1.22 };
}

const [sx, sy] = PLACES.sofa.seat, [tx, ty] = PLACES.table.at, [gx, gy, gz] = PLACES.swing.seat;
const [dx, dy] = PLACES.desk.seat, [bx, by, bz] = PLACES.bench.seat;
const angle = yardThing('bench').rot + Math.PI, east = Math.sin(angle), north = -Math.cos(angle);
const [bedX,bedY] = yardThing('bed').at;
// The long rail is 0.4056 from centre. Work over the front row, between plants.
export const garden = {
  feet:[bedX,bedY-.58,PLACES.garden.at[2]],
  soil:[bedX,bedY-.18,PLACES.garden.at[2]+.248],
  detail:{focus:[bedX,bedY-.418,PLACES.garden.at[2]+.482],angle:-80,height:33}
};
const south = [0,-1], up = [0,1];
const facing = {
  desk: up, table: [-1,0.22], sofa: south, swing: south, bench: [east,north], bed: south,
  mirror: up, kitchen: up, window: up, garden: up, blossom: up, line: up, gate: [1,0],
};

// Align the skirt with the top front edge of each cushion. The legacy video origin is at the feet.
const places = {
  ...PLACES,
  garden:{...PLACES.garden,at:garden.feet},
  sofa: { ...PLACES.sofa, seat: [sx-0.018, sy+0.157-0.088-0.505/2, 0.277+0.12] },
  table: { ...PLACES.table, at: [tx+0.98, ty-1.35, 0], seat: [tx+0.74-0.06, ty-0.7-0.16-0.094, 0.315+0.055] },
  swing: { ...PLACES.swing, seat: [gx, gy-0.405/2, gz-0.096+0.102+0.049] },
  bench: { ...PLACES.bench, seat: [bx+east*0.213, by+north*0.213, bz-0.45+0.405+0.067] },
  desk: { ...PLACES.desk, seat: [dx,dy+0.09,0.315+0.055] },
  bed: { ...PLACES.bed, seat: [BED.x, BED.y - 0.78 * BED.scale, BED.floor + 0.475 * BED.scale] },
};
export const poseLayout = {
  places, facing,
  route(from, to) {
    const path = route(from, to);
    if (from === to) return [places[from].at];
    const at = name => from === name || to === name;
    // The rear roof hides her for several seconds from the swing camera.
    // Reuse the lawn path in both directions for trips between swing and house.
    if (at('swing') && path.includes(STOPS.indoor)) {
      path.splice(0,path.length,...route(from,'lawn'),...route('lawn',to).slice(1));
    }
    if (at('table')) {
      // Only the kitchen lane needs the old stop behind the right chair.
      if (to === 'table') path.reverse();
      if (path[1][0] > tx) path.shift();
      const aisle = tx + 1.20;
      path.unshift(places.table.at, [aisle,ty-1.01,0], [aisle,ty-0.18,0]);
      if (to === 'table') path.reverse();
    }
    const S = STOPS, ground = S.door[2];
    const via = stop => path.includes(stop);
    if (at('gate') && at('mailbox')) path.splice(1, 0, [8.35,-0.22,ground]);
    // The graph returns shared stop references. Replace or omit intermediates
    // symmetrically, without changing those references or either endpoint.
    // The narrow gap between the west rail and the flower bed needs a second turn.
    // Only replace an endpoint. Through traffic still uses the old short-edge node.
    if (at('garden')) {
      if (to === 'garden') path.reverse();
      if (path[1] === S.gardenCorner) path.splice(0,2,places.garden.at);
      else path.splice(0,1,places.garden.at,S.gardenCorner);
      if (to === 'garden') path.reverse();
    }
    const corner = path.indexOf(S.bedCorner);
    if (corner >= 0) path.splice(corner + (path[corner+1] === S.front ? 1 : 0), 0, [1.5,-3.77,ground]);
    return path.map(p => {
      // Stay on the platform between bed and window. Walk from the step
      // through the screen opening without first heading west to the table.
      if (p === S.platform && at('bed') && at('window')) return null;
      if (p === S.nook) return [-1.12,0.64,p[2]];
      if (p === S.table && via(S.step) && via(S.sofa)) return null;
      if (p === S.sofa && at('mirror')) {
        if (via(S.step)) return [S.mirror[0],S.step[1],0];
        if (via(S.table)) return [S.mirror[0],-0.57,0];
      }
      if (p === S.deskEntry && via(S.indoor) && !at('desk')) return null;

      // Approach the swing on the east side of the seat when going north.
      // The tree and clothesline already end just short of their corner stops.
      if (p === S.west && at('swing') && via(S.northwest)) return [-5.03,1.55,ground];
      if (p === S.northwest && at('blossom')) return null;
      if (p === S.northeast && at('line')) return null;
      if (p === S.door && via(S.southeast) && (at('gate') || at('mailbox'))) return null;

      // Keep the turns clear of the porch, beds and rear shrubs.
      if (p === S.door) return [6,0.34,ground];
      // Turn squarely around the short rail without reversing a planted foot.
      if (p === S.gardenCorner) return [S.garden[0],-4.20,ground];
      if (p === S.southeast) return [6.58,-1.42,ground];
      if (p === S.bedCorner) return [1.93,-4.20,ground];
      if (p === S.southwest) return [-4.65,-3.02,ground];
      if (p === S.back) return [1.45,6.34,ground];
      return p;
    }).filter(Boolean);
  },
};

// A small dead band at 45 degrees prevents alternating pictures on slight camera movement.
export function direction([x,y], right, previous) {
  const horizontal = x * right.x + y * right.y, toward = x * right.y - y * right.x;
  if (!horizontal && !toward) return previous || 'front';
  const side = horizontal > 0 ? 'right' : 'left', depth = toward > 0 ? 'front' : 'back';
  const threshold = previous === side ? 0.86 : previous === depth ? 1.16 : 1;
  return Math.abs(horizontal) > threshold * Math.abs(toward) ? side : depth;
}

export function choosePose(place, heading, right, previous, standing = false) {
  const seated = !standing && !!places[place]?.seat;
  const view = direction(heading ?? facing[place] ?? south, right, previous);
  const key = (view === 'left' || view === 'right' ? 'profile' : view) + (seated ? 'Sit' : '');
  return { key, view, seated };
}

// Keep the same physical unit for every pose. Reflect the origin as well as the silhouette.
export function registration(pack, key, mirrored) {
  const a = pack.anchors[key], [x,y] = a.seat ?? a.foot;
  const s = 1 / pack.visibleHeight, sign = mirrored ? -1 : 1;
  return { width: sign*pack.w*s, height: pack.h*s, x: sign*(pack.w/2-x)*s, y: (y-pack.h)*s };
}

// Rotation about the actual hinge includes the cushion's front offset, not just the rope length.
export function swingOffset(pivot, seat, radians) {
  const y = seat[1] - pivot.y, z = seat[2] - pivot.z, s = Math.sin(radians), c = Math.cos(radians)-1;
  return [0,y*c-z*s,y*s+z*c];
}

// This position is local to a low stove. Snapshots still say kitchen, including while stirring.
export function withBurner(layout, {floor, facing}) {
  const places = {...layout.places, burner:{...layout.places.kitchen, at:floor}};
  return {
    ...layout, places, facing:{...layout.facing, burner:facing},
    route(from, to) {
      if (from !== 'burner' && to !== 'burner') return layout.route(from, to);
      if (from === to) return [floor];
      const other = from === 'burner' ? to : from;
      const path = layout.route(other, 'kitchen');
      if (other !== 'kitchen') path.pop();
      path.push(floor);
      return from === 'burner' ? path.reverse() : path;
    },
  };
}
