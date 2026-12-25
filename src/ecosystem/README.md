# 外部生态接入

外部平台、桌宠等程序的接入代码统一放在此目录，核心记忆归档、人设和生活线保留在 `src/` 原有模块中。

新增模块的目录约定、公共协议、内核变更说明和提交要求见 [贡献协议](../../CONTRIBUTING.md)。

- `wechat/`：微信宿主接口、群消息主动分页读取、回复编排、图片接收和发送回执；读写使用同一账号绑定与适配器轮询。`windows/messages.py` 共用身份与显示格式，`reading.py` 负责只读历史分页，`windows/` 同时放 Python 收发适配器及 `engine/` 原生桥。启动步骤见 [微信模块](wechat/windows/README.md)。
- `qq/`：QQ 控制台接口，负责通道状态和开关。
- `qq-native/`：QQ 的原生通道——内置原生 OneBot v11 WebSocket 客户端（`onebot-ws.ts`、`onebot-codec.ts`、`onebot.ts`，负责收发、去重、白名单、群里被叫到才接、文件上传等）。
- `telegram/`：Telegram 的 Bot API 通道——`getUpdates` 长轮询、白名单与群触发、引用与论坛话题、图片/文件媒体收发、7 个 `telegram_*` 工具与控制台路由；说明见 [Telegram 模块](telegram/README.md)。
- `shared/`：通用来源身份、群上下文、平台会话路由和消息出口。
- `bridge/`：桌宠及其他本地程序向家的通用桥（HTTP `bridge.ts` 与独立启停的阳台 WebSocket `balcony.ts`，对面跑的是 `src/qq-line.ts`）。
- `inbox/`：独立监听 Windows 任务栏闪烁和系统通知，按世界设置过滤后送到家会话。
- `computer/`：她自己的浏览器（Chromium / Edge CDP）、电脑桌面控制（支持检测并增强宿主官方电脑控制、未开启时自动无缝回退内置桌面；Windows 支持后台/前台双模式，Linux KDE Plasma + Wayland 附源码与纯静态预编译窗口聚焦辅助程序）以及她按分类学会的操作（`computer_use` 查、`procedure_run` 跑）；浏览器与电脑控制独立开关，均只在家会话可用。见 [说明](computer/README.md)。

各平台自身逻辑放在各自目录；B 站等网页平台由她用 `computer/` 自己学，不再新增平台目录。平台适配器使用共同的身份和会话协议，通过现有归档服务保存正文，不各建一份记忆。新增外部渠道的展示名、别名、发送工具、伙伴私聊资格、工具组说明与活动文案统一在 [`src/channels.ts`](../channels.ts) 的 `WORLD_CHANNELS` 中声明一次，经由 `src/index.ts` 与 `src/compaction.ts` 注入内核渠道注册表（`dsh-world-core` 的 `createChannelRegistry`），无需再改动内核源码里的渠道清单；出站消息复用 `channelOutgoingMessage()` 写入 `dsh-world-channel-outgoing`。

QQ 原生通道直接基于 OneBot v11 协议通信，不再依赖 `@snowluma/sdk` 或任何外部私有 SDK；可连接 NapCat、Lagrange、LLOneBot、SnowLuma 等任意兼容的 OneBot v11 WS 正向服务端。QQ 按持久化开关动态加载，关闭状态在世界停启和插件重载后保留；初始化失败不拖停内核、生活线和微信。

微信本机配置、账号状态、依赖环境和原生构建产物继续保存在项目根目录的 `.host/wechat/`，不会打入发布包。运行入口为 `src/ecosystem/wechat/windows/wechat.ps1`。
