# Telegram 通道

`dsh-world` 的 Telegram 通道：插件自己调 Telegram Bot API（`getUpdates` 长轮询），不经过 `@xmanrui/dsh-im`，和其它渠道走同一套身份、会话、归档与记忆。默认关闭。

## 文件

| 文件 | 用途 |
|---|---|
| `api.ts` | Bot API 传输层：`getMe` / `getUpdates` / 发送族 / `getFile` / 文件下载；429、409/401、超时等错误分类；本地文件走 `multipart/form-data` 上传 |
| `identity.ts` | Telegram message → `SpeakerIdentity` / `ChannelReference` |
| `replies.ts` | 空行拆气泡、4096 码点优先、`[[img:…]]` 等标记与按需 `[[quote]]` 解析、发送步骤计划、2500–6000ms 气泡间隔 |
| `format.ts` | 出站把常用微信方括号表情转为 Unicode，跳过代码块、行内代码与链接 |
| `state.ts` | `telegram.json`：offset、计数、`recentIds`、每群覆盖 |
| `config.ts` | `telegram` 配置的默认值与解析 |
| `directory.ts` | 白名单判定（`allowUsers` / `allowGroups` / `ownerTelegramId`） |
| `trigger.ts` | 群触发判定（mention / text_mention / reply / keyword / all / channel）与频道帖绕过 |
| `quote.ts` | `reply_to_message` → `【引用】` 文本块（QUOTED_NOTE 由 `home.ask` 的 quoted 接口加） |
| `home.ts` | 一枚全局串行队列（limit 16 / timeout 10 分钟）+ `askTurn` |
| `media.ts` | 入站下载 / `telegram收到的文件/` / 引用图 / 出站校验 / 相册合并 |
| `channel.ts` | `createChannelSessions` 接线（同一 conversationKey 只建一个会话） |
| `presence.ts` | 未读模型 + `ElsewhereSource`（「别处的动静」） |
| `tools.ts` | 7 个 `telegram_*` 工具 |
| `route.ts` | 控制台只读路由 `…/telegram → { status, messages }` |
| `module.ts` | 模块装配（启停、轮询、状态、recent、forwardOwn） |

没有新增运行时依赖：用的是 Node 自带的 `fetch` / `FormData` / `Blob` / `node:sqlite`。

## 启用与配置

在 profile 的 `cordis.patch.yml` 的 `dsh-world.config` 里写 `telegram` 段（默认关）：

```yaml
telegram:
  enabled: false            # 允许层：true 才可能在控制台打开
  botToken: ''              # @BotFather 给的 bot token
  allowUsers: []            # 允许私聊她的 Telegram 用户 id（空 = 谁都不收）
  ownerTelegramId: ''       # 你的 Telegram 用户 id（partnerAccounts / 主动推送）
  allowGroups: []           # 允许的群 / 超级群 / 频道 id
  autoReply: true
  forwardOwn: true
  contextMessages: 6
  batchQuietMs: 10000
  groupTrigger: mention     # mention | all
  groupTriggers: {}         # 每组覆盖，键是 chat id 字符串：{ '-100123': all }
  groupKeywords: []
  mutedUntil: ''            # 静默到这个时间（ISO）：只收不回，到点自己醒
  bindHomeSession: owner    # owner | all | none
```

- `telegram.enabled` 是**允许层**：false 时模块不启动，控制台开关拉不起来。
- 控制台的 `telegramEnabled`（`world.json`）是**运行时开关**：两者都为真才轮询。
- `botToken` 为空 / 非法 → 显示「未配置」，不崩溃。
- Telegram 侧先把 bot 加进群并关掉 privacy mode（见下）；私聊要先给对方 `/start`。

## 支持的消息（v6 §3.1）

| 能力 | 说明 |
|---|---|
| 私聊 / 群聊文本 | `message.text` 或 `caption`，按 Unicode 码点截 2000 字；纯媒体消息用类型标记当正文（`[图片]`、`[文件 …]`、`[语音 N 秒]`…） |
| 引用 | `reply_to_message` → `ChannelReference`（text/image/sticker/other，≤2000 字）+ `【引用】` 块 + `QUOTED_NOTE`；引用图片另附 image block（当前图在前、引用图在后） |
| 图片 | `message.photo` 最大尺寸 → `getFile` → 下载（≤20 MB）→ `keepImages`（宿主图片仓库）；不转码 |
| 文件 | `message.document` ≤20 MB 落到 `<roomDir>/telegram收到的文件/`；超过只留元数据并说「未能读取」 |
| 语音 | 只认 ogg/opus，`[语音 N 秒]`，无转写；其它按文件处理并标注 |
| 视频 / 动画 / 音频 | 同文件，≤20 MB |
| 贴纸 | webp 进 `keepImages`；`.tgs` / webm 落 `telegram收到的文件/`，不进图片仓库 |
| @ 提及 | `mention`（按 UTF-16 offset 切 `@username` 文本比对 bot username）、`text_mention`（user id）都算被叫到 |
| 回复她 | `reply_to_message.from.id === bot.id` 也算被叫到 |
| 频道帖 | `channel_post`：`conversationType: group`、`speakerId: telegram:channel:<chat_id>`、`author_signature` 优先作 `speakerName`；**绕过 groupTrigger**（在 `allowGroups` 里就收）；`edited_channel_post` 忽略 |
| 论坛话题 | `message_thread_id` 回复时原样带回 |
| 相册 | `media_group_id` 合并，≤12 张，caption 作正文 |
| 其它 | `edited_message` / `callback_query` / `my_chat_member` 等忽略并计数 |

## 身份映射

| 字段 | 值 |
|---|---|
| `channel` | `telegram` |
| `accountId` | bot 的 id（`getMe` 返回） |
| `conversationId` | `chat.id`（字符串；频道为频道 id） |
| `conversationType` | 私聊 `private`，其它 `group` |
| `speakerId` | `telegram:<from.id>`；频道帖 `telegram:channel:<chat_id>` |
| `speakerName` | 用户的 first/last name 或 username；频道帖 `author_signature` 回退频道标题 |
| `conversationName` | 群 / 频道标题或私聊对方名字 |
| `platformMessageId` | `message_id` |
| `mentionIds` | `telegram:<user id>`（text_mention 直接给；mention 经 @username 比对） |

显示名：`appName('telegram') === 'Telegram'`；频道帖沿用 `chatLabel` 的 `Telegram群「…」` 文案（v6 §1.3 接受现状）。

## 白名单与群触发

- `allowUsers`：私聊白名单（用户 id）；`allowGroups`：群 / 超级群 / 频道 id 同一份名单。**空名单 = 谁都不收**（照 QQ 的行式名单语义，数组或一行一个 id 都认）。
- `ownerTelegramId` 只用于 `partnerAccounts` / 主动推送，不等于白名单（要收他还得写 `allowUsers`）。
- 群默认 `groupTrigger: mention`：四类被叫到才接 —— `mention`、`text_mention`、回复 bot 的消息、命中 `groupKeywords`；`all` 每句都接。
- `groupTriggers[chatId]` 是每群覆盖；`telegram.json` 的 per-chat override 优先于配置。频道帖不看这些，在 `allowGroups` 里就收。

## 媒体边界（v6 §3.4 / §8 / §10.4）

- 入站下载 ≤ **20 MB**（等于允许，超过拒绝）：超过 → 「未能读取」文案，只留元数据。
- 出站照片 ≤ **10 MB**、其它文件 ≤ **50 MB**（等于允许）；超过才拒；`[[file:路径]]` 等只许 `<roomDir>` 内的文件（`roomFilesOnly`，走 realpath）；`[[voice:]]` 只认 ogg/opus。
- 出站标记：`[[img:路径]]` → `sendPhoto`（同一段连续 2 行以上 → `sendMediaGroup`，≤10 张）；`[[file:路径]]` → `sendDocument`；`[[voice:路径]]` → `sendVoice`；`[[video:路径]]` → `sendVideo`；`[[sticker:名字]]` → `sendSticker`。本地文件走 `multipart/form-data` 上传（`attach://file0` 引用）。
- 出站引用按需：自动回复默认是普通消息，不带 `reply_parameters`；模型在正文里写 `[[quote]]` 时，只给整条回复的第一个发送步骤挂上本批最后一条入站消息的引用，并从正文移除标记。提示由 `home.ask` 的 `canQuote` 随回复上下文附上；代码块和行内代码里的 `[[quote]]` 只是示例。`telegram_send` 与 `forwardOwn` 没有可引用的来源消息，只移除标记。
- 出站投递：自动回复的最终正文由系统自动投递；这一轮叫醒她的当前 Telegram 会话会拦住 `telegram_send`，避免重复发两条。多气泡间隔 2500–6000ms（自动回复、`telegram_send` 与 `forwardOwn` 均按此节奏）；常用微信方括号表情只在投递时转成 Unicode，房间归档原文不变。
- 入站保存：`<roomDir>/telegram收到的文件/`；安全文件名、先写 `.tmp` 再 rename，启动时 `cleanupTmp()` 清 `.tmp`；同名加 `-2`。
- 引用图失败 / >20 MB → 纯文字 + `[引用图片未能读取]`；引用 sticker 不作图块。

## 工具（7 个）

`telegram_chats`、`telegram_history`、`telegram_send`、`telegram_recall`、`telegram_react`、`telegram_members`、`telegram_file`。

## 控制台

- 顶部多一个 **Telegram** 标签页：状态（available / enabled / running / 账号 / 收发计数 / offset / lastPollAt / lastError）、开关、白名单人数、群触发 / 关键词 / 静默等只读信息。
- 「概览 → 接入」多一行 **Telegram** 开关（走 `/console/modules` 的 `telegram`，写 `world.json` 的 `telegramEnabled`）。
- 只读路由：`GET …/dsh-world/worlds/<worldId>/telegram` → `{ status, messages }`。

## 验证范围

- 离线测试：`tests/telegram/*`，用 `node:http` 的假 Bot API server（getMe / getUpdates / 发送族 / getFile / `/file/bot<token>/<path>` 下载）。覆盖身份、拆条、offset、状态、媒体、白名单、群触发、引用、话题、控制台、工具。
- 验收门不跑真实 bot。真实 bot 验证要单独授权：由测试者用 BotFather 新建的 Test Bot、独立测试 profile / 世界；同一 bot 同时只能一个 `getUpdates` 消费者，不要复用已有的 bot。
- 真实 DSH_HOME 测试世界实例留 M6 / 授权后做。

## 平台风险

- **token 泄漏**：`botToken` 等同 bot 控制权，只放 profile，不进仓库 / 日志；`telegram.json` 含运行状态，勿公开。
- **单消费者**：Telegram 同一 bot 的 `getUpdates` 只能一个消费者，第二个会 409（`conflict`，模块停）。别和别的 bot 客户端共用同一 token。
- **24 小时**：`getUpdates` 服务器只留 24 小时，停机超过会永久丢消息（无 `getChatHistory`）。
- **群 privacy mode**：默认只收 @ 和命令；关掉后要**移出群再拉回**才生效。
- **主动私聊**：不能主动私聊没 `/start` 过的陌生人。
- **大小 / 频率**：下载 ≤20 MB；照片上传 ≤10 MB、其它 ≤50 MB；同群 ≤20 条/分钟、全局 ≤30 条/秒（429 会按 `retry_after` 退避）。
- **管理员**：频道发消息需要 bot 是管理员；无成员枚举。
