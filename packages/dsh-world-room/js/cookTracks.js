// All positions use the burner's frame: along the counter, toward the cook, up.
// The 5 s cut has a complete start and finish of its own, including the lid.
const {sin,cos,PI}=Math;
const ease=x=>x<=0?0:x>=1?1:x*x*(3-2*x);
function ramp(t,a,b){return ease((t-a)/(b-a))}
function pulse(t,c,r){return Math.abs(t-c)<r ? .5+.5*cos(PI*(t-c)/r):0}
const mix=(a,b,w)=>a+(b-a)*w;
export const shaft=.126;
export const counter=.30;
export const potCenter=[.147,-.412,counter+.034];
export const kettleCenter=[.468,-.406,counter+.034];
export const restX=-.013;
export const cooktop={center:[.320,-.35],width:.596,depth:.348};
export const station=[-.017,.338,-(counter+.034)];
// The cook faces the counter. Negative u is her left, positive d is toward her.
export const lidRest=[-.239,.076,.019];
// In the 581-unit profile, each sleeve segment projects to at most 62.
// Use the real wrist as target. Any remaining distance has to be covered
// by the shoulder, and an unreachable target cannot lengthen either bone.
export const bone=62;
// Solve the right elbow from the grip, then put the wrist on the path from
// fingers to elbow. Keeping the elbow below/behind the shoulder also avoids
// a flip when the hand crosses the shoulder in projection while lifting.
const palmLength=Math.hypot(27,3);
function ladleArm(x,y,gx,gy,lift){
  const d=Math.hypot(x-gx,y-gy);
  const slack=1-ramp(d,116,150);
  // Lead with the elbow on pickup, then ease it back in while stirring.
  const sweep=45-78*ramp(lift,.07,.68)+16*ramp(lift,.6,1);
  const dx=x-gx+sweep*slack,dy=y-gy+(34+14*sin(PI*lift))*slack;
  const angle=Math.atan2(dy,dx);
  const length=Math.max(46,Math.min(Math.hypot(dx,dy),bone+palmLength-1));
  // The wrist softens slightly as she rolls the handle upright. The palm
  // and forearm together must span exactly the chosen grip-to-elbow vector.
  const flex=.23*Math.tanh(2*(angle-.15))*lift;
  const side=palmLength*sin(flex);
  const forearm=Math.sqrt(length*length-side*side)-palmLength*cos(flex);
  const turn=angle-Math.atan2(forearm*sin(flex),palmLength+forearm*cos(flex));
  const wx=gx+palmLength*cos(turn),wy=gy+palmLength*sin(turn);
  const ex=gx+length*cos(angle),ey=gy+length*sin(angle);
  const upper=Math.hypot(ex-x,ey-y);
  const excess=Math.max(0,upper-bone);
  const follow=Math.min(14,excess)/(upper||1);
  const give=Math.max(0,excess-14)/(upper||1);
  // For unreachable targets keep the palm attached to the sleeve.
  return [x+(ex-x)*follow,y+(ey-y)*follow,
    ex-(ex-x)*give,ey-(ey-y)*give,wx-(ex-x)*give,wy-(ey-y)*give,turn];
}
// Solve from the lid knob back to the sleeve. The forearm and palm move
// together, with a small bend as the hand turns to set the lid down.
const lidPalm = Math.hypot(26,2);
export function lidArm(x,y,gx,gy) {
  const dx=x-gx, dy=y-gy, d=Math.hypot(dx,dy);
  const reach=Math.min(d,2*bone+lidPalm-1);
  const angle=Math.atan2(dy,dx);
  const bend=.84*(1-ramp(reach,72,146));
  const axis=angle+bend;
  const length=Math.min(bone+lidPalm-1,Math.max(48,reach*.65));
  const ex=gx+length*cos(axis),ey=gy+length*sin(axis);
  const upper=Math.hypot(ex-x,ey-y);
  const excess=Math.max(0,upper-bone);
  const follow=Math.min(14,excess)/(upper||1);
  const give=Math.max(0,excess-14)/(upper||1);
  const flex=.18*sin(2*bend);
  const turn=axis-Math.atan2((length-lidPalm)*sin(flex),lidPalm+(length-lidPalm)*cos(flex));
  const ox=(ex-x)*give,oy=(ey-y)*give;
  return [x+(ex-x)*follow,y+(ey-y)*follow,ex-ox,ey-oy,
    gx+lidPalm*cos(turn)-ox,gy+lidPalm*sin(turn)-oy,turn];
}
export function elbow(x,y,wx,wy,lift){
  if(lift!==undefined)return ladleArm(x,y,wx,wy,lift);
  const dx=wx-x,dy=wy-y,L=Math.hypot(dx,dy)||1;
  const reach=Math.min(2*bone-.1,L),excess=L-reach;
  const travel=Math.min(14,excess);
  const u=dx/L,v=dy/L;
  const sx=x+travel*u,sy=y+travel*v;
  const bend=Math.min(Math.sqrt(bone*bone-reach*reach*.25),reach*.52,42);
  return [sx,sy,sx+.5*reach*u+bend*v,sy+.5*reach*v-bend*u,sx+reach*u,sy+reach*v];
}
// A small dead band prevents pose flicker while dragging along the profile boundary.
export function stoveRear(yaw, previous) {
  return yaw > (previous ? 9 : 12) * PI / 180;
}

export function sample(seconds,short=false){
  const end=short?5:20;
  const t=Math.max(0,Math.min(end,seconds)),s=short?.52:1;
  const first=t/s,last=(end-t)/s,k=Math.min(first,last);
  const up=(a,b)=>ramp(k,a,b);
  const lid=up(.62,1.76),cover=up(.04,.62)-up(1.76,2.36);
  const reach=up(1.56,2.2),lift=up(2.2,3.44);
  const check=short?0:ramp(t,6.37,7.16)-ramp(t,8.36,9.17)+ramp(t,13.22,14.09)-ramp(t,14.62,15.48);
  const dip=up(3.45,4.1),stir=dip*(1-check);
  // Slow the wrist before reversing direction. Each pass has a different radius.
  const turn=short?1.55*ramp(t,1.68,3.3):
    1.63*ramp(t,3.38,6.53)-2.3*ramp(t,9,13.44)+.47*ramp(t,15.17,16.64);
  const a=2*PI*turn,r=stir*(.032+.006*sin(3.3*t));
  const tip=[mix(restX-.067,-.005,lift)-.026*sin(PI*lift)+r*cos(a),mix(.158,-.011,lift)+r*sin(a)-check*.026,
    mix(.0036,.073,lift)+.114*sin(PI*lift)+check*.061+stir*.006*cos(2*a)];
  // Elevate the handle before the bowl enters the soup, keeping the shaft rigid.
  const bearing=mix(1.514,-.135,ramp(lift,0,.57))-.51*stir*cos(a-.74)-.15*check;
  const tilt=mix(.025,1.16,ramp(lift,.23,.90))+.074*stir*sin(a-.7)-check*.30;
  const axis=[sin(bearing)*cos(tilt),cos(bearing)*cos(tilt),sin(tilt)];
  const grip=tip.map((x,i)=>x+axis[i]*shaft);
  // Clear the saucepan before crossing and clear the cooktop before lowering.
  const slide=ramp(lid,.095,.795);
  const cap=[lidRest[0]*slide,lidRest[1]*slide-.004*sin(PI*slide),
    .113+.027*ramp(lid,0,.23)-(.14-lidRest[2]-.004)*ramp(lid,.68,1)];
  const twist=.16*slide;
  const live=up(0,.66),brace=up(1.81,2.64);
  const lean=.8*cover+.63*brace+.38*check+.16*stir*cos(a-.3);
  const blink=Math.max(...(short?[.94,3.72]:[.44,1.91,5.34,8.08,11.85,14.32,17.68,19.32]).map(x=>pulse(t,x,.124)));
  const phase=k<.62?(first<last?'伸手':'收手'):k<1.76?(first<last?'揭盖':'盖好锅盖'):
    k<2.2?(first<last?'握住木勺':'松手'):k<3.45?(first<last?'下勺':'搁勺'):
    check>.15?'看看浓稠度':t>9&&!short?'沿锅边慢搅':'轻轻搅拌';
  const drop=Math.max(0,...[7.41,7.94,14.26].map(x=>(t-x)/.29).filter(x=>x>0&&x<1));
  return {action:'cook',t,phase,standing:true,cook:true,tip,grip,axis,cap,twist,cover,brace,reach,lift,lid,check,stir,turn,drop,
    live,lean,blink,look:.085*live+.083*brace-.085*check,breath:live*1.43*sin(t*2.21),
    nod:2.2*stir*sin(a-.8)+4*pulse(t,8.13,.38)+3*pulse(t,14.55,.32)};
}
