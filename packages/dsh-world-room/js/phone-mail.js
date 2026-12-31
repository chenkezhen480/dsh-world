// 新小屋 · 书桌手机｜「信」App · 空信箱视图（phone-mail）
//
// 契约：export function mountMail(host, { onBack } = {}) -> cleanup
//   - host = 外壳的 .dsh-phone-screen；本模块清空 host 旧内容后，把整屏「信」App 填进去。
//   - 设置 host.dataset.phoneView = 'mail'；返回 cleanup（移除监听/根节点；仅当 host 仍处于本视图时收尾 dataset）。
//   - 返回按钮是真实 <button type="button">，带 data-phone-autofocus；点击调用 onBack()（仅函数时）。
//     focus 由外壳在 mountMail 返回后同步完成；本模块只做一帧兜底（若焦点还不在 host 内才聚焦），不抢外壳焦点。
//   - 可以安全重复挂载；cleanup 不 throw、可重复调用；只动 host 的内容与本视图、不碰其它节点。
//
// 约束：全部自绘（内嵌 CSS + inline SVG），系统字体栈，无 webfont / 图片 / 外链 / 请求 / 存储 / 轮询定时器。
//      样式只注入一枚 <style id="dsh-phone-mail-style">，选择器全部以 `.dsh-phone-mail.dsh-phone-mailview`
//      开头（根节点同时带这两个类）。加 `.dsh-phone-mailview` 是因为 phone-home 的「信」App 按钮也用了
//      `.dsh-phone-mail` 这个类名；双类限定可保证本模块样式只落在自己的视图上，绝不误伤主屏按钮。
//      无 CSS 关键帧动画、无循环动效；只有 hover / :active / :focus-visible 的短过渡，且遵守
//      prefers-reduced-motion。仅有一帧 rAF（不可用时降级为一次 16ms setTimeout）做返回按钮的聚焦兜底。
//      屏内唯一可点控件 = 返回主屏按钮；空态文案严格为「还没有信。」「过节的时候，我会写给你。」。

const STYLE_ID = 'dsh-phone-mail-style';
const VIEW_NAME = 'mail';

/* ================================================================================================
   样式
   ================================================================================================ */

const CSS = `
.dsh-phone-mail.dsh-phone-mailview {
  --mail-ink: #3f2a44;
  --mail-plum: #4a2f47;
  --mail-soft: #5a3c55;
  --mail-rose: #8f2c4a;
  --mail-rose-brand: #a63a58;
  --mail-rose-bright: #c95772;
  --mail-cream: #fff3e2;
  --mail-paper: #fff8ec;
  --mail-gold: #f2cd85;
  --mail-mauve: #77527f;
  --mail-ui: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, -apple-system, "Segoe UI", sans-serif;
  --mail-serif: "Songti SC", "STSong", "Noto Serif SC", "Noto Serif JP", "SimSun", Georgia, "Times New Roman", serif;
  --mail-hand: "KaiTi", "STKaiti", "Kaiti SC", "LXGW WenKai", "Noto Serif SC", "Songti SC", "SimSun", Georgia, serif;

  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 238, 218, 0.5) transparent;
  container-type: inline-size;

  margin: 0;
  color: var(--mail-plum);
  font-family: var(--mail-ui);
  font-size: 14px;
  line-height: 1.5;
  letter-spacing: normal;
  text-align: left;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  -webkit-tap-highlight-color: transparent;
  text-rendering: optimizeLegibility;

  /* 暮色邮局：深暮紫夜空 → 玫粉暮色 → 底端暖奶油（与主屏的夜色/暮粉同一族） */
  background-color: #33233f;
  background-image:
    radial-gradient(112% 46% at 82% -2%, rgba(255, 214, 192, 0.28) 0%, rgba(255, 214, 192, 0) 62%),
    radial-gradient(120% 46% at 8% 104%, rgba(255, 238, 214, 0.66) 0%, rgba(255, 238, 214, 0) 70%),
    linear-gradient(180deg,
      #2a2038 0%, #33243f 12%, #422c4c 25%, #583556 39%, #75415f 52%,
      #97546b 64%, #b96f7f 74%, #d79595 83%, #ecb9a9 91%, #f7dcc5 97%, #fae5ce 100%);
  isolation: isolate;
}
.dsh-phone-mail.dsh-phone-mailview::-webkit-scrollbar { width: 4px; }
.dsh-phone-mail.dsh-phone-mailview::-webkit-scrollbar-track { background: transparent; }
.dsh-phone-mail.dsh-phone-mailview::-webkit-scrollbar-thumb { background: rgba(255, 238, 218, 0.45); border-radius: 999px; }

/* 只重置本模块内部，绝不外溢 */
.dsh-phone-mail.dsh-phone-mailview,
.dsh-phone-mail.dsh-phone-mailview *,
.dsh-phone-mail.dsh-phone-mailview *::before,
.dsh-phone-mail.dsh-phone-mailview *::after { box-sizing: border-box; }
.dsh-phone-mail.dsh-phone-mailview h1,
.dsh-phone-mail.dsh-phone-mailview p,
.dsh-phone-mail.dsh-phone-mailview article,
.dsh-phone-mail.dsh-phone-mailview header,
.dsh-phone-mail.dsh-phone-mailview footer { margin: 0; padding: 0; border: 0; }
.dsh-phone-mail.dsh-phone-mailview button { margin: 0; font: inherit; color: inherit; background: none; border: 0; -webkit-tap-highlight-color: transparent; }
.dsh-phone-mail.dsh-phone-mailview svg { display: block; }
.dsh-phone-mail.dsh-phone-mailview [aria-hidden="true"] { pointer-events: none; }

/* 暮色夜空：月亮与星子（纯装饰） */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__sky {
  position: absolute;
  inset: 0;
  z-index: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

/* 夜空颗粒（只压在背景上，不盖内容） */
.dsh-phone-mail.dsh-phone-mailview::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  opacity: 0.36;
  background-image:
    radial-gradient(rgba(255, 246, 234, 0.28) 0.7px, transparent 1px),
    radial-gradient(rgba(24, 12, 30, 0.22) 0.7px, transparent 1px);
  background-size: 5px 5px, 7px 7px;
  background-position: 0 0, 3px 4px;
}

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__inner {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 100%;
  padding: 16px 16px 27px;
  /* 屏底留 ≥24px，避开外壳的 home 指示条 / 底部圆角遮挡 */
  padding: 5.4cqw 5.2cqw max(9cqw, 24px);
}

/* ---------- 顶栏：返回主屏 / 信箱标题 / 0 封 ---------- */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__bar {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  column-gap: 4.8px;
  column-gap: 1.6cqw;
  min-height: 36px;
  min-height: 11.9cqw;
}

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3.7px;
  gap: 1.2cqw;
  height: 36.6px;
  min-height: 36px;
  height: 12.2cqw;
  padding: 0 11.4px 0 7.8px;
  padding: 0 3.8cqw 0 2.6cqw;
  border: 1px solid rgba(255, 249, 238, 0.92);
  border-radius: 999px;
  background: linear-gradient(180deg, #fffcf5 0%, #f9eedd 100%);
  color: var(--mail-plum);
  font-family: var(--mail-ui);
  font-size: 12px;
  font-size: 4cqw;
  font-weight: 600;
  letter-spacing: 0.03em;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  box-shadow:
    0 7px 14px -8px rgba(15, 8, 24, 0.7),
    0 1px 0 rgba(255, 255, 255, 0.9) inset,
    0 0 0 3px rgba(255, 240, 222, 0.1);
  transition: transform 0.16s ease, background-color 0.16s ease, box-shadow 0.16s ease, color 0.16s ease;
  -webkit-user-select: none;
  user-select: none;
  touch-action: manipulation;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back-icon {
  flex: none;
  width: 13px;
  height: 13px;
  width: 4.4cqw;
  height: 4.4cqw;
  transition: transform 0.16s ease;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back-text { display: inline-block; }

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__heading {
  justify-self: center;
  display: inline-flex;
  align-items: center;
  gap: 6.3px;
  gap: 2.1cqw;
  min-width: 0;
  color: var(--mail-cream);
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__seal {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26.4px;
  height: 26.4px;
  min-width: 24px;
  min-height: 24px;
  width: 8.8cqw;
  height: 8.8cqw;
  border-radius: 50%;
  border: 1px solid rgba(255, 243, 226, 0.55);
  background: radial-gradient(circle at 34% 28%, #d2607b 0%, #b24765 48%, #98324f 100%);
  color: #fff3e2;
  font-family: var(--mail-serif);
  font-size: 14.4px;
  font-size: 4.8cqw;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 0 0 2px rgba(255, 243, 226, 0.14), 0 5px 10px -5px rgba(12, 6, 20, 0.55);
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__title {
  margin: 0;
  font-family: var(--mail-serif);
  font-size: 22.8px;
  font-size: 7.6cqw;
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: 0.12em;
  color: #fff5e7;
  text-shadow: 0 1px 10px rgba(18, 9, 28, 0.5);
  white-space: nowrap;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__title-star {
  flex: none;
  align-self: flex-start;
  width: 10.2px;
  height: 10.2px;
  width: 3.4cqw;
  height: 3.4cqw;
  margin-top: 2px;
  margin-top: 0.6cqw;
  color: var(--mail-gold);
  opacity: 0.95;
}

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__count {
  justify-self: end;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 25.8px;
  min-height: 26px;
  height: 8.6cqw;
  padding: 0 9.9px;
  padding: 0 3.3cqw;
  border: 1px solid rgba(255, 243, 226, 0.34);
  border-radius: 999px;
  background: rgba(255, 243, 226, 0.12);
  color: var(--mail-cream);
  font-family: var(--mail-ui);
  font-size: 11.1px;
  font-size: 3.7cqw;
  font-weight: 500;
  letter-spacing: 0.04em;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* ---------- 舞台：居中一张奶油纸卡 ---------- */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__stage {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 9.6px 0 7.2px;
  padding: 3.2cqw 0 2.4cqw;
}

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__letter {
  position: relative;
  isolation: isolate;
  width: 100%;
  margin: 0 auto;
  padding: 28px 19px 21px;
  padding: 8.4cqw 6.2cqw 6.4cqw;
  border: 1px solid rgba(132, 78, 97, 0.22);
  border-radius: 26px;
  border-radius: 8.6cqw;
  background:
    radial-gradient(120% 72% at 50% 0%, #fffdf7 0%, rgba(255, 253, 247, 0) 58%),
    linear-gradient(180deg, #fffaf0 0%, #fdf4e5 58%, #fbeeda 100%);
  box-shadow:
    0 24px 34px -24px rgba(16, 8, 26, 0.72),
    0 10px 18px -14px rgba(16, 8, 26, 0.42),
    0 0 0 6px rgba(255, 243, 226, 0.07),
    0 1px 0 rgba(255, 255, 255, 0.8) inset;
}
/* 纸纹（在内容之下） */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__letter::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 0;
  border-radius: inherit;
  pointer-events: none;
  opacity: 0.44;
  background-image:
    radial-gradient(rgba(157, 102, 100, 0.16) 0.7px, transparent 1px),
    radial-gradient(rgba(255, 255, 255, 0.6) 0.6px, transparent 0.9px);
  background-size: 4.2px 4.2px, 6.2px 6.2px;
  background-position: 0 0, 2px 3px;
}
/* 手账内框虚线 */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__letter::after {
  content: "";
  position: absolute;
  inset: 4px;
  z-index: 0;
  border: 1px dashed rgba(160, 102, 114, 0.27);
  border-radius: 21px;
  border-radius: 8.1cqw;
  pointer-events: none;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__letter > * { position: relative; z-index: 1; }

/* 纸胶带（横贴在纸卡上沿） */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__tape {
  position: absolute;
  z-index: 3;
  top: -10.2px;
  top: -3.4cqw;
  left: 50%;
  width: 80px;
  height: 20px;
  width: 26.6cqw;
  height: 6.7cqw;
  transform: translateX(-50%) rotate(-2.4deg);
  border-radius: 3px;
  border-radius: 1cqw;
  background:
    repeating-linear-gradient(112deg,
      rgba(255, 248, 236, 0) 0,
      rgba(255, 248, 236, 0) 4.2px,
      rgba(255, 248, 236, 0.5) 4.2px,
      rgba(255, 248, 236, 0.5) 6.2px),
    linear-gradient(180deg, rgba(240, 174, 182, 0.96) 0%, rgba(226, 143, 160, 0.96) 100%);
  box-shadow:
    0 5px 9px -5px rgba(60, 26, 44, 0.55),
    0 1px 0 rgba(255, 255, 255, 0.35) inset;
  opacity: 0.96;
}

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__eyebrow {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5.4px;
  gap: 1.8cqw;
  width: fit-content;
  margin: 0 auto;
  padding: 4.6px 10.2px 4.6px 11.4px;
  padding: 1.5cqw 3.4cqw 1.5cqw 3.8cqw;
  border: 1px solid rgba(177, 98, 116, 0.3);
  border-radius: 999px;
  background: rgba(245, 209, 203, 0.36);
  color: var(--mail-rose);
  font-family: var(--mail-serif);
  font-size: 11.1px;
  font-size: 3.7cqw;
  font-weight: 600;
  letter-spacing: 0.24em;
  line-height: 1.3;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__eyebrow-star {
  flex: none;
  width: 9px;
  height: 9px;
  width: 2.9cqw;
  height: 2.9cqw;
  color: #bd8656;
}

/* 手绘空信封（inline SVG） */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__art {
  width: 104%;
  margin: 5.4px 0 0 -2%;
  margin: 1.8cqw -2% 0;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__drawing { width: 100%; height: auto; overflow: visible; }

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__lead {
  margin-top: 3.6px;
  margin-top: 1.2cqw;
  text-align: center;
  font-family: var(--mail-serif);
  font-size: 25.2px;
  font-size: 8.4cqw;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: 0.05em;
  color: var(--mail-rose);
}
/* 手账荧光笔：只在字底刷一道淡玫色，不遮字 */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__lead-mark {
  display: inline-block;
  padding: 0 0.1em 0.06em;
  border-radius: 0.12em;
  background-image: linear-gradient(180deg,
    rgba(246, 202, 184, 0) 61%,
    rgba(246, 202, 184, 0.66) 61%,
    rgba(246, 202, 184, 0.66) 94%,
    rgba(246, 202, 184, 0) 94%);
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__sub {
  margin-top: 4.2px;
  margin-top: 1.4cqw;
  text-align: center;
  font-family: var(--mail-hand);
  font-size: 15.6px;
  font-size: 5.2cqw;
  font-weight: 500;
  line-height: 1.7;
  letter-spacing: 0.06em;
  color: var(--mail-plum);
}

.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__rule {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6.6px;
  gap: 2.2cqw;
  margin-top: 9.6px;
  margin-top: 3.2cqw;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__rule-line {
  display: block;
  width: 25.2px;
  width: 8.4cqw;
  height: 1px;
  background: linear-gradient(90deg, rgba(143, 44, 74, 0), rgba(143, 44, 74, 0.42));
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__rule-line--r { transform: scaleX(-1); }
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__rule-heart {
  flex: none;
  width: 9.6px;
  height: 9.6px;
  width: 3.2cqw;
  height: 3.2cqw;
  color: #b54864;
}

/* ---------- 底部小纸签 ---------- */
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__foot {
  display: flex;
  justify-content: center;
  padding-top: 3.6px;
  padding-top: 1.2cqw;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__note {
  display: inline-flex;
  align-items: center;
  gap: 4.8px;
  gap: 1.6cqw;
  margin: 0;
  padding: 4.5px 11.4px;
  padding: 1.5cqw 3.8cqw;
  border: 1px dashed rgba(74, 47, 71, 0.46);
  border-radius: 999px;
  background: rgba(255, 248, 236, 0.62);
  color: var(--mail-plum);
  font-family: var(--mail-serif);
  font-size: 11.4px;
  font-size: 3.8cqw;
  font-weight: 500;
  letter-spacing: 0.14em;
  line-height: 1.4;
  white-space: nowrap;
  box-shadow: 0 6px 14px -12px rgba(50, 26, 40, 0.4);
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__note-icon {
  flex: none;
  width: 11px;
  height: 11px;
  width: 4cqw;
  height: 4cqw;
  color: var(--mail-rose-brand);
}

/* ---------- 交互反馈（唯一可点控件：返回主屏） ---------- */
@media (hover: hover) {
  .dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back:hover {
    background: #fffefa;
    color: #3f2a44;
    transform: translateY(-1px);
    box-shadow:
      0 10px 18px -9px rgba(15, 8, 24, 0.75),
      0 1px 0 #ffffff inset,
      0 0 0 4px rgba(255, 240, 222, 0.16);
  }
  .dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back:hover .dsh-phone-mail__back-icon { transform: translateX(-1.5px); }
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back:active {
  transform: translateY(0) scale(0.97);
  background: #f6e8d5;
  box-shadow: 0 3px 7px -5px rgba(15, 8, 24, 0.7), 0 1px 0 rgba(255, 255, 255, 0.7) inset;
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back:focus-visible {
  outline: 2px solid #ffe7b4;
  outline-offset: 2px;
  background: #fffefa;
  color: #3f2a44;
  box-shadow:
    0 0 0 5px rgba(143, 44, 74, 0.9),
    0 10px 18px -9px rgba(15, 8, 24, 0.75);
}
.dsh-phone-mail.dsh-phone-mailview .dsh-phone-mail__back:focus-visible .dsh-phone-mail__back-icon { transform: translateX(-1.5px); }

/* 尊重「减少动态效果」：没有循环动画，过渡也压到近零 */
@media (prefers-reduced-motion: reduce) {
  .dsh-phone-mail.dsh-phone-mailview,
  .dsh-phone-mail.dsh-phone-mailview *,
  .dsh-phone-mail.dsh-phone-mailview *::before,
  .dsh-phone-mail.dsh-phone-mailview *::after {
    transition-duration: 0.01ms !important;
    transition-delay: 0ms !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    scroll-behavior: auto !important;
  }
}
`;

/* ================================================================================================
   模板：顶栏 → 奶油纸卡（空信箱 / 手绘空信封 / 两行文案 / 小星线）→ 底部纸签
   ================================================================================================ */

const TEMPLATE = `<section class="dsh-phone-mail dsh-phone-mailview" data-phone-mail="root" aria-labelledby="dsh-phone-mail-title">
  <svg class="dsh-phone-mail__sky" viewBox="0 0 300 640" preserveAspectRatio="xMidYMin slice" aria-hidden="true" focusable="false">
    <defs>
      <path id="dsh-mail-sky-spark" d="M0-6C1-2.2 2.2-1 6 0 2.2 1 1 2.2 0 6-1 2.2-2.2 1-6 0-2.2-1-1-2.2 0-6Z"/>
    </defs>
    <g fill="#ffe9c4">
      <use href="#dsh-mail-sky-spark" transform="translate(84 74) scale(.56)" opacity=".82"/>
      <use href="#dsh-mail-sky-spark" transform="translate(60 92) scale(.32)" opacity=".62"/>
      <use href="#dsh-mail-sky-spark" transform="translate(108 62) scale(.26)" opacity=".68"/>
      <use href="#dsh-mail-sky-spark" transform="translate(196 74) scale(.42)" opacity=".8"/>
      <use href="#dsh-mail-sky-spark" transform="translate(158 56) scale(.24)" opacity=".6"/>
      <use href="#dsh-mail-sky-spark" transform="translate(268 62) scale(.3)" opacity=".55"/>
      <use href="#dsh-mail-sky-spark" transform="translate(36 112) scale(.34)" opacity=".55"/>
      <use href="#dsh-mail-sky-spark" transform="translate(264 130) scale(.28)" opacity=".5"/>
      <use href="#dsh-mail-sky-spark" transform="translate(146 96) scale(.22)" opacity=".5"/>
    </g>
    <g fill="#fff3e2">
      <circle cx="72" cy="62" r="1.1" opacity=".68"/>
      <circle cx="124" cy="74" r="1.3" opacity=".55"/>
      <circle cx="176" cy="66" r="1" opacity=".6"/>
      <circle cx="214" cy="58" r="1.2" opacity=".52"/>
      <circle cx="250" cy="70" r="1" opacity=".65"/>
      <circle cx="48" cy="80" r="1.2" opacity=".58"/>
      <circle cx="98" cy="104" r="1.4" opacity=".7"/>
      <circle cx="232" cy="122" r="1.1" opacity=".55"/>
      <circle cx="22" cy="98" r="1" opacity=".5"/>
    </g>
    <g transform="translate(232 84) scale(1.02)" opacity=".92">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" fill="#f5d391"/>
    </g>
    <g fill="#b07383" opacity=".55">
      <circle cx="32" cy="566" r="1.4"/>
      <circle cx="43" cy="585" r="1"/>
      <circle cx="268" cy="558" r="1.3"/>
      <circle cx="259" cy="580" r="1"/>
      <circle cx="24" cy="612" r="1.2"/>
    </g>
  </svg>

  <div class="dsh-phone-mail__inner">
    <header class="dsh-phone-mail__bar">
      <button type="button" class="dsh-phone-mail__back" data-phone-autofocus aria-label="回到手机主屏">
        <svg class="dsh-phone-mail__back-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M9.6 3.1 4.7 8l4.9 4.9" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="dsh-phone-mail__back-text">主屏</span>
      </button>
      <div class="dsh-phone-mail__heading">
        <span class="dsh-phone-mail__seal" aria-hidden="true">信</span>
        <h1 class="dsh-phone-mail__title" id="dsh-phone-mail-title">信箱</h1>
        <svg class="dsh-phone-mail__title-star" viewBox="-8 -8 16 16" aria-hidden="true" focusable="false">
          <path d="M0-6.2C1.1-2.3 2.3-1.1 6.2 0 2.3 1.1 1.1 2.3 0 6.2-1.1 2.3-2.3 1.1-6.2 0-2.3-1.1-1.1-2.3 0-6.2Z" fill="currentColor"/>
        </svg>
      </div>
      <span class="dsh-phone-mail__count" title="空信箱">0 封</span>
    </header>

    <div class="dsh-phone-mail__stage">
      <article class="dsh-phone-mail__letter" aria-label="空信箱">
        <span class="dsh-phone-mail__tape" aria-hidden="true"></span>

        <p class="dsh-phone-mail__eyebrow">
          <svg class="dsh-phone-mail__eyebrow-star" viewBox="-8 -8 16 16" aria-hidden="true" focusable="false">
            <path d="M0-6.4C1.2-2.4 2.4-1.2 6.4 0 2.4 1.2 1.2 2.4 0 6.4-1.2 2.4-2.4 1.2-6.4 0-2.4-1.2-1.2-2.4 0-6.4Z" fill="currentColor"/>
          </svg>
          <span>空信箱</span>
          <svg class="dsh-phone-mail__eyebrow-star" viewBox="-8 -8 16 16" aria-hidden="true" focusable="false">
            <path d="M0-6.4C1.2-2.4 2.4-1.2 6.4 0 2.4 1.2 1.2 2.4 0 6.4-1.2 2.4-2.4 1.2-6.4 0-2.4-1.2-1.2-2.4 0-6.4Z" fill="currentColor"/>
          </svg>
        </p>

        <div class="dsh-phone-mail__art">
          <svg class="dsh-phone-mail__drawing" viewBox="0 0 280 198" role="img" aria-label="一只打开的空信封，里面还没有信，几颗小星星从封口飘出来">
            <defs>
              <linearGradient id="dsh-mail-grad-flap" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#f2b8ba"/>
                <stop offset="1" stop-color="#e1939f"/>
              </linearGradient>
              <linearGradient id="dsh-mail-grad-body" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#fffdf6"/>
                <stop offset="1" stop-color="#fcedd8"/>
              </linearGradient>
              <linearGradient id="dsh-mail-grad-mouth" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#9d4e66"/>
                <stop offset="1" stop-color="#c77c8b"/>
              </linearGradient>
              <linearGradient id="dsh-mail-grad-seal" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#cb5a75"/>
                <stop offset="1" stop-color="#9c304f"/>
              </linearGradient>
              <path id="dsh-mail-art-spark" d="M0-7C1.2-2.6 2.6-1.2 7 0 2.6 1.2 1.2 2.6 0 7-1.2 2.6-2.6 1.2-7 0-2.6-1.2-1.2-2.6 0-7Z"/>
            </defs>

            <!-- 淡粉光晕 + 手绘虚线圈 -->
            <circle cx="140" cy="110" r="82" fill="#f6d7cf" opacity="0.5"/>
            <circle cx="140" cy="108" r="87" fill="none" stroke="#d7a0a7" stroke-width="1.3" stroke-dasharray="0.8 7" stroke-linecap="round" opacity="0.72"/>

            <!-- 星星与月牙 -->
            <use href="#dsh-mail-art-spark" transform="translate(110 24) scale(.42)" fill="#ecc27b"/>
            <use href="#dsh-mail-art-spark" transform="translate(86 68) scale(.5)" fill="#edc57e"/>
            <use href="#dsh-mail-art-spark" transform="translate(62 76) scale(.32)" fill="#c98d9c"/>
            <use href="#dsh-mail-art-spark" transform="translate(32 70) scale(.4)" fill="#ecc27b"/>
            <use href="#dsh-mail-art-spark" transform="translate(220 22) scale(.56)" fill="#ecc27b"/>
            <use href="#dsh-mail-art-spark" transform="translate(228 52) scale(.34)" fill="#c98d9c"/>
            <use href="#dsh-mail-art-spark" transform="translate(252 112) scale(.52)" fill="#ecc27b"/>
            <use href="#dsh-mail-art-spark" transform="translate(226 122) scale(.32)" fill="#c98d9c"/>
            <use href="#dsh-mail-art-spark" transform="translate(28 108) scale(.36)" fill="#d7a0a7"/>
            <use href="#dsh-mail-art-spark" transform="translate(252 164) scale(.34)" fill="#ecc27b"/>
            <circle cx="120" cy="38" r="1.5" fill="#d7a0a7"/>
            <circle cx="72" cy="60" r="1.2" fill="#e0b0a8"/>
            <circle cx="258" cy="134" r="1.3" fill="#e0b0a8"/>
            <circle cx="24" cy="148" r="1.2" fill="#d7a0a7"/>
            <circle cx="208" cy="40" r="1.4" fill="#e0b0a8"/>
            <circle cx="236" cy="140" r="1.2" fill="#d7a0a7"/>

            <!-- 小星星飘出的虚线轨迹 -->
            <path d="M210 84C222 72 228 58 226 42 225 34 222 28 218 24" fill="none" stroke="#c2869a" stroke-width="1.9" stroke-linecap="round" stroke-dasharray="0.5 5.6"/>

            <!-- 纸胶带邮戳 + 「空」邮票 -->
            <g transform="rotate(-7 47 42)">
              <rect x="31" y="23" width="32" height="38" rx="4.5" fill="#fdf1e4" stroke="#b37c88" stroke-width="1.3" stroke-dasharray="2.4 2.2"/>
              <rect x="35.5" y="27.5" width="23" height="29" rx="2.5" fill="#f6d2ca"/>
              <text x="47" y="47.5" text-anchor="middle" font-family="'Noto Serif SC','Songti SC','SimSun',serif" font-size="15" font-weight="700" fill="#8f2c4a" aria-hidden="true">空</text>
            </g>
            <g fill="none" stroke="#b37c88" stroke-width="1.2" stroke-linecap="round" opacity="0.85">
              <circle cx="76" cy="44" r="9.5" stroke-dasharray="2.2 2.6"/>
              <path d="M88 40c2.4-1.6 4.8-1.6 7.2 0s4.8 1.6 7.2 0M88 44c2.4-1.6 4.8-1.6 7.2 0s4.8 1.6 7.2 0M88 48c2.4-1.6 4.8-1.6 7.2 0s4.8 1.6 7.2 0"/>
            </g>
            <use href="#dsh-mail-art-spark" transform="translate(76 44) scale(.5)" fill="#b37c88"/>

            <!-- 信封落在纸上的柔影 -->
            <ellipse cx="140" cy="184" rx="86" ry="9" fill="#b9808f" opacity="0.28"/>
            <ellipse cx="140" cy="183" rx="52" ry="5" fill="#8f5368" opacity="0.16"/>

            <!-- 小花与叶（左右各一枝，衬在信封后） -->
            <g>
              <path d="M66 182C56 176 47 164 44 152 42 145 41 139 40 134" fill="none" stroke="#7e8d78" stroke-width="2" stroke-linecap="round"/>
              <path d="M54 168C46 166 40 158 40 149 48 150 55 158 54 168Z" fill="#9aab93" stroke="#65775f" stroke-width="1.2" stroke-linejoin="round"/>
              <path d="M45 154C37 152 32 144 33 136 41 138 46 146 45 154Z" fill="#a9b7a0" stroke="#65775f" stroke-width="1.2" stroke-linejoin="round"/>
              <path d="M55 177C60 168 68 163 77 162 74 171 66 177 55 177Z" fill="#8fa087" stroke="#65775f" stroke-width="1.2" stroke-linejoin="round"/>
              <g transform="translate(40 131)">
                <g fill="#f8cfcc" stroke="#b26e81" stroke-width="1">
                  <ellipse cx="0" cy="-4.6" rx="3.1" ry="4.3"/>
                  <ellipse cx="0" cy="-4.6" rx="3.1" ry="4.3" transform="rotate(72)"/>
                  <ellipse cx="0" cy="-4.6" rx="3.1" ry="4.3" transform="rotate(144)"/>
                  <ellipse cx="0" cy="-4.6" rx="3.1" ry="4.3" transform="rotate(216)"/>
                  <ellipse cx="0" cy="-4.6" rx="3.1" ry="4.3" transform="rotate(288)"/>
                </g>
                <circle cx="0" cy="0" r="2.5" fill="#f2ce88" stroke="#b07c6a" stroke-width="0.9"/>
              </g>
              <circle cx="53" cy="148" r="2.4" fill="#e7a0a8" stroke="#a86073" stroke-width="0.8"/>
              <circle cx="31" cy="146" r="1.8" fill="#f2ce88"/>
            </g>
            <g>
              <path d="M214 182C226 176 234 166 239 154 242 148 243 144 243 141" fill="none" stroke="#7e8d78" stroke-width="2" stroke-linecap="round"/>
              <path d="M228 168C236 166 243 159 244 150 236 151 229 158 228 168Z" fill="#9aab93" stroke="#65775f" stroke-width="1.2" stroke-linejoin="round"/>
              <path d="M238 155C246 153 251 146 251 138 243 140 238 147 238 155Z" fill="#a9b7a0" stroke="#65775f" stroke-width="1.2" stroke-linejoin="round"/>
              <path d="M220 178C224 170 232 165 241 164 238 173 230 179 220 178Z" fill="#8fa087" stroke="#65775f" stroke-width="1.2" stroke-linejoin="round"/>
              <g transform="translate(243 137)">
                <g fill="#fbe4d2" stroke="#b98a86" stroke-width="0.95">
                  <ellipse cx="0" cy="-4" rx="2.7" ry="3.7"/>
                  <ellipse cx="0" cy="-4" rx="2.7" ry="3.7" transform="rotate(72)"/>
                  <ellipse cx="0" cy="-4" rx="2.7" ry="3.7" transform="rotate(144)"/>
                  <ellipse cx="0" cy="-4" rx="2.7" ry="3.7" transform="rotate(216)"/>
                  <ellipse cx="0" cy="-4" rx="2.7" ry="3.7" transform="rotate(288)"/>
                </g>
                <circle cx="0" cy="0" r="2.2" fill="#e8a0a8" stroke="#a86073" stroke-width="0.8"/>
              </g>
              <circle cx="251" cy="150" r="2.2" fill="#e7a0a8" stroke="#a86073" stroke-width="0.8"/>
              <circle cx="232" cy="158" r="1.8" fill="#f2ce88"/>
            </g>

            <!-- 打开的空信封（微微歪一点，手账感） -->
            <g transform="rotate(-2.2 140 130)">
              <!-- 翻开的封盖（背面朝外：玫粉） -->
              <path d="M68 93C86 76 118 44 140 24 145 20 151 20 156 24 180 44 204 70 214 93Z" fill="url(#dsh-mail-grad-flap)" stroke="#5c3b55" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round"/>
              <!-- 封盖内衬 -->
              <path d="M86 91C100 77 126 49 145 36 149 33 153 33 157 36 174 50 194 73 204 91Z" fill="#f8d5cf" stroke="#dc9fa7" stroke-width="1.2" stroke-dasharray="2.6 2.8" stroke-linecap="round" opacity="0.95"/>
              <use href="#dsh-mail-art-spark" transform="translate(147 58) scale(.82)" fill="#f6d590" stroke="#a36372" stroke-width="1.2" stroke-linejoin="round"/>

              <!-- 信封前片 -->
              <path d="M73 91H207Q216 91 216 100V165Q216 175 206 175H74Q64 175 64 165V100Q64 91 73 91Z" fill="url(#dsh-mail-grad-body)"/>
              <!-- 空空的封口（内侧暗玫色） -->
              <path d="M67 93L140 128L213 93Z" fill="url(#dsh-mail-grad-mouth)"/>
              <path d="M72 95L140 125L208 95" fill="none" stroke="#6f3349" stroke-width="3.4" stroke-linejoin="round" opacity="0.2"/>
              <!-- 底部折面淡影 -->
              <path d="M67 174L140 128L213 174Z" fill="#f8e8d1" opacity="0.85"/>
              <!-- 前片 V 口 / 折痕 / 外轮廓 -->
              <path d="M67 93L140 128L213 93" fill="none" stroke="#5c3b55" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
              <path d="M66 173L140 128L214 173" fill="none" stroke="#9a6472" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.45"/>
              <path d="M73 91H207Q216 91 216 100V165Q216 175 206 175H74Q64 175 64 165V100Q64 91 73 91Z" fill="none" stroke="#5c3b55" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round"/>

              <!-- 火漆印（信还没写，印先封着等） -->
              <circle cx="140" cy="130.2" r="13.4" fill="#5b2a40" opacity="0.26"/>
              <circle cx="140" cy="128" r="13.2" fill="url(#dsh-mail-grad-seal)" stroke="#7f2944" stroke-width="1.2"/>
              <circle cx="140" cy="128" r="9.7" fill="none" stroke="#ffd9c2" stroke-width="1" stroke-dasharray="1.8 2.8" opacity="0.8"/>
              <path d="M140 133.2c-4.4-2.9-7.2-5.2-7.2-8.2 0-1.8 1.3-3.1 3-3.1 1.1 0 2.1 0.6 2.8 1.6l1.4 1.9 1.4-1.9c0.7-1 1.7-1.6 2.8-1.6 1.7 0 3 1.3 3 3.1 0 3-2.8 5.3-7.2 8.2Z" fill="#ffe9d4"/>
              <path d="M131.9 121.4a10.4 10.4 0 0 1 6.2-2.6" fill="none" stroke="#ffd9c2" stroke-width="1.5" stroke-linecap="round" opacity="0.55"/>
            </g>
          </svg>
        </div>

        <p class="dsh-phone-mail__lead"><span class="dsh-phone-mail__lead-mark">还没有信。</span></p>
        <p class="dsh-phone-mail__sub">过节的时候，我会写给你。</p>

        <div class="dsh-phone-mail__rule" aria-hidden="true">
          <span class="dsh-phone-mail__rule-line"></span>
          <svg class="dsh-phone-mail__rule-heart" viewBox="0 0 16 16" focusable="false">
            <path d="M8 14.2 2.4 8.9C0.9 7.5 0.6 5.3 1.7 3.6 2.9 1.7 5.5 1.4 7.1 2.9L8 3.7l0.9-0.8c1.6-1.5 4.2-1.2 5.4 0.7 1.1 1.7 0.8 3.9-0.7 5.3L8 14.2Z" fill="currentColor"/>
          </svg>
          <span class="dsh-phone-mail__rule-line dsh-phone-mail__rule-line--r"></span>
        </div>
      </article>
    </div>

    <footer class="dsh-phone-mail__foot">
      <p class="dsh-phone-mail__note">
        <svg class="dsh-phone-mail__note-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <rect x="1.6" y="3.4" width="12.8" height="9.2" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.4"/>
          <path d="m2.3 4.7 5.7 4.3 5.7-4.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>留一封，等过节</span>
      </p>
    </footer>
  </div>
</section>`;

/* ================================================================================================
   挂载 / 卸载
   ================================================================================================ */

function ensureStyle(doc) {
  let el = null;
  try { el = doc.getElementById(STYLE_ID); } catch { el = null; }
  if (!el) {
    el = doc.createElement('style');
    el.id = STYLE_ID;
    try { el.setAttribute('data-phone-mail', 'style'); } catch { /* ignore */ }
    const parent = doc.head || doc.documentElement;
    if (parent) parent.appendChild(el);
  }
  // 同 id 样式已存在（重复挂载 / 热更新）时以当前模块为准。
  if (el.textContent !== CSS) el.textContent = CSS;
  return el;
}

/**
 * 把「信」App 的空信箱视图挂到外壳屏幕上。
 * @param {HTMLElement} host 外壳的 .dsh-phone-screen
 * @param {{ onBack?: Function }} [options] 返回主屏回调（点击「主屏」按钮时调用；非函数则忽略）
 * @returns {() => void} cleanup：移除监听与根节点；可重复调用，不 throw。
 */
export function mountMail(host, { onBack } = {}) {
  const noop = function cleanupNoop() {};
  if (!host || typeof host !== 'object' || !host.ownerDocument) return noop;
  const doc = host.ownerDocument;
  const onBackFn = typeof onBack === 'function' ? onBack : null;

  const win = doc.defaultView || null;

  ensureStyle(doc);

  // 先清 host 旧内容（只清 host 的子节点，不动 host 自身属性以外的外壳结构）。
  while (host.firstChild) host.removeChild(host.firstChild);

  // 标记当前视图（lead 契约：host.dataset.phoneView = 'mail'）。
  try { host.dataset.phoneView = VIEW_NAME; } catch { /* ignore */ }

  // 静态模板（无任何用户数据/外部资源），一次性写进 host。
  host.insertAdjacentHTML('beforeend', TEMPLATE);
  const root = host.querySelector('.dsh-phone-mail.dsh-phone-mailview');
  if (!root) return noop;
  const back = root.querySelector('[data-phone-autofocus]');

  let alive = true;
  let frame = 0;
  let timer = 0;

  function handleBack() {
    if (!alive) return;
    if (onBackFn) onBackFn();
  }
  if (back) back.addEventListener('click', handleBack);

  // 外壳在 mountMail 返回后会同步聚焦 [data-phone-autofocus]。这里只做一帧兜底：
  // 若那一帧焦点仍不在 host 内（外壳没来得及聚焦），才把焦点放回返回按钮，避免抢外壳的焦点。
  function focusFallback() {
    frame = 0;
    if (!alive || !back || !root || root.parentNode !== host) return;
    if (host.isConnected === false) return;
    const active = doc.activeElement;
    if (active && host.contains(active)) return; // 外壳（或用户）已经聚焦在屏内，不打扰
    try { back.focus({ preventScroll: true }); } catch { try { back.focus(); } catch { /* ignore */ } }
  }
  if (win && typeof win.requestAnimationFrame === 'function') {
    frame = win.requestAnimationFrame(focusFallback);
  } else {
    timer = setTimeout(focusFallback, 16);
  }

  function cleanup() {
    if (!alive) return;
    alive = false;

    if (frame && win && typeof win.cancelAnimationFrame === 'function') {
      try { win.cancelAnimationFrame(frame); } catch { /* ignore */ }
    }
    frame = 0;
    if (timer) { clearTimeout(timer); timer = 0; }

    if (back) {
      try { back.removeEventListener('click', handleBack); } catch { /* ignore */ }
    }

    // 只有当前根还在 host 里时才移除它（防止误删已经重新挂载的新视图）。
    const owned = !!(root && root.parentNode === host);
    if (owned) {
      try { host.removeChild(root); } catch { /* ignore */ }
    }

    // 仅当 host 仍标着 mail、且 host 里已没有新的 mail 根时，才收尾 data-phone-view。
    try {
      if (host.dataset && host.dataset.phoneView === VIEW_NAME && !host.querySelector('.dsh-phone-mail.dsh-phone-mailview')) {
        delete host.dataset.phoneView;
      }
    } catch { /* ignore */ }
  }

  return cleanup;
}

export default mountMail;
