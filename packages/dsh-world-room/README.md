# dsh-world-room 0.2.0 · 新版小屋整包

`dsh-world` 世界控制台里的小屋页面：新版 3D 房间与庭院、手账四本（日记 / 画册 / 笔记 / 其他）、书桌手机（主屏 + 空信箱）、热区与天气牌。由 `dsh-world` 在控制台的「小屋」标签里按需安装到 profile，**不单独运行**；页面由控制台在 `<world 前缀>/room/` 下提供。

本包只负责界面与取数。手账、天气与生活状态的数据都来自宿主：手账读取安装它的那个世界自己的 `room/` 目录，页面本身不内置任何用户条目、画片、录音、信件或私人资料。

## 安装

- 在 dsh-world 控制台打开「小屋」标签，点「安装小屋 / 更新小屋」；控制台会按根包 `peerDependencies` 安装 `dsh-world-room@^0.2.0`，装好不用重启。
- 手动安装：在 profile 的 `package.json` 里加入 `"dsh-world-room": "^0.2.0"` 后执行 `pnpm install`（或 `npm install`），再刷新控制台。根包 `dsh-world` 0.9.9 的 peer 范围是 `^0.2.0`。
- 本包是普通静态资源包，没有 `dsh` 插件清单；控制台只读它的 `package.json` 与 `index.html`，然后从世界前缀下提供文件。

## 这一版（0.2.0）有什么

- **新版 3D 小屋**：房间、庭院、角色姿态与动作图集都内嵌在 `index.html` 中（不再有单独的 `her/`、`vendor/` 或 `thumbs/` 目录）；页面只读 `../console/snapshot`（每 10 秒）和制造它需要的本地资产。
- **手账四本真界面**：`handbook.html`（包根）与 `js/handbook.js`、`js/handbook-bridge.js`（界面逻辑与全屏覆盖层都在 `js/`）。页眉的「手账」按钮、书桌书架与画框都经 `openHandbook()` 打开：
  - 书架（`shelf`）→ `openHandbook()`；
  - 画框（`frame`）→ `openHandbook({ book: 'gallery' })` 直接进画册。
  - 数据来自同世界的 `room/` 目录：宿主提供 `./shelf-index`、`./shelf-text`、`./shelf-audio`，画册图片走同源 `room/画/…`；索引为空或读不到时安静地显示四本空态，「通用示例」完全虚构、默认不展示，只有点了才出现，且处处标「示例」。
  - 接口：`openHandbook({ book: 'diary' | 'gallery' | 'notes' | 'others', title?, onClose? })`，返回 `{ close(), isOpen(), onClose(fn), element, iframe }`；另有 `closeHandbook()` / `isHandbookOpen()`。同一 window 内幂等；显式传不同 `book` 只换 iframe 分册、不叠第二层。Esc 在详情里先返回目录 / 画墙，目录层再按才收起；关闭后焦点还给打开前元素。样式与图标全部内联，不依赖 `.css` / `.svg`。
- **书桌手机**：保留原画里的小手机热区，点开直接呈现手机屏幕页（主屏 + 空信箱），不画粉色机身/外壳/贴图；`js/phone-shell.js`、`js/phone-home.js`、`js/phone-mail.js` 全套随包。
- **热区与纸签**：床（世界控制台·设置）、镜子（记忆）、画框、五斗柜、书桌电脑、书桌手机、书架、天气牌，共 8 处；`js/hotspots.js`、`js/hotspot-geometry.js`、`js/hover-labels.js`、`js/hover-boost.js` 负责命中、暖金描边与 hover 纸签。
- **电脑 · 用户资料**：`js/vault.js` 提供独立的「保险箱，还没打开」占位层（通用文案，不读凭据、不内置资料），与手账 / 手机层互斥。
- **五斗柜 · 归档**：旧版的私人归档速查已移除；`js/panels.js` 现在只显示中性的「归档暂不可读」空态（无月份、无白名单、无私人条目，也不请求 `/archive`）。
- **天气**：天气牌与七日笺不默认任何城市；未设置地点时显示「暂无天气 / 点牌可设置地点」。地点可来自本机保存、宿主定位（`./weather/locate`）或用户搜索（`./weather/search`）；实况与预报经宿主的 `./weather` 代理取得。保留 Open-Meteo 的 CC BY 4.0 署名。
- **旧存档兼容**：土地生成规则 `GENERATOR` 升到 **2**（新家具布局、菜圃东移）。`dsh-world` 读取旧 `generator: 1` 的 `cottage.json` 时会在启动时做保留字段迁移（保留 seed、锅/晾衣/菜圃/天气等可保留状态，位置与院子改动重置到新布局），不再直接抛错；`generator > 当前` 才明确报「请更新小屋」。详见 dsh-world 的 `src/cottage` 与测试。
- **清理**：旧书架演示脚本与数据、私人画画理由、旧归档速查、私人画册与演示天气数据均不再随包；`thumbs/`、`her/`、`vendor/` 目录也不再保留（角色静帧与动画已内嵌在 `index.html`）。
- **自查脚本**：不随 npm 包发布，位于仓库根的 `tests/handbook-check.mjs`（零依赖静态检查 / 纯函数单测，在仓库根运行 `node tests/handbook-check.mjs`）与 `tests/handbook-smoke.mjs`（浏览器真实交互 smoke，需要本机 Chromium / Edge 与 `playwright-core`，可用 `PLAYWRIGHT_CORE_PATH` 指定其目录，在仓库根运行 `node tests/handbook-smoke.mjs`）。

## 与 dsh-world 的接口

- `js/places.js`、`js/world.js`、`js/furniture.js`：供宿主的 `loadLayout()` 读取。导出 `PLACES`、`GENERATOR`、`chunkOf`、`chunkKey`、`route`、`createWorld`、`yardThing`、`HOUSE`、`CHUNK`、`GROUND` 等；`GENERATOR = 2`。`places.js` / `world.js` 与 `index.html` 内联版本同源（只差 import 路径）。
- `js/state.js`：与页面内联 `state.js` 同源的**纯函数测试副本**（`roomState` / `clockText` / `yardChanges` / `daylight` / `weathered` / `localHour`）。它不在页面加载路径上，只给 Node 测试用。
- 页面运行时只请求同源地址：`../console/snapshot`、`./weather`、`./weather/search`、`./weather/locate`、`./shelf-index`、`./shelf-text`、`./shelf-audio`，以及手账 iframe 的 `handbook.html`（`js/handbook-bridge.js` 用 `../handbook.html` 定位到包根的这一个文件）。
- 静态文件只用 `.html` / `.js` / `.png` / `.webm`；没有外链 `.css` / `.svg`（手账样式与图标内联在 `handbook.html`，天气图标是内联 SVG），所以 `roomRoute` 的 `TYPES` 无需扩展。

## 目录

```text
index.html            新版小屋（内联 3D 场景、角色与动作图集、天气牌、页面状态）
handbook.html         手账四本界面（样式/图标内联，数据经同源接口读取）
js/                   小屋外部模块（integration / album-bridge / handbook / panels / hotspot* / phone* / weather* / vault / places / world / state …）
  handbook.js         手账界面逻辑（ES module，纯函数同时供 tests/handbook-check.mjs 调用）
  handbook-bridge.js  全屏手账覆盖层（openHandbook / closeHandbook / isHandbookOpen；默认加载 ../handbook.html）
credits/              原作者署名与许可原文（Character.md、NOTICE.md、Room-MIT.txt、Three-MIT.txt、YunYueSama-ATTRIBUTION-1.0.txt）
CREDITS.md            总署名、来源与修改记录
ART-LICENSE.md        许可分列：代码 MIT；角色美术 CC BY-NC-SA 4.0；Three.js/房间 MIT；天气 CC BY 4.0
LICENSE               代码 MIT 全文
```

`package.json` 的 `files` 是 npm 发布白名单：只带 `index.html`、`handbook.html`、`js/`、角色美术与 Three.js 资源（`her/`、`art/`、`poses/`、`actor.png`、`vendor/three/`）、`credits/` 和本说明 / 许可文件。手账的自查 / smoke 脚本不随包发布，住在仓库根的 `tests/handbook-check.mjs` 与 `tests/handbook-smoke.mjs`；包根也没有 `handbook.js` / `handbook-bridge.js`，两者都在 `js/` 里。

页面还有 4 处外部入口由 `js/integration.js` 在 `window.__newCottage` 就绪后按需加载：`album-bridge.js`（手账/画框/手机/用户资料）、`panels.js`（床/镜子/五斗柜）、`weather-live.js`（天气），以及热区几何/纸签模块。

## 许可（重要：代码与美术分开）

- **代码**（`index.html` 内联脚本与样式、`js/**`（含 `handbook.js`、`handbook-bridge.js`）、`handbook.html`）：**MIT**，见 `LICENSE`。`package.json` 的 `license` 字段只能是单一值，所以写 `MIT`；它不改变美术的许可。
- **基础房间与 Three.js**：**MIT**（`credits/Room-MIT.txt`、`credits/Three-MIT.txt`）。
- **角色美术与改编素材**（内嵌的角色静帧、`.webm` 动画、姿态/动作图集及其改编）：**CC BY-NC-SA 4.0**——非商业、署名、相同方式共享；须保留 YunYueSama、上善无形、ZipZipPipe、PC2005-cloud 等署名与修改记录，详见 `credits/Character.md`、`credits/NOTICE.md`。
- **天气数据**：Weather data by Open-Meteo，**CC BY 4.0**；本包不内嵌任何具体观测记录或城市。

逐项范围、义务与再分发要求见 [`ART-LICENSE.md`](ART-LICENSE.md) 与 [`CREDITS.md`](CREDITS.md)。不要把整个包说成「社区非商业材料」（代码是 MIT），也不要把 CC BY-NC-SA 的角色美术当作 MIT。
