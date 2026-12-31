// Jointed cutout from the T75 upper body and T83 two-bone stride. One batch per visible pose.
import * as T from "cottage/vendor/three/build/three.module.js";
const W=832, H=800;
const {sin,cos}=Math, mix=(a,b,k)=>a+(b-a)*k;
const tailPin={front:[465,469],frontSit:[487,465],profile:[493,485],profileSit:[455,491],back:[458,492],backSit:[482,474]};

import {compositor,identity,joint} from "cottage/js/cutout.js";

function upper(rig,emit,pose,f){
  const {t,arms,flight,lean,reach,nod,blink,roll}=f;
  const tuck=Math.min(1,f.seated*2)**2;
  const side=pose.startsWith('profile');
  const sway=sin(4.6*t-.5), breath=sin(3.2*t), step=arms/.062;
  const fall=flight*(t<4.3?4.01-t:6.53-t)*6;
  const tilt=side?(-lean*.43-nod*.32+step*.022):roll*.64+f.torso*.13;
  const root=joint(340,493,tilt,0,0);
  const head=joint(340,343,(side?-.005:.009)*sway+f.look*.056,0,1.6*breath+lean*13+nod*26,root);
  const skirt=joint(340,427,-roll*.36+arms*.21,0,-4*flight,root);
  const flick=.082*sway+.05*step-.20*fall+.20*lean;
  const tail=joint(...tailPin[pose],flick*(side||pose.startsWith('back') ? .63 : 1),0,0,root);
  const tuft=joint(337,68,.042*breath-.09*fall+.044*step,0,0,head);
  const hairAngle=step*.040+.038*sway;
  const parts={
    tail,skirt,hem:skirt,base:head,head,tuft,natural:head,eyeR:head,eyeL:head,
    hairR:joint(200,332,hairAngle+.11*fall,0,0,head),
    hairL:joint(495,332,hairAngle-.11*fall,0,0,head),
  };
  for(const s of [-1,1]){
    const sleeve=joint(339+s*57,353,-s*(mix(reach*.48,-.61,tuck)+.022*sway)+arms*1.9,0,0,root);
    const lap=joint(340+s*55,354,-s*(.018*breath+.052*reach),0,0,root);
    const lower=s<0?'r':'l', upper=lower.toUpperCase();
    parts[lower+'Hand']=parts[lower+'Sleeve']=sleeve;
    parts['hand'+upper]=parts['sleeve'+upper]=lap;
  }
  parts.sleeve=parts.hand=joint(344,353,-arms*3.9+mix(reach*.20,.58,tuck),0,0,root);
  parts.nearHand=parts.nearArm=joint(339,350,.04*reach+.016*breath,0,0,root);
  // The source is cut along visible contours. Continue the cloth and hair behind
  // moving joints with small swatches of their own material, below the line art.
  function lining(id,crop,x,y,w,h){
    emit(id,(u,v)=>root(x+(u-crop[0])*w/crop[2],y+(v-crop[1])*h/crop[3]),crop);
  }
  if(pose==='profile'){
    lining('profile_sleeve',[331,390,31,23],314,332,62,136);
    lining('profile_head',[453,402,32,47],424,449,90,58);
    lining('profile_tail',[459,514,27,11],419,496,72,28);
  }
  if(pose==='back')lining('back_head',[390,390,24,35],426,392,60,99);
  for(const id of rig.poses[pose]){
    const part=id.slice(pose.length+1);
    if(/Shoe|Leg/.test(part)||pose==='profile'&&(part==='sleeve'||part==='hand'))continue;
    const lid=part.startsWith('eye')&&blink>.13?(blink>.6?'closed':'half')+part.at(-1):id;
    emit(lid,parts[part]??root);
  }
  if(pose==='profile'){
    emit('profile_hand',parts.hand);
    emit('profile_sleeve',parts.sleeve);
  }
}

// Project the two rigid bones before applying the view's original artwork.
// The profile only has a sliver of a far leg, so reuse the full stocking
// behind the near one. The two strips share a cross section at the knee.
export function legs(rig,emit,dir,flip,f,right,seen,elevation){
  const {cos,sin,atan2}=Math;
  const [fx,fy]=rig.anchors[dir].foot,unit=rig.visibleHeight;
  const [cx,cy,cz]=f.pelvis;
  const side=dir==='profile',back=dir==='back';
  // Both stockings emerge from one flat hem. Retain 20% of the stance depth
  // in profile, easing to the original projection before the view switches.
  const acrossBody=side ? Math.abs(sin(f.yaw)*right.x-cos(f.yaw)*right.y) : 0;
  const blend=Math.max(0,(acrossBody-.76)/.24);
  const compress=.8*blend*blend*(3-2*blend);
  const project=([x,y,z],lane)=>[
    fx+flip*((x-cx)*right.x+(y-cy)*right.y)*unit,
    fy+(((x-cx)*right.y-(y-cy)*right.x-lane)*elevation-(z-cz+.263)*seen)*unit
  ];
  for(let j=0;j<2;j++){
    const i=back||flip<0?1-j:j;
    const id=dir+'_'+(side?'Near':back?['L','R'][j]:['R','L'][j]);
    const {hip,knee,pitch,footYaw,pivot:toe}=f.legs[i];
    // Translate the whole chain equally. Never scale lift, floor height or
    // the component of the step running towards the camera.
    const lane=compress*((hip[0]-cx)*right.y-(hip[1]-cy)*right.x);
    const [targetX,targetY]=project(f.feet[i],lane);
    const [sx,sy,sw,sh]=rig.rects[id+'Shoe'];
    const across=flip*(sin(footYaw)*right.x-cos(footYaw)*right.y);
    const pivot=toe*unit*across;
    const roll=-across*pitch;
    const shoe=joint(sx+sw/2+pivot,sy+sh,roll,targetX-sx-sw/2,targetY-sy-sh);
    // The bottom of the sock is part of the shoe. Keep the seam attached
    // even while the heel peels away from the ground.
    const [lx,ly,lw,lh]=rig.rects[id+'Leg'];
    const cut=sy-2,mid=lx+lw/2,top=ly+10;
    const [ax,ay]=shoe(mid,cut),[hx,hy]=project(hip,lane),[x,y]=project(knee,lane);
    // Work in the tilted shoe frame. A foreshortened shin may point into
    // the camera. Tuck it behind the shoe before its quad folds inside out.
    const c=cos(roll),s=sin(roll);
    const depth=(x-ax)*s+(ay-y)*c;
    const visible=Math.min(1,Math.max(0,(depth-6)/22));
    const span=((x-ax)*c+(y-ay)*s)*visible;
    const rise=Math.max(6,depth);
    const kx=ax+span*c+rise*s,ky=ay+span*s-rise*c;
    // Share a seam between thigh and calf. Extend the upper end well
    // underneath the skirt even when the camera looks down steeply.
    const ty=Math.min(hy,ky-56);
    const angle=roll+visible*.5*(atan2(hx-kx,ky-ty)-roll+atan2(span,rise));
    const edge=a=>[kx+(a-mid)*cos(angle),ky+(a-mid)*sin(angle)];
    // The top of the source stocking is a cutout along the frill, not a
    // continuous row. Continue only the opaque fabric underneath the skirt.
    const hipLine=a=>[hx+a-mid,ty],cuff=a=>shoe(a,cut);
    if(side){
      // Round the outside of the knee with two short fabric strips. Keep
      // both edges continuous even when the shin swings almost horizontally.
      const section=(a,u,v)=>{
        const h=hipLine(a),p=edge(a),q=cuff(a);
        return [p[0]+u*(h[0]-p[0])+v*(q[0]-p[0]),p[1]+u*(h[1]-p[1])+v*(q[1]-p[1])];
      };
      const upper=a=>section(a,.29,0),middle=a=>section(a,.0775,.1075),lower=a=>section(a,0,.40);
      const band=(y,h,from,to)=>emit(id+'Leg',(a,b)=>b===y?from(a):to(a),[lx,y,lw,h]);
      band(top,4,hipLine,upper);
      band(top,4,upper,middle);
      band(top+4,6,middle,lower);
      band(top+10,cut-top-10,lower,cuff);
    }else{
      emit(id+'Leg',(a,b)=>b===top?hipLine(a):edge(a),[lx,top,lw,4]);
      emit(id+'Leg',(a,b)=>b===top?edge(a):cuff(a),[lx,top,lw,cut-top]);
    }
    emit(id+'Leg',shoe,[lx,cut,lw,ly+lh-cut]);
    emit(id+'Shoe',shoe);
  }
}

// All three standing poses and the step cycle use the same render target.
// T84 still owns the mesh, outline, direction selection and contact shadow.
export function createWalker(stage,poses,changed,reduced,fault){
  const rig=poses.walk;
  const sheet={w:W,h:H,visibleHeight:rig.visibleHeight,anchors:{}};
  for(const name of Object.keys(rig.poses)){
    const [x,y]=rig.anchors[name].foot;
    sheet.anchors[name]={foot:[x+(W-rig.w)/2,y+(H-rig.h)/2]};
  }
  const {camera,renderer}=stage,point=new T.Vector3();
  let loading,batch,old,view;
  // The standing plane stays behind the rail. The working hand is drawn
  // separately in front of it, using the existing action target.
  function replaceFront(draw){
    draw(batch.emit);
    batch.flush();
    old=null;
  }
  function prepare(){
    loading??=compositor(renderer,rig,poses.url('stride'),W,H).then(value=>{batch=value;changed()},fault);
  }
  function paint(choice,routine,right,seen,elevation){
    view=choice.view;
    const f=routine.stride;
    if(!batch){prepare();return}
    const {emit,flush,target}=batch,dir=choice.key;
    const scale=renderer.domElement.height*camera.zoom/(camera.top-camera.bottom)<rig.visibleHeight*.45?.5:1;
    const walking=f?.feet&&!reduced();
    if(walking){
      point.set(...f.origin);point.z+=.5;
      camera.updateMatrixWorld();
      stage.world.localToWorld(point).project(camera);
      if(Math.abs(point.x)>1+.8*camera.zoom/camera.right||Math.abs(point.y)>1+.8*camera.zoom/camera.top)return;
    }
    let dx=0,dy=0;
    const key=dir+'/'+scale;
    if(dir==='front' && poses.walker.deferFront){
      target.setSize(W*scale,H*scale);
    }else if(walking||old!==key){
      target.setSize(W*scale,H*scale);
      if(walking){
        const flip=choice.view==='right'?-1:1;
        legs(rig,emit,dir,flip,f,right,seen,elevation);
        const x=f.pelvis[0]-f.origin[0],y=f.pelvis[1]-f.origin[1];
        dx=x*right.x+y*right.y;
        dy=f.bob*seen+(y*right.x-x*right.y)*elevation;
        // Lean towards the loaded foot in screen space, reversing the roll
        // when seen from behind. Only the side artwork mirrors its arms.
        const roll=f.roll*(Math.cos(f.yaw)*right.x+Math.sin(f.yaw)*right.y)*flip;
        upper(rig,emit,dir,{...f,roll,arms:f.arms*flip,torso:dir==='back'?-f.torso:f.torso});
      }else{
        for(const id of rig.poses[dir])emit(id,identity);
      }
      flush();
      old=walking?null:key;
    }
    return {sheet,texture:target.texture,dx,dy};
  }
  return {prepare,paint,replaceFront,deferFront:false,get view(){return view;},get layers(){return batch;}};
}
