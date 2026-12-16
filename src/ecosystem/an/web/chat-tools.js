// No server state. A stale page must not replace a draft entered elsewhere.
function createChatTools(store, scope) {
  const draftKey = 'an.draft:' + scope;
  const starKey = 'an.stars:' + scope;
  let previous;
  function restore() {
    previous = store.getItem(draftKey);
    return previous || '';
  }
  function save(text) {
    const current = store.getItem(draftKey);
    if (current !== previous && current !== (text || null)) return false;
    if (text) store.setItem(draftKey, text);
    else store.removeItem(draftKey);
    previous = text || null;
    return true;
  }
  // Only transfer ownership from the outbox after verifying the stored copy.
  function recoverDraft(text) {
    try {
      if (!text || (previous && previous !== text)) return false;
      const current = store.getItem(draftKey);
      if (current && current !== text) return false;
      if (current !== text) store.setItem(draftKey, text);
      if (store.getItem(draftKey) !== text) return false;
      previous = text;
      return true;
    } catch { return false; }
  }
  function all() {
    const raw = store.getItem(starKey);
    const items = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(items) || items.some(item => !item || typeof item.text !== 'string'
      || typeof item.by !== 'string' || !Number.isFinite(item.at) || typeof item.mine !== 'boolean')) {
      throw Error('收藏记录无法读取');
    }
    return items;
  }
  function same(a, b) { return a.mine === b.mine && a.at === b.at && a.text === b.text; }
  function setStar(item, on) {
    const items = all();
    const index = items.findIndex(one => same(one, item));
    if (on && index < 0) items.unshift(item);
    else if (!on && index >= 0) items.splice(index, 1);
    else return items;
    if (items.length) store.setItem(starKey, JSON.stringify(items));
    else store.removeItem(starKey);
    return items;
  }
  function search(items, query) {
    const q = query.trim().toLowerCase();
    return items.filter(one => (one.by + '\n' + one.text).toLowerCase().includes(q));
  }
  function quote(item) {
    const words = Array.from(item.text.trim().replace(/\s+/g, ' '));
    return '引用' + item.by + '的话「' + words.slice(0, 180).join('') + (words.length > 180 ? '…' : '') + '」\n';
  }
  return {restore, save, recoverDraft, all, same, setStar, search, quote, starKey, draftKey};
}

function bindChatTools() {
  const tools = createChatTools({
    getItem: k => localStorage.getItem(k),
    setItem: (k,v) => localStorage.setItem(k,v),
    removeItem: k => localStorage.removeItem(k)
  }, currentWorld());
  const counter = document.getElementById('chat-count');
  const jump = document.getElementById('chat-latest');
  const starred = new WeakMap();
  let items = [], missed = 0, warning = '', lastValue = '';
  function indicate() {
    const size = Array.from(input.value.trim()).length;
    counter.hidden = !warning && size < 1700;
    counter.textContent = warning || size + ' / 2000';
    counter.classList.toggle('over', size > 2000 || !!warning);
  }
  function changed() {
    if (input.value === lastValue) return;
    lastValue = input.value;
    try {
      warning = tools.save(input.value) ? '' : '另一页已改动 · 本页未暂存';
    } catch { warning = '草稿未保存 · 请先复制'; }
    indicate();
  }
  function restore() {
    try {
      lastValue = input.value = tools.restore();
      warning = '';
      if (input.value) autosize();
    } catch { warning = '草稿不可用'; }
    indicate();
  }
  function restoreStars() {
    try { items = tools.all(); }
    catch { items = null; }
    paintStars();
  }
  function paintStars() {
    for (const node of document.querySelectorAll('.chat-options')) {
      const item = starred.get(node);
      if (item) node.classList.toggle('marked', !!items?.some(s => tools.same(s,item)));
    }
  }
  function toggle(item, on) {
    try {
      items = tools.setStar(item, on);
      paintStars();
      toast(on ? '已放入「拾光 · 消息收藏」' : '已取消收藏');
      return true;
    } catch { toast('收藏未更改，请检查本机存储'); return false; }
  }
  function insert(item, quote) {
    if (sheet.classList.contains('open')) closeSheet();
    if (journeyState.tab !== 'chat') navigate('chat');
    input.value = quote ? tools.quote(item) + input.value : input.value + (input.value ? '\n' : '') + item.text;
    autosize();
    input.focus();
    input.setSelectionRange(input.value.length,input.value.length);
    if (quote) toast('已放入输入框，可编辑后发送');
  }
  function dialog(title, kind) {
    const box = el('dialog','chat-dialog ' + kind);
    const head = el('div','chat-head');
    box.setAttribute('aria-label',title);
    head.append(el('h2','',title), button('关闭',()=>box.close()));
    box.append(head);
    box.onclose = () => box.remove();
    box.onclick = e => { if (e.target === box) {
        const r = box.getBoundingClientRect();
        if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) box.close();
      }
    };
    document.body.append(box);
    return box;
  }
  function date(item) { return new Date(item.at).toLocaleString('zh-CN',{hour12:false}); }
  function actions(item) {
    restoreStars();
    const saved = items?.find(one=>tools.same(one,item));
    const box = dialog('消息操作','chat-actions');
    const preview = el('section','chat-preview');
    preview.append(el('small','',item.by+' · '+ date(item)),el('p','',item.text));
    const buttons = el('div','chat-buttons');
    const choice = (label, fn) => button(label,()=>{box.close();fn()});
    buttons.append(choice('引用回复',()=>insert(item,true)),
      choice(saved?'取消收藏':'收藏消息',()=>toggle(item,!saved)),
      choice('复制原文',()=>copy(item.text)), choice('放入草稿',()=>insert(item,false)));
    box.append(preview,buttons);
    box.showModal();
  }
  function attach(b, ts, text, mine, at, author) {
    const stamp = new Date(at).getTime();
    const item = {text, mine, at:Number.isFinite(stamp)?stamp:Date.now(), by:mine?'我':author||personName};
    const more = button('•••',()=>actions(item),'chat-options');
    more.setAttribute('aria-label','消息操作');
    starred.set(more,item);
    more.classList.toggle('marked',!!items?.some(s=>tools.same(s,item)));
    ts.append(more);
    let start, timer, held = false;
    function stop() { clearTimeout(timer); start = null; }
    b.addEventListener('pointerdown', e=>{
      stop();
      held = false;
      if(e.button !== 0 || !e.isPrimary || e.target.closest('button,a,audio,video,img')) return;
      start = [e.clientX,e.clientY];
      timer = setTimeout(()=>{held=true;stop();actions(item)},520);
    });
    b.addEventListener('pointermove',e=>{
      if(start && Math.hypot(e.clientX-start[0],e.clientY-start[1])>9) stop();
    });
    for(const event of ['pointerup','pointercancel','pointerleave']) b.addEventListener(event,stop);
    b.addEventListener('contextmenu',e=>{
      if(e.target.closest('button,a,audio,video,img')) return;
      e.preventDefault();stop();
      if(!held) actions(item);
      held=true;
    });
    b.addEventListener('click',e=>{if(held){e.stopImmediatePropagation();held=false}},true);
  }
  function openStars() {
    restoreStars();
    if(!items) return toast('本机收藏无法读取，原记录已保留');
    const box = dialog('消息收藏','chat-stars');
    const field = el('input');
    field.type = 'search';
    field.placeholder = '搜内容或人物名';
    field.setAttribute('aria-label',field.placeholder);
    const list = el('div','star-list');
    const total = el('span');
    const controls = el('div','star-controls');
    const download = button('导出全部',()=>{
      if (!items) { box.close(); return toast('收藏读取失败，请重新打开'); }
      if(!window.confirm('将当前世界的全部收藏导出为明文 TXT？文件包含消息原文和人物名，请妥善保管。')) return;
      const text = items.map(item=>item.by+'  ·  '+date(item)+'\n'+item.text).join('\n\n');
      const url = URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));
      const link = el('a');
      link.href = url;
      link.download = '岸-消息收藏-'+selectedWorld+'.txt';
      box.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    });
    controls.append(total,download);
    box.append(field,controls,list);
    function render() {
      if (!items) { box.close(); return toast('收藏读取失败，请重新打开'); }
      list.replaceChildren();
      const matches = tools.search(items,field.value);
      total.textContent = matches.length+' 条 · 仅本机';
      download.disabled = !items.length;
      if (!matches.length) list.append(el('p','quiet',items.length?'没有找到匹配的收藏':'长按聊天气泡，或点时间旁的 •••，收藏想再读的话。'));
      let offset = 0;
      function next(){
        for(const item of matches.slice(offset,offset+30)) {
          const card = el('article');
          const row = el('div','star-buttons');
          const text = el('p','',item.text);
          row.append(button('引用回复',()=>{box.close();insert(item,true)}),
            button('复制',()=>{box.close();copy(item.text)}),
            button('取消收藏',()=>{
              if(!window.confirm('从本机收藏中移除这条消息？聊天记录不受影响。'))return;
              if(toggle(item,false))render();
            }));
          card.append(el('small','',item.by+' · '+date(item)),text,row);
          list.append(card);
        }
        offset+=30;
        if(offset<matches.length) {
          const more = button('查看更多',()=>{more.remove();next()});
          list.append(more);
        }
      }
      next();
    }
    function sync(event) {
      if (event.key === tools.starKey) render();
    }
    window.addEventListener('storage',sync);
    box.addEventListener('close',()=>window.removeEventListener('storage',sync));
    field.oninput = render;
    render();box.showModal();
  }
  function nearEnd() { return log.scrollHeight-log.clientHeight-log.scrollTop<56; }
  function updateJump(){
    if(log.hidden)return;
    jump.hidden = nearEnd();
    if(jump.hidden) missed=0;
    jump.textContent = missed ? missed+' 条新消息 ↓' : '回到最新 ↓';
  }
  jump.onclick = ()=>{log.scrollTop=log.scrollHeight;updateJump()};
  log.addEventListener('scroll',updateJump);
  window.addEventListener('storage',e=>{
    if(e.key === tools.starKey)restoreStars();
    if(e.key === tools.draftKey) {
      if(!input.value && document.activeElement!==input) restore();
      else if ((e.newValue || '') !== input.value) {
        warning = '另一页已改动 · 本页未暂存';
        indicate();
      }
    }
  });
  restore();
  restoreStars();
  function recoverDraft(text) {
    if (!tools.recoverDraft(text)) return false;
    lastValue = input.value = text;
    warning = '';
    autosize();
    indicate();
    return true;
  }
  return {recoverDraft, changed, attach, openStars, nearEnd, updateJump, received(){missed++;updateJump()}};
}
