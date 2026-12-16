# an —— 手机端

给她配一部手机。Android 壳（WebView）打开就是一张极简聊天页，能聊天、看小屋、翻记录、发表情和照片。

**这是初版接入，还没按仓库规范拆分文件。** 现在 `index.js` 是一个整文件（约 73 KB），后面应该拆成
`channel.ts` / `http.ts` / `pages.ts` / `photos.ts`，排队走 `shared/turn.ts` 的 `askTurn`。
先把能跑的东西放上来，等确认方向再重构。

## 依赖

- 主插件：**无新增依赖**。只用 Node 内置模块 + 宿主能力。
- 缩图：可选 `sharp`。宿主没装就退回原图（相册和照片气泡会慢，但能用）。
- 手机壳：不在本仓库，见下面「外部程序」。

## 配置

从源码目录运行 `npm pack ./src/ecosystem/an` 可得到独立插件包。安装到有 dsh-world 的 DSH profile 后，在插件条目加上配置。

```yaml
- id: dsh-an-shore
  config:
    worldId: default        # 默认接哪个世界
    worldIds: []            # 还能切到哪些世界（多世界）；空=只连 worldId
    host: 0.0.0.0           # 监听地址，手机要连就得 0.0.0.0
    port: 8899              # 端口
    secret: ''              # 启用前填随机口令，使用字母、数字、下划线或连字符
    allowRemoteManagement: false # 允许手机管理世界和重启隧道时显式开启
    busyAfterSec: 180       # 多久没回就当她在忙
    replyTimeoutSec: 600    # 等一次回复的上限
    tunnel: ''              # 可选 Cloudflare Quick Tunnel，填 cloudflare 并配置 cloudflaredPath
```

模块默认关闭。配置有效端口和口令后才监听，`port: 0` 可关闭。手机浏览器打开 `http://<电脑局域网地址>:<端口>/an/<口令>/chat`。

手机口令默认只开放聊天、浏览和手机端设置。开启 `allowRemoteManagement` 后，同一口令还可以改人设、模块、预算、作息、小屋及隧道配置。只在需要从手机管理世界时启用。

### 多世界

`worldIds` 里列出的世界会出现在手机顶栏的切换下拉里（只有一个世界时下拉隐藏）。
页面标题、顶栏和菜单显示当前世界公布的鱼鱼名字。世界桥尚未启动时显示世界 ID。
每个世界的聊天记录、她主动说的话、照片/文件、队列都**按 worldId 隔离**，互不串：
请求带 `?world=<id>`，服务端用 `AsyncLocalStorage` 贯穿；全局 `session/event` 靠
`worldOfSession(session.id)` 反查各世界 `life.json` 的家会话来认领。只认配置里有的世界，
打开页面时，非法或已移除的世界 ID 退回默认世界。发送、写设置、取某条发送结果时，显式指定不存在的世界会收到错误。

发件箱和已确认的任务编号按世界保存在手机浏览器里。手机重开可继续等原任务；确认响应丢失时，岸桥在同一宿主进程的结果保留期内按原发送编号去重。

## 支持的消息

| 方向 | 内容 |
|---|---|
| 手机 → 她 | 文本、图片（压到 1280 宽）、任意文件（≤20 MB） |
| 她 → 手机 | 文本、`[[表情:库/情绪/文件]]`、`[[img:绝对路径]]` |

图片和文件落在 `$DSH_HOME/an-shore-photos/` 和 `$DSH_HOME/an-shore-files/`，
她收到的是绝对路径，自己用 `read_image` / `read` 打开。

## 身份映射

| 字段 | 值 |
|---|---|
| `channel` | `an` |
| `conversationId` | 世界家会话（一条手机只连一个世界） |
| `speakerId` | `an:<deviceId>` |
| `accountId` | 设备标识 |

**还没有接 `shared/identity.ts` 的 `SpeakerIdentity`**——现在是手写的 `{ role: 'user', content }`，
重构时要改成用统一的身份结构和校验函数。

## 会话路由

手机端只跟**家会话**说话。没有群、没有多用户、没有 @。
`/say` 递一句话，等她的回复；连着发会排队（这一份排队逻辑将来要换成 `createChannelQueue`）。

## 验证范围

- 只在 **Android 12 / 华为 ALT-AL10** 上跑过，iOS 没碰
- 仓库回归测试用本机 HTTP 和模拟宿主覆盖监听配置、口令路由及世界隔离。

## 平台风险

- 口令所在的完整地址可访问配置中的世界，请当作凭据保存。跨网隧道可选，默认关闭。
- **状态栏**：壳的主题把状态栏和导航栏都设成页面底色 `#fbfcfd`，深色模式下要单独处理。
- **小屋低画质**是靠替换 `stage.js` 里的几行实现的（`renderer.shadowMap.enabled` 等四行）。
  dsh-world 升级后字符串对不上就会静默失效——插件 `diag` 里有一项自检会报出来。

## 外部程序

手机浏览器可直接打开聊天页面。另行安装的 Android WebView 壳可以加载同一地址，并按其支持情况调用系统文件选择和原生通知。

## 目录

```
index.js        插件入口（http 服务、路由、转发、读记录、多世界隔离）
web/page.html   手机页面（单文件，内联 CSS/JS）
web/world.js    读 bridge.json
web/room-lite.js 注入小屋的低画质补丁
web/avatar-*.png 顶栏三个状态的头像
tools/pet/      小人动画导帧工具（prep-src.cjs / export-frames.cjs）
```

> 目录用 `web/` 而不是 `lib/`：仓库 `.gitignore` 忽略了 `lib/`（TS 编译产物）。

## 她的小人（可选）

右下角那个会动的小人用的是 dsh-pet 的动画（`node_modules/dsh-pet/assets/webm`，
**素材禁止商用、二创公开须署名**，作者 PC2005-cloud）。共 31 个动作：idle/thinking/sleep
由状态驱动，点一下从其余 28 个里**洗牌袋**随机播一个（轮完一圈才重复）。

因为 Android WebView 解不出 VP9 的 alpha，帧是**预先导出**成带透明通道的 WebP 序列：
264x314、12 帧/秒、每动作 60 帧，31 个共约 26 MB——**太大，不进仓库**。
导帧工具在 `tools/pet/`，装了 dsh-pet 后自己跑：

```bash
node tools/pet/prep-src.cjs        # 从 dsh-pet 原片裁出 264x314 带 alpha 的源
node tools/pet/export-frames.cjs   # 导成逐帧透明 WebP 到 web/pet/<动作>/
```

（`prep-src` 默认从 `$DSH_HOME/profiles/desktop/node_modules/dsh-pet/assets/webm` 取原片，
可用 `DSH_PET_WEBM` 环境变量指到别处。）

没有帧文件时页面不报错，只是不显示小人，**不影响聊天**。

## 岸边手账

菜单 → 岸边手账。信笺、约定、随笔、时间胶囊和暂存草稿只保存在当前浏览器，按连接与世界隔离。同浏览器共享该连接的人可查看。最多 2000 条，每条 3000 字，实际容量受浏览器限制。日期以设备当地日历显示，约定保留创建时当地时间和 UTC 偏移。胶囊只在页面上暂时隐藏，不加密、不发提醒、不调用模型。

从已保存的记录点「预览并分享」，确认后通过原有发件箱发送一次，进入当前世界的家会话并可能产生费用。开头和正文合计最多 2000 字，编辑短版不会改原稿。清除浏览器数据、换连接地址或口令前请先备份。备份为明文，不含未保存草稿。支持旧岸 0.10.2 的 an-shore-garden JSON 导入，只取上述四类正文、时间和编号，动态作为随笔，不导入评论、喜欢、配图或星图批注。无时区的旧约定使用导入设备在约定日的偏移。
