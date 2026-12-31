# 署名、来源和修改记录

`dsh-world-room` 0.2.0 的**代码按 MIT**，**角色美术与改编素材按 CC BY-NC-SA 4.0**（非商业、署名、相同方式共享），基础房间与 Three.js 按 MIT，天气数据按 CC BY 4.0；`package.json` 用 SPDX 表达式 `MIT AND CC-BY-NC-SA-4.0` 表示代码与美术条件同时适用（原因与范围见 [`ART-LICENSE.md`](ART-LICENSE.md)）。逐类范围与要求见 [`ART-LICENSE.md`](ART-LICENSE.md)；请连同 `credits/` 一起保留本说明。作者和项目名称用于注明来源，不表示对本包的认可或背书。

## 小屋和渲染

- 基础小屋来自 [chenkezhen480/dsh-world](https://github.com/chenkezhen480/dsh-world) 的 dsh-world-room。Copyright (c) 2026 ckz。[随附 MIT 声明](credits/Room-MIT.txt)。
- [Three.js](https://threejs.org/)，Copyright © 2010–2026 three.js authors。[随附 MIT 声明](credits/Three-MIT.txt)；运行时文件在 `vendor/three/`，旁边也保留了 [`vendor/three/LICENSE`](vendor/three/LICENSE)。
- 原有角色静帧和视频来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)。[文件对应关系及随附声明](credits/NOTICE.md)（`her/NOTICE.md` 同步保留）。这些素材现在以静态文件放在 `her/`（`still.png` 与 15 个 `.webm`），不再内嵌于 `index.html`；`poses/`、`art/` 与 `actor.png` 同样是随包的公开静态美术。
- 讨论原型调整了房间、庭院、渲染策略、天气和活动展示；本包把该原型的房间本体整理为 `dsh-world-room@0.2.0`：保留 3D 房间、庭院、角色姿态与动作图集、热区与天气牌；手账接入四本真界面（日记 / 画册 / 笔记 / 其他），手机接入主屏与空信箱；旧的离线演示脚本、演示数据、私人画册与画画理由不再带走。

## 角色与概念美术（CC BY-NC-SA 4.0）

- 原始鲸鱼娘形象作者 [上善无形](https://www.bilibili.com/opus/1231977657712771073)，女仆版二次设计 [ZipZipPipe](https://www.bilibili.com/opus/1247156596114456581)。
- **作者：YunYueSama**<br>
  **仓库：<https://github.com/YunYueSama/codex-deepseek-pet>**<br>
  Copyright (c) 2026 YunYueSama。[角色标准图](https://github.com/YunYueSama/codex-deepseek-pet/blob/7661c8b304c5400701f91da01b1a643a207331de/design/character-standard.png) · [素材适用范围](https://github.com/YunYueSama/codex-deepseek-pet/blob/7661c8b304c5400701f91da01b1a643a207331de/ASSET_LICENSE.md) · [署名许可全文](credits/YunYueSama-ATTRIBUTION-1.0.txt)。
- 角色改编美术按 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans) 共享（非商业、署名、相同方式共享）。对已有角色进行了去背、分层、局部补绘、站坐姿和步态适配，增加眼部表情、手型、道具、阅读、电脑操作、用餐、烹饪和菜圃动作。局部补绘和设计使用生成式工具辅助。详见[拆分与修改记录](credits/Character.md)。
- 常服设计参考邦多利素世的[小肥鱼常服投稿](https://github.com/TreapGoGo/deepseek-whale-girl/issues/89)及[常服三视图](https://github.com/Iphsiibl/deepseek-whale-girl-gallery/blob/main/docs/community/issue-89-01.webp)，[画廊逐图署名](https://github.com/Iphsiibl/deepseek-whale-girl-gallery/blob/main/ATTRIBUTION.md)。试装以现有正面站姿为基础，重新绘制针织帽、衣物、挎包与腿套并对齐角色比例，沿用 CC BY-NC-SA 4.0。
- 庭院初雪为根据小屋场景生成的静态概念图。屋檐、地面和植被的积雪用于讨论视觉方向。页面不含降雪渲染或换装功能。

## 天气数据（CC BY 4.0）

[Weather data by Open-Meteo](https://open-meteo.com/) · [接口与使用条款](https://open-meteo.com/en/terms) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。

页面不默认任何城市，也不内置采集记录、演示城市或演示数值：未设置地点时显示「暂无天气」；地点由本机保存的地点、宿主定位或用户搜索选择决定，取数经 dsh-world 宿主代理完成。本包只保留展示与取数代码；页面上的作息、菜品与作物来自所连接世界的实时快照（未接入生活状态时按页面默认展示）。

## 手账、手机与占位层

- 手账四本（日记 / 画册 / 笔记 / 其他）的界面与文案为本项目原创；运行时只读取安装它的世界自己的 `room/` 目录（由宿主 `shelf-index` / `shelf-text` / `shelf-audio` 提供），不内置任何用户条目、画片、录音或计数。
- 手机的壁纸、图标与信封插画为本项目内嵌的原创 SVG/CSS 绘制，无外部图片、字体或网络请求；信箱为空态，不内置任何信件。
- 书桌电脑打开的是通用占位层「保险箱，还没打开」，不读取凭据，也不内置用户资料。
- 五斗柜的归档速查在当前版本仅显示中性的「归档暂不可读」空态，不读取远端归档，不含白名单、月份或私人文件名。

## 代码许可与贡献者

本包的**代码**（含 `index.html` 的内联样式与启动脚本、`js/**`（含 `handbook.js`、`handbook-bridge.js`）、`handbook.html`，以及仓库根的 `tests/handbook-check.mjs`、`tests/handbook-smoke.mjs`）按 MIT 许可。完整文本见 [`LICENSE`](LICENSE)。`package.json` 的 `license` 字段使用 SPDX 表达式 `MIT AND CC-BY-NC-SA-4.0`，表示代码（MIT）与角色美术（CC BY-NC-SA 4.0）条件同时适用，详见 [`ART-LICENSE.md`](ART-LICENSE.md)。

- 本次 `dsh-world-room` 0.2.0 与控制台整合贡献者：[jiaxusummer](https://github.com/jiaxusummer)（PR #254 / #251–#253）、[GirandolA-YH](https://github.com/GirandolA-YH)。
