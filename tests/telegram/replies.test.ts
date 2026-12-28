import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUBBLE_DELAY_MAX_MS,
  BUBBLE_DELAY_MIN_MS,
  MAX_REPLY_BUBBLES,
  bubbleDelayMs,
  cutLongText,
  extractReplyQuote,
  parseReplyMarkers,
  planBubbleSends,
  planReplySends,
  splitReplyBubbles,
  stripReplyMarkers,
} from '../../src/ecosystem/telegram/replies.ts';

test('splitReplyBubbles：按空行分段，空串→空数组，CRLF 也认', () => {
  assert.deepEqual(splitReplyBubbles(''), []);
  assert.deepEqual(splitReplyBubbles('  \n  '), []);
  assert.deepEqual(splitReplyBubbles('hello'), ['hello']);
  assert.deepEqual(splitReplyBubbles('a\n\nb'), ['a', 'b']);
  assert.deepEqual(splitReplyBubbles('a\r\n\r\nb'), ['a', 'b']);
  assert.deepEqual(splitReplyBubbles('a\n \n b'), ['a', 'b']);
  assert.deepEqual(splitReplyBubbles('a\n\n\n\nb'), ['a', 'b']);
  assert.deepEqual(splitReplyBubbles('第一段\n\n第二段\n\n第三段'), ['第一段', '第二段', '第三段']);
});

test('每条 ≤4096 按 Unicode 码点：4096 个 emoji 一条，4097 个拆两条', () => {
  const exact = '😀'.repeat(4096);
  assert.deepEqual(splitReplyBubbles(exact), [exact]);
  const more = '😀'.repeat(4097);
  const parts = splitReplyBubbles(more);
  assert.equal(parts.length, 2);
  assert.equal(Array.from(parts[0]!).length, 4096);
  assert.equal(Array.from(parts[1]!).length, 1);
  assert.equal(parts.join(''), more);
});

test('单条超长无空行也要硬切，拼回去不丢字', () => {
  const raw = 'x'.repeat(9000);
  const chunks = cutLongText(raw);
  assert.deepEqual(chunks.map(chunk => Array.from(chunk).length), [4096, 4096, 808]);
  assert.equal(chunks.join(''), raw);
  assert.equal(splitReplyBubbles(raw).join(''), raw);
  for (const chunk of splitReplyBubbles(raw)) assert.ok(Array.from(chunk).length <= 4096);
});

test('>8 段：余下并入第 8 条；第 8 条仍超长继续拆（允许总数 >8，不丢内容）', () => {
  const paragraphs = Array.from({ length: 10 }, (_, i) => `p${i + 1}`);
  const bubbles = splitReplyBubbles(paragraphs.join('\n\n'));
  assert.equal(MAX_REPLY_BUBBLES, 8);
  assert.equal(bubbles.length, 8);
  assert.deepEqual(bubbles, [...paragraphs.slice(0, 7), 'p8\n\np9\n\np10']);

  const longText = [...Array.from({ length: 7 }, (_, i) => `s${i}`), 'b'.repeat(5000), 'tail-x', 'tail-y'].join('\n\n');
  const split = splitReplyBubbles(longText);
  assert.ok(split.length > 8);
  assert.ok(split.every(bubble => Array.from(bubble).length <= 4096));
  assert.ok(split.some(bubble => bubble.includes('tail-x')) && split.some(bubble => bubble.includes('tail-y')));
  assert.equal(split.join('').split('b').length - 1, 5000);
});

test('extractReplyQuote：默认不引用；显式写 [[quote]] 才去掉标记并要求引用', () => {
  assert.deepEqual(extractReplyQuote('普通回复'), { text: '普通回复', quote: false });
  assert.deepEqual(extractReplyQuote('[[quote]]收到'), { text: '收到', quote: true });
  assert.deepEqual(extractReplyQuote('先看 [[quote]] 再回 [[quote]]'), { text: '先看  再回 ', quote: true });
  assert.deepEqual(extractReplyQuote('[[quote]]'), { text: '', quote: true });
  assert.deepEqual(splitReplyBubbles(extractReplyQuote('[[quote]]').text), []);
});

test('extractReplyQuote：围栏代码块和行内代码里的示例原样保留，不触发引用；外面的标记仍生效', () => {
  const fenced = '看示例：\n\n```\n[[quote]] 不解析\n```';
  assert.deepEqual(extractReplyQuote(fenced), { text: fenced, quote: false });
  const inline = '在正文里写 `[[quote]]` 才会引用';
  assert.deepEqual(extractReplyQuote(inline), { text: inline, quote: false });
  assert.deepEqual(extractReplyQuote(`${fenced}\n\n[[quote]]真的引用`), {
    text: `${fenced}\n\n真的引用`,
    quote: true,
  });
  assert.deepEqual(extractReplyQuote(`${inline}，然后写：\n\n[[quote]]真的引用`), {
    text: `${inline}，然后写：\n\n真的引用`,
    quote: true,
  });
});

test('气泡间隔 2500–6000ms 的纯计算', () => {
  assert.equal(BUBBLE_DELAY_MIN_MS, 2500);
  assert.equal(BUBBLE_DELAY_MAX_MS, 6000);
  assert.equal(bubbleDelayMs(() => 0), 2500);
  assert.equal(bubbleDelayMs(() => 1), 6000);
  for (const value of [0.1, 0.5, 0.99]) {
    const delay = bubbleDelayMs(() => value);
    assert.ok(delay >= 2500 && delay <= 6000, `delay=${delay}`);
  }
});

test('parseReplyMarkers / stripReplyMarkers：五种标记都能认出', () => {
  const text = '看 [[img:a.png]] 和 [[file:b.pdf]] [[voice:c.ogg]] [[video:d.mp4]] [[sticker:开心]]';
  const markers = parseReplyMarkers(text);
  assert.deepEqual(markers.map(marker => `${marker.type}:${marker.value}`), ['img:a.png', 'file:b.pdf', 'voice:c.ogg', 'video:d.mp4', 'sticker:开心']);
  for (const marker of markers) assert.equal(text.slice(marker.start, marker.end), `[[${marker.type}:${marker.value}]]`);
  assert.equal(stripReplyMarkers(text).trim(), '看  和');
});

test('媒体组规则：同一段内连续 2 行及以上 [[img:]] → sendMediaGroup（≤10 张），单条 → sendPhoto，caption 取第一条行内文本', () => {
  assert.deepEqual(planBubbleSends('[[img:a.png]]'), [{ method: 'sendPhoto', path: 'a.png' }]);
  assert.deepEqual(planBubbleSends('[[img:a.png]]\n[[img:b.png]]'), [{ method: 'sendMediaGroup', paths: ['a.png', 'b.png'] }]);
  assert.deepEqual(planBubbleSends('两张图 [[img:a.png]]\n[[img:b.png]]\n[[img:c.png]]'), [
    { method: 'sendMediaGroup', paths: ['a.png', 'b.png', 'c.png'], caption: '两张图' },
  ]);

  const twelve = Array.from({ length: 12 }, (_, i) => `[[img:p${i}.png]]`).join('\n');
  assert.deepEqual(planBubbleSends(twelve), [
    { method: 'sendMediaGroup', paths: Array.from({ length: 10 }, (_, i) => `p${i}.png`) },
    { method: 'sendMediaGroup', paths: ['p10.png', 'p11.png'] },
  ]);

  // 11 张：尾块只剩 1 张 → sendPhoto（sendMediaGroup 不够 2 张会 RangeError）
  const eleven = Array.from({ length: 11 }, (_, i) => `[[img:p${i}.png]]`).join('\n');
  assert.deepEqual(planBubbleSends(eleven), [
    { method: 'sendMediaGroup', paths: Array.from({ length: 10 }, (_, i) => `p${i}.png`) },
    { method: 'sendPhoto', path: 'p10.png' },
  ]);

  // caption 只取第一条行内文本；其余行的文字另发，不丢
  assert.deepEqual(planBubbleSends('a [[img:p1.png]]\nb [[img:p2.png]]'), [
    { method: 'sendMediaGroup', paths: ['p1.png', 'p2.png'], caption: 'a' },
    { method: 'sendMessage', text: 'b' },
  ]);

  // 隔了文字就不算连续
  const separated = planBubbleSends('[[img:a.png]]\n文字\n[[img:b.png]]');
  assert.deepEqual(separated, [
    { method: 'sendPhoto', path: 'a.png' },
    { method: 'sendMessage', text: '文字' },
    { method: 'sendPhoto', path: 'b.png' },
  ]);
});

test('其他标记：file/voice/video/sticker 各成一步；夹在行里的文字另发 sendMessage', () => {
  assert.deepEqual(planBubbleSends('[[file:a.pdf]]'), [{ method: 'sendDocument', path: 'a.pdf' }]);
  assert.deepEqual(planBubbleSends('[[voice:a.ogg]]'), [{ method: 'sendVoice', path: 'a.ogg' }]);
  assert.deepEqual(planBubbleSends('[[video:a.mp4]]'), [{ method: 'sendVideo', path: 'a.mp4' }]);
  assert.deepEqual(planBubbleSends('[[sticker:开心]]'), [{ method: 'sendSticker', name: '开心' }]);
  assert.deepEqual(planBubbleSends('看\n[[img:a.png]]\n后面'), [
    { method: 'sendMessage', text: '看' },
    { method: 'sendPhoto', path: 'a.png' },
    { method: 'sendMessage', text: '后面' },
  ]);
});

test('planReplySends = 先拆气泡再逐条出步骤', () => {
  assert.deepEqual(planReplySends('hello'), [{ method: 'sendMessage', text: 'hello' }]);
  assert.deepEqual(planReplySends('第一段\n\n第二段'), [
    { method: 'sendMessage', text: '第一段' },
    { method: 'sendMessage', text: '第二段' },
  ]);
  assert.deepEqual(planReplySends('前文\n\n[[img:a.png]]\n[[img:b.png]]'), [
    { method: 'sendMessage', text: '前文' },
    { method: 'sendMediaGroup', paths: ['a.png', 'b.png'] },
  ]);
  assert.deepEqual(planReplySends('[[quote]]第一段\n\n第二段'), [
    { method: 'sendMessage', text: '第一段' },
    { method: 'sendMessage', text: '第二段' },
  ]);
});
