// Time is measured after settling on the seat. T77 admits the signal separately.
const {sin,cos,PI}=Math, clamp=x=>Math.min(1,Math.max(0,x));
export const ease=x=>clamp(x)**2*(3-2*clamp(x));
const ramp=(t,a,b)=>ease((t-a)/(b-a));
const span=(t,a,b,d=.24)=>ramp(t,a,a+d)*(1-ramp(t,b-d,b));
const pulse=(t,at,w)=>Math.cos(PI/2*clamp(Math.abs(t-at)/w))**2;
const hits=(t,list,w)=>Math.max(...list.map(at=>pulse(t,at,w)));
export const acts={
 reading:{label:'阅读',beats:[[0,'坐稳'],[.56,'捧起书'],[1.9,'阅读'],[5.84,'翻页'],[6.7,'读下一页'],[10.3,'抬眼'],[11.6,'低头续读'],[14.18,'翻页'],[15.04,'读完一段'],[18.15,'收书'],[19.65,'留座']]},
 phone:{label:'查看手机',beats:[[0,'坐稳'],[.56,'拿起手机'],[1.95,'浏览'],[4.04,'划动'],[5,'停下细看'],[8.06,'划动'],[9,'浏览'],[12.80,'划动'],[13.78,'停下细看'],[18.15,'收起手机'],[19.65,'留座']]},
 chat:{label:'回消息',beats:[[0,'坐稳'],[.56,'拿起手机'],[1.95,'看消息'],[3.10,'输入'],[5.80,'停下想想'],[7.24,'接着输入'],[10.32,'检查文字'],[12.16,'补充几字'],[14.98,'发送'],[15.75,'看一眼'],[18.15,'收起手机'],[19.65,'留座']]},
 listening:{label:'听歌',beats:[[0,'坐稳'],[.56,'侧耳'],[2,'跟拍'],[4.38,'闭眼轻晃'],[8.32,'抬眼'],[10.14,'跟拍'],[13.56,'闭眼轻晃'],[17.55,'睁眼'],[18.15,'放松'],[19.65,'留座']]}
};
export const changeAt=8, playTime=20, overlap=1.32;
acts.switch={label:'阅读转看手机',beats:[[0,'坐稳'],[.56,'捧起书'],[1.9,'阅读'],[5.84,'翻页'],[6.7,'续读'],[changeAt,'收书'],[9.32,'换手'],[9.88,'拿起手机'],[11.27,'浏览'],[13.36,'划动'],[14.32,'停下细看'],[17.38,'划动'],[18.32,'浏览'],[22.12,'划动'],[23.1,'停下细看'],[26.15,'收起手机'],[27.65,'留座']]};
export const duration=kind=>playTime+(kind==='switch'?changeAt:0);
const typing=[3.34,3.7,3.99,4.48,4.74,5.34,7.64,7.97,8.21,8.68,9.08,9.39,9.77,12.45,12.84,13.14,13.63,13.94,15.28];
export function sample(action,seconds){
  const total=duration(action), t=Math.max(0,Math.min(total,seconds));
  const transition=action==='switch', second=transition&&t>=changeAt+overlap;
  const kind=transition?(second?'phone':'reading'):action;
  const local=second?t-changeAt-overlap:t;
  const interrupted=transition&&!second;
  const remaining=interrupted?changeAt+overlap-t:total-t;
  const phase=acts[action].beats.findLast(([s])=>s<=t)[1];
  // A replacement owns 20 s from arrival. The outgoing item's release uses the first 1.32 s.
  const handInOut=Math.min(local,remaining*(interrupted?1.85/overlap:1));
  const energy=ramp(handInOut,.35,1.85), lift=ramp(handInOut,.66,1.72);
  const grasp=ramp(handInOut,.34,1.03);
  const open=ramp(handInOut,1.04,1.88);
  const listening=kind==='listening',reading=kind==='reading',chat=kind==='chat';
  const held=listening?'':reading?'book':'phone';
  const blink=hits(local,[.63,3.05,6.88,10.47,11.49,14.03,17.75],.113);
  const up=reading?span(local,10.3,11.76):chat?span(local,5.90,7.22):0;
  const close=listening?Math.max(span(local,4.32,8.38,.40),span(local,13.48,17.61,.45)):0;
  const eyes=Math.max(blink,close)>.60?'closed':Math.max(blink,close)>.16?'half':
    up>.46?'right':!listening&&energy>.13?'down':listening&&local>8.35&&local<9.9?'left':'front';
  const page=reading?[5.84,14.18].reduce((a,s)=>local>=s&&local<s+.86?(local-s)/.86:a,0):0;
  const swipe=kind==='phone'?hits(local,[4.51,8.50,13.28],.46):0;
  const tap=chat?hits(local,typing,.125):0;
  const type=chat?Math.max(span(local,2.62,5.98,.44),span(local,7.11,10.5,.43),span(local,11.72,15.94,.49)):0;
  const smile=listening?close:reading?span(local,15.32,17.94):chat?span(local,15.41,17.95):span(local,9.72,11.6);
  const beat=listening?energy*(sin(5.64*local)+.23*sin(3.71*local)):0;
  const nod=energy*(listening?1.7+beat*3:7+1.9*sin(1.48*local)-up*10+2.6*swipe+2*tap);
  const lean=energy*(listening ? .069*sin(2.82*local-.51)+.028*close:
    reading ? .019*sin(local*1.6)+up*.05:-.038+.013*sin(local*1.9)+.016*tap+up*.085);
  return {kind,t,local,phase,total,energy,held,grasp:held?grasp:0,lift:held?lift:0,open:reading?open:0,page,swipe,type,tap,eyes,nod,lean,beat,
    mouth:smile>.38?'smile':'natural',rest:!energy&&!grasp};
}
