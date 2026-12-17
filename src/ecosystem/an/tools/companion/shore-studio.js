import {roles,states,visibility,part,sheet,fullImage,kitten,rigPlayer,rigPack,decodeRig} from './shore-rig.js'
import {strFromU8} from 'fflate'

function node(tag,cls='',text=''){
  const el=document.createElement(tag);el.className=cls;el.textContent=text;return el
}
function button(text,fn,cls=''){
  const b=node('button',cls,text);b.type='button';b.onclick=fn;return b
}
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n))
const copy=r=>({...r,layers:r.layers.map(p=>({...p}))})
const cloneState=(r,selected,title)=>({rig:copy(r),selected,name:title.value})
const list=(o,value,fn,label)=>{
  const s=node('select');s.setAttribute('aria-label',label)
  for(const [key,title] of Object.entries(o))s.add(new Option(title,key))
  s.value=value;s.onchange=()=>fn(s.value);return s
}
export function studio({root,source,name,accept,loadPack,look,standalone=false}){
  if(document.getElementById('atelier'))return
  const modal=node('div'),sheetBox=node('section','at-sheet'),header=node('div','at-head'),stage=node('div','at-stage'),tray=node('div','at-tray'),nav=node('div','at-nav'),note=node('div','at-note')
  modal.id='atelier';modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');modal.setAttribute('aria-label','形象工坊')
  const title=node('input','at-name');title.maxLength=28;title.value=name||'月芽';title.setAttribute('aria-label','作品名')
  let rig=source?copy(source):kitten(),selected=source?0:rig.layers.length-1,mode='preview',pivot=false,busy=false,changed=false,slot='idle',drag,player,undo=[],redo=[]
  const save=button(standalone?'完成作品':'带回衣橱',()=>guard(async()=>{
    if(!rig.layers.length||!rig.layers.some(p=>p.alpha>0))throw Error('先加一层可见的图片吧')
    const display=title.value.trim()||'新伙伴'
    const zip=await rigPack(rig,display,look)
    const file=new File([zip],display.replace(/[\\/:*?"<>|]/g,'_')+'.zip',{type:'application/zip'})
    dispose();accept(file)
  }),'at-save')
  function dispose(){player?.dispose();modal.remove()}
  function close(){if(!busy&&(!changed||confirm('离开工坊并放弃尚未带回衣橱的修改？')))dispose()}
  const exit=button('返回',close)
  header.append(exit,node('strong','','形象工坊'),save)
  const corner=node('small','at-count'),tag=node('small','at-tag'),mount=node('div','at-figure')
  stage.append(mount,tag,corner)
  stage.addEventListener('click',()=>{if(mode==='preview'){slot='poke';player.play(slot);highlight()}})
  note.role='status'
  modal.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close()}}
  sheetBox.append(header,stage,notice(),nav,note,tray);modal.append(sheetBox);root.append(modal)
  function notice(){
    const line=node('div','at-tools')
    const before=button('撤销',()=>moveHistory(undo,redo)),after=button('重做',()=>moveHistory(redo,undo))
    line.append(title,before,after);return line
  }
  function update(){
    const [a,b]=modal.querySelectorAll('.at-tools button')
    a.disabled=!undo.length;b.disabled=!redo.length
    corner.textContent=rig.layers.length+' 层'
    tag.textContent=mode==='preview'?states[slot]+'  /  点击互动':pivot?'轻点设置关节':'拖动图层'
    player?.freeze(mode==='edit'?rig.layers[selected]:null)
    for(const b of nav.children)b.setAttribute('aria-pressed',String(b.dataset.mode===mode))
  }
  function snapshot(){
    changed=true;undo.push(cloneState(rig,selected,title))
    if(undo.length>15)undo.shift()
    // Do not retain a long chain of complete replacement canvases on mobile.
    const images=new Set()
    let pixels=0
    for(let i=undo.length-1;i>=0;i--){
      for(const {img} of undo[i].rig.layers)if(!images.has(img)){images.add(img);pixels+=img.width*img.height}
      if(pixels>18000000){undo.splice(0,i+1);break}
    }
    redo=[]
  }
  function moveHistory(from,to){
    if(!from.length||busy)return
    to.push(cloneState(rig,selected,title))
    const next=from.pop();title.value=next.name;rig=next.rig;selected=next.selected;rebuild()
  }
  function highlight(){
    for(const b of tray.querySelectorAll('[data-pose]'))b.setAttribute('aria-pressed',String(b.dataset.pose===slot))
    update()
  }
  async function guard(fn){
    if(busy)return
    busy=true;modal.setAttribute('aria-busy','true');note.textContent='正在处理…'
    try{await fn();note.textContent=''}catch(e){note.textContent=e.message||'没有读到图层，请换一张透明图片试试'}
    finally{busy=false;modal.removeAttribute('aria-busy')}
  }
  function rebuild(){
    player?.dispose();player=rigPlayer(rig);mount.replaceChildren(player.node)
    player.play(slot);render()
  }
  function switchTo(m){if(!busy){mode=m;pivot=false;note.textContent='';render()}}
  for(const [m,label] of [['preview','动作预览'],['edit','编辑图层']]){
    const b=button(label,()=>switchTo(m));b.dataset.mode=m;nav.append(b)
  }
  function dragAt(e){
    const r=mount.getBoundingClientRect()
    return [(e.clientX-r.x)*640/r.width,(e.clientY-r.y)*640/r.height]
  }
  mount.onpointerdown=e=>{
    if(mode!=='edit'||busy||drag||!rig.layers.length)return
    const p=rig.layers[selected],[x,y]=dragAt(e)
    mount.setPointerCapture(e.pointerId)
    if(pivot){
      snapshot()
      const a=-p.angle*Math.PI/180,dx=x-p.x-p.px,dy=y-p.y-p.py
      const nx=clamp(Math.round(p.px+(dx*Math.cos(a)-dy*Math.sin(a))/p.scale),0,640)
      const ny=clamp(Math.round(p.py+(dx*Math.sin(a)+dy*Math.cos(a))/p.scale),0,640)
      // Keep the artwork in place while relocating the rotation origin.
      const sx=nx-p.px,sy=ny-p.py
      p.x+=p.scale*(sx*Math.cos(a)+sy*Math.sin(a))-sx
      p.y+=p.scale*(-sx*Math.sin(a)+sy*Math.cos(a))-sy
      p.px=nx;p.py=ny;update()
    }else drag={id:e.pointerId,x,y,oldX:p.x,oldY:p.y,p}
  }
  mount.onpointermove=e=>{
    if(!drag||e.pointerId!==drag.id)return
    const [x,y]=dragAt(e)
    if(!drag.changed){snapshot();drag.changed=true}
    drag.p.x=clamp(Math.round(drag.oldX+x-drag.x),-640,640)
    drag.p.y=clamp(Math.round(drag.oldY+y-drag.y),-640,640)
    update()
  }
  mount.onlostpointercapture=()=>drag=null
  function slider(label,obj,k,min,max,step){
    const r=node('label','at-control'),v=node('input'),n=node('small')
    let ready=false
    v.type='range';v.min=min;v.max=max;v.step=step;v.value=obj[k];n.textContent=v.value
    v.setAttribute('aria-label',label)
    v.oninput=()=>{if(!ready){snapshot();ready=true}obj[k]=+v.value;n.textContent=v.value;update()}
    v.onchange=()=>ready=false
    r.append(node('span','',label),v,n);tray.append(r)
  }
  function picker(label,replace=false){
    const file=node('input');file.type='file';file.accept='image/png,image/webp,image/jpeg'+(replace?'':',.zip,application/zip');file.hidden=true
    file.onchange=()=>guard(async()=>{
      const input=file.files[0];file.value='';if(!input)return
      if(input.size>67108864)throw Error('请选择不超过 64 MB 的文件')
      const bytes=new Uint8Array(await input.arrayBuffer())
      if(replace){
        const img=await sheet(bytes);part('检查',img)
        snapshot();rig.layers[selected].img=img;render();return
      }
      let dict
      if(bytes[0]===80&&bytes[1]===75)dict=loadPack(bytes)
      else dict={[input.name]:bytes}
      const manifest=Object.keys(dict).find(k=>/(^|\/)shore-rig\.json$/i.test(k))
      if(manifest){
        const opened=await decodeRig(dict,manifest)
        const meta=Object.keys(dict).find(k=>/(^|\/)shore-pet\.json$/i.test(k))
        const name=meta&&dict[meta].length<16000?JSON.parse(strFromU8(dict[meta])).name:''
        if(!confirm('在工坊打开这份分层作品？当前画布可用撤销恢复。'))return
        snapshot();rig=opened;selected=0;if(typeof name==='string'&&name)title.value=name.slice(0,28)
        mode='edit';rebuild();return
      }
      const paths=Object.keys(dict).filter(k=>/\.(?:png|jpe?g|webp)$/i.test(k)).sort(new Intl.Collator('zh-CN',{numeric:true}).compare)
      if(!paths.length||paths.length>40)throw Error('请导入 1 到 40 张透明 PNG、WebP 或 JPG 图层')
      const replaceAll=paths.length>1&&rig.layers.length>0&&confirm('用这组图片替换全部图层？点取消会追加到现有图层。')
      if(!replaceAll&&rig.layers.length+paths.length>40)throw Error('最多 40 层，请先清空示例或移除部分图层')
      const incoming=[]
      for(const path of paths){
        const name=path.split('/').at(-1).replace(/\.[^.]+$/,'').slice(0,36)
        incoming.push(part(name,await sheet(dict[path])))
      }
      snapshot()
      if(replaceAll)rig.layers=[]
      rig.layers.push(...incoming);selected=rig.layers.length-1;mode='edit';render()
    })
    const wrap=node('span')
    wrap.append(file,button(label,()=>file.click()));return wrap
  }
  function render(){
    const pos=tray.dataset.mode===mode?tray.scrollTop:0;tray.dataset.mode=mode;tray.replaceChildren()
    if(mode==='preview'){
      const poses=node('div','at-poses')
      for(const [k,label] of Object.entries(states)){
        const b=button(label,()=>{slot=k;player.play(k);highlight()});b.dataset.pose=k;poses.append(b)
      }
      tray.append(poses)
      const options=node('div','at-options')
      for(const [k,label] of [['gaze','视线跟随'],['blink','自动眨眼']]){
        const wrap=node('label'),b=node('input');b.type='checkbox';b.checked=rig[k]
        b.onchange=()=>{snapshot();rig[k]=b.checked;update()}
        wrap.append(b,node('span','',label));options.append(wrap)
      }
      tray.append(options);slider('摆动幅度',rig,'strength',0,1.8,.05)
      const colors=node('div','at-colors')
      for(const [index,label] of ['青潮','晚樱','橘霞'].entries()){
        const b=button(label,()=>{
          if((changed||source)&&!confirm('切换为月芽的这套配色，替换现有图层？可撤销。'))return
          snapshot();rig=kitten(index);selected=rig.layers.length-1;title.value='月芽 · '+label;rebuild()
        })
        colors.append(b)
      }
      tray.append(node('strong','at-label','换一套月芽配色'),colors,node('p','at-help',standalone?'手指在画面上滑动，看看目光和发梢。点「完成作品」后可下载 ZIP，分享给使用岸的朋友。':'手指在画面上滑动，看看目光和发梢。带回衣橱后可以试穿、保存或导出 ZIP。'))
      highlight()
    }else{
      const controls=node('div','at-line')
      controls.append(picker('＋ 图层 / ZIP'),button('清空画布',()=>{
        if(!rig.layers.length||!confirm('清空画布开始新作品？可撤销。'))return
        snapshot();rig.layers=[];selected=0;title.value='我的伙伴';update();render()
      }))
      tray.append(controls)
      const p=rig.layers[selected]
      if(p){
        const index=node('div','at-index')
        const layers=node('select');layers.setAttribute('aria-label','当前图层')
        rig.layers.forEach((l,i)=>layers.add(new Option(String(i+1).padStart(2,'0')+'  '+l.name,i)))
        layers.value=String(selected)
        layers.onchange=()=>{selected=Number(layers.value);render()}
        const thumb=canvasOf(p.img)
        index.append(thumb,layers)
        const label=node('input','at-layer-name')
        label.value=p.name;label.maxLength=36;label.setAttribute('aria-label','图层名称')
        label.onchange=()=>{snapshot();p.name=label.value.trim().slice(0,36)||'自定义图层';render()}
        const role=list(roles,p.role,k=>{snapshot();p.role=k;update()},'部位')
        const when=list(visibility,p.when,k=>{snapshot();p.when=k;update()},'显示条件')
        const binding=node('div','at-line')
        binding.append(role,when);tray.append(index,binding)
        const line=node('div','at-line')
        const modeBtn=button(pivot?'关节定位中':'设置关节',()=>{pivot=!pivot;render()})
        modeBtn.setAttribute('aria-pressed',String(pivot))
        line.append(modeBtn,picker('换图',true),button('删除',()=>{snapshot();rig.layers.splice(selected,1);selected=Math.max(0,selected-1);render()}))
        tray.append(line)
        const order=node('div','at-line')
        for(const d of [-1,1]){
          const b=button(d===1?'向前一层':'向后一层',()=>{
            snapshot();rig.layers.splice(selected,1);selected+=d;rig.layers.splice(selected,0,p);render()
          })
          b.disabled=!rig.layers[selected+d];order.append(b)
        }
        tray.append(order,label)
        slider('缩放',p,'scale',.05,5,.05);slider('旋转',p,'angle',-180,180,1);slider('不透明度',p,'alpha',0,1,.01)
      }
      tray.append(node('p','at-help','用同尺寸的透明画布分别导出各个部位，按从后到前编号。文件名如 01_身体、02_头部、03_左眼、04_左瞳孔。橙点是关节。可拖动定位，选「设置关节」后点画面改变转轴。'))
      update()
    }
    tray.scrollTop=pos
  }
  function canvasOf(img){
    const thumb=node('canvas');thumb.width=thumb.height=80;thumb.getContext('2d').drawImage(fullImage(img),0,0,80,80);return thumb
  }
  title.oninput=()=>changed=true
  rebuild();exit.focus()
}
