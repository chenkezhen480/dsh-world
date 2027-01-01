// The server window admits a recent event. The separate playback clock runs only after arrival.
import { PLACES } from "cottage/js/places.js";
import { clockText } from "cottage/js/state.js";

const FRESH_MS = 20000, PLAY_MS = 20000;
// A committed action takes place at the saved location. A missing pot, crop or
// clothesline by itself is never evidence that an action just took place.
const deeds = {
  eat: [['table', 'kitchen'], 'eat', '用餐'], cook: [['kitchen'], 'wipe', '做饭'],
  plant: [['garden'], 'wipe', '种菜'], water: [['garden'], 'wipe', '浇水'],
  harvest: [['garden'], 'wipe', '收菜'], hang: [['line'], 'wipe', '晾衣服'],
  collect: [['line'], 'wipe', '收衣服'],
  flowers: [Object.keys(PLACES).filter(id => PLACES[id].plot), 'wipe', '种花'],
};
function validDeed(kind, spot, life) {
  return Object.hasOwn(deeds, kind) && deeds[kind][0].includes(spot) &&
    !(kind === 'eat' && spot === 'table' && life.tablePreset === 'studio');
}
const ACTIONS = {
  chat: [null, 'look', '回消息'], phone: [null, 'look', '查看手机'],
  reading: ['sofa', 'read', '阅读小说'], listening: ['sofa', 'hum', '听歌分析'],
  computer: ['desk', 'code', '使用电脑'], writing: ['desk', 'code', '编辑文件'],
  image: ['desk', 'look', '检查图片'], video: ['desk', 'look', '处理视频'],
};

function destination(kind, at, life) {
  if (kind === 'image' && life.tablePreset === 'studio') return 'table';
  if ((kind === 'reading' || kind === 'listening') && (at === 'bench' || at === 'swing')) return at;
  return ACTIONS[kind][0] ?? at;
}

// Accept a short, ordered prefix only when its final deed agrees with the current save.
function sequence(signal, life, now) {
  const { previous, seq, until } = signal;
  if (!Number.isSafeInteger(seq) || seq < 1 || !fresh(until, now) ||
      signal.spot !== life.at || !validDeed(signal.kind, signal.spot, life)) return [];
  const batch = [];
  if (Array.isArray(previous)) {
    for (const item of previous.slice(-3)) {
      if (!item || !Number.isSafeInteger(item.seq) || item.seq <= (batch.at(-1)?.seq ?? 0) ||
          item.seq >= seq || item.until < (batch.at(-1)?.until ?? 0) || item.until > until ||
          !fresh(item.until, now) || !validDeed(item.kind, item.spot, life)) continue;
      batch.push(item);
    }
  }
  return [...batch, signal];
}
const fresh = (until, now) => Number.isSafeInteger(until) && until > now && until <= now + FRESH_MS;

// Page-local only. The queue moves the character, never the save or the notebook.
export function createObserver() {
  let saved, at, action, latest = 0, serial = 0;
  const admitted = new Set(), waiting = [];
  function cancel() {
    if (action?.seq) at = saved?.at;
    action = undefined;
    waiting.length = 0;
  }
  function reset() { cancel(); latest = serial = 0; admitted.clear(); }
  function read(state, now, settled, stove = 'kitchen') {
    const life = state.life;
    if (!life || !Object.hasOwn(PLACES, life.at)) {
      reset();
      saved = at = undefined;
      return { text: { away: '暂时离开', work: '在忙', idle: '闲暇时光', rest: '休息中' }[state.her] };
    }
    if (life.seed !== saved?.seed || latest > now + FRESH_MS) { reset(); at = life.at; }
    const signal = life.activity;
    const batch = signal?.seq !== undefined ? sequence(signal, life, now) : [];
    const moved = !saved || life.seed !== saved.seed || life.at !== saved.at || life.since !== saved.since;
    const tail = waiting.at(-1) ?? action;
    // A new destination is part of the same trip only when the server confirms the overlap.
    const linked = tail?.seq && batch.some(d => d.seq === tail.seq && d.until === tail.until);
    if ((moved && !linked) || (!signal && tail?.until > now)) {
      cancel();
      at = life.at;
    }
    if (moved) saved = { seed: life.seed, at: life.at, since: life.since };
    if (batch.length) {
      const unseen = batch.filter(d => d.until > latest || (d.until === latest && d.seq > serial));
      if (unseen.length && !linked) cancel();
      for (const d of unseen) {
        const entry = { kind:d.kind, spot:d.spot, until:d.until, seq:d.seq };
        if (!action) action = entry;
        else {
          waiting.push(entry);
          if (waiting.length > 3) waiting.shift();
        }
        latest = d.until;
        serial = d.seq;
      }
    } else if (signal && signal.seq === undefined && fresh(signal.until, now)) {
      // Older single-event snapshots and independent Worker/desktop poses remain supported.
      const deed = Object.hasOwn(deeds, signal.kind);
      if ((deed ? signal.spot === life.at && validDeed(signal.kind, signal.spot, life) : Object.hasOwn(ACTIONS, signal.kind)) &&
          (signal.until > latest || (deed && signal.until === latest && !admitted.has(signal.kind)))) {
        if (signal.until !== latest) admitted.clear();
        admitted.add(signal.kind);
        latest = signal.until;
        if (signal.kind !== 'chat' || !action || action.kind === 'chat') {
          cancel();
          at = deed ? signal.spot : destination(signal.kind, at, life);
          action = { kind:signal.kind, spot:deed ? at : undefined, until:latest };
        }
      }
    }
    // Keep the normal animation clock. When another deed waits, hand off after a short beat.
    const deadline = () => {
      if (!action.end || !waiting.length) return action.end;
      return action.end - PLAY_MS + (action.kind === 'eat' ? 8000 : 5000);
    };
    while (action && (deadline() <= now || (action.spot && !validDeed(action.kind, action.spot, life)))) {
      const deed = action.spot;
      action = waiting.shift();
      if (!action && deed) at = life.at;
    }
    if (action) {
      if (action.spot) at = action.spot;
      const [, defaultClip, label] = action.spot ? deeds[action.kind] : ACTIONS[action.kind];
      const clip = action.kind === 'eat' && at === 'table' ? 'noodle' : defaultClip;
      if (settled === (action.kind === 'cook' ? stove : at)) action.end ??= now + PLAY_MS;
      const moving = action.end === undefined;
      const goal = at === 'table' && life.tablePreset === 'studio' ? '画桌' : PLACES[at].name;
      return { at, kind: action.kind, clip, moving, until: action.end,
        ...(waiting.length ? { nextAt:deadline(), remaining:waiting.length } : {}),
        text: moving ? '前往' + goal : '刚刚 · ' + label };
    }
    if (at === 'table' && life.tablePreset === 'studio') return { at, clip: 'look', text: '画桌' };
    return { at, text: PLACES[at].name + (state.her === 'work' ? ' · 在忙' : '') };
  }
  return { read, cancel };
}

export function notebook(life, timeZone) {
  if (!life) return { pot: '—', crop: '—', laundry: '—', source: '—' };
  const { pot, crop, laundry, weatherSource: source } = life;
  const stage = { sprout: '刚发芽', growing: '生长中', ripe: '可收获' };
  return {
    pot: !pot ? '灶上空着' : pot.dish + ' · ' + (pot.ready ? '可以开饭了' : clockText(pot.readyAt, timeZone) + ' 出锅'),
    crop: !crop ? '还没播种' : crop.name + ' · ' + (crop.thirsty ? '需要浇水' : stage[crop.stage] ?? '已播种'),
    laundry: !laundry ? '空着' : laundry.dry ? '已经干了' : laundry.dryAt ? '预计 ' + clockText(laundry.dryAt, timeZone) + ' 晾干' : '雨中 · 等待放晴',
    source: source?.mode === 'city' && source.current?.observation ? source.city + (source.error ? ' · 缓存实况' : ' · 城市实况')
      : source?.reason === 'loading' || source?.reason === 'locating' ? '更新中'
      : source?.mode === 'unavailable' || source?.mode === 'city' ? '暂无天气'
      : source?.mode === 'simulated' ? '本地模拟' : source?.mode === 'manual' ? '手动指定' : '小屋天气',
  };
}
