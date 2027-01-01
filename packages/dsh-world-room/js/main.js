import * as THREE from "cottage/vendor/three/build/three.module.js";
import * as seatedArt from 'seated';
if(window.cottagePoses) window.cottagePoses.gestures=seatedArt;
// Page entry: builds the cottage once and the land round it as the view moves, then redraws only when something changes.
import { Box3, Group, Raycaster, Vector2, Vector3 } from "cottage/vendor/three/build/three.module.js";
import { OrbitControls } from "cottage/vendor/three/examples/jsm/controls/OrbitControls.js";
import { createWeatherBoard } from "cottage/js/weatherBoard.js";
import { createSet } from "cottage/js/kit.js";
import { buildExterior, GARDEN_VIEWS } from "cottage/js/exterior.js";
import { createLand } from "cottage/js/land.js";
import { createSwingMotion } from "cottage/js/outdoor.js";
import { PLACES, route } from "cottage/js/places.js";
import { notebook, createObserver } from "cottage/js/observer.js";
import { artPreset, furnishing, tablePreset } from "cottage/js/furniture.js";
import { arrange } from "cottage/js/kitchen.js";
import { cooker, buildTable, ROOM_FOCUS, ANCHORS, FOOTPRINT, HER_PLAN, buildRoom, doorAngle, hinge, OPEN_ANGLE, sunThroughWindow } from "cottage/js/room.js";
import { createRoutine } from "cottage/js/routine.js";
import { createSprite } from "cottage/js/sprite.js";
import { createGestures } from "cottage/js/gestures.js";
import { stride } from "cottage/js/stride.js";
import { createActions } from "cottage/js/actions.js";
import { addProps, chairShift, plans } from "cottage/js/actionProps.js";
import { createWalker } from "cottage/js/walker.js";
import { gardenAction, focusZoom, orbitRange, withBurner, poseLayout, swingOffset } from "cottage/js/poses.js";
import { INSIDE_LAYER, addLights, createMaterials, createStage } from "cottage/js/stage.js";
import { clockText, daylight, localHour, roomState, weathered, yardChanges } from "cottage/js/state.js";
import { createRain, inside, rainCeiling } from "cottage/js/weather.js";
import { GENERATOR, GROUND, createWorld, yardThing } from "cottage/js/world.js";

const SNAPSHOT_URL = '../console/snapshot', POLL_MS = 10000;
/** The land a room stands in while she does not live there; once she does, her cottage has a seed of its own. */
const SHOWN_SEED = 20261118;
/** Her pictures; see her/NOTICE.md for where the clips come from. */
const HER_ART = {
  still: { url: './her/still.png', feet: 0, tall: 1 },
  clips: Object.fromEntries(['idle', 'look', 'hum', 'cube', 'cat', 'stretch', 'step', 'run', 'eat', 'wipe', 'noodle', 'read', 'mirror', 'code', 'nap'].map(name => [name, `./her/${name}.webm`])),
  clipFrame: { feet: 0.086, tall: 0.75 },
  // Match the stride at frames 51 and 99 (24 fps), before she dives forward at frame 107.
  loops: { run: [2.125, 4.125] },
};
const params = new URLSearchParams(location.search);
/** ?eye=x,y,heading[,pitch[,floor]] (degrees; floor is what she stands on) shows what she would see from there, instead of your view. */
const eyeAt = params.get('eye')?.split(',').map(Number);
document.body.classList.toggle('chat', window.frameElement?.classList.contains('dw-cottage-scene') === true);
const eco = document.getElementById('eco');
eco.checked = params.get('eco') === '1';

/** What went wrong, one line per source, so a fresh snapshot does not wipe out a drawing error. */
const faults = new Map();
function setFault(source, message) {
  if (message) faults.set(source, message); else faults.delete(source);
  document.getElementById('fault').textContent = [...faults.values()].join('\n');
}
const report = error => setFault('draw', `小屋没能画出来：${error?.message ?? error}`);
window.addEventListener('error', event => report(event.error ?? event.message));
window.addEventListener('unhandledrejection', event => report(event.reason));

const canvas = document.getElementById('room');
const stage = createStage(canvas);
const weatherBoard = createWeatherBoard(stage.world);
const materials = await createMaterials(url => setFault('art', '小屋贴图未能加载，请检查配套的小屋包和 World 版本。' + url));
const set = createSet();
const poses = window.cottagePoses;
const useActions = poses?.actions && !eyeAt;
const cooking = !!(useActions && poses.cooking);
buildRoom(set, useActions ? chairShift : undefined, cooking);
const stove = cooking ? arrange(set, cooker(set)) : undefined;
if (stove) poses.burnerFacing = stove.facing;
if (useActions) addProps(set);
const groups = set.build(materials), indoors = new Group();
stage.world.add(indoors);
if (stove) groups.get('thing_stool').visible = false;
for (const group of groups.values()) indoors.add(group);
const pivot = new Group(), door = groups.get('entryDoor');
pivot.position.copy(hinge);
door.position.copy(hinge).negate();
groups.get('entryWall').add(pivot);
pivot.add(door);
// The walls and ceiling your view leaves open are hers alone.
groups.get('enclosure').traverse(o => o.layers.set(INSIDE_LAYER));
const gestures = poses?.gestures && createGestures(poses, stage.renderer, () => redraw(false),
  () => setFault('gesture', '生活动作图集未能载入，已保留静态坐姿。'));
const ride = new Group(), sway = createSwingMotion(), motion = window.matchMedia('(prefers-reduced-motion: reduce)');
const live = stove ? withBurner(poseLayout, stove) : poses ? { ...poseLayout } : { places: PLACES, route };
if (useActions) {
  // The working seats move closer to the desktop without changing saved places.
  const {desk, table} = live.places;
  live.places = {...live.places, desk:{...desk, seat:plans.desk.seat}, table:{...table, seat:plans.round.seat}};
}
if (poses?.walk && !eyeAt) {
  poses.walker = createWalker(stage, poses, () => redraw(false), () => motion.matches,
    () => setFault('stride', '步态图集未能载入，请切换至原版。'));
  live.stride = stride;
  live.prepareWalk = poses.walker.prepare;
}
const sprite = createSprite({ ...HER_ART, poses }, {
  change: () => redraw(false), fault: message => setFault('her', message), pose: poses?.show,
});
if (!eyeAt) {
  ride.add(sprite.object);
  stage.world.add(ride);                                      // she does not see herself
}
const actions = useActions && createActions(stage, materials, groups, sprite, poses, stove, () => redraw(false),
  () => setFault('actions', '桌前动作图集未能载入，已保留基础姿态。'));
const light = addLights(stage.world, sunThroughWindow(), set.lamps);
const land = createLand({ world: createWorld({ seed: SHOWN_SEED }), materials, parent: stage.world, changed: () => { stage.shadowsDirty(); redraw(); }, fault: message => setFault('land', message) });
const rain = createRain(stage.world, FOOTPRINT, eyeAt ? undefined : (x, y) => indoors.visible ? rainCeiling(x, y) : Infinity);
const pot = groups.get('thing_pot'), steam = groups.get('thing_steam');
pot.visible = steam.visible = false;

// Keep life updates running inside the hidden group. Only the first garden visit builds the shell.
let exterior, lighting;
function coverHouse(covered) {
  if (covered === !indoors.visible) return;
  if (!exterior) {
    const shell = createSet();
    buildExterior(shell);
    exterior = shell.build(materials).get('exterior');
    stage.world.add(exterior);
  }
  exterior.visible = covered;
  indoors.visible = !covered;
  if (lighting) light(lighting, covered);
  document.body.classList.toggle('covered', covered);
  document.getElementById('roof').textContent = covered ? '收起屋顶' : '盖上屋顶';
  if (rain.falling) { rain.set(false); rain.set(true); }
  stage.shadowsDirty();
  redraw();
}

// ?pastime=N keeps her to one idle pastime, for looking at it on its own.
const only = HER_PLAN.pastimes[params.get('pastime') ?? -1];
const routine = createRoutine(sprite, { ...HER_PLAN, ...only ? { pastimes: [only] } : {}, live }, { stool: groups.get('thing_stool') }, () => redraw(), () => present());

const controls = new OrbitControls(stage.camera, canvas);
controls.target = stage.target;
controls.enablePan = true;
controls.screenSpacePanning = false;                         // panning walks over the ground, not up into the sky
controls.minZoom = 0.45; controls.maxZoom = 5;
function orbitLimits(outside) {
  Object.assign(controls, orbitRange(outside, actions?.activity));
}
orbitLimits(false);
controls.enabled = !eyeAt;
controls.update();

/** Glides the view to one group (a zone, or her), or back to the whole room when name is null. */
function createFocus() {
  const home = { target: stage.target.clone(), zoom: 1 };
  const cameras = { ...ROOM_FOCUS, ...GARDEN_VIEWS };
  const tools = document.getElementById('garden-tools'), select = document.getElementById('garden-view');
  const buttons = document.querySelectorAll('[data-view]');
  const garden = () => Object.hasOwn(GARDEN_VIEWS, current);
  const angles = () => ({ azimuth: controls.getAzimuthalAngle(), polar: controls.getPolarAngle() });
  let current = null, timer = 0, indoorAngles = angles(), gardenTarget = home.target;
  let journey, tracking, followedAt, playingUntil, closeUp = false;
  const delta = new Vector3();
  select.addEventListener('change', () => to(select.value));
  document.getElementById('roof').addEventListener('click', () => { tracking = false; coverHouse(indoors.visible); });
  for (const button of buttons) button.addEventListener('click', () => to(button.dataset.view));
  const orbit = document.getElementById('orbit'), front = angles();
  const left = document.getElementById('left'), right = document.getElementById('right');
  orbit.hidden = !!eyeAt;
  function updateArrows() {
    const yaw = controls.getAzimuthalAngle();
    left.disabled = yaw <= controls.minAzimuthAngle + 1e-5;
    right.disabled = yaw >= controls.maxAzimuthAngle - 1e-5;
  }
  let activity;
  function syncOrbit() {
    if (activity === actions?.activity) return;
    activity = actions?.activity;
    orbitLimits(garden());
    // Clamp before the first action frame, even if a manual drag cancelled auto-follow.
    controls.update();
    updateArrows();
  }
  function takeControl() {
    closeUp = false;
    tracking = false;
    cancelAnimationFrame(timer);
    orbitLimits(garden());
  }
  controls.addEventListener('start', takeControl);
  controls.addEventListener('change', () => {
    const yaw = controls.getAzimuthalAngle();
    // Hide only the near wall and mounted items as we pass its edge. Keep the floor and furniture.
    const east = groups.get('entryWall'), west = groups.get('windowWall');
    const showEast = Math.sin(yaw - Math.atan2(1.2, 3.4)) < 0.04;
    const showWest = Math.sin(-yaw - Math.atan2(1.9, 2)) < 0.04;
    if (east.visible !== showEast || west.visible !== showWest) {
      east.visible = showEast;
      west.visible = showWest;
      stage.shadowsDirty();
    }
    updateArrows();
  });
  // Use the same controls as dragging. Reset just the two angles, preserving focus, pan and zoom.
  left.onclick = () => { takeControl(); controls.rotateLeft(Math.PI / 9); };
  right.onclick = () => { takeControl(); controls.rotateLeft(-Math.PI / 9); };
  document.getElementById('recenter').onclick = () => {
    takeControl();
    const shot = activity === 'cook' || gardenAction(activity) ? actions.detail() : null;
    const yaw = shot ? shot.angle * Math.PI / 180 : front.azimuth;
    const polar = shot ? (90 - shot.height) * Math.PI / 180 : front.polar;
    controls.rotateLeft(controls.getAzimuthalAngle() - yaw);
    controls.rotateUp(controls.getPolarAngle() - polar);
  };
  function aim(name) {
    if (Object.hasOwn(cameras, name)) {
      const {target: [x, y, z], zoom} = cameras[name];
      return { target: new Vector3(x, z, -y), zoom };
    }
    const group = name && groups.get(name);
    if (!group) return home;
    group.updateWorldMatrix(true, true);
    const box = new Box3().setFromObject(group), size = box.getSize(new Vector3());
    return { target: box.getCenter(new Vector3()), zoom: Math.min(controls.maxZoom, 6.5 / Math.max(size.x, size.y * 1.4, size.z, 1.2)) };
  }
  function to(name, glide = 450, seat, shot) {
    tracking = false;
    const wasGarden = garden();
    current = groups.has(name) || Object.hasOwn(cameras, name) ? name : null;
    const outside = garden();
    // The desk close-up can face away from the next meal. Only discard a preset,
    // never a manual orbit. A trip outdoors also saves a usable indoor angle.
    const leaveDetail = closeUp && (outside || seat);
    if (!wasGarden && outside) indoorAngles = leaveDetail ? front : angles();
    if (leaveDetail) closeUp = false;
    tools.hidden = !outside;
    orbit.hidden = outside || !!eyeAt;
    if (outside) select.value = current;
    if (outside !== wasGarden) coverHouse(outside);
    const tab = outside ? 'yard' : current ?? '';
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === tab));
    if (motion.matches) glide = 0;
    const from = { target: controls.target.clone(), zoom: stage.camera.zoom, ...angles() };
    const radius = stage.camera.position.distanceTo(controls.target), goal = { ...aim(current) };
    if (seat) {
      const [x,y,z] = seat.seat ?? seat.at;
      goal.target = new Vector3((3*x+seat.at[0])/4,z+(seat === live.places.burner ? .53 : .24),-(3*y+seat.at[1])/4);
    }
    if (shot) {
      const [x,y,z] = shot.focus;
      goal.target = new Vector3(x,z,-y);
    }
    goal.zoom = focusZoom(goal.zoom, { seat, shot, playing: playingUntil });
    if (current === 'weather' && canvas.clientWidth < 600) goal.zoom = controls.maxZoom;
    if (outside) gardenTarget = goal.target;
    const view = GARDEN_VIEWS[current];
    const end = shot ? {azimuth:shot.angle*Math.PI/180, polar:(90-shot.height)*Math.PI/180} : outside ? { azimuth: view.azimuth * Math.PI / 180, polar: (90 - view.elevation) * Math.PI / 180 }
      : wasGarden ? indoorAngles : leaveDetail ? front : from;
    // Cross the north meridian along the shorter arc and clamp only at the end of a return trip.
    const turn = end.azimuth - from.azimuth, arc = Math.atan2(Math.sin(turn), Math.cos(turn));
    orbitLimits(outside || wasGarden);
    const started = performance.now();
    cancelAnimationFrame(timer);
    const step = (now) => {
      const t = glide ? Math.max(0, Math.min(1, (now - started) / glide)) : 1, k = t * t * (3 - 2 * t);
      controls.target.lerpVectors(from.target, goal.target, k);
      stage.camera.position.setFromSphericalCoords(radius, from.polar + (end.polar - from.polar) * k, from.azimuth + arc * k).add(controls.target);
      stage.camera.zoom = from.zoom + (goal.zoom - from.zoom) * k;
      stage.camera.updateProjectionMatrix();
      if (t === 1) orbitLimits(outside);
      controls.update();
      redraw();
      if (t < 1) timer = requestAnimationFrame(step);
    };
    if (glide) timer = requestAnimationFrame(step); else step(started);
  }
  /** A deliberate garden close-up still has the yard tab and the view selector to get back. */
  const away = () => garden() ? controls.target.distanceTo(gardenTarget) > 6
    : controls.target.distanceTo(home.target) > 6 || stage.camera.zoom < 0.8;
  // Follow the existing walk frames. A manual orbit, roof change or view selection always takes over.
  function travel(view) {
    if (eyeAt) return;
    // In-place events have no journey. Frame once, never on repeated snapshots or a manual override.
    const startedHere = !journey && view.until && view.until !== playingUntil;
    playingUntil = view.until;
    if (closeUp === 'burner' && !view.moving && !playingUntil && view.at === 'kitchen') to('dining', 670, live.places.kitchen);
    if (journey && journey === view.at && !routine.settled) return;
    if (view.moving) {
      if (journey !== view.at) followedAt = undefined;
      journey = view.at;
      cancelAnimationFrame(timer);
      if (motion.matches) { to('yard', 0); coverHouse(false); }
      tracking = true;
    } else {
      if (startedHere || (tracking && journey === view.at && routine.settled === view.at)) {
        const place = live.places[view.at];
        if (place.outside) {
          const camera = view.at === 'blossom' ? 'cherry' : view.at;
          if (camera === 'garden' && actions?.place === 'garden') {
            to(camera,450,null,{...actions.detail(),angle:-76,height:39});
          } else to(Object.hasOwn(GARDEN_VIEWS,camera) ? camera : 'yard', 450, camera === 'garden' && !playingUntil ? undefined : place);
        } else {
          const room = ['table','kitchen','burner'].includes(view.at) ? 'dining' : view.at === 'bed' ? 'bedroom' : 'living';
          to(room, 450, place);
        }
      }
      journey = null;
      tracking = false;
    }
  }
  function followWalk(now) {
    if (!tracking || motion.matches) return;
    const at = sprite.object.position;
    if (!indoors.visible && (inside([at.x, at.y], FOOTPRINT) || (at.x > 5.3 && Math.abs(at.y) < 1))) coverHouse(false);
    const dt = followedAt === undefined ? 1/60 : Math.max(0, Math.min(0.06, (now - followedAt) / 1000));
    followedAt = now;
    delta.set(at.x, 0.55, -at.y).sub(controls.target).multiplyScalar(1 - Math.exp(-dt / 0.085));
    controls.target.add(delta);
    stage.camera.position.add(delta);
    stage.camera.zoom += (1.65 - stage.camera.zoom) * (1 - Math.exp(-dt / 0.111));
    stage.camera.updateProjectionMatrix();
    stage.camera.updateMatrixWorld();
  }
  function detail() {
    const plan = actions?.detail(gestures?.place);
    if (!plan) return;
    const at = actions.place || gestures.place;
    const room = at==='garden'||at==='swing'||at==='bench' ? at : at==='desk'||at==='sofa' ? 'living' : 'dining';
    to(room, at === 'garden' ? 560 : at === 'burner' ? 480 : 0, null, plan);
    closeUp = at;
  }
  return { detail, to, away, garden, travel, syncOrbit, followWalk, get current() { return current; } };
}

/** A click (not a drag) on a zone's furniture looks closer at that zone; clicking anything else while close steps back. */
function watchClicks(focus) {
  const ray = new Raycaster(), down = new Vector2();
  canvas.addEventListener('pointerdown', (e) => down.set(e.clientX, e.clientY));
  canvas.addEventListener('pointerup', (e) => {
    if (down.distanceTo(new Vector2(e.clientX, e.clientY)) > 5) return;
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2((e.clientX - box.left) / box.width * 2 - 1, 1 - (e.clientY - box.top) / box.height * 2), stage.camera);
    if (weatherBoard.board.visible && ray.intersectObject(weatherBoard.face).length) return;
    if (!indoors.visible) return;
    const hit = ray.intersectObjects([...groups.values()].filter(g => g.visible), true)[0];
    let name = hit?.object.parent.name;
    if (['mouse','editor','progress','pointer','caret'].includes(name)) name='zone_desk';
    if (name === 'windowWall') name = hit.point.x < -2.2 ? 'zone_kitchen' : 'zone_bed';
    if (name === 'shell' && Math.abs(hit.point.y - PLACES.bed.at[2]) < 1e-4) name = 'zone_bed';
    if (name === 'thing_pot' || name === 'thing_steam' || ['simmer','ladle','lid','broth'].includes(name)) { document.getElementById('notes').open = true; focus.to('dining'); }
    else if (name?.startsWith('zone_') && name !== focus.current) focus.to(name);
    else if (focus.current && !focus.garden()) focus.to(null);
  });
}

/** In her eyes: dragging turns her head. */
function watchLooking([x, y, heading = 0, pitch = 0, floor = 0]) {
  let turn = heading * Math.PI / 180, tilt = pitch * Math.PI / 180, last = null;
  const look = () => { stage.lookFrom([x, y, floor], turn, tilt); redraw(); };
  canvas.addEventListener('pointerdown', (e) => { last = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointerup', () => { last = null; });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    turn -= (e.clientX - last[0]) * 0.005;
    tilt = Math.max(-1.2, Math.min(1.2, tilt + (e.clientY - last[1]) * 0.005));
    last = [e.clientX, e.clientY];
    look();
  });
  look();
}

/** Page elements pinned to points in the room and yard. */
function createBubbles() {
  const her = sprite.object.position;
  const tag = document.getElementById('crop-tag'), [x, y] = yardThing('bed').at;
  let hasLife = false;
  const pins = [
    [document.getElementById('alarm'), () => ANCHORS.alarm],
    [document.getElementById('lock'), () => ANCHORS.mirror],
    [document.getElementById('where'), () => [her.x, her.y + ride.position.y, her.z + ride.position.z + 1.2]],
    [tag, () => [x-.78, y-.48, GROUND], '5px'],
  ];
  function place() {
    const box = canvas.getBoundingClientRect();
    // Label the front rim only from the front. Turning behind the roof hides it.
    const visible = hasLife && !eyeAt && !gardenAction(actions?.current?.action) && (focus.current === 'yard' || focus.current === 'garden' || focus.current === 'house')
      && controls.target.z < stage.camera.position.z;
    if (tag.hidden === visible) tag.hidden = !visible;
    for (const [el, at, offset = '-100%'] of pins) {
      if (el.hidden) continue;
      const p = stage.world.localToWorld(new Vector3(...at())).project(stage.camera);
      if (el.id === 'where') {
        // The cutout stays upright as the view tilts. Measure from its anchor.
        if (actions?.current || (gestures?.place && !routine.standing)) {
          const anchor = stage.world.localToWorld(her.clone().add(ride.position)).project(stage.camera);
          const height = routine.standing || !live.places[routine.settled]?.seat ? 1.1 : .94;
          p.y = anchor.y + 2 * height * stage.camera.zoom / (stage.camera.top-stage.camera.bottom);
        }
        el.style.visibility = p.y > (focus.current==='garden' ? .69 : .9) ? 'hidden' : '';
      }
      el.style.transform = `translate(-50%, ${offset}) translate(${box.left + (p.x + 1) / 2 * box.width}px, ${box.top + (1 - p.y) / 2 * box.height}px)`;
    }
  }
  function show(state, timeZone, name, view) {
    hasLife = Boolean(state.life);
    pins[0][0].hidden = eyeAt || !state.alarm;
    if (state.alarm) pins[0][0].textContent = '⏰ ' + clockText(state.alarm.at, timeZone) + (state.alarm.note ? ' · ' + state.alarm.note.slice(0, 16) : '');
    pins[1][0].hidden = eyeAt || state.mirrorOpen;
    const out = PLACES[view.at]?.outside ? PLACES[view.at] : null;
    const badge = pins[2][0];
    badge.hidden = !!eyeAt || (!out && !view.kind);
    badge.classList.toggle('indoors', !out && !view.moving);
    badge.classList.toggle('recent', !!view.kind);
    if (view.kind) badge.textContent = (out ? out.name + ' · ' : '') + view.text.replace(/^刚刚 · /, '');
    else if (out) badge.textContent = `${name} · ${out.name}`;
  }
  return { place, show };
}
const bubbles = createBubbles();
const homeButton = document.getElementById('home');

/**
 * Her cottage as dsh-world keeps it, or null while she does not live here: her own land, her changes to the yard, the
 * pot, the laundry and the garden bed. A land made by rules this page does not know is reported and not drawn over.
 */
function createLife() {
  let seed = SHOWN_SEED, world = null, table = 'round', picture = 'whale';
  return {
    show(life) {
      const preset = tablePreset(life?.tablePreset);
      const art = preset === 'studio' ? artPreset(life?.artPreset) : 'whale';
      if (preset !== table || art !== picture) {
        const replacement = createSet();
        buildTable(replacement, preset, art);
        const key = 'zone_table', next = replacement.build(materials).get(key), previous = groups.get(key);
        indoors.remove(previous);
        previous.traverse(o => o.geometry?.dispose());
        groups.set(key, next);
        indoors.add(next);
        stage.shadowsDirty();
        table = preset;
        picture = art;
      }
      const wanted = life?.seed ?? SHOWN_SEED;
      if (wanted !== seed || !world) {
        try {
          world = createWorld({ seed: wanted, version: life?.generator ?? GENERATOR });
          seed = wanted;
          setFault('seed', null);
        } catch {
          setFault('seed', `她的院子是第 ${life.generator} 版的规则长出来的，这一版小屋画不了，请更新小屋。`);
        }
      }
      if (world) land.show(world, yardChanges(life));
      if (pot.visible !== Boolean(life?.pot) || steam.visible !== (life?.pot?.ready === true)) stage.shadowsDirty();
      pot.visible = Boolean(life?.pot);
      steam.visible = life?.pot?.ready === true;
    },
  };
}
const life = createLife();

/** ?hour=H shows that hour's light, for looking at the night without waiting for it. */
let fixedHour = window.isReplay ? 22 : (params.has('hour') ? Number(params.get('hour')) : null);
/** ?weather=rain shows that weather while she does not live here (where it is otherwise always fine). */
const fixedWeather = params.get('weather');
/** The light of her world's time of day and the weather her partner set, inside and out. */
function showDaylight(timeZone, weather) {
  const sky = daylight(fixedHour ?? localHour(Date.now(), timeZone));
  const values = weathered(sky, weather);
  rain.set(weather === 'rain');
  lighting = values;
  light(values, !indoors.visible);
  land.light(values, sky.stars);
  sprite.tint(values.her);
  stage.hazeColor(values.sky[1]);
}

/** Nothing is drawn before the first snapshot has said whose land this is (or failed to). */
let ready = false, pending = 0, last = 0, interactive = false, seatFrame;
const seatPoint = new Vector3();
const [gardenX,gardenY,gardenZ] = GARDEN_VIEWS.garden.target;
const gardenFocus = new Vector3(gardenX,gardenZ,-gardenY);
function seatVisible(place) {
  const camera = stage.camera;
  camera.updateMatrixWorld();
  const p = stage.world.localToWorld(seatPoint.set(...(live.places[place].seat ?? live.places[place].at))).project(camera);
  return Math.abs(p.x) <= 1 + 0.55*camera.zoom/camera.right && Math.abs(p.y) <= 1 + 1.2*camera.zoom/camera.top;
}
function draw(now) {
  pending = 0;
  if (!ready || document.hidden) return;
  // Only coalesce ambient video and rain. Walking, camera moves and new snapshots draw immediately.
  if (eco.checked && rain.falling && !interactive && last && now - last < 1000 / 30 - 0.6) {
    redraw(false);
    return;
  }
  interactive = false;
  focus.followWalk(now);
  const view = stage.viewpoint();
  rain.step(last ? (now - last) / 1000 : 0, view);
  last = rain.falling ? now : 0;                             // after a pause the rain does not jump
  land.follow(view.x, view.y, view.reach);
  land.sky.position.set(view.x, view.y, 0);                  // the sky rides along with her eyes
  if (!eyeAt) {
    const seated = routine.settled === 'swing' && !routine.standing;
    const angle = sway(land.swing, seated, now, motion.matches);
    // Keep the saved seat and walking path stationary. Only the displayed rider follows the arc.
    if (angle && land.swing) ride.position.set(...swingOffset(land.swing.position, live.places.swing.seat, angle));
    else ride.position.set(0, 0, 0);
    const at = sprite.object.position;
    const angleAtDoor = doorAngle(at, routine.crossing, motion.matches);
    if (angleAtDoor !== pivot.rotation.z) {
      if (angleAtDoor && !indoors.visible) coverHouse(false);
      // Only the endpoints need a new shadow atlas, not every step.
      if (!angleAtDoor || angleAtDoor === OPEN_ANGLE) stage.shadowsDirty();
      pivot.rotation.z = angleAtDoor;
    }
    const covered = !indoors.visible && inside([at.x, at.y], FOOTPRINT);
    sprite.occlude(covered);
    const active = gestures?.place && gestures.place === routine.settled && !routine.standing;
    const working = actions?.place && actions.place === routine.settled && !routine.standing;
    const visible = !covered && (active || working || (poses && seated && land.swing)) && seatVisible(routine.settled);
    actions?.sample(working && visible, motion.matches);
    const playing = !covered && sprite.face(stage.camera, routine, active && visible
      ? key => gestures.paint(stage.camera, motion.matches, key, actions) : null);
    // An occupied swing and an action share one wake-up. Rain already drives the room.
    const acting = actions?.draw(lighting?.her);
    poses?.phase?.(actions?.current?.phase);
    clearTimeout(seatFrame);
    seatFrame = undefined;
    if (visible && !motion.matches && !rain.falling && (acting || playing || (seated && land.swing))) {
      seatFrame = setTimeout(() => redraw(false), 1000 / 24);
    }
  }
  // The movable stool is the only indoor prop which can change position between snapshots.
  const stool = groups.get('thing_stool').position;
  if (!stoolAt.equals(stool)) { stage.shadowsDirty(); stoolAt.copy(stool); }
  // From the north the house lies between the orthographic camera and
  // the bed. Cut it away for this shot only, retaining the user's roof state.
  const cutaway = poses?.sowing && focus.current==='garden' && stage.camera.zoom>1.5 && stage.camera.position.z < controls.target.z &&
    controls.target.distanceToSquared(gardenFocus)<2.25;
  const house = indoors.visible ? indoors : exterior;
  if(cutaway)house.visible=false;
  try { stage.render(); }
  finally { if(cutaway)house.visible=true; }
  bubbles.place();
  homeButton.hidden = Boolean(eyeAt) || !focus.away();
  if (rain.falling) redraw(false);                                // rain keeps the frames coming; otherwise only a change draws
}
const stoolAt = new Vector3();
const redraw = (urgent = true) => {
  if (document.hidden) return;
  if (urgent) interactive = true;
  pending ||= requestAnimationFrame(draw);
};
eco.addEventListener('change', redraw);
motion.addEventListener('change', redraw);
canvas.addEventListener('webglcontextrestored', redraw);
controls.addEventListener('change', redraw);
function fit() { stage.resize(canvas.clientWidth, canvas.clientHeight, Math.min(window.devicePixelRatio, 2)); redraw(); }
new ResizeObserver(fit).observe(canvas);
let expiry, fetching = false;
const show = (id, text) => {
  const el = document.getElementById(id);
  if (el.textContent !== text) el.textContent = text;
};
const observer = createObserver();
const previewActivity = window.cottageActivity;
let latest, lastLife = false;
function present() {
  if (!latest) return;
  const { state, timeZone, name } = latest;
  clearTimeout(expiry);
  // Begin at the saved place even when the first snapshot already contains an event.
  if (state.life && !lastLife && Object.hasOwn(PLACES, state.life.at)) {
    routine.live(state.life.at, false, null, poses?.standAt === state.life.at);
  }
  lastLife = !!state.life;
  const now = Date.now(), view = observer.read(state, now, routine.standing ? null : routine.settled, stove ? 'burner' : 'kitchen');
  const destination = stove && view.kind === 'cook' ? 'burner' : view.at;
  if (!view.at || !routine.live(destination, state.her === 'work', view.clip, poses?.standAt === view.at)) routine.go(state.her);
  gestures?.observe(view, now);
  actions?.observe(view, state.life, now);
  focus.travel(destination === view.at ? view : {...view, at:destination});
  focus.syncOrbit();
  show('activity', view.text);
  bubbles.show(state, timeZone, name, view);
  previewActivity?.(view, state.life?.activity?.until);
  if (view.until) expiry = setTimeout(() => { present(); redraw(); }, (view.nextAt ?? view.until) - now + 1);
  const hour = fixedHour ?? localHour(now, timeZone);
  weatherBoard.update(state.life,timeZone,now,hour);
  show('time', [Math.floor(hour), Math.round(hour * 60) % 60].map(n => String(n).padStart(2, '0')).join(':'));
  const sky = { sunny: '晴', cloudy: '多云', rain: '雨' }[state.life?.weather?.kind ?? fixedWeather ?? 'sunny'];
  show('sky', sky ? '庭院 · ' + sky : '');
  const notes = notebook(state.life, timeZone);
  for (const [id, text] of Object.entries(notes)) show(id, text);
  show('crop-name', state.life ? notes.crop : '');
  const furniture = furnishing(state.life);
  show('furnishings', state.life ? '电脑桌 ＋ ' + furniture.label : '—');
  const location = state.life?.at === 'table' ? furniture.name : PLACES[state.life?.at]?.name;
  show('caption', !state.life ? '小屋暂未接入生活状态。' : view.remaining
    ? '还有 ' + view.remaining + ' 项活动待展示，存档位置为' + location + '。'
    : view.kind || view.at !== state.life.at
    ? '画面跟随最近的活动，存档位置仍为' + location + '。' : '拖动画面可以环顾，点击家具可以拉近。');
}

/** Reads the console snapshot now and every POLL_MS; a failed read is shown and the room keeps its last state. */
async function follow() {
  if (fetching) return;
  fetching = true;
  try {
    const response = await fetch(SNAPSHOT_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const snapshot = await response.json(), state = roomState(snapshot);
    if (state.life && window.__dshWeatherSource) state.life = { ...state.life, weatherSource: window.__dshWeatherSource };
    life.show(state.life);
    showDaylight(snapshot.timeZone, state.life?.weather?.kind ?? fixedWeather ?? 'sunny');
    latest = { state, timeZone: snapshot.timeZone, name: snapshot.name && snapshot.name !== 'TA' ? snapshot.name : '她' };
    present();
    setFault('snapshot', null);
  } catch (error) {
    setFault('snapshot', `读不到世界状态：${error?.message ?? error}`);
  }
  fetching = false;
  if (!ready) {
    ready = true;
    const start = stage.viewpoint();
    land.follow(start.x, start.y, start.reach, true);
    const selected=params.get('show');
    if (!window.isReplay && ['reading','cook','water','harvest','cookGarden','computer','sequence'].includes(selected)) {
      setTimeout(()=>{const field=document.getElementById('event');field.value=selected;if(field.value===selected){field.dispatchEvent(new Event('change'));document.getElementById('trigger').click();}},550);
    }          // the house never shows standing on nothing
  }
  redraw();
}

const focus = createFocus();
if (actions) poses.bindActions?.({actions, gestures, detail:focus.detail, stage, sprite, routine,
  door:pivot, wall:groups.get('entryWall'), bowl:groups.get('bowl'), pending:() => !!seatFrame});
if (eyeAt) {
  for (const ui of document.querySelectorAll('nav, header')) ui.hidden = true;
  watchLooking(eyeAt);
} else watchClicks(focus);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const panel = document.querySelector('details[open]');
  if (panel) panel.open = false;
  else if (!eyeAt) focus.to(null);
});
document.addEventListener('pointerdown', event => {
  for (const panel of document.querySelectorAll('details[open]')) if (!panel.contains(event.target)) panel.open = false;
});
homeButton.addEventListener('click', () => focus.to(null));
fit();
follow();
setInterval(() => { if (!document.hidden) follow(); }, POLL_MS);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(seatFrame); seatFrame = undefined; cancelAnimationFrame(pending); pending = last = 0; }
  else { redraw(); follow(); }
});
if (!eyeAt && params.has('focus')) {
  const wanted = params.get('focus');
  focus.to(wanted === '' ? null : wanted, 0);
}

let pendingDemo;
window.addEventListener('cottage-demo', e => {
  fixedHour = e.detail.hour;
  if (e.detail.stop) observer.cancel();
  cancelAnimationFrame(pendingDemo);
  const refresh = () => { if (fetching) pendingDemo = requestAnimationFrame(refresh); else follow(); };
  refresh();
});

// DSH integration bridge (used by the ported hand-account, weather, hotspot and chat scripts).
window.__newCottage = {
  THREE,
  groups, stage, controls, focus, live, weatherBoard, canvas, redraw, present, follow,
  getSnapshot: () => latest, getHour: () => fixedHour, getReady: () => ready, indoor: () => indoors.visible,
  getFocus: () => focus.current,
  project: ([x, y, z]) => {
    const p = new Vector3(x, y, z).project(stage.camera);
    const box = canvas.getBoundingClientRect();
    return { x: box.left + (p.x + 1) / 2 * box.width, y: box.top + (1 - p.y) / 2 * box.height, z: p.z };
  },
  raycastAt: (clientX, clientY) => {
    const box = canvas.getBoundingClientRect();
    const r = new Raycaster();
    r.setFromCamera(new Vector2((clientX - box.left) / box.width * 2 - 1, 1 - (clientY - box.top) / box.height * 2), stage.camera);
    let hits = [];
    if (weatherBoard.board.visible) hits = r.intersectObject(weatherBoard.face);
    if (hits.length) return [{ group: 'weatherBoard', point: hits[0].point.toArray() }];
    return r.intersectObjects([...groups.values()].filter((g) => g.visible), true).slice(0, 5).map((h) => {
      let pid = null;
      try { const a = h.object.geometry?.attributes?.pid; if (a && h.face) pid = a.getX(h.face.a); } catch { /* no pid */ }
      return { group: h.object.parent?.name || '', point: h.point.toArray(), pid, faceIndex: h.faceIndex ?? null, meshUuid: h.object.uuid };
    });
  },
  setFocus: (name) => focus.to(name),
  ready: true,
};
window.dispatchEvent(new CustomEvent('new-cottage-ready'));
