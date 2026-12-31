// A study in two pours. The can, contact points and water source share the same rigid transform.
import {crouch,sleeve,pin,span,blend,add,ramp} from "cottage/js/sow.js";
const {sin,cos,hypot,atan2,sqrt,PI}=Math;
export const shellProfile=[[0,-32],[22,-32],[33,-27],[38,-18],[37,18],[34,26],[29,30],[25,30],[23,25],[22,19],[0,19]];
export const gripY=-21,gripZ=79;
export const arch=[[-34,17],[-42,44],[-44,61],[-41,73],[gripY-14,gripZ],[gripY+14,gripZ],[9,75],[23,66],[32,50],[34,17]];
export const handle=[0,gripY,gripZ],base=[-6,-28,-30],rose=[0,94,35];
// kit.gBox uses its bottom as origin. Include the full thickness of both boards.
export const rail=(.233+.035)*581,earth=(.233+.015)*581;
const long=[[4.1,8.48],[11.18,15.42]],short=[[1.68,3.32]];
export function canPose(t,quick=false){
  const lift=quick?span(t,1,1.61,3.52,4.1):span(t,2.05,3.69,16.52,18.12);
  const wave=quick?short:long;
  const active=wave.reduce((s,[a,b])=>s+span(t,a-(quick?.28:.83),a+.27,b-.25,b+(quick?.28:.78)),0);
  const side=quick?sin((t-2.5)*2):(.68-ramp(t,8.85,10.86)*1.36+.32*cos((t-4.6)*.77));
  const angle=lift*(.045+active*(.845+.024*sin(t*3.04)));
  const center=[lift*(13+active*(-1+side*11)),(.58-.364)*581+lift*(-8+active*(16+6*sin(1.75*t))),
    rail+36+lift*(20+active*24+1.7*sin(2.63*t))];
  return {center,angle,lift,active};
}
export function worldPoint({center:[u,v,w],angle:a},[x,y,z]){
  return [u+x,v+y*cos(a)+z*sin(a),w+z*cos(a)-y*sin(a)];
}
export function water(seconds,quick=false){
  const end=quick?5:20,t=Math.max(0,Math.min(end,seconds));
  const hold=quick?span(t,.14,.93,4.14,4.9):span(t,.61,1.86,18.17,19.93);
  const support=quick?span(t,.96,1.56,3.55,4.14):span(t,1.98,3.41,16.85,18.17);
  const {lift,active}=canPose(t,quick);
  const lean=hold*(.66-.5*lift)+.14*active;
  const blink=(quick?[.95,3.81]:[.82,3.84,7.03,9.8,12.62,16.93,19.04]).some(n=>Math.abs(t-n)<.073);
  const cuts=quick?[1,1.63,3.38,3.85,4.15]:[2.05,4.1,8.48,11.18,15.42,16.52,18.12];
  const phases=quick?['握住提梁','双手提壶','沿根浇水','回正收水','放回木框','松手站稳']:
    ['俯身握壶','双手提壶','第一遍浇水','扶平换位','第二遍浇水','回正收水','放回木框','松手站稳'];
  const wet=ramp(t,quick?1.84:4.26,quick?2.38:5.04)*(1-ramp(t,quick?3.93:16.52,quick?4.85:19.86));
  return {action:'water',standing:true,t,quick,hold,support,lift,active,blink,wet,
    phase:phases[cuts.filter(c=>t>=c).length],q:.20*lean,lead:.48*lean,live:hold,reach:.31*active,
    breath:hold*sin(2.63*t),pick:0,press:0,check:hold*.88};
}
// Sample the nozzle at emission time. A drop already in flight must not follow a withdrawing can.
export function shower(t,quick){
  const drops=[];
  let splash=null;
  for(const [start,end] of quick?short:long){

    const interval=.046,now=Math.floor((t-start)/interval);
    for(let j=Math.max(0,now-12);j<=now;j++){
      const birth=start+j*interval;
      if(birth>end)break;
      const age=t-birth,pose=canPose(birth,quick);
      const [x,y,z]=worldPoint(pose,[7*sin(j*2.39),rose[1],rose[2]+5*cos(j*1.7)]);
      const vx=28*sin(j*1.63),vy=86+20*cos(j*2.29),speed=54+22*sin(j*1.14);
      const duration=(sqrt(speed*speed+1600*(z-earth))-speed)/800;
      const u=Math.min(age,duration);
      const p=[x+vx*u,y+vy*u,z-speed*u-400*u*u];
      if(age<duration)drops.push({p,age,birth,vy,vz:-speed-800*u});
      else if(age-duration<.114)splash={p,k:(age-duration)/.114};
    }
  }
  return {splash,drops};
}
function arm(emit,shoulder,wrist,bend){
  const dx=wrist[0]-shoulder[0],dy=wrist[1]-shoulder[1],d=hypot(dx,dy)||1;
  // Keep room for the elbow even when the arm lifts above the can.
  const reach=bend<0?Math.min(119,2*sqrt(60**2-bend**2)):119;
  const root=blend(shoulder,wrist,Math.max(0,1-reach/d));
  const h=Math.sign(bend)*Math.min(Math.abs(bend),sqrt(Math.max(0,60**2-(Math.min(d,reach)/2)**2)));
  const elbow=add(blend(root,wrist,.5),dy*h/d,-dx*h/d);
  return sleeve(emit,root,wrist,elbow);
}
export function wateringPose(emit,f,top,under,project){
  const {hold,support,active}=f;
  const body=crouch(emit,f),torso=body.torso;
  const {drops,splash}=shower(f.t,f.quick);
  if(splash)emit('spark',pin(project(splash.p),12,9,0,.5+.48*sin(PI*splash.k)));
  for(const {p,vy,vz,age} of drops){
    const [x,y]=project(p),[u,v]=project([p[0],p[1]+vy*.01,p[2]+vz*.01]);
    emit('drop',pin([x,y],5,6,atan2(v-y,u-x)-PI/2,.67+age*.95));
  }
  const r=torso(302,354),l=torso(346,353);
  // Knuckles close around the bail. The supporting palm stays clear until the can lifts.
  const grab=blend(torso(274,445),top,hold,30);
  const grasp=pin(grab,15,21,.26-.45*active);
  // Lift the elbow as the wrist rolls. The fist, cuff and sleeve share one depth.
  const right=arm(emit,add(r,0,-9*active),grasp(38,15),hold*(13-3*f.lift-22*active));
  if(hold>.05)emit('bailHand',grasp);
  body.clothes();
  const pitch=-.15+.32*active;
  const cup=pin(under,12,13,pitch);
  const rest=torso(345,438);
  const leftWrist=blend(rest,cup(43,15),support,-13);
  const left=arm(emit,l,leftWrist,32*support);
  if(support>.19){
    const palm=pin(leftWrist,43,15,pitch-(1-support)*.95);
    emit('underHand',palm);
  }else emit('profile_hand',pin(leftWrist,345,441,left.angle-PI/2));
  return {body,right,left,grasp,cup,r,l,top,under};
}
