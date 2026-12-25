import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isGroupAllowed,
  isOwner,
  isUserAllowed,
  normalizeTelegramId,
  telegramIdList,
  type TelegramAccessConfig,
} from '../../src/ecosystem/telegram/directory.ts';

test('allowUsers 行式名单：数组/多行文本、# 注释、行内备注都认，空名单谁都不收', () => {
  assert.deepEqual(telegramIdList(' 42 \n# 注释行\n43 小明\n\n'), ['42', '43']);
  assert.deepEqual(telegramIdList(['42', ' 43 ', '42']), ['42', '43']);
  assert.deepEqual(telegramIdList(undefined), []);
  assert.equal(normalizeTelegramId(' telegram:42 '), '42');

  assert.equal(isUserAllowed(42, { allowUsers: ['42', '43'] }), true);
  assert.equal(isUserAllowed('42', { allowUsers: '42\n43' }), true);
  assert.equal(isUserAllowed(44, { allowUsers: ['42'] }), false);
  assert.equal(isUserAllowed(42, {}), false, '没配 allowUsers = 空名单');
  assert.equal(isUserAllowed(undefined, { allowUsers: ['42'] }), false);
  assert.equal(isUserAllowed(42, { allowUsers: ['43'] }), false);
  assert.equal(isUserAllowed('telegram:42', { allowUsers: ['42'] }), true);
});

test('allowGroups 同一份名单收群 / 超级群 / 频道 id；ownerTelegramId 单独判定', () => {
  const config: TelegramAccessConfig = { allowGroups: ' -100123 \n -100555 ', ownerTelegramId: '42' };
  assert.equal(isGroupAllowed(-100123, config), true);
  assert.equal(isGroupAllowed('-100555', config), true, '频道 id 也写 allowGroups（§1.3）');
  assert.equal(isGroupAllowed(123, config), false);
  assert.equal(isGroupAllowed(undefined, config), false);
  assert.equal(isGroupAllowed(-100123, {}), false);

  assert.equal(isOwner('42', config), true);
  assert.equal(isOwner(42, { ownerTelegramId: '42' }), true);
  assert.equal(isOwner(43, config), false);
  assert.equal(isOwner(42, { ownerTelegramId: '' }), false);
  assert.equal(isOwner(undefined, config), false);
  assert.equal(isUserAllowed(42, { allowUsers: [], ownerTelegramId: '42' }), false, 'owner 不等于白名单，要收还得写 allowUsers');
});
