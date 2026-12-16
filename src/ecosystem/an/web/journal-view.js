function bindJournal(pane, world, close, sendMessage, toast) {
  const root = pane.querySelector('.journal-body');
  const hint = pane.querySelector('.journal-hint');
  const scope = document.documentElement.dataset.anScope;
  const destination = () => document.title && document.title !== world ? document.title + ' · ' + world : world;
  const node = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const report = message => { hint.textContent = message; };
  const small = value => node('div', 'j-small', value);
  let book, entries, kind = 'draft', page = 1;
  const run = fn => async () => {
    report('');
    try { await fn(); } catch (e) { report(e.message || '操作未完成，原稿已保留'); }
  };
  function button(label, action, cls = '') {
    const b = node('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', run(action));
    return b;
  }
  function clear() {
    report('');
    root.replaceChildren();
    pane.closest('.sheet-card').scrollTop = 0;
  }
  function displayTime(item) {
    const at = book.timestamp(item.at, item.offset);
    const local = book.timestamp(item.at);
    if (!book.timed(item.kind)) return at.slice(0, 10);
    return at === local ? at : local + '（原时间 ' + at + '）';
  }
  function save(next) {
    book.commit(next);
    entries = next;
    page = 1;
    list();
  }
  function list() {
    clear();
    const tabs = node('div', 'j-tabs');
    for (const [id, label] of Object.entries(book.types)) {
      const b = button(label, () => { kind = id; page = 1; list(); });
      b.setAttribute('aria-pressed', String(kind === id));
      tabs.append(b);
    }
    const rows = entries.filter(e => e.kind === kind);
    if (book.timed(kind)) {
      rows.sort((a, b) => {
        const futureA = a.at >= Date.now(), futureB = b.at >= Date.now();
        return futureA !== futureB ? (futureA ? -1 : 1) : futureA ? a.at - b.at : b.at - a.at;
      });
    }
    const draft = localStorage.getItem(book.key + ':scratch:' + kind);
    const title = { draft: '写一封信', date: '记下约定', post: '写篇随笔', capsule: '封存胶囊' }[kind];
    root.append(tabs, button(draft ? '继续写' + book.types[kind] : '＋ ' + title, () => compose(), 'j-main'));
    if (!rows.length) {
      root.append(node('p', 'j-empty', { draft: '有些话，先写给自己。', date: '把想一起做的事记在这里。', post: '留住今天的一个小瞬间。', capsule: '写给未来，到时再回来拆封。' }[kind]));
    }
    for (const e of rows.slice((page - 1) * 10, page * 10)) {
      const locked = book.hidden(e);
      const b = button('', () => detail(e), 'j-entry');
      const date = small(displayTime(e));
      if (book.timed(kind)) date.prepend(node('b', '', book.relative(e.at) + '  '));
      b.append(date, node('span', '', locked ? '未到开启时间' : e.text));
      root.append(b);
    }
    if (rows.length > 10) {
      const nav = node('div', 'j-row');
      if (page > 1) nav.append(button('上一页', () => { page--; list(); }));
      nav.append(small(page + ' / ' + Math.ceil(rows.length / 10)));
      if (page * 10 < rows.length) nav.append(button('下一页', () => { page++; list(); }));
      root.append(nav);
    }
    root.append(small('仅保存在此浏览器的当前连接和世界。清除数据或更换地址前请备份。'), button('导入与备份', backup, 'j-link'));
  }
  function detail(item) {
    clear();
    root.append(button('‹ 返回列表', list, 'j-link'), small(displayTime(item)));
    if (book.hidden(item)) {
      root.append(node('p', 'j-empty', '还没到拆封时间，稍后再回来看看。'));
    } else {
      root.append(node('p', 'j-letter', item.text), button('预览并分享', () => share(item), 'j-main'));
    }
    root.append(button('删除这条', () => {
      if (window.confirm('从本机删除这条记录？已发出的聊天不会撤回。')) save(entries.filter(e => e.id !== item.id));
    }, 'j-link j-danger'));
  }
  function field(label, value) {
    const box = node('textarea');
    box.placeholder = label;
    box.setAttribute('aria-label', label);
    box.value = value;
    return box;
  }
  function compose() {
    clear();
    const key = book.key + ':scratch:' + kind;
    let raw = localStorage.getItem(key);
    const last = raw ? JSON.parse(raw) : {};
    const body = field('写下' + book.types[kind] + '…', last.text || '');
    const when = node('input');
    when.type = 'datetime-local';
    when.setAttribute('aria-label', '日期与时间');
    when.value = last.when || '';
    const counter = small('');
    const submit = button(kind === 'capsule' ? '封存到本机' : '保存到本机', () => {
      const item = book.create(kind, body.value, when.value);
      book.commit([item, ...entries]);
      entries.unshift(item);
      if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
      page = 1;
      list();
      toast('已存入手账');
    }, 'j-main');
    function count() {
      const n = book.length(body.value.trim());
      counter.textContent = n + ' / 3000 字' + (n > 2000 ? ' · 分享时可另写短版' : '');
      submit.disabled = !n || n > 3000;
    }
    function remember() {
      count();
      try {
        if (localStorage.getItem(key) !== raw) return report('另一页的草稿有变化，本页不再自动暂存。请保存到本机。');
        if (!when.value && !body.value) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify({ text: body.value, when: when.value }));
        raw = localStorage.getItem(key);
        report('');
      } catch { report('草稿暂存失败，请先复制正文'); }
    }
    body.oninput = when.oninput = remember;
    root.append(button('‹ 返回列表', list, 'j-link'));
    if (book.timed(kind)) {
      root.append(small(kind === 'date' ? '按设备当地时间记下，不会设置提醒。' : '到期后在此拆封。内容仅在界面隐藏，备份含原文。'), when);
    }
    root.append(body, counter, submit, small('本机暂存草稿，保存时不会发给伙伴。'));
    count();
    body.focus();
  }
  function share(item) {
    clear();
    const body = field('这次要分享的正文', item.text);
    const initial = book.invitation(item);
    const counter = small('');
    const deliver = button('确认发送到当前世界', () => {
      const message = book.invitation(item, body.value);
      if (!message.ready || deliver.disabled) return;
      if (!window.confirm('把上面预览的文字发给「' + destination() + '」？会进入会话并可能产生模型费用。')) return;
      deliver.disabled = true;
      if (sendMessage(message.text)) {
        close();
        toast('已加入发件箱，回复请在聊天中查看');
      } else deliver.disabled = false;
    }, 'j-main');
    function count() {
      const n = book.length(body.value.trim());
      const over = n - initial.limit;
      counter.textContent = '正文 ' + n + ' / ' + initial.limit + ' 字' + (over > 0 ? ' · 请再精简 ' + over + ' 字' : '');
      deliver.disabled = !n || over > 0;
    }
    body.oninput = count;
    root.append(button('‹ 返回原稿', () => detail(item), 'j-link'), small('发往 ' + destination() + ' · 下方开头和正文合计最多 2000 字'),
      node('p', 'j-prefix', initial.prefix), body, counter, deliver, small('仅编辑本次分享内容。手账原稿不变，不自动拆分发送。'));
    count();
  }
  function backup() {
    clear();
    const pick = node('input');
    pick.type = 'file';
    pick.accept = '.json,application/json';
    pick.hidden = true;
    pick.onchange = run(async () => {
      const file = pick.files[0];
      if (!file) return;
      pick.value = '';
      if (file.size > 40 * 1024 * 1024) throw Error('请选 40 MB 以内的手账备份');
      const data = book.merge(entries, await file.text());
      if (!pick.isConnected || pane.hidden) return;
      const info = (data.legacy ? '旧版无法核对世界，请确认文件归属。' : '') + '将向「' + world + '」添加 ' + data.added + ' 条，跳过 ' + data.skipped + ' 条。';
      if (!data.added) return report(info);
      if (window.confirm(info + '确定导入到本机？')) { save(data.entries); toast('导入完成'); }
    });
    root.append(button('‹ 返回列表', list, 'j-link'),
      small('备份是明文，含未到期的胶囊。只导出已保存的内容，不含草稿和聊天。请妥善保管。'),
      button('下载手账备份', () => {
        const a = node('a');
        a.href = URL.createObjectURL(new Blob([book.encode(entries)], { type: 'application/json' }));
        a.download = '岸-手账-' + world + '.json';
        root.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      }, 'j-main'), pick, button('从本机导入', () => pick.click(), 'j-link'),
      small('可选择本世界备份，或 0.10.2 的 an-shore-garden 文件。只读信笺、约定、随笔和胶囊正文与时间，同编号跳过。'));
  }
  return run(() => {
    clear();
    book = createJournal(localStorage, scope, world);
    entries = book.read();
    page = 1;
    list();
  });
}
