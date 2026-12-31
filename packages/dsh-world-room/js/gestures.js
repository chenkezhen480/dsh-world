// The observer owns the event window. This player never polls or changes saved activities.
const seats = new Set(['sofa','bench','swing']);
const actions = new Set(['reading','listening','phone','chat']);

// Release exactly what is in her hands, even for a second interruption during a release.
function lower(frame, elapsed, span) {
  const x = elapsed / span, keep = 1 - x*x*(3-2*x);
  // Advance breathing and the tail normally rather than rewinding the action.
  const page = frame.page < .5 ? frame.page*keep : 1-(1-frame.page)*keep;
  const f = { ...frame, t:frame.t+elapsed, total:Math.min(frame.total,frame.t+span), page };
  for (const k of ['grasp','lift','open','energy','type','tap','swipe','lean','nod','beat']) f[k] *= keep;
  if (keep < .18) { f.eyes = 'front'; f.mouth = 'natural'; }
  return f;
}

export function gestureClock({sample, playTime, overlap}) {
  let current;
  function frame(now, reduce = false) {
    if (!current || now >= current.until) return null;
    const {kind, until, release, delay} = current;
    if (reduce) return sample(kind, kind === 'listening' ? 5 : 4.5);
    const t = Math.max(0, playTime - (until - now) / 1000);
    if (t < delay) return lower(release, t, delay);
    return sample(kind, (t-delay)*playTime/(playTime-delay));
  }
  return {
    observe({kind, at, until, moving}, now) {
      if (moving || !seats.has(at) || !actions.has(kind) || !Number.isFinite(until) || until <= now) {
        current = undefined;
        return;
      }
      if (current?.until === until && current.at === at && current.kind === kind) return;
      const release = current?.at === at && frame(now);
      const delay = release ? overlap * Math.max(release.energy,release.grasp) : 0;
      current = {kind, at, until, release, delay};
    },
    frame,
    get place() { return current?.at; },
  };
}

// One lazy atlas and one transparent render target shared by all four actions.
// Padding leaves room for the tail. The seat still projects onto the original master anchor.
export function createGestures(poses, renderer, changed, fault) {
  const art = poses.gestures, clock = gestureClock(art);
  const { W, H } = art, anchors = {};
  for (const [key,{seat}] of Object.entries(poses.anchors)) {
    if (seat) anchors[key] = {seat:[seat[0]+(W-poses.w)/2,seat[1]+(H-poses.h)/2]};
  }
  const sheet = {w:W, h:H, visibleHeight:poses.visibleHeight, anchors};
  let loading, batch, last, current;
  return {
    observe:clock.observe,
    get current() { return current; },
    get place() { return clock.place; },
    paint(camera, reduce, pose = 'frontSit', actor) {
      current = undefined;
      const f = clock.frame(Date.now(), reduce);
      if (!f) return;
      if (!batch) {
        loading ??= art.compositor(renderer).then(result => { batch = result; changed(); }, fault);
        return;
      }
      const {target,emit,flush} = batch;
      const size = renderer.domElement.height * camera.zoom / (camera.top-camera.bottom);
      const scale = size < poses.visibleHeight*.45 ? .5 : 1;
      if (pose !== 'frontSit') {
        const texture = actor?.seated?.(f, pose, scale, batch);
        if (texture) current = f;
        return texture && {sheet, texture, kind:f.kind};
      }
      const key = [f.kind,f.t,scale,f.lift,f.page].join('/');
      if (last !== key) {
        target.setSize(W*scale,H*scale);
        art.draw(emit,f);
        flush();
        last = key;
      }
      current = f;
      return { sheet, texture:target.texture, kind:f.kind };
    },
  };
}
