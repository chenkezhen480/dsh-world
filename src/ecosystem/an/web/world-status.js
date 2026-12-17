// Page-local controller. fetch already adds the selected world to relative URLs.
function bindWorldStatus(worldId, fetch, postWorld, toast, onChange) {
  const label = document.getElementById('world-status-label');
  const cost = document.getElementById('world-status-cost');
  const refresh = document.getElementById('world-status-refresh');
  const stop = document.getElementById('world-status-stop');
  const manage = document.documentElement.dataset.manageWorld === 'true';
  let timer, reading, writing = false, suspended = false, current, lastStop;

  function day(time, zone) {
    return new Intl.DateTimeFormat('sv-SE', {
      year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone
    }).format(new Date(time));
  }

  function render(snapshot) {
    const life = snapshot.life;
    const status = { running: '正在做事', idle: '空闲', cold: '休息中' };
    const spent = snapshot.budget?.today;
    let amount = '—';
    if (Number.isFinite(spent?.yuan) && spent.yuan >= 0 && snapshot.timeZone && snapshot.now) {
      const today = day(snapshot.now, snapshot.timeZone);
      if (spent.day === today) amount = '¥' + spent.yuan.toFixed(2);
      else if (/^\d{4}-\d\d-\d\d$/.test(spent.day) && spent.day < today) amount = '¥0.00';
    }
    current = snapshot;
    onChange?.(snapshot);
    lastStop = undefined;
    label.textContent = snapshot.running ? (status[life?.status] || '已开启') : '已停止';
    cost.textContent = '今日 ' + amount;
    stop.hidden = !manage || !snapshot.running;
    refresh.title = '点按更新 · ' + worldId;
  }

  function pause() {
    clearTimeout(timer);
    reading?.abort();
    reading = undefined;
  }

  async function update() {
    if (document.hidden || suspended || writing || reading) return;
    clearTimeout(timer);
    const request = reading = new AbortController();
    const timeout = setTimeout(() => request.abort(), 12000);
    try {
      const response = await fetch('w/console/snapshot', { cache: 'no-store', signal: request.signal });
      if (!response.ok) throw Error();
      const snapshot = await response.json();
      if (reading !== request) return;
      if (snapshot?.worldId !== worldId || typeof snapshot.running !== 'boolean') throw Error();
      render(snapshot);
    } catch {
      if (reading !== request) return;
      current = undefined;
      onChange?.(null);
      label.textContent = lastStop || '状态未知';
      cost.textContent = lastStop ? '请到 DSH 核对' : '点按重试';
      stop.hidden = true;
    } finally {
      clearTimeout(timeout);
      if (reading === request) {
        reading = undefined;
        timer = setTimeout(update, current?.life?.status === 'running' ? 15000 : 60000);
      }
    }
  }

  async function requestStop() {
    if (!manage || writing || !current?.running || suspended || document.hidden) return;
    if (!window.confirm('停止「' + (current.name || worldId) + '」的生活线？手机聊天可能断开，恢复请到 DSH 世界控制台。已执行的操作不会撤销。')) return;
    pause();
    writing = true;
    stop.disabled = true;
    label.textContent = '正在停止';
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 15000);
    try {
      const result = await postWorld('stop', {}, request.signal);
      if (result?.ok !== true) throw Error();
      lastStop = '停止已确认';
      toast('世界已确认停止，恢复请到 DSH 世界控制台');
    } catch {
      lastStop = '停止未确认';
      toast('未确认停止结果，请到 DSH 核对');
    } finally {
      clearTimeout(timeout);
      current = undefined;
      onChange?.(null);
      writing = false;
      stop.disabled = false;
      stop.hidden = true;
      label.textContent = lastStop;
      cost.textContent = '点按刷新';
      update();
    }
  }

  refresh.addEventListener('click', update);
  stop.addEventListener('click', requestStop);
  document.addEventListener('visibilitychange', () => document.hidden ? pause() : update());
  window.addEventListener('pagehide', () => { suspended = true; pause(); });
  window.addEventListener('pageshow', () => { if (suspended) { suspended = false; update(); } });
  update();
  return { update };
}
