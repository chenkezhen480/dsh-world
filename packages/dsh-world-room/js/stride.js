// Build the lane once per trip. Both feet and the body use the same curved
// path. A doorway or a corner never restarts the step cycle.
const {sin,cos,PI,hypot,atan2}=Math;
const limit=x=>Math.min(1,Math.max(0,x));
const ease=x=>x*x*(3-2*x);
const mix=(a,b,k)=>a+(b-a)*k;
const blend=(a,b,k)=>[mix(a[0],b[0],k),mix(a[1],b[1],k),mix(a[2]??0,b[2]??0,k)];
const gap=(a,b)=>hypot(a[0]-b[0],a[1]-b[1]);
const angle=x=>atan2(sin(x),cos(x));

export function centerline(start,route){
  const path=[start];
  for(const p of route)if(gap(path.at(-1),p)>1e-6)path.push(p);
  if(path.length<2)return;

  // A quadratic fillet is tangent to both legs. Its maximum deviation from
  // the nearer edge is trim*sin(turn)/4, at most .08 scene units.
  const marks=[{p:start,d:0}];
  let length=0;
  function add(p){
    const delta=gap(marks.at(-1).p,p);
    if(delta>1e-8)marks.push({p,d:length+=delta});
  }
  for(let i=1;i<path.length-1;i++){
    const a=path[i-1],b=path[i],c=path[i+1];
    const ab=gap(a,b),bc=gap(b,c),trim=Math.min(.32,.44*ab,.44*bc);
    const enter=blend(b,a,trim/ab),leave=blend(b,c,trim/bc);
    add(enter);
    for(let j=1;j<=16;j++){
      const t=j/16;
      add(blend(blend(enter,b,t),blend(b,leave,t),t));
    }
  }
  add(path.at(-1));
  return marks;
}

function lane(start,route){
  const marks=centerline(start,route);
  if(!marks)return;
  const length=marks.at(-1).d;
  function point(d){
    if(d<=0)return start;
    if(d>=length)return marks.at(-1).p;
    let lo=0,hi=marks.length-1;
    while(hi-lo>1){
      const mid=(lo+hi)>>1;
      if(marks[mid].d<=d)lo=mid;else hi=mid;
    }
    const a=marks[lo],b=marks[hi];
    return blend(a.p,b.p,(d-a.d)/(b.d-a.d));
  }
  function heading(d){
    const a=point(d-.20),b=point(d+.20);
    return atan2(b[0]-a[0],a[1]-b[1]);
  }

  // Spend more of a beat on turning and on a change of level. Smooth the
  // pace either side of the bend to avoid a speed jump on entry or exit.
  const n=Math.ceil(length/.04),spacing=length/n;
  const ticks=[0];
  let prev=heading(0),z=start[2]??0;
  for(let i=1;i<=n;i++){
    const d=i*spacing,yaw=heading(d),h=point(d)[2]??0;
    ticks.push(ticks[i-1]+spacing+.095*Math.abs(angle(yaw-prev))+1.25*Math.abs(h-z));
    prev=yaw;z=h;
  }
  const cost=ticks.map((v,i)=>i<2||i>n-2?v:
    (ticks[i-2]+2*ticks[i-1]+3*v+2*ticks[i+1]+ticks[i+2])/9);
  const total=cost[n];
  function distance(pace){
    if(pace<=0)return 0;
    if(pace>=total)return length;
    let lo=0,hi=n;
    while(hi-lo>1){
      const mid=(lo+hi)>>1;
      if(cost[mid]<=pace)lo=mid;else hi=mid;
    }
    return (lo+(pace-cost[lo])/(cost[hi]-cost[lo]))*spacing;
  }
  return {point,heading,length,total,distance};
}


// Distances in room units. The hip socket sits just above the waist pivot
// of the original drawing. A low knee puts the stocking below the skirt.
const thigh=.132, shin=.108, socket=.021, reach=thigh+shin-.001;
function footRoll(u,swing){
  const ramp=(a,b)=>ease(limit((u-a)/(b-a)));
  // Touch the heel, flatten the sole, then leave the floor on the toe.
  if(!swing)return .085*(1-ramp(0,.18))-.225*ramp(.74,1);
  return -.225-.21*ramp(0,.19)+.56*ramp(.19,.79)-.04*ramp(.79,1);
}

function leg(foot,hip,footYaw,pitch){
  // The toe and heel are distinct pivots. A change in ground elevation on
  // its own must never tip the shoe onto one end.
  const pivot=pitch<0 ? .051 : -.045;
  const forward=pivot+(-.014-pivot)*cos(pitch)-.049*sin(pitch);
  const height=(-.014-pivot)*sin(pitch)+.049*cos(pitch);
  const ankle=[foot[0]+forward*sin(footYaw),foot[1]-forward*cos(footYaw),foot[2]+height];
  const x=ankle[0]-hip[0],y=ankle[1]-hip[1];
  const ceiling=ankle[2]+Math.sqrt(Math.max(0,reach*reach-x*x-y*y));
  return {hip,ankle,ceiling,pitch,footYaw,pivot};
}

function bend(chain,yaw,z){
  // Intersect the two bone-length spheres in the plane containing the
  // ankle line and the facing direction. This picks the forward knee.
  const {hip,ankle}=chain;
  hip[2]=z;
  const dx=ankle[0]-hip[0],dy=ankle[1]-hip[1],dz=ankle[2]-z;
  const d2=dx*dx+dy*dy+dz*dz;
  const along=(thigh*thigh-shin*shin+d2)/(2*d2);
  const x=sin(yaw),y=-cos(yaw),dot=(dx*x+dy*y)/d2;
  const out=Math.sqrt(Math.max(0,thigh*thigh-along*along*d2)/(1-dot*dot*d2));
  const k=along-out*dot;
  chain.knee=[hip[0]+k*dx+out*x,hip[1]+k*dy+out*y,z+k*dz];
}

function poseLegs(pelvis,yaw,feet,footYaw,moving,u,envelope){
  const legs=feet.map((foot,i)=>{
    const side=i ? .061 : -.061;
    const hip=[pelvis[0]+side*cos(yaw),pelvis[1]+side*sin(yaw),0];
    return leg(foot,hip,footYaw[i],footRoll(u,i===moving)*envelope);
  });
  // Lower the hip slightly over a slope or a long reach. The planted shoe
  // stays fixed and the knee always has a little bend left.
  let z=pelvis[2]+socket;
  for(const {ceiling} of legs){
    const blend=limit(1-Math.abs(ceiling-z)/.007);
    z=Math.min(ceiling,z)-.00175*blend*blend;
  }
  pelvis[2]=z-socket;
  for(const chain of legs)bend(chain,yaw,z);
  return legs;
}

export function stride(start,route){
  const way=lane(start,route);
  if(!way)return;
  const {point,heading,length,total,distance:travel}=way;
  const brisk=limit((length-5)/7);
  const count=length<.12?0:1+Math.max(1,Math.round(total/(.209+.006*brisk)));
  const step=total/Math.max(1,count-1);
  const period=(.366-.024*brisk)*Math.min(1,.76+.24*step/.20);
  const duration=count?count*period:.22;

  function shoe(beat,side,up=0){
    const d=travel(beat*step),p=point(d),yaw=heading(d);
    const width=side*(.061+.009*up);
    return [p[0]+width*cos(yaw),p[1]+width*sin(yaw),(p[2]??0)+.035*up];
  }
  const prints=Array.from({length:count+1},(_,i)=>[shoe(i,-1),shoe(i,1)]);
  function sample(time){
    const t=Math.min(duration,Math.max(0,time));
    if(!count){
      const distance=length*ease(t/duration);
      return {origin:point(distance),yaw:heading(distance),distance,t};
    }
    const beat=count*t/duration,n=Math.min(count-1,Math.floor(beat)),u=beat-n;
    // Accelerate through the first half step, close the feet on the last.
    const progress=beat<1 ? .5*beat*beat :
      beat>count-1 ? count-1-.5*(count-beat)**2 : beat-.5;
    // A rounded step duration must still land exactly at the requested floor anchor.
    const distance=t===duration?length:travel(progress*step),origin=point(distance),yaw=heading(distance);
    const moving=n%2,side=moving?1:-1,up=sin(PI*u)**2;
    const feet=prints[n].slice();
    // The knee leads the ankle. The heel comes up before the foot passes
    // its mate, then the shin opens out to meet the next footprint.
    const swing=mix(Math.max(0,n-1),Math.min(n+1,count-1),ease(u-.045*up));
    feet[moving]=shoe(swing,side,up*(1+.20*cos(PI*u)));
    const footYaw=[0,1].map(i=>heading(travel((i===moving?swing:n)*step)));
    const envelope=Math.min(1,step/.185)*ease(limit(beat))*ease(limit(count-beat));
    // Shift the pelvis towards the loaded leg. Keep the unshifted origin as
    // camera target and solve the ankles relative to the moving pelvis.
    const sway=-side*.012*up*envelope;
    const bounce=(.014*up-.012)*envelope;
    const pelvis=[origin[0]+sway*cos(yaw),origin[1]+sway*sin(yaw),(origin[2]??0)+.263+bounce];
    const legs=poseLegs(pelvis,yaw,feet,footYaw,moving,u,envelope);
    const bob=pelvis[2]-(origin[2]??0)-.263;
    const ahead=angle(heading(distance+.106)-yaw);
    const arms=.058*envelope*cos(PI*beat),blinkTime=t%3.55-2.25;
    return {origin,distance,t,yaw,feet,legs,moving,beat,bob,ground:origin[2]??0,pelvis,
      lean:.054*envelope,arms,torso:-arms*.84,roll:-side*.036*up*envelope,
      look:.63*ahead,blink:cos(PI*.5*limit(Math.abs(blinkTime)/.096))**2,
      seated:0,flight:0,reach:0,nod:0};
  }
  return {sample,duration,count,length};
}
