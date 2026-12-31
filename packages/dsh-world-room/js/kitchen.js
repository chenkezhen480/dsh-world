import {Quaternion,Matrix4,Vector3} from "cottage/vendor/three/build/three.module.js";
import {station,sample,lidRest,restX} from "cottage/js/cookTracks.js";

const up=new Vector3(0,0,1);

// Use the same diagonal kitchen frame as the stove.
// This is only a render destination, never a new place in the save or event.
export function arrange(set,frame){
  const hob=frame.world([0,0,0]);
  const along=frame.world([1,0,0]).sub(hob);
  const out=frame.world([0,-1,0]).sub(hob);
  const point=([u,d,h])=>hob.clone().addScaledVector(along,u).addScaledVector(out,d).addScaledVector(up,h);

  // A low trivet at her left, clear of both hot plates and the spoon rest.
  const pad=frame.at([lidRest[0],-lidRest[1],-.034]);
  pad.cyl(.105,.019,[0,0,0],'walnut',{segs:32});
  pad.cyl(.102,lidRest[2]+.015,[0,0,.019],'wood_light',{segs:32});
  // A small ceramic spoon rest on the front lip. Merge into the stove for idle frames.
  const rest=frame.at([restX,-.164,-.034],-.07);
  rest.ball(.107,[0,0,.005],'indigo',[1,.32,.057]);
  rest.ball(.103,[0,0,.009],'cream',[1,.30,.058]);
  // The bowl sits on a low pad and the sloping stem has its own raised support.
  rest.ball(.016,[-.068,-.011,.0102],'cream',[1,.68,.30]);
  rest.box([.024,.041,.0200],[.063,.003,.011],'cream',{soft:true,bevel:.005});
  const bowl=set.zone('simmer');
  bowl.lathe([[0,0],[.085,0],[.095,.012],[.095,.1],[.10,.105],[.089,.105],[.086,.058],[0,.052]],
    [0,0,0],'cream',{segs:32});
  bowl.lathe([[.094,.098],[.099,.098],[.099,.109],[.089,.109],[.089,.098]], [0,0,0],'navy',{segs:32});
  for(const s of [-1,1])bowl.box([.05,.022,.016],[s*.112,0,.085],'navy');
  const soup=set.zone('broth');
  soup.cyl(.088,.024,[0,0,.057],'honey',{segs:32});
  for(let i=0;i<12;i++){
    const a=i*2.39996,r=.02+.055*i/12;
    soup.ball(i%4?.009:.014,[r*Math.cos(a),r*Math.sin(a),.081],
      ['cream','brick','leaf','lace'][i%4],[1,.68,.28],{detail:1});
  }
  const lid=set.zone('lid');
  lid.cyl(.098,.005,[0,0,-.004],'navy',{segs:32});
  lid.lathe([[0,0],[.09,0],[.05,.03],[0,.035]],[0,0,0],'navy',{segs:32});
  lid.cyl(.01,.032,[0,-.041,.016],'gold');
  lid.ball(.017,[0,-.041,.046],'gold');
  // The spoon is one rigid straight wooden shaft, all dimensions in its local frame.
  function spoon(wood){
    wood.ball(.039,[0,0,0],'wood',[.74,.31,1]);
    wood.ball(.031,[0,-.005,-.002],'wood_light',[.74,.28,1]);
    wood.cyl(.008,.192,[0,0,.024],'wood_light',{r2:.011,segs:12});
    wood.cyl(.0115,.014,[0,0,.188],'indigo');
    wood.cyl(.012,.004,[0,0,.201],'gold');
    wood.ball(.011,[0,0,.216],'wood_light');
  }
  spoon(set.zone('ladle'));
  // Put the resting spoon last in the counter geometry. It stays visible even
  // before the first cook, without a dedicated draw when the kitchen is idle.
  const f=sample(0);
  const angle=new Quaternion().setFromUnitVectors(up,point(f.axis).sub(hob).normalize());
  spoon(set.zone('zone_kitchen').in(new Matrix4().makeRotationFromQuaternion(angle).setPosition(point(f.tip))));
  set.zone('drip').ball(.009,[0,0,0],'honey',[1,1,1.45],{detail:1});
  return {hob,along,point,floor:point(station).toArray(),facing:[-out.x,-out.y]};
}
export function utensils(groups,{hob,along,point}){
  const get=name=>groups.get(name);
  const pan=get('simmer'),lid=get('lid'),soup=get('broth'),ladle=get('ladle'),drip=get('drip');
  const pot=get('thing_pot');
  const wood=ladle.children[0],counter=get('zone_kitchen').children.find(m=>m.material===wood.material).geometry;
  const total=counter.attributes.position.count,cut=total-wood.geometry.attributes.position.count;
  if(cut<=0||counter.index||wood.geometry.index)throw Error('检查料理台的合批顺序');
  pan.position.copy(hob);lid.rotation.z=pan.rotation.z=Math.atan2(along.y,along.x);
  soup.position.copy(hob);
  for(const group of [pan,lid,soup,ladle,drip]){
    group.visible=false;
    for(const mesh of group.children)mesh.castShadow=false;
  }
  // Keep the real pot's visibility under life.show(). A cancelled clip or a
  // camera cut restores it without changing the stored dish or the steam flag.
  function show(on){
    if(on===pan.visible)return;
    counter.setDrawRange(0,on?cut:total);
    for(const mesh of pot.children)mesh.visible=!on;
    pan.visible=lid.visible=soup.visible=ladle.visible=on;
    drip.visible=false;
  }
  const seat=point(station);
  const center=seat.clone().lerp(hob,.39);center.z=.503;
  const detail={focus:center.toArray(),angle:-10,height:26};
  function apply(f){
    lid.position.copy(point(f.cap));
    lid.rotation.z=pan.rotation.z+f.twist;
    soup.rotation.z=-f.turn*4.82;
    ladle.position.copy(point(f.tip));
    const grip=point(f.grip);
    ladle.quaternion.setFromUnitVectors(up,grip.clone().sub(ladle.position).normalize());
    drip.visible=f.drop>0;
    if(drip.visible){
      drip.position.copy(ladle.position);
      drip.position.z-=.016+.086*f.drop*f.drop;
    }
    return {grip,knob:new Vector3(0,-.041,.046).applyQuaternion(lid.quaternion).add(lid.position),tip:ladle.position};
  }
  return {show,apply,detail,get active(){return pan.visible}};
}
