  var journey = document.getElementById('journey');
  var tabs = document.getElementById('tabs');
  var footer = document.querySelector('footer');
  var journeyState = { tab:'chat', snapshot:null, day:'', nowDay:'', serial:0, status:'connecting', scroll:0 };
  function el(tag, cls, value) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value != null) node.textContent = value;
    return node;
  }
  function button(label, action, cls) {
    var b = el('button', cls, label);
    b.type = 'button'; b.addEventListener('click', action); return b;
  }
  function stamp(iso, format) {
    var date = iso == null ? new Date() : new Date(iso);
    if (!Number.isFinite(+date)) return '';
    var zone = journeyState.snapshot?.timeZone;
    try {
      var options = {timeZone:zone || undefined, hourCycle:'h23', year:'numeric', month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',weekday:'short'};
      var bits = {};
      new Intl.DateTimeFormat('zh-CN',options).formatToParts(date).forEach(p => { bits[p.type] = p.value; });
      if (format === 'date') return bits.month + '月' + bits.day + '日  ' + bits.weekday;
      if (format === 'time') return bits.hour + ':' + bits.minute;
      return [bits.year,bits.month,bits.day].join('-');
    } catch { return format === 'time' ? date.toISOString().slice(11,16) : date.toISOString().slice(0,10); }
  }
  function worldDay(iso) { return stamp(iso); }
  function worldTime(iso){return stamp(iso,'time')}
  function dayPhase(iso) {
    var h = Number(stamp(iso,'time').split(':')[0]);
    return h < 5 || h >= 20 ? 2 : h < 8 || h >= 16 ? 1 : 0;
  }

  // Original scalable seascape. Reused for the clock and for high-resolution local PNGs.
  function seascape(phase, id) {
    var colors = [
      ['#347da8','#72c4dc','#fff1cf','#56b6c9','#155575','#4a95a9','#235679','#103e59','#fff9cd'],
      ['#48518b','#ed8991','#ffdb9c','#e88c7a','#444378','#996784','#483e69','#202e55','#fff2bc'],
      ['#101d48','#315694','#87bbd3','#407da3','#0f224a','#365b89','#1e3966','#0a1b37','#fff5ce']
    ][phase];
    var [high,mid,low,foam,deep,far,rock,land,sun] = colors;
    var seed = 3801;
    function rnd(n) { seed = seed * 16807 % 2147483647; return Math.floor(seed/2147483647*n); }
    function ramp(name, a,b,c) {
      return '<linearGradient id="'+id+name+'" x2="0" y2="1"><stop stop-color="'+a+'"/><stop offset=".68" stop-color="'+b+'"/><stop offset="1" stop-color="'+c+'"/></linearGradient>';
    }
    function paint(name) { return 'url(#'+id+name+')'; }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="400" viewBox="0 0 960 400" preserveAspectRatio="xMidYMid slice">'+
      '<defs>'+ramp('sky',high,mid,low)+ramp('water',foam,deep,land)+
      '<linearGradient id="'+id+'fade"><stop stop-color="#071f44" stop-opacity=".78"/><stop offset=".56" stop-color="#15264d" stop-opacity="0"/></linearGradient>'+
      '<radialGradient id="'+id+'light"><stop stop-color="#ffdf90" stop-opacity=".8"/><stop offset="1" stop-color="#ffdc90" stop-opacity="0"/></radialGradient></defs>'+
      '<path fill="'+paint('sky')+'" d="M0 0h960v252H0z"/>';
    var cy = [117,188,109][phase];
    if (phase === 2) for(var i=0; i<104; i++) svg += '<circle fill="white" opacity=".'+(3+rnd(7))+'" cx="'+rnd(960)+'" cy="'+rnd(190)+'" r="'+(0.7+rnd(3)*0.55)+'"/>';
    svg += '<circle cx="542" cy="'+cy+'" r="166" fill="'+paint('light')+'"/><circle cx="542" cy="'+cy+'" r="42" fill="'+sun+'"/>';
    for(var j=0;j<14;j++) {
      var x=rnd(1080)-175, y=76+rnd(132), w=rnd(162)+22;
      svg += '<path fill="'+sun+'" opacity="'+(phase===2?.07:.28)+'" d="M'+x+' '+y+'l'+w+' -4 42 5 -55 2 -22 3 -65 -2z"/>';
    }
    svg += '<path d="M0 191L80 167 169 194 230 180 325 222 364 213 386 218 423 212 475 233 553 247 607 236 647 225 670 228 795 173 841 190 917 144 960 155V260H0Z" fill="'+far+'" opacity=".72"/>'+
      '<path d="M0 218L80 202 166 211 198 224 255 217 332 235 416 238 457 248H0Z" fill="'+rock+'"/>'+
      '<path d="M0 248H960V400H0Z" fill="'+paint('water')+'"/>';
    for (var k=0;k<200;k++){
      var shine=k<56, wy=rnd(157);
      var wx=shine?538+rnd(35+wy)-((35+wy)/2):rnd(960);
      svg+='<path fill="'+(shine?sun:'#bceaf6')+'" opacity="'+(shine?.3+rnd(6)/10:.06+rnd(23)/100)+'" d="M'+Math.round(wx)+' '+(248+wy)+'l'+(5+rnd(shine?43:67))+' -1 -8 '+(2+rnd(3))+'z"/>';
    }
    svg+='<path d="M960 144L925 151 883 181 849 183 811 210 723 214 689 237 659 241 617 273 594 277 637 284 771 278 856 299 960 296Z" fill="'+rock+'"/>'+
      '<path d="M681 246L728 214 826 198 889 189 960 145 960 400H704L761 368 752 340 798 318 810 285 851 275 799 240 766 266 711 268 742 239Z" fill="'+land+'"/>'+
      '<path d="M960 338L875 308 778 324 741 350 703 361 668 384 596 400H960Z" fill="'+land+'"/>'+
      '<g transform="translate(722 95)"><path d="M-13 35H13L24 127 -24 129Z" fill="#ffe9c1"/><path d="M0 35H13L24 127 6 126Z" fill="#bf9e96"/>'+
      '<path d="M-15 53H15L18 75H-18ZM-20 94H20L23 113H-22Z" fill="#d55244"/><path fill="'+land+'" d="M-22 29h44v7h-44zM-20 11L-3 0V-13H1V0L20 11ZM-14 11H14V30H-14Z"/>'+
      '<path fill="#fff2a7" d="M-11 14H10V27H-11Z"/><path d="M-53 100h31v26h-31z" fill="#f8d6a3"/><path d="M-61 102l20-17 22 17Z" fill="#ab4143"/>'+
      '<path d="M-5 127v-9h8v9M-47 122v-12h7v12M-6 87v-7h6v7M-4 50v-8h5v8" fill="'+land+'"/>'+
      '<circle cy="20" r="38" fill="'+paint('light')+'"/><path class="beam" d="M0 20L-329 -22 -326 53Z" fill="#fff5bb" opacity=".18"/></g>';
    for (var t=0;t<15;t++) {
      var tx = 790+rnd(190), ty = 220 - Math.round((tx-790)*0.39);
      svg+='<path d="M'+tx+' '+ty+'l9 -'+(20+rnd(34))+' 11 39Z" fill="'+land+'"/>';
    }
    svg+='<g class="sail" transform="translate(415 275)"><path d="M-35 0h64l-13 10h-42Z" fill="'+land+'"/><path d="M-3 -62L-3 -5 -31 -5Z" fill="#fff2d8"/><path d="M1 -47L24 -6 1 -6Z" fill="#ff8e64"/><path d="M-1 -64L19 -62 -1 -56Z" fill="#ff633f"/></g>';
    for (var q of [[380,124,1],[424,105,.65],[456,143,.54]]) svg+='<path transform="translate('+q[0]+' '+q[1]+') scale('+q[2]+')" fill="'+land+'" d="M-22 -7Q-7 -6 0 1Q5 -7 21 -11 5 -2 0 7 -8 -3 -22 -7"/>';
    return svg+'<path fill="'+paint('fade')+'" d="M0 0H960V400H0Z"/></svg>';
  }
  function planView(snap) {
    var today = snap && worldDay(snap.now);
    var plan = snap?.life?.dayPlan;
    var rows = plan?.day === today && Array.isArray(plan.items) ? plan.items.filter(x=>x && x.at && worldDay(x.at)===today) : null;
    var alarm = snap?.life?.alarm;
    var next = snap?.running && alarm?.at && Number.isFinite(Date.parse(alarm.at)) ? alarm : null;
    var collision = next && rows?.find(x=>Math.floor(Date.parse(x.at)/60000)===Math.floor(Date.parse(next.at)/60000));
    var label = next ? (worldDay(next.at)===today ? '' : worldDay(next.at).slice(5)+' ') + worldTime(next.at) : '';
    var note = collision?.status === 'overridden' ? collision.effectiveNote || next.note : next?.note;
    if (next && !note) note = next.source === 'fallback' ? '晨间唤醒' : '下一次提醒';
    return { rows, next, label, note, collision };
  }
  function planSection(snap, compact) {
    var {rows,next,label,note,collision} = planView(snap);
    var panel = el('section', compact ? 'plan compact' : 'journey-card plan');
    var head = el('div','plan-head');
    head.append(el('h2','', '今日安排'));
    if(compact) head.append(button('详情  ›', openToday));
    else if (snap?.schedule?.wake && snap.schedule.review) head.append(el('small','',snap.schedule.wake+' 起床 · '+snap.schedule.review+' 回顾'));
    panel.append(head);
    if (!snap) {
      panel.append(el('p','quiet', journeyState.status==='offline'?'没有读到 World 的安排':'正在读取安排…'));
      return panel;
    }
    if(!snap.running) panel.append(el('p','quiet','生活线已暂停'));
    if(next && !collision) {
      var extra=el('div','next-alarm');
      extra.append(el('b','',label),el('span','',note),el('small','',next.source === 'fallback'?'晨间':'下次唤醒'));
      panel.append(extra);
    }
    if (!rows?.length) panel.append(el('p','quiet',rows?'今天留白，没有预定安排。':'今天还没读到日程。'));
    var labels={pending:'待唤醒',delivered:'已唤醒',overridden:'临时优先',skipped:'不再唤醒'};
    (rows || []).forEach(function(row){
      var line = el('div','plan-row');
      line.dataset.state = row.status || '';
      var name = el('div');
      name.append(el('span','',row.status==='overridden' ? row.effectiveNote || row.note : row.note));
      if (row.status==='overridden') name.append(el('small','', '原定 · '+row.note));
      if (row.status==='skipped' && !compact) name.append(el('small','', row.label || '当前作息下不再唤醒'));
      line.append(el('time','',worldTime(row.at)),name,el('em','',labels[row.status] || row.label || '未标记'));
      if (row === collision) line.classList.add('current');
      panel.append(line);
    });
    return panel;
  }
  function drawClock() {
    var snap=journeyState.snapshot;
    var iso = new Date(Date.now() + (journeyState.offset || 0));
    var art=document.getElementById('sea-art'), phase=dayPhase(iso);
    if (art.dataset.phase !== String(phase)) {
      art.innerHTML=seascape(phase,'coast');
      art.dataset.phase=phase;
    }
    document.getElementById('sea-date').textContent = stamp(iso,'date')+(snap ? '' : ' · 本机');
    document.getElementById('sea-time').textContent = stamp(iso,'time');
    var view=planView(snap);
    document.getElementById('sea-next').textContent = view.next ? view.label+'  '+view.note : snap ? (snap.running?'看看今天  ›':'生活线已暂停') : journeyState.status==='offline'?'未连上世界  ›':'正在连接…';
    var rail=document.getElementById('rail-plan');
    rail.replaceChildren(planSection(snap,true));
    var current = journey.querySelector('.plan');
    if(current) current.replaceWith(planSection(snap,false));
  }
  function navigate(name) {
    if(name==='more') return openSheet('menu');
    if (!name) name='chat';

    if(journeyState.tab==='chat') journeyState.scroll=log.scrollTop;
    journeyState.tab=name; journeyState.serial++;
    var chat=name==='chat';
    document.getElementById('app').dataset.tab=name;
    log.hidden=footer.hidden=!chat; journey.hidden=chat;
    tabs.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-current',b.dataset.tab===name?'page':'false'));
    journey.replaceChildren(); journey.scrollTop=0;
    if (chat) {
      var unread=document.getElementById('unread');
      log.scrollTop=unread.hidden ? journeyState.scroll : log.scrollHeight;
      unread.hidden=true;
      chatTools.updateJump();
    }
    if (name==='day') renderToday();
    if (name==='memory') renderMemory();
  }
  function harborAvatar(src) {
    // The source archive contains three stills. Use the same space as the optional pet frames.
    var friend=button('',function(){
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches && friend.animate)
        friend.animate([{transform:'translateY(0)'},{transform:'translateY(-9px) rotate(7deg)'},{transform:'translateY(0)'}],{duration:450});
    });
    var img=el('img');img.alt='';img.src=src;
    friend.id='sea-friend';friend.setAttribute('aria-label','跟'+personName+'打招呼');
    friend.append(img);document.getElementById('sky').append(friend);
  }

  function openToday(){navigate('day')}
  function shoreDraft(value){
    navigate('chat')
    input.value+=(input.value?'\n':'')+value
    autosize()
    input.focus()
  }
  function closeSheet(){sheet.classList.remove('open')}
  function updateCoast(snapshot){
    journeyState.snapshot=snapshot
    journeyState.offset=Date.parse(snapshot?.now)-Date.now()||0
    journeyState.status=snapshot?'online':'offline'
    drawClock()
  }
  function renderToday(){
    journey.append(planSection(journeyState.snapshot,false))
    const links=el('section','journey-card shore-links')
    links.append(button('今天的日记',()=>openSheet('diary')),button('作息与习惯',()=>openSheet('habits')),
      button('信笺和约定',()=>openSheet('journal')),button('刷新安排',()=>phoneStatus.update()))
    journey.append(links)
  }
  function renderMemory(){
    const panel=el('section','journey-card shore-links')
    panel.append(el('h2','','拾光'),button('消息收藏',chatTools.openStars),button('岸边手账',()=>openSheet('journal')),
      button('出游信箱',()=>openMail()), button('翻看相册',()=>openSheet('album')),
      personLabel(button('',()=>openSheet('know')),'{name}的认识'),button('聊天记录',()=>openSheet('history')),
      button('岸边电影院',()=>tide.open('海景')))
    journey.append(panel)
  }
  function mountCoast(){
    tabs.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>navigate(b.dataset.tab))
    document.getElementById('clock-face').onclick=openToday
    if(!hasPet){petBox.hidden=true;harborAvatar('avatar?state=ok')}
    petBox.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();petBox.click()}}
    setInterval(()=>{if(!document.hidden)drawClock()},30000)

    var root=document.documentElement, vv=window.visualViewport;
    var base=0, width=0;
    function fit() {
      if(vv && vv.scale>1.03) return;
      var h=Math.floor(vv?.height || innerHeight);
      if (Math.abs(width-innerWidth)>40) { width=innerWidth; base=0; }
      base=Math.max(base,h,innerHeight);
      var focus=document.activeElement?.matches('textarea,input,[contenteditable="true"]');
      var keyboard=focus && (base-h>90 || h<440);
      var bottom=log.scrollHeight-log.clientHeight-log.scrollTop<36;
      root.style.setProperty('--view',h+'px');
      root.style.setProperty('--pan',(vv?.offsetTop || 0)+'px');
      root.classList.toggle('typing',!!keyboard);
      root.classList.toggle('short',h<500);
      var tip=document.getElementById('layout-tip');
      if(tip)tip.textContent='当前可用区域 '+innerWidth+' × '+h+'。手势条挡住底部时可增加留白。专心聊天会收起海景和侧栏。';
      if(bottom && !log.hidden) log.scrollTop=log.scrollHeight;
    }
    ['resize','focusin','focusout'].forEach(event=>window.addEventListener(event,()=>requestAnimationFrame(fit)));
    vv?.addEventListener('resize',fit); vv?.addEventListener('scroll',fit);
    drawClock(); navigate('chat'); fit();
  }
  function showWelcome() {
    if (log.children.length) return;
    var welcome=el('div'); welcome.id='welcome';
    welcome.append(el('b','','想从哪里聊起？'));
    ['今天有什么想做的事？','还记得我们上次聊到哪儿了吗？'].forEach(q=>welcome.append(button(q,()=>shoreDraft(q))));
    log.append(welcome);
  }
