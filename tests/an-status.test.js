import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/ecosystem/an/web/world-status.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const snapshot = {
  worldId: 'sea', name: '鲸鲸', running: true, life: { status: 'running' },
  timeZone: 'Asia/Shanghai', now: '2026-12-15T16:30:00.000Z',
  budget: { today: { day: '2026-12-16', yuan: 2.73 } },
};

function mount(options = {}) {
  const events = new Map(), elements = new Map(), timers = new Set(), reads = [], writes = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, { addEventListener(name, fn) { events.set(id + ':' + name, fn); } });
    return elements.get(id);
  }
  const document = Object.assign(element('doc'), {
    documentElement: { dataset: { manageWorld: String(!!options.manage) } },
    getElementById: element, hidden: false,
  });
  const window = Object.assign(element('win'), { confirm: () => options.confirm !== false });
  const bind = runInNewContext(source + '\nbindWorldStatus', {
    document, window, AbortController,
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  });
  bind('sea', async (path, { signal }) => {
    reads.push({ path, signal });
    const data = options.read ? await options.read(reads.length) : snapshot;
    return { ok: true, json: async () => data };
  }, async (path, body) => {
    writes.push([path, JSON.stringify(body)]);
    return options.stop ? options.stop() : { ok: true };
  }, () => {});
  return {
    document, timers, reads, writes, emit: name => events.get(name)(),
    stop: () => events.get('world-status-stop:click')(),
    refresh: () => events.get('world-status-refresh:click')(),
    label: element('world-status-label'), cost: element('world-status-cost'), button: element('world-status-stop'),
  };
}

test('an reports local-day usage, never writes for read-only access and rejects another world', async () => {
  const page = mount({ read: n => n === 1 ? snapshot : n === 2
    ? { ...snapshot, now: '2026-12-16T17:00:00Z' }
    : { ...snapshot, worldId: 'land' } });
  await tick();
  assert.equal(page.reads[0].path, 'w/console/snapshot');
  assert.equal(page.label.textContent, '正在做事');
  assert.equal(page.cost.textContent, '今日 ¥2.73');
  assert.equal(page.button.hidden, true);
  await page.stop();
  assert.equal(page.writes.length, 0);
  await page.refresh();
  assert.equal(page.cost.textContent, '今日 ¥0.00');
  await page.refresh();
  assert.equal(page.label.textContent, '状态未知');
  assert.equal(page.cost.textContent, '点按重试');
});

test('an confirms stop once and retains the acknowledged state after the bridge goes away', async () => {
  const page = mount({ manage: true, read(n) { if (n > 1) throw Error(); return snapshot; } });
  await tick();
  assert.equal(page.button.hidden, false);
  await Promise.all([page.stop(), page.stop()]);
  await tick();
  assert.deepEqual(page.writes, [['stop', '{}']]);
  assert.equal(page.label.textContent, '停止已确认');
  assert.equal(page.button.hidden, true);
  await page.refresh();
  assert.equal(page.writes.length, 1);
});

test('an does not send a cancelled stop or retry a lost response', async () => {
  const cancelled = mount({ manage: true, confirm: false });
  const lost = mount({ manage: true, stop() { throw Error(); }, read(n) { if (n > 1) throw Error(); return snapshot; } });
  await tick();
  await cancelled.stop();
  await lost.stop();
  await tick();
  assert.equal(cancelled.writes.length, 0);
  assert.equal(lost.label.textContent, '停止未确认');
  await lost.stop();
  assert.equal(lost.writes.length, 1);
});

test('an cancels a hidden read, drops late data and releases the refresh timer', async () => {
  const late = Promise.withResolvers();
  const page = mount({ manage: true, read: n => n === 1 ? late.promise : { ...snapshot, running: false } });
  await page.refresh();
  assert.equal(page.reads.length, 1);
  page.document.hidden = true;
  page.emit('doc:visibilitychange');
  assert.ok(page.reads[0].signal.aborted);
  page.document.hidden = false;
  await page.emit('doc:visibilitychange');
  late.resolve(snapshot);
  await tick();
  assert.equal(page.label.textContent, '已停止');
  assert.equal(page.button.hidden, true);
  assert.equal(page.timers.size, 1);
  page.emit('win:pagehide');
  assert.equal(page.timers.size, 0);
  await page.emit('win:pageshow');
  await tick();
  assert.equal(page.reads.length, 3);
});
