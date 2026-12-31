import {nearArm} from "cottage/js/arm.js";
import {harvestPose} from "cottage/js/harvest.js";
import {wateringPose} from "cottage/js/water.js";
import {gardenPose} from "cottage/js/sow.js";
import {elbow as cookingElbow,lidArm,stoveRear} from "cottage/js/cookTracks.js";
// T69 profile rig, in master coordinates (680 × 640). +x is the back of her head.
import * as T from "cottage/vendor/three/build/three.module.js";
import {surfaceMaterial,ALPHA_CUT} from "cottage/js/sprite.js";
import {compositor,joint,identity} from "cottage/js/cutout.js";
const W=832,H=704;
const {sin,cos,PI,hypot}=Math;
const mix=(x,y,k)=>x+(y-x)*k;
const blend=([x,y],[u,v],k,arc=0)=>[mix(x,u,k),mix(y,v,k)-arc*sin(PI*k)];
const at=(x,y,px,py,angle=0)=>joint(px,py,angle,x-px,y-py);

// A two-link sleeve, with a shared cross section at the elbow. Compress the
// far forearm in projection when it runs away from the camera.
function arm(emit,shoulder,palm,turn,bend,hand){
  let [x,y]=shoulder;const [u,v]=palm;
  // During a bite the thumb passes almost directly over the shoulder.
  // Bend towards the wrist, keeping the elbow down as the arm folds.
  const heel=hand?.grasp?.(83,49);
  const dx=heel?heel[0]-x:u-x,dy=heel?heel[1]-y:v-y,L=Math.max(1,hypot(dx,dy));
  const h=Math.min(41,Math.max(22,58-L*.17))*bend;
  let ex=heel?x+dx*.46+dy*.18:mix(x,u,.45)+dy/L*h;
  let ey=heel?y+dy*.45+Math.max(28,h):mix(y,v,.45)-dx/L*h;
  const reach=Math.max(1,hypot(ex-u,ey-v));
  // Follow the heel of the hand with the cuff when the spoon turns.
  const wrist=[u+11*(ex-u)/reach,v+11*(ey-v)/reach];
  let [wx,wy]=heel??(hand?.palm?blend(wrist,hand.palm(41,17),hand.extend):wrist);
  if(hand?.id==='woodGrip'){
    let palmAngle;
    [x,y,ex,ey,wx,wy,palmAngle]=cookingElbow(x,y,u,v,hand.lift);
    hand.palm=at(wx,wy,47,21,palmAngle-Math.atan2(3,27));
  }else if(hand?.id==='lidGrip'){
    let palmAngle;
    [x,y,ex,ey,wx,wy,palmAngle]=lidArm(x,y,u,v);
    hand.palm=at(wx,wy,41,17,palmAngle-Math.atan2(-2,26));
  }
  const start=Math.atan2(ey-y,ex-x)-PI/2, end=Math.atan2(wy-ey,wx-ex)-PI/2;
  const delta=Math.atan2(sin(end-start),cos(end-start));
  const elbow=start+delta*.5;
  function shape(a,b){
    const k=b<390?0:b===390?1:2, angle=[start,elbow,end][k];
    const r=(a-345)*(k===1 ? .92 : k===2&&hand?.id==='woodGrip' ? .69 : k===2&&(hand?.grasp||hand?.id) ? .82 : 1);
    const extra=k===0?b-353:k===2?b-438:0;
    return [[x,ex,wx][k]+r*cos(angle)-extra*sin(angle),
            [y,ey,wy][k]+r*sin(angle)+extra*cos(angle)];
  }
  if(hand?.palm)emit(hand.id??'palmUp',hand.palm);
  emit('profile_sleeve',shape,[319,340,52,50]);
  if(hand?.grasp||hand?.id){
    // Keep the short lace cuff rigid as the right wrist foreshortens.
    emit('profile_sleeve',shape,[319,390,52,40]);
    emit('profile_sleeve',shape,[319,430,52,14]);
  }else emit('profile_sleeve',shape,[319,390,52,54]);
  if(!hand)emit('profileSit_nearHand',at(u,v,278,429,turn+Math.min(.66,Math.max(-.22,(end-.94)*.5))));
  // Record the contacts of the hand actually drawn on this arm.
  if(hand?.grasp){
    const pen=hand.grasp;
    return {pin:pen(64,43),wrist:[wx,wy],index:pen(46,50),thumb:pen(56,32),
      middle:pen(57,55),tail:pen(102,14)};
  }
  if(hand?.support)return {pad:hand.palm(21,11),thumb:hand.palm(33,4),back:hand.palm(21,25)};
}
function back(emit,f){
  if(!f.desk){
    const shift=-6*f.lean+2*f.breath;
    emit('backSit_tail',joint(481,463,.055*f.live*sin(f.t*2.1)-.04*f.lift));
    emit('backSit_skirt',identity);
    emit('backSit_head',joint(340,464,.004*shift,shift,f.breath+f.nod+7*f.lean+4*f.scoop));
    return;
  }
  const side=1.7*(f.right-f.left)+6*f.mouse+f.live*1.2*sin(f.t*1.45);
  emit('backSit_tail',joint(481,463,.046*f.live*sin(f.t*2.01)-.08*f.mouse));
  emit('backSit_skirt',identity);
  emit('backSit_head',joint(340,464,.006*side,side,2*f.breath+f.lean*8+f.nod+f.look*35));
}
// The orthographic camera foreshortens the distance from the counter to the feet
// at steep pitches. Lower the shoulder line while keeping both soles registered.
function stoveDrop(a,b) {
  return Math.max(0,b-.70)*320*Math.min(1,Math.max(.55,.55-.68*a));
}

// From behind, the hair covers the hands. The lid and ladle still move in world space.
function stoveBack(emit,f) {
  const shift=9*f.cover-7*f.stir*sin(f.turn*2*PI)+5*f.check;
  const body=joint(340,503,shift*.0018,0,15);
  const head=joint(340,406,.002*shift,shift,5*f.lean+f.nod+f.breath,body);
  for (const side of ['L','R']) {
    const foot=(u,v)=>[u+(side==='L'?-8:8),v+15];
    emit('backSit_'+side+'Leg',foot);
    emit('backSit_'+side+'Shoe',foot);
  }
  emit('backSit_tail',joint(481,463,.06*sin(f.t*2.01)+.04*f.lean,0,0,body));
  emit('backSit_skirt',body);
  emit('backSit_head',head);
}

// The front, profile and rear use the same T79 sample, including interrupted releases.
// Hair hides the hands in back view. Never draw legs through the seat back.
export function seatedGesture(emit,f,key,props){
  const {t,beat,lean,nod,energy,page,lift,held,swipe,tap}=f;
  const breath=energy*sin(t*2.53), turn=sin(PI*page);
  const sway=lean*24+beat*3-4*turn;
  const tail=.06*energy*sin(t*3.14-.5)-.08*beat-.09*turn;
  if(key==='backSit'){
    emit('backSit_tail',joint(481,463,tail));
    emit('backSit_skirt',identity);
    emit('backSit_head',joint(340,464,lean*.47,sway,breath*1.7+nod));
    return;
  }
  const book=held==='book';
  const x=235-40*lift+5*swipe, y=439-(book?56:76)*lift+breath+3*tap;
  const reach=book?27*f.open:6;
  const grip=side=>blend([side?278:251,429],[x+(side?reach:-reach),y+(side?14:6)-8*turn],f.grasp);
  const frame={...f,live:energy,standing:false,ready:0,lean:energy*.28-lean,
    look:.075*lift-lean*.4,breath,blink:f.eyes==='closed'?1:0,gesture:true};
  const drawProp=()=>{
    if(!held||!lift)return;
    const [ox,oy,w,h]=props.rig.rects[held];
    const width=book?.23+.23*f.open:.55, height=Math.min(1,lift*1.8);
    const project=(u,v)=>[x+(u-ox-w/2)*width+(v-oy-h*.62)*.23,y+(v-oy-h*.62)*height*.85];
    if(turn>0){
      // Keep the page attached to the spine as it swings behind the cover.
      const edge=34*cos(PI*page);
      emit('paper',(u,v)=>[x-9+(edge+15*turn)*u/8+v,
        y-40-24*turn*u/8+v*5],undefined,props);
    }
    emit(held,project,undefined,props);
  };
  return profile(props.actions,emit,frame,{near:grip(true),far:grip(false),drawProp});
}

function profile(rig,emit,f,points,project,drop=0,yaw=0){
  const {t,desk,standing,ready,lean,breath,nod,look,blink,live}=f;
  const pose=standing?'profile':'profileSit',id=s=>pose+'_'+s;
  const reach=f.cook?-30*f.cover-9*f.brace:desk?-37*lean:standing?-10*lean:-21*lean;
  const torso=joint(338,397,-.055*lean,reach*.6,breath+drop*.45+(f.cook?8*f.cover*f.lid**2:0));
  const head=joint(320,322,-look,f.cook?reach+f.cover*(28+13*f.lid)+31*f.brace:reach,breath*1.8+nod+lean*4+drop*.72+(f.cook?8*f.cover*f.lid**2:0));
  const mouth=head(...(standing?[262,303]:[254,299]));
  let near,far,rotation=0,spoon,tip,bite,farHand,nearHand;
  if(f.cook){
    // Project both hands from the lid and spoon in the stove's local frame.
    const handle=project(points.grip),knob=project(points.knob),apron=torso(272,426+f.breath);
    const carry=f.cover,rest=f.brace;
    far=blend(torso(277,444),handle,f.reach,19);
    near=blend(blend(torso(344,452),apron,rest,16),knob,carry);
    // Lead with the fingers. Sweep around the shoulder instead of crossing it.
    near[0]-=(40-10*f.cover)*sin(PI*carry);
    near[1]+=drop*.33*(1-carry);
    farHand={id:'woodGrip',lift:f.lift};
    nearHand={id:'lidGrip'};
  }else if(f.gesture){
    ({near,far}=points);
    rotation=.2*f.lift;
  }else if(desk){
    const toKey=(p,hit)=>{const [x,y]=project(p);return [x,y-9-7*(1-hit)*f.input]};
    const left=toKey(points.left,f.left),right=toKey(points.right,f.right);
    const [mx,my]=project(points.mouse);
    const pointer=blend(right,[mx,my-6],f.mouse,22);
    // From her left, the mouse hand reaches behind the near sleeve.
    far=blend([251,423],yaw<0?pointer:left,ready,26);
    near=blend([278,429],yaw<0?left:pointer,ready,35);
    rotation=.08*ready-.13*f.right;
  }else{
    const [x,y]=project(points.bowl.clone().add(new T.Vector3(0,0,.084)));
    const {lift,scoop,taste,blow,chew,food}=f;
    // The spoon rotates about its bowl. The hand grips the same point throughout.
    const sx=mouth[0]-65,sy=mouth[1]+33;
    const rest=[x+4,y-2],low=[x-13*scoop,y+5*scoop];
    const held=ready>=.97,pickup=held?Math.min(1,(ready-.97)/.03):0;
    let p=blend(low,[sx,sy],lift,6);
    p=blend(p,[mouth[0]-10,mouth[1]+4],taste,-2);
    p[1]-=blow*(1+2*sin(t*6));
    tip=blend(rest,p,pickup);
    // An oblique camera can put the table high in the picture. Keep the
    // end of the handle below her cheek when she dips the spoon.
    const clear=.565+Math.asin(Math.max(-1,Math.min(.34,(mouth[1]+22-tip[1])/97)));
    const angle=Math.max(clear,mix(.35,mix(.22-.24*scoop,.41,lift)+.72*taste,pickup));
    const transform=at(...tip,20,66,angle);
    const handle=transform(64,43);
    spoon=()=>{
      emit(held?'penSpoon':'spoon',transform);
      if(food>0){
        const morsel=(u,v)=>transform(u+2,65+(v-16)*food);
        emit('bite',morsel);
        bite=morsel(18,5);
      }
    };
    // A standing hand bears the foot of the bowl. At the table it cups the
    // rounded wall above the saucer. Follow the actual projected contour.
    const bottom=project(points.bowl,.023,.048);
    const side=project(points.bowl.clone().add(new T.Vector3(0,0,.024)),.067,.034);
    // In the left-facing meal profile her left arm crosses the apron in
    // the foreground. Her right arm reaches for the spoon behind the torso.
    // At high elevation the fixed tabletop projects below the skirt. Rest the
    // free hand in her lap instead of stretching a sleeve through the table.
    const support=Math.max(0,Math.min(1,(496-side[1])/50));
    near=standing?bottom:blend([278,429],side,ready*support,13);
    const extend=standing?1:Math.min(1,Math.max(0,(ready-.24)/.22))*support;
    if(extend>0){
      const palm=at(...near,21,11,standing?-.08:-.44*ready);
      nearHand={palm,extend,support:true};
    }
    far=blend(standing?side:[251,423],handle,Math.min(1,ready/.97),standing?5:17);
    if(held){
      farHand={grasp:transform};
    }else if(extend>0){
      farHand={palm:at(...far,21,11,mix(-.44,angle,ready)),extend};
    }
    for(let i=0;i<2;i++){
      const q=(t*.56+i*.48)%1, s=Math.sin(q*PI);
      emit('steam',(u,v)=>[x+(i?22:-19)+(u-14)*.72*s+sin(q*6+i)*6,y-9-q*47+(v-65)*s*.59]);
    }
  }
  for(const leg of ['Far','Near']){
    const swing=standing?0:.026*live*sin(2.02*t+(leg==='Near'?0:.9));
    const knee=joint(leg==='Near'?256:223,507,swing);
    emit(id(leg+'Shoe'),knee);emit(id(leg+'Leg'),knee);
  }
  const tail=joint(...(standing?[453,470]:[465,461]),live*.042*sin(t*2.23)+lean*.029);
  // Overlap the root behind the hair when the free end of the tail moves.
  emit(id('tail'),(u,v)=>[u-2,v-5],standing?[394,477,100,60]:[442,476,55,30]);
  emit(id('tail'),tail);
  const farShoulder=torso(f.cook?304-10*f.lift:304,354+drop*.19);
  if(f.cook){
    // As the camera rounds the counter the far shoulder projects lower.
    farShoulder[1]+=Math.max(0,-yaw-.69)*142*f.reach;
  }
  const grip=arm(emit,farShoulder,far,-.06,desk?.57:.70,farHand);
  // Extend the apron and the lining behind the two moving sleeves.
  const patch=(crop,l,r,top,bottom,slant=0)=>emit('profile_sleeve',(u,v)=>{
    const q=(v-crop[1])/crop[3];
    return [l+(r-l)*(u-crop[0])/crop[2]+q*slant,mix(top,bottom,q)];
  },crop);
  if(!standing){
    patch([332,394,25,20],286+reach*.67,desk?375:358,319,405,0);
    patch([332,394,25,20],291,359,383,445,-40);
    emit('apron',(u,v)=>[223+u,381+v]);
  }
  if(f.cook)patch([332,394,24,14],335,393,329+drop*.7,405+drop*.52);
  emit(id('skirt'),identity);
  if(standing)emit('lining',(u,v)=>[280+u+(1-v/150)*reach*.67,319+v]);
  // Keep the neckline with the lowered shoulders and the hem at the waistband.
  emit(id('bodice'),drop ? (u,v)=>{
    const p=torso(u,v);
    p[1]+=drop*.32*Math.max(0,Math.min(1,(462-v)/100));
    return p;
  } : torso);
  // The profile master has the long back hair on the head layer. Fade
  // neck rotation to zero below the shoulders so its ends stay on the skirt.
  const hair=(u,v)=>{
    const k=Math.min(1,Math.max(0,(439-v)/119));
    return blend([u,v],head(u,v),k);
  };
  const [hx,hy,hw,hh]=rig.rects[id('head')];
  const bands=[hy,320,373,439,hy+hh];
  for(let i=1;i<bands.length;i++)emit(id('head'),hair,[hx,bands[i-1],hw,bands[i]-bands[i-1]]);
  if(blink>.44){
    const [cx,cy]=standing?[287,262]:[281,258];
    emit('blink',(u,v)=>head(cx+(u-24)*.9,cy+(v-34)*.98));
  }
  if(f.cook && f.check>.83)emit('smile',(u,v)=>[mouth[0]+(u-10)*.72,mouth[1]+(v-6)*.68]);
  if(f.gesture)points.drawProp();
  else if(!desk&&!f.cook){
    const [x,y]=mouth;
    if(f.taste>.25||f.blow>.15){
      const s=.36+.34*f.taste+.12*sin(t*11);
      emit('mouth',(u,v)=>[x+(u-9)*s,y+(v-7)*s]);
    }else if(f.chew>.16||f.swallow>.2)emit('smile',(u,v)=>[x+(u-10)*.76,y+(v-6)*.75]);
    // The right sleeve stays behind the bodice. The spoon passes the
    // chin at the mouth, with the thumb crossing its shaft, below the left arm.
    spoon();
  }
  const shoulder=torso(standing?346:335,353);
  if(f.cook){shoulder[0]-=(21+4*f.lid)*f.cover;shoulder[1]+=drop*.55+17*f.cover*f.lid**2}
  if(desk){shoulder[0]-=7*f.mouse;shoulder[1]+=3*f.mouse}
  const support=arm(emit,shoulder,near,rotation,desk?1:.79,nearHand);
  return {mouth,near,far,tip,bite,support,grip};
}

export async function createActor(stage,rig,url){
  const unit=rig.visibleHeight;
  const {emit,flush,target,atlas}=await compositor(stage.renderer,rig,url,W,H,56);
  const sprite=new T.Mesh(new T.PlaneGeometry(W/unit,H/unit),new T.MeshBasicMaterial({
    map:target.texture,alphaTest:ALPHA_CUT,alphaToCoverage:true
  }));
  sprite.name='work';
  sprite.userData.surface=surfaceMaterial();
  sprite.userData.surface.uniforms.map.value=target.texture;
  sprite.visible=false;
  stage.world.add(sprite);
  const right=new T.Vector3(),up=new T.Vector3(0,0,1),toward=new T.Vector3();
  let pose,x,y,rearCook=false,front;
  function view(cfg){
    pose=cfg;
    const {a,b,tint,flip,seat,rear}=cfg;
    [x,y]=rear?rig.anchors.backSit.seat:seat.z===0?rig.anchors.profile.foot:rig.anchors.profileSit.seat;
    if(cfg.gardenView){
      const dir=['front','back'].includes(cfg.gardenView) ? cfg.gardenView : 'profile';
      [x,y]=rig.anchors[dir].foot;
    }
    right.set(cos(a),sin(a),0);toward.crossVectors(right,up);
    sprite.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(right,up,toward));
    sprite.scale.set(flip,1/cos(b),1);sprite.material.color.set(tint);
    if(cfg.tool==='harvest')front??=nearArm(sprite,atlas,rig);
    front?.frame(cfg.tool==='harvest',b);
    // Keep the far hand behind the lettuce. Both watering hands clear the can.
    const bias = cfg.tool === 'harvest' ? .022 : cfg.tool === 'water' ? .48
      : rear ? .025 : cfg.gardenView ? (.15+.36*Math.max(0,-cos(a)))/cos(b) : .19;
    sprite.position.copy(seat)
      .addScaledVector(toward,bias*cos(b))
      .addScaledVector(right,flip*(rig.w/2-x)/unit)
      .addScaledVector(up,bias*sin(b)+(y-rig.h/2)/(unit*cos(b)));
    const cam=stage.camera,size=stage.renderer.domElement.height*cam.zoom/(cam.top-cam.bottom);
    const q=size<unit*.45?.5:1;
    target.setSize(W*q,H*q);
  }
  function project(point,side=0,depth=0){
    const d=point.clone().sub(pose.seat);
    return [x+pose.flip*(d.dot(right)+side)*unit,y-(d.z*cos(pose.b)-(d.dot(toward)+depth)*sin(pose.b))*unit];
  }
  function apply(f,points){
    if(pose.tool){
      const local=p=>project(new T.Vector3(...p).multiplyScalar(1/unit).add(pose.seat));
      const frame=f.action==='water'
        ? wateringPose(emit,f,project(points.top),project(points.base),local)
        : harvestPose(emit,front.emit,f,project(points),local);
      flush();
      return frame;
    }
    if(pose.gardenView){
      // Make room below the soles for a foreshortened front reach. Move the
      // camera-facing quad and its texture origin equally, never the feet.
      const pad=64*f.q;
      sprite.position.z-=pad/(unit*cos(pose.b));
      const shifted=(id,move,crop,extra)=>emit(id,(u,v)=>{
        const [px,py]=move(u,v);
        return [px,py-pad];
      },crop,extra);
      const frame=gardenPose(shifted,f,project(points.soil),pose.gardenView,points.layers,points.replaceFront);
      flush();
      return frame;
    }
    rearCook=f.cook && stoveRear(pose.a,rearCook);
    const drop=f.cook ? stoveDrop(pose.a,pose.b) : 0;
    const data=rearCook ? stoveBack(emit,f) : pose.rear ? back(emit,f) : profile(rig,emit,f,points,project,drop,pose.a);
    flush();return data;
  }
  function seated(f,key,scale,props){
    target.setSize(W*scale,H*scale);
    seatedGesture(emit,f,key,{rig:props.rig,atlas:props.atlas,actions:rig});
    flush();
    return target.texture;
  }
  return {view,apply,sprite,seated};
}
