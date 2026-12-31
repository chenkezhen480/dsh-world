// What she does in the room: one fixed place while working or resting, a round of little pastimes while idle; or, while
// she lives here, going where dsh-world says she is and staying there.

const RUN = { clip: ['run'], speed: 1.45 };       // sideways: the side-view run, mirrored when she heads right
const STEP = { clip: ['step'], speed: 0.8 };      // toward or away from the viewer: the front-view walk
const STAY_MS = 10000;                            // one play of a clip
const HOP_MS = 380;
const gaitFor = (dx, dy) => Math.abs(dx) > Math.abs(dy) * 0.8 ? RUN : STEP;

/**
 * createRoutine(sprite, plan, things, redraw) owns where she is, what she is doing and where the movable things are.
 *   plan.places    { work, rest }: { at, clips }     she is put there at once
 *   plan.lane      points on the open floor she walks along, in order; plan.start is the stop she appears at
 *   plan.pastimes  idle: walk the lane to `stop`, step over to `at`, then play `clips`. Optional:
 *                    seat: [x, y, z]   hop onto a seat from `at`, and back off it afterwards
 *                    carry: name       first fetch that thing, set it down at `at`, stand on it; take it home afterwards
 *   plan.things    name -> { home: [x, y, z], stand: [x, y], stop, top }   where it lives, where she stands to lift it,
 *                                                                           the lane stop nearest to it, its height
 *   plan.live      { places, route } from places.js, for live()
 *   things         name -> the object in the scene
 * `go(where)` takes 'work' | 'rest' | 'idle' | 'away'; asking for the mode she is already in changes nothing.
 * `live(place, busy)` is for while she lives here: the first call puts her at that place, a later one walks her there
 * (off her seat, along the paths, up the next seat); `busy` plays the place's busy clips, while she is in a turn.
 */
export function createRoutine(sprite, plan, things, redraw, arrived = () => {}) {
  let mode = 'away', stop = 0, pastime = null, held = null, timer = 0, frame = 0;
  let home = null, busy = false, walking = false, crossing = false;     // live: the place she is at (or heading for), whether she is in a turn
  const at = sprite.object.position;
  let pose = null, queued = null;
  let stride = null, heading = null, standing = false, rise = 0;

  function halt() {
    stride = null;
    heading = null;
    crossing = false;
    rise = 0;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    held = queued = null;
    sprite.mirror(false);
    for (const [name, thing] of Object.entries(plan.things)) things[name].position.set(...thing.home);
  }
  /** A thing in her arms rides in front of her: clear of her picture, and low enough to leave her face showing. */
  function carryAlong() { if (held) things[held].position.set(at.x, at.y - 0.18, at.z + 0.04); }

  /** Walks through the points in turn (each [x, y] on the floor, or [x, y, z]), picking the clip by the way she is heading, then calls done. */
  function walk(points, done) {
    const route = points.filter(p => Math.hypot(p[0] - at.x, p[1] - at.y) > 0.01 || p !== points[0]);
    const trip = mode === 'live' && plan.live?.stride?.(at.toArray(), route);
    let elapsed = 0, last = performance.now(), gait = null;
    function stepTo(time) {
      stride = trip.sample(time);
      at.set(...stride.origin);
      heading = [Math.sin(stride.yaw), -Math.cos(stride.yaw)];
    }
    if (trip) stepTo(0);
    const tick = (now) => {
      // A hidden tab pauses frames: never leap on return. The first frame's time can be earlier than `last`: never step back.
      const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
      last = now;
      if (trip) {
        elapsed = Math.min(trip.duration, elapsed + dt);
        stepTo(elapsed);
        redraw();
        if (elapsed < trip.duration) frame = requestAnimationFrame(tick);
        else { stride = heading = null; done(); }
        return;
      }
      if (route.length) {
        const [x, y] = route[0], dx = x - at.x, dy = y - at.y, gap = Math.hypot(dx, dy);
        const here = gap < 1e-6;                             // a point she already stands on: no step to take, no heading to pick
        const next = gaitFor(dx, dy);
        if (!here) heading = [dx, dy];
        if (!here && (next !== gait || next === RUN)) { gait = next; sprite.play(gait.clip); sprite.mirror(gait === RUN && dx > 0); }
        const z = route[0][2] ?? 0, k = here ? 1 : Math.min(1, gait.speed * dt / gap);   // up the bed platform, down to the lawn: her feet follow the height on the way
        if (k === 1) { at.set(x, y, z); route.shift(); } else { at.x += dx * k; at.y += dy * k; at.z += (z - at.z) * k; }
        carryAlong();
        redraw();
      }
      if (route.length) frame = requestAnimationFrame(tick); else { heading = null; sprite.mirror(false); done(); }
    };
    frame = requestAnimationFrame(tick);
  }

  /** A little jump to a point, for getting onto and off seats. */
  function hop(to, done, direction = 0, seat = null) {
    // Retain the chair's orientation through the hop instead of flashing the front view.
    heading = plan.live?.facing?.[seat] ?? null;
    const from = at.clone(), started = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - started) / HOP_MS);
      rise = direction === 1 ? t : direction === -1 ? 1-t : 0;
      at.set(from.x + (to[0] - from.x) * t, from.y + (to[1] - from.y) * t, from.z + (to[2] - from.z) * t + 0.25 * Math.sin(Math.PI * t));
      redraw();
      if (t < 1) frame = requestAnimationFrame(tick); else { rise = 0; heading = null; done(); }
    };
    frame = requestAnimationFrame(tick);
  }

  const lane = (from, to) => { const out = [], step = to >= from ? 1 : -1; for (let i = from; i !== to + step; i += step) out.push(plan.lane[i]); return out; };
  /** Runs the steps one after another; each takes the function that starts the next. */
  const inTurn = (steps) => { const next = () => { const step = steps.shift(); if (step) step(next); }; next(); };
  const stay = (clips) => (next) => { sprite.play(clips); redraw(); timer = setTimeout(next, STAY_MS * clips.length); };

  function nextPastime() {
    const choices = plan.pastimes.length > 1 ? plan.pastimes.filter(p => p !== pastime) : plan.pastimes;
    const p = choices[Math.floor(Math.random() * choices.length)];
    const thing = p.carry && plan.things[p.carry], steps = [];
    let from = stop;
    if (thing) {
      steps.push(next => walk([...lane(from, thing.stop), thing.stand], next), (next) => { held = p.carry; carryAlong(); next(); });
      from = thing.stop;
    }
    steps.push(next => walk([...lane(from, p.stop), p.at], next));
    if (thing) steps.push((next) => { held = null; things[p.carry].position.set(p.at[0], p.at[1], 0); next(); }, next => hop([p.at[0], p.at[1], thing.top], next));
    if (p.seat) steps.push(next => hop(p.seat, next));
    steps.push(stay(p.clips));
    if (p.seat || thing) steps.push(next => hop([p.at[0], p.at[1], 0], next));
    if (thing) {
      steps.push((next) => { held = p.carry; carryAlong(); next(); }, next => walk([...lane(p.stop, thing.stop), thing.stand], next),
        (next) => { held = null; things[p.carry].position.set(...thing.home); next(); });
    }
    steps.push(nextPastime);
    pastime = p; stop = thing ? thing.stop : p.stop;
    inTurn(steps);
  }

  /** At a place she lives in: up its seat, then its clips. */
  function settle(place) {
    const steps = place.seat && !standing ? [next => hop(place.seat, next, 1, home)] : [];
    steps.push(() => {
      walking = false;
      if (queued) { const next = queued; queued = null; next(); return; }
      sprite.play(clipsAt(place));
      arrived(home);
      redraw();
    });
    inTurn(steps);
  }
  const clipsAt = place => pose ? [pose] : (busy && place.clips.busy) || place.clips.idle;

  return {
    get stride() { return stride; },
    get heading() { return heading; },
    get crossing() { return walking && crossing; },
    get standing() { return standing; },
    get rise() { return rise; },
    get settled() { return mode === 'live' && !walking ? home : null; },
    go(where) {
      if (where === mode) return;
      halt();
      mode = where; home = null; walking = false;
      const place = plan.places[where];
      if (place) { at.set(...place.at); sprite.play(place.clips); }
      else if (where === 'idle') { stop = plan.start; pastime = null; at.set(plan.lane[stop][0], plan.lane[stop][1], 0); nextPastime(); }
      else sprite.play(null);
      redraw();
    },
    live(id, working, clip = null, stand = false) {
      const { places, route } = plan.live, place = places[id];
      if (!place) return false;
      // A newer observation may arrive mid-route. Finish the current path instead of jumping off a distant seat.
      if (walking && (id !== home || stand !== standing)) { queued = () => this.live(id, working, clip, stand); return true; }
      queued = null;
      const turned = working !== busy || clip !== pose;
      pose = clip;
      busy = working;
      if (mode === 'live' && id === home && stand === standing) {
        if (turned && !walking) sprite.play(clipsAt(place));
        return true;
      }
      const from = mode === 'live' ? home : null;
      const wasSeated = from && places[from].seat && !standing;
      standing = stand;
      halt();
      mode = 'live'; home = id; walking = true;
      if (!from) { at.set(...(standing ? place.at : place.seat ?? place.at)); walking = false; sprite.play(clipsAt(place)); redraw(); return true; }
      crossing = !!places[from].outside !== !!place.outside;
      const travel = [];
      if (from !== id) plan.live.prepareWalk?.();
      rise = wasSeated ? 1 : 0;
      if (wasSeated) travel.push(next => hop(places[from].at, next, -1, from));
      if (from !== id) travel.push(next => walk(route(from, id), next));
      inTurn([...travel, () => settle(place)]);
      return true;
    },
  };
}
