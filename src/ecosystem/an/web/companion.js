  // 形象资源只存本机，不向聊天或模型接口上传文件。
  var wardrobe=(function(){
    const byId=id=>document.getElementById(id)
    const dot=byId('dot'),pet=byId('pet'),sky=byId('sky'),portrait=byId('dot-img')
    const live=new Set()
    let viewer,active='',currentSlot='',mood='',timer,loading,kitReady,dbReady,rawAvatar=''
    let catalog={active:'',pets:[]},drafts=new Map(),unavailable=false
    const space=()=>sample?'preview':currentWorld()||'default'
    const uuid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2)
    async function kit(){
      if(!window.ShoreKit)throw Error('没有安装形象组件')
      return window.ShoreKit
    }
    async function db(){
      if(!dbReady)dbReady=new Promise((ok,no)=>{
        const req=indexedDB.open('shore-companions',1)
        req.onupgradeneeded=()=>req.result.createObjectStore('files')
        req.onsuccess=()=>ok(req.result)
        req.onerror=()=>no(Error('设备存储不可用'))
      })
      return dbReady
    }
    async function get(key){
      if(sample||unavailable)return drafts.get(key)
      const conn=await db()
      return new Promise((ok,no)=>{
        const req=conn.transaction('files').objectStore('files').get(space()+':'+key)
        req.onsuccess=()=>ok(req.result);req.onerror=()=>no(Error('无法读取形象'))
      })
    }
    async function save(next,add,drop){
      if(sample||unavailable){
        if(add)drafts.set(add.id,add.file)
        if(drop)drafts.delete(drop)
      }else{
        const conn=await db()
        await new Promise((ok,no)=>{
          const tx=conn.transaction('files','readwrite'),files=tx.objectStore('files'),prefix=space()+':'
          tx.oncomplete=ok;tx.onabort=()=>no(Error('形象未保存，请检查设备空间'))
          if(add)files.put(add.file,prefix+add.id)
          if(drop)files.delete(prefix+drop)
          files.put(next,prefix+'catalog')
        })
      }
      catalog=next
    }
    const find=id=>catalog.pets.find(x=>x.id===id)
    function bind(next,item){
      queueMicrotask(()=>tide?.apply());viewer?.dispose();viewer=next;active=item?.id||'';currentSlot=''
      pet.classList.toggle('wearing',!!next)
      sky.classList.toggle('custom-pet',!!next)
      pet.hidden=!next&&!hasPet;pet.classList.toggle('off',!next&&fishState==='off')
      if(next){
        next.node.className='companion-live'
        pet.append(next.node)
        if(petTimer){clearInterval(petTimer);petTimer=0}
        refresh()
      }else{
        setPortrait('avatar?state='+(fishState||'ok'))
        if(hasPet){playPet(petStateAction());startPetLoop()}
      }
    }
    function showAction(p,slot,map){
      const pick=map[slot]||map.idle||p.defaults.idle
      delete p.node.dataset.gesture
      p.node.dataset.gesture=!map[slot]||pick==='still'||(p.actions.length===1&&p.kind==='图片 / 动图')?slot:''
      p.play(pick)
      return pick
    }
    function refresh(){
      if(!viewer)return
      const item=find(active)
      if(!item)return
      const slot=mood||(live.size||fishState==='thinking'?'think':fishState==='off'?'sleep':mailState?.trip?'away':'idle')
      if(slot===currentSlot)return
      currentSlot=slot
      pet.dataset.action=slot
      setPortrait(viewer.avatar(showAction(viewer,slot,item.map)))
      pet.style.setProperty('--pet-size',item.size+'%')
      viewer.node.style.transform=item.flip?'scaleX(-1)':''
    }
    function react(slot){
      clearTimeout(timer);mood=slot;currentSlot='';refresh()
      timer=setTimeout(()=>{mood='';refresh()},slot==='reply'?3200:2600)
    }
    function pending(id,yes){
      if(yes)live.add(id);else live.delete(id)
      if(yes&&mood==='reply'){clearTimeout(timer);mood=''}
      if(!sample&&typeof setFish==='function'&&dot&&fishState!=='off')setFish(live.size?'thinking':'ok')
      refresh()
    }
    async function init(){
      rawAvatar=portrait.src
      if(sample)return
      try{catalog=(await get('catalog'))||catalog}catch{unavailable=true;return}
      const item=find(catalog.active)
      if(item)try{
        const next=await (await kit()).load(await get(item.id))
        bind(next,item)
      }catch{dot.title='形象载入失败，点击重新选择'}
    }
    async function portraitCanvas(){
      const src=new Image();src.src=sample?rawAvatar:'avatar?state=ok';await src.decode()
      const canvas=el('canvas');canvas.width=src.naturalWidth;canvas.height=src.naturalHeight
      const g=canvas.getContext('2d')
      g.beginPath()
      for(const [x,y] of [[0.295,0.142],[0.455,0.09699999999999999],[0.39799999999999996,0.057],[0.5,0.063],[0.563,0.114],[0.67,0.159],[0.75,0.273],[0.778,0.375],[0.841,0.466],[0.773,0.47700000000000004],[0.818,0.557],[0.852,0.642],[0.915,0.619],[0.8640000000000001,0.722],[0.795,0.733],[0.795,0.79],[0.71,0.852],[0.602,0.852],[0.58,0.898],[0.528,0.903],[0.5,0.875],[0.466,0.898],[0.42,0.898],[0.409,0.852],[0.278,0.852],[0.205,0.8009999999999999],[0.222,0.7559999999999999],[0.142,0.733],[0.11900000000000001,0.665],[0.17600000000000002,0.636],[0.182,0.54],[0.239,0.455],[0.14800000000000002,0.44299999999999995],[0.22699999999999998,0.364],[0.25,0.273],[0.307,0.188],[0.386,0.136],[0.313,0.14800000000000002]])g.lineTo(x*canvas.width,y*canvas.height)
      g.closePath();g.clip();g.drawImage(src,0,0)
      return canvas
    }
    async function portable(it){
      const K=await kit()
      if(it)return K.exportPack(await get(it.id),it.map,it.fps||12,it)
      const canvas=await portraitCanvas();const pic=await new Promise(r=>canvas.toBlob(r))
      return K.exportPack(new File([pic],'idle.png'),{idle:'idle'},12,{name:'原装小鱼'})
    }
    async function backup(settings){
      await loading
      const K=await kit(),pets=[],scene=await get('background')
      let total=scene?.size||0
      if(catalog.pets.length>100)throw Error('最多同时迁移 100 个形象')
      for(const item of catalog.pets){
        const bytes=await portable(item)
        total+=bytes.length
        if(total>67108864)throw Error('合计超过 64 MB，请单独导出形象')
        pets.push(bytes)
      }
      return K.suitcase(pets,{...settings,active:catalog.pets.findIndex(p=>p.id===catalog.active)},scene?{type:scene.type,bytes:new Uint8Array(await scene.arrayBuffer())}:null)
    }
    async function restore(file){
      await loading
      const K=await kit(),{files,settings,bg}=await K.unpack(file)
      if(!confirm('追加 '+files.length+' 个形象并恢复潮生偏好与背景？保留已有形象。自动付费、麦克风、通知与桌面权限不会随包打开。'))return
      const items=[],records=[]
      for(const f of files){
        const play=await K.load(f)
        items.push({id:uuid(),map:play.map,name:play.name||'伙伴',size:play.size,flip:play.flip,fps:play.fps})
        records.push([items.at(-1).id,f]);play.dispose()
      }
      const next={active:items[settings.active]?.id||'',pets:[...items,...catalog.pets]}
      records.push(['background',bg],['catalog',next])
      if(sample||unavailable)for(const [k,v] of records)drafts.set(k,v)
      else{
        const conn=await db()
        await new Promise((ok,no)=>{
          const tx=conn.transaction('files','readwrite')
          tx.oncomplete=ok;tx.onabort=()=>no(Error('本机存储不足'))
          for(const [k,v] of records)tx.objectStore('files').put(v,space()+':'+k)
        })
      }
      catalog=next;bind(null)
      if(next.active){const item=find(next.active);bind(await K.load(await get(item.id)),item)}
      return settings
    }
    async function clone(){
      await loading
      const it=find(active)
      const K=await kit()
      const p=await K.load(new File([await portable(it)],'scene.zip'))
      p.play(p.map.idle)
      if(p.flip)p.node.style.transform='scaleX(-1)'
      return p
    }
    async function background(file){
      await loading
      if(file===undefined)return get('background')
      await save(catalog,{id:'background',file})
    }
    function corner(){
      dot.setAttribute('aria-label','更换头像或形象');dot.role='button';dot.tabIndex=0;dot.title='更换头像或形象'
      dot.onclick=editAvatar
      dot.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();editAvatar()}}
      pet.addEventListener('click',e=>{if(viewer){e.stopImmediatePropagation();react('poke')}})
      pet.addEventListener('keydown',e=>{if(viewer&&['Enter',' '].includes(e.key)){e.stopImmediatePropagation();e.preventDefault();react('poke')}})
      byId('closet-menu').onclick=()=>{if(!sample)closeSheet();open()}
    }
    async function open(){
      if(byId('closet'))return
      const shell=el('div','closet'),card=el('section','cl-card'),bar=el('div','cl-bar'),main=el('div','cl-body')
      shell.id='closet';shell.role='dialog';shell.setAttribute('aria-modal','true');shell.setAttribute('aria-label','形象衣橱')
      const warn=el('div','cl-message');warn.role='status'
      let preview,serial=0,file,stageItem,chosen='idle',saving=false
      const hint=t=>el('small','cl-hint',t)
      const tell=t=>{warn.textContent=t||''}
      const quit=()=>{
        if(saving||byId('atelier'))return
        serial++;preview?.dispose();shell.remove();dot.focus({preventScroll:true})
      }
      const close=button('完成',quit,'cl-exit')
      bar.append(personLabel(el('b'),'{name}的衣橱'),close);card.append(bar,warn,main);shell.append(card);byId('app').append(shell)
      shell.onclick=e=>{if(e.target===shell)quit()}
      shell.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();quit()}}
      close.focus()
      const hero=el('div','cl-hero'),figure=el('div','cl-figure'),tag=el('span','cl-tag'),sea=el('img','cl-sea')
      sea.src=artSource('cape');sea.alt=''
      hero.append(sea,tag,figure)
      const choose=el('input');choose.type='file';choose.accept='image/png,image/gif,image/jpeg,image/webp,image/avif,image/apng,application/zip,.apng,.zip,.vrm,.glb';choose.hidden=true;choose.id='cl-file'
      const bring=button('＋ 导入形象',()=>choose.click(),'cl-add')
      const rail=el('div','cl-rail'),panel=el('div','cl-panel')
      main.append(hero,choose,rail,bring,hint('图片、动图、分层或动作 ZIP、GLB、VRM · 单包上限 64 MB'),panel)
      function editRig(K,item,rig){
        K.workshop({root:byId('app'),source:rig,name:item?.name,look:item,accept:f=>select('',f)})
      }
      const studio=el('div','cl-studio')
      const make=button('形象工坊',async()=>{
        if(saving)return
        try{const K=await kit();if(shell.isConnected)editRig(K)}catch(e){tell(e.message)}
      })
      const tryOn=button('试穿 · 月芽',async()=>{
        if(saving)return
        const ticket=++serial
        try{const f=await(await kit()).kittenFile();if(serial===ticket)select('',f)}catch(e){tell(e.message)}
      })
      studio.append(make,tryOn);main.insertBefore(studio,bring.nextSibling)
      if(!window.ShoreKit){make.disabled=true;tryOn.disabled=true;bring.disabled=true;main.append(hint('形象组件未安装，暂时使用原装形象。'))}
      if(tide)main.append(button('桌面伙伴 · 设置与试放',()=>{quit();tide.open('伙伴')},'cl-add cl-desk'))
      if(sample||unavailable)main.append(hint('当前仅供本页体验，刷新后恢复默认形象。'))
      else main.append(hint('只保存在本机当前世界。清除应用或浏览器数据前，记得导出形象包。'))
      const guide=el('details','cl-guide')
      guide.append(el('summary','','怎么准备自己的动作包？'),el('p','','把透明 PNG、WebP 等按动作分文件夹，每组按数字排序，也能用 idle_01、idle_02 这样的文件名。压成一个 ZIP 后导入。可用中文、英文或日文命名。例：待机、思考、说话、挥手、睡觉、旅行。默认每秒 12 帧。'),el('p','','3D 模型请内嵌贴图。GLB 读取自带动画，VRM 还能按标准骨骼补齐姿态。标准版 Live2D 需先导出透明帧。分享前请确认拥有分发权。'))
      main.append(guide)
      function railButtons(){
        rail.replaceChildren()
        const bobo=button('试穿 · 泡泡鲸',async()=>{
          if(saving)return
          const ticket=++serial
          try{
            const embedded='/* AN_WHALE */'
            const blob=embedded?Uint8Array.from(atob(embedded),c=>c.charCodeAt(0)):null
            if(serial===ticket)select('',new File([blob],'泡泡鲸.glb',{type:'model/gltf-binary'}))
          }catch{tell('示例形象未能载入')}
        })
        if(window.ShoreKit && '/* AN_WHALE */') rail.append(bobo)
        for(const it of [{id:'',name:'原装'},...catalog.pets]){
          const b=button((it.id===active?'✓ ':'')+it.name,()=>select(it.id))
          b.setAttribute('aria-pressed',String(it.id===(stageItem?.id||'')));rail.append(b)
        }
      }
      function attempt(task){
        return async()=>{
          if(saving)return
          saving=true;card.setAttribute('aria-busy','true');tell('')
          try{await task()}catch(e){tell(e.message||'操作失败，请重试')}
          finally{saving=false;card.removeAttribute('aria-busy')}
        }
      }
      async function select(id,imported){
        if(saving)return
        const v=++serial
        preview?.dispose();preview=null;file=null;stageItem=null;chosen='idle'
        panel.replaceChildren();figure.replaceChildren();tell('')
        if(!id&&!imported){
          const pic=el('img','cl-default');pic.alt='原装形象';pic.src=sample?rawAvatar:'avatar?state=ok'
          figure.append(pic);tag.textContent='原装 · 海景伙伴'
          panel.append(personLabel(el('h3'),'{name}的原装形象'),hint('点海景中的伙伴打招呼。也可以导入自己的形象，预览后再使用。'))
          if(tide&&!active)panel.append(button('放到桌面玩',attempt(async()=>tide.launch(await portable(null),tell)),'cl-primary'))
          if(active)panel.append(button('恢复原装',attempt(async()=>{
            await save({...catalog,active:''});bind(null);saving=false;quit()
          }),'cl-primary'))
          railButtons();return
        }
        tag.textContent='正在识别形象…'
        try{
          const existing=find(id),source=imported||await get(id),K=await kit()
          if(v!==serial)return
          const p=await K.load(source)
          if(v!==serial){p.dispose();return}
          preview=p;file=source
          stageItem=existing?{...existing,map:{...existing.map}}:{id:uuid(),map:{...p.map},name:p.name||source.name.replace(/\.[^.]+$/,'').slice(0,28)||'新伙伴',size:p.size,flip:p.flip}
          railButtons()
          const draft=stageItem
          figure.append(p.node)
          const name=el('input','cl-name');name.type='text';name.value=draft.name;name.maxLength=28;name.setAttribute('aria-label','形象名称')
          const actions=el('div','cl-actions'),row=el('div','cl-row')
          const select=el('select','cl-track');select.setAttribute('aria-label','当前状态对应的动作')
          const track=el('div','cl-trackline'),info=hint(''),matched=el('b')
          function fit(){
            p.node.style.transform=(draft.flip?'scaleX(-1) ':'')+'scale('+draft.size/78+')'
          }
          function draw(slot){
            chosen=slot
            tag.textContent=p.kind+'  /  '+K.slots[slot]
            for(const b of actions.children)b.setAttribute('aria-pressed',String(b.dataset.slot===slot))
            select.replaceChildren()
            if(slot!=='idle')select.append(new Option('跟随待机',''))
            for(const clip of p.actions)select.append(new Option(clip.title,clip.key))
            select.value=draft.map[slot]||''
            showAction(p,slot,draft.map)
            const count=Object.keys(K.slots).filter(k=>draft.map[k]).length
            matched.textContent='已匹配 '+count+' / 6'
            info.textContent=!draft.map[slot]?'沿用待机形象，搭配轻微动效。':slot==='idle'&&!p.defaults.think&&p.actions.length===1?'单一形象也有轻微动效，可点上方状态试播。':'点状态试播，可在下方重新指定。'
          }
          for(const [key,label] of Object.entries(K.slots)){
            const b=button(label,()=>draw(key));b.dataset.slot=key;actions.append(b)
          }
          select.onchange=()=>{draft.map[chosen]=select.value;draw(chosen)}
          const reset=button('自动匹配',()=>{draft.map={...p.defaults};draw(chosen)})
          row.append(matched,reset)
          track.append(select,button('试播',()=>draw(chosen)))
          const scaled=el('input');scaled.type='range';scaled.min=44;scaled.max=88;scaled.value=draft.size;scaled.setAttribute('aria-label','海景形象大小')
          scaled.oninput=()=>{draft.size=Number(scaled.value);fit()}
          const sizing=el('div','cl-trackline'),mirror=button('镜像',()=>{draft.flip=!draft.flip;fit();mirror.setAttribute('aria-pressed',String(draft.flip))})
          mirror.setAttribute('aria-pressed',String(draft.flip))
          sizing.append(hint('大小'),scaled,mirror)
          const apply=button('使用这个形象',attempt(async()=>{
            draft.name=name.value.trim()||'新伙伴'
            const next={active:draft.id,pets:[draft,...catalog.pets.filter(x=>x.id!==draft.id)]}
            await save(next,existing?null:{id:draft.id,file})
            p.node.style.transform=''
            bind(p,draft);preview=null;saving=false;quit()
          }),'cl-primary')
          const controls=el('div','cl-row')
          controls.append(button('导出形象包',attempt(async()=>{
            const out=await K.exportPack(file,draft.map,p.fps,{name:name.value.trim(),size:draft.size,flip:draft.flip})
            const f=new File([out],(name.value.replace(/[^\w\u4e00-\u9fff-]/g,'_')||'shore')+'.zip',{type:'application/zip'})
            if(!sample&&window.anNative?.petPart){
              const push=(op,payload='')=>{if(window.anNative.petPart(op,payload)!=='ok')throw Error('导出中断，请保持应用在前台并重试')}
              push('begin')
              for(let i=0;i<out.length;i+=49152){
                push('part',btoa(String.fromCharCode(...out.subarray(i,i+49152))))
                if(i%786432===0)await new Promise(r=>setTimeout(r,0))
              }
              push('finish')
            }
            else{
              const a=el('a');a.href=URL.createObjectURL(f);a.download=f.name;main.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
              tell('已请求下载 ZIP，导入后会保留动作设置。')
            }
          })))
          if(existing)controls.append(button('移除形象',attempt(async()=>{
            if(!confirm('从本机移除这个形象和动作设置？'))return
            await save({active:active===id?'':active,pets:catalog.pets.filter(x=>x.id!==id)},null,id)
            if(active===id)bind(null)
            saving=false;quit()
          })))
          const wear=button('放到桌面玩',attempt(async()=>{
            await tide.launch(await K.exportPack(file,draft.map,p.fps,draft),tell)
          }),'cl-primary')
          draft.fps=p.fps
          panel.append(name,row,actions,info,track,sizing,apply,wear,controls)
          if(p.rig)panel.insertBefore(button('编辑分层形象',()=>editRig(K,{...draft,name:name.value},p.rig),'cl-add'),row)
          if(p.node.tagName==='IMG'){
            const addon=el('input');addon.hidden=true;addon.type='file';addon.accept='application/zip,.zip,image/*'
            addon.onchange=async()=>{
              const f=addon.files[0];addon.value=''
              if(!f)return
              try{
                const next=await K.extend(file,draft.map,f)
                if(v===serial)select('',new File([await K.exportPack(next,draft.map,p.fps,{...draft,name:draft.name+' · 扩展'})],next.name))
              }catch(e){tell(e.message)}
            }
            panel.append(addon,button('追加图片动作包',()=>addon.click()),hint('使用不同的动作名，合并后另存一个形象。'))
          }
          draw('idle');fit()
        }catch(e){
          if(v!==serial)return
          preview?.dispose();preview=null;figure.replaceChildren();panel.replaceChildren();tag.textContent='没有替换当前形象'
          tell(e.message?.slice(0,125)||'资源格式不支持，请检查文件');railButtons()
        }
      }
      choose.onchange=()=>{const file=choose.files[0];choose.value='';if(file)select('',file)}
      await loading
      if(shell.isConnected&&!serial)select(active)
    }
    corner()
    return {wearing:()=>!!viewer,kit,portraitCanvas,open,refresh,pending,react,backup,restore,clone,background,pack:async()=>{await loading;return portable(find(active))},thinking:()=>live.size>0,init(){loading=init()}}
  })();
