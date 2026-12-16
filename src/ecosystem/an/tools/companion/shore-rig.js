import {zipSync,strToU8,strFromU8} from 'fflate'
import {moonKitten} from './moon-kitten.js'

const roles={body:'身体',head:'头部',face:'脸部装饰',eye:'眼睛 / 眼白',iris:'瞳孔',lid:'睫毛',brow:'眉毛',mouth:'嘴',hair:'头发',earL:'左耳',earR:'右耳',pawL:'左手',pawR:'右手',tail:'尾巴 / 飘带',pendant:'挂件',fixed:'固定背景'}
const states={idle:'待机',think:'思考',reply:'回应',poke:'互动',sleep:'休息',away:'出游'}
const visibility={all:'一直显示',neutral:'平时闭嘴',joy:'回应与互动',...states}
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v))
const num=(v,f,l,h)=>Number.isFinite(v)?clamp(v,l,h):f
const own=(obj,k)=>typeof k==='string'&&Object.prototype.hasOwnProperty.call(obj,k)
const point=(x,y)=>({x,y})
const rad=Math.PI/180
const marker='shore-rig.json'
const canvas=(w=640,h=w)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c}
const spec=(p,i)=>({
  name:String(p.name||'图层 '+(i+1)).slice(0,36),
  role:own(roles,p.role)?p.role:'body',when:own(visibility,p.when)?p.when:'all',
  px:num(p.px,320,0,640),py:num(p.py,320,0,640),
  x:num(p.x,0,-640,640),y:num(p.y,0,-640,640),
  scale:num(p.scale,1,.05,5),angle:num(p.angle,0,-180,180),alpha:num(p.alpha,1,0,1)
})
function infer(name){
  const left=/左|left|[_. -]l\b/i.test(name)
  for(const [exp,key] of [
    [/睫毛|eyelash|eyelid/i,'lid'],[/眉|brow/i,'brow'],[/瞳|眼珠|pupil|iris/i,'iris'],[/眼|eye/i,'eye'],
    [/嘴|口|mouth|lip/i,'mouth'],[/发|髪|hair|bang/i,'hair'],[/耳|ear/i,left?'earL':'earR'],
    [/爪|手|臂|arm|hand|paw/i,left?'pawL':'pawR'],[/尾|带|tail|ribbon/i,'tail'],[/挂件|铃|pendant/i,'pendant'],
    [/头|脸|顔|head|face/i,'head'],[/背景|base_bg|background/i,'fixed']
  ])if(exp.test(name))return key
  return 'body'
}
function sanitize(source){
  if(!source||typeof source!=='object')throw Error('缺少图层配置')
  return {strength:num(source.strength,1,0,1.8),gaze:source.gaze!==false,blink:source.blink!==false}
}
function isPicture(b){
  const header=String.fromCharCode(...b.subarray(0,12))
  return header.startsWith('\x89PNG\r\n\x1a\n')||/^RIFF....WEBP/s.test(header)||b[0]===255&&b[1]===216
}
async function sheet(bytes){
  if(!bytes?.length||bytes.length>8388608||!isPicture(bytes))throw Error('图层只支持单张 8 MB 以内的 PNG、WebP 或 JPG')
  const img=new Image(),url=URL.createObjectURL(new Blob([bytes]))
  try{
    img.src=url;await img.decode()
    const w=img.naturalWidth,h=img.naturalHeight
    if(!w||!h||w*h>16777216)throw Error('图层像素过大，请缩小后再试')
    const c=canvas(),s=640/Math.max(w,h),g=c.getContext('2d')
    g.drawImage(img,(640-w*s)/2,(640-h*s)/2,w*s,h*s)
    return trim(c)
  }finally{URL.revokeObjectURL(url)}
}
function area(c){
  if(c.crop)return c.crop
  const a=c.getContext('2d').getImageData(0,0,640,640).data
  let left=640,right=-1,top=640,bottom=-1
  for(let j=3;j<a.length;j+=4)if(a[j]>16){
    const i=j>>2,x=i%640,y=Math.floor(i/640)
    left=Math.min(x,left);top=Math.min(y,top);right=Math.max(x,right);bottom=Math.max(y,bottom)
  }
  if(right===-1)throw Error('图层完全透明，请更换图片')
  return {left,right,top,bottom,cx:(left+right)/2,cy:(top+bottom)/2}
}
// Store only painted pixels while rendering. ZIP layers retain the full common artboard.
export function trim(img){
  if(img.crop)return img
  const a=area(img),w=a.right-a.left+1,h=a.bottom-a.top+1
  const small=canvas(w,h)
  small.getContext('2d').drawImage(img,-a.left,-a.top)
  small.crop=a
  img.width=img.height=1
  return small
}
export function fullImage(img){
  if(!img.crop)return img
  const c=canvas()
  c.getContext('2d').drawImage(img,img.crop.left,img.crop.top)
  return c
}
function part(name,img){
  const role=infer(name),{cx,cy,top,bottom}=area(img)
  const px=cx,py=['hair','pendant','pawR','pawL'].includes(role)?top+(cy-top)*.35:role.startsWith('ear')||role==='head'?bottom:cy
  return {...spec({name,role,px:Math.round(px),py:Math.round(py)}),img}
}
export async function decodeRig(dict,path){
  if(dict[path].length>65536)throw Error('分层配置过大')
  const data=JSON.parse(strFromU8(dict[path]))
  const base=path.slice(0,-marker.length)
  if(data.version!==1||!Array.isArray(data.layers)||data.layers.length<1||data.layers.length>40)throw Error('需要版本 1 的分层包，最多 40 层')
  const layers=[]
  for(const [i,item] of data.layers.entries()){
    if(!/^layers\/[0-9]{1,2}\.png$/.test(item?.file))throw Error('分层包的图片路径不正确')
    layers.push({...spec(item,i),img:await sheet(dict[base+item.file])})
  }
  return {layers,...sanitize(data)}
}
export async function rigPack(rig,name,look={}){
  if(!rig.layers.length||rig.layers.length>40)throw Error('请准备 1 到 40 个图层')
  const files={},layers=[]
  let sum=0
  for(const [i,p] of rig.layers.entries()){
    const file='layers/'+i+'.png'
    const c=fullImage(p.img)
    const blob=await new Promise(ok=>c.toBlob(ok,'image/png'))
    if(c!==p.img)c.width=c.height=1
    if(!blob)throw Error('设备无法导出图层')
    sum+=blob.size
    if(sum>63*1024*1024)throw Error('形象过大，请减少图层')
    files[file]=new Uint8Array(await blob.arrayBuffer())
    layers.push({...spec(p,i),file})
  }
  files[marker]=strToU8(JSON.stringify({version:1,...sanitize(rig),layers},null,2))
  files['shore-pet.json']=strToU8(JSON.stringify({version:1,name:name.slice(0,28),flip:!!look.flip,size:look.size,actions:look.map}))
  return zipSync(files,{level:0})
}
export const kitten=(palette=0)=>({layers:moonKitten(palette,trim),strength:1,blink:true,gaze:true})
export async function kittenFile(){
  return new File([await rigPack(kitten(),'月芽')],'月芽.zip',{type:'application/zip'})
}
function spring(p,target,dt,k,d){
  p.v+=(k*(target-p.x)-d*p.v)*dt;p.x+=p.v*dt
}
const joint=()=>({x:0,v:0})
export function rigPlayer(rig){
  const node=canvas(),g=node.getContext('2d'),motion=matchMedia('(prefers-reduced-motion: reduce)')
  const headX=joint(),headY=joint(),tilt=joint(),sway=joint(),tail=joint(),arm=joint(),lift=joint(),ear=joint(),jaw={x:1,v:0}
  let gaze=point(0,0),seen=0,time=0,last=0,frame=0,state='idle',since=0,closed=false,paused=false,activeLayer=null
  const cache=new WeakMap()
  function aim(x,y){
    gaze=point(clamp(x,-1,1),clamp(y,-1,1));seen=time+1.6
  }
  function look(e){
    if(paused||document.hidden||!node.isConnected||!node.offsetWidth)return
    const b=node.getBoundingClientRect(),d=Math.max(80,b.width*.72)
    aim((e.clientX-b.left-b.width*.5)/d*(node.style.transform.includes('scaleX(-1)')?-1:1),(e.clientY-b.top-b.height*.45)/d)
  }
  function play(k){if(!own(states,k))return;state=k;since=time;if(k==='poke')ear.v=2}
  function draw(dt){
    time+=dt
    const age=time-since,rest=state==='sleep',poke=state==='poke',reply=state==='reply',think=state==='think',away=state==='away'
    const mul=paused?0:rig.strength*(motion.matches?.28:1)
    const breath=Math.sin(time*(rest?1.52:2.34))*mul
    const eyes=rig.gaze&&!rest
    const gx=!eyes?0:seen>time?gaze.x:think?.65:Math.sin(time*.95)*.34
    const gy=!eyes?0:seen>time?gaze.y:think?-.68:Math.cos(time*1.4)*.19
    const wave=Math.sin(age*9),beat=Math.sin(age*5.2)
    spring(headX,gx,dt,68,15);spring(headY,gy,dt,68,15)
    spring(tilt,(think?-.17:rest?.14:poke?.11*beat:away?.085*beat:reply?.05*Math.sin(age*5):.014*breath)+headX.x*.066,dt,68,12)
    spring(sway,-.62*tilt.x-tilt.v*.125+.065*Math.sin(time*2.5),dt,46,8)
    spring(tail,.19*Math.sin(time*(poke?6:2))+(away?.14:0)-lift.v*.002,dt,36,7.4)
    spring(ear,poke?.15*wave:think?.14:rest?.23:Math.exp(-10*(time%4.7))*.16,dt,85,9)
    spring(arm,poke?1.45+.27*wave:away?.32*beat:0,dt,89,11)
    spring(lift,rest?12:poke?-18*Math.abs(beat):away?9*beat:reply?5*Math.sin(age*6):0,dt,78,12)
    spring(jaw,reply?.76+.28*Math.sin(age*14):poke?.93:1,dt,155,19)
    const blink=time%4.82,blink2=time%9.64
    const shut=paused?0:rest?1:!rig.blink||motion.matches?0:Math.max(0,1-Math.abs(blink-2.18)/.135,1-Math.abs(blink2-2.52)/.1)
    const h=rig.layers.find(p=>p.role==='head'),neck=h?point(h.px+h.x,h.py+h.y):point(320,385)
    const anchor=(x,y,a,sx=1,sy=1)=>{g.translate(x,y);g.rotate(a);g.scale(sx,sy);g.translate(-x,-y)}
    g.clearRect(0,0,640,640)
    const lifted=p=>poke&&p.role==='pawR'||think&&p.role==='pawL'
    const ordered=!paused&&(poke||think)?[...rig.layers.filter(p=>!lifted(p)),...rig.layers.filter(lifted)]:rig.layers
    for(const p of ordered){
      if(p.alpha===0)continue
      if(!paused&&p.when!=='all'&&p.when!==state&&!(p.when==='neutral'&&!reply&&!poke)&&!(p.when==='joy'&&(reply||poke)))continue
      if(paused&&p!==activeLayer&&p.when!=='all'&&p.when!=='neutral')continue
      if(paused&&activeLayer?.when==='joy'&&p.when==='neutral')continue
      const r=p.role,x=p.px+p.x,y=p.py+p.y
      g.save()
      if(r!=='fixed'){
        g.translate(away?mul*8*Math.sin(time*2):0,lift.x*mul)
        anchor(320,555,away?mul*.03*beat:0,1-.006*breath,1+.014*breath)
      }
      if(['head','face','eye','iris','lid','brow','hair','earL','earR','mouth'].includes(r)){
        g.translate(headX.x*mul*5,(headY.x*4+(rest?8:0))*mul)
        anchor(neck.x,neck.y,tilt.x*mul)
      }
      if(['eye','iris','lid'].includes(r)){
        if(shut>.82){
          if(r==='eye'){
            if(!cache.has(p.img))cache.set(p.img,area(p.img))
            const a=cache.get(p.img),w=(a.right-a.left)*p.scale*.43
            g.lineWidth=clamp(w*.155,3,7);g.lineCap='round';g.strokeStyle='#293852'
            g.beginPath();g.moveTo(x-w,y-4);g.quadraticCurveTo(x,y+16,x+w,y-4);g.stroke()
          }
          g.restore();continue
        }
        anchor(x,y,0,1,1-.96*shut)
        if(r==='iris'){
          if(!cache.has(p.img))cache.set(p.img,area(p.img))
          const a=cache.get(p.img)
          g.translate(headX.x*Math.min(7,(a.right-a.left)*.1)*Number(!paused),headY.x*Math.min(5,(a.bottom-a.top)*.07)*Number(!paused))
          g.globalAlpha=1-shut
        }
        if(r==='lid')g.globalAlpha=1-shut
      }
      if(r==='brow')g.translate(0,(think?(x<320?5:-5):poke?-6:rest?6:0)*mul)
      if(r==='mouth')anchor(x,y,0,1,paused?1:jaw.x)
      const angle=({hair:sway.x,tail:tail.x,pendant:sway.x*1.6,earL:-ear.x,earR:ear.x,pawR:-arm.x,pawL:think?-1.2:away?-arm.x:.03*breath})[r]||0
      g.translate(x,y);g.rotate(angle*mul+p.angle*rad);g.scale(p.scale,p.scale)
      g.globalAlpha*=p.alpha;g.drawImage(p.img,(p.img.crop?.left||0)-p.px,(p.img.crop?.top||0)-p.py)
      g.restore()
    }
    if(activeLayer&&paused){
      const p=activeLayer,a=cache.get(p.img)||area(p.img);cache.set(p.img,a)
      g.save();g.translate(p.px+p.x,p.py+p.y);g.rotate(p.angle*rad)
      g.strokeStyle='#007e83';g.lineWidth=3;g.setLineDash([8,6])
      g.strokeRect((a.left-p.px)*p.scale,(a.top-p.py)*p.scale,(a.right-a.left)*p.scale,(a.bottom-a.top)*p.scale)
      g.setLineDash([]);g.beginPath();g.arc(0,0,10,0,Math.PI*2);g.fillStyle='#ff9755';g.fill();g.strokeStyle='white';g.stroke();g.restore()
    }
  }
  function tick(t){
    if(closed)return
    if(!paused&&!document.hidden&&node.offsetWidth&&t-last>=(window.shoreEco?104:32)){
      const dt=Math.min(.05,(t-last)/1000)
      draw(dt);last=t
    }
    frame=requestAnimationFrame(tick)
  }
  draw(0)
  const icon=canvas(160);icon.getContext('2d').drawImage(node,0,0,160,160)
  const avatar=icon.toDataURL()
  node.ownerDocument.addEventListener('pointermove',look,{passive:true})
  const owner=node.ownerDocument
  frame=requestAnimationFrame(tick)
  return {rig,node,play,aim,kind:'岸 · 分层 2D',avatar:()=>avatar,
    freeze(layer){activeLayer=layer;paused=!!layer;draw(0)},
    defaults:Object.fromEntries(Object.keys(states).map(k=>[k,k])),actions:Object.keys(states).map(key=>({key,title:states[key]})),
    dispose(){closed=true;cancelAnimationFrame(frame);owner.removeEventListener('pointermove',look);node.remove()}}
}


export {roles,states,visibility,part,sheet}
