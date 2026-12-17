import {studio} from './shore-studio.js'
export function workshop(args){return studio({...args,loadPack})}
import {decodeRig,rigPlayer} from './shore-rig.js'
export {kittenFile} from './shore-rig.js'
import {unzipSync,strFromU8,zipSync,strToU8} from 'fflate'
import * as T from 'three'
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js'
import {VRMLoaderPlugin,VRMUtils} from '@pixiv/three-vrm'

export const slots={idle:'待机',think:'思考',reply:'回应',poke:'互动',sleep:'休息',away:'出游'}
const names={
 idle:/idle|breath|default|neutral|normal|stand|relax|^ok$|待机|呼吸|普通|静止|通常|休闲|待機/i,
 think:/think|working|busy|ponder|consider|reason|focus|typing|思考|工作|困惑|書く|考え/i,
 reply:/reply|talk|speak|say|chat|mutter|happy|smil|cheer|celebrat|回应|说话|应答|开心|微笑|高兴|話す|喜び/i,
 poke:/touch|poke|wave|tap|react|greet|hello|jump|shy|dance|surpris|interact|挥手|招手|点头|害羞|跳|互动|摸|点击|挨拶|タッチ/i,
 sleep:/sleep|doze|night|^off$|nap|rest|yawn|zzz|睡|离线|休息|小憩|沉眠|眠/i,
 away:/walk|run|travel|move|fly|trip|journey|swim|goout|行走|散步|出游|飞行|跑|旅行|游泳|歩く/i
}
const imagePattern=/\.(png|apng|webp|jpg|jpeg|gif|avif)$/i
const modelPattern=/\.(glb|vrm)$/i
const clean=n=>n.split('/').at(-1).replace(/\.[^.]*$/,'')
function auto(labels){
  const match={}
  for(const label of labels){
    const key=label.replace(/[._\s-]*\d+$/,'')
    const slot=Object.keys(names).find(k=>names[k].test(key))
    if(slot&&!match[slot])match[slot]=label
  }
  match.idle||=labels[0]
  return match
}
function loadPack(data){
  let expanded=0,count=0,flags=false
  const dict=unzipSync(data,{filter:f=>{
    const path=f.name
    if(++count>4000)throw Error('包内文件太多')
    if(/(^|\/)(\.\.?|__MACOSX|\.[^/]+)(\/|$)|[\\:\x00]|^\//.test(path))return false
    if(/\.moc3?$|\.model3?\.json$/i.test(path))flags=true
    if(!/\.(?:moc3|(?:motion3|physics3|pose3|model3|exp3|userdata3)\.json)$/i.test(path)&&!imagePattern.test(path)&&!modelPattern.test(path)&&!/(^|\/)shore-(pet|rig)\.json$/i.test(path))return false
    expanded+=f.originalSize
    if(expanded>128*1024*1024||f.originalSize>64*1024*1024)throw Error('解压后的形象包过大')
    return true
  }})
  if(flags&&!window.ShoreCubism)throw Error('当前版本未装 Cubism Core。检测到 Live2D。请先用原软件导出透明动画，或按动作导出 PNG / WebP 序列后打包。')
  return dict
}
function urlPool(){
  const urls=new Map()
  return {get(data){
    if(!urls.has(data))urls.set(data,URL.createObjectURL(new Blob([data])))
    return urls.get(data)
  },clear(){for(const url of urls.values())URL.revokeObjectURL(url);urls.clear()}}
}
async function flat(dict,meta){
  const images=Object.keys(dict).filter(n=>imagePattern.test(n))
  const files=images.filter(n=>(images.length===1||!/(^|\/)(preview|cover|thumbnail|icon)\./i.test(n)))
    .sort(new Intl.Collator('zh-CN',{numeric:true}).compare)
  if(!files.length)throw Error('没有识别到图片或内嵌纹理的 GLB / VRM')
  const sets=new Map()
  for(const f of files){
    const stem=clean(f),parent=f.split('/').at(-2)
    const short=stem.replace(/(?:[._ -]*(?:frame|帧))?[._ -]*\d+$/i,'')
    const label=(!short||/^(?:frame|image|img|sprite|out|f|帧)$/i.test(short)?parent||short:short)||'默认'
    if(!sets.has(label))sets.set(label,[])
    sets.get(label).push(dict[f])
  }
  const labels=[...sets.keys()]
  if(labels.length>180)throw Error('未识别到分组。请把每个动作的编号帧放在同一子目录。')
  const pool=urlPool(),img=new Image()
  const actions=labels.map(key=>({key,title:key+(sets.get(key).length>1?' · '+sets.get(key).length+' 帧':'')}))
  const fps=Math.max(1,Math.min(40,Number(meta.fps)||12))
  let timer=0,current=[],generation=0,shown=0
  async function verify(data){
    const sig=String.fromCharCode(...data.subarray(0,12))
    if(!(/^(?:.PNG|GIF8|RIFF....WEBP|....ftyp(?:avif|avis|mif1|msf1))/s.test(sig)||data[0]===255&&data[1]===216))throw Error('无法识别图片')
    const pic=new Image()
    pic.src=pool.get(data)
    await pic.decode()
    if(!pic.naturalWidth||pic.naturalHeight*pic.naturalWidth>17000000)throw Error('图片尺寸太大')
  }
  try{
    for(const key of labels)await verify(sets.get(key)[0])
  }catch(e){pool.clear();throw Error('图片损坏、尺寸过大或设备无法解码')}
  function play(key){
    if(!sets.has(key))return
    const id=++generation
    clearInterval(timer)
    current=sets.get(key);shown=0;img.src=pool.get(current[0])
    if(current.length<2)return
    let pending=false,lastTick=0
    timer=setInterval(async()=>{
      if(document.hidden||!img.offsetWidth||pending||(window.shoreEco&&Date.now()-lastTick<120))return
      pending=true;lastTick=Date.now()
      const next=(shown+1)%current.length,frame=current[next]
      try{await verify(frame);if(id===generation)img.src=pool.get(frame)}
      catch{}finally{shown=next;pending=false}
    },1000/fps)
  }
  return {kind:files.length===1?'图片 / 动图':'动作图集',node:img,actions,defaults:auto(labels),play,fps,
    avatar:key=>pool.get(sets.get(key)?.[0]||dict[files[0]]),
    dispose(){++generation;clearInterval(timer);img.remove();pool.clear()}}
}

function inspectBinary(bytes){
  if(bytes.byteLength<20)throw Error('模型文件不完整')
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  if(view.getUint32(0,true)!==0x46546c67||view.getUint32(4,true)!==2||view.getUint32(8,true)!==bytes.length)throw Error('需要 GLB 2.0 二进制模型')
  const n=view.getUint32(12,true)
  if(n>16*1024*1024||n>bytes.length-20)throw Error('模型描述过大或已损坏')
  const json=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+n)))
  if([...(json.buffers||[]),...(json.images||[])].some(x=>x.uri&&!/^data:(?:image\/(?:png|jpeg|webp)|application\/octet-stream);base64,/i.test(x.uri)))throw Error('模型包含外部资源，请重新导出为内嵌纹理的 GLB')
  if((json.nodes?.length||0)>5000||(json.animations?.length||0)>180||(json.images?.length||0)>120||json.accessors?.some(x=>x.count>4000000))throw Error('模型对手机过于复杂')
  return json
}

async function threeD(bytes){
  const json=inspectBinary(bytes),manager=new T.LoadingManager()
  manager.setURLModifier(url=>{if(!/^(data:|blob:)/.test(url))throw Error('只接受内嵌模型资源');return url})
  const loader=new GLTFLoader(manager)
  loader.register(parser=>new VRMLoaderPlugin(parser))
  const model=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'')
  const object=model.scene,vrm=model.userData.vrm
  if(vrm)VRMUtils.rotateVRM0(vrm)
  const scene=new T.Scene(),mixer=new T.AnimationMixer(object)
  const size=new T.Box3().setFromObject(object)
  if(size.isEmpty()||!Number.isFinite(size.max.x))throw Error('没有可显示的几何模型')
  const center=size.getCenter(new T.Vector3()),d=size.getSize(new T.Vector3())
  const radius=Math.max(d.y,d.x,d.z,.001)*.62
  const camera=new T.OrthographicCamera(-radius,radius,radius,-radius,.001,radius*10)
  camera.position.copy(center);camera.position.z+=radius*4;camera.lookAt(center)
  const sun=new T.DirectionalLight(0xfff1de,2.3);sun.position.set(2,4,5)
  scene.add(object,new T.HemisphereLight(0xfffaff,0xffcfb5,2.1),sun)
  let renderer
  try{renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true})}
  catch{VRMUtils.deepDispose(object);throw Error('当前设备无法开启 WebGL 2，请更新 WebView 或换用图片形象')}
  renderer.setSize(384,384,false)
  const actions=model.animations.map((clip,i)=>({key:'clip'+i,title:clip.name||'动作 '+(i+1)}))
  const defaults={}
  for(const a of actions){
    const k=Object.keys(names).find(k=>names[k].test(a.title))
    if(k&&!defaults[k])defaults[k]=a.key
  }
  const humanoid=vrm?.humanoid,expression=vrm?.expressionManager
  const poses={idle:'自然站立',think:'侧头思考',reply:'微笑点头',poke:'挥手',sleep:'闭眼小憩',away:'四处看看'}
  if(humanoid)for(const [slot,label] of Object.entries(poses)){
    const key='rig-'+slot
    actions.push({key,title:'骨骼 · '+label})
    defaults[slot]||=key
  }
  const startQ=object.quaternion.clone()
  actions.push({key:'still',title:'原始姿态'})
  defaults.idle||='still'
  const bone=name=>humanoid?.getNormalizedBoneNode(name)
  const head=bone('head'),upper=bone('chest')||bone('spine'),l=bone('leftUpperArm'),r=bone('rightUpperArm'),fore=bone('rightLowerArm')
  let state='idle',stamp=0,raf=0,disposed=false,elapsed=0
  function natural(t){
    if(!humanoid||!state.startsWith('rig-'))return
    const kind=state.slice(4)
    if(l)l.rotation.z=-1.22
    if(r)r.rotation.z=kind==='poke'?.62:1.22
    if(fore)fore.rotation.z=kind==='poke'?-2.14+.18*Math.sin(t*8):0
    if(upper)upper.rotation.x=.02*Math.sin(t*2.5)
    if(head){
      head.rotation.set(kind==='sleep'?.25:kind==='reply'?.11*Math.sin(t*5):0,kind==='away'?.4*Math.sin(t*2):0,kind==='think'?.18:0)
    }
    expression?.setValue('blink',kind==='sleep'?1:Math.max(0,1-Math.abs(t%4-2)*15))
    expression?.setValue('happy',kind==='reply'||kind==='poke'?.6:0)
    expression?.setValue('aa',kind==='reply'?.22*(1+Math.sin(t*9)):0)
  }
  function draw(dt){
    elapsed+=dt
    mixer.update(dt)
    natural(elapsed)
    if(vrm&&state.startsWith('rig-'))vrm.update(dt)
    renderer.render(scene,camera)
  }
  function tick(now){
    if(disposed)return
    if(now-stamp>=(window.shoreEco?110:40)&&renderer.domElement.offsetWidth&&!document.hidden){
      draw(Math.min(.08,(now-stamp)/1000));stamp=now
    }
    raf=requestAnimationFrame(tick)
  }
  function play(key){
    mixer.stopAllAction()
    humanoid?.resetNormalizedPose()
    humanoid?.resetRawPose()
    expression?.resetValues()
    object.quaternion.copy(startQ);state=key;elapsed=0
    const clip=model.animations[Number(key.replace(/^clip/,''))]
    if(clip)mixer.clipAction(clip).reset().play()
    draw(0)
  }
  play(defaults.idle)
  const avatar=renderer.domElement.toDataURL('image/png')
  raf=requestAnimationFrame(tick)
  return {kind:vrm?'VRM '+(json.extensions?.VRM?'0.x':'1.0'):'GLB 3D',node:renderer.domElement,actions,defaults,play,avatar:()=>avatar,
    dispose(){disposed=true;cancelAnimationFrame(raf);mixer.stopAllAction();VRMUtils.deepDispose(object);renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove()}}
}
export async function load(file){
  if(!file||file.size>64*1024*1024||!file.size)throw Error('请选择 64 MB 以内的形象文件')
  const bytes=new Uint8Array(await file.arrayBuffer())
  let dict
  if(bytes[0]===80&&bytes[1]===75){
    try{dict=loadPack(bytes)}catch(e){throw Error(e.message?.includes('Live2D')?e.message:'ZIP 解析失败，请检查大小、压缩方式和文件内容')}
  }else if(bytes[0]===103&&bytes[1]===108&&bytes[2]===84&&bytes[3]===70)dict={'scene.glb':bytes}
  else if(imagePattern.test(file.name))dict={[file.name]:bytes}
  else throw Error('请选择图片、动作 ZIP、VRM 或 GLB 模型')
  const keys=Object.keys(dict)
  let meta={}
  const manifest=keys.find(k=>/(^|\/)shore-pet\.json$/i.test(k))
  if(manifest&&dict[manifest].length<16000)meta=JSON.parse(strFromU8(dict[manifest]))
  const models=keys.filter(k=>modelPattern.test(k))
  if(!meta||typeof meta!=='object')meta={}
  if(models.length>1)throw Error('一个形象包内请只放一个 3D 模型')
  const live=keys.some(k=>/\.model3\.json$/i.test(k))
  const rigs=keys.filter(k=>/(^|\/)shore-rig\.json$/i.test(k))
  if(rigs.length>1||rigs.length&&(live||models.length))throw Error('每个包只支持一个分层角色')
  const player=rigs.length?rigPlayer(await decodeRig(dict,rigs[0])):live?await window.ShoreCubism.load(dict,title=>Object.keys(names).find(k=>names[k].test(title))):models.length?await threeD(dict[models[0]]):await flat(dict,meta)
  player.map={...player.defaults}
  for(const k of Object.keys(slots)){
    const pick=meta.actions?.[k]
    if((k!=='idle'&&pick==='')||player.actions.some(a=>a.key===pick))player.map[k]=pick
  }
  player.name=typeof meta.name==='string'?meta.name.trim().slice(0,28):''
  player.size=Math.max(44,Math.min(88,Number(meta.size)||68))
  player.flip=meta.flip===true
  return player
}

export async function exportPack(file,actions,fps,{name,size,flip}={}){
  const bytes=new Uint8Array(await file.arrayBuffer())
  const files=bytes[0]===80&&bytes[1]===75?loadPack(bytes):{[file.name.split(/[\\/]/).pop()]:bytes}
  const hasModel=Object.keys(files).some(k=>modelPattern.test(k))
  const live=Object.keys(files).some(k=>k.endsWith('.model3.json'))
  for(const key of Object.keys(files)){
    if(/(^|\/)shore-rig\.json$/i.test(key))continue
    if(live?key.endsWith('shore-pet.json'):!(hasModel?modelPattern:imagePattern).test(key))delete files[key]
  }
  files['shore-pet.json']=strToU8(JSON.stringify({version:1,actions,fps,name,size,flip}))
  const out=zipSync(files,{level:1})
  if(out.length>64*1024*1024)throw Error('解包后超过 64 MB，请直接使用原文件')
  return out
}

// Use numeric paths on export. Each entry is a self-contained pet file, never executable code.
export function suitcase(pets,settings,scene){
  const entries={'tide.json':strToU8(JSON.stringify({format:1,count:pets.length,settings,scene:scene?.type}))}
  pets.forEach((p,i)=>entries[i+'.zip']=p)
  if(scene)entries['scene.bin']=scene.bytes
  const out=zipSync(entries,{level:0})
  if(out.length>67108864)throw Error('合计超过 64 MB，请分开导出形象或移除自选背景')
  return out
}
export async function unpack(file){
  if(file.size>67108864)throw Error('请使用 64 MB 以内的岸设置包')
  let total=0,n=0
  const dict=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:e=>{
    total+=e.originalSize
    if(++n>102||total>67108864)throw Error('设置包过大')
    return /^(?:tide\.json|scene\.bin|\d+\.zip)$/.test(e.name)
  }})
  const {count,settings,format,scene}=JSON.parse(strFromU8(dict['tide.json']))
  if(format!==1||!Number.isInteger(count)||count<0||count>100||!settings)throw Error('设置包不完整')
  const files=Array.from({length:count},(_,i)=>{
    if(!dict[i+'.zip'])throw Error('形象缺失')
    return new File([dict[i+'.zip']],i+'.zip')
  })
  const bg=dict['scene.bin']&&/^(?:video\/(?:mp4|webm)|image\/(?:jpeg|png|webp|gif|avif))$/.test(scene)?new Blob([dict['scene.bin']],{type:scene}):null
  return {files,settings,bg}
}
export async function extend(file,actions,addon){
  async function read(f){
    if(!f||f.size>67108864)throw Error('单包限 64 MB')
    const data=new Uint8Array(await f.arrayBuffer())
    const d=data[0]===80&&data[1]===75?loadPack(data):{[f.name]:data}
    if(Object.keys(d).some(k=>modelPattern.test(k)))throw Error('3D 模型请在制作工具中合并动画再导入。这里用于追加图片动作。')
    return Object.fromEntries(Object.entries(d).filter(([k])=>imagePattern.test(k)))
  }
  const a=await read(file),b=await read(addon)
  if(!Object.keys(b).length)throw Error('没有找到动作帧')
  const all={...a}
  for(const [k,v] of Object.entries(b))all['extra-'+Date.now()+'/'+k]=v
  const out=zipSync(all,{level:1})
  if(out.length>67108864)throw Error('合并后超过 64 MB')
  return new File([out],file.name.replace(/\.[^.]+$/,'')+' · 扩展.zip')
}
