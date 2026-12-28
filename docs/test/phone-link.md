# 控制台「手机端」页签：岸桥连接（扫码配对）

「手机端」页签把岸·潮生的电脑端连接层（岸桥）收进 World 控制台：由插件进程自己托管 EasyTier 内核，页签里直接显示**配对二维码、连接状态、重连和重新生成配对码**，电脑上不必再单独运行一个岸桥程序。手机端使用配套的 `dsh-an-shore` 插件与「岸·潮生」Android 客户端（0.10.5+ 扫码配对）。

## 启用条件（默认不产生任何副作用）

**只有把连接核心放进下面任一目录后，本功能才会启动**；没放时页签只显示「未找到连接核心」，不会写配置、不监听端口、不拉起进程：

1. `$DSH_HOME/an-shore-host/easytier/`（推荐，配置与日志也在这里）
2. 环境变量 `AN_SHORE_RUNTIME` 指向的目录
3. 本仓库的 `assets/shore/easytier/`

需要两个文件（按平台命名，Windows 带 `.exe`）：

- `easytier-core`（EasyTier v2.7.2，LGPL-3.0）
- `easytier-cli`

另外在 profile 的 `cordis.patch.yml` 里已安装并配置好 `dsh-an-shore` 的 `secret`（本功能从那里读取配对码里的入口路径 `/an/<secret>`；也可已写在 `config.json` 的 `shorePath` 里）。放好后完整重启 DSH。

## 运行时文件

`$DSH_HOME/an-shore-host/`

- `config.json` 首次启动生成，之后沿用（`networkName` / `networkSecret` / `virtualIpv4` / `prefixLength` / `phoneIpv4` / `lanIp` / `lanCidr` / `hostname` / `instanceName` / `rpcPort` / `statusPort` / `peers` / `shorePort` / `shorePath`）。改网络口令用页签的「重新生成配对码」，不要手改。
- `shore-host.log` 内核输出与宿主日志（超过 512 KB 轮转一份 `.1`），不含配对口令。
- 如果 `config.json` 里没有 `lanIp`，或是它已不在本机网卡上，会改用当前首选的私网 IPv4（排除回环、`169.254.*` 与常见虚拟网卡）。

## 接口

都挂在世界控制台前缀下 `/dsh-world/worlds/<worldId>/phone-link/*`，与控制台其它路由走同一层登录态，并检查 `knownHost` 与 `sec-fetch-site`：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/status` | 核心与手机连接状态（解析 `easytier-cli -p 127.0.0.1:<rpcPort> peer`，只读） |
| GET | `/pairing` | 配对 payload + 二维码 data URL（**含网络口令与 `/an/<secret>`，只返回给已登录的控制台页面**） |
| POST | `/reconnect` | 重启连接核心 |
| POST | `/regenerate` | 换 `networkSecret`、重启核心、返回新二维码；旧配对立即失效，手机需重扫 |
| POST | `/peers` | 修改共享节点（最多 8 个、至少 1 个、格式 `tcp://host:port` 等） |

另有一个 `statusPort`（默认 `18890`，监听 `0.0.0.0`）只给手机页面做「连接体检」：`GET /status` 返回 `{ok,status,p2p,connected,core,time}`、`POST /reconnect` 重连；**不含任何口令**。手机 App 通过自己的端口转发访问它，所以必须对局域网地址可达；如需关闭/换端口可在 `config.json` 改 `statusPort`。它不提供控制台的配对接口。

## 对现有用户与数据的影响

- **新用户 / 没用过岸的用户**：不装上面两个核心文件时行为与以前完全一致；页签只是多了一个说明卡，不写任何世界数据或配置。
- **老用户**：不改写、不迁移世界目录、归档、日记、配置或其它插件配置；只在 `$DSH_HOME/an-shore-host/` 下维护自己的 `config.json` 与日志。第一次启用时 `config.json` 是新建的；要沿用旧岸桥程序的网络（让已配对手机不用重扫），把旧配置复制成 `config.json` 即可。
- **宿主已有会话、未用世界插件的用户**：无关，本功能只在已经加载 dsh-world 的世界控制台里工作。

## 给手机端（岸·潮生）的配对格式

`{ v: 1, n: networkName, s: networkSecret, i: phoneIpv4, p: prefixLength, r: lanIp, rp: shorePort, peers, e: shorePath }`，与之前的岸桥程序格式一致。二维码由纯 JS 依赖 `qrcode-generator` 在服务端生成（GIF data URL），不依赖任何外部服务。
