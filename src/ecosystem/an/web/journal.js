// Local entries never enter World until the user confirms the exact message.
function createJournal(storage, scope, world, clock = Date.now) {
  const key = 'an.journal.v1:' + scope + ':' + world;
  const types = { draft: '信笺', date: '约定', post: '随笔', capsule: '胶囊' };
  const timed = kind => kind === 'date' || kind === 'capsule';
  const length = text => Array.from(text).length;
  const pad = value => String(value).padStart(2, '0');
  const offsetAt = at => -new Date(at).getTimezoneOffset();
  const hidden = item => item.kind === 'capsule' && item.at > clock();
  function timestamp(at, offset = offsetAt(at)) {
    const abs = Math.abs(offset);
    const local = new Date(at + offset * 60000).toISOString().slice(0, 16);
    return local.replace('T', ' ') + ' UTC' + (offset < 0 ? '-' : '+') + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
  }
  function day(at) {
    const date = new Date(at);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  }
  function relative(at) {
    const days = day(at) - day(clock());
    return days === 0 ? '今天' : days === 1 ? '明天' : days === -1 ? '昨天'
      : days > 0 ? '还有 ' + days + ' 天' : '已过去 ' + (-days) + ' 天';
  }
  function normalize(value) {
    if (!value || typeof value.kind !== 'string' || !Object.prototype.hasOwnProperty.call(types, value.kind) ||
        typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.id) ||
        typeof value.text !== 'string' || !value.text.trim() || length(value.text.trim()) > 3000 ||
        !Number.isSafeInteger(value.at) || value.at < 1 || value.at > 253402214399999 ||
        (value.offset !== undefined && (!Number.isInteger(value.offset) || Math.abs(value.offset) > 840))) {
      throw Error('记录格式、时间或正文长度有误，原有手账未修改');
    }
    return { kind: value.kind, id: value.id, at: value.at, text: value.text.trim(),
      offset: value.offset ?? offsetAt(value.at) };
  }
  function decode(raw, importing = false) {
    const data = JSON.parse(raw);
    const legacy = importing && data && !data.format && data.decor && typeof data.decor === 'object';
    if (!data || !Array.isArray(data.entries) || data.entries.length > 2000 ||
        (!legacy && (data.format !== 'an-journal-1' || data.world !== world))) {
      throw Error('请使用当前世界的手账备份，或旧版 an-shore-garden 文件');
    }
    const entries = data.entries.filter(e => !legacy || !['star', 'dream', 'visit'].includes(e?.kind)).map(normalize);
    if (new Set(entries.map(e => e.id)).size !== entries.length) throw Error('备份有重复编号，未导入');
    return { entries, legacy: !!legacy, skipped: data.entries.length - entries.length };
  }
  let original;
  function read() {
    try {
      const raw = storage.getItem(key);
      const entries = raw === null ? [] : decode(raw).entries;
      original = raw;
      return entries;
    } catch {
      throw Error('本机手账暂时无法读取。请检查浏览器存储，原数据已保留。');
    }
  }
  function encode(entries) {
    return JSON.stringify({ format: 'an-journal-1', world, entries });
  }
  function commit(entries) {
    if (entries.length > 2000) throw Error('最多保存 2000 条，先导出备份再整理吧');
    if (storage.getItem(key) !== original) throw Error('另一页更新了手账，请先保留正文，再重新打开手账');
    const raw = encode(entries);
    try { storage.setItem(key, raw); }
    catch { throw Error('未能保存，请先复制正文，再检查设备空间'); }
    original = raw;
  }
  function create(kind, text, localTime) {
    if (!text.trim() || length(text.trim()) > 3000) throw Error('请填写 1 至 3000 字');
    const at = timed(kind) ? new Date(localTime).getTime() : clock();
    if (!Number.isFinite(at) || (timed(kind) && (typeof localTime !== 'string' || timestamp(at).slice(0, 16) !== localTime.replace('T', ' ').slice(0, 16)))) {
      throw Error('请填写有效的当地日期和时间');
    }
    if (kind === 'capsule' && at <= clock()) throw Error('请选择未来的开启时间');
    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
    return normalize({ kind, id, at, text });
  }
  function invitation(item, text = item.text) {
    if (hidden(item)) throw Error('还没到拆封时间');
    const subject = item.kind === 'date' ? '一个约定（' + timestamp(item.at, item.offset) + '）'
      : item.kind === 'draft' ? '一封信' : item.kind === 'post' ? '一篇随笔' : '一枚已经打开的时间胶囊';
    const prefix = '我想和你分享' + subject + '。\n';
    const body = text.trim();
    const limit = 2000 - length(prefix);
    return { prefix, limit, text: prefix + body, ready: !!body && length(body) <= limit };
  }
  function merge(entries, raw) {
    const data = decode(raw, true);
    const ids = new Set(entries.map(e => e.id));
    const fresh = data.entries.filter(e => !ids.has(e.id));
    return { entries: [...fresh, ...entries], added: fresh.length, skipped: data.entries.length - fresh.length + data.skipped, legacy: data.legacy };
  }
  return { types, timed, length, hidden, timestamp, relative, read, commit, create, invitation, merge, encode, key };
}
