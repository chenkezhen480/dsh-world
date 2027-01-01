import { BoxGeometry, CanvasTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from "cottage/vendor/three/build/three.module.js";
import { GROUND } from "cottage/js/world.js";

export const boardView = {target:[4.35,-3.15,.58], zoom:3.72, azimuth:-6, elevation:34};
const skies = { sunny:'晴', cloudy:'多云', rain:'雨' };
const winds = ['北','东北','东','东南','南','西南','西','西北'];
// GB/T 28591: lower bounds in m/s at 10 m, rounded to tenths.
function wind(speed, direction) {
  if (!Number.isFinite(speed)) return '';
  const degree = [0.3,1.6,3.4,5.5,8,10.8,13.9,17.2,20.8,24.5,28.5,32.7,37,41.5,46.2,51,56.1,61.3]
    .filter(x => Math.round(speed*10) >= x*10).length;
  if (!degree) return '静风';
  const name = Number.isFinite(direction) ? winds[Math.round(direction/45)%8]+'风' : '风力';
  return name+' '+(degree>17?'17 级以上':degree+' 级');
}

function content(life, timeZone, now, hour) {
  const source = life?.weatherSource;
  // The city's observation already carries its local wall clock and day/night.
  // The cottage can be in a different time zone and have entirely different weather.
  const city = source?.mode === 'city';
  const reading = city && source.status === 'forecast' && source.current?.observation;
  if (reading) return {
    title: source.city?.split(' · ')[0] || '城市天气',
    status: source.sample ? '预报样例' : source.error ? '缓存实况' : '城市实况',
    temp: reading.temp, condition: reading.cond, kind: reading.family,
    line: [reading.timeText, '湿度 '+Math.round(reading.humidity)+'%',
      wind(source.current.windSpeed,source.current.windDirection)].join('  ·  '),
    night: reading.tod === 'night', date: reading.dateText,
  };
  if (!source || city || source.mode === 'unavailable' || source.status === 'unavailable' || source.status === 'none') {
    const loading = source?.reason === 'loading' || source?.reason === 'locating' || source?.status === 'loading';
    const failed = source?.reason === 'weather-unavailable' || city;
    return { title:'城市天气', status:loading ? '更新中' : failed ? '暂不可用' : '待定位',
      date:'', line:'点牌可设置地点', unavailable:true };
  }
  const kind = life.weather?.kind ?? 'sunny';
  const options = {timeZone,month:'2-digit',day:'2-digit',weekday:'short',hourCycle:'h23',hour:'2-digit',minute:'2-digit'};
  let formatter;
  try { formatter = new Intl.DateTimeFormat('zh-CN',options); }
  catch { formatter = new Intl.DateTimeFormat('zh-CN',{...options,timeZone:'UTC'}); }
  const parts = formatter.formatToParts(new Date(source.sampleTime ?? now));
  const part = key => parts.find(p=>p.type===key).value;
  return { title:'小屋庭院', status:source.mode==='manual'?'手动天气':'模拟天气',
    kind:kind==='sunny'?'clear':kind==='cloudy'?'partly':kind, condition:skies[kind],
    line:part('hour')+':'+part('minute'), night:hour<6||hour>=18, date:part('month')+'·'+part('day')+'  '+part('weekday') };
}

// One canvas stays on the front face for the lifetime of the room.
function paint(c, {title,status,temp,kind,condition,line,night,date,unavailable}) {
  const ink='#573c31',gold='#ffcf66',blue='#47598a';
  c.lineCap='round';c.lineJoin='round';
  function fill(color,stroke,w=3) {
    c.fillStyle=color;c.fill();
    if(stroke){c.strokeStyle=stroke;c.lineWidth=w;c.stroke()}
  }
  function rect(x,y,w,h,r,color,stroke,l) {
    c.beginPath();c.roundRect(x,y,w,h,r);fill(color,stroke,l);
  }
  function dot(x,y,r,color,stroke) {
    c.beginPath();c.arc(x,y,r,0,Math.PI*2);fill(color,stroke);
  }
  function lineTo(x,y,a,b,color,w) {
    c.beginPath();c.moveTo(x,y);c.lineTo(a,b);c.strokeStyle=color;c.lineWidth=w;c.stroke();
  }
  function label(str,x,y,size,color=ink,align='left',width=700) {
    c.font='bold '+size+'px "Microsoft YaHei",sans-serif';c.textAlign=align;c.textBaseline='middle';
    c.fillStyle=color;c.fillText(str,x,y,width);
  }
  function leaves(x,y,angle) {
    c.save();c.translate(x,y);c.rotate(angle);
    for(const d of [-1,1]){
      c.save();c.scale(d,1);c.rotate(d*.15);
      c.beginPath();c.moveTo(0,0);c.quadraticCurveTo(8,-36,48,-31);c.quadraticCurveTo(40,3,0,0);
      fill(d===1?'#9bb968':'#77944c','#586738',2);
      lineTo(0,-1,29,-21,'#ced68c',2);c.restore();
    }
    c.restore();
  }
  c.fillStyle='#68422f';c.fillRect(0,0,768,464);
  const wood=c.createLinearGradient(0,0,60,464);
  ['#f3bd7d','#c18350','#ab6d41','#895134'].forEach((color,i)=>wood.addColorStop(i/3,color));
  rect(5,5,758,454,14,wood,ink,4);
  rect(12,13,744,437,11,wood,'#e5ac76',3);
  for(let j=0;j<4;j++)for(const y of [20+j*5,427+j*5]){
    c.beginPath();c.moveTo(35,y);c.bezierCurveTo(215,y+6,375,y-8,730,y+2);
    c.strokeStyle='#78412655';c.lineWidth=2;c.stroke();
  }
  const paper=c.createLinearGradient(85,40,365,445);
  paper.addColorStop(0,'#fffbec');paper.addColorStop(.65,'#fff6df');paper.addColorStop(1,'#f5e4c7');
  rect(38,30,692,404,23,'#804b32','#69452e',4);
  rect(43,35,682,391,18,paper,'#ebc992',4);
  for(const x of [24,744])for(const y of [26,438]){dot(x,y,10,'#d2984b',ink);dot(x-2,y-3,6,'#ffe098')}
  leaves(647,53,.17);leaves(668,425,-.43);
  label(title,80,102,51,ink,'left',226);
  rect(317,82,135,44,12,'#ebd9b9');label(status,385,105,26,'#785131','center',122);
  label(date,686,105,32,'#725040','right',210);
  // Moon or sun, with a cloud cap and a separate layer of rain.
  if(!unavailable){
  c.save();c.translate(temp?164:251,223);
  if(kind==='clear'||kind==='partly'){
    if(night){
      c.beginPath();c.moveTo(22,-55);c.bezierCurveTo(-64,-43,-24,62,47,23);c.bezierCurveTo(1,24,-7,-30,22,-55);
      fill(gold,'#855834',5);
      for(const [x,y,s] of [[52,-36,12],[76,-12,7],[-42,-45,6]]){
        c.beginPath();c.moveTo(x,y-s);c.lineTo(x+s*.55,y);c.lineTo(x,y+s);c.lineTo(x-s*.55,y);fill('#edaa33');
      }
    }else{
      for(let i=0;i<10;i++){c.rotate(Math.PI/5);lineTo(0,-50,0,-62,'#d2852c',6)}
      dot(0,0,37,gold,'#b8742e');
    }
  }
  if(kind!=='clear'){
    const drops = ['rain','snow','fog','thunder'].includes(kind);
    c.translate(kind==='partly'?-14:0,kind==='partly'?19:drops?-21:0);
    c.beginPath();c.moveTo(-51,30);c.bezierCurveTo(-97,21,-75,-27,-43,-18);
    c.bezierCurveTo(-29,-61,22,-50,28,-18);c.bezierCurveTo(72,-27,82,25,48,30);c.closePath();
    fill(drops?'#bccbe0':'#fffdf5','#65564c',5);
    if(kind==='rain')for(const x of [-38,0,38])lineTo(x,48,x-10,65,'#5385b3',9);
    if(kind==='snow')for(const x of [-38,0,38])for(const angle of [0,Math.PI/3,-Math.PI/3]){
      const dx=12*Math.sin(angle),dy=12*Math.cos(angle);
      lineTo(x-dx,55-dy,x+dx,55+dy,'#5385b3',4);
    }
    if(kind==='fog')for(const y of [45,60])lineTo(-49,y,49,y,'#8999ab',6);
    if(kind==='thunder'){
      c.beginPath();c.moveTo(2,29);c.lineTo(-18,58);c.lineTo(-2,58);c.lineTo(-9,79);
      c.lineTo(21,47);c.lineTo(5,47);c.lineTo(15,29);c.closePath();fill(gold,'#855834',3);
    }
  }
  c.restore();
  }
  if(temp){
    label(temp,408,219,125,'#513933','right',181);
    label('°C',410,236,47,'#785039');
    rect(510,174,161,93,19,blue);label(condition,590,222,48,'#fff8dc','center');
  }else if(unavailable) label('暂无天气',384,224,76,blue,'center',596);
  else label(condition,458,224,82,blue,'center');
  for(let x=80;x<698;x+=17)dot(x,308,3,'#c6a179');
  label(line,384,364,39,'#654739','center',596);
}

export function createWeatherBoard(world) {
  const board=new Group(), [x,y]=boardView.target, z=.74;
  board.position.set(x,y,z);board.rotation.z=-12*Math.PI/180;
  const w=1.35,h=w*464/768;
  const post=new Mesh(new BoxGeometry(.108,.115,z-GROUND),new MeshBasicMaterial({color:0x825033}));
  post.position.set(0,.08,(GROUND-z)/2);
  const boardBody=new Mesh(new BoxGeometry(w,h,.092),new MeshBasicMaterial({color:0x9c6442}));
  boardBody.rotation.x=1.13;
  const paper=document.createElement('canvas');paper.width=768;paper.height=464;
  const map=new CanvasTexture(paper);map.colorSpace=SRGBColorSpace;map.anisotropy=2;
  const face=new Mesh(new PlaneGeometry(w,h),new MeshBasicMaterial({map}));
  face.position.z=.047;boardBody.add(face);
  const foot=new Mesh(new BoxGeometry(.18,.17,.105),new MeshBasicMaterial({color:0x6a4435}));
  foot.position.set(0,.08,GROUND-z+.0525);
  board.add(post,foot,boardBody);world.add(board);
  board.visible=false;
  let key='';
  const option=document.getElementById('weather-option');
  return {face,board,update(life,timeZone,now,hour) {
    board.visible=!!life;
    option.disabled=!life;
    if(!life){key='';option.title='';return;}
    const data=content(life,timeZone,now,hour), next=JSON.stringify(data);
    if(key===next)return;
    key=next;
    paint(paper.getContext('2d'),data);
    map.needsUpdate=true;
    face.material.color.setScalar(data.night ? .83 : 1);
    option.title=[data.title,data.status,data.date,data.temp&&data.temp+'°C',data.condition,data.line].filter(Boolean).join(' · ');
  }};
}
