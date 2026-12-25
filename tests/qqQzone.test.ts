import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { OneBotApiError } from '../src/ecosystem/qq-native/onebot-ws.ts';
import { createQzoneWatch, readQzone } from '../src/ecosystem/qq-native/qzone.ts';

test('空间只查登录号的近期说说，首尾页重叠去重、零编号、自己评论下的他人回复', async () => {
  const calls: string[] = [];
  const snapshot = await readQzone(async (action, args) => {
    calls.push(action);
    if (action === 'get_login_info') return { user_id: 11 };
    if (action === 'get_qzone_msg_list') {
      assert.deepEqual(args, { num: 3, pos: 0 });
      return { msglist: [{ tid: 'T', comment_num: 21 }] };
    }
    assert.equal(action, 'get_qzone_msg_detail');
    assert.equal(args.pos, calls.length - 3);
    const reply = { uin: 22, time: 100, comment_id: '0', content: 'private-text' };
    return { tid: 'T', comments: [
      { ...reply, uin: 11, replies: [reply] },
      { ...reply, comment_id: 1, replies: [{ ...reply, uin: 11 }] },
    ] };
  });
  assert.equal(calls.length, 4);
  assert.equal(snapshot.account, '11');
  assert.equal(snapshot.keys.length, 2);
  assert.ok(!JSON.stringify(snapshot).includes('private-text'));
  await assert.rejects(readQzone(async () => ({ user_id: 11 })), /缺少列表/);
});

test('空间监听默认无请求，初次和换号只建基线；合并唤醒，忙时保留，关闭后停止', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let wakes = 0, reads = 0, online = false, idle = false;
  let account = '11';
  const keys = ['old'];
  const watch = createQzoneWatch({
    online: () => online, read: async () => { reads++; return { account, keys }; },
    wake: async () => { if (idle) wakes++; return idle; },
    warn: message => assert.fail(message),
  });
  const advance = async (ms = 300_000) => { t.mock.timers.tick(ms); await tick(); };
  await advance();
  assert.equal(reads, 0);
  watch.restart(true);
  await advance(5000);
  assert.equal(reads, 0);
  online = true;
  await advance(30_000);
  assert.equal(reads, 1);
  assert.deepEqual(watch.news(), []);
  keys.push('a', 'b', 'b');
  await advance();
  assert.equal(wakes, 0);
  assert.match(watch.news()[0]!.text, /2 条/);
  idle = true;
  await advance();
  assert.equal(wakes, 1);
  await advance();
  assert.equal(wakes, 1);
  account = '22';
  keys.push('new-account');
  await advance();
  assert.equal(wakes, 1);
  watch.restart(false);
  const count = reads;
  await advance();
  assert.equal(reads, count);
  assert.deepEqual(watch.news(), []);
});

test('停用使在途读取失效；不支持时停止，临时错误退避且不回显接口原文', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warnings: string[] = [];
  let reads = 0, release!: () => void;
  const watch = createQzoneWatch({
    online: () => true,
    read: async () => {
      reads++;
      if (reads === 1) {
        await new Promise<void>(resolve => { release = resolve; });
        return { account: '42', keys: [] };
      }
      if (reads === 2) throw new Error('private-text');
      throw new OneBotApiError({ status: 'failed', retcode: 1404, wording: 'private-text' });
    },
    wake: async () => assert.fail('unexpected wake'),
    warn: value => warnings.push(value),
  });
  watch.restart(true);
  t.mock.timers.tick(5000);
  watch.restart(false);
  release();
  await tick();
  assert.equal(watch.status(), '未开启');
  watch.restart(true);
  t.mock.timers.tick(5000);
  await tick();
  t.mock.timers.tick(300_000);
  assert.equal(reads, 2);
  t.mock.timers.tick(300_000);
  await tick();
  t.mock.timers.tick(3_600_000);
  assert.equal(reads, 3);
  assert.equal(warnings.length, 2);
  assert.doesNotMatch(warnings.join(), /private-text/);
  assert.match(watch.status(), /不支持/);
});
