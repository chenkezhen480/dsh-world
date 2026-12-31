// Coordinates are in master pixels. +y points from the long rail into the garden.
import {createSet,COLORS,tiltX} from "cottage/js/kit.js";
import {Vector3} from "cottage/vendor/three/build/three.module.js";
import {canPose,worldPoint,handle,base,earth,arch,gripY,gripZ,shellProfile} from "cottage/js/water.js";

export function wateringCan(stage,materials,at){
  const set=createSet(),z=set.zone('land');
  Object.assign(COLORS,{pool:'#71c9c0',enamel:'#327780',mint:'#ceeee0',brass:'#e3ad59',ocean:'#254962'});
  const shell=z.fused();
  // Rolled rim, recessed opening and a narrow ring foot sized to the rail.
  shell.lathe(shellProfile,[0,0,0],'pool');
  shell.cyl(21,4,[0,0,-36],'enamel');
  shell.cyl(23,2,[0,0,-32],'brass');
  shell.cyl(23,1,[0,0,20],'ocean');
  shell.cyl(30,3,[0,0,29],'enamel');
  shell.cyl(23,1,[0,0,32],'ocean');
  shell.cyl(37.9,3,[0,0,-18],'mint');
  shell.cyl(37.4,2,[0,0,15],'mint');
  // Ceramic daisy badge, with the logo on both flanks.
  for(const side of [-1,1]){
    for(let i=0;i<6;i++){
      const a=i*Math.PI/3;
      shell.ball(4,[side*37,6*Math.cos(a),6*Math.sin(a)],'lace',[.52,1,1],{detail:0});
    }
    shell.ball(4.4,[side*38.5,0,0],'yellow',[.55,1,1],{detail:0});
  }
  function rod(y,z,u,v,r,c,end=r){
    shell.cyl(r,Math.hypot(u-y,v-z),[0,y,z],c,{r2:end,tilt:tiltX(-Math.atan2(u-y,v-z)),segs:12});
  }
  // An arched bail with gold ferrules and wood grip.
  // The grip sits aft of the opening, with clearance for the wrist on a full pour.
  for(let i=1;i<arch.length;i++){
    rod(...arch[i-1],...arch[i],3.6,'enamel');
    shell.ball(3.65,[0,...arch[i]],'enamel',[1,1,1],{detail:0});
  }
  for(const k of [-1,1]){
    shell.ball(6,[0,k*35,17],'brass',[1,1,1],{detail:0});
    rod(gripY+13*k,gripZ,gripY+17*k,gripZ-1,5.9,'brass');
  }
  rod(gripY-13,gripZ,gripY+13,gripZ,5.6,'wood_light');
  // Brass rose at the end of the swan neck.
  rod(24,-17,76,30,12,'pool',5.8);
  rod(74,28,81,31,6,'enamel');
  rod(80,31,90,34,6,'brass',14);
  rod(89,33.7,92,34.6,14.5,'honey');
  rod(92,34.6,93,34.9,11.7,'brown');
  for(const i of [-1,0,1])for(const j of [-1,0,1])
    shell.ball(1.6,[6*i,93.4-1.8*j,35+6*j],'honey',[1,1,1],{detail:0});
  const mesh=set.build(materials).get('land');
  mesh.name='gardenCan';
  mesh.scale.setScalar(1/581);
  for(const piece of mesh.children)piece.castShadow=false;
  const center=new Vector3(...at);
  stage.world.add(mesh);
  // Put the wet patch on the actual soil so leaves can occlude it.
  const damp=createSet();
  damp.zone('land').ball(.043,[0,0,0],'walnut',[1,.44,.052],{detail:0});
  const patch=damp.build(materials).get('land');
  patch.position.copy(center).addScaledVector(new Vector3(19,244,earth),1/581);
  for(const piece of patch.children)piece.castShadow=false;
  stage.world.add(patch);
  const points={top:new Vector3(),base:new Vector3()};
  function place(f){
    mesh.visible=!!f;
    patch.visible=!!f&&f.wet>.01;
    if(!f)return;
    const state=canPose(f.t,f.quick);
    if(patch.visible)patch.scale.setScalar(f.wet);
    mesh.position.copy(center).addScaledVector(new Vector3(...state.center),1/581);
    mesh.rotation.x=-state.angle;
    for(const [key,local] of [['top',handle],['base',base]]){
      points[key].set(...worldPoint(state,local)).multiplyScalar(1/581).add(center);
    }
    points.at=center;
    return points;
  }
  return place;
}
