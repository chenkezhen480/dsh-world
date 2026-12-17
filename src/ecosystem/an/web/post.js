  // 远方来信。只有本地预览嵌入画作；插件只按需传输当前图片。
  var embeddedPaintings=null;
  var artBook={
    cape:{name:'风起白塔',place:'花岬',alt:'盛夏花坡上的红白灯塔与碧海',lines:[
      '沿着小路往上走，海忽然就铺满了眼睛。\n我在灯塔下站了一会儿，想把这一阵风寄给你。',
      '海上有一条窄窄的白线，是一艘小船刚刚走过。\n等我把这句话写完，它就变成了浪。',
      '今天的花全朝着海。只有一朵，偏偏在我回头的时候，撞上了我的裙角。']},
    rail:{name:'雨过青谷',place:'青谷站',alt:'雨雾中的暖黄列车驶过山谷石桥',lines:[
      '山里的雨一直下。列车经过石桥时，满车的灯光在溪水里跑了几步。\n我给你留了靠窗的座位。',
      '车票在口袋里折出一道小小的山脊。\n下一站还很远，正好够我慢慢想你。',
      '隧道那一头，雨已经停了。窗上最后一颗水珠，带着整座青山往后退。']},
    salt:{name:'晚霞落帆',place:'盐镜湖',alt:'红帆小船停在映照金色晚霞的盐湖上',lines:[
      '湖水把天空又画了一遍。\n小船夹在两片晚霞之间，一时也不知道该往哪里开。',
      '太阳快落下去了，云的边缘还亮着。\n等你读到这里，这一点金色就归你了。',
      '我用指尖轻轻碰了一下水面。\n有一朵云碎成了好多片，又慢慢合到一起。']},
    bay:{name:'长夜有灯',place:'雪湾',alt:'极光下的雪山、木屋和倒映在海湾里的灯火',lines:[
      '雪落在屋顶上，一点声音也没有。\n窗前那盏灯一直亮着，从这里看，像一颗离得很近的星星。',
      '海湾结了一层薄薄的冰。绿色的光从山后慢慢展开，像有人在夜空里拆一封信。',
      '小屋的烟囱冒着白气，杯子里的茶也是。\n外面很冷，等你来，我们就坐在有火的那一边。']}
  };

  var satchel={camera:'胶片相机',music:'随身听',sketch:'速写本'};
  var keepsakes={
    cape:{
      camera:'相机里只剩最后一格了。我等到海鸥飞过灯塔，才按下快门。\n刚巧，风也把一朵小花吹进了镜头。',
      music:'在灯塔下摘了一边耳机。左边是歌，右边是海。\n要是你也在，我就把有海的那边让给你。',
      sketch:'我画了半天的海，最后只在纸上留了一条蓝线。\n风太大了，你来看，纸上还压着一朵花。'},
    rail:{
      camera:'火车过桥的时候，我隔着玻璃拍了张照。\n洗出来才看见，半张是青山，半张是我在笑。',
      music:'车轮一下一下，竟然和耳机里的歌合上了拍子。\n那首歌播完，雨也停了。下次一起坐这趟车吧。',
      sketch:'在青谷站画了一张车票。起点写了青谷，终点想了好一会儿。\n最后只写了两个字，见你。'},
    salt:{
      camera:'把相机倒过来拍了一张。船在天上走，云在湖里游。\n等你猜出来哪边才是天空，我再告诉你答案。',
      music:'红帆从第一段副歌慢慢驶进了最后一个音符。\n我又听了一遍，湖面已经换了一种颜色。',
      sketch:'速写本摊在膝盖上，晚霞把空白的那页也染红了。\n我赶紧画了一只小船，想把这片红色带回来。'},
    bay:{
      camera:'等了好久，快门才轻轻响了一声。\n这几秒里，极光绕过山尖，窗边的猫也悄悄换了个姿势。',
      music:'雪地里太安静了，耳机里的呼吸声都听得清。\n我把歌停在最喜欢的那句，想回来放给你听。',
      sketch:'我用铅笔涂黑了整片夜空，留下几个小方块。\n它们是雪湾的窗户，最亮的那一扇留给你。'}
  };
  var tourStops={
    surprise:['带着行李出发了','在一个保密的地方玩','带着惊喜往家走'],
    cape:['沿着花坡上山','在灯塔下看海','带着海风往回走'],
    rail:['搭上进山的列车','在石桥边等雨停','坐上回程的慢车'],
    salt:['沿湖寻找小船','坐在岸边看落日','告别湖上的红帆'],
    bay:['走进下雪的港湾','在小屋外等极光','踩着脚印往家走']
  };

  var regions=['海岸漫游','森林秘境','小镇慢行','世界尽头','四季限定','梦境奇遇','南风来信','候鸟北上','雪线之外','星际漫游','水城早安','街巷深处','沙海回声','花园慢步','林中微光','鲸落蓝湾','浮空档案','银河归途'];
  var atlasById=Object.fromEntries(atlas.map(r=>[r.id,r]));
  function journeys(s){return Object.values(s.visits||{}).reduce((n,c)=>n+c,0);}
  function locked(r,s){return r.unlock>journeys(s);}
  atlas.forEach(function(r){
    if(artBook[r.id])return;
    artBook[r.id]={...r,lines:[r.line,r.line,r.line]};
    var endings=[
      ['我把最后一格胶片留给了这里。','没舍得按快门，后来又折回来拍了一张。','照片洗出来以后，想和你一起找找角落里的小秘密。','对着取景框看了好久，总觉得还缺一个你。'],
      ['正好放到那首歌的副歌，连风都跟着哼。','我悄悄按了暂停。想回去和你一人一只耳机，接着听。','走回来的路上，我把这一首足足听了三遍。','我给空白的那面磁带起了名字，就叫「回到你身边」。'],
      ['画到纸边时，才发现自己一直笑着。','本子里夹了一幅铅笔画，右下角想留给你签名。','我把这一刻画在了两页纸中间，摊开刚好够两个人看。','草稿上还有一点橡皮屑，拆信时记得轻轻吹一下。']
    ];
    var index=atlas.indexOf(r)%4;
    keepsakes[r.id]=Object.fromEntries(Object.keys(satchel).map((k,i)=>[k,r.line+'\n'+endings[i][index]]));
    tourStops[r.id]=['向'+r.place+'出发','在'+r.place+'慢慢逛','揣着纪念物往家走'];
  });
  function travelText(card){
    var t=card.trip,r=atlasById[card.art];
    if(card.text)return card.text;
    if(!r)return keepsakes[card.art][t.bag];
    if(t.together)return r.line+'\n'+r.duo;
    if(t.visit>1)return '第'+t.visit+'次来'+r.place+'。上次带走的'+r.gift+'，你还留着吗？\n'+keepsakes[card.art][t.bag].split('\n').pop();
    return keepsakes[card.art][t.bag];
  }
  var mailOffset=0, tripTimer=null, refreshTripView=null;
  function mailNow(){return Date.now()+mailOffset;}
  function returnTime(t){
    var hour=new Intl.DateTimeFormat('zh-CN',{timeZone:mailState.zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(t));
    return (mailDate(t)===mailDate(mailNow())?'':mailDate(t)+' ')+hour;
  }
  function countdown(t){
    var secs=Math.max(0,Math.ceil((t.back-mailNow())/1000));
    if(!secs)return '正在收信…';
    var min=Math.floor(secs/60),s=secs%60;
    if(min>=60)return (min>=1440?Math.floor(min/1440)+' 天 ':'')+Math.floor(min/60)%24+' 小时 '+min%60+' 分';
    return (min?min+' 分 ':'')+String(s).padStart(2,'0')+' 秒';
  }
  function clockTour(){
    clearTimeout(tripTimer);
    var t=mailState?.trip;
    if(!t)return;
    var rest=t.back-mailNow();
    var meter=document.querySelector('.trip-meter');
    if(meter){
      var p=Math.max(0,Math.min(1,1-rest/(t.back-t.depart)));
      meter.style.setProperty('--done',(p*100)+'%');
      meter.querySelector('strong').textContent=tourStops[t.surprise?'surprise':t.art][p<.23?0:p<.78?1:2];
      meter.querySelector('time').textContent=countdown(t);
    }
    const next=t.minutes>=1440&&t.mid?t.depart+(t.mid.length+1)*(t.back-t.depart)/(t.minutes===1440?3:6):Infinity;
    if(next<t.back && next<=mailNow() && (!t.retryStop||mailNow()>=t.retryStop)){
      t.retryStop=mailNow()+30000;loadMail().catch(()=>{tripTimer=setTimeout(clockTour,5000)});return;
    }
    if(rest<=0){
      tripTimer=setTimeout(()=>loadMail().catch(()=>{
        if(document.querySelector('.trip-meter time'))document.querySelector('.trip-meter time').textContent='等候重连';
        tripTimer=setTimeout(clockTour,4000);
      }),100);
    }else tripTimer=setTimeout(clockTour,Math.min(rest,meter?1000:30000));
  }
  function journeyShortcut(){
    wardrobe?.refresh();
    var b=document.getElementById('invite-trip'),t=mailState?.trip;
    if(!b)return;
    b.hidden=!mailState;
    document.getElementById('sky').classList.toggle('on-tour',!!t);
    var unread=mailState?.cards.find(c=>!c.read&&c.trip);
    b.textContent=t?(t.surprise?'旅行中':'去'+artBook[t.art].place+'了'):unread?'回来啦 · 拆信':'出去玩';
    const shortcut=document.querySelector('.town-link');if(shortcut&&b.offsetWidth)shortcut.style.right=(b.offsetWidth+16)+'px';
    b.onclick=()=>openMail(t?'track':unread?true:'plan');
  }
  var lastNoted=0, mailQueue=Promise.resolve(), mailState=null, mailLoading=null, mailGeneration=0, eventWake=new Map();
  function artSource(id){return embeddedPaintings?.[id] || artPreviews?.[id] || 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"%3E%3Cpath fill="%232a546d" d="M0 0h640v400H0z"/%3E%3Cpath fill="%23487f96" d="M0 230Q160 190 320 230T640 230V400H0z"/%3E%3C/svg%3E';}
  function mailLine(card){if(card.trip)return travelText(card);return artBook[card.art].lines[Math.floor((card.no-1)/4)%3];}
  function mailDate(t) {
    try{return new Intl.DateTimeFormat('zh-CN',{timeZone:mailState?.zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));}
    catch{return new Date(t).toISOString().slice(0,10);}
  }
  function showBadge(){
    journeyShortcut();
    var count=mailState?.cards.filter(c=>!c.read).length||0;
    var icon=document.getElementById('write-card');
    icon.classList.toggle('has-new',count>0);
    icon.setAttribute('aria-label','明信片信箱'+(count?'，'+count+' 张未读':''));
    var note=document.getElementById('mail-arrival');
    if (!count||mailState.trip) note?.remove();
    else if(!note && lastNoted!==mailState.serial && !document.querySelector(".mail-shade")){
      lastNoted=mailState.serial;
      note=button('',()=>openMail(true),'mail-arrival');note.id='mail-arrival';
      var newest=mailState.cards.find(c=>!c.read);
      var img=el('span','sealed-icon','✉');
      if(!newest.trip?.surprise){img=el('img');img.alt='';img.src=artSource(newest.art);}
      note.append(img,el('span','',mailState.cards[0]?.trip?'回来啦，给你带了明信片':'有一张明信片寄给你'),el('b','','拆开  ›'));
      document.getElementById('app').append(note);
      setTimeout(()=>note.remove(),5500);
    }
  }
  function loadMail(change){
    var item=mailQueue.then(()=>fetchMail(change));
    mailQueue=item.catch(()=>{});
    return item;
  }
  async function fetchMail(change){
    var generation=++mailGeneration,oldStops=mailState?.trip?.mid?.length;
    var data, previous=mailState?.trip?.id, serial=mailState?.serial;
    data=change?travel.change(change,personName,deliver):travel.view();
    data.zone=journeyState.snapshot?.timeZone;
    data.name=personName;
    data.canWrite=true;
    data.now=Date.now();
    if(!Array.isArray(data?.cards))throw Error('请更新岸插件后重试');
    if(generation===mailGeneration){
      mailState=data;mailOffset=Number.isFinite(data.now)?data.now-Date.now():0;
      showBadge();
      if(serial!=null && (previous!==data.trip?.id||serial!==data.serial||oldStops!==data.trip?.mid?.length))refreshTripView?.();
      clockTour();
    }
    return data;
  }
  function bindPicture(node,card) {
    var img=el('img');img.src=artSource(card.art);img.alt=artBook[card.art].alt;
    node.append(img);
    img.onerror=()=>{var b=button('重新载入画作',()=>{b.remove();img.src=artSource(card.art);});node.append(b);};
  }
  function openMail(latest){
    document.getElementById('mail-arrival')?.remove();
    var old=document.querySelector('.mail-shade');
    if(old){
      if(latest===true)old.querySelector('.trip-home')?.click();
      return;
    }
    var focus=document.activeElement;
    var shade=el('div','mail-shade'),panel=el('section','mail-panel');
    shade.setAttribute('role','dialog');shade.setAttribute('aria-modal','true');shade.setAttribute('aria-label','出游信箱');
    shade.append(panel);document.getElementById('app').append(shade);
    var starred=false,selected=null,first=true;
    refreshTripView=()=>{if(shade.isConnected && !selected)list();};
    function leave(){refreshTripView=null;shade.remove();clockTour();focus?.focus({preventScroll:true});}
    function top(label,back){
      panel.replaceChildren();panel.classList.toggle('is-list',!back);
      var row=el('div','mail-top');
      if(back)row.append(button('‹ 信箱',list));
      row.append(label instanceof HTMLElement ? label : el('h2','',label),button('关闭',leave));
      panel.append(row);row.lastChild.focus({preventScroll:true});panel.scrollTop=0;
    }
    function error(e){
      var note=el('p','mail-error',e.message || '暂时读不到信箱');
      note.setAttribute('role','alert');panel.insertBefore(note,panel.children[1]);
    }
    async function update(change){
      panel.setAttribute('aria-busy','true');
      try{await loadMail(change);return true;}catch(e){error(e);return false;}
      finally{panel.removeAttribute('aria-busy');}
    }
    function list(){
      selected=null;
      top('出游信箱');
      if(!mailState) {
        panel.append(el('p','quiet','正在收信…'));
        (mailLoading || loadMail()).then(()=>{if(shade.isConnected && mailState)list();}).catch(e=>{panel.lastChild.remove();error(e);panel.append(button('重试',list));});
        return;
      }
      if(latest===true && mailState.cards.length){latest=false;first=false;detail((mailState.cards.find(c=>!c.read)||mailState.cards[0]).no);return;}
      var planning=first&&!mailState.trip&&(latest==='plan'||!mailState.cards.length);
      first=false;
      if(planning){travelForm();return;}
      if(mailState.trip)inTransit(mailState.trip);
      welcomeBack();
      if(!mailState.trip)passport();
      var options=el('div','mail-tabs');
      for(let fav of [false,true]){
        var tab=button(fav?'收藏':'全部',()=>{starred=fav;list();});
        tab.setAttribute('aria-pressed',String(fav===starred));options.append(tab);
      }
      if(atlas.length)options.append(button('手账',()=>journal(atlasById[mailState.cards[0]?.art]?.region||0),'open-journal'));
      options.append(button('写信笺',()=>{leave();openSheet('journal');},'mail-compose'));
      panel.append(options);
      var grid=el('div','mail-grid');
      mailState.cards.filter(c=>!starred||c.star).forEach(function(c){
        var b=button('',()=>detail(c.no),'mail-tile');
        b.dataset.number=c.no;
        var mystery=c.trip?.surprise&&!c.read;
        if(mystery)b.append(el('span','sealed-tile','✉'));else bindPicture(b,c);
        if(!c.read)b.append(el('span','mail-new','未拆'));
        b.append(el('strong','',mystery?'来自秘密一站':artBook[c.art].name),el('small','',(c.star?'★  ':'')+mailDate(c.at)));
        grid.append(b);
      });
      if(!grid.children.length)grid.append(el('p','quiet',starred?'打开明信片，点「收藏」留在这里。':mailState.trip?'回程后，这里会多一张新的明信片。':'邀请出游，回来就能收到明信片。'));
      panel.append(grid);
      if(mailState.cards.length)panel.append(el('p','mail-fine','最近 180 张和收藏仅存在此浏览器的当前世界。'));
    }
    function travelForm(){
      top(personLabel(el('h2'),'请{name}出去玩'),true);
      var book=el('div','booking'),where=el('div','trip-where');
      var choice='surprise',bag='camera',minutes=30;
      var stations=el('div','trip-stations');
      var any=button('随机一站',()=>selectPlace('surprise'),'trip-any');
      function selectPlace(key){
        choice=key;
        any.setAttribute('aria-pressed',String(key==='surprise'));
        for(var btn of stations.children)btn.setAttribute('aria-pressed',String(btn.dataset.art===key));
      }
      where.append(el('b','','这次去哪儿？'),any);
      var region=0;var volumes=el('select','t-volumes');volumes.setAttribute('aria-label','选择旅行分册');
      regions.forEach((n,i)=>volumes.append(new Option((i+1)+' / 18 · '+n,String(i))));
      volumes.onchange=()=>{selectPlace('surprise');turn(Number(volumes.value));};if(atlas.length)where.firstChild.replaceWith(volumes);
      var nav=el('div','region-nav');
      function turn(i){
        region=i;volumes.value=String(i);nav.scrollLeft=Math.max(0,(i-2)*(nav.clientWidth/6));
        stations.replaceChildren();
        Array.from(nav.children).forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)));
        var page=atlas.length?atlas.filter(r=>r.region===region):Object.keys(artBook).map(id=>({...artBook[id],id}));
        for(let r of page){
          if(locked(r,mailState)){
            var seal=el('div','secret-stop');
            seal.append(el('strong','','✧  秘境'),el('small','','再旅行 '+(r.unlock-journeys(mailState))+' 次'));
            stations.append(seal);continue;
          }
          let art=r.id;
          var item=button('',()=>selectPlace(art),'station');
          item.dataset.art=art;
          var image=el('img');image.src=artSource(art);image.alt=r.alt;
          item.append(image,el('strong','',r.place),el('small','',mailState.visits?.[art]?'去过 '+mailState.visits[art]+' 次':r.rare?'奇遇':'未到访'));
          stations.append(item);
        }
        selectPlace(choice);
      }
      if(atlas.length)regions.forEach((title,i)=>nav.append(button(title.slice(0,2),()=>{selectPlace('surprise');turn(i);})));
      var map=el('div','trip-map');if(atlas.length)map.append(nav);
      map.append(stations);
      turn(0);
      function choices(title,values,initial,choose){
        var block=el('div','trip-line'),options=el('div','trip-choice');
        options.setAttribute('role','group');options.setAttribute('aria-label',title);
        for(let [key,name] of values){
          let b=button(name,()=>{
            choose(key);
            for(var other of options.children)other.setAttribute('aria-pressed',String(other===b));
          });
          b.setAttribute('aria-pressed',String(key===initial));options.append(b);
        }
        block.append(el('b','',title),options);return block;
      }
      var bottom=el('div','trip-ticket');
      var duo=el('input');duo.type='checkbox';
      var ticket=el('label','trip-writer');
      var special=journeys(mailState)%5===2;
      ticket.append(duo,el('span','',special?'「这次，陪我一起去吧？」 · 双人票':'双人票 · 写下我们一起旅行的片刻'));
      if(special)ticket.classList.add('ticket-gold');
      bottom.append(ticket);
      var author=el('input');author.type='checkbox';author.checked=false;
      if(mailState.canWrite){
        var label=el('label','trip-writer');
        label.append(author,personLabel(el('span'),'请{name}亲自写信'));
        bottom.append(label);
      }
      var note=el('div','trip-note');
      function explain(){
        personLabel(any,author.checked?'让{name}自己选':'随机一站');
        note.textContent=sample?'离线体验 · 8 秒后回家，寄来一张风景短笺。':
          author.checked?'会向当前世界发送一条聊天邀请，可能产生费用，记录里可见。回程前未收到可用正文时改寄风景短笺。':
          '这趟使用岸的风景短笺，不调用 World。回来时寄给你一张明信片。';
      }
      author.onchange=explain;explain();
      var go=button('',async()=>{
        if(go.disabled)return;
        var request={action:'depart',together:duo.checked,art:choice,bag,minutes,writer:author.checked,serial:mailState.serial};
        for(var control of book.querySelectorAll('button, input'))control.disabled=true;
        delete go.dataset.person;go.textContent='正在准备行李…';
        try{
          await loadMail(request);
          if(shade.isConnected&&book.isConnected)list();
        }catch(e){
          try{await loadMail();}catch{}
          if(!book.isConnected)return;
          if(mailState.trip || mailState.serial!==request.serial){list();return;}
          for(var control of book.querySelectorAll('button, input'))control.disabled=false;
          personLabel(go,'送{name}出发');error(e);
        }
      },'trip-go');
      bottom.append(note,personLabel(go,'送{name}出发'));
      book.append(where,map,choices('带上什么',Object.entries(satchel),bag,v=>bag=v));
      if(!sample)book.append(choices('玩多久',[[5,'5 分钟'],[30,'30 分钟'],[120,'2 小时'],[1440,'1 天'],[4320,'3 天']],minutes,v=>minutes=v));
      book.append(bottom);panel.append(book);
    }
    function waypoints(t,parent){
      if(t?.detour){
        const strip=el('div','waypoints'),label=el('figure'),pic=el('img')
        pic.src=artSource(t.detour);label.append(pic,el('figcaption','','岔路 · '+artBook[t.detour].place));strip.append(label);parent.append(strip)
      }
      if(!t?.mid?.length)return;
      var strip=el('div','waypoints');
      for(let m of t.mid){
        let pic=el('img'),label=el('figure');
        pic.src=artSource(m.art);pic.alt=artBook[m.art].alt;
        label.append(pic,el('figcaption','','途中 · '+artBook[m.art].place));strip.append(label);
      }
      parent.append(strip);
    }
    function inTransit(t){
      var card=el('section','trip-inflight');
      var hero=el('div','trip-hero');
      if(t.surprise){
        hero.classList.add('incognito');
        var seal=el('div','tour-seal');
        seal.append(el('b','','？'),el('small','','秘密旅行'));
        hero.append(seal);
      }else bindPicture(hero,t);
      var title=el('div','trip-place');
      title.append(el('small','',t.name+' 的旅行'),el('strong','',t.surprise?'拆信时揭晓':artBook[t.art].place));
      hero.append(title);
      var meter=el('div','trip-meter'),labels=el('div','trip-labels'),path=el('div','trip-path');
      labels.append(el('strong'),el('time'));
      path.append(el('span'),el('i','','✈'));
      var info=el('div','trip-labels'),bag=satchel[t.bag];
      info.append(el('small','',(t.together?'双人票':'行李')+' · '+bag),el('small','',sample?'预览 · 8 秒回家':'预计 '+returnTime(t.back)+' 回家'));
      meter.append(labels,path,info);card.append(hero,meter);
      panel.append(card)
      if(!t.detour){
        const choice=el('section','t-detour')
        choice.append(el('b','','途中岔路 · 额外带回一幅风景'))
        for(const [route,label] of [['season','四季小径'],['night','沿着星光']])choice.append(button(label,async()=>{
          if(await update({action:'detour',id:t.id,route}))list()
        },'t-btn'))
        panel.append(choice)
      }
      waypoints(t,panel);clockTour();
    }
    function welcomeBack(){
      var c=mailState.cards.find(c=>!c.read && c.trip);
      if(!c)return;
      var b=button('',()=>detail(c.no),'trip-home');
      var span=el('span');
      span.append(el('strong','',c.trip.name+'回来啦'),el('small','',c.trip.surprise?'猜猜这封信是从哪儿寄来的？':'从'+artBook[c.art].place+'给你寄了一张明信片'));
      b.append(span,el('b','','拆开  ›'));panel.append(b);
    }
    function journal(i){
      top('旅行手账',true);
      var page=el('section','field-book'),head=el('div','folio'),grid=el('div','stamps');
      var rows=atlas.filter(r=>r.region===i);
      var seen=rows.filter(r=>mailState.visits?.[r.id]).length;
      head.append(el('small','','VOL. '+String(i+1).padStart(2,'0')+'   /   18'),el('b','',regions[i]),el('span','',seen+' / 6'));
      page.append(head);
      for(let r of rows){
        let n=mailState.visits?.[r.id]||0;
        let c=mailState.cards.find(c=>c.art===r.id&&c.trip);
        let hide=locked(r,mailState)||c?.trip?.surprise&&!c.read;
        let frame=c?button('',()=>detail(c.no),'stamp-slot'):el('div','stamp-slot');
        if(n&&!hide){
          let img=el('img');img.src=artSource(r.id);img.alt=r.alt;
          frame.append(img,el('span','stamp-count','岸 • '+String(n).padStart(2,'0')));
        }else frame.append(el('div','missing-stamp',hide?'✧':'◇'));
        frame.append(el('b','',hide?'秘密一站':r.place),el('small','',hide?(n?'拆信揭晓':'第 '+r.unlock+' 次回程开放'):n?r.gift:'等待邮戳'));
        grid.append(frame);
      }
      var foot=el('div','folio');
      foot.append(button('‹ 上一页',()=>journal((i+17)%18)),el('span','',journeys(mailState)+' 次旅行'),button('下一页 ›',()=>journal((i+1)%18)));
      page.append(grid,foot);panel.append(page);
    }
    function passport(){
      var visited=Object.values(mailState.visits||{}).filter(Boolean).length;
      var b=button('',travelForm,'plan-more');
      b.append(el('strong','','邀请出游'),el('span','','足迹 '+visited+' / '+Object.keys(artBook).length+'   ›'));
      panel.append(b);
    }
    function detail(no){
      selected=no;
      var c=mailState.cards.find(one=>one.no===no);
      var a=artBook[c.art];top('第 '+String(no).padStart(3,'0')+' 封',true);
      var paper=el('article','mail-paper'),art=el('div','mail-scene');
      bindPicture(art,c);
      var view=button('看大图',()=>{
        var layer=el('div','mail-zoom');
        var img=el('img');img.src=artSource(c.art);img.alt=a.alt;
        function done(){layer.remove();view.focus({preventScroll:true});}
        var back=button('返回明信片',done);
        layer.append(img,back);shade.append(layer);back.focus();
        layer.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();done();}if(e.key==='Tab'){e.stopPropagation();e.preventDefault();}};
        layer.onclick=e=>{if(e.target===layer||e.target===img)done();};
      },'view-art');
      art.append(view);
      art.querySelector('img').onclick=()=>view.click();
      var name=el('div','mail-location');
      name.append(el('h3','',a.name),el('time','',mailDate(c.at)));
      var ink=el('div','mail-ink');
      ink.append(name,el('p','',mailLine(c)),el('div','postmark','岸  /  '+a.place));
      if(c.trip){
        var from=c.source==='world'?c.trip.name+' 写于旅途':'岸 · 风景短笺';
        var r=atlasById[c.art];
        if(r)ink.insertBefore(el('div','travel-gift',(r.rare?'✧ 奇遇  ·  ':'')+r.gift+(c.trip.together?'  /  双人票':'')+(c.trip.visit>1?'  /  第 '+c.trip.visit+' 次重逢':'')),ink.lastChild);
        ink.insertBefore(el('div','card-from',from+'  /  '+satchel[c.trip.bag]),ink.lastChild);
      }
      paper.append(art,ink);waypoints(c.trip,paper);
      var actions=el('div','mail-controls');
      var fav=button(c.star?'★ 已收藏':'☆ 收藏',async()=>{
        var previous=mailState.cards.find(x=>x.no===no);
        var value=!previous.star;fav.disabled=true;
        if(await update({action:'star',no,value})) fav.textContent=value?'★ 已收藏':'☆ 收藏';
        fav.disabled=false;
      });
      var save=button('保存明信片',async()=>{
        save.disabled=true;
        try{
          var photo=art.querySelector('img');
          await photo.decode();
          var canvas=el('canvas');canvas.width=1536;canvas.height=1680;var g=canvas.getContext('2d');
          g.fillStyle='#fffaf0';g.fillRect(0,0,1536,1680);g.drawImage(photo,42,42,1452,968);
          g.fillStyle='#143e43';g.font='bold 66px "Microsoft YaHei",sans-serif';g.fillText(a.name,96,1125);
          g.font='37px "Microsoft YaHei",sans-serif';g.textAlign='right';g.fillText(mailDate(c.at),1440,1125);g.textAlign='left';
          g.font='46px "Microsoft YaHei",sans-serif';
          var line='',y=1245;
          for(var ch of mailLine(c)){
            if(ch==='\n'||g.measureText(line+ch).width>1340){g.fillText(line,96,y);y+=77;line='';}
            if(ch!=='\n')line+=ch;
          }
          g.fillText(line,96,y);
          g.fillStyle='#ad452d';g.font='bold 38px "Microsoft YaHei",sans-serif';g.fillText((c.source==='world'?c.trip.name:'岸')+'   /   '+a.place+(c.trip?'   /   '+satchel[c.trip.bag]+(r?'   /   '+r.gift:'')+(c.trip.together?'   /   双人票':''):'')+'       № '+String(no).padStart(3,'0'),96,1595,1340);
          var link=el('a');link.href=canvas.toDataURL('image/png');link.download='岸-'+a.name+'-'+no+'.png';
          if(!nativeImage(link.href)) {panel.append(link);link.click();link.remove();}
        }catch{error(Error('未能导出，请重新打开明信片或用浏览器保存。'));}
        finally{save.disabled=false;}
      },'primary');
      actions.append(fav,button('回一句',()=>{leave();shoreDraft(c.trip?'欢迎回来！收到你从'+a.place+'寄来的明信片了。':'收到《'+a.name+'》了。');}),save);
      panel.append(paper,actions);if(tide)panel.append(tide.capture(c,art.querySelector("img")));
      if(!c.read) loadMail({action:'read',no,value:true}).then(()=>{if(!selected && shade.isConnected)list();}).catch(error);
    }
    shade.onkeydown=function(e){
      if(e.key==='Escape'){if(selected||panel.querySelector('.booking'))list();else leave();}
      if(e.key==='Tab'){
        var f=Array.from(panel.querySelectorAll('button:not(:disabled),input:not(:disabled)'));
        if(e.shiftKey && document.activeElement===f[0]){e.preventDefault();f[f.length-1].focus();}
        else if(!e.shiftKey&&document.activeElement===f[f.length-1]){e.preventDefault();f[0].focus();}
      }
    };
    list();
  }
  function nativeImage(data){
    if(!sample && typeof window.anNative?.saveCard==='function' && data.startsWith('data:image/png;base64,')){
      window.anNative.saveCard(data.slice(22));return true;
    }
    return false;
  }

  function startMail(){
    var app=document.getElementById('app');
    app.classList.add('arriving');
    setTimeout(()=>app.classList.remove('arriving'),820);
    var invite=el('button','','出去玩');invite.id='invite-trip';invite.hidden=true;document.getElementById('sky').append(invite);
    document.getElementById('write-card').onclick=()=>openMail();
    document.getElementById('mail-menu').onclick=()=>{closeSheet();openMail();};
    function receive(){
      if(mailLoading)return mailLoading;
      mailLoading=loadMail();
      mailLoading.catch(e=>toast(e.message)).finally(()=>{mailLoading=null;});
      return mailLoading;
    }
    receive();
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)receive()})
    window.addEventListener('pageshow',receive)
    window.addEventListener('storage',e=>{if(e.key===travelKey)receive()})
  }
