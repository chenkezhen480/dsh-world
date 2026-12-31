// T83 desk and meal gestures share the room's observer, visibility and frame budget.
import {wateringCan} from "cottage/js/can.js";
import {harvestProps} from "cottage/js/basket.js";
import {utensils} from "cottage/js/kitchen.js";
import {createActor} from "cottage/js/actionActor.js";
import {Vector3} from "cottage/vendor/three/build/three.module.js";
import {direction,garden,gardenAction} from "cottage/js/poses.js";
import {bindProps, plans} from "cottage/js/actionProps.js";
import {activityAt, actionFrame} from "cottage/js/actionTracks.js";

const portraits = {
  sofa:{focus:[2.10,-.56,.76],angle:2,height:22},
  bench:{focus:[-5.61,-3.44,.52],angle:28,height:27},
  swing:{focus:[-6.05,2.03,.66],angle:4,height:26},
};

export function createActions(stage, materials, groups, sprite, poses, stove, changed, fault) {
  const {camera,target} = stage;
  const planting = poses.sowing && poses.walker && {soil:new Vector3(...garden.soil)};
  const gardenTools = !!(planting && poses.gardenTools);
  const basket = gardenTools && harvestProps(stage,materials,garden.feet);
  let can;
  const kitchen = stove && utensils(groups, stove);
  const furniture = bindProps(groups), get = key => groups.get(key);
  // The static mouse is the last shape in the merged desk. Draw its movable twin only while working.
  const mouse = get('mouse').children[0];
  const desk = get('zone_desk').children.find(m => m.material === mouse.material).geometry;
  const tip = mouse.geometry.attributes.position, body = desk.attributes.position;
  const cutoff = body.count - tip.count;
  if (desk.index || mouse.geometry.index || cutoff <= 0 ||
      !tip.array.every((v,i) => v === body.array[cutoff*3+i])) throw Error('书桌鼠标几何不匹配');
  function showProps(action) {
    const typing = action === 'desk';
    if (typing !== get('editor').visible) {
      desk.setDrawRange(0,typing ? cutoff : body.count);
      stage.shadowsDirty();
    }
    kitchen?.show(action === 'cook');
    get('bowl').visible = ['round','linen','kitchen'].includes(action);
    for (const key of ['progress','caret','pointer','editor','mouse']) get(key).visible = typing;
    if (!typing) get('mouse').position.set(0,0,0);
  }
  showProps();
  let actor, loading, action, view = {}, current, deskView;
  let facing;
  function prepare() {
    loading ??= createActor(stage,poses.actions,poses.url('actions')).then(value => {
      actor = value;
      changed();
    }, fault);
    return actor;
  }
  function observe(event, life, now) {
    view = event;
    const previous = action;
    action = activityAt(view, life?.tablePreset, now, !!kitchen, !!planting, gardenTools);
    if (basket) basket.observe(event,life,now);
    if (action || (view.moving && ((kitchen && view.kind === 'cook') || (planting && (view.kind === 'plant' || (gardenTools && gardenAction(view.kind))))))) prepare();
    if (action !== previous) facing = undefined;
  }
  // Sample once before either depth layer draws. When sowing face-on,
  // replaceFront will supply the walking plane's body for this frame.
  function sample(visible,reduced) {
    current = actor && visible ? actionFrame(action,view,Date.now(),reduced) : null;
    if (planting) poses.walker.deferFront = current?.action === 'plant';
  }
  function draw(tint) {
    const x = camera.position.x-target.x, y = camera.position.y-target.y, z = camera.position.z-target.z;
    const a = Math.atan2(x,z), b = Math.atan2(y,Math.hypot(x,z));
    const typing = current?.desk;
    const seated = current && !current.cook && !current.standing;
    if (seated) {
      const {bowl,seat} = plans[action];
      const heading = typing ? [0,1] : [bowl[0]-seat[0],bowl[1]-seat[1]];
      facing = direction(heading, {x:Math.cos(a),y:Math.sin(a)}, facing);
    }
    const rear = seated && facing === 'back';
    deskView = typing ? (rear ? 'rear' : 'side') : undefined;
    showProps(current?.action);
    sprite.showPicture(!current);
    if (actor) actor.sprite.visible = !!current;
    if (current?.action === 'water') can ??= wateringCan(stage,materials,garden.feet);
    const held = can?.(current?.action === 'water' ? current : null);
    const head = basket && basket.frame(current?.action === 'harvest' ? current : null);
    if (!current) return false;
    if (action === 'water' || action === 'harvest') {
      actor.view({a,b,tint,flip:1,gardenView:'left',tool:action,seat:sprite.object.position});
      actor.apply(current,action === 'water' ? held : head);
      return true;
    }
    if (action === 'plant') {
      const {layers,view,replaceFront} = poses.walker;
      const gardenView = layers ? view : Math.sin(a)>0 ? 'right' : 'left';
      if(gardenView==='front')sprite.showPicture(true);
      actor.view({a,b,tint,flip:gardenView==='right'?-1:1,gardenView,seat:sprite.object.position});
      actor.apply(current,{...planting,layers,replaceFront});
      return true;
    }
    actor.view({a,b,tint,flip:typing && facing === 'right' ? -1 : 1,rear,seat:sprite.object.position});
    actor.apply(current, current.cook ? kitchen.apply(current) : furniture(current,a,b));
    return true;
  }
  return {
    observe, sample, draw,
    seated(frame, key, scale, props) {
      return prepare()?.seated(frame, key, scale, props);
    },
    get activity() { return action; },
    get place() { return action === 'cook' ? 'burner' : action && view.at; },
    get cooking() { return !!kitchen?.active; },
    get current() { return current; },
    get deskView() { return deskView; },
    get harvestView() { return basket && basket.status(); },
    get loaded() { return !!actor; },
    detail(seated) { return gardenAction(action) ? garden.detail : action === 'cook' ? kitchen.detail : plans[action] ?? portraits[seated]; },
  };
}
