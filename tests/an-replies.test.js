import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const page = readFileSync(new URL('../src/ecosystem/an/web/page.html', import.meta.url), 'utf8');
function section(first, next) {
  const start = page.indexOf(first);
  const end = page.indexOf(next, start + 1);
  assert.ok(start >= 0 && end > start, first);
  return page.slice(start, end);
}
const storage = () => {
  const map = new Map();
  return {
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: k => map.delete(k),
  };
};
function open(localStorage) {
  const timers = new Set(), shown = [];
  let clear;
  const ctx = {
    localStorage, selectedWorld: 'home',
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    paint(text) { shown.push(text); return {}; },
    window: { confirm: () => true, addEventListener() {} },
    document: { documentElement: { dataset: { anScope: 'scope' } }, getElementById: () => ({ addEventListener(_, fn) { clear = fn; } }) },
    busy: false, reviewRow: null, loadOutbox: () => [],
    toast() {}, log: { replaceChildren() { shown.length = 0; } },
  };
  runInNewContext([
    section('  var scope = document.documentElement.dataset.anScope', '  function hhmm'),
    section('  function bubble(', '  function restoreHistory'),
    section('  function splitSpeech(', '  function notifyAway('),
    section('  function sayAll(', '  function errorBubble('),
    section("  document.getElementById('b-clear').addEventListener", '  // 表情面板'),
  ].join('\n'), ctx);
  function finish() {
    for (const fn of timers) { timers.delete(fn); fn(); }
  }
  return { ctx, shown, clear, finish, saved: () => Array.from(ctx.loadHistory(), x => x.text) };
}
const parts = Array.from({length:5}, (_,i) => i + '海上的灯塔'.repeat(7) + '。');
test('an saves every reply segment before the first animation, only once and in order', () => {
  const store = storage();
  const a = open(store);
  a.ctx.sayAll(parts.join('\n'));
  assert.deepEqual(a.shown, parts.slice(0, 1));
  assert.deepEqual(open(store).saved(), parts);
  a.finish();
  assert.deepEqual(a.shown, parts);
  assert.deepEqual(a.saved(), parts);
});
test('an clearing chat cancels playback without resurrecting the tail', () => {
  const a = open(storage());
  a.ctx.sayAll(parts.join('\n'));
  a.clear();
  a.ctx.sayAll('重新开始');
  a.finish();
  assert.deepEqual(a.shown, ['重新开始']);
  assert.deepEqual(a.saved(), ['重新开始']);
});
test('an finishes previous bubbles before a new message', () => {
  const a = open(storage());
  a.ctx.sayAll(parts.join('\n'));
  a.ctx.bubble('收到', true);
  a.finish();
  assert.deepEqual(a.shown, [...parts, '收到']);
  assert.deepEqual(a.shown, a.saved());
});
test('an remembers a world only for its connection and honors explicit URLs', () => {
  const localStorage = storage();
  localStorage.setItem('an.world', 'old');
  function visit(anScope, world, query='') {
    let redirect;
    const ctx = { localStorage, URL, document: {documentElement:{dataset:{anScope,world}}},
      location: { href:'https://example.invalid/chat'+query, replace:href=>{ redirect=new URL(href).searchParams.get('world'); } } };
    runInNewContext('(function(){'+section('  var WORLD_KEY', '  // 现场诊断')+'})()',ctx);
    return redirect;
  }
  assert.equal(visit('A','home'),undefined);
  visit('A','sea','?world=sea');
  assert.equal(visit('B','home'),undefined);
  assert.equal(visit('A','home'),'sea');
  assert.equal(visit('A','home','?world=home'),undefined);
  assert.equal(visit('A','home'),undefined);
});

test('an stale tab cannot write back history cleared in another tab', () => {
  const store = storage();
  const a = open(store);
  a.ctx.sayAll(parts.join('\n'));
  open(store).clear();
  a.finish();
  a.ctx.bubble('新的一页', true);
  assert.deepEqual(a.saved(), ['新的一页']);
});

test('an leaves unreadable history untouched while still showing the reply', () => {
  const store = storage();
  store.setItem('anHistory:scope:home', '{');
  const a = open(store);
  a.ctx.sayAll('晚安');
  assert.deepEqual(a.shown, ['晚安']);
  assert.equal(store.getItem('anHistory:scope:home'), '{');
});
