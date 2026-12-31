# dsh-world 工程约定

## 面向三批人

任何涉及存储、迁移、升级、默认值、提示词的改动，都要同时对这三批人说得通：

1. **没用过插件的新用户**：归档从空开始，没有历史要迁移。新能力开箱可用，默认值不能假设已有数据。
2. **已经用过插件的老用户**：`archive.sqlite`、`conversations/` 导出、日记、自述是已有原件。升级只能增量加表/衍生数据，不改写、不删除原表和已有文件；衍生数据要能从原件重建，能不存就不存；已有的自定义模板与配置不被覆盖，缺项由控制台提示。首次建库要分批、可恢复，期间如实报告状态（如 `partial`），不把“还没建完”伪装成“没有结果”。
3. **没用过插件、但宿主已有会话的用户**：靠补读（`catchUp`）把范围内的会话回放进归档，由归档范围设置决定边界；范围外会话不能进入归档或检索。补读量大时分批进行，不拖住启动。

新增或修改能力时，在设计说明或 PR 里逐一写明这三批人各自会发生什么。

## 代码与工程设计

写代码前先读相邻模块，保持风格一致。

- **先复用，再新写**：优先复用现有函数、类型和工具（范围判断、路径与身份校验、事务、分页、`Faults`、`defineTool` 等）；两处在做同一件事就提取共用函数。
- **函数小而单一，纯副作用分离**：一个函数只做一件事，纯计算与 I/O / 副作用分开，便于单测；避免深层嵌套和超长函数。
- **状态机与状态归属清晰**：有生命周期的状态（会话级、世界级、队列、缓存、进度、状态机）收口到明确的对象或闭包里，用 `createXxx(deps)` 工厂函数返回小接口、通过参数注入依赖；不用模块级可变状态，把初始化、转移/更新和清理放在同一处。
- **边界清楚**：存储、规则（范围、权限）、工具定义、提示词各管各的；工具只做参数校验、调用服务、整理返回，不夹带业务规则；规则只在一处判断。
- **失败可见**：失败登记进现有故障机制并如实报告，不吞错，也不用空结果冒充“没有”。
- **少即是多**：不为假设中的需求加抽象、配置或参数；删功能时同步删除对应类型、模板、文档和测试。
- **注释与测试**：注释只写“为什么”，不复述代码；行为改动补回归测试，测外部可见行为，不测内部实现；已有失败与本次引入的失败分开说明。

## 上下文与缓存前缀设计

- **头部前缀稳定**：系统提示词（`deployment:persona-prefix`）和持久化记忆块（`dsh-world-history`）只在开会话、压缩后、久未开口变冷或控制台显式应用时刷新，对话过程中不改动。
- **三类上下文位置**：随消息来的上下文贴在该句话前；状态（时间）跟在每步最末；事件（别处的动静）发生后放一次，每轮开头放新消息前、中途新增放下一步末尾。
- **临时提醒一律只往后追加**：**禁止**用 `surfaceOp: 'replace'` 修改或删除历史中段的临时通知（如心境、主动由头、自动联想预览、闹钟快照），否则会从该位置起打穿之后整段 KV 前缀缓存；状态变更或撤回时追加新块，压缩时忽略/清掉，不进归档。
- **例外边界**：系统提示词、持久化记忆块、权限撤销、世界停止，以及跨越隐私边界（如私聊会话切入群聊/未验证发言人时退役旧私有 `dsh-world-cfc-mood`）仍必须退役清理；退役非 `system/message` 节点时必须传 `sections: []`，避免在 DSH 0.3+ 上触发系统提示词全量重建。
- **跨会话增量记忆（`dsh-world-history-delta`）**：热会话期间不动开头的 `dsh-world-history`，每轮首步按归档水位把别处会话新增的已完成轮次按块追加一次（单次限 10 轮 / 6000 字，群聊带 `GROUP_PRIVACY`，不进归档、压缩时清掉）。
- **别处的动静**：只报事实（条数、来源、多久前及小屋事件），不带正文；新外部消息来源统一接进这一块，不另开新块。

## 记忆检索约束

- 检索（`memory_find` / `memory_read`）保留 `archive.sqlite` 原表 `records` 不动，允许维护**可从 `records` 重建的 SQLite FTS5/BM25 衍生索引** `recordsFts`（`porter unicode61` + CJK 二元组，单字 CJK / 索引构建中自动回退原表字面扫描）加速多词与英文词形召回；暂不做向量检索、不引入实体图谱。
- 计数保护：分页计算 `remaining` 时传入上限（`want + 200`）并在超过时标注 `remainingCapped`，避免高频词在数万行归档上全表重计。
- 首步自动联想仅在触发词命中时追加最多 3 条极短线索，可按世界关闭，不替代主动检索。
- 工具返回要短（后续每步都会重发）：检索固定每页 8 条（调用方不能改）、摘录约 200 字、读原文约 2000 字。

## 内核边界与单源前端构建

- 内核位于 `packages/core`（独立包 `dsh-world-core`）；根目录 `dsh-world` 依赖 `dsh-world-core` 并挂载所有外部渠道（QQ、微信、Telegram、阳台、电脑/CUA、信箱、小屋、听歌、记忆星图）。
- **严禁 `packages/core/` 反向引用任何 `src/ecosystem/`、`src/cottage/`、`src/senses/listen_song/`、`memoryStarmap`、`dsh-world-room` 或 `ws`**（由 `tests/coreBoundary.test.ts` 守门）。
- **渠道注册表（禁止在内核硬编码渠道清单）**：`packages/core/src/channelRegistry.ts` 提供 `createChannelRegistry(descriptors)`（无模块级可变状态，独立使用内核时默认为空）；外层 `dsh-world` 在 `src/channels.ts` 的 `WORLD_CHANNELS` 集中声明每个渠道的 `id`、`label`、`aliases`、`sendTools`、`partnerPrivate`、`toolGroupLabel`、`activityLabels`，并经由 `src/index.ts`（`createWorldCore(..., { channels: WORLD_CHANNELS })`）与 `src/compaction.ts` 注入。新增渠道时，禁止再往 `compaction.ts`、`store.ts`、`partner.ts`、`channelIdentity.ts`、`channelSessions.ts`、`toolCatalog.ts`、`activity.ts` 里硬编码渠道名、显示标签、发送工具名或 SQL `IN (...)`；只有启停开关（`worldSwitch.ts`）、配置 schema/控制台快照等模块接线按需增补。
- 浏览器控制台采用单源构建：改内核控制台编辑 `packages/core/client/core.js`，改渠道页签编辑 `client/ecosystem.js`，然后运行 `npm run build:client` 生成两份 `client/index.js`。

## 渠道入站消息与元数据边界

- 外部渠道（微信、原生 QQ、阳台、外置桥等）投递进会话时，附加的聊天上下文、工具提示、引用说明与状态信息放在 `dsh-world-channel-context` 等非 `user` 消息里，不要把格式化模板或状态文案塞进 `source.kind === 'user'`。
- 若协议必须在 `user` 文本中携带来源头（`IDENTITY_HEADER_LINE`）、引用块（`【引用 {...}】\n> ...`）、纯媒体占位（`【收到微信图片】`）或外置桥快照包装（`【本次消息快照】`），这些包装只供模型阅读，不属于人类发言正文。
- 所有消费人类正文的下游链路（归档、`memoryRecall.ts` 触发判定与检索词生成、情绪/事件观察等）必须先剥离包装与引用元数据，复用 `IDENTITY_HEADER_LINE` 与 `extractRecallSourceText`，并补充自动联想与归档的回归测试。

## 渠道出站协议（`dsh-world-channel-outgoing`）

- 外部渠道主动发送工具（`wechat_send`、`qq_send` 及后续新渠道）一律复用 `packages/core/src/channelDelivery.ts` 的 `channelOutgoingMessage()`，通过 `context.deferContext(...)` 写入 `dsh-world-channel-outgoing`（`form: 'recall'`）；不要在各渠道手拼 `source`，也不为此引入继承式基类。
- **无损 JSON 序列化**：写入 DSH 会话日志的 `source` 中，可选字段为 `undefined` 时必须省略该键（如 `...(worldId ? { worldId } : {})`）。
- 边界与流转：在宿主会话里它不是真人发言（不计入人类轮次、不触发自动联想）；归档（`archive.ts`）将其投影为 `role: 'assistant'` 并保留 `identity` 与 `delivery`；重放（`sourceArchive.ts`）与近期记忆块（`history.ts`）统一通过 `deliveryOf(record)` 读取状态，即使原消息仍在热会话中也会保留 `sent` 状态。
- 同步渠道（如 QQ）发完直接写 `sent` / `uncertain`；异步队列渠道（如微信）先写 `pending`，会话落盘后转 `queued`，回执到达时用 `channelDeliveryPatch()` 同步更新 `records` 与 `channelDeliveries`。
- **老数据兼容（零迁移）**：继续读取与更新旧 `dsh-world-wechat-outgoing` / `wechatDelivery` 记录，不改写已有归档原件。

## 统一语音管线契约（`VoiceTranscriber`）

- **契约与调度在内核，模型与平台细节在外层**：`packages/core/src/voice.ts` 定义统一契约（`VoiceInput`、`VoiceTranscript`、`VoiceTranscriber`、`formatVoiceTranscript`、`REALTIME_VOICE_PREFIX`、`VOICE_PLACEHOLDER_RE`、`isVoicePlaceholder`、`voiceFormatFromMime` / `voiceFormatFromPath`、`createChannelOnlyVoicePipeline`），内核不得硬编码渠道清单；`packages/core/src/voiceLatency.ts` 提供参考 SayHand 的低延迟流式调度器（`createVoiceTurnScheduler`）与瞬时指令判定（`stop` / `confirm` / `refusal` / `finished` / `turn_around`，排除 `是不是` / `对不对` / `要不要` / `不是…吗` 反问句）。
- **只复用模型，不耦合麦克风模式**：渠道语音文件解析（QQ / Telegram / 微信等）经 `VoiceTranscriber` 复用已下载的本地识别模型（`op: 'transcribe'`），**不依赖**本地麦克风的 `always` / `ptt` 模式或开麦状态；`always` / `ptt` 与 `F8` 仅控制本地麦克风触发方式。
- **解析优先级与诚实降级**：`providerTranscript()`（平台原生转写，如 QQ OneBot `get_record_text`）优先 → 本地 CPU 0 显存流式 ASR（`src/senses/voice/`，需用户开启开关后按需下载到 `DSH_HOME/dsh-world/voice/`，默认 `~/.dsh/dsh-world/voice/`，不向 `package.json` 添加新依赖） → 无法读取时如实返回 `status: 'unavailable' | 'failed'`，禁止伪造文本或假装听过。
- **展示格式与元数据边界**：统一经由 `formatVoiceTranscript` 生成 `[语音：...]`、`[语音（未识别）]` 或 `[语音 N 秒（无有效内容）]`；`memoryRecall.ts` 剥离 `REALTIME_VOICE_PREFIX` 并过滤 `isVoicePlaceholder`（含 `【微信语音，内容暂未读取】`），不把占位或标签视为真人发言正文，原始音频不写入 `archive.sqlite` 或近期事件表。
- **路径与格式边界**：外层解码（`src/senses/voice/decode.ts`）使用参数数组执行 `ffmpeg`（禁止 shell 拼接，限制 20 MB 与 30s 超时），遇到裸 SILK 如实报错；来自 HTTP/适配器的 `audioPath` 必须通过 `realpathSync` + `insideDir` 严格限定在渠道接收目录内。
- **当前三渠道接入状态**：QQ（`provider-first`：优先 `get_record_text`）、Telegram（`local-decode`：落盘 `.ogg/opus` 后经统一管线转写，未开启本地语音时保留原有保存提示）、微信（`awaiting-adapter-audio`：TS 边界已接入统一管线，待 Windows 适配器提取音频后自动启用，现阶段保持 `【微信语音，内容暂未读取】`）。

## 其他注意事项

- **微信 Windows 适配器防卡死**：`native.py` 每次检查必做轻量的 `create_time()` 与 `name()` 校验，重型 `open_files()` / `fileUsers()` 账号独占核验按 TTL 缓存（默认 300s），仅在首次绑定、过期、`probe()` 或异常恢复时 `force=True` 重验；`adapter.py` 除了单点 `restartIfOperationStalls()`，还要保留独立的 `LoopWatchdog` 守护线程兜底主循环、`poll`、`report`、`askWhileSending` 与 `speakerName` 的静默停摆，且不嵌套 `faulthandler.dump_traceback_later`。
- **Issue 关闭时机**：已修复的问题保持 open，等包含修复的新版本发布后再关闭。
