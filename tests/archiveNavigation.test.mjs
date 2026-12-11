import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('archive turn and relation navigation do not inherit discovery filters', async () => {
  const hooks = [], queries = [];
  let at = 0, loaded;
  const react = {
    createElement: (type, props, ...children) => ({type, props, children}),
    useState(init) {
      const i = at++;
      if (!(i in hooks)) hooks[i] = init;
      return [hooks[i], value => { hooks[i] = value; }];
    },
    useRef(current) { return hooks[at++] ??= { current }; },
  };
  const fromUser = {kind: 'conversation', sourceId: 'chat', ref: 'request', turnId: 'round', excerpt: '芒果'};
  const reply = { ...fromUser, ref: 'reply', excerpt: '答复' };
  const diary = {kind: 'diary', sourceId: 'diary', ref: 'linked', excerpt: '关联文件'};
  runInNewContext(readFileSync('client/index.js', 'utf8'), {
    window: { __ModuleLoader__: { load: entry => { loaded = entry; } } },
    fetch: async url => {
      const q = Object.fromEntries(new URL(url, 'http://test').searchParams);
      queries.push(q);
      let items = q.linkedTo ? [diary] : q.turnId ? [fromUser, reply] : [fromUser];
      if (q.sourceId) items = items.filter(item => item.sourceId === q.sourceId);
      if (q.role) items = items.filter(item => item === fromUser);
      if (q.query) items = items.filter(item => item.excerpt.includes(q.query));
      return { ok: true, json: async () => ({ items, nextCursor: q.turnId && !q.cursor ? 'next-turn-page' : null, coverage: { state: 'ready' } }) };
    },
  });
  const render = loaded.factory(() => react).__test('test').MemorySearch;
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes) :
    node && typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : [];
  const all = () => { at = 0; return nodes(render({ zone: 'UTC' })); };
  const byLabel = label => all().find(el => el.props?.['aria-label'] === label);
  const click = async label => {
    const el = all().find(el => el.type === 'button' && el.children[0] === label);
    assert.ok(el, label);
    el.props.onClick();
    await new Promise(resolve => setImmediate(resolve));
  };
  const visible = text => all().some(el => el.children.includes(text));
  byLabel('关键词').props.onChange({ target: { value: '芒果' } });
  byLabel('发言方').props.onChange({ target: { value: 'user' } });
  all().find(el => el.type === 'form').props.onSubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  await click('只看这个来源');
  const discovery = { query: '芒果', role: 'user', sourceId: 'chat', limit: '20' };
  assert.deepEqual(queries.at(-1), discovery);
  await click('同一轮');
  const turn = { turnId: 'round', order: 'oldest', limit: '20' };
  assert.deepEqual(queries.at(-1), turn);
  assert.ok(visible('答复'));
  await click('更多');
  assert.deepEqual(queries.at(-1), { ...turn, cursor: 'next-turn-page' });
  await click('看关联');
  assert.deepEqual(queries.at(-1), { linkedTo: 'request', limit: '20' });
  assert.ok(visible('关联文件'));
  await click('返回查找结果');
  assert.deepEqual(queries.at(-1), discovery);
  assert.equal(byLabel('发言方').props.value, 'user');
  assert.equal(byLabel('关键词').props.value, '芒果');
});
