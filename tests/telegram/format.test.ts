import assert from 'node:assert/strict';
import test from 'node:test';
import { formatTelegramText } from '../../src/ecosystem/telegram/format.ts';

test('Telegram 出站：常用微信表情换成 Unicode，未知或代码内方括号原样保留', () => {
  assert.equal(formatTelegramText('[偷笑]晚安[月亮] [不存在]'), '🤭晚安🌙 [不存在]');
  assert.equal(formatTelegramText('看 `[偷笑]` 和 ```js\nconst x="[月亮]";\n``` 与 https://x.test/[偷笑]'), '看 `[偷笑]` 和 ```js\nconst x="[月亮]";\n``` 与 https://x.test/[偷笑]');
  assert.equal(formatTelegramText('没有表情'), '没有表情');
});
