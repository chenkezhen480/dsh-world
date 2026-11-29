/* 小屋的低画质补丁。
 *
 * 由 index.js 在 room-lite 分支读出来塞进小屋页面的 </head> 之前，比 js/main.js 早执行。
 * 只改「手机上怎么画」，不碰她的世界、不改 dsh-world 的源码；原画质 w/room/ 完全不受影响。
 *
 * 两件事：
 *   1. devicePixelRatio 压到 1（原来按 min(dpr, 2) 画，手机上是 4~9 倍的像素）。
 *   2. 14 段动画视频改成「要播才下载」（原来首屏 6 MB + 14 个解码器）。
 */
(function () {
  'use strict';

  // ── 1. 像素比 ────────────────────────────────────────────────────────────
  // 手机 DPR 普遍 2.5~3，three.js 取 min(devicePixelRatio, 2) 铺像素，等于多画 4~9 倍。
  // 压到 1：手机屏上肉眼几乎看不出，填充率直接省一大截。
  try {
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      get: function () { return 1; },
    });
  } catch (error) { /* 有些内核不允许改写，那就退回原来的像素比，不报错 */ }

  // ── 2. 视频按需加载 ──────────────────────────────────────────────────────
  // sprite.js 里有一句「Fetch every clip up front」，一进小屋就把 14 个 <video> 全设上
  // src 并且 preload=auto：首屏 6 MB，还要同时占十来个解码器，安卓 WebView 扛不住会掉帧、
  // 黑帧，甚至让她的动画整体降级成一张立绘。
  //
  // 这里把 src 扣住不交给元素，等 play() 真被调用的那一刻才赋上去。
  // 由此带来的两个规范行为正好是我们要的：
  //   - 无 src 时设 currentTime，会记成「默认起播位置」，等媒体加载后自动 seek 过去；
  //   - 无 src 时 requestVideoFrameCallback 不会回调，她那边就继续显示立绘，不会出现空帧。
  try {
    var proto = HTMLMediaElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'src');
    if (desc && typeof desc.get === 'function' && typeof desc.set === 'function') {
      var held = new WeakMap();      // 元素 -> 还没赋上去的地址
      var applied = new WeakSet();   // 已经真赋过的元素
      Object.defineProperty(proto, 'src', {
        configurable: true,
        enumerable: desc.enumerable,
        get: function () {
          return applied.has(this) ? desc.get.call(this) : (held.get(this) || '');
        },
        set: function (value) {
          var url;
          try { url = new URL(String(value), document.baseURI).href; } catch (error) { url = String(value); }
          held.set(this, url);
          this.removeAttribute('src');   // 关键：不落到元素上，浏览器就不会开始下载
        },
      });
      var play = proto.play;
      proto.play = function () {
        var url = held.get(this);
        if (url && !applied.has(this)) {
          applied.add(this);
          desc.set.call(this, url);      // 真要播了，这时候才让浏览器去拿这一段
        }
        return play.apply(this, arguments);
      };
    }
  } catch (error) { /* 扣不住就按原样全量加载，只是慢一点，不影响能看 */ }
})();