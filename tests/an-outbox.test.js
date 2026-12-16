import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../src/ecosystem/an/web/page.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('  var OUTBOX_PREFIX'), html.indexOf('  var memeData'));
const storage = () => Object.create({
  getItem(k) { return this[k] ?? null; }, setItem(k, v) { this[k] = v; }, removeItem(k) { delete this[k]; },
});
function view(localStorage, fetch, poll) {
  const actions = {};
  const ctx = {
    selectedWorld: 'fish', localStorage, fetch, poll, AbortController, setTimeout, clearTimeout,
    busy: false, send: {}, hint: {}, fishState: 'ok', log: {}, input: { value: '', focus() {} },
    autosize() {}, setFish() {}, toast() {}, crypto: globalThis.crypto,
    document: { documentElement: { dataset: { anScope: 'connection' } }, createElement: () => ({
      addEventListener(event, callback) { actions[this.textContent] = () => callback({ stopPropagation() {} }); },
    }) },
    bubble: () => ({ parentNode: { remove() {} } }),
    errorBubble: () => ({ parentNode: { remove() {} }, appendChild() {} }),
  };
  ctx.scope = 'connection:fish';
  runInNewContext(html.slice(html.indexOf('  var draftKey'), html.indexOf('  function autosize')) + source, ctx);
  return { ctx, actions };
}
test('an never reposts a lost receipt on reopen, including legacy drafts', async () => {
  for (const stage of ['ready', undefined]) {
    const store = storage();
    let calls = 0;
    const first = view(store, async () => { calls++; throw Error('lost'); });
    first.ctx.savePending({ id: 'a', at: Date.now(), text: '小船', stage });
    await first.ctx.flushOutbox();
    const next = view(store, async () => { calls++; throw Error('unexpected'); });
    await next.ctx.flushOutbox();
    assert.equal(calls, stage === 'ready' ? 1 : 0);
    next.ctx.input.value = '还有一条';
    next.actions['放回输入框']();
    assert.equal(next.ctx.input.value, '还有一条');
    assert.equal(next.ctx.loadOutbox().length, 1);
    next.ctx.input.value = '';
    next.actions['放回输入框']();
    assert.equal(next.ctx.input.value, '小船');
    assert.equal(next.ctx.loadOutbox().length, 0);
  }
});
test('an resumes a known receipt by id and keeps an unknown one for review', async () => {
  const store = storage();
  let posts = 0;
  const calls = [];
  const send = async () => { posts++; return { ok: true, json: async () => ({ id: 'job' }) }; };
  const first = view(store, send, async id => { calls.push(id); throw Error('offline'); });
  first.ctx.savePending({ id: 'b', at: Date.now(), text: '小鱼', stage: 'ready' });
  await first.ctx.flushOutbox();
  const next = view(store, send, async id => { calls.push(id); return 'unknown'; });
  await next.ctx.flushOutbox();
  assert.deepEqual(calls, ['job', 'job']);
  assert.equal(posts, 1);
  assert.equal(next.ctx.loadOutbox().length, 1);
  assert.ok(next.actions['放回输入框']);
});
test('an leaves input intact on overflow and storage failure', () => {
  const store = storage();
  const { ctx } = view(store);
  ctx.input.value = '🌊'.repeat(2001);
  ctx.submit();
  assert.equal(ctx.input.value, '🌊'.repeat(2001));
  store.setItem = () => { throw Error('quota'); };
  ctx.input.value = '留下来';
  ctx.submit();
  assert.equal(ctx.input.value, '留下来');
  assert.equal(ctx.loadOutbox().length, 0);
});

test('an only drops the review copy after reading the draft back', async () => {
  const store = storage();
  const { ctx, actions } = view(store);
  ctx.savePending({ id: 'lost', at: Date.now(), text: '把这封信留下', stage: 'posting' });
  await ctx.flushOutbox();
  const put = store.setItem;
  store.setItem = () => { throw Error('quota'); };
  actions['放回输入框']();
  assert.equal(ctx.input.value, '');
  assert.equal(view(store).ctx.loadOutbox()[0].text, '把这封信留下');
  store.setItem = () => {};
  actions['放回输入框']();
  assert.equal(ctx.loadOutbox().length, 1);
  store.setItem = put;
  store.setItem(ctx.draftKey, '另一页');
  actions['放回输入框']();
  assert.equal(ctx.loadOutbox().length, 1);
  assert.equal(store.getItem(ctx.draftKey), '另一页');
  let copied;
  ctx.copy = text => { copied = text; };
  actions['复制原文']();
  assert.equal(copied, '把这封信留下');
  store.removeItem(ctx.draftKey);
  actions['放回输入框']();
  const next = view(store).ctx;
  next.restoreDraft();
  assert.equal(next.input.value, copied);
  assert.equal(next.loadOutbox().length, 0);
});
