// Front-seat cutout. All coordinates refer to the 680 × 640 pose master.
import * as T from 'cottage/vendor/three/build/three.module.js';
import {compositor,joint,identity,W,H,unit} from 'batch';
import rig from 'rig';
import {ease} from 'tracks';
const {sin,cos,PI}=Math, lerp=(a,b,t)=>a+(b-a)*t;
const id=name=>'frontSit_'+name;

// The covers open around the spine. The pale leaf flips beyond
// the top edge of the cover, with delayed motion at the unbound corners.
function leaf(emit,prop,p){
  if(p<=0||p>=1)return;
  function at(u,v){
    const a=PI*(p+.047*(u-.5)*sin(PI*p));
    const x=340+69*u*cos(a)+u*(9+21*v+24*(1-u))*sin(a);
    const y=361-25*u-(33+14*u)*u*sin(a)+v*(54-4*u);
    return prop(x,y);
  }
  for(let i=0;i<6;i++){
    emit('paper',(x,y)=>at((i+x/8)/6,y/8));
  }
}

function draw(emit,f){
  const {t,local:s,energy:e,grasp,lift,open,page,swipe,lean,nod,beat,type,tap,held}=f;
  const live=ease(t/.55)*ease((f.total-t)/.65);
  const breath=live*sin(t*2.53), rock=live*sin(t*3.14-.5);
  const head=joint(340,314,lean,lean*24,breath*1.7+nod);
  const body=joint(340,432,lean*.083,0,breath*.41);
  const tail=joint(486,467,.062*rock-.101*beat-.12*sin(PI*page));
  for(const sign of [-1,1]){
    const side=sign===-1?'R':'L', ankleX=sign===-1?304:364;
    const kick=live*(.026*sin(t*3.11+sign*.44)+.025*sign*sin(1.76*t))+.077*beat*sign;
    const leg=joint(ankleX,496,kick,0,-Math.abs(beat)*2.2);
    emit(id(side+'Shoe'),leg);emit(id(side+'Leg'),leg);
  }
  emit(id('tail'),tail);
  // Sleeves and hands leave holes in the ORA where they covered the bodice.
  // Reuse local fabric and the standing apron under the moving forearms.
  const lining=(part,crop,x,y,w,h)=>emit(id(part),(u,v)=>[
    x+(u-crop[0])*w/crop[2],y+(v-crop[1])*h/crop[3]
  ],crop);
  // Continue the back hair beneath the chin when the head rolls.
  lining('body',[232,331,27,9],195,259,291,34);
  lining('body',[236,323,32,17],218,265,112,65);
  lining('body',[419,322,32,17],351,265,110,65);
  lining('base',[335,305,9,7],325,295,33,38);
  lining('sleeveR',[278,388,20,19],244,377,194,61);
  if(grasp>0||Math.abs(beat)>.01){
    for(const x of [262,350])lining('sleeveR',[278,388,20,19],x,351,67,75);
    emit('front_skirt',(x,y)=>[x,384+(y-386)*.80],[250,386,180,94]);
    emit('front_base',identity,[250,333,180,53]);
  }
  emit(id('skirt'),identity);
  emit(id('body'),body);
  emit(id('base'),head);
  emit(id('tuft'),joint(338,63,beat*.048+.035*rock-.12*lean,0,0,head));
  for(const end of ['R','L']){
    if(f.eyes!=='down'){
      emit(f.eyes==='front'?id('eye'+end):f.eyes+end,head);
      continue;
    }
    // Lower the upper lid with the iris. Keep the corners, hairline and
    // lower rim pinned to the front pose, including when the head tilts.
    const eye=id('eye'+end),[x,y,w,h]=rig.rects[eye];
    const rows=[y,238,265,y+h];
    const cuts=end==='R'?[x,275,301,x+w]:[x,377,402,x+w];
    const gaze=(u,v)=>{
      const drop=v===238?4:v===265?9:0;
      return head(u,u===x||u===x+w?v:v+drop);
    };
    for(let i=1;i<cuts.length;i++)for(let j=1;j<rows.length;j++){
      emit(eye,gaze,[cuts[i-1],rows[j-1],cuts[i]-cuts[i-1],rows[j]-rows[j-1]]);
    }
  }
  emit(f.mouth==='natural'?id('natural'):f.mouth,head);

  // Two hinge points per sleeve. The cuff follows the wrist, the upper
  // end remains under the shoulder. Hands on the lap keep their original art.
  const book=held==='book',phone=held==='phone',turn=sin(PI*page);
  const spread=.38+.62*open;
  const shift=book?-.08*turn+.016*rock:-.13+swipe*.083+tap*.064+.025*rock;
  const liftY=book?lerp(92,10,lift)+breath*1.7+turn*5:lerp(105,20,lift)-swipe*11+tap*2+breath;
  const shiftX=book?lean*26:lerp(4,-11,lift)+type*24;
  const prop=joint(book?340:299,book?398:367,shift,shiftX,liftY);
  const edge=sin(PI*page)**2*(1-page)*2;
  const curl=sign=>sign===1?edge:0;
  const grip=sign=>book?prop(340+sign*65*spread+5*curl(sign),395-18*curl(sign)):prop(286,367);
  const leftTap=prop(333-9*tap,367+4*sin(4*s)-5*tap);
  for(const sign of [-1,1]){
    const right=sign===-1, side=right?'R':'L',gx=right?306:374;
    const posed=held&&(book||right);
    const factor=posed?grasp:type;
    const [x,y]=posed?grip(sign):leftTap;
    const targetX=lerp(gx,x,factor);
    const targetY=lerp(442+beat*sign*4,Math.min(447,y),factor);
    const dx=targetX-gx,dy=targetY-442;
    const sleeve=id('sleeve'+side);
    const [x0,y0,w,h]=rig.rects[sleeve];
    const bend=sign*factor*(book?10:14);
    const elbow=(a,b)=>{
      const v=(b-y0)/h;
      const k=Math.min(1,-dy/53);
      const q=k*factor*(right?-1:1);
      return [a+dx*v+bend*sin(PI*v)+-k*factor*(a-gx)*.33*v,
              b+dy*v+breath*(1-v)*.55+q*(a-gx)*v*.83+15*k*sin(PI*v)];
    };
    const mid=y0+49;
    emit(sleeve,elbow,[x0,y0,w,49]);
    emit(sleeve,elbow,[x0,mid,w,h-49]);
    if((!posed||lift<.37)&&!(phone&&!right&&type>0)){
      const hand=joint(gx,442,sign*(-factor*.21+.03*beat),dx,dy);
      emit(id('hand'+side),hand);
    }
  }
  // Lift from and tuck back behind the apron edge, without dissolving props.
  if(!held||lift===0)return;
  const raised=lift>=.37;
  if(book){
    const cover=(x,y)=>prop(340+(x-340)*spread,y);
    const wrist=sign=>(x,y)=>prop(x-sign*65*(1-spread)+5*curl(sign),y-18*curl(sign));
    if(raised){
      for(const [name,sign] of [['readRight',-1],['readLeft',1],['palmRight',-1],['palmLeft',1]])
        emit(name,wrist(sign));
    }
    leaf(emit,cover,page);
    const [x,y,w,h]=rig.rects.book;
    const shown=Math.min(h*ease(lift*1.82),442-liftY-y);
    if(shown>0)emit('book',cover,[x,y,w,shown]);
    if(raised){emit('tipsRight',wrist(-1));emit('tipsLeft',wrist(1))}
  }else{
    if(raised){emit('phoneSleeve',prop);emit('phonePalm',prop)}
    const [x,y,w,h]=rig.rects.phone;
    const shown=Math.min(h*ease(lift*1.82),434-liftY-y);
    if(shown>0)emit('phone',prop,[x,y,w,shown]);
    if(raised)emit('phoneFingers',joint(287,369,-.16*swipe,0,-7*swipe,prop));
    if(type>0){
      const finger=joint(374,442,1.02*type,(leftTap[0]-374)*type,(leftTap[1]-442)*type);
      emit(id('handL'),finger);
    }
  }
}


export {draw,compositor,W,H}; export {sample,playTime,overlap} from 'tracks';