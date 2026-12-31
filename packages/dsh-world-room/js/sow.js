// Side profile in T69 master pixels. The shoe soles, not the pelvis, anchor the pose.
const {sin,cos,PI,hypot,atan2,sqrt}=Math;
const mix=(a,b,v)=>a+(b-a)*v;
const limit=x=>Math.min(1,Math.max(0,x));
const ease=x=>x*x*(3-2*x);
const ramp=(t,a,b)=>ease(limit((t-a)/(b-a)));
const span=(t,a,b,c,d)=>ramp(t,a,b)-ramp(t,c,d);
const blend=([x,y],[u,v],k,h=0)=>[mix(x,u,k),mix(y,v,k)-h*sin(k*PI)];
const add=([x,y],i,j)=>[x+i,y+j];
function pin([x,y],u,v,a=0,s=1){
  const c=cos(a)*s,b=sin(a)*s;
  return (i,j)=>[x+c*(i-u)-b*(j-v),y+b*(i-u)+c*(j-v)];
}
export {sleeve,pin,span,blend,add,ramp};

// Two independent passes. The short queued event has a single complete pass.
export function sow(seconds,quick=false){
  const end=quick?5:20,t=Math.max(0,Math.min(end,seconds));
  const down=quick?.94:2.55,up=quick?4.03:17.34;
  const q=span(t,.08,down,up,end-.08),lead=span(t,0,down*.72,up+.18,end);
  const live=span(t,0,down,up,end),carry=span(t,down*.28,down,up,up+(end-up)*.7);
  const pass=quick?0:+(t>=9.85),start=quick?.88:pass?9.85:2.52;
  const k=(t-start)/(quick?3.12:pass?7.22:7.33);
  const pick=span(k,.005,.13,.18,.31);
  const reach=span(k,.175,.37,.824,.99),open=span(k,.372,.46,.83,.956);
  const press=span(k,.51,.635,.795,.903);
  const sweep=span(k,.602,.69,.71,.802);
  const pat=span(k,.692,.72,.744,.78);
  const check=span(k,.82,.91,.93,1);
  const breath=live*sin(2.53*t);
  const blink=(quick?[1.05,3.78]:[.65,2.84,6.67,9.18,10.38,13.92,16.45,18.95]).some(s=>Math.abs(s-t)<.073);
  const phase=t<down?'屈膝蹲下':t>=up?'收好种袋 · 起身':k<.23?'捏取种子':k<.38?'伸手':k<.54?'撒种':k<.83?'拢土轻压':k<.93?'收手':'查看落点';
  return {action:'plant',standing:true,quick,t,phase,q,lead,live,carry,pass,k,pick,reach,open,press,sweep,pat,check,breath,blink};
}

// Reusable lower body. The knees follow fixed-length bones as the hips drop.
export function crouch(emit,f){
  const {q,lead,breath,t,reach,press,pick,live}=f;
  const lean=.40*lead+.13*reach+.055*press+.025*pick;
  const hip=[350+23*q-9*reach,449+74*q+breath*1.3+3*press];
  const torso=pin(hip,350,449,-lean);
  const legs=[];
  for(const far of [true,false]){
    const [dx,dy]=far?[-17,-6]:[0,0];
    const ankle=[359+dx,569+dy],root=add(hip,dx+9,dy);
    const [ax,ay]=ankle,dist=hypot(ax-root[0],ay-root[1]);
    const normal=sqrt(Math.max(0,60**2-(dist*.5)**2))/dist;
    const knee=[(ax+root[0])*.5-(ay-root[1])*normal,(ay+root[1])*.5+(ax-root[0])*normal];
    const shin=atan2(ay-knee[1],ax-knee[0])-PI/2;
    const shinTop=pin(ankle,359,569,shin);
    const sock=(x,y)=>blend(shinTop(x,y),shoe(x,y),ramp(y,538,569));
    const shoe=pin(ankle,359,569);
    emit('calf',pin(ankle,25,62,shin),[0,0,50,34]);
    emit('profile_NearLeg',sock);
    emit('profile_NearShoe',shoe);
    legs.push({root,knee,ankle,sole:shoe(345,600)});
  }
  // The fins lag on the way down and float up behind the compressed hem.
  const tailAngle=-.028*q-.047*lead+.053*live*sin(t*2.4-.82)-.034*reach;
  const tail=pin([404+33*q,519+37*q+breath],404,519,tailAngle);
  emit('profile_tail',(u,v)=>tail(391+(u-445)*2.1,496+(v-519)*2),[445,519,31,13]);
  emit('profile_tail',tail);
  const neck=torso(320,322);
  const tilt=-.27*lead-.105*reach-.118*pick-.048*press-.063*f.check;
  const head=pin(add(neck,8*lead,breath-8*lead),320,322,tilt);
  // The lace spreads over the knees while the bodice follows the hip hinge.
  const skirt=(x,y)=>{
    const waist=torso(344,392);
    const top=add(waist,x-344,-(x-344)*.088*lead-3*q);
    const hem=[x+q*(20-(x-342)*.105),535+q*(23+.228*(x-342))+breath];
    return blend(top,hem,(y-392)/143);
  };
  const drape=(x,y)=>blend(head(x,y),[x-7*q,y+q*42+breath],limit((y-320)/184));
  function clothes(){
    // Fill the hair behind the shoulder with its own shaded inner lock.
    emit('profile_head',(x,y)=>torso(332+(x-400)*1.4,301+(y-316)*1.84),[400,316,47,55]);
    // The standing cutout ends at the back of her dress. Extend that same
    // lock behind the waist as the braid and the skirt spread apart.
    emit('profile_head',(x,y)=>{
      const k=(x-404)/49;
      return blend(torso(350+94*k,337),skirt(343+119*k,482), (y-340)/58);
    },[404,340,49,58]);
    const band=(id,x,w,rows,fn)=>{
      for(let i=1;i<rows.length;i++)emit(id,fn,[x,rows[i-1],w,rows[i]-rows[i-1]]);
    };
    emit('lining',(u,v)=>torso(u+280,v+319),[0,0,104,78]);
    emit('profile_sleeve',(x,y)=>torso(323+(x-332)*2,308+(y-394)*2),[332,394,23,20]);
    band('lining',0,104,[78,106,134,150],(u,v)=>skirt(u+280,v+319));
    band('profile_skirt',227,238,[392,397,425,453,476,494,519,535],skirt);
    emit('profile_bodice',torso);
    emit('profile_head',head,[213,23,364,297]);
    for(const [x,w] of [[213,154],[367,109],[476,101]])
      band('profile_head',x,w,[320,352,390,431,474,504],drape);
    if(f.blink)emit('blink',(u,v)=>head(287+(u-24)*.9,262+(v-34)*.98));
  }
  return {hip,legs,torso,clothes,head,tail,skirt};
}

// Keep the cuff rigid. When foreshortened the sleeve bends toward the ground.
function sleeve(emit,shoulder,wrist,bend){
  const [x,y]=shoulder,[u,v]=wrist;
  const [ex,ey]=bend;
  const a=atan2(ey-y,ex-x)-PI/2,b=atan2(v-ey,u-ex)-PI/2;
  const mid=a+.5*atan2(sin(b-a),cos(b-a));
  const joint=(i,j)=>{
    const angle=j<390?a:j===390?mid:b;
    const width=j===390?.88:j<390?Math.min(1,hypot(x-ex,y-ey)/24):Math.min(.78,(hypot(u-ex,v-ey)-8)/24);
    const r=(i-345)*width;
    const extra=j<390?j-353:j===390?0:j-438;
    return [(j<390?x:j===390?ex:u)+r*cos(angle)-extra*sin(angle),
      (j<390?y:j===390?ey:v)+r*sin(angle)+extra*cos(angle)];
  };
  for(const [y,h] of [[340,50],[390,40],[430,14]])emit('profile_sleeve',joint,[319,y,52,h]);
  return {shoulder,elbow:[ex,ey],wrist,angle:b+PI/2};
}

// Solve the elbow against the fingertips so the grasp and forearm agree.
// A short projected reach means the arm is pointing deeper into the frame.
function reachHand(root,tip,carry){
  const dx=root[0]-tip[0],dy=root[1]-tip[1],d=hypot(dx,dy)||1;
  const length=Math.min(98,Math.max(68,d*.5+24));
  const base=atan2(dy,dx);
  const sag=carry*(.38-.14*ramp(d,95,133))*(1-ramp(d,132,157));
  const angle=base+sag;
  const elbow=add(tip,length*cos(angle),length*sin(angle));
  const hand=pin(tip,6,21,angle+atan2(4,40)-.148*carry);
  const extra=Math.max(0,hypot(root[0]-elbow[0],root[1]-elbow[1])-61);
  const shoulder=blend(root,elbow,extra/(61+extra));
  return {elbow,hand,shoulder};
}
// Front and rear share the standing atlas. Keep both soles at their original
// anchors and let the skirt settle over bent knees as the shoulders descend.
function facingBody(emit,f,view,layers){
  const {q,reach,pick,press,breath,lead}=f;
  const front=view==='front';
  const shift=(front?-1:1)*(7*reach-4*pick+5*f.sweep);
  const drop=74*q+breath+6*press;
  const torso=pin([340+shift,353+drop],340,353,.003*shift);
  const head=pin([340+shift,320+drop+10*lead+5*pick],340,320,.0035*shift);
  const tail=pin([454+shift,475+drop*.64],454,475,.061*f.live*sin(f.t*2.4)-.07*reach);
  const skirt=(u,v)=>[340+(u-340)*(1+.08*q)+shift*.5,v+drop*(.68-.002*(v-460))];
  function clothes(paint){
    for(let id of layers.rig.poses[view]){
      if(/Sleeve|Hand/.test(id))continue;
      const move=/Shoe|Leg/.test(id)?(u,v)=>[u,v]:id.endsWith('tail')?tail:/skirt|hem/.test(id)?skirt:head;
      if(f.blink&&id.includes('_eye'))id='closed'+id.at(-1);
      if(paint)paint(id,move);
      else emit(id,move,undefined,layers);
    }
  }
  return {torso,clothes,head,tail,skirt};
}
export function gardenPose(emit,f,soil,view='left',layers,replaceFront){
  const front=view==='front', back=view==='back', axial=front||back;
  const body=axial?facingBody(emit,f,view,layers):crouch(emit,f);
  const {k,carry,pick,pass,reach,press,sweep,pat,breath,open,quick}=f;
  const {torso,clothes}=body;
  const aim=add(soil,pass?-5:5,pass?5:-5);
  // Left hand cups a seed envelope at the apron. The right hand reaches
  // over its open lip, pinches, swings clear and releases above the soil.
  const pocket=axial?torso(399,426):torso(319,429);
  const held=axial?[389-31*pick+28*reach,500+breath-12*pick]:[232-14*pick+32*reach,495+breath+5*reach-10*pick];
  const pouch=blend(pocket,held,carry,10);
  const bag=pin(pouch,26,27,-.07-.23*pick+.09*reach,ramp(carry,.35,.95));
  const lip=bag(19,6);
  const left=blend(axial?torso(450,438):torso(346,440),bag(47,37),ramp(carry,0,.43),3);
  const aimX=aim[0]+12+4*press-19*sweep;
  const high=pass?49:43;
  const aimY=aim[1]-high+(high-3)*press-6*pat;
  const rightRoot=axial?torso(281+14*reach,355+10*reach):add(torso(304,354),-14*reach,-2*pick);
  const grab=blend(axial?torso(226,438):torso(283,449),add(lip,-8+6*pick,-25+23*pick),carry,-36);
  grab[0]-=34*sin(PI*carry);
  const release=blend(grab,[aimX,aimY],reach,8);
  const {hand,elbow,shoulder}=reachHand(rightRoot,release,carry);
  const palm=open>.65?'spread':'pinch';
  const drop=hand(7,23);
  const contact=hand(10,25);
  // Seeds use the same ground projection as the hand. A tiny earth shadow
  // precedes the landing; the soil closes over them during the sweep.
  const hole=span(k,.23,.34,.69,.82);
  if(hole>0)emit('furrow',pin(aim,21,8,0,hole));
  const seeds=[];
  for(let j=0;j<3;j++){
    const age=(k-.38-j*.042)/(quick?.076:.043);
    const size=ramp(k,.14,.17)*(1-ramp(k,.62+j*.033,.72+j*.033));
    if(size<=0)continue;
    const a=limit(age),ground=add(aim,(j-1)*9,j===1?2:-1);
    const point=[mix(drop[0]+j,ground[0],a),mix(drop[1]+j*.9,ground[1],a*a)];
    if(age>=0||j===0)emit('seed',pin(point,5,4,.8*j+a*3.25,size));
    seeds.push({point,ground,age});
  }
  const close=span(k,.608,.724,.815,.978);
  if(close>0)emit('mound',pin(add(aim,4*(1-sweep),0),24,10,0,close));
  if(front)replaceFront(clothes);
  emit(palm,hand);
  // A near-overhead camera lengthens the apparent front reach. Anchor the
  // sleeve inside the bodice even when the soil projects below the soles.
  const advance=hypot(shoulder[0]-rightRoot[0],shoulder[1]-rightRoot[1]);
  const root=front&&advance>12 ? blend(rightRoot,shoulder,12/advance) : shoulder;
  const right=sleeve(emit,root,hand(46,17),elbow);
  if(!axial)clothes();
  if(carry>.35)emit('packet',bag);
  const nearRoot=torso(axial?399:346,353);
  const delta=add(nearRoot,-left[0],-left[1]);
  const dist=hypot(...delta);
  const fold=Math.min(37*carry,sqrt(Math.max(0,60**2-(dist/2)**2)));
  const nearElbow=add(blend(nearRoot,left,.5),-delta[1]/dist*fold,delta[0]/dist*fold);
  const tilt=atan2(nearElbow[1]-left[1],nearElbow[0]-left[0]);
  const grip=pin(left,44,18,tilt*.92);
  if(carry>.07)emit('cup',grip);
  else emit('profile_hand',pin(left,345,441,tilt+PI/2));
  const near=sleeve(emit,nearRoot,left,nearElbow);
  if(back)clothes();
  return {body,near,right,aim,contact,drop,seeds,lip,hand,grip};
}
