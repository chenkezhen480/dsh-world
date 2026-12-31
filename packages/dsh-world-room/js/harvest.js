import {crouch,sleeve,pin,span,blend,add,ramp} from "cottage/js/sow.js";
const {sin,hypot,sqrt,PI}=Math;
export const basket=[-138,33,0], soil=.248*581, rail=.268*581;
export const planted=[-58,196,soil+42], nested=[basket[0],basket[1],119];
// One rhythm, two time scales. Lean in, rock the stem loose, pull up over the
// rail, then turn and lower the head between the handles before letting go.
const beats=[0,2.5,4.3,6.3,7.75,9.35,12.9,14.65,15.46,16.85,20];
const brief=[0,.67,1.08,1.53,1.99,2.28,3.15,3.63,3.92,4.21,5];
const phases=['屈膝靠近','双手拢叶','松动菜根','向上摘起','托稳生菜','移过木框','俯身放入','松手入篮','收手查看','起身'];
export function harvest(seconds,quick=false){
  const times=quick?brief:beats,t=Math.min(times.at(-1),Math.max(0,seconds));
  const i=times.slice(1,-1).filter(b=>b<=t).length;
  const s=quick?beats[i]+(t-times[i])/(times[i+1]-times[i])*(beats[i+1]-beats[i]):t;
  const grasp=span(s,1.63,4.18,14.68,16.44),live=span(s,0,2.56,16.96,20);
  const lift=ramp(s,6.3,7.8),carry=ramp(s,8.57,12.97),lower=ramp(s,12.4,14.68),drop=ramp(s,14.83,15.28);
  const rock=span(s,4.3,4.8,6.33,6.93)*sin((s-4.34)*4.9);
  const high=span(s,6.27,7.8,9.32,12.7),spring=span(s,6.52,7.45,7.46,8.4);
  const turn=span(s,9.2,11.63,13.42,14.7);
  const center=[planted[0]+(nested[0]-planted[0])*carry+3*rock,
    planted[1]+(nested[1]-planted[1])*carry-33*high,
    planted[2]+(249-planted[2])*lift+9*spring+5*turn-86*lower-44*drop+2*rock];
  const twist=.14*rock+.19*spring-.2*turn+.12*lower;
  const q=.85*live-.4*span(s,6.42,8.14,10.8,14.04)+.021*rock+.136*lower*live;
  const lead=span(s,0,2.63,6.28,8.05)+.48*span(s,10.34,14.19,17.13,19.6);
  const reach=span(s,1.57,4.11,8.11,11.25);
  const blink=(quick?[.7,1.74,4.17]:[.64,2.71,5.96,8.72,12.18,15.84,18.65]).some(b=>Math.abs(t-b)<.074);
  return {action:'harvest',standing:true,t,s,quick,phase:phases[i],center,twist,grasp,lift,carry,lower,drop,
    blink,q,lead,reach,live,breath:live*sin(2.55*t),press:span(s,4.35,6,6.22,6.82),pick:0,
    check:live*(.58+.54*lower)+2.62*span(s,6.83,8.66,10.32,13.99)+5.1*span(s,10.32,14,16.52,19.36)};
}
function arm(emit,root,wrist,bend){
  const dx=wrist[0]-root[0],dy=wrist[1]-root[1],d=hypot(dx,dy)||1;
  const shoulder=blend(root,wrist,Math.max(0,1-119/d));
  const h=Math.min(bend*(1-ramp(d,94,126)),sqrt(60**2-(Math.min(d,119)/2)**2));
  return sleeve(emit,shoulder,wrist,add(blend(shoulder,wrist,.5),dy*h/d,-dx*h/d));
}
// A few crumbs detach on the upstroke. Once loose, each follows its own arc.
function crumbs(emit,f,project){
  if(f.s<7 || f.s>8.4)return;
  for(const [start,dx,dy] of [[7.06,-12,11],[7.27,8,24],[7.41,-4,15]]){
    const age=(f.s-start)*(f.quick?.32:1);
    if(age<0)continue;
    const [x,y,z]=harvest(start).center;
    const k=age/sqrt((z-40-soil)/535);
    if(k>=1)continue;
    const pt=project([x+dx*k,y+dy*k,z-40-535*age*age]);
    emit('crumb',pin(pt,6,5,7*age,(.8+dx*.014)*(1-ramp(k,.75,1))));
  }
}
export function harvestPose(emit,front,f,center,project){
  const {grasp,carry,drop,lower}=f;
  const body=crouch(emit,f),{torso}=body;
  const r=torso(302,354),l=torso(346,353);
  crumbs(emit,f,project);
  // Hold the hand at the lip instead of following the last fall into the liner.
  const grip=add(center,0,-37*drop);
  const far=add(grip,61-76*carry,-12-13*carry);
  const near=add(grip,65-10*carry,19-18*carry-19*lower);
  const right=arm(emit,r,blend(torso(274,446),far,grasp,15),grasp*26);
  if(grasp>.08)emit('leafHand',pin(right.wrist,43,17,.21-.81*carry-.98*(1-grasp)));
  body.clothes();
  if(f.s>15.66 && f.s<18.43)emit('smile',(u,v)=>body.head(262+(u-10)*.76,303+(v-6)*.72));
  const left=arm(front,l,blend(torso(345,438),near,grasp,-10),grasp*34);
  if(grasp>.08)front('underHand',pin(left.wrist,43,15,.03-.66*carry-1.27*(1-grasp)));
  else front('profile_hand',pin(left.wrist,345,441,left.angle-PI/2));
  return {body,right,left,r,l};
}
