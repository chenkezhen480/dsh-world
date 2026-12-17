  var tide=(()=>{
  const $=id=>document.getElementById(id), sky=$('sky'),root=$('app'),pet=$('pet')
  const defaults={weather:'晴空',art:'',auto:false,echo:false,quiet:false,follow:true,both:false,ink:'默认',font:14,cap:5,route:'',voice:'',vol:22,desk:118,tokenRate:0,awake:true,visitor:true,ambient:'静音',gift:'',notify:false,days:'',autoRead:false}
  let prefs={...defaults},key,artUrl='',currentMedia,oldFocus,modal,fx,audioCtx,master,trackUrl,albumTimer,mini,lastReply,voiceTimer,screenBox
  const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches
  const native=()=>!sample&&window.anNative?.tide
  const tell=(msg)=>{let toast=$('t-note');if(!toast){toast=el('div');toast.id='t-note';toast.role='status';root.append(toast)}toast.textContent=msg;clearTimeout(toast.timer);toast.timer=setTimeout(()=>toast.remove(),3800)}
  function save(){if(!sample)try{localStorage.setItem(key,JSON.stringify(prefs))}catch{tell('当前站点未能保存偏好')}}
  function set(k,v){prefs[k]=v;save()}
  function task(fn){return async e=>{const b=e?.currentTarget;if(b)b.disabled=true;try{await fn(e)}catch(err){tell(err.message||'这次没有完成，请重试')}finally{if(b)b.disabled=false}}}
  const btn=(label,fn,cls='')=>button(label,task(fn),'t-btn '+cls)
  const txt=text=>el('p','t-small',text)
  function row(label,...nodes){const r=el('label','t-row');r.append(el('span','',label),...nodes);return r}
  function flag(k,label,change){
    const box=el('input');box.type='checkbox';box.checked=prefs[k];box.onchange=()=>{if(change?.(box.checked)===false){box.checked=!box.checked;return}set(k,box.checked);apply()}
    return row(label,box)
  }
  function choice(k,label,list,change){
    const s=el('select')
    for(let item of list){const [v,t]=Array.isArray(item)?item:[item,item];s.append(new Option(t,v))}
    s.value=prefs[k];s.onchange=()=>{set(k,s.value);change?.();apply()}
    return row(label,s)
  }
  function range(k,label,min,max,change){
    const r=el('input');r.type='range';r.min=min;r.max=max;r.value=prefs[k]
    const n=el('small','',String(prefs[k]))
    r.oninput=()=>{n.textContent=r.value;set(k,+r.value);change?.();apply()}
    return row(label,r,n)
  }
  function file(label,types,fn){
    const picker=el('input');picker.type='file';picker.accept=types;picker.hidden=true
    picker.onchange=task(async()=>{const f=picker.files[0];picker.value='';if(f)await fn(f)})
    const wrap=el('span');wrap.append(picker,btn(label,()=>picker.click()));return wrap
  }
  async function chunks(bytes,op,payload=''){
    const push=(a,b='')=>{if(window.anNative.petPart(a,b)!=='ok')throw Error('传输中断，请保持前台并重试')}
    push('begin')
    for(let i=0;i<bytes.length;i+=49152){
      push('part',btoa(String.fromCharCode(...bytes.subarray(i,i+49152))))
      if(i%786432===0)await new Promise(r=>setTimeout(r,0))
    }
    push(op,payload)
  }
  async function output(blob,name,op){
    if(!sample&&window.anNative?.petPart&&native())return chunks(new Uint8Array(await blob.arrayBuffer()),op)
    const a=el('a');a.href=URL.createObjectURL(blob);a.download=name;root.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),40000)
  }
  async function launch(bytes,note=tell){
    if(native()){
      const status=window.anNative.tide('desk','allow')
      if(status==='permission')return note('允许显示在其他应用上层后，请回到这里再点一次。')
      if(status==='on')return note('桌面伙伴已在运行，请先收回再更换。')
      if(status!=='ready')return note('请返回岸的聊天页重试')
      await chunks(bytes,'desktop',prefs.desk+','+(prefs.quiet?1:0))
      note('请在系统弹窗中确认。长按伙伴可收回。')
    }else{
      await mock(bytes)
      if(note!==tell)note('正在页内试放。安卓潮生版可显示在其他应用上方。')
    }
  }
  async function mock(bytes,win){
    mini?.stop()
    const p=await wardrobe.kit().then(K=>K.load(new File([bytes],'pet.zip')))
    const box=el('div','t-mini'),x=btn('×',()=>stop())
    let timer,drag
    box.style.width=prefs.desk+'px'
    const stop=()=>{clearTimeout(timer);p.dispose();box.remove();if(win&&!win.closed)win.close();mini=null}
    mini={stop};box.append(p.node,x);p.play(p.map.idle)
    if(p.flip)p.node.style.transform='scaleX(-1)'
    if(win){
      win.document.body.style.cssText='margin:0;background:#103745;display:grid;place-items:center;height:100vh'
      box.style.cssText='width:95vmin;height:95vmin;position:relative'
      p.node.style.cssText+=';width:100%;height:100%;object-fit:contain'
      x.style.cssText='position:absolute;top:0;right:0'
      win.document.body.append(box);win.addEventListener('pagehide',()=>{if(mini?.stop===stop){win=null;stop()}},{once:true})
    }else root.append(box)
    box.onpointerdown=e=>{if(e.target!==x){box.setPointerCapture(e.pointerId);drag=[e.clientX,e.clientY,box.offsetLeft,box.offsetTop]}}
    box.onpointermove=e=>{if(!drag||win)return;box.style.left=Math.max(0,Math.min(innerWidth-box.clientWidth,drag[2]+e.clientX-drag[0]))+'px';box.style.top=Math.max(0,Math.min(innerHeight-box.clientHeight,drag[3]+e.clientY-drag[1]))+'px'}
    box.onpointerup=e=>{if(!drag)return;drag=null;clearTimeout(timer);p.play(p.map.poke||p.map.idle);bounce(p.node,'poke');timer=setTimeout(()=>p.play(p.map.idle),2300)}
  }
  function bounce(node,type){
    if(reduced()||!node?.animate)return
    const poses={shy:['-6deg','6%'],happy:['8deg','-12%'],startled:['-11deg','-10%'],sleep:['10deg','6%'],poke:['7deg','-8%'],pat:['-4deg','3%'],away:['-6deg','-4%']}
    const [rotate,y]=poses[type]||poses.poke
    node.animate([{rotate:'0deg',translate:'0 0'},{rotate,translate:'0 '+y},{rotate:'0deg',translate:'0 0'}],{duration:type==='sleep'?1900:750,iterations:2,easing:'ease-in-out'})
  }
  function actor(){return pet.classList.contains('wearing')?pet:$('sea-friend')||pet}
  function speakBubble(msg,action){
    $('t-whisper')?.remove()
    const b=btn(msg,()=>{b.remove();action?.()});b.id='t-whisper';sky.append(b);setTimeout(()=>b.remove(),5200)
  }
  function reply(text){
    const kind=/哈哈|开心|太好|喜欢|[♥❤😊]/.test(text)?'happy':/害羞|脸红|不好意思/.test(text)?'shy':/居然|竟然|天哪|[！？]{2}/.test(text)?'startled':/难过|委屈|想哭/.test(text)?'sleep':''
    lastReply=text
    screenBox?.receive?.(text)
    if(prefs.awake&&kind)bounce(actor(),kind)
    if(prefs.echo&&text)speakBubble(text.slice(0,24),()=>{const row=[...document.querySelectorAll('#log .bubble')].reverse().find(b=>b.textContent.includes(text.slice(0,14)));row?.scrollIntoView({block:'center'});row?.animate([{opacity:.2},{opacity:1}],600)})
    if(prefs.autoRead&&!document.hidden)try{read(text)}catch{}
  }
  function interact(){
    let start,timer,held
    sky.addEventListener('pointerdown',e=>{
      if(!e.target.closest('#pet,#sea-friend'))return
      held=false;start=[e.clientX,e.clientY]
      timer=setTimeout(()=>{held=true;wardrobe.react('sleep');bounce(actor(),'pat');speakBubble('♡  摸摸头',()=>open('伙伴'))},620)
    },true)
    sky.addEventListener('pointermove',e=>{if(start&&Math.hypot(e.clientX-start[0],e.clientY-start[1])>10)clearTimeout(timer)},true)
    for(const type of ['pointerup','pointercancel','lostpointercapture'])sky.addEventListener(type,()=>{start=null;clearTimeout(timer)},true)
    sky.addEventListener('click',e=>{if(!e.target.closest('#pet,#sea-friend'))return;if(held){held=false;e.stopImmediatePropagation();return}bounce(actor(),'poke')},true)
    setInterval(()=>{
      if(!prefs.awake||prefs.quiet||document.hidden||reduced()||modal||wardrobe.thinking()||mailState?.trip||!sky.offsetWidth||fishState==='off')return
      const slot=['think','sleep','away','poke'][Math.floor(Math.random()*4)]
      wardrobe.react(slot);bounce(actor(),slot)
      if(slot==='away')spark('butterfly')
    },37000)
  }
  function spark(type){
    if(prefs.quiet||reduced()||document.hidden)return
    const host=screenBox||sky
    const node=el('div','t-spark '+type,type==='butterfly'?'🦋':type==='bottle'?'🍾':type==='whale'?'🐋':'')
    host.append(node);setTimeout(()=>node.remove(),8000)
  }
  function weather(canvas){
    const g=canvas.getContext('2d')
    let frame=0,last=0,t=0,particles=[]
    const drops=Array.from({length:128},()=>[Math.random(),Math.random(),.4+Math.random()*.8])
    function burst(x,y){
      const tint=['#ffe5a8','#ffaaa5','#95fff5','#cdb4ff'][Math.floor(Math.random()*4)]
      for(let i=0;i<64;i++){const a=i*Math.PI/32,v=1+Math.random()*2;particles.push({x,y,a:Math.cos(a)*v,b:Math.sin(a)*v,ttl:60,color:tint})}
      particles=particles.slice(-360)
    }
    canvas.burst=burst
    function step(ms){
      if(!canvas.isConnected)return
      frame=requestAnimationFrame(step)
      if(document.hidden||!canvas.offsetWidth||ms-last<(prefs.quiet?150:38))return
      last=ms;t+=reduced()?0:.017
      const w=canvas.offsetWidth,h=canvas.offsetHeight
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
      g.clearRect(0,0,w,h)
      const mode=prefs.weather
      if(mode==='海雾'||mode==='极光'){
        for(let j=0;j<4;j++){
          g.beginPath()
          for(let x=0;x<w+5;x+=5)g.lineTo(x,h*(.36+.11*j+.11*Math.sin(t+x/100+j)))
          g.lineTo(w,0);g.lineTo(0,0);g.closePath()
          const wash=g.createLinearGradient(0,0,0,h*.76);wash.addColorStop(0,'#ffffff00');wash.addColorStop(1,mode==='海雾'?'#f8ffff50':['#a2fed642','#a1d8ff54','#8b9bff3b','#69fbbf44'][j]);g.fillStyle=wash;g.fill()
        }
      }else if(mode!=='晴空'){
        const snow=mode==='飘雪',heavy=mode==='暴雨'
        if(heavy){g.fillStyle='#14254047';g.fillRect(0,0,w,h)}
        g.fillStyle='#ffffffe0';g.strokeStyle='#daefffa8';g.lineWidth=.85
        for(let [a,b,v] of drops.slice(0,heavy?128:55)){
          const x=((a+t*v*.04+Math.sin(t+b*9)*.02)%1)*w,y=((b+t*v*(snow?.12:heavy?1.5:.86))%1)*h
          g.beginPath()
          if(snow){g.arc(x,y,v*2,0,Math.PI*2);g.fill()}else{g.moveTo(x,y);g.lineTo(x-3,y+(heavy?18:9)*v);g.stroke()}
        }
      }
      for(const p of particles){p.ttl--;p.x+=p.a;p.y+=p.b;p.b+=.05;g.globalAlpha=p.ttl/60;g.fillStyle=p.color;g.fillRect(p.x,p.y,2.6,2.6)}
      g.globalAlpha=1;particles=particles.filter(p=>p.ttl>0)
      if(!particles.length&&mode==='晴空'){cancelAnimationFrame(frame);frame=0}
    }
    canvas.wake=()=>{if(!frame)frame=requestAnimationFrame(step)}
    canvas.wake()
  }
  function stopSound(){if(audioCtx)audioCtx.close().catch(()=>{});audioCtx=master=null}
  async function sound(name){
    stopSound()
    if(name==='静音')return
    const ctx=audioCtx=new AudioContext()
    await ctx.resume()
    const vol=master=ctx.createGain();vol.gain.value=prefs.vol/100;vol.connect(ctx.destination)
    const hz=ctx.sampleRate
    const buf=ctx.createBuffer(1,hz*6,hz),out=buf.getChannelData(0)
    for(let i=0;i<out.length;i++){
      const t=i/hz,r=Math.random()*2-1
      out[i]=name==='风铃'?[659,988,1175,1318].reduce((x,f,k)=>x+.12*Math.sin(6.283185*f*t)*Math.exp(-4*((t+1.5*k)%6)),0):name==='篝火'?r*(.17+(Math.random()>.997?.82:0)):r*(name==='海浪'?.42-.32*Math.cos(t*1.047):.27)
    }
    const src=ctx.createBufferSource(),filter=ctx.createBiquadFilter();filter.frequency.value=name==='海浪'?700:name==='篝火'?1750:5100;src.buffer=buf;src.loop=true;src.connect(filter);filter.connect(vol);src.start()
  }
  function visited(){return [...new Set((mailState?.cards||[]).filter(c=>c.read).map(c=>c.art))]}
  function bgSource(){return prefs.art==='local'?artUrl:artBook[prefs.art]?artSource(prefs.art):''}
  async function paint(){
    const src=bgSource()
    $('t-background')?.remove()
    if(!src)return
    const vid=prefs.art==='local'&&currentMedia?.type.startsWith('video/')
    const node=el(vid?'video':'img')
    node.id='t-background';node.alt=''
    if(vid){node.playsInline=true;node.muted=true;node.loop=true;node.autoplay=!prefs.quiet}
    node.onerror=()=>{node.remove();tell('无法播放这个背景，请改用图片或 MP4')}
    node.src=src;$('sea-art').after(node)
  }
  async function sceneFile(f){
    if(artUrl)URL.revokeObjectURL(artUrl)
    currentMedia=f;artUrl=f?URL.createObjectURL(f):''
    await paint()
  }
  function apply(){
    window.shoreEco=prefs.quiet
    root.classList.toggle('t-eco',prefs.quiet)
    root.style.setProperty('--reading',prefs.font+'px')
    root.style.setProperty('--reading-ink',({'海松':'#148986','琥珀':'#b47c39','紫藤':'#9270b7'})[prefs.ink]||'var(--dim)')
    const bg=$('t-background')
    if(bg?.tagName==='VIDEO'){if(prefs.quiet||document.hidden)bg.pause();else bg.play().catch(()=>{})}
    document.querySelectorAll('.t-fx').forEach(c=>c.wake?.())
    $('t-pin')?.remove()
    if(prefs.gift){const pin=el('i','',prefs.gift);pin.id='t-pin';actor().append(pin)}
    if(master)master.gain.value=prefs.vol/100
  }
  function deskPanel(view){
    const status=native()?window.anNative.tide('desk','status'):'web'
    const hero=el('section','t-hero')
    const face=el('img');face.src=$('dot-img').src;face.classList.toggle('t-origin',!pet.classList.contains('wearing'))
    const line=el('div')
    line.append(el('small','',status==='on'?'正在桌面上':status==='web'?'在这里试试看':'随时可以收回'),el('strong','','带我去桌面玩'),el('span','','轻点打招呼 · 拖动换位置'))
    hero.style.backgroundImage='linear-gradient(90deg,#092d43e0,#08294128),url("'+artSource('cape')+'")'
    hero.append(line,face)
    const stop=()=>{if(native())window.anNative.tide('desk','stop');mini?.stop();tell('已收回');setTimeout(()=>{if(modal)open('伙伴')},300)}
    view.append(hero,range('desk','桌面大小',72,196),btn(status==='on'?'收回桌面伙伴':native()?'放到桌面玩':'在页面里试放',status==='on'?stop:async()=>launch(await wardrobe.pack()),'t-go'))
    if(window.documentPictureInPicture&&!native())view.append(btn('打开电脑置顶小窗',async()=>{
      const w=await window.documentPictureInPicture.requestWindow({width:230,height:230})
      try{await mock(await wardrobe.pack(),w)}catch(e){w.close();throw e}
    }))
    view.append(personLabel(btn('',()=>{close();wardrobe.open()}),'{name}的衣橱'),btn('收回伙伴',stop),txt(native()?'安卓会在其他应用上层显示伙伴。长按 0.85 秒或点运行通知收回。换装和调整大小后，收回再放出即可。':'安卓潮生版支持离开应用后继续玩。页内试放可点 × 收回。'),flag('awake','自主活动与心情动作'),flag('echo','回复时显示留言气泡'),flag('visitor','离开半小时后欢迎回来'),flag('quiet','省电 · 减少动效和帧率'),btn('预览重逢',()=>reunion(Date.now()-36e5,true)))
    const gifts=visited().slice(0,6)
    if(gifts.length)view.append(choice('gift','旅行徽饰',[['','不佩戴'],...gifts.map((k,i)=>[['✿','⚓','☀','✧','☾','❄'][i],artBook[k].place+' · '+(atlasById[k]?.gift||'旅行纪念')])]))
  }
  function coastPanel(view){
    const cover=el('div','t-reel'),copy=el('div')
    cover.style.backgroundImage='linear-gradient(0deg,#041f37bb,transparent),url("'+artSource(visited()[0]||'salt')+'")'
    copy.append(el('small','','岸 边 电 影 院'),el('strong','',visited().length?'让旅途重新放映':'和你，等一场日落'))
    cover.append(copy,btn('▶  放映',()=>cinema(true)));view.append(cover)
    view.append(btn('沉浸海景',()=>cinema(false),'t-go'),choice('weather','天气',['晴空','细雨','暴雨','飘雪','海雾','极光']),choice('art','聊天海景',[['','随时间变化的海岸'],...visited().map(k=>[k,artBook[k].name]),...(artUrl?[['local','我的背景']]:[])],paint),file('导入照片或视频','image/*,video/*',async f=>{
      if(f.size>41943040||!(/^(image\/(png|jpeg|gif|avif|webp)|video\/(mp4|webm))$/).test(f.type))throw Error('请选 40 MB 以内的图片、MP4 或 WebM')
      await wardrobe.background(f);set('art','local');await sceneFile(f);open('海景')
    }),btn('移除自选背景',async()=>{await wardrobe.background(null);set('art','');await sceneFile(null);open('海景')}),txt('拆开过的明信片可以用作聊天海景。天气是本机视觉效果，不会读取定位。'),choice('ambient','环境声',['静音','海浪','细雨','篝火','风铃'],()=>sound(prefs.ambient).catch(()=>tell('设备无法播放'))),range('vol','音量',0,100),btn('播放环境声',()=>sound(prefs.ambient)),btn('静音',()=>{stopSound();set('ambient','静音');open('海景')}),txt('环境声只在手动播放后响起，切到后台自动暂停。'))
  }
  function layer(name){
    const host=el('section','t-stage');host.setAttribute('aria-label',name);host.role='dialog';host.setAttribute('aria-modal','true')
    root.append(host);return host
  }
  function reunion(from,preview=false){
    if($('t-back')||screenBox||(!preview&&!prefs.visitor))return
    $('t-note')?.remove()
    const b=layer('等你回来');b.id='t-back'
    b.style.backgroundImage='linear-gradient(0deg,#071f39ef,transparent),url("'+artSource('salt')+'")'
    const face=el('img','t-greet');face.src=$('dot-img').src;face.classList.toggle('t-origin',!pet.classList.contains('wearing'))
    const copy=el('div','t-welcome'),info=el('p')
    const mins=Math.max(1,Math.floor((Date.now()-from)/60000))
    copy.append(el('small','',preview?'重逢预览':'离开了 '+(mins>=60?Math.floor(mins/60)+' 小时 ':'')+mins%60+' 分钟'),el('h1','','等你回来'),info,btn('回到聊天',()=>b.remove()))
    const update=()=>{
      const post=(mailState?.cards||[]).filter(c=>c.at>from).length
      const words=(history||[]).filter(m=>m.t==='her'&&new Date(m.at).getTime()>from).length
      info.textContent=[post?'有 '+post+' 张新明信片':'',words?'本机记录了 '+words+' 条回复':''].filter(Boolean).join(' · ')||'潮声还在。坐下来，歇一会儿吧。'
    }
    update();mailQueue?.then(update,()=>{})
    b.append(face,copy,btn('跳过',()=>b.remove(),'t-top'));setTimeout(()=>b.remove(),8000)
  }
  async function cinema(film){
    if(screenBox)return
    close()
    $('t-note')?.remove()
    const host=screenBox=layer(film?'岸边电影院':'沉浸海景')
    host.id='t-screen'
    const still=el('img','t-still'),fx=el('canvas','t-fx'),shade=el('div','t-shade'),foot=el('div','t-foot'),caption=el('div','t-caption'),who=el('small'),text=el('p'),buddy=el('div','t-buddy')
    let index=0,player,playing=false,music,sceneVideo
    const remove=()=>{
      clearInterval(albumTimer);screenBox=null;player?.dispose();music?.pause();if(trackUrl)URL.revokeObjectURL(trackUrl)
      sceneVideo?.pause();host.remove()
      if(document.fullscreenElement===host)document.exitFullscreen().catch(()=>{})
      try{screen.orientation?.unlock?.()}catch{}
    }
    const cards=(mailState?.cards||[]).filter(c=>c.read).slice(0,14)
    const pages=cards.map(c=>({art:c.art,title:artBook[c.art].place+' · '+mailDate(c.at),text:mailLine(c)}))
    const content=history||Array.from(document.querySelectorAll('#log .bubble')).map(n=>({t:n.closest('.row.me')?'me':'her',text:n.textContent}))
    for(const m of content.slice(-10))if(['her','me'].includes(m.t)&&m.text&&!m.text.startsWith('[['))pages.push({art:pages.length%2?'salt':'cape',title:m.t==='me'?'我':personName,text:m.text})
    if(!pages.length||!film||sample)pages.unshift({art:'salt',title:film?'序幕 · 岸边电影院':'海边 · 此刻',text:film?'一起等太阳慢慢落下去。':''})
    const show=n=>{
      index=(n+pages.length)%pages.length
      const page=pages[index]
      still.src=film?artSource(page.art):bgSource()||artSource(new Date().getHours()<6||new Date().getHours()>18?'bay':'salt')
      who.textContent=page.title;text.textContent=String(page.text).slice(0,180)
      if(!reduced()&&!prefs.quiet)still.animate([{scale:'1'},{scale:'1.05'}],{duration:9000,fill:'forwards'})
      if(player)player.play(player.map[index%2?'reply':'idle']||player.map.idle)
    }
    const play=btn('播放',()=>{playing=!playing;play.textContent=playing?'暂停':'播放';clearInterval(albumTimer);if(playing)albumTimer=setInterval(()=>show(index+1),8500)})
    if(film)foot.append(btn('上一幕',()=>show(index-1)),play,btn('下一幕',()=>show(index+1)))
    foot.append(btn('烟花',()=>{const blast=()=>{fx.burst(fx.width*(.18+.64*Math.random()),fx.height*(.17+.34*Math.random()));fx.wake()};blast();setTimeout(blast,410);setTimeout(blast,800)}),
      file('选音乐','audio/*',async f=>{
        if(!f.type.startsWith('audio/'))throw Error('请选择音乐文件')
        music?.pause();if(trackUrl)URL.revokeObjectURL(trackUrl)
        trackUrl=URL.createObjectURL(f);music=new Audio(trackUrl);music.loop=true;music.volume=prefs.vol/100;await music.play()
      }),btn('静音',()=>{music?.pause();stopSound()}),
      btn('横屏',async()=>{try{if(!document.fullscreenElement)await host.requestFullscreen();await screen.orientation.lock('landscape')}catch{tell('可旋转手机或开启系统自动旋转')}}),
      btn('聊天',()=>{
        if(playing)play.click()
        strip.hidden=!strip.hidden
        if(!strip.hidden)message.focus()
      }))
    const strip=el('div','t-talk'),message=el('input')
    message.placeholder=sample?'离线体验 · 仅本页可见':'发给当前世界…';message.maxLength=2000
    strip.hidden=true
    const sendHere=btn('发送',()=>{
      const value=message.value.trim()
      if(!value)return
      if(!sample&&(!deliver(value)))return tell('没有进入发件箱，请先检查聊天页')
      who.textContent=sample?'我 · 离线预览':'我 · 已进发件箱';text.textContent=value;message.value=''
    })
    strip.append(message,sendHere)
    message.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)sendHere.click()}
    host.receive=value=>{
      if(strip.hidden)return
      who.textContent=personName;text.textContent=value
      if(player)player.play(player.map.reply||player.map.idle)
    }
    const tools=btn('隐去界面',()=>host.classList.toggle('bare'),'t-hide')
    caption.append(who,text)
    host.append(still)
    if(!film&&prefs.art==='local'&&currentMedia?.type.startsWith('video/')){
      sceneVideo=el('video','t-still');sceneVideo.muted=sceneVideo.loop=sceneVideo.autoplay=sceneVideo.playsInline=true;sceneVideo.src=artUrl;host.append(sceneVideo)
    }
    host.append(shade,fx,buddy,caption,strip,foot,btn('退出',remove,'t-top'),tools)
    weather(fx);show(0)
    host.onclick=e=>{if(host.classList.contains('bare')&&e.target!==tools)host.classList.remove('bare')}
    host.onkeydown=e=>{if(e.key==='Escape')remove()}
    host.tabIndex=-1;host.focus()
    try{player=await wardrobe.clone();if(!host.isConnected){player.dispose();return}
      buddy.append(player.node);buddy.onclick=()=>{player.play(player.map.poke||player.map.idle);bounce(buddy,'poke')}
    }catch{const avatar=el('img');avatar.src=$('dot-img').src;buddy.append(avatar)}
  }
  function capture(card,photo){
    return btn('旅行合影与短片',async()=>{
      await photo.decode()
      const fallback=pet.classList.contains('wearing')||hasPet?null:await wardrobe.portraitCanvas()
      const host=layer('旅行合影'),out=el('canvas','t-shot'),bar=el('div','t-foot')
      out.width=1080;out.height=810
      const g=out.getContext('2d')
      let spot=[.72,.63],recorder,anim,started=performance.now(),drag=false
      const remove=()=>{cancelAnimationFrame(anim);if(recorder?.state==='recording'){recorder.stop()}host.remove()}
      function draw(time){
        if(!host.isConnected)return
        const t=(time-started)*.001
        g.fillStyle='#fff9ed';g.fillRect(0,0,1080,810);g.drawImage(photo,24,24,1032,688)
        const node=pet.querySelector('.companion-live')||fallback||$('pet-canvas')
        const w=node.naturalWidth||node.width||1,h=node.naturalHeight||node.height||1
        const k=260/Math.max(w,h)
        g.save();g.translate(spot[0]*1080,spot[1]*810+7*Math.sin(t*3));g.shadowColor='#10244655';g.shadowBlur=14
        if(node.style.transform.includes('scaleX(-1)'))g.scale(-1,1)
        try{g.drawImage(node,-w*k/2,-h*k/2,w*k,h*k)}catch{}
        g.restore()
        if(prefs.gift){g.font='44px serif';g.fillStyle='#ffdc80';g.fillText(prefs.gift,spot[0]*1080+43,spot[1]*810-68)}
        g.fillStyle='#103f4c';g.font='bold 38px system-ui';g.fillText(artBook[card.art].name,45,775,620)
        g.font='25px system-ui';g.fillText(mailDate(card.at)+'   /   岸',770,773)
        anim=requestAnimationFrame(draw)
      }
      function move(e){if(!drag)return;const r=out.getBoundingClientRect();spot=[Math.min(.86,Math.max(.14,(e.clientX-r.x)/r.width)),Math.min(.70,Math.max(.20,(e.clientY-r.y)/r.height))]}
      out.onpointerdown=e=>{drag=true;out.setPointerCapture(e.pointerId);move(e)};out.onpointermove=move;out.onlostpointercapture=()=>drag=false
      const save=btn('保存合影',async()=>{
        if(!sample&&window.anNative?.saveCard)window.anNative.saveCard(out.toDataURL().split(',')[1])
        else await output(await new Promise(r=>out.toBlob(r)),'岸-旅行合影.png','')
      })
      const video=btn('录制 5 秒',async()=>{
        if(!window.MediaRecorder||!out.captureStream||!MediaRecorder.isTypeSupported('video/webm'))throw Error('当前设备不支持 WebM 录制，请保存静态合影')
        const stream=out.captureStream(24),data=[]
        try{
          recorder=new MediaRecorder(stream,{mimeType:'video/webm',videoBitsPerSecond:3000000})
          recorder.ondataavailable=e=>{if(e.data.size)data.push(e.data)}
          video.textContent='录制中…';wardrobe.react('poke')
          await new Promise((ok,no)=>{recorder.onstop=ok;recorder.onerror=()=>no(Error('录制未完成'));recorder.start();setTimeout(()=>{if(recorder.state==='recording')recorder.stop()},5000)})
          if(!data.length)throw Error('设备未产生视频')
          if(host.isConnected)await output(new Blob(data,{type:'video/webm'}),'岸-旅行.webm','video')
        }finally{stream.getTracks().forEach(k=>k.stop());video.textContent='录制 5 秒'}
      })
      bar.append(save,video,btn('完成',remove))
      host.append(out,el('p','t-tip','在照片上拖动伙伴调整位置'),bar)
      draw(started)
    })
  }
  function read(t){
    const text=String(t||'').slice(0,3200)
    if(!text)return tell('还没有可朗读的消息')
    if(prefs.voice&&window.speechSynthesis){
      const speech=new SpeechSynthesisUtterance(text)
      speech.voice=speechSynthesis.getVoices().find(v=>v.voiceURI===prefs.voice)||null
      speech.lang=speech.voice?.lang||'zh-CN'
      speechSynthesis.cancel();speechSynthesis.speak(speech)
    }else if(!sample&&window.anNative?.speak)window.anNative.speak(text)
    else if(window.speechSynthesis){
      const speech=new SpeechSynthesisUtterance(text);speech.lang='zh-CN'
      speechSynthesis.cancel();speechSynthesis.speak(speech)
    }else tell('请先启用系统朗读引擎')
  }
  function dictate(hold=false){
    if(!confirm('语音将交给系统识别，服务可能联网。识别后只放入草稿，由你确认发送。'))return
    close()
    if(native()){
      window.anNative.tide(hold===true?'press':'voice','')
      clearInterval(voiceTimer)
      const start=Date.now()
      voiceTimer=setInterval(()=>{
        const result=window.anNative.tide('voiceRead','')
        if(result==='off'){if(Date.now()-start>120000)clearInterval(voiceTimer);return}
        if(result||Date.now()-start>120000)clearInterval(voiceTimer)
        if(result==='!no-engine')tell('请安装系统语音识别服务')
        else if(result&&result!=='!cancel')shoreDraft(result)
      },500)
      return
    }
    const Engine=window.SpeechRecognition||window.webkitSpeechRecognition
    if(!Engine)return tell('当前浏览器不支持语音输入，请试用系统输入法')
    const r=new Engine();r.lang='zh-CN';r.onresult=e=>shoreDraft(e.results[0][0].transcript);r.onerror=()=>tell('没有识别到语音，请检查权限和网络');r.start()
  }
  async function optionsPanel(view){
    const voices=window.speechSynthesis?.getVoices()||[]
    view.append(el('h3','','语音与朗读'),...(native()?[btn('按住说话',()=>dictate(true))]:[]),btn('语音转草稿',()=>dictate()),btn('朗读最近回复',()=>read(lastReply||[...document.querySelectorAll('#log .row:not(.me) .bubble')].at(-1)?.textContent)),choice('voice','系统音色',[['','默认引擎'],...voices.map(v=>[v.voiceURI,v.name])]),flag('autoRead','在聊天前台朗读新回复',on=>!on||confirm('朗读引擎可能联网，且旁人可能听见回复。开启吗？')),txt('使用设备已安装的语音服务。没有列出音色时，可在系统文字转语音设置中切换。安卓原生朗读另有确认。'))
    view.append(el('h3','','换机与备份'),btn('打包衣橱与偏好',async()=>output(new Blob([await wardrobe.backup({...prefs,auto:false,autoRead:false,route:'',days:'',voice:''})],{type:'application/zip'}),'岸-潮生设置.zip','backup')),file('导入设置包','.zip,application/zip',async f=>{
      const settings=await wardrobe.restore(f)
      if(!settings)return
      for(const k of ['font','vol','desk','weather','quiet','visitor','awake','art','ink','gift','follow','both','ambient']){
        if(typeof settings[k]!==typeof defaults[k])continue
        if(typeof settings[k]==='string'&&settings[k].length>35)continue
        prefs[k]=settings[k]
      }
      prefs.font=Math.min(23,Math.max(12,prefs.font));prefs.desk=Math.min(196,Math.max(72,prefs.desk));prefs.vol=Math.min(100,Math.max(0,prefs.vol))
      prefs.auto=prefs.autoRead=false;save();await sceneFile(await wardrobe.background());apply();open('伙伴');tell('已恢复，原有形象也保留了')
    }),txt('设置包不加密，包含全部衣橱素材和自选背景，单包上限 64 MB。聊天、密钥和 World 数据不在其中，头像请在换机后单独设置。'))
  }
  function close(){modal?.remove();modal=null;oldFocus?.focus?.({preventScroll:true})}
  function open(tab='伙伴'){
    $('t-note')?.remove()
    if(!modal){
      oldFocus=document.activeElement
      modal=el('div','t-overlay');modal.id='t-panel';modal.role='dialog';modal.setAttribute('aria-label','潮生');modal.setAttribute('aria-modal','true')
      root.append(modal);modal.onclick=e=>{if(e.target===modal)close()};modal.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();close()}}
    }
    const paper=el('section','t-paper'),title=el('div','t-title'),nav=el('nav','t-tabs'),view=el('div','t-body')
    title.append(el('strong','','潮 生'),btn('完成',close))
    for(const n of ['伙伴','海景','偏好']){const b=btn(n,()=>open(n));b.setAttribute('aria-pressed',String(tab===n));nav.append(b)}
    paper.append(title,nav,view);modal.replaceChildren(paper);title.lastChild.focus()
    if(tab==='伙伴')deskPanel(view)
    else if(tab==='海景')coastPanel(view)
    else optionsPanel(view).catch(e=>tell(e.message))
  }
  async function start(){
    key='tide-v1:'+(sample?'demo':currentWorld())
    if(!sample)try{Object.assign(prefs,JSON.parse(localStorage.getItem(key)||'{}'))}catch{}
    fx=el('canvas','t-fx');sky.append(fx);weather(fx)
    const entrance=btn('潮生',()=>open('海景'));entrance.id='t-entry';sky.append(entrance)
    $('voice-menu').onclick=()=>{if(!sample)closeSheet();dictate(!!native())}
    $('tide-menu').onclick=()=>{if(!sample)closeSheet();open()}
    interact();apply()
    const stamp=key+':left'
    function left(){if(!sample)try{localStorage.setItem(stamp,Date.now())}catch{}}
    function back(){
      if(sample)return
      try{const time=+localStorage.getItem(stamp);localStorage.removeItem(stamp);if(time&&Date.now()-time>=1800000)reunion(time)}catch{}
    }
    window.addEventListener('pagehide',left)
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden){left();audioCtx?.suspend();window.speechSynthesis?.cancel()}
      else{back();audioCtx?.resume()}
      apply()
    })
    setInterval(()=>{if(!prefs.quiet&&prefs.awake&&!screenBox&&sky.offsetWidth)spark(['whale','bottle','meteor'][Math.floor(Math.random()*3)])},74000)
    back();await sceneFile(await wardrobe.background().catch(()=>null));apply()
  }
  return {read,open,start,launch,reply,capture,apply,get opts(){return prefs}}
  })();
