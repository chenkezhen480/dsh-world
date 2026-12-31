import * as T from "cottage/vendor/three/build/three.module.js";
import {whale} from "cottage/js/props.js";
import {poseLayout} from "cottage/js/poses.js";
const {desk,table,kitchen}=poseLayout.places;
const [dx,dy,dz]=desk.seat, work=dy+.58;
const station=[dx,dy+.165,dz];
const [tx,ty,tz]=table.seat;
const place=[tx-.04,ty+.077,tz];
// Camera target, azimuth, elevation. All layout values are Z up.
export const plans={
 desk:{seat:station,focus:[dx+.04,work-.275,.748],angle:69,side:80,height:24},
 // From the table's side, keep the foreground hand below the spoon.
 round:{seat:place,bowl:[tx-.39,ty+.174,.55],focus:[tx-.28,ty+.15,.739],angle:-19,side:-35,height:24},
 linen:{seat:place,bowl:[tx-.39,ty+.254,.572],focus:[tx-.28,ty+.15,.739],angle:-19,side:-35,height:24},
 kitchen:{seat:[...kitchen.at],focus:[kitchen.at[0]-.07,kitchen.at[1],.54],angle:11,side:-19,height:21}
};

export const chairShift=station[1]-dy;
export function addProps(set){
  const bowl=set.zone('bowl');
  bowl.cyl(.053,.011,[0,0,0],'navy');
  bowl.lathe([[.027,.007],[.054,.007],[.083,.032],[.096,.068],[.096,.084],[.089,.088],[.082,.063],[.04,.018],[0,.016]], [0,0,0],'cream',{segs:32});
  bowl.cyl(.097,.009,[0,0,.067],'indigo',{segs:32});
  bowl.cyl(.097,.003,[0,0,.081],'gold',{segs:32});
  whale(bowl,.056,'indigo',[0,-.089,.044],{upright:true});
  bowl.cyl(.088,.006,[0,0,.075],'honey');
  for(let i=0;i<14;i++){
    const angle=i*2.39996,r=.015+.058*i/14;
    bowl.ball(i%3?.013:.018,[r*Math.cos(angle),r*Math.sin(angle),.083],
      ['cream','green','brick','yellow','lace'][i%5],[1,.78,.55],{detail:1});
  }
  // A local, abstract editor drawn on the existing monitor. No screen capture.
  const lcd=set.zone('editor').at([dx,work+.129,.65]);
  lcd.box([.484,.003,.275],[0,0,0],'navy');
  lcd.box([.484,.004,.034],[0,-.002,.241],'indigo');
  for(const [i,c] of ['rose','honey','leaf_light'].entries())lcd.disc(.008,.005,[-.217+i*.026,-.005,.258],c,12);
  lcd.box([.076,.003,.239],[-.204,-.002,0],'navy_light');
  for(let i=0;i<7;i++){
    lcd.box([.045-i%3*.008,.003,.008],[-.206,-.005,.207-.026*i],'welting');
    const x=-.141+.024*(i%3),z=.207-.026*i;
    const n=.038+(i%4)*.014;
    lcd.box([n,.003,.011],[x+n*.5,-.005,z],i%2?'pink':'honey');
    lcd.box([.084,.003,.009],[x+n+.054,-.005,z],'welting');
    if(i%3!==1)lcd.box([.061,.003,.009],[x+n+.137,-.005,z],'leaf_light');
  }
  const caret=set.zone('caret');
  caret.box([.005,.003,.019],[0,0,0],'lace');
  const progress=set.zone('progress');
  progress.box([.19,.003,.01],[.095,0,0],'blossom_light');
  const cursor=set.zone('pointer');
  cursor.slab([[0,0],[.004,-.034],[.012,-.024],[.021,-.036],[.028,-.032],[.019,-.02],[.032,-.019]],.004,[0,0,0],'lace');
}
export function bindProps(groups){
  const get=k=>groups.get(k), V=(...a)=>new T.Vector3(...a);
  // Keep the shadow map static during spoon and mouse motion.
  for(const key of ['pointer','caret','progress','mouse','bowl']){
    get(key).traverse(o=>o.castShadow=false);
  }

  return function furniture(f,a,b){
    if(!f.desk){
      const p=plans[f.action];
      const bowl=get('bowl').position;
      if(!f.standing)bowl.set(...p.bowl);
      else {
        // A carried bowl belongs to the profile cutout, not the floor. Limit the
        // projected reach when a steep camera would put the bowl by her shoes.
        const c=Math.cos(a),s=Math.sin(a), cb=Math.cos(b),sb=Math.sin(b);
        const side=Math.min(-.245,-.272*c-.025*s);
        const depth=Math.max(-.065,Math.min(.065,-.272*s+.025*c));
        const h=.288+.025*f.ready+.022*f.lift+.003*f.breath;
        const lift=Math.max(h-.018,Math.min(h+.02,h*cb-depth*sb));
        bowl.set(p.seat[0]+side*c+depth*s,p.seat[1]+side*s-depth*c,(lift+depth*sb)/cb);
      }
      return {bowl:bowl.clone()};
    }
    const {mx,my,mouse,count,t,click}=f;
    get('mouse').position.set(mx,my,-click*.003);
    const width=(count%19+1)/19;
    get('progress').scale.x=width;
    get('progress').position.set(dx-.14,work+.123,.675);
    get('caret').position.set(dx-.135+.19*width,work+.122,.671);
    get('caret').visible=!mouse&&Math.cos(t*6)>-.42;
    get('pointer').position.set(dx+.124+mx*3,work+.118,.78+my*3);
    get('pointer').scale.setScalar(1-click*.24);
    return {left:V(dx-.078+.028*Math.cos(t*3.42)*f.input,work-.093+.017*Math.sin(t*4)*f.input,.571),
      right:V(dx+.067+.034*Math.sin(t*4.37)*f.input,work-.126+.018*Math.cos(t*4.29)*f.input,.571),
      mouse:V(dx+.253+mx,work-.095+my,.571-click*.003)};
  }
}
