# an —— 手机端

给她配一部手机。Android 壳（WebView）打开就是一张极简聊天页，能聊天、看小屋、翻记录、发表情和照片。

**这是初版接入，还没按仓库规范拆分文件。** 现在 `index.js` 是一个整文件（约 65 KB），后面应该拆成
`channel.ts` / `http.ts` / `pages.ts` / `photos.ts`，排队走 `shared/turn.ts` 的 `askTurn`。
先把能跑的东西放上来，等确认方向再重构。

## 依赖

- 主插件：**无新增依赖**。只用 Node 内置模块 + 宿主能力。
- 缩图：可选 `sharp`。宿主没装就退回原图（相册和照片气泡会慢，但能用）。
- 手机壳：不在本仓库，见下面「外部程序」。

## 配置

```yaml
- id: dsh-an-shore
  config:
    worldId: default        # 接哪个世界
    host: 0.0.0.0           # 监听地址，手机要连就得 0.0.0.0
    port: 8899              # 端口
    secret: ''              # 口令，必填。手机上要用 口令 才能进
    busyAfterSec: 180       # 多久没回就当她在忙
    replyTimeoutSec: 600    # 等一次回复的上限
    pageTitle: 岸           # 手机页面标题
    tunnel: ''              # 可选 cloudflared 隧道：off / quick / named
```

模块默认**关闭**，`port` 为空就不启动监听。关掉后释放 http 端口，不影响其他通道。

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
- `npm run typecheck` / `npm test` **没跑过**（还没按仓库的 TypeScript 结构落地）
- 手机壳在外面，`adb` 通道是可选的

## 平台风险

- **手机壳给的是整台手机的权限**（截屏、点击、装应用）。这部分在仓库外，但插件里的
  `/shell` 接口会把命令透给 adb——**默认关闭，开启等于交出手机**，README 和面板上都要写明。
- **状态栏**：壳的主题把状态栏和导航栏都设成页面底色 `#fbfcfd`，深色模式下要单独处理。
- **小屋低画质**是靠替换 `stage.js` 里的几行实现的（`renderer.shadowMap.enabled` 等四行）。
  dsh-world 升级后字符串对不上就会静默失效——插件 `diag` 里有一项自检会报出来。

## 外部程序

手机壳是一个 Android APK（WebView 壳，约 826 KB），**不在本仓库**：

- 它只做三件事：加载 `http://<电脑>:<端口>/an/<口令>/chat`、把文件选择交给系统、转发通知
- 签名密钥不外传，使用者自己生成
- 装它需要开 USB 调试（或别的安装途径），这一步由使用者自己决定

**从哪拿**：作者发布在 `<这里填 APK 的发布地址>`。

签名指纹（升级必须同一个签名，否则装不上）：

```
SHA-256: ec5a7553ad33e1b77d217ed6d59bf9d9c8c65db91d2e5b093b2a5fe38602f49c
DN: CN=An Shore, OU=dev, O=an, C=CN
```

## 目录

```
index.js        插件入口（http 服务、路由、转发、读记录）
web/page.html   手机页面（单文件，内联 CSS/JS）
web/world.js    读 bridge.json
web/room-lite.js 注入小屋的低画质补丁
web/avatar-*.png 顶栏三个状态的头像
```

## 她的小人（可选）

顶栏下面那个会动的小人用的是 dsh-pet 的动画（`node_modules/dsh-pet/assets/webm`，素材禁止商用、二创公开须署名）。

因为 Android WebView 解不出 VP9 的 alpha，帧是**预先导出**成带透明通道的 WebP 序列的，
480 帧共 8.3 MB——**太大，不进仓库**。要用就自己导：

```bash
# 264x314，12 帧/秒，每动作 120 帧
ffmpeg -c:v libvpx-vp9 -i 源.webm \
  -vf "crop=260:310:190:44,scale=264:314,fps=12,format=bgra,lutrgb=a='if(eq(val,1),0,val)'" \
  -frames:v 120 out/%03d.webp
```

没有帧文件时页面不会报错，只是不显示小人。