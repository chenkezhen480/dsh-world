// 新小屋 · 书桌手机 · 主屏（phone-home.js）
//
// 契约（与 phone-shell.js 对齐）：
//   import { mountHome } from './phone-home.js';
//   const cleanup = mountHome(host, { onOpenMail });
//   - host: 外壳提供的 .dsh-phone-screen（确定高度、约 300×630 的可用屏）
//   - 本模块清空 host 旧内容、写入主屏、host.dataset.phoneView = 'home'
//   - 「信」是唯一可交互元素：真实 <button data-phone-app="mail" data-phone-autofocus>
//     点击 / Enter / Space 都只调用一次 onOpenMail()
//   - 返回幂等 cleanup：清 interval / 事件监听；不擅自清空 host，可安全重复挂载
//
// 约束：全部自绘（内嵌 CSS + inline SVG），无外部图片 / 字体 / 脚本 / 网络请求；
// 无常驻 keyframe 动画、无定时位移动效；时间取本机 new Date()，每 30s 刷新一次。
// 样式只注入 <style id="dsh-phone-home-style">，所有选择器以 .dsh-phone-home 限定。

const STYLE_ID = 'dsh-phone-home-style';
const VIEW = 'home';
const CLOCK_REFRESH_MS = 30000;

// 同一 host 重复 mount 时，先收掉上一次的计时器/监听，避免叠加。
const ACTIVE_MOUNTS = new WeakMap();

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

/* ------------------------------------------------------------------ style */

const CSS = `
.dsh-phone-home {
  --ph-cream: #fff6ea;
  --ph-cream-soft: #f9e7da;
  --ph-ink: #55304a;
  --ph-rose: #a63a58;
  --ph-rose-soft: #d96b83;
  --ph-gold: #f2cd85;
  --ph-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  --ph-serif: "Palatino Linotype", "Book Antiqua", Palatino, "Iowan Old Style", "Times New Roman", "Songti SC", "STSong", "SimSun", Georgia, serif;
  --ph-hand: "Kaiti SC", "STKaiti", "KaiTi", "Songti SC", "STSong", "SimSun", "Palatino Linotype", serif;
  position: relative;
  width: 100%;
  height: 100%;
  flex: 1 1 auto;
  align-self: stretch;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
  border-radius: inherit;
  background: #2a1f42;
  color: var(--ph-cream);
  font-family: var(--ph-sans);
  line-height: 1.5;
  text-align: center;
  isolation: isolate;
  container-type: size;
  container-name: dsh-phone;
  -webkit-font-smoothing: antialiased;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
  -webkit-user-select: none;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}
.dsh-phone-home::-webkit-scrollbar { width: 0; height: 0; display: none; }
.dsh-phone-home *,
.dsh-phone-home *::before,
.dsh-phone-home *::after { box-sizing: border-box; }

/* 舞台：壁纸与纸面遮罩铺满整张主屏；内容溢出时随滚动一起变长，不会露底。 */
.dsh-phone-home .dsh-phone-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 100%;
  isolation: isolate;
}
.dsh-phone-home .dsh-phone-wallpaper {
  position: absolute;
  inset: 0;
  z-index: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.dsh-phone-home .dsh-phone-wash {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background:
    radial-gradient(115% 62% at 50% 40%, rgba(23, 13, 40, 0) 46%, rgba(23, 13, 40, .36) 100%),
    linear-gradient(180deg, rgba(20, 12, 36, .5) 0%, rgba(20, 12, 36, .16) 13%, rgba(20, 12, 36, 0) 28%),
    linear-gradient(0deg, rgba(14, 9, 26, .52) 0%, rgba(14, 9, 26, .18) 9%, rgba(14, 9, 26, 0) 22%);
}

/* 所有尺寸以「屏高」为基准（容器查询单位），300×630 / 360×740 / 260×520 都一屏装下。 */
.dsh-phone-home .dsh-phone-inner {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  width: 100%;
  min-height: 100%;
  padding: 13px 18px 16px;
  --ph-pad-t: 13px;
  --ph-pad-x: 18px;
  --ph-pad-b: 16px;
  --ph-clock: 60px;
  --ph-tile: 108px;
  --ph-date: 12.5px;
  --ph-greet: 13px;
  --ph-label: 19px;
  --ph-note: 11px;
  --ph-icon: 13px;
}
@supports (height: 1cqh) {
  .dsh-phone-home .dsh-phone-inner {
    --ph-pad-t: clamp(10px, 2.1cqh, 16px);
    --ph-pad-x: clamp(14px, 6cqw, 22px);
    --ph-pad-b: clamp(12px, 2.8cqh, 20px);
    --ph-clock: clamp(38px, 9.8cqh, 64px);
    --ph-tile: clamp(74px, 17.2cqh, 116px);
    --ph-date: clamp(11px, 2.05cqh, 14px);
    --ph-greet: clamp(11px, 2.2cqh, 15px);
    --ph-label: clamp(15px, 3cqh, 21px);
    --ph-note: clamp(10px, 1.72cqh, 12px);
    --ph-icon: clamp(12px, 2.1cqh, 14px);
  }
}

/* ---------------- status bar ---------------- */
.dsh-phone-home .dsh-phone-status {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 18px;
  padding: 0 2px;
}
.dsh-phone-home .dsh-phone-status-time {
  font-family: var(--ph-sans);
  font-size: var(--ph-icon);
  font-weight: 600;
  font-style: normal;
  line-height: 1;
  letter-spacing: .035em;
  font-variant-numeric: tabular-nums;
  color: var(--ph-cream);
  text-shadow: 0 1px 7px rgba(16, 9, 30, .55);
  white-space: nowrap;
}
.dsh-phone-home .dsh-phone-status-icons {
  display: inline-flex;
  align-items: center;
  gap: clamp(4px, 1.7cqw, 6px);
  color: var(--ph-cream);
  filter: drop-shadow(0 1px 3px rgba(16, 9, 30, .45));
}
.dsh-phone-home .dsh-phone-icon { display: block; flex: none; overflow: visible; }
.dsh-phone-home .dsh-phone-icon-signal { width: calc(var(--ph-icon) * 1.42); height: var(--ph-icon); }
.dsh-phone-home .dsh-phone-icon-wifi { width: calc(var(--ph-icon) * 1.29); height: var(--ph-icon); }
.dsh-phone-home .dsh-phone-icon-battery { width: calc(var(--ph-icon) * 2); height: var(--ph-icon); }

/* ---------------- clock / date / greeting ---------------- */
.dsh-phone-home .dsh-phone-main {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  width: 100%;
}
.dsh-phone-home .dsh-phone-intro {
  flex: none;
  padding-top: clamp(9px, 3.1cqh, 23px);
  text-align: center;
}
.dsh-phone-home .dsh-phone-date {
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: .6em;
  font-family: var(--ph-sans);
  font-size: var(--ph-date);
  font-weight: 500;
  line-height: 1.55;
  letter-spacing: .14em;
  color: #fbeadf;
  text-shadow: 0 1px 9px rgba(16, 9, 30, .6);
  white-space: nowrap;
}
.dsh-phone-home .dsh-phone-date-dot {
  display: inline-block;
  width: 3.5px;
  height: 3.5px;
  border-radius: 50%;
  background: var(--ph-gold);
  box-shadow: 0 0 6px rgba(242, 205, 133, .65);
  transform: translateY(-.02em);
  flex: none;
}
.dsh-phone-home .dsh-phone-clock {
  display: block;
  margin: 0 auto;
  font-family: var(--ph-serif);
  font-size: var(--ph-clock);
  font-weight: 500;
  line-height: .98;
  letter-spacing: .012em;
  font-variant-numeric: lining-nums tabular-nums;
  color: #fff8ee;
  text-shadow: 0 3px 24px rgba(15, 8, 28, .58), 0 1px 2px rgba(15, 8, 28, .4);
  white-space: nowrap;
}
.dsh-phone-home .dsh-phone-greet {
  margin: clamp(4px, 1cqh, 8px) 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: .62em;
  font-family: var(--ph-sans);
  font-size: var(--ph-greet);
  font-weight: 500;
  line-height: 1.5;
  letter-spacing: .16em;
  color: #fae9dc;
  text-shadow: 0 1px 9px rgba(16, 9, 30, .58);
  white-space: nowrap;
}
.dsh-phone-home .dsh-phone-greet::before,
.dsh-phone-home .dsh-phone-greet::after {
  content: "";
  flex: none;
  width: 3.6px;
  height: 3.6px;
  border-radius: .6px;
  background: var(--ph-gold);
  transform: rotate(45deg);
  box-shadow: 0 0 7px rgba(242, 205, 133, .6);
}

/* ---------------- 信 App（唯一交互） ---------------- */
.dsh-phone-home .dsh-phone-apps {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 0 0 clamp(4px, 2.2cqh, 16px);
}
.dsh-phone-home .dsh-phone-mail {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  margin: 0;
  padding: 6px 10px 6px;
  border: 0;
  border-radius: 34px;
  background: none;
  color: inherit;
  font: inherit;
  line-height: inherit;
  text-align: center;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-appearance: none;
  appearance: none;
  -webkit-tap-highlight-color: transparent;
}
.dsh-phone-home .dsh-phone-mail:focus { outline: none; }
.dsh-phone-home .dsh-phone-mail-tile {
  position: relative;
  display: grid;
  place-items: center;
  width: var(--ph-tile);
  height: var(--ph-tile);
  border-radius: 31%;
  background: radial-gradient(130% 122% at 26% 14%, #fff4ec 0%, #ffd9db 27%, #f9b4c3 60%, #e983a3 100%);
  box-shadow:
    inset 0 0 0 1.5px rgba(255, 248, 242, .92),
    inset 0 -10px 18px rgba(157, 52, 88, .22),
    0 20px 34px -14px rgba(13, 8, 28, .78),
    0 7px 14px rgba(13, 8, 28, .36);
  transition: transform .22s cubic-bezier(.2, .85, .32, 1), box-shadow .22s ease;
  transform: translateZ(0);
}
.dsh-phone-home .dsh-phone-mail-tile::before {
  content: "";
  position: absolute;
  inset: 5.5%;
  border-radius: 27%;
  border: 1.5px dashed rgba(255, 250, 243, .78);
  pointer-events: none;
}
.dsh-phone-home .dsh-phone-mail-tile::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(152deg, rgba(255, 255, 255, .55) 0%, rgba(255, 255, 255, .12) 26%, rgba(255, 255, 255, 0) 46%);
  pointer-events: none;
}
.dsh-phone-home .dsh-phone-mail-art {
  position: relative;
  z-index: 1;
  display: block;
  width: 86%;
  height: 86%;
  overflow: visible;
  filter: drop-shadow(0 5px 7px rgba(110, 36, 62, .24));
}
.dsh-phone-home .dsh-phone-tape {
  position: absolute;
  top: -7px;
  left: 50%;
  z-index: 3;
  width: 46px;
  height: 13px;
  transform: translateX(-50%) rotate(-3.5deg);
  background: repeating-linear-gradient(90deg, rgba(255, 247, 233, .95) 0 7px, rgba(246, 188, 186, .95) 7px 12px);
  clip-path: polygon(3% 0, 97% 0, 100% 20%, 96% 38%, 100% 56%, 96% 76%, 100% 100%, 3% 100%, 0 80%, 4% 60%, 0 40%, 4% 20%);
  box-shadow: 0 2px 4px rgba(34, 18, 40, .28);
  opacity: .96;
  pointer-events: none;
  transition: transform .22s cubic-bezier(.2, .85, .32, 1);
}
.dsh-phone-home .dsh-phone-mail-label {
  position: relative;
  display: block;
  margin-top: clamp(8px, 1.9cqh, 13px);
  padding-left: .16em;
  font-family: var(--ph-hand);
  font-size: var(--ph-label);
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: .16em;
  color: #fff8ee;
  text-shadow: 0 2px 12px rgba(15, 9, 28, .72), 0 1px 2px rgba(15, 9, 28, .55);
  transition: color .18s ease, text-shadow .18s ease;
}
.dsh-phone-home .dsh-phone-mail-label::after {
  content: "";
  display: block;
  width: 1.55em;
  height: 2px;
  margin: .28em auto 0;
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(242, 205, 133, 0), var(--ph-gold) 25%, var(--ph-gold) 75%, rgba(242, 205, 133, 0));
  opacity: .9;
}
.dsh-phone-home .dsh-phone-note {
  position: relative;
  display: block;
  margin-top: clamp(9px, 2.2cqh, 15px);
  padding: clamp(4px, .85cqh, 6px) clamp(10px, 3.4cqw, 14px);
  max-width: 100%;
  width: max-content;
  font-family: var(--ph-sans);
  font-size: var(--ph-note);
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: .035em;
  color: var(--ph-ink);
  text-align: center;
  text-shadow: none;
  background: linear-gradient(173deg, #fffaf0 0%, #fdf0e0 100%);
  border-radius: 12px 14px 11px 15px / 13px 11px 14px 12px;
  box-shadow: 0 8px 18px -8px rgba(12, 7, 26, .72), 0 2px 5px rgba(12, 7, 26, .3), inset 0 0 0 1px rgba(166, 58, 88, .14);
  transform: rotate(-1.4deg);
}
.dsh-phone-home .dsh-phone-note::before {
  content: "";
  position: absolute;
  top: -5px;
  left: 15px;
  width: 26px;
  height: 9px;
  border-radius: 2px;
  transform: rotate(-5deg);
  background: repeating-linear-gradient(90deg, rgba(255, 241, 217, .95) 0 5px, rgba(242, 205, 133, .9) 5px 9px);
  box-shadow: 0 1px 2px rgba(30, 15, 30, .25);
  opacity: .95;
  pointer-events: none;
}

/* hover / active / focus-visible —— 只有轻微 q 弹，无 keyframe 循环 */
.dsh-phone-home .dsh-phone-mail:hover .dsh-phone-mail-tile {
  transform: translateY(-4px) rotate(-1.4deg) scale(1.025);
  box-shadow:
    inset 0 0 0 1.5px rgba(255, 248, 242, .95),
    inset 0 -10px 18px rgba(157, 52, 88, .2),
    0 26px 40px -14px rgba(13, 8, 28, .82),
    0 10px 18px rgba(13, 8, 28, .4);
}
.dsh-phone-home .dsh-phone-mail:hover .dsh-phone-mail-label {
  color: #fffdf8;
  text-shadow: 0 2px 14px rgba(15, 9, 28, .82), 0 1px 2px rgba(15, 9, 28, .6);
}
.dsh-phone-home .dsh-phone-mail:hover .dsh-phone-tape { transform: translateX(-50%) rotate(0.5deg); }
.dsh-phone-home .dsh-phone-mail:active .dsh-phone-mail-tile {
  transform: translateY(1px) scale(.955);
  transition-duration: .1s;
}
.dsh-phone-home .dsh-phone-mail:focus-visible .dsh-phone-mail-tile {
  box-shadow:
    inset 0 0 0 1.5px rgba(255, 248, 242, .95),
    inset 0 -10px 18px rgba(157, 52, 88, .2),
    0 0 0 3px #34233f,
    0 0 0 6px #ffe9b0,
    0 22px 36px -14px rgba(13, 8, 28, .8);
}
.dsh-phone-home .dsh-phone-mail:focus-visible .dsh-phone-mail-label {
  color: #fffdf8;
  text-shadow: 0 2px 14px rgba(15, 9, 28, .82), 0 1px 2px rgba(15, 9, 28, .6);
}

/* ---------------- footer: page dots（系统 home 条由外壳下巴提供，这里不重复画） ---------------- */
.dsh-phone-home .dsh-phone-foot {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  padding-top: clamp(2px, .8cqh, 6px);
}
.dsh-phone-home .dsh-phone-dots {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 5px;
}
.dsh-phone-home .dsh-phone-dot {
  display: block;
  width: 4.5px;
  height: 4.5px;
  border-radius: 999px;
  background: rgba(255, 243, 226, .46);
  box-shadow: 0 1px 4px rgba(12, 7, 24, .35);
}
.dsh-phone-home .dsh-phone-dot.is-on {
  width: 15px;
  background: rgba(255, 246, 234, .95);
  box-shadow: 0 0 8px rgba(255, 243, 226, .35);
}

/* 很窄的屏：提示纸签收紧一点，避免折行贴边 */
@container dsh-phone (max-width: 248px) {
  .dsh-phone-home .dsh-phone-note { letter-spacing: .01em; }
  .dsh-phone-home .dsh-phone-greet { letter-spacing: .1em; }
}

@media (prefers-reduced-motion: reduce) {
  .dsh-phone-home .dsh-phone-mail-tile,
  .dsh-phone-home .dsh-phone-tape,
  .dsh-phone-home .dsh-phone-mail-label { transition: none; }
  .dsh-phone-home .dsh-phone-mail:hover .dsh-phone-mail-tile,
  .dsh-phone-home .dsh-phone-mail:active .dsh-phone-mail-tile { transform: none; }
  .dsh-phone-home .dsh-phone-mail:hover .dsh-phone-tape { transform: translateX(-50%) rotate(-3.5deg); }
}
`;

/* ------------------------------------------------------------------ wallpaper (all hand-drawn inline SVG) */

const WALLPAPER = `
<svg class="dsh-phone-wallpaper" viewBox="0 0 300 640" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="dshph-sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#211938"/>
      <stop offset="0.30" stop-color="#33254d"/>
      <stop offset="0.48" stop-color="#4e315f"/>
      <stop offset="0.62" stop-color="#75436d"/>
      <stop offset="0.74" stop-color="#a85b79"/>
      <stop offset="0.84" stop-color="#d5858e"/>
      <stop offset="0.92" stop-color="#efa99f"/>
      <stop offset="1" stop-color="#f7c7ae"/>
    </linearGradient>
    <radialGradient id="dshph-moon-glow" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffe9b8" stop-opacity="0.44"/>
      <stop offset="0.45" stop-color="#ffd6a0" stop-opacity="0.15"/>
      <stop offset="1" stop-color="#ffcf9a" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="dshph-moon" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fff9e6"/>
      <stop offset="1" stop-color="#ffe3a9"/>
    </linearGradient>
    <mask id="dshph-moon-mask" maskUnits="userSpaceOnUse" x="226" y="36" width="58" height="58">
      <circle cx="254" cy="64" r="20" fill="#ffffff"/>
      <circle cx="263" cy="55.5" r="18" fill="#000000"/>
    </mask>
    <linearGradient id="dshph-shoot" x1="100" y1="43" x2="132" y2="32" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#fff3d6" stop-opacity="0"/>
      <stop offset="1" stop-color="#fff3d6" stop-opacity="0.9"/>
    </linearGradient>
    <radialGradient id="dshph-horizon" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffd2ad" stop-opacity="0.36"/>
      <stop offset="1" stop-color="#ffd2ad" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="dshph-haze" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#221735" stop-opacity="0.46"/>
      <stop offset="0.62" stop-color="#221735" stop-opacity="0.24"/>
      <stop offset="1" stop-color="#221735" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="dshph-hill-far" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#714a6c"/>
      <stop offset="1" stop-color="#56395e"/>
    </linearGradient>
    <linearGradient id="dshph-hill-mid" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#4f3559"/>
      <stop offset="1" stop-color="#3a2a4c"/>
    </linearGradient>
    <linearGradient id="dshph-hill-front" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2d2242"/>
      <stop offset="1" stop-color="#1c152c"/>
    </linearGradient>
    <radialGradient id="dshph-warm-glow" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffd98f" stop-opacity="0.62"/>
      <stop offset="0.5" stop-color="#ffc07a" stop-opacity="0.24"/>
      <stop offset="1" stop-color="#ffb06a" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="dshph-wall" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f9e2cd"/>
      <stop offset="1" stop-color="#e9b8a6"/>
    </linearGradient>
    <linearGradient id="dshph-roof" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#c97186"/>
      <stop offset="1" stop-color="#9a4a63"/>
    </linearGradient>
    <radialGradient id="dshph-vignette" cx="0.5" cy="0.44" r="0.8">
      <stop offset="0.56" stop-color="#160e29" stop-opacity="0"/>
      <stop offset="1" stop-color="#160e29" stop-opacity="0.52"/>
    </radialGradient>
    <filter id="dshph-grain" x="0" y="0" width="300" height="640" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" stitchTiles="stitch" result="noise"/>
      <feColorMatrix in="noise" type="saturate" values="0"/>
      <feComponentTransfer>
        <feFuncR type="linear" slope="1" intercept="0"/>
        <feFuncG type="linear" slope="1" intercept="0"/>
        <feFuncB type="linear" slope="1" intercept="0"/>
        <feFuncA type="linear" slope="0.34" intercept="0"/>
      </feComponentTransfer>
    </filter>
  </defs>

  <!-- 夜空底色：暮紫 → 暮粉 → 奶油地平线 -->
  <rect width="300" height="640" fill="url(#dshph-sky)"/>

  <!-- 星星：小点 + 四角星；避开顶部文字区域 -->
  <g fill="#fff2da">
    <circle cx="60" cy="14" r="1.1"/>
    <circle cx="120" cy="43" r="1"/>
    <circle cx="146" cy="36" r="1.2"/>
    <circle cx="206" cy="42" r="1"/>
    <circle cx="26" cy="230" r="1"/>
    <circle cx="286" cy="44" r="1.2"/>
    <circle cx="24" cy="92" r="0.8"/>
    <circle cx="46" cy="120" r="0.9"/>
    <circle cx="290" cy="136" r="0.9"/>
    <circle cx="262" cy="196" r="0.8"/>
    <circle cx="286" cy="232" r="0.8"/>
    <circle cx="58" cy="278" r="0.9"/>
    <circle cx="276" cy="300" r="0.8"/>
  </g>
  <g fill="#ffe8c4" opacity="0.72">
    <circle cx="108" cy="14" r="0.8"/>
    <circle cx="118" cy="22" r="0.8"/>
    <circle cx="178" cy="24" r="0.8"/>
    <circle cx="18" cy="152" r="0.7"/>
    <circle cx="280" cy="104" r="0.9"/>
    <circle cx="244" cy="222" r="0.6"/>
    <circle cx="24" cy="258" r="0.7"/>
    <circle cx="96" cy="262" r="0.6"/>
    <circle cx="200" cy="250" r="0.7"/>
    <circle cx="228" cy="272" r="0.6"/>
    <circle cx="22" cy="330" r="0.6"/>
    <circle cx="62" cy="342" r="0.7"/>
    <circle cx="266" cy="330" r="0.6"/>
    <circle cx="288" cy="356" r="0.7"/>
  </g>
  <g fill="#fff6e6" opacity="0.5">
    <circle cx="134" cy="20" r="0.6"/>
    <circle cx="160" cy="48" r="0.6"/>
    <circle cx="224" cy="58" r="0.5"/>
    <circle cx="270" cy="122" r="0.5"/>
    <circle cx="32" cy="196" r="0.5"/>
    <circle cx="76" cy="214" r="0.5"/>
    <circle cx="134" cy="236" r="0.5"/>
    <circle cx="190" cy="208" r="0.5"/>
    <circle cx="232" cy="190" r="0.5"/>
    <circle cx="296" cy="182" r="0.5"/>
    <circle cx="14" cy="290" r="0.5"/>
    <circle cx="78" cy="300" r="0.5"/>
    <circle cx="250" cy="324" r="0.5"/>
    <circle cx="214" cy="342" r="0.5"/>
    <circle cx="282" cy="372" r="0.5"/>
    <circle cx="40" cy="382" r="0.5"/>
  </g>

  <!-- 四角星（避开顶部日期 / 大时钟的文字带） -->
  <g fill="#fff4d8">
    <path d="M38 96 Q38.9 99.1 42 100 Q38.9 100.9 38 104 Q37.1 100.9 34 100 Q37.1 99.1 38 96Z"/>
    <path d="M268 153.6 Q268.8 156.2 271.4 157 Q268.8 157.8 268 160.4 Q267.2 157.8 264.6 157 Q267.2 156.2 268 153.6Z"/>
    <path d="M42 175.4 Q42.6 177.4 44.6 178 Q42.6 178.6 42 180.6 Q41.4 178.6 39.4 178 Q41.4 177.4 42 175.4Z"/>
    <path d="M282 59.6 Q282.5 61.5 284.4 62 Q282.5 62.5 282 64.4 Q281.5 62.5 279.6 62 Q281.5 61.5 282 59.6Z"/>
    <path d="M242 297 Q242.7 299.3 245 300 Q242.7 300.7 242 303 Q241.3 300.7 239 300 Q241.3 299.3 242 297Z"/>
    <path d="M38 327.4 Q38.6 329.4 40.6 330 Q38.6 330.6 38 332.6 Q37.4 330.6 35.4 330 Q37.4 329.4 38 327.4Z"/>
  </g>
  <g fill="#ffe9bb" opacity="0.85">
    <path d="M264 46 Q264.5 47.8 266.3 48.3 Q264.5 48.8 264 50.6 Q263.5 48.8 261.7 48.3 Q263.5 47.8 264 46Z"/>
    <path d="M26 204 Q26.5 205.8 28.3 206.3 Q26.5 206.8 26 208.6 Q25.5 206.8 23.7 206.3 Q25.5 205.8 26 204Z"/>
    <path d="M288 272 Q288.4 273.6 290 274 Q288.4 274.4 288 276 Q287.6 274.4 286 274 Q287.6 273.6 288 272Z"/>
  </g>

  <!-- 小星座 -->
  <g stroke="#ffe7c0" stroke-width="0.55" opacity="0.36" fill="none">
    <path d="M28 74 L44 66 L58 78 L46 92"/>
  </g>
  <g fill="#fff2da">
    <circle cx="28" cy="74" r="1.2"/>
    <circle cx="44" cy="66" r="1"/>
    <circle cx="58" cy="78" r="1.1"/>
    <circle cx="46" cy="92" r="0.9"/>
  </g>

  <!-- 流星 -->
  <path d="M132 32 L100 43" stroke="url(#dshph-shoot)" stroke-width="1.3" stroke-linecap="round" opacity="0.85"/>
  <circle cx="132" cy="32" r="1.5" fill="#fff6df"/>

  <!-- 月亮：右上角的奶油月牙 + 光晕，月牙里窝着一颗小星（避开大时钟：贴在右缘上方） -->
  <circle cx="254" cy="64" r="60" fill="url(#dshph-moon-glow)"/>
  <circle cx="254" cy="64" r="20" fill="url(#dshph-moon)" mask="url(#dshph-moon-mask)"/>
  <path d="M262 61 Q262.7 63.5 265.2 64.2 Q262.7 64.9 262 67.4 Q261.3 64.9 258.8 64.2 Q261.3 63.5 262 61Z" fill="#ffe9bb"/>

  <!-- 云：柔粉色的几缕 -->
  <g fill="#f6cdd6" opacity="0.24">
    <ellipse cx="52" cy="168" rx="46" ry="7"/>
    <ellipse cx="80" cy="160" rx="26" ry="6"/>
    <ellipse cx="30" cy="177" rx="22" ry="4.5"/>
  </g>
  <g fill="#f9d6cf" opacity="0.2">
    <ellipse cx="244" cy="204" rx="44" ry="6"/>
    <ellipse cx="222" cy="196" rx="22" ry="5"/>
    <ellipse cx="270" cy="212" rx="24" ry="4"/>
  </g>
  <g fill="#f7c9d3" opacity="0.15">
    <ellipse cx="150" cy="240" rx="86" ry="6"/>
    <ellipse cx="104" cy="232" rx="34" ry="5"/>
    <ellipse cx="196" cy="248" rx="40" ry="4.5"/>
  </g>
  <g fill="#f8cdd4" opacity="0.4">
    <ellipse cx="250" cy="93" rx="28" ry="3.8"/>
    <ellipse cx="264" cy="89" rx="14" ry="3"/>
  </g>

  <!-- 地平线暖光与低云 -->
  <ellipse cx="232" cy="448" rx="122" ry="60" fill="url(#dshph-horizon)"/>
  <g fill="#ffd9c4" opacity="0.24">
    <ellipse cx="58" cy="406" rx="82" ry="8"/>
    <ellipse cx="232" cy="412" rx="72" ry="8"/>
    <ellipse cx="150" cy="420" rx="118" ry="7"/>
  </g>

  <!-- 远山 -->
  <path d="M0 434 C 24 420 50 420 76 430 C 102 440 128 436 154 426 C 182 415 208 412 236 420 C 258 426 282 424 300 416 L300 640 L0 640 Z" fill="url(#dshph-hill-far)"/>
  <g fill="#4c3258">
    <path d="M20 429 L15 438 L18 438 L13 447 L27 447 L22 438 L25 438 Z"/>
    <path d="M35 423 L31 432 L33.5 432 L29 440 L41 440 L36.5 432 L39 432 Z" opacity="0.92"/>
    <path d="M126 433 L122 441 L124 441 L120 449 L132 449 L128 441 L130 441 Z" opacity="0.88"/>
    <path d="M144 430 L141 437 L143 437 L139 444 L149 444 L145 437 L147 437 Z" opacity="0.8"/>
    <path d="M288 417 L283 427 L286 427 L281 436 L295 436 L290 427 L293 427 Z" opacity="0.9"/>
  </g>

  <!-- 主屏「信」标签背后的一层暮色薄雾，压住地平线亮带，保证奶油字对比度 -->
  <ellipse cx="150" cy="418" rx="136" ry="46" fill="url(#dshph-haze)"/>

  <!-- 中景山坡 -->
  <path d="M0 482 C 30 464 62 466 96 474 C 130 482 156 460 194 454 C 230 448 264 456 300 462 L300 640 L0 640 Z" fill="url(#dshph-hill-mid)"/>
  <g fill="#3b2a4f">
    <path d="M11 463 L5 476 L8 477 L3 490 L19 490 L14 477 L17 476 Z"/>
    <path d="M295 476 L289 487 L292 488 L287 498 L300 498 L300 476 Z" opacity="0.9"/>
  </g>

  <!-- 左侧樱花树 -->
  <g>
    <ellipse cx="50" cy="505" rx="30" ry="5.5" fill="#1b1330" opacity="0.32"/>
    <path d="M49 506 C 47 490 50 476 45 462 C 42 454 36 448 29 442" fill="none" stroke="#3c2647" stroke-width="5" stroke-linecap="round"/>
    <path d="M46 482 C 54 474 60 466 63 454" fill="none" stroke="#3c2647" stroke-width="3" stroke-linecap="round"/>
    <path d="M44 470 C 36 464 30 456 28 448" fill="none" stroke="#3c2647" stroke-width="2.6" stroke-linecap="round"/>
    <circle cx="34" cy="438" r="19" fill="#9c5475"/>
    <circle cx="52" cy="428" r="18" fill="#b36786"/>
    <circle cx="66" cy="440" r="14" fill="#a05a79"/>
    <circle cx="44" cy="446" r="14" fill="#c07591"/>
    <circle cx="60" cy="450" r="11" fill="#ad6180"/>
    <circle cx="26" cy="450" r="10" fill="#8f4a6b"/>
    <g fill="#f4bcc7">
      <circle cx="30" cy="430" r="2.3"/>
      <circle cx="42" cy="422" r="1.8"/>
      <circle cx="54" cy="416" r="2.2"/>
      <circle cx="66" cy="432" r="1.8"/>
      <circle cx="40" cy="442" r="1.9"/>
      <circle cx="54" cy="442" r="2.1"/>
      <circle cx="70" cy="444" r="1.7"/>
      <circle cx="22" cy="446" r="1.6"/>
      <circle cx="48" cy="456" r="1.6"/>
    </g>
    <g fill="#ffe8d6" opacity="0.85">
      <circle cx="36" cy="424" r="1.2"/>
      <circle cx="58" cy="436" r="1.2"/>
      <circle cx="46" cy="434" r="1.1"/>
    </g>
  </g>

  <!-- 童话小屋：奶油墙、玫粉屋瓦、暖灯窗、烟囱炊烟 -->
  <g transform="translate(222 394) scale(0.86)">
    <ellipse cx="38" cy="60" rx="66" ry="54" fill="url(#dshph-warm-glow)"/>
    <g fill="#f6d5d2">
      <circle cx="60" cy="-8" r="4.6" opacity="0.5"/>
      <circle cx="66" cy="-18" r="5.6" opacity="0.36"/>
      <circle cx="74" cy="-27" r="4.2" opacity="0.24"/>
      <circle cx="80" cy="-34" r="3" opacity="0.15"/>
    </g>
    <rect x="52" y="10" width="9" height="23" rx="1.5" fill="#9b5269"/>
    <rect x="50" y="8" width="13" height="4" rx="2" fill="#b76a7f"/>
    <ellipse cx="4" cy="96" rx="11" ry="6" fill="#5d3c61"/>
    <ellipse cx="78" cy="97" rx="9" ry="5.5" fill="#56375c"/>
    <g fill="#f1bcc2">
      <circle cx="1" cy="93" r="1.3"/>
      <circle cx="7" cy="91" r="1.2"/>
      <circle cx="80" cy="94" r="1.2"/>
    </g>
    <g stroke="#e9bfb2" stroke-width="1.8" stroke-linecap="round" opacity="0.85">
      <path d="M-17 86 H7"/>
      <path d="M-17 91 H7"/>
      <path d="M-13 82 V96"/>
      <path d="M-5 82 V96"/>
      <path d="M3 82 V96"/>
    </g>
    <path d="M9 92 L9 46 Q9 38 17 38 L61 38 Q69 38 69 46 L69 92 Z" fill="url(#dshph-wall)" stroke="#b4697a" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="M10 46 H68" fill="none" stroke="#c28290" stroke-width="1.1" opacity="0.6"/>
    <path d="M10 80 H68" fill="none" stroke="#c28290" stroke-width="1.1" opacity="0.5"/>
    <path d="M-5 46 C 6 22 28 7 39 7 C 50 7 73 22 83 46 C 70 41 54 38 39 38 C 24 38 8 41 -5 46 Z" fill="url(#dshph-roof)" stroke="#8c405b" stroke-width="1.3" stroke-linejoin="round"/>
    <g fill="none" stroke="#f0b3b3" stroke-width="1.3" stroke-linecap="round" opacity="0.42">
      <path d="M9 37 Q20 21 33 13"/>
      <path d="M27 35 Q36 24 46 16"/>
      <path d="M46 34 Q56 23 66 18"/>
      <path d="M61 37 Q69 29 75 26"/>
    </g>
    <circle cx="39" cy="27" r="9" fill="url(#dshph-warm-glow)" opacity="0.8"/>
    <circle cx="39" cy="27" r="5.2" fill="#ffe4a0" stroke="#a85a6c" stroke-width="1.3"/>
    <path d="M39 22.2 V31.8 M33.8 27 H44.2" stroke="#b97783" stroke-width="1" fill="none"/>
    <rect x="15" y="52" width="13" height="15" rx="2.4" fill="#ffe1a0" stroke="#a85a6c" stroke-width="1.4"/>
    <path d="M21.5 52.6 V66.4 M15.6 59.5 H27.4" stroke="#c07a86" stroke-width="1" fill="none"/>
    <rect x="50" y="52" width="13" height="15" rx="2.4" fill="#ffe1a0" stroke="#a85a6c" stroke-width="1.4"/>
    <path d="M56.5 52.6 V66.4 M50.6 59.5 H62.4" stroke="#c07a86" stroke-width="1" fill="none"/>
    <rect x="14" y="67" width="15" height="4.4" rx="2.2" fill="#b86479"/>
    <rect x="49" y="67" width="15" height="4.4" rx="2.2" fill="#b86479"/>
    <g>
      <circle cx="17" cy="66" r="1.7" fill="#ffd3da"/>
      <circle cx="21.5" cy="65.4" r="1.7" fill="#ffe8c0"/>
      <circle cx="26" cy="66" r="1.7" fill="#ffc2cf"/>
      <circle cx="52" cy="66" r="1.7" fill="#ffe8c0"/>
      <circle cx="56.5" cy="65.4" r="1.7" fill="#ffc2cf"/>
      <circle cx="61" cy="66" r="1.7" fill="#ffd3da"/>
    </g>
    <path d="M31 92 L31 79 Q31 70 39 70 Q47 70 47 79 L47 92 Z" fill="#ffdc98" stroke="#a85a6c" stroke-width="1.3" stroke-linejoin="round"/>
    <path d="M39 70.6 V91.5" stroke="#b66e7c" stroke-width="0.9" opacity="0.65"/>
    <circle cx="43.4" cy="83" r="1.1" fill="#8f4258"/>
    <rect x="28" y="91" width="22" height="3.6" rx="1.8" fill="#d39a96"/>
    <ellipse cx="40" cy="96" rx="32" ry="6" fill="#ffcf8a" opacity="0.22"/>
  </g>

  <!-- 小邮筒（在路边等信） -->
  <g transform="translate(192 484)">
    <ellipse cx="8" cy="29" rx="9" ry="3.5" fill="#1d142f" opacity="0.35"/>
    <rect x="7" y="16" width="2.6" height="17" rx="1.3" fill="#6c4560"/>
    <path d="M0 12 C0 6.5 3.5 3 9 3 C14.5 3 18 6.5 18 12 L18 17.5 C18 19.4 16.4 21 14.5 21 L3.5 21 C1.6 21 0 19.4 0 17.5 Z" fill="#d6788e" stroke="#f5c2c2" stroke-width="1"/>
    <rect x="2" y="12.2" width="14" height="1.7" rx="0.85" fill="#fff1e6" opacity="0.85"/>
    <path d="M9 11.4 C9 11.4 6.1 9.5 6.1 7.4 C6.1 6.2 7 5.3 8.1 5.3 C8.6 5.3 8.9 5.5 9 5.8 C9.1 5.5 9.4 5.3 9.9 5.3 C11 5.3 11.9 6.2 11.9 7.4 C11.9 9.5 9 11.4 9 11.4 Z" fill="#fff4e8"/>
    <path d="M18.6 7.2 L22.4 7.2 L22.4 12.2" fill="none" stroke="#ffe9bd" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
  </g>

  <!-- 前景山坡 -->
  <path d="M0 574 C 40 546 84 550 128 560 C 172 570 212 542 256 540 C 276 539 290 546 300 552 L300 640 L0 640 Z" fill="url(#dshph-hill-front)"/>

  <!-- 小路：从小屋门口一路点下来 -->
  <path d="M255 476 C 248 494 226 502 220 522 C 214 544 240 558 234 582 C 229 604 208 620 204 640" fill="none" stroke="#ffd9bf" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="1 8" opacity="0.72"/>
  <g fill="#e9b9a8" opacity="0.32">
    <ellipse cx="226" cy="514" rx="4.6" ry="1.7"/>
    <ellipse cx="219" cy="538" rx="3.8" ry="1.4"/>
    <ellipse cx="231" cy="566" rx="4.2" ry="1.5"/>
    <ellipse cx="224" cy="596" rx="3.6" ry="1.4"/>
  </g>

  <!-- 落在山坡上的一封信 -->
  <g transform="translate(44 574) rotate(-8 24 16)">
    <ellipse cx="26" cy="34" rx="32" ry="8" fill="#0f0a20" opacity="0.32"/>
    <rect x="-2.5" y="2" width="51" height="34" rx="5" fill="#0f0a20" opacity="0.34"/>
    <rect x="0" y="0" width="46" height="32" rx="4.5" fill="#fff7ea"/>
    <path d="M1.5 4.5 L23 20.5 L44.5 4.5" fill="none" stroke="#e2a59f" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="M2.5 29.5 L16.5 17.5 M43.5 29.5 L29.5 17.5" fill="none" stroke="#e8b5ab" stroke-width="1.2" stroke-linecap="round" opacity="0.8"/>
    <circle cx="23" cy="20.5" r="6.6" fill="#c95772" stroke="#a63a58" stroke-width="0.8"/>
    <path d="M23 24.2 C23 24.2 19.9 22.1 19.9 19.8 C19.9 18.5 20.9 17.5 22.1 17.5 C22.7 17.5 23 17.8 23 18.1 C23 17.8 23.3 17.5 23.9 17.5 C25.1 17.5 26.1 18.5 26.1 19.8 C26.1 22.1 23 24.2 23 24.2 Z" fill="#fff4e8"/>
    <path d="M-5 8 Q-4.3 10.2 -2.1 10.9 Q-4.3 11.5 -5 13.7 Q-5.7 11.5 -7.9 10.9 Q-5.7 10.2 -5 8Z" fill="#ffe9bc"/>
    <path d="M50 16 Q50.6 18.2 52.8 18.8 Q50.6 19.4 50 21.6 Q49.4 19.4 47.2 18.8 Q47.2 18.2 50 16Z" fill="#ffe9bc"/>
    <path d="M42 -8 Q42.5 -6.2 44.3 -5.6 Q42.5 -5 42 -3.2 Q41.5 -5 39.7 -5.6 Q41.5 -6.2 42 -8Z" fill="#ffe9bc"/>
  </g>

  <!-- 草丛与小花 -->
  <g fill="none" stroke="#7f5880" stroke-width="1.3" stroke-linecap="round" opacity="0.8">
    <path d="M110 570 Q112 564 114 562 M113 571 Q116 566 119 565"/>
    <path d="M160 568 Q161 562 164 560 M163 569 Q166 564 169 563"/>
    <path d="M250 558 Q252 552 255 550 M254 558 Q256 553 259 552"/>
    <path d="M280 566 Q282 560 285 559"/>
    <path d="M30 564 Q32 558 35 557 M34 565 Q37 560 40 559"/>
  </g>
  <g>
    <path d="M128 602 C 128 596 127 592 126 589" fill="none" stroke="#7f5880" stroke-width="1.4" stroke-linecap="round"/>
    <g fill="#ffc7d1">
      <circle cx="126" cy="587" r="2"/>
      <circle cx="123" cy="589.5" r="2"/>
      <circle cx="129" cy="589.5" r="2"/>
      <circle cx="125" cy="592" r="1.8"/>
      <circle cx="127.5" cy="592" r="1.8"/>
    </g>
    <circle cx="126.2" cy="589.8" r="1.3" fill="#ffe6a6"/>
  </g>
  <g>
    <path d="M143 608 C 143 603 142 599 141 596" fill="none" stroke="#7f5880" stroke-width="1.3" stroke-linecap="round"/>
    <g fill="#ffe9d3">
      <circle cx="141" cy="594" r="1.8"/>
      <circle cx="138.8" cy="596" r="1.8"/>
      <circle cx="143.2" cy="596" r="1.8"/>
      <circle cx="140" cy="598" r="1.6"/>
      <circle cx="142.2" cy="598" r="1.6"/>
    </g>
    <circle cx="141.1" cy="596.2" r="1.2" fill="#f2cd85"/>
  </g>
  <g>
    <path d="M272 590 C 272 584 271 580 270 577" fill="none" stroke="#7f5880" stroke-width="1.3" stroke-linecap="round"/>
    <g fill="#ffc7d1">
      <circle cx="270" cy="575" r="1.9"/>
      <circle cx="267.6" cy="577" r="1.9"/>
      <circle cx="272.4" cy="577" r="1.9"/>
      <circle cx="269" cy="579.2" r="1.7"/>
      <circle cx="271.2" cy="579.2" r="1.7"/>
    </g>
    <circle cx="270.1" cy="577.2" r="1.2" fill="#ffe6a6"/>
  </g>
  <g>
    <g fill="#ffe9d3">
      <circle cx="286" cy="600" r="1.7"/>
      <circle cx="284" cy="602" r="1.7"/>
      <circle cx="288" cy="602" r="1.7"/>
      <circle cx="285.4" cy="604" r="1.5"/>
      <circle cx="287.2" cy="604" r="1.5"/>
    </g>
    <circle cx="286.2" cy="602.2" r="1.1" fill="#f2cd85"/>
  </g>
  <g>
    <path d="M22 604 C 22 599 21 595 20 592" fill="none" stroke="#7f5880" stroke-width="1.3" stroke-linecap="round"/>
    <g fill="#ffc7d1">
      <circle cx="20" cy="590" r="1.8"/>
      <circle cx="17.8" cy="592" r="1.8"/>
      <circle cx="22.2" cy="592" r="1.8"/>
      <circle cx="19" cy="594" r="1.6"/>
      <circle cx="21.2" cy="594" r="1.6"/>
    </g>
    <circle cx="20.1" cy="592.2" r="1.2" fill="#ffe6a6"/>
  </g>

  <!-- 飘落的樱花瓣 -->
  <g opacity="0.82">
    <ellipse cx="262" cy="332" rx="3.4" ry="1.8" fill="#ffd3d8" transform="rotate(30 262 332)"/>
    <ellipse cx="246" cy="356" rx="3" ry="1.6" fill="#f9bcc8" transform="rotate(-22 246 356)"/>
    <ellipse cx="284" cy="372" rx="3.6" ry="1.9" fill="#ffe0d5" transform="rotate(58 284 372)"/>
    <ellipse cx="238" cy="392" rx="2.8" ry="1.5" fill="#ffd0d8" transform="rotate(12 238 392)"/>
    <ellipse cx="274" cy="464" rx="3.2" ry="1.7" fill="#f9c2cb" transform="rotate(24 274 464)"/>
    <ellipse cx="286" cy="512" rx="3" ry="1.6" fill="#ffd8d8" transform="rotate(-16 286 512)"/>
    <ellipse cx="18" cy="486" rx="3" ry="1.6" fill="#f9c2cb" transform="rotate(36 18 486)"/>
    <ellipse cx="88" cy="468" rx="2.8" ry="1.5" fill="#ffd8d8" transform="rotate(-28 88 468)"/>
    <ellipse cx="166" cy="620" rx="3.2" ry="1.7" fill="#f9c2cb" transform="rotate(18 166 620)"/>
    <ellipse cx="188" cy="536" rx="2.8" ry="1.5" fill="#ffd8d8" transform="rotate(-22 188 536)"/>
    <ellipse cx="270" cy="222" rx="2.8" ry="1.4" fill="#ffd9d4" transform="rotate(-20 270 222)"/>
    <ellipse cx="24" cy="148" rx="2.6" ry="1.3" fill="#f9c7d0" transform="rotate(45 24 148)"/>
  </g>

  <!-- 纸张颗粒 + 暗角 -->
  <rect width="300" height="640" filter="url(#dshph-grain)" opacity="0.5" style="mix-blend-mode:soft-light"/>
  <rect width="300" height="640" fill="url(#dshph-vignette)"/>
</svg>
`;

/* ------------------------------------------------------------------ mail app icon (inline SVG) */

const MAIL_ART = `
<svg class="dsh-phone-mail-art" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="dshph-env-paper" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fffaf1"/>
      <stop offset="1" stop-color="#fbe5d8"/>
    </linearGradient>
    <linearGradient id="dshph-env-flap" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f9d0d2"/>
      <stop offset="1" stop-color="#eba7b3"/>
    </linearGradient>
    <linearGradient id="dshph-env-seal" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#d96b83"/>
      <stop offset="1" stop-color="#b64561"/>
    </linearGradient>
  </defs>

  <!-- 小星与小爱心：贴纸感 -->
  <g fill="#fff7ea" opacity="0.9">
    <path d="M21 22 Q21.9 25.1 25 26 Q21.9 26.9 21 30 Q20.1 26.9 17 26 Q20.1 25.1 21 22Z"/>
    <path d="M100 24 Q100.7 26.3 103 27 Q100.7 27.7 100 30 Q99.3 27.7 97 27 Q99.3 26.3 100 24Z"/>
    <path d="M104 84 Q104.6 86 106.6 86.6 Q104.6 87.2 104 89.2 Q103.4 87.2 101.4 86.6 Q103.4 86 104 84Z"/>
  </g>
  <path d="M31 94 C31 94 25 90.5 25 86.6 C25 84.4 26.6 82.8 28.6 82.8 C29.7 82.8 30.5 83.3 31 84 C31.5 83.3 32.3 82.8 33.4 82.8 C35.4 82.8 37 84.4 37 86.6 C37 90.5 31 94 31 94 Z" fill="#ffe7da" opacity="0.9"/>

  <!-- 信封投影 -->
  <rect x="17" y="47" width="86" height="56" rx="11" fill="#8a3555" opacity="0.28"/>
  <!-- 信封纸体 -->
  <rect x="17" y="42" width="86" height="56" rx="11" fill="url(#dshph-env-paper)" stroke="#eebcb6" stroke-width="1.3"/>
  <path d="M19 90 L47 68 M101 90 L73 68" fill="none" stroke="#e8b3ad" stroke-width="1.6" stroke-linecap="round" opacity="0.8"/>
  <!-- 信封翻盖 -->
  <path d="M18 53 C18 46.8 22.8 42 29 42 H91 C97.2 42 102 46.8 102 53 L64.5 79 C62 80.8 58 80.8 55.5 79 Z" fill="url(#dshph-env-flap)" stroke="#d98f9c" stroke-width="1.3" stroke-linejoin="round"/>
  <path d="M23 51.5 C23.6 47.8 26.4 45.4 30 45.4" fill="none" stroke="#ffe8e4" stroke-width="1.8" stroke-linecap="round" opacity="0.75"/>
  <!-- 底部手缝线 -->
  <path d="M24 89 H96" fill="none" stroke="#e8b7ad" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="1 5" opacity="0.7"/>
  <!-- 邮戳小邮票 -->
  <g transform="rotate(7 90 87)">
    <rect x="83" y="80" width="13" height="15" rx="2" fill="#ffe9c4" stroke="#d7a27c" stroke-width="1"/>
    <path d="M89.5 90.6 C89.5 90.6 86 88.4 86 86.2 C86 84.9 87 83.9 88.1 83.9 C88.6 83.9 89.2 84.2 89.5 84.6 C89.8 84.2 90.4 83.9 90.9 83.9 C92 83.9 93 84.9 93 86.2 C93 88.4 89.5 90.6 89.5 90.6 Z" fill="#cc5f78"/>
  </g>
  <!-- 玫红火漆 + 奶油小心心 -->
  <circle cx="60" cy="76" r="12.6" fill="#8f3552" opacity="0.25" transform="translate(0 1.6)"/>
  <circle cx="60" cy="76" r="12.4" fill="url(#dshph-env-seal)" stroke="#a43e5a" stroke-width="1"/>
  <circle cx="60" cy="76" r="9.6" fill="none" stroke="#f3b8bd" stroke-width="0.9" opacity="0.6" stroke-dasharray="1.2 2.6"/>
  <path d="M60 82.5 C60 82.5 53 78.2 53 73.1 C53 70.3 55.2 68.2 57.9 68.2 C58.9 68.2 59.6 68.6 60 69.2 C60.4 68.6 61.1 68.2 62.1 68.2 C64.8 68.2 67 70.3 67 73.1 C67 78.2 60 82.5 60 82.5 Z" fill="#fff4e8"/>
  <path d="M55.2 72.2 C55.7 70.7 57 70 58.2 70" fill="none" stroke="#ffd9d5" stroke-width="1" stroke-linecap="round" opacity="0.65"/>
  <ellipse cx="55.6" cy="68.4" rx="2.4" ry="1.1" fill="#ffe9dd" opacity="0.5" transform="rotate(-28 55.6 68.4)"/>
  <!-- 火漆边上的小星 -->
  <path d="M76.5 86 Q77.1 88.2 79.3 88.8 Q77.1 89.4 76.5 91.6 Q75.9 89.4 73.7 88.8 Q75.9 88.2 76.5 86Z" fill="#fff7ea"/>
</svg>
`;

/* ------------------------------------------------------------------ home markup */

const HOME_HTML = `
<div class="dsh-phone-stage">
  ${WALLPAPER}
  <div class="dsh-phone-wash" aria-hidden="true"></div>
  <div class="dsh-phone-inner">
    <div class="dsh-phone-status">
      <time class="dsh-phone-status-time" data-ph-status-time>00:00</time>
      <span class="dsh-phone-status-icons" aria-hidden="true">
        <svg class="dsh-phone-icon dsh-phone-icon-signal" viewBox="0 0 20 14" aria-hidden="true" focusable="false">
          <rect x="1" y="8.6" width="3" height="4.4" rx="1.2" fill="currentColor"/>
          <rect x="5.8" y="6.2" width="3" height="6.8" rx="1.2" fill="currentColor"/>
          <rect x="10.6" y="3.8" width="3" height="9.2" rx="1.2" fill="currentColor"/>
          <rect x="15.4" y="1.2" width="3" height="11.8" rx="1.2" fill="currentColor"/>
        </svg>
        <svg class="dsh-phone-icon dsh-phone-icon-wifi" viewBox="0 0 18 14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-linecap="round">
          <path d="M1.6 5.3 C 3.9 3.2 5.9 2.2 9 2.2 C 12.1 2.2 14.1 3.2 16.4 5.3" stroke-width="1.7"/>
          <path d="M4.2 8.2 C 5.6 6.9 7.1 6.2 9 6.2 C 10.9 6.2 12.4 6.9 13.8 8.2" stroke-width="1.7"/>
          <circle cx="9" cy="11.3" r="1.4" fill="currentColor" stroke="none"/>
        </svg>
        <svg class="dsh-phone-icon dsh-phone-icon-battery" viewBox="0 0 28 14" aria-hidden="true" focusable="false">
          <rect x="1" y="1.6" width="22.4" height="10.8" rx="3.2" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.9"/>
          <rect x="3.4" y="4" width="15.6" height="6" rx="1.6" fill="currentColor"/>
          <rect x="24.8" y="5.1" width="2.1" height="3.8" rx="1.05" fill="currentColor" opacity="0.85"/>
        </svg>
      </span>
    </div>

    <div class="dsh-phone-main">
      <div class="dsh-phone-intro">
        <p class="dsh-phone-date">
          <span data-ph-date>1月1日</span>
          <span class="dsh-phone-date-dot" aria-hidden="true"></span>
          <span data-ph-weekday>星期一</span>
        </p>
        <time class="dsh-phone-clock" data-ph-clock>00:00</time>
        <p class="dsh-phone-greet"><span data-ph-greet>夜里好，小屋。</span></p>
      </div>

      <div class="dsh-phone-apps">
        <button type="button" class="dsh-phone-mail" data-phone-app="mail" data-phone-autofocus aria-label="信，打开信箱">
          <span class="dsh-phone-mail-tile" aria-hidden="true">
            ${MAIL_ART}
            <span class="dsh-phone-tape"></span>
          </span>
          <span class="dsh-phone-mail-label" aria-hidden="true">信</span>
          <span class="dsh-phone-note" aria-hidden="true">把想说的话，折进信封里。</span>
        </button>
      </div>
    </div>

    <div class="dsh-phone-foot" aria-hidden="true">
      <span class="dsh-phone-dots">
        <span class="dsh-phone-dot is-on"></span>
        <span class="dsh-phone-dot"></span>
        <span class="dsh-phone-dot"></span>
      </span>
    </div>
  </div>
</div>
`;

/* ------------------------------------------------------------------ helpers */

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function safeCall(fn, arg) {
  try { return fn(arg); } catch { return undefined; }
}

function ensureStyle(doc) {
  try {
    let style = doc.getElementById(STYLE_ID);
    if (!style) {
      style = doc.createElement('style');
      style.id = STYLE_ID;
      style.setAttribute('data-dsh-phone-home', '');
      (doc.head || doc.documentElement || doc.body).appendChild(style);
    }
    if (style.textContent !== CSS) style.textContent = CSS;
    return style;
  } catch {
    return null;
  }
}

function greetingFor(hour) {
  if (hour < 5) return '夜里好，小屋。';
  if (hour < 9) return '清晨好，小屋。';
  if (hour < 12) return '上午好，小屋。';
  if (hour < 14) return '中午好，小屋。';
  if (hour < 18) return '下午好，小屋。';
  if (hour < 23) return '晚上好，小屋。';
  return '夜里好，小屋。';
}

/* ------------------------------------------------------------------ mountHome */

/**
 * 把手机主屏挂进外壳的 .dsh-phone-screen。
 *
 * @param {HTMLElement} host 外壳提供的屏内容容器（会被清空后填入主屏）
 * @param {{ onOpenMail?: () => void }} [options]
 * @returns {() => void} cleanup：清 interval / 事件；幂等，可安全重复调用
 */
export function mountHome(host, options = {}) {
  if (!host || typeof host !== 'object') return () => {};
  const doc = host.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElement !== 'function') return () => {};

  // 同一 host 重复挂载：先收掉上一次的计时器与监听，再清内容，绝不叠加。
  const previous = ACTIVE_MOUNTS.get(host);
  if (typeof previous === 'function') safeCall(previous);

  const opts = options && typeof options === 'object' ? options : {};
  const onOpenMail = typeof opts.onOpenMail === 'function' ? opts.onOpenMail : null;

  ensureStyle(doc);

  // 先清旧内容（旧节点上的监听随节点一起失效）。
  try {
    if (typeof host.replaceChildren === 'function') host.replaceChildren();
    else host.textContent = '';
  } catch {
    try { host.innerHTML = ''; } catch { /* ignore */ }
  }

  // 契约：host 上标 home；根节点也带一份，便于样式/自检定位。
  try { host.dataset.phoneView = VIEW; } catch { /* ignore */ }
  try { host.setAttribute('data-phone-view', VIEW); } catch { /* ignore */ }

  const root = doc.createElement('div');
  root.className = 'dsh-phone-home';
  root.setAttribute('data-phone-view', VIEW);
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', '手机主屏');
  root.innerHTML = HOME_HTML;
  host.appendChild(root);

  const q = (sel) => root.querySelector(sel);
  const statusTimeEl = q('[data-ph-status-time]');
  const clockEl = q('[data-ph-clock]');
  const dateEl = q('[data-ph-date]');
  const weekdayEl = q('[data-ph-weekday]');
  const greetEl = q('[data-ph-greet]');
  const mailBtn = q('[data-phone-app="mail"]');
  const view = doc.defaultView || (typeof window !== 'undefined' ? window : null);

  if (!mailBtn) {
    // 理论上不会发生（模板固定）；仍给出可清理的空实现。
    return () => {};
  }

  let alive = true;
  let clockTimer = 0;

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  /** 取本机时间：24h、补零；日期/星期/问候也从同一个 Date 取，绝无硬编码日期。 */
  function renderClock(now) {
    if (!alive) return;
    const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const hh = pad2(d.getHours());
    const mm = pad2(d.getMinutes());
    const hhmm = hh + ':' + mm;
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const weekday = WEEKDAYS[d.getDay()] || '';
    const isoDate = d.getFullYear() + '-' + pad2(month) + '-' + pad2(day);
    const isoMinute = isoDate + 'T' + hhmm;

    setText(statusTimeEl, hhmm);
    setText(clockEl, hhmm);
    setText(dateEl, month + '月' + day + '日');
    setText(weekdayEl, weekday);
    setText(greetEl, greetingFor(d.getHours()));

    if (statusTimeEl) {
      try { statusTimeEl.setAttribute('datetime', isoMinute); } catch { /* ignore */ }
    }
    if (clockEl) {
      try { clockEl.setAttribute('datetime', isoMinute); } catch { /* ignore */ }
    }
    if (dateEl && dateEl.parentNode) {
      // 日期本身不是 <time>，把 ISO 日期放到 aria 之外的 data 上，方便自检/联调。
      try { dateEl.setAttribute('data-ph-date-iso', isoDate); } catch { /* ignore */ }
    }
  }

  function openMail() {
    if (!alive || !onOpenMail) return;
    try {
      onOpenMail();
    } catch (error) {
      try {
        if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
          console.warn('[dsh-phone-home] onOpenMail 调用失败：' + (error && error.message ? error.message : String(error)));
        }
      } catch { /* ignore */ }
    }
  }

  function onMailClick() {
    if (!alive) return;
    openMail();
  }

  // 真实 <button> 的 Enter/Space 会由浏览器派发原生 click —— 这里只兜底「合成 keydown」
  // （比如脚本自检直接 dispatchEvent），不会与原生 click 双触发；长按 repeat 忽略。
  function onMailKeyDown(event) {
    if (!alive || !event) return;
    const key = event.key;
    if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar' && key !== 'Space') return;
    if (event.repeat) return;
    if (event.isTrusted) return;
    try { event.preventDefault(); } catch { /* ignore */ }
    openMail();
  }

  function onVisibilityChange() {
    if (!alive) return;
    try {
      if (doc.visibilityState === 'hidden') return;
    } catch { /* ignore */ }
    renderClock(new Date());
  }

  mailBtn.addEventListener('click', onMailClick);
  mailBtn.addEventListener('keydown', onMailKeyDown);
  try { doc.addEventListener('visibilitychange', onVisibilityChange); } catch { /* ignore */ }

  // 立即对一次表，然后每 30s 刷新（分钟进位最多滞后 30s；重新可见时也会立刻对齐）。
  renderClock(new Date());
  try {
    clockTimer = setInterval(() => renderClock(new Date()), CLOCK_REFRESH_MS);
  } catch { clockTimer = 0; }

  function cleanup() {
    if (!alive) return;
    alive = false;
    if (clockTimer) {
      try { clearInterval(clockTimer); } catch { /* ignore */ }
      clockTimer = 0;
    }
    try { mailBtn.removeEventListener('click', onMailClick); } catch { /* ignore */ }
    try { mailBtn.removeEventListener('keydown', onMailKeyDown); } catch { /* ignore */ }
    try { doc.removeEventListener('visibilitychange', onVisibilityChange); } catch { /* ignore */ }
    if (ACTIVE_MOUNTS.get(host) === cleanup) {
      try { ACTIVE_MOUNTS.delete(host); } catch { /* ignore */ }
    }
  }

  ACTIVE_MOUNTS.set(host, cleanup);
  return cleanup;
}
