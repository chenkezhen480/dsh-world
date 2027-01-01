# dsh-world-room 0.2.0 · 新版小屋整包

`dsh-world` 世界控制台里的小屋页面：新版 3D 房间与庭院、手账四本（日记 / 画册 / 笔记 / 其他）、书桌手机（主屏 + 空信箱）、热区与天气牌。由 `dsh-world` 在控制台的「小屋」标签里按需安装到 profile，**不单独运行**；页面由控制台在 `<world 前缀>/room/` 下提供。

本包只负责界面与取数。手账、天气与生活状态的数据都来自宿主：手账读取安装它的那个世界自己的 `room/` 目录，页面本身不内置任何用户条目、画片、录音、信件或私人资料。

## 安装

- 在 dsh-world 控制台打开「小屋」标签，点「安装小屋 / 更新小屋」；控制台会按根包 `peerDependencies` 安装 `dsh-world-room@^0.2.0`，装好不用重启。
- 手动安装：在 profile 的 `package.json` 里加入 `"dsh-world-room": "^0.2.0"` 后执行 `pnpm install`（或 `npm install`），再刷新控制台。根包 `dsh-world` 0.9.9 的 peer 范围是 `^0.2.0`。
- 本包是普通静态资源包，没有 `dsh` 插件清单；控制台只读它的 `package.json` 与 `index.html`，然后从世界前缀下提供文件。

## 这一版（0.2.0）有什么

- **新版 3D 小屋**：房间、庭院、角色姿态与动作图集都是随包的静态文件——场景模块在 `js/`，贴图在 `art/`，角色静帧与 `.webm` 在 `her/`，姿态/动作图集在 `poses/` 与 `actor.png`，Three.js 在 `vendor/three/`。`index.html` 只保留样式、许可文本、静态 importmap 与启动脚本；页面只读 `../console/snapshot`（每 10 秒）和这些同源静态资产。
- **静态拆分，无打包步骤**：原来的 ~18 MB 单文件内联模块与 base64 素材已全部落盘为普通文件，`index.html` 约 60 KB（60,077 字节）。没有 bundler、没有生成步骤，也没有 `blob:` URL：脚本、图片和视频都由 `roomRoute` 直接按文件提供。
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
  天气牌按查询地点显示当地观测时刻、昼夜和天气。同一地点刷新失败会标明缓存，切换地点后清除上一地点的实况。左上角的庭院天气仍由小屋控制，查询城市不会改变雨景、晾衣或菜圃。
- **旧存档兼容**：土地生成规则 `GENERATOR` 升到 **2**（新家具布局、菜圃东移）。`dsh-world` 读取旧 `generator: 1` 的 `cottage.json` 时会在启动时做保留字段迁移（保留 seed、锅/晾衣/菜圃/天气等可保留状态，位置与院子改动重置到新布局），不再直接抛错；`generator > 当前` 才明确报「请更新小屋」。详见 dsh-world 的 `src/cottage` 与测试。
- **清理**：旧书架演示脚本与数据、私人画画理由、旧归档速查、私人画册与演示天气数据均不再随包；`thumbs/` 不随包。`her/`（角色静帧与动画）、`art/`（房间贴图）、`poses/` 与 `actor.png`（姿态/动作图集）、`vendor/three/`（Three.js）都是公开的静态美术与依赖，现已恢复为独立文件，不再内嵌进 `index.html`。
- **自查脚本**：不随 npm 包发布，位于仓库根的 `tests/handbook-check.mjs`（零依赖静态检查 / 纯函数单测，在仓库根运行 `node tests/handbook-check.mjs`）与 `tests/handbook-smoke.mjs`（浏览器真实交互 smoke，需要本机 Chromium / Edge 与 `playwright-core`，可用 `PLAYWRIGHT_CORE_PATH` 指定其目录，在仓库根运行 `node tests/handbook-smoke.mjs`）。

## 静态布局与启动

- **没有打包或生成步骤**：`index.html` 直接引用同目录下的静态模块与素材；改完源文件刷新页面即可，不需要 bundler，也没有 `blob:` URL。`<head>` 里是静态 `<script type="importmap">`；`<body>` 末尾的启动脚本 `import poses from './js/pose-data.js'`，设置 `window.cottageAsset` 与 `window.cottagePoses` 后 `import('./js/main.js')`；`js/integration.js` 仍是独立的入口模块。
- **importmap**（`index.html` 内原样）：

  | 说明符 | 解析到 |
  |---|---|
  | `three` | `./vendor/three/build/three.module.js` |
  | `three/addons/` | `./vendor/three/examples/jsm/` |
  | `cottage/js/` | `./js/` |
  | `cottage/vendor/three/` | `./vendor/three/` |
  | `rig` / `batch` / `tracks` / `seated` | `./js/rig.js` / `./js/batch.js` / `./js/tracks.js` / `./js/seated.js` |

- **资产地址**：`window.cottageAsset(path)` 返回 `new URL(path, location.href).href`（普通同源 URL），不再 `atob` / Blob 还原。`js/pose-data.js` 默认导出姿态数据；启动脚本仍按原逻辑创建 `window.cottagePoses`（`bindActions`、`url`、`standAt`、`show` 等），`main.js` 启动时直接读取。`?actor=classic` 仍可切回旧角色。
- **文件布局**：`art/` 有 3 张 WebP 贴图；`her/` 有 15 个 WebM、`still.png` 与素材声明 `NOTICE.md`；`poses/` 有 7 张 PNG；`actor.png` 是动作图集；`vendor/three/` 有 4 个运行时文件（`build/three.core.js`、`build/three.module.js`、`examples/jsm/controls/OrbitControls.js`、`examples/jsm/utils/BufferGeometryUtils.js`）与 `LICENSE`。
- **原 43 个内联模块的落盘**：`cottage/js/*.js` 35 个落到 `js/`（其中 `world.js`、`places.js`、`furniture.js`、`state.js` 复用包内已有版本，未覆盖）；`cottage/vendor/three/*` 4 个落到 `vendor/three/`；`rig` / `batch` / `tracks` / `seated` 4 个虚拟模块落到 `js/rig.js`、`js/batch.js`、`js/tracks.js`、`js/seated.js`。原有集成模块（album-bridge / hotspots / phone-* / panels / vault / weather-* 等）保持原位。原 27 个 base64 资产也全部解码为真实文件：3 个 `art/*.webp`、16 个 `her/*`（15 个 `.webm` + `still.png`）、7 个 `poses/*.png`、1 个 `actor.png`。
- **CSP**：`index.html` 的 meta 与 `roomRoute` 的响应头都不再允许 `blob:` 脚本、媒体或 worker；页面 CSP 只保留同源脚本、必要的 inline style 与图片回退。`roomRoute` 的 `TYPES` 增加了 `.webp`。`src/console/room.ts` 的响应头恢复为严格版本：`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'self'`。

## 与 dsh-world 的接口

- `js/places.js`、`js/world.js`、`js/furniture.js`：供宿主的 `loadLayout()` 读取。导出 `PLACES`、`GENERATOR`、`chunkOf`、`chunkKey`、`route`、`createWorld`、`yardThing`、`HOUSE`、`CHUNK`、`GROUND` 等；`GENERATOR = 2`。页面与宿主现在读取**同一份**静态模块（原 `index.html` 内联副本已拆掉，`cottage/js/...` 由 importmap 指到 `js/...`）。
- `js/state.js`：**页面与 Node 测试共用**的纯函数模块（`roomState` / `clockText` / `yardChanges` / `daylight` / `weathered` / `localHour`）；`main.js` 通过 importmap 的 `cottage/js/state.js` 直接引用它，不再另存内联副本。
- 页面运行时只请求同源地址：`../console/snapshot`、`./weather`、`./weather/search`、`./weather/locate`、`./shelf-index`、`./shelf-text`、`./shelf-audio`，以及手账 iframe 的 `handbook.html`（`js/handbook-bridge.js` 用 `../handbook.html` 定位到包根的这一个文件）。
- 静态文件只用 `.html` / `.js` / `.png` / `.webp` / `.webm`；没有外链 `.css` / `.svg`（手账样式与图标内联在 `handbook.html`，天气图标是内联 SVG）。`roomRoute` 的 `TYPES` 已为房间贴图补上 `.webp`。

## 目录

```text
index.html            新版小屋（样式、许可文本、静态 importmap 与启动脚本；不内联 3D 模块/素材）
handbook.html         手账四本界面（样式/图标内联，数据经同源接口读取）
js/                   小屋模块；原有集成模块（integration / album-bridge / handbook / panels / hotspot* / phone* / weather* / vault …）保持原位
  main.js             3D 房间入口；读取 window.cottagePoses / window.cottageAsset
  pose-data.js        姿态/动作图集元数据（export default；原内联 poses 数据）
  world.js places.js furniture.js state.js  页面、宿主与测试共用的同一份模块
  rig.js batch.js tracks.js seated.js       原 4 个虚拟模块
  handbook.js         手账界面逻辑（ES module，纯函数同时供 tests/handbook-check.mjs 调用）
  handbook-bridge.js  全屏手账覆盖层（openHandbook / closeHandbook / isHandbookOpen；默认加载 ../handbook.html）
  …                   其余 3D 场景模块（weather / stage / art / kit / room / land / outdoor / …）
her/                  角色静帧 still.png、15 个 .webm 动作片段、NOTICE.md
art/                  房间贴图 interior.webp / floor.webp / meadow.webp
poses/                角色姿态与动作图集（7 个 PNG）
actor.png             角色动作图集
vendor/three/         Three.js 187（build/three.module.js、build/three.core.js、examples/jsm/…、LICENSE）
credits/              原作者署名与许可原文（Character.md、NOTICE.md、Room-MIT.txt、Three-MIT.txt、YunYueSama-ATTRIBUTION-1.0.txt）
CREDITS.md            总署名、来源与修改记录
ART-LICENSE.md        许可分列：代码 MIT；角色美术 CC BY-NC-SA 4.0；Three.js/房间 MIT；天气 CC BY 4.0
LICENSE               代码 MIT 全文
```

`package.json` 的 `files` 是 npm 发布白名单：只带 `index.html`、`handbook.html`、`js/`、角色美术与 Three.js 资源（`her/`、`art/`、`poses/`、`actor.png`、`vendor/three/`）、`credits/` 和本说明 / 许可文件。手账的自查 / smoke 脚本不随包发布，住在仓库根的 `tests/handbook-check.mjs` 与 `tests/handbook-smoke.mjs`；包根也没有 `handbook.js` / `handbook-bridge.js`，两者都在 `js/` 里。

页面还有 4 处外部入口由 `js/integration.js` 在 `window.__newCottage` 就绪后按需加载：`album-bridge.js`（手账/画框/手机/用户资料）、`panels.js`（床/镜子/五斗柜）、`weather-live.js`（天气），以及热区几何/纸签模块。

## 许可（重要：代码与美术分开）

- **代码**（`index.html` 的样式与启动脚本、`js/**`（含 `handbook.js`、`handbook-bridge.js`）、`handbook.html`）：**MIT**，见 `LICENSE`。`package.json` 的 `license` 字段用 SPDX 表达式 `MIT AND CC-BY-NC-SA-4.0`：同一分发物里代码按 MIT、角色美术按 CC BY-NC-SA 4.0，两项条件**同时适用**（不是二选一）。不能只写 `MIT` 的原因：MIT 没有非商业/相同方式共享限制，不能在未获额外许可时把角色美术再许可为 MIT。
- **基础房间与 Three.js**：**MIT**（`credits/Room-MIT.txt`、`credits/Three-MIT.txt`、`vendor/three/LICENSE`）。
- **角色美术与改编素材**（静态的 `her/` 角色静帧与 `.webm` 动画、`poses/` 与 `actor.png` 姿态/动作图集及其改编）：**CC BY-NC-SA 4.0**——非商业、署名、相同方式共享；须保留 YunYueSama、上善无形、ZipZipPipe、PC2005-cloud 等署名与修改记录，详见 `credits/Character.md`、`credits/NOTICE.md`、`her/NOTICE.md`。
- **天气数据**：Weather data by Open-Meteo，**CC BY 4.0**；本包不内嵌任何具体观测记录或城市。

逐项范围、义务与再分发要求见 [`ART-LICENSE.md`](ART-LICENSE.md) 与 [`CREDITS.md`](CREDITS.md)。不要把整个包说成「社区非商业材料」（代码是 MIT），也不要把 CC BY-NC-SA 的角色美术当作 MIT。
