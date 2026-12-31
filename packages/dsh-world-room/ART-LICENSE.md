# 许可分列（代码与美术不是同一种许可）

`dsh-world-room` 0.2.0 是一个**代码与素材分别授权**的包。请按下面四类分别理解；不要把整个包笼统说成「社区非商业材料」，也不要把非商业的角色美术说成 MIT。

| 内容 | 范围 | 许可 |
|---|---|---|
| **代码** | `index.html` 的样式与启动脚本、`js/**`（含 3D 场景模块与 `handbook.js`、`handbook-bridge.js`）、`handbook.html` 以及仓库根的 `tests/handbook-check.mjs`、`tests/handbook-smoke.mjs` | **MIT**（见 [`LICENSE`](LICENSE)、[`credits/Room-MIT.txt`](credits/Room-MIT.txt)） |
| **基础房间与 Three.js** | 基础小屋/房间设计来自 `chenkezhen480/dsh-world` 的 `dsh-world-room`；`vendor/three/**` 的 Three.js 及其随附示例模块 | **MIT**（[`credits/Room-MIT.txt`](credits/Room-MIT.txt)、[`credits/Three-MIT.txt`](credits/Three-MIT.txt)、[`vendor/three/LICENSE`](vendor/three/LICENSE)） |
| **角色美术与改编素材** | `her/` 的角色静帧与 `.webm` 动画、`poses/` 与 `actor.png` 的姿态/动作图集，以及本项目对角色做的分层、去背、局部补绘、站坐姿/步态适配、表情与手型、道具与动作设计等改编 | **CC BY-NC-SA 4.0**（非商业、署名、相同方式共享；见下文与 [`credits/Character.md`](credits/Character.md)） |
| **天气数据** | 页面运行时从 Open-Meteo 取得并展示的天气/预报数据（本包不内嵌任何具体观测记录或城市） | **CC BY 4.0**（见下文） |

> `package.json` 的 `"license": "MIT AND CC-BY-NC-SA-4.0"` 是 SPDX 混合许可表达式：**代码按 MIT，角色美术/改编素材按 CC BY-NC-SA 4.0，两项条件对同一分发物同时适用**（不是二选一或任选其一）。不能只写 `MIT` 的原因：MIT 不含非商业（NC）与相同方式共享（SA）条件，而角色美术来自带 NC/SA 要求的上游素材与改编，不能在未获额外授权时把它再许可为 MIT；也不能只写 `CC-BY-NC-SA-4.0`，因为代码本身是 MIT。逐项范围、义务与署名要求以本文件、[`CREDITS.md`](CREDITS.md) 与 `credits/` 为准。

## 1. 代码：MIT

Copyright (c) 2026 ckz；本项目的整理与新增代码由 dsh-world 项目贡献者完成。完整 MIT 文本见 [`LICENSE`](LICENSE)（与 `credits/Room-MIT.txt` 相同）。Three.js 的 MIT 文本见 [`credits/Three-MIT.txt`](credits/Three-MIT.txt)（`vendor/three/LICENSE` 同文）。

在遵守 MIT 条件（保留版权与许可声明）的前提下，代码可用于商业目的、修改与再分发。**但代码许可不覆盖角色美术**：当你在同一分发物里使用角色美术时，还要遵守下一节。

## 2. 角色美术与改编素材：CC BY-NC-SA 4.0

本包中的角色美术（包括但不限于 `her/` 的角色静帧与动画片段、`poses/` 与 `actor.png` 的姿态/动作图集，以及本项目对角色所做的改编）由本项目在下列上游素材的基础上整理、补绘和设计，按 [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International（CC BY-NC-SA 4.0）](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans) 提供：

- **非商业（BY-NC）**：不得将角色美术用于商业目的。
- **署名（BY）**：须保留作者、来源、许可与修改说明。至少包括：
  - 角色标准图作者 **YunYueSama**，仓库 <https://github.com/YunYueSama/codex-deepseek-pet>；保留 `Copyright (c) 2026 YunYueSama` 与随附的 [`credits/YunYueSama-ATTRIBUTION-1.0.txt`](credits/YunYueSama-ATTRIBUTION-1.0.txt)。
  - 鲸鱼娘原始形象作者 **上善无形**（<https://www.bilibili.com/opus/1231977657712771073>）；DeepSeek 女仆形象二次设计 **ZipZipPipe**（<https://www.bilibili.com/opus/1247156596114456581>）。
  - 原有角色静帧与动画来自 **PC2005-cloud/dsh-pet**（<https://github.com/PC2005-cloud/dsh-pet>）；保留 [`credits/NOTICE.md`](credits/NOTICE.md) 与 [`her/NOTICE.md`](her/NOTICE.md)。
  - 明确说明本项目对原素材做了修改（修改记录见 [`credits/Character.md`](credits/Character.md)）。
- **相同方式共享（BY-SA）**：分发改编后的角色美术时，须在相同许可（CC BY-NC-SA 4.0）下提供，并保留上述署名与许可链接。

上表的「角色美术」不包括：代码、界面布局与图标、天气数据、通用手账示例文字（手账示例为通用虚构内容）。这些各自按上表的许可处理。上游 `YunYueSama-ATTRIBUTION-1.0.txt` 对其有权授权的材料另有署名要求；本包同时保留该文件，任何使用都不得违反其条款。CC BY-NC-SA 4.0 仅在项目作者有权授权的范围内适用；第三方参考、字体、依赖、商标等仍各自遵守原许可。使用 AI 生成或处理素材不扩大授权范围。

## 3. 天气数据：Open-Meteo，CC BY 4.0

Weather data by [Open-Meteo](https://open-meteo.com/) · [接口与使用条款](https://open-meteo.com/en/terms) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。

本包只包含展示与取数代码，不内嵌具体天气数据、采集记录或默认城市。页面在用户设置地点后，经 dsh-world 宿主代理读取 Open-Meteo；没有地点时显示「暂无天气」。保留本署名即满足 CC BY 4.0 的署名要求（修改数据时还须说明修改）。

## 4. 没有随包的用户内容

本包**不包含**任何用户的手账正文、画册图片、聊天记录、归档或私人资料。手账四本在运行时读取安装它的那个世界自己的 `room/` 目录（`shelf-index` / `shelf-text` / `shelf-audio` 由宿主提供）；这些内容归用户所有，不在本包的许可范围内。旧的私人画册、画画理由、归档速查与演示天气数据已从本包删除。

## 5. 再分发时请保留

- [`LICENSE`](LICENSE)、[`credits/`](credits/)、[`her/NOTICE.md`](her/NOTICE.md)、[`vendor/three/LICENSE`](vendor/three/LICENSE)、[`CREDITS.md`](CREDITS.md)、本 `ART-LICENSE.md`；
- 若修改了角色美术，请更新修改说明并沿用 CC BY-NC-SA 4.0；
- 若修改了代码，保留 MIT 版权与许可声明即可，并请继续保留角色美术的署名与许可。

如对本许可分列有疑问，以 [`CREDITS.md`](CREDITS.md)、`credits/` 下的原始声明与各上游仓库的许可文本为准。
