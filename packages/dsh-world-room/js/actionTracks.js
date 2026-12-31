import {water} from "cottage/js/water.js";
import {harvest} from "cottage/js/harvest.js";
import {sow} from "cottage/js/sow.js";
import {sample as cookFrame} from "cottage/js/cookTracks.js";
const {sin,cos,PI}=Math;
export const playTime=20;
function ease(x){x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)}
const ramp=(t,a,b)=>ease((t-a)/(b-a));
const span=(t,a,b,d=.32)=>ramp(t,a,a+d)*(1-ramp(t,b-d,b));
const pulse=(t,s,w)=>Math.abs(t-s)<w ? .5+.5*cos(PI*(t-s)/w):0;
const hits=(t,list,w)=>Math.max(...list.map(x=>pulse(t,x,w)));
const keys=[2.04,2.28,2.48,2.86,3.1,3.34,3.68,4.12,4.33,4.68,4.95,5.18,5.46,
  7.12,7.42,7.68,7.93,8.36,8.65,8.88,9.09,9.34,9.68,10.21,
  15.08,15.33,15.59,15.88,16.21,16.52,16.75,17.21,17.65];
const leftKeys=keys.filter((_,i)=>!(i%2)),rightKeys=keys.filter((_,i)=>i%2);
const meal=[[0,'坐稳',0],[.42,'握勺',1.28],[1.75,'舀起',2.52],[3.20,'吹凉',3.85],[4.49,'尝一口',4.93],[5.35,'咀嚼',6.13],[7.68,'第二口',9.69],[12.96,'第三口',15.46],[17.14,'搁勺',18.13],[19.72,'收手',20]];
export const acts={
 desk:{title:'电脑操作',note:'双手交替敲键，读屏后移到鼠标，再继续输入',marks:[[0,'坐稳',0],[.42,'抬手',1.18],[1.8,'敲键',3.34],[5.61,'读屏',6.31],[6.9,'续写',8.66],[10.52,'挪鼠标',11.62],[12.11,'点击',12.53],[14.1,'回键盘',15.34],[17.87,'收手',18.96],[19.72,'留座',20]]},
 round:{title:'圆桌用餐',note:'扶稳碗沿，舀起热汤，吹凉后再入口',marks:meal},
 linen:{title:'方桌用餐',note:'瓷碗落在餐盘上，进食后把勺子搁回碗边',marks:meal},
 kitchen:{title:'厨房尝味',note:'站在料理台旁端碗尝一口，再把勺子放回碗中',
   marks:[[0,'端碗',0],[.42,'握勺',1.32],[1.75,'舀起',2.61],[3.20,'吹凉',3.94],[4.49,'尝味',4.93],[5.35,'回味',6.35],[8,'再舀一勺',9.3],[10.42,'再尝',10.92],[12.74,'搁勺',13.78],[15.6,'捧碗',17.66]]}
};
export function sample(action,seconds,quick=false){
  const t=Math.max(0,Math.min(playTime,seconds));
  const desk=action==='desk',standing=action==='kitchen';
  // When a queued chore follows the first bite, put down the spoon before departure.
  const phase=quick && t>=6.55 ? (t>=7.8 ? '收手' : '搁勺') : acts[action].marks.findLast(([at])=>t>=at)[1];
  const live=span(t,0,quick?8:20,.68),breath=live*sin(t*2.23);
  const ready=span(t,.42,19.72,1.28);
  const blink=hits(t,[.34,2.99,5.94,8.18,11.14,14.61,17.52,19.45],.128);
  if(desk){
    const left=hits(t,leftKeys,.129);
    const right=hits(t,rightKeys,.127);
    const mouse=span(t,10.52,14.98,.86),click=hits(t,[12.53,13.71],.133);
    const mx=mouse*(.022*sin(t*4.11)+.012*sin(t*6.7)),my=mouse*.018*sin(t*3.25);
    const glance=span(t,.65,2.42)+span(t,4.57,5.86)+span(t,7.51,8.95)+span(t,10.49,11.72)+span(t,14.42,16.19);
    const input=span(t,1.6,5.89)+span(t,6.67,10.55)+span(t,14.68,18.04);
    const lean=ready*(.68+.31*input+.37*mouse);
    return {action,t,phase,desk,standing,ready,live,breath,blink,lean,left,right,mouse,click,mx,my,
      count:1+keys.findLastIndex(k=>t>=k),look:glance*.114-.036*(ready-glance),nod:1.7*(left+right)+click*2,input};
  }
  // Work in local bite times. Each scoop has a different pace and cooling pause.
  const bites=quick?[[1.75,3.2,4.93,6.76]]:standing?[[1.75,3.2,4.93,7.21],[8,9.34,10.92,12.74]]:
    [[1.75,3.2,4.93,7.15],[7.68,8.93,9.69,11.86],[12.96,14.22,15.46,17.54]];
  let lift=0,scoop=0,taste=0,blow=0,chew=0,food=0,swallow=0;
  for(const [a,b,c,d] of bites){
    scoop+=span(t,a,a+.86,.4);
    lift+=ramp(t,a+.45,b)-ramp(t,c+.36,d);
    taste+=span(t,c-.45,c+.55,.38);
    blow+=span(t,b-.08,c-.34,.26);
    chew+=span(t,c+.39,d+.8,.38);
    food+=span(t,a+.35,c+.08,.145);
    swallow+=pulse(t,d+.36,.42);
  }
  const hold=quick ? span(t,.42,7.88,1.28) : standing ? span(t,.42,14.55,1.28) : ready;
  const lean=hold*(.68+.25*scoop+.40*blow+.55*taste-.24*chew);
  return {action,t,phase,desk,standing,ready:hold,live,breath,
    blink:Math.max(blink,swallow,span(t,5.3,6.36,.23),span(t,15.97,16.84,.25)),
    lean,lift,scoop,taste,blow,chew,food,swallow,look:.095*hold+.046*blow-.057*chew,
    nod:chew*2.2*sin(t*10.6)+4.2*swallow};
}

export function activityAt(view, preset, now, cooking = false, planting = false, gardenTools = false) {
  const {kind, at, moving, until} = view;
  if (moving || !Number.isFinite(until) || until <= now) return;
  if (at === 'desk' && (kind === 'computer' || kind === 'writing')) return 'desk';
  if (cooking && kind === 'cook' && at === 'kitchen') return 'cook';
  if (planting && kind === 'plant' && at === 'garden') return 'plant';
  if (gardenTools && at === 'garden' && (kind === 'water' || kind === 'harvest')) return kind;
  if (kind !== 'eat') return;
  if (at === 'kitchen') return 'kitchen';
  if (at === 'table' && preset !== 'studio') return preset === 'linen' ? 'linen' : 'round';
}

// One clock shared with the observer. Polls, camera changes and asset loading never reset it.
export function actionFrame(action, {until, nextAt}, now, reduced) {
  if (!action || !Number.isFinite(until) || until <= now || nextAt <= now) return null;
  const quick = action !== 'desk' && nextAt < until;
  const elapsed = playTime - (until - now)/1000;
  if (action === 'water') return water(reduced ? (quick ? 2.45 : 6) : elapsed, quick);
  if (action === 'harvest') return harvest(reduced ? (quick ? 2.1 : 8.4) : elapsed, quick);
  if (action === 'plant') return sow(reduced ? (quick ? 2.2 : 5.8) : elapsed, quick);
  if (action === 'cook') return cookFrame(reduced ? (quick ? 2.55 : 3.85) : elapsed, quick);
  return sample(action, reduced ? 3.85 : elapsed, quick);
}
