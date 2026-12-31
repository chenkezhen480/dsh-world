import {createSet,COLORS,tiltY} from "cottage/js/kit.js";
import {Vector3} from "cottage/vendor/three/build/three.module.js";
import {basket,nested,planted,soil} from "cottage/js/harvest.js";
const {PI,sin,cos}=Math;
function wicker(z){
  const weave=z.fused();
  weave.ball(1,[1,-5,0],'moss',[57,58,1.5],{detail:1});
  weave.lathe([[0,0],[49,0],[60,92],[63,111],[57,115],[52,87],[45,71],[0,71]],[0,0,0],'osier');
  for(let i=0;i<20;i++){
    const a=i*PI/10;
    weave.at([0,0,0],a).cyl(2.1,97,[49,0,3],'willow',{tilt:tiltY(.12),segs:6});
  }
  for(let j=0;j<7;j++){
    const r=49+1.5*j;
    weave.lathe([[r,0],[r+2,2],[r+2.6,7],[r+.9,10]],[0,0,4+12*j],j%2?'wheat':'reed');
  }
  weave.lathe([[60,87],[63,105]],[0,0,0],'band');
  for(let j=0;j<28;j++){
    const a=PI*j/14;
    weave.ball(3,[62*cos(a),62*sin(a),95],'muslin',[1,1,1],{detail:0});
  }
  weave.lathe([[59,101],[65,106],[66,113],[62,118],[56,117],[53,109],[49,85]],[0,0,0],'muslin');
  weave.lathe([[49,85],[42,77],[0,77]],[0,0,0],'honey');
  weave.lathe([[62,106],[66,108],[67,114],[64,118],[57,119],[56,116]],[0,0,0],'wheat');
  for(const k of [-1,1])z.ring(17,3.7,[k*60,0,114],'osier',0,PI,PI/2);
  // The last root leaves a shallow divot on the soil. Batch it into the static basket.
  const bed=z.at([(planted[0]-basket[0])/1.24,planted[1]-basket[1],soil]);
  bed.lathe([[27,-6],[18,1],[13,1],[9,-2],[0,-3]],[0,0,0],'bark',{segs:10});
  for(const [x,y,r] of [[18,14,5],[-16,-10,4],[-14,19,6],[22,19,3],[-22,7,4]])
    bed.ball(r,[x,y,-1],'wood_dark',[1,1,.7],{detail:0});
}
function lettuce(z){
  z.cyl(7,17,[0,0,-42],'bud',{r2:16});
  z.ball(33,[0,0,0],'lime',[1,1,1.14],{detail:1});
  // Overlap outer leaves in a rosette. A pale rib follows each leaf's own curvature.
  for(const [n,r,h,w,length,lean,colors] of [
    [8,34,-3,24,34,.49,['kale','romaine']],
    [7,25,9,19,32,.26,['romaine','pea']],
    [5,13,19,14,26,-.16,['pea','lime']]]){
    for(let i=0;i<n;i++){
      const a=i*2*PI/n+n,green=colors[i%2];
      const blade=z.at([r*cos(a),r*sin(a),h+2*sin(a*3)],a).in(tiltY(lean+.08*cos(i*3))).fused();
      blade.ball(1,[0,0,0],green,[9,w,length],{detail:1});
      for(const side of [-1,1])blade.ball(1,[0,w*.45*side,length*.56],green,[6,w*.52,length*.42],{detail:0});
      blade.ball(1,[8,0,-3],n===8?'pea':'lime',[2.5,2.6,length*.74],{detail:0});
    }
  }
  z.ball(14,[0,0,33],'bud',[1,1,1.03],{detail:1});
}
export function harvestProps(stage,materials,feet){
  Object.assign(COLORS,{osier:'#9b542d',willow:'#b97236',wheat:'#ffc677',reed:'#e79a50',
    band:'#408c93',muslin:'#fff0bc',kale:'#338250',romaine:'#60af49',pea:'#96ce45',lime:'#c4e457',bud:'#edf095'});
  const origin=new Vector3(...feet);
  function position(group,coords){
    group.position.fromArray(coords).multiplyScalar(1/581).add(origin);
  }
  function model(draw){
    const set=createSet();
    draw(set.zone('land'));
    const group=set.build(materials).get('land');
    group.visible=false;
    group.scale.setScalar(1/581);
    for(const mesh of group.children)mesh.castShadow=false;
    stage.world.add(group);
    return group;
  }
  let head,trug,mode,finish;
  function observe(view,life,now){
    const harvest=view.kind==='harvest';
    if(harvest){
      mode='plant';
      finish=view.moving?undefined:view.until;
    }else if(!view.kind && !view.moving && view.at==='garden' && life?.crop===null && finish<=now){
      mode='basket';
    }else{
      mode=null;
      finish=undefined;
    }
  }
  function frame(f){
    if(!mode&&!f){
      if(head)head.visible=trug.visible=false;
      return;
    }
    if(!head){
      trug=model(wicker);
      position(trug,basket);
      trug.scale.x*=1.24;
      head=model(lettuce);
    }
    head.visible=trug.visible=true;
    position(head,f?.center??(mode==='basket'?nested:planted));
    head.rotation.x=f?.twist??(mode==='basket'?.12:0);
    return head.position;
  }
  const status=()=>({mode,shown:!!head?.visible,center:head?.visible?head.position.clone().sub(origin).multiplyScalar(581).toArray():null});
  return {observe,frame,status};
}
