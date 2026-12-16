// Only the ordinary chat message leaves this device. No World mailbox is needed.
function createJourneyStore(routes, storage, key, time = Date.now) {
  const randomInt = n => Math.floor(Math.random()*n)
  const randomUUID = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('')
  const places=Object.fromEntries(routes.map(r=>[r.id,r.place+'，'+r.alt]))
  const count=s=>Object.values(s.visits).reduce((n,c)=>n+c,0)
  function candidates(s){
    const open=routes.filter(r=>count(s)>=r.unlock).map(r=>r.id)
    const fresh=open.filter(key=>!s.visits[key])
    return fresh.length?fresh:open.filter(key=>key!==s.cards[0]?.art)
  }
  const luggage={camera:'一台胶片相机',music:'一台随身听',sketch:'一本速写本'}
  const pictures=Object.keys(places)
  const durations=[5,30,120,1440,4320]

  function tripInvitation(trip) {
    const surprise=trip.surprise
    const route=surprise?'这一次你自己挑一个地方，先别告诉我。候选有'+(trip.choices||pictures).map(k=>places[k]).join('；'):'去'+places[trip.art]
    return '我想请你出去玩一趟，'+route+'。给你带了'+luggage[trip.bag]+'，这趟玩'+trip.minutes+'分钟。'
      +(trip.together?'这次是双人票，想象我们一起旅行，给我写下一个共同的瞬间。':'')
      +(trip.visit>1&&!surprise?'这是第'+trip.visit+'次来，可以写这次的新发现。':'')
      +'可以根据心情和最近的聊天来写，别编造过去的对话。请你用平时和我说话的口吻，从旅途中给我写一张明信片，写一件与随身物品有关的小事和一句想对我说的话。'
      +(surprise?'请在第一行仅写出你选择的地点名（从候选中选一处），换行再写正文。':'只写正文。')
      +'正文约 40 到 70 个字，不需要标题、日期、图片或额外操作。岸会先替你收好，等你回来再寄给我。'
  }

  function empty(){return {format:2,serial:0,cards:[],visits:{},trip:null}}
  function decode(s){
    if(!s || !Array.isArray(s.cards)||!Number.isSafeInteger(s.serial)||s.serial<0 ||
       s.cards.some(c=>!pictures.includes(c?.art)||!Number.isSafeInteger(c.no)||!Number.isFinite(c.at)))throw Error('Mail state corrupt')
    if(s.format===2){
      if(!s.visits || s.trip && (!pictures.includes(s.trip.art)||!Object.hasOwn(luggage,s.trip.bag)
        ||typeof s.trip.id!=='string'|| !Number.isFinite(s.trip.back)||!Number.isFinite(s.trip.depart)
        ||s.trip.back<=s.trip.depart||!durations.includes(s.trip.minutes)))throw Error('Trip state corrupt')
      return s
    }
    // A 0.5 mailbox may already be past its old due date. Never run the old scheduler.
    if(s.format===undefined && [0,1,3,7].includes(s.period))return {...empty(),serial:s.serial,cards:s.cards}
    throw Error('Unrecognized mail state')
  }

  function compactLetter(value) {
    if(typeof value!=='string')return ''
    const text=value.replace(/\s+/gu,' ').trim()
    if(!text||/\[\[(?:img|file|表情|语音):/u.test(text))return ''
    const chars=Array.from(text)
    if(chars.length<=98)return text
    const head=chars.slice(0,96).join('')
    const end=Math.max(...['。','！','？'].map(x=>head.lastIndexOf(x)))
    return end>=36 ? head.slice(0,end+1) : head+'…'

  }
  function commit(id,state) {
    try { storage.setItem(id, JSON.stringify(state)) }
    catch { throw Error('本机存储不足，未保存行程') }
    return state
  }
  function load(id) {
    try {
      const raw=storage.getItem(id)
      return raw===null?empty():decode(JSON.parse(raw))
    } catch { throw Error('本机信箱无法读取，原记录已保留') }
  }
  function current(id){
    const s=load(id), t=s.trip
    if(!t||time()<t.back)return s
    const card={no:s.serial+1,at:t.back,art:t.art,read:false,star:false,trip:t,
      source:s.letter?'world':'shore',...(s.letter?{text:s.letter}:{})}
    const cards=[card,...s.cards].filter((c,i)=>i<180 || c.star)
    const state=commit(id,{format:2,serial:card.no,trip:null,cards,visits:{...s.visits,[t.art]:(s.visits[t.art]||0)+1}})

    return state
  }
  function get(id){
    const {letter,...view}=current(id)
    if(view.trip?.surprise)view.trip={...view.trip,art:'surprise',choices:view.trip.choices||candidates(view)}
    if(view.trip?.mid)view.trip={...view.trip,mid:view.trip.mid.filter(m=>m.at<=time())}
    return {...view,now:time()}
  }
  function edit(id,data,name='伙伴'){
    const s=current(id)
    if(data?.action==='detour'){
      const t=s.trip
      if(!t||t.id!==data.id||t.detour||!['season','night'].includes(data.route))return null
      const month=new Date(time()).getMonth()
      const side=data.route==='season'?'season'+((Math.floor((month+1)/3)+3)%4):'far3'
      const detour=side===t.art?'far0':side
      commit(id,{...s,trip:{...t,detour}})
      return get(id)
    }
    if(data?.action==='depart'){
      if(!Number.isSafeInteger(data.serial)||!durations.includes(data.minutes)||
         !(pictures.includes(data.art)||data.art==='surprise')||typeof data.bag!=='string'||
         !Object.hasOwn(luggage,data.bag)||typeof data.writer!=='boolean')return null
      // The serial guards retries even if a delayed request arrives *after* the original return.
      if(s.trip||data.serial!==s.serial)throw Object.assign(Error('行程已更新，请查看最新状态'),{conflict:true})
      if(data.together!==undefined&&typeof data.together!=='boolean')return null
      if(data.art!=='surprise'&&routes.find(r=>r.id===data.art).unlock>count(s))return null
      const pool=candidates(s)
      const choices=[]
      const ordinary=pool.filter(k=>!['atlas76','atlas77','atlas78'].includes(k))
      const candidatesNow=(ordinary.length&&randomInt(100)>0?ordinary:pool).slice()
      while(candidatesNow.length&&choices.length<8)choices.push(...candidatesNow.splice(randomInt(candidatesNow.length),1))
      const art=data.art==='surprise'?choices[0]:data.art
      const now=time()
      const trip={id:randomUUID(),art,visit:(s.visits[art]||0)+1,together:data.together===true,bag:data.bag,minutes:data.minutes,depart:now,
        back:now+data.minutes*60000,writer:data.writer,surprise:data.art==='surprise',name}
      if(trip.surprise){trip.choices=choices;trip.choices.sort()}
      if(trip.minutes>=1440){
        const options=routes.filter(r=>!r.unlock&&r.id!==art&&!choices.includes(r.id))
        const n=trip.minutes===1440?2:5
        trip.mid=Array.from({length:n},(_,i)=>({art:options.splice(randomInt(options.length),1)[0].id,at:now+Math.round((trip.back-now)*(i+1)/(n+1))}))
      }
      commit(id,{...s,trip})

      return get(id)
    }
    if(['read','star'].includes(data?.action)&&s.cards.some(c=>c.no===data.no)&&typeof data.value==='boolean'){
      commit(id,{...s,cards:s.cards.map(c=>c.no!==data.no?c:{...c,[data.action]:data.value})})
      return get(id)
    }
    return null
  }
  function seal(id,tripId,value){
    const s=current(id)
    if(!s.trip?.writer||s.trip.id!==tripId||s.letter||typeof value!=='string')return false
    let trip=s.trip
    if(trip.surprise){
      // Match a leading place only, never a destination mentioned later in the letter.
      const input=value.trim().replace(/^(?:[>#*\x60\s]*)(?:(?:地点|目的地|旅行地点|我选(?:择)?)\s*[：:]\s*)?[【「《（[\x60*#\s]*/u,'')
      const candidatesForLetter=new Set(trip.choices.filter(key=>!trip.mid?.some(m=>m.art===key)))
      const route=routes.filter(r=>candidatesForLetter.has(r.id)).sort((a,b)=>b.place.length-a.place.length)
        .find(r=>input.startsWith(r.place))
      if(!route)return false
      trip={...trip,art:route.id,visit:(s.visits[route.id]||0)+1}
      value=input.slice(route.place.length)
        .replace(/^[】」》）\]\x60*# \t]*/u,'')
        .replace(/^(?:\\n|[\s:：,，。|｜—–\-·])+/, '')
        .replace(/^正文\s*[：:]\s*/u,'')
    }
    const letter=compactLetter(value)
    if(!letter)return false
    commit(id,{...s,trip,letter})
    return true
  }

  return {
    view(){ return get(key) },
    change(action,name,send){
      const previous = current(key)
      const result=edit(key,action,name)
      if(!result) throw Error('行程已变化，请刷新重试')
      if(action.action==='depart' && result.trip.writer){
        const trip=load(key).trip
        let sent=false
        try { sent=send(tripInvitation(trip), '邀请'+name+'出游 · '+(trip.surprise?'秘密旅行':places[trip.art].split('，')[0]), trip.id) }
        finally { if(!sent) commit(key,previous) }
        if(!sent)throw Error('未能发送邀请，已取消出发，请检查发件箱')
      }
      return result
    },
    seal(tripId, text){return seal(key,tripId,text)}
  }
}
