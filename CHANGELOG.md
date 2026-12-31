# 更新日志

## 0.9.10 — 2026-12-31

本次版本升级 **新版小屋整包 `dsh-world-room@0.2.0`（PR #254，双署名 `jiaxusummer` / `GirandolA-YH`）** 并将其五组手账设置严格隔离进小屋床入口（外部世界控制台保持原样扁平 16 页签），上线 **本地 CPU 0 显存实时流式语音转写契约、`F8` 按住说话 UI 与三渠道统一语音管线**，移除 **Windows 旧版后台电脑模式**（收敛至官方 CUA），新增 **记忆系统总开关、连续性压缩开关（#250）、内置人设预设与移除世界入口、手机端一键下载依赖（PR #249）**，修复 **FTS5 多词翻页漂移、更新器路径（#247）、VA-CfC 焦点框与语音调度器终稿派发**，并声明兼容 **DSH `0.4.0-rc.2`**。

完整版 `dsh-world@0.9.10` 依赖同版本的 `dsh-world-core@0.9.10`，配套按需安装 `dsh-world-room@^0.2.0`（发布顺序：**先发 `dsh-world-room@0.2.0`，再发 `dsh-world-core@0.9.10` 与 `dsh-world@0.9.10`**）。

### 升级说明（面向三批用户）

- **新用户**：归档从空开始，开箱支持 DSH `0.4.0-rc.2`、记忆系统总开关与连续性压缩（默认开启）；「实时语音」默认关闭，对话栏常驻灰掉的 `语音` 提示按钮（点击提示开启位置，`F8` 在开关关闭期间保持禁用），仅在开启后按需下载隔离模型至 `DSH_HOME/dsh-world/voice/`；新版小屋 `0.2.0` 仍按需安装。
- **老用户**：`archive.sqlite`、`conversations/`、日记、自述与自定义 `world.json` 均不改写不删除；旧 `cottage.json`（`generator: 1`）启动时自动迁移到 `generator: 2`（保留 seed、锅/晾衣/菜圃/天气等与布局无关状态，重置位置与院子改动）；外部世界控制台保持原样扁平 16 页签，小屋内点床打开五组两栏手账设置；Windows 旧后台电脑模式已彻底移除，保留前台模式与官方 CUA。
- **宿主已有会话但未用过插件的用户**：`catchUp` 补读与归档范围边界不变，范围外会话不进入归档或检索；`recordsFts` 仍按批后台重建，期间自动回退原表扫描。

### 实时流式语音转写与统一语音管线

- **统一契约与低延迟调度（内核）**：在 `dsh-world-core/internal/voice` 与 `dsh-world-core/internal/voiceLatency` 定义 `VoiceInput`、`VoiceTranscript`、`VoiceTranscriber`、`formatVoiceTranscript`、`createChannelOnlyVoicePipeline`、`isVoicePlaceholder` 与 `createVoiceTurnScheduler`（`stop` / `confirm` / `refusal` / `finished` / `turn_around` 判定排除反问句）；`memoryRecall.ts` 剥离 `REALTIME_VOICE_PREFIX` 并过滤未读语音占位。
- **本地 CPU 流式 ASR Worker（按需下载、零新增 `package.json` 依赖）**：新增 `src/senses/voice/`（`manifest.ts` / `decode.ts` / `installer.ts` / `index.ts` / `route.ts` / `python/voice_worker.py`），隔离存放于 `DSH_HOME/dsh-world/voice/`；生命周期随「实时语音」总开关走（关闭或停止世界即终止子进程并释放内存，保留磁盘模型）。
- **三渠道统一接入（只复用模型、不耦合麦克风模式）**：QQ（`provider-first`，优先 `get_record_text`）、Telegram（`.ogg/opus` 本地解码转写）、微信（TS 边界已接入 `realpathSync` + `insideDir` + `isFile()` 校验，适配器提取音频待后续）。
- **对话栏 `F8` 与系统麦克风下拉框**：对话栏、小屋与记忆星图底部挂载 `VoiceMicButton`（关闭态显示灰色 `语音` 按钮，点击弹出开启提示，`F8` 禁用）；「实时语音」页支持系统麦克风下拉选择与刷新（Windows 优先 DirectSound 以兼容 16 kHz 单声道并保留完整设备名，过滤映射器与控制字符并标注默认设备）。
- **语音启动与派发修复**：修复打包后 `VOICE_WORKER_SCRIPT` 相对 `lib/` 的路径错误（改为 `../../../src/senses/voice/python/voice_worker.py`）；补上 `voice_worker.py` 缺失的 `if __name__ == "__main__": main()` 入口与 UTF-8 编码配置；采集块降至 `1280`（80 ms）缩短短句首帧延迟；调度器新增 `enableSpeculative` 选项并在 `createVoiceModule` 默认设为 `false`，修复终稿被未投递的抢跑预览误判重复导致的「已识别但未发送」。

### 小屋 0.2.0 与小屋专属手账设置（PR #254）

- **新版小屋整包（`dsh-world-room@0.2.0`）**：升级 3D 房间与庭院、手账四本真界面（日记 / 画册 / 笔记 / 其他）、书桌手机、八处热区与天气牌；双署名致谢 `jiaxusummer`（PR #254）与 `GirandolA-YH`（历史反馈 #212 / #213）。
- **静态拆分与严格 CSP**：`index.html` 从约 17.86 MB 拆分为约 60 KB 入口 + `js/` / `vendor/three/` / `her/` / `art/` / `poses/` / `actor.png` 静态文件，不再创建 blob URL；恢复严格 CSP，新增 `TYPES['.webp']` 与 `tests/handbook-check.mjs`。
- **后端只读路由与存档迁移**：新增 `shelf-index`、`shelf-text`、`shelf-audio` 与天气代理路由（修正音频 `HEAD`），无默认城市；去掉私人演示内容；旧 `cottage.json` 支持 `GENERATOR 1 → 2` 迁移。
- **混合许可**：代码 MIT；角色美术与改编素材 CC BY-NC-SA 4.0（见 `packages/dsh-world-room/ART-LICENSE.md`、`CREDITS.md` 与 `credits/`）。
- **样式与入口隔离**：PR #254 的 6 份手账样式在 `scripts/build-client.mjs` 构建期自动限定到 `.dw-page.dw-handbook-paper` / `.dw-page.dw-handbook-host`；外部世界控制台保持原样扁平 16 页签（`概览 … 手机端 … VA-CfC / 外观`），小屋弹窗内与世界控制台「小屋」页签内的床热点统一打开全屏 `CottageSettingsWindow` 五组两栏手账设置（`返回小屋` / `返回会话`、`心境`、`界面外观`），并修复无全屏权限/WebView 下 `requestFullscreen()` 挂起导致小屋弹窗不打开的问题（180 ms 兜底）。

### 电脑控制、记忆系统与控制台

- **移除 Windows 旧版后台电脑模式**：清理旧后台耦合代码，前台模式与信箱解耦，后台操作收敛至官方 CUA。
- **记忆系统总开关、连续性压缩开关与家卡整合（#247, #250）**：在「家」卡内整合记忆系统总开关、工作区权限、回顾后自动压缩与连续性压缩开关；修复多轮压缩时 ongoing 状态丢失问题（#250）；修复更新器与 #247 相关问题及 VA-CfC 当前点焦点橙色框问题。
- **内置人设预设、移除世界与手机端指引（PR #249）**：人设编辑新增内置预设按钮与自定义清空；世界管理支持移除世界入口（保留磁盘存档）；「手机端」页签合入一键下载电脑端依赖（Windows）链接（感谢 @lin12318nnn）。
- **FTS5 评审修复与 DSH `0.4.0-rc.2` 兼容**：修复多词 FTS5 翻页漂移、符号查询误命中与去重跨度问题；声明并验证兼容 DSH `0.4.0-rc.2`。

[对比 v0.9.9 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/107e5d4...HEAD)

## 0.9.9 — 2026-12-29

本次版本围绕 **LLM-Wiki 长期记忆体系升级、可重建 SQLite FTS5/BM25 衍生索引、DSH 0.4 压缩引擎与留尾去重** 展开，恢复独立无工具压缩引擎与四栏结构化中文摘要，注册专属 `dsh-world` 预设，放开全会话直写认识页与原子观测层（支持未覆盖观测检索、跨语言机械覆盖校验及枚举完整性引导），并合入 **Telegram 并发回复保护隔离（PR #240）** 与 **QQ `qq_history` 首次游标校验（PR #237）**。LoCoMo 100 题基准总分由 `0.8.6` 基线 `53/100` 提升至 `73/100`（开启 `medium` 推理复测达盲评 `77/100` / 保守复核 `82/100`），5 万行归档单关键词检索延迟由 `274.45 ms` 降至 `1.89 ms`。

完整版 `dsh-world@0.9.9` 依赖同版本的 `dsh-world-core@0.9.9`。

### 升级说明（面向三批用户）

- **新用户**：归档从空开始，开箱可用可重建 FTS5/BM25 索引（新写入同事务同步）、LLM-Wiki 认识页与原子观测工具（`wiki_obs_add` / `wiki_obs_done`）、专属 `dsh-world` 预设与四栏中文摘要；默认近期记忆块收紧为 `30` 条笔记 + `40` 轮对话；任意世界会话均可直接沉淀认识页。
- **老用户**：`archive.sqlite` 原表 `records`、`conversations/`、日记、自述、既有认识页与自定义 `world.json`（含旧记忆块上限与默认 `agentPreset: standard`）均零迁移、不改写不删除。
  - 启动后在后台按每批 `2,000` 行分批补建可重建虚表 `recordsFts` 与 `recordInstantOrder` 表达式索引；补建期间检索自动回退原表字面扫描，不阻塞启动、不伪装成无结果。
  - `_observations.jsonl` 按需增量生成，无 frontmatter 的旧认识页兼容读取；继续使用 `standard` 预设的老会话同样受益于 `<recent-messages>` 留尾去重兜底。
  - 若需使用四栏结构化中文无工具摘要，可在会话预设中切换至新注册的专属 `dsh-world` 预设（原官方 `preset-standard` 不受修改）。
- **宿主已有会话但未用过插件的用户**：沿用既有归档范围与 `catchUp` 分批补读，补读记录同步进入 `recordsFts` 索引；范围外会话不进入归档或检索；尚未整理 Wiki 时自动走强检索引导。

### 压缩引擎与 DSH 0.4 兼容（#241）

- **恢复独立无工具压缩引擎**：恢复 `compactionRegion.ts` 与独立 `CompactionEngine`（默认 75% 触发线、纯无工具中文外框、不合并旧摘要），兼容 DSH 0.4 `agent/request-finish` 与同路由 `reasoningEffort` 透传；清理已不再使用的 `@deepseek-ai/dsh-compaction-basic` `peerDependencies`。
- **四栏结构化中文摘要**：将摘要提示词升级为【相处与情绪】【已定与已做】【未完与约定】【最近话头】四节轻量结构化中文，保留小节换行。
- **注册专属 `dsh-world` 预设**：新增 `worldPreset.ts`，在 `ready` 时从 `standard` 派生注册 `dsh-world` 预设（不改写官方 `preset-standard`，默认 `agentPreset` 仍保持 `standard` 以兼容老用户会话与归档）。
- **DSH 0.4 `<recent-messages>` 留尾去重**：`history.ts` / `runtime.ts` 新增 `extractCheckpointRecentText` 与 `excludeCheckpointRecentRecords` 接入 `freshBlock()`；当 `standard` 预设触发 `dsh-compaction-basic` 留尾时，按匹配尾段范围跳过同会话重复发言，保留跨会话消息、留尾范围外消息与 `delivery` 状态。

### 长期记忆：FTS5/BM25 索引与 LLM-Wiki 升级（#241）

- **可重建 SQLite FTS5/BM25 衍生索引与计数封顶**：
  - 新增 `memoryFts.ts`（`porter unicode61` 英文词干 + 忽略大小写 + CJK 二元组短语；单字 CJK 及含 `'` / `"` / `\` / `*` / `%` 的字面查询自动回退原表扫描）。
  - `store.ts` / `memoryStore.ts` 保留 `records` 原表不动，增量新增 `recordInstantOrder` 表达式索引（修复 `v0.8.6` `strftime` 绕开索引）与可重建虚表 `recordsFts`；`store.count()` 支持 `maxCount` 上限（`memory_find` 传 `want + 200`，超出标注 `remainingCapped`），修复全表重计延迟。
  - `memory_find` 支持跨行同轮多词打分（`matchedInTurn`）与认识页反向引用（`wikiRefs`）。
- **LLM-Wiki 结构增强与全会话直写**：
  - `wiki.ts` 支持可选 YAML frontmatter、`wikiSection`（`wiki_open` 支持别名与 `section` 切片）、`wikiBackrefs`、`wikiTriggerEntries` 与零成本 `wikiLint`（断链 / 漏目录 / 失效引用 / 相对日期 / 超长页 / 超期 `thread`）；排除 `_log.md`。
  - `wikiCurrentPicture` 更名为「上次整理的近况和进行中的事」，修复无 `thread` 时未按 `maxChars` 封顶的问题（`locomo conv-44` `7,589 → 1,232` 字），并加入保鲜过滤（`## 当前状态` 30 天、`kind: thread` 14 天，`## 偏好与约定` 长期保留）。
  - `memoryRecall.ts` 改为 Wiki 优先单行指针自动联想（含英文词边界正则），并在会话刷新内固定 `state.wikiTriggers`。
  - 移除 `diary.ts` `wikiRefusal` 的非家会话拦截（仅保留 `目录.md` 字数上限），任意世界会话（含群聊、QQ、微信）均可直接写入认识页；`note.md` 维持短期过期提醒定位。
- **原子观测层、未覆盖检索与机械覆盖校验**：
  - 新增 `wikiObservations.ts`（`认识/_observations.jsonl`），提供全会话可用的可选工具 `wiki_obs_add` / `wiki_obs_done`，强校验锚定 `YYYY-MM-DD` 绝对日期、显式主语与前值/引用；不启用压缩前自动 `wiki-flush`、查空备忘 `_errors.jsonl` 或中转收件箱 `_inbox.jsonl`。
  - `memory_find` / `memory_read` 纳入尚未被 `.md` 认识页覆盖的原子观测（保持 `MEMORY_KINDS` 不变，兼容运行时行与 Dreaming 行，并列时 `.md` 页优先，单行上限 `420` 字保留末尾 `[mem:m1.xxx]`）。
  - 新增纯函数 `uncoveredObservations`（校验实体/代码锚点与核心词覆盖率，不信任共享 `[mem:ref]`；跨语言场景仅校验实体/代码锚点）并在 `wiki.lint()` 中报告缺漏。
- **枚举完整性与近期记忆修复**：
  - `wikiMatchingLines` 默认返回行数从 `5` 提至 `10`；`memory_find` 与 `world-prompt.md` 补充自然口吻提示，遇到「有哪些 / 一共几次」等枚举问题不轻易停在头一两条；保留原有保守推断表述（不放松“宁可不说也不猜测”边界）。
  - `world-prompt.md` 与 `alarm.md` 调整为自然第一人称口吻，仅在存在 `wikiDir` 时渲染认识页引导。
  - 默认近期记忆块收紧为 `30` 笔记 + `40` 轮；`loadRecentMessages` 先跳过热会话已有消息 ID 再截窗口；`historyDelta` 等 `user/message` 落盘后再提交水位。
  - 修复 `tests/wikiV2.test.ts` 中 `historyDelta` 用例的硬编码时间戳（改用 `new Date().toISOString()`，避免超出 `BACKFILL_SKEW_MS` 后失效）。

### 渠道修复

- **Telegram 并发回复保护隔离（PR #240，感谢 @K4nM1n9）**：按目标隔离并发轮次的回复保护令牌，避免重叠轮次互相清除/阻断回复与主动发送保护。
- **QQ `qq_history` 首次查询游标校验（PR #237，感谢 @Wz0xx，#218）**：拒绝非法的 `"0"` 历史游标，避免首次查询误报空记录或提前清除未读状态。

### 评测与性能验证

- 新增 [2026-12-29-wiki-v2-benchmark.md](docs/test/2026-12-29-wiki-v2-benchmark.md)：
  - **5 万行归档 SQL 基准**：单关键词 `274.45 → 1.89 ms`（145×）、多关键词 `193.15 → 2.69 ms`（72×）、罕见多关键词 `112.50 → 0.92 ms`（122×）；全量 `rebuildFts(5000)` 耗时 `1.18 s`。
  - **LoCoMo 100 题分层抽样**（`deepseek-flash` 盲评）：`base` `53/100` → `r1` `66/100` → `r2` `71/100` → `r3` `73/100` → `r3-think` `75/100`（保守复核 `81/100`）→ `r3-think-v2` **`77/100`**（非对抗 `65/80 = 81.3%`，保守复核 **`82/100`**，`memory_find` `3.50 → 4.28`/题）。
  - **原 `memlab` 63 题**：`wiki-v2-cold-fix` 盲评 `53/63`（`own+common 9/9`，空答案 `0/63`）；中文 Wiki `8/9`、`wrong: 0/9`。

[对比 v0.9.8 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.8...v0.9.9)

## 0.9.8 — 2026-12-28

本次版本完成 **DSH 0.4.0-rc.1 适配与官方压缩引擎收敛**，上线 **VA-CfC 回顾后夜训与错夜补训、反思异常脱敏日志、心境轨迹点看内心 OS 与滚轮缩放**，修复 **微信 4.2.2.8 图片密钥提取、三渠道入站图片气泡割裂、黑夜模式背景变量、记忆图片占位符单位一致性与人设六层渲染截断**，新增 **`photos.enabled` 开关与只读 `/status` 接口**，收敛 **`plan_day` 为单轨 `plan_next` 闹钟**，合入 **Telegram 可选引用（PR #227）** 与 **记忆星图手机端适配（PR #236）**，并完成内核/渠道模块化契约重构。

完整版 `dsh-world@0.9.8` 依赖同版本的 `dsh-world-core@0.9.8`。

### 升级说明（面向三批用户）

- **新用户**：开箱兼容 DSH 0.2.1–0.4.0-rc.1；默认开启 `photos.enabled: true`、`diagnosticLog: true`、单轨 `plan_next` 闹钟与精简后的心境轨迹（无漂移点）；微信 4.2.2.8 图片解密与三渠道入站图片气泡正常可用；`/status` 只读接口开箱可读。
- **老用户**：`archive.sqlite`、`conversations/`、日记、自述、相册收藏、`inner-voice.jsonl` 与旧 `dsh-world-wechat-outgoing` / `wechatDelivery` / `queuedWechat` 均零迁移、不改写原件。
  - 压缩引擎收敛到官方 `BasicCompactionEngine` 子类，旧配置中的 `defaultContextWindow` 或跨版本字段会被 `toBasicConfig()` 安全忽略；后续新生成的检查点外框采用官方 `<compacted-summary>`，摘要正文仍保持中文第一人称。
  - `plan_day` 已移除，既有 `delivering.job.dayPlan` 在恢复时安全退役。
  - 已关闭 `diagnosticLog: false` 的世界仍不写入 `cfc/errors.jsonl` 或新内心 OS 原文。
  - 重启微信适配器 / DSH 后微信 4.2.2.8 图片密钥提取立即恢复。
- **宿主已有会话但未用过插件的用户**：补读（`catchUp`）与归档范围规则不变，Workspace v3 环境下可正确识别归属目录与范围边界。

### 宿主兼容与压缩收敛（#228, #230）

- **DSH 0.4.0-rc.1 适配**：`engines.dsh` 与全部 `@deepseek-ai/dsh-*` `peerDependencies` 扩展至 `>=0.4.0-rc.1 <0.5.0-0`；`cordis` 支持 `~4.3.0`，`schemastery` 支持 `~3.21.0`；`dsh.compatibility.dshReleases` 新增 `0.4.0-rc.1: compatible`；新增 `@deepseek-ai/dsh-compaction-basic` 至 `peerDependencies`。
- **Workspace v3 归档范围修复（#230）**：`workspacePath()` 在保留 DSH 0.2/0.3 `workspace.path` 读取的同时支持 DSH 0.4+ 的 `environments.mainDirectory(workspace.defaultEnvironmentId)`。
- **压缩引擎收敛为 `BasicCompactionEngine` 子类**：删除自研 `compactionRegion.ts`，移除重复的事务、锁、阈值与溢出监听（消解 DSH 0.4 `agent/request-error` → `agent/request-finish` 断裂）；覆写 `summarize()` 保留中文第一人称无工具摘要、静默醒来折叠、审计记录、工具名汇总与超长二分拆段合并（仅单次调用标记 `llmStreamCall: true`）；`toBasicConfig()` 按宿主 `BasicCompactionEngine.Config.dict` 过滤跨版本字段，默认 `quoteTokens: 0`（0.4+）或 `retainTokens: 0`（0.2/0.3），并兼容 DSH 0.4 无 `id`/`source` 的 `OMISSION_NOTE`。

### VA-CfC 与控制台（#220, #223, #232）

- **每日回顾后夜训与错夜次日补训（#220）**：新增 `nightIdFor(localIso, wakeTime)` 将 `wakeTime` 之前的跨午夜时间归入前一晚避免重复训练；`requestAfterReview()` 在每日回顾完成后挂起当晚训练请求，待家会话空闲即执行本地演化；若 `attemptedNight` 早于前一晚且存在 `wakeTime` 之前录得的未训练经验/反馈，则在白天首个空闲 tick 补训一次。
- **反思异常脱敏落盘**：复用私有文件追加逻辑（目录 `0700`、文件 `0600`、`O_NOFOLLOW`、`nlink === 1`）写入 `<worldDir>/cfc/errors.jsonl`；新增 `classifyReflectionError()` 归类异常原因（含 `invalid_summary` 等）并屏蔽 `SyntaxError` 原始报错片段，记录失败阶段、调用步数、耗时、中止状态与 `roomAllowed`。
- **心境轨迹交互优化与人设提示（#223）**：
  - 移除每分钟无事件衰减生成的「漂移」点，悬停提示去掉末尾 `· V+A ...`。
  - 新增按需只读接口 `GET /console/cfc/voice?t=...&k=...`，点击任意事件点即可在两张图上方展示完整内心 OS 并同步高亮；两张图支持以光标为锚点的滚轮缩放、放大后拖动平移、双击/重置复原。
  - 补全「说话方式」写法提示与保存人设/注入上限后的生效时机提示。
- **私有观察与独白复用完整六层人设（#223）**：`buildIdentityText()` 复用完整六层 `renderPersona()` 并移除 2048 字符截断（改为 `capOwn(trimmedSelf, selfMaxChars)`），避免私有观察上下文丢人设或被硬截断。
- **补充最近回话渠道**：心境提示与独白时间背景补充最近一次回话的渠道信息（`partner.lastChannel()` / `formatLastChannelLine()`），无重复拼入合并主动提示。
- **`photos.enabled` 开关与只读 `/status` 接口（#232）**：
  - 新增可选配置 `photos.enabled`（默认 `true`），设为 `false` 时不注册 `keep_photo` / `list_photos` / `forget_photo` 工具组，控制台相册页签展示只读提示。
  - 新增宿主无关的轻量只读接口 `GET /dsh-world/worlds/<worldId>/status`，投影 `schemaVersion: 1`、`worldId`、`timeZone`、`now`、`running`、`lifeStatus`、`room: { place, weather } | null`、`mood: { label, valence, arousal } | null`（复用现有 `knownHost` / `allowedHosts` / 禁跨站边界，不暴露聊天原文、日程、花费、路径或凭证）。
- **黑夜模式变量修复**：将 `packages/core/client/core.js` 中 9 处无效的 `--dsw-alias-background-primary` 替换为 `--dsw-alias-bg-base` / `--dsw-alias-bg-layer-2` 并重新构建双端 `client/index.js`。

### 生活作息与记忆

- **收敛为单轨 `plan_next` 闹钟**：移除 `plan_day` 工具及 `dayPlan.ts`，避免大段占位排程挤占日常节奏；更新提示词模板、控制台与回归测试，恢复旧 `delivering.job.dayPlan` 时安全退役。
- **修复 `memory_image` 占位符单位描述与 `list_photos` 引用**：`memoryTools.ts` 描述从 `N bytes` 对齐为 `N字节`，`images.ts` 正则兼容 `字节` 与 `bytes`；`photos.ts` 为 `list_photos` 摘要附带 `image` 引用（`try { imagePlaceholder(ref) }`）。
- **记忆星图手机端适配（PR #236，感谢 @lin12318nnn）**：新增 Pointer Events 双指捏合缩放（`0.6–4.4` 夹紧、与滚轮共用 `view.zoom` 和 `detectLevel()`）、`≤860px` 窄屏「概览」入口与「收起 ✕」按钮及安全区适配；同步更新 `tests/telegram/mediaOutbound.test.ts` 中引用图气泡位置的旧断言。

### 渠道与微信 / Telegram

- **微信 4.2.2.8 图片密钥提取修复**：新增 `makeAccountCfgReader(pid)`，按 `profiles.json` 锁定的 `accountRoot` + `contextVtable` 校验读取 `cfgDword` 与 `wxid`；`_derive_cfg_key()` 仅在成功取得配置元组后置 `cfgAttempted = True`，允许未就绪时重试。
- **三渠道入站图片归入用户消息气泡**：微信 / QQ / Telegram 把当前消息自带的 `{ type: 'image' }` 块放入 `words.content`（`source.kind === 'user'`），微信纯图不再写入假 `【收到微信图片】`；`archive.ts` 归档带 `identity` 的渠道入站 `user/message` 时过滤 `image` / `file` 块，避免图片 JSON 污染检索与自动联想。
- **Telegram 回复与格式优化（PR #227 / #221，感谢 @K4nM1n9）**：自动回复默认不引用，模型写 `[[quote]]` 时才引用本条；多气泡发送间隔调至 2.5–6 秒（与微信自然节奏对齐）；补齐家会话回复保护与出站文本规范化。

### 模块化契约重构与文档

- **故障隔离与控制台鉴权表**：隔离 `setModules` 每个模块的独立故障槽，收敛 `CONSOLE_ACCESS_RULES` 与 `consoleRouteAccess`。
- **单源化与通用契约**：渠道控制台 `tabs(coreTabs)` 与小屋天气枚举 `room().weathers` 单源化，工具组泛化为 `HomeToolGroup` / `ToolGroupOptions.beforeOpen`；QQ / Telegram 抽取共享 `buildChannelInbound` 与 `sharedChannelConfigFields`；`partner.ts` 异步出站队列通用化为 `replyingToChannel` / `queueOutgoing` / `outgoingReceipt`（保留旧 `queuedWechat` 读兼容）；收口 `worldSwitch.ts` / `MODULE_FLAGS` / `pickBooleanPatch` / `runOptionalAction` 重复样板（不改 `world.json` 格式）。
- **文档**：README 与 `packages/core/README.md` 更新预印本 v3 Zenodo DOI（`10.5281/zenodo.25703313`）。

[对比 v0.9.7 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.7...v0.9.8)

## 0.9.7 — 2026-12-26

本次版本升级至 **VA-CfC v4.4.2 流-跳分离（Jump-Flow）引擎与权重**，修复 v4.3.0 高频聊天响应过平缓、长程隐状态漂移偏负及主动表达后难以回暖的问题。

完整版 `dsh-world@0.9.7` 依赖同版本的 `dsh-world-core@0.9.7`。

### 升级说明（面向三批用户）

- **新用户**：开箱即用 VA-CfC v4.4.2（48 维流-跳分离连续时间引擎、276 参数动态 `cfc-adapter-v3`）。
- **老用户**：`archive.sqlite`、`conversations/`、日记、自述与旧版权重目录零迁移；在控制台「VA-CfC」页下载安装 `v4.4.2` 后，跨维度升级（24/32 维 → 48 维）会自动安全重置隐状态并清理不兼容的旧夜训样本与补丁，按当前心境坐标锚定起跑，保留已投递线索与近期念头。
- **宿主已有会话但未用过插件的用户**：补读（`catchUp`）与归档范围规则不变，开启 VA-CfC 后直接按 v4.4.2 推演。

### VA-CfC v4.4.2（流-跳分离 Jump-Flow）

- **流-跳两步推演（`packages/core/src/cfc/engine.ts`）**：`onEvent()` 对 `va_cfc_v4_4*` 权重拆分连续时间演化（Flow：按距上次事件的真实 `rawDt` 走空事件输入）与瞬时液态跳变（Jump：按固定单位步长注入事件脉冲），解决高频短间隔（20–60 秒）聊天时单步更新率被 `1 - exp(-rate * dt)` 压扁至 ~3% 的问题，同时保留 3 分钟闹钟与多小时静默的精确连续时间流；继续向下兼容 `v4.1 / v4.2 / v4.3` 权重。
- **v4.4.2 权重与回放清单（`packages/core/src/cfc/weights.ts`）**：切换至 `20.5K_48_64_32` 胜出权重（20,068 参数、48 维隐状态、276 参数 `cfc-adapter-v3`，405 KB）与新版回放包（248 KB），补齐长程多轮稳态、正负对称采样与主动表达后伴侣续聊恢复；训练中真实聊天记录负责提供时间节奏与多轮脉冲分布，连续情绪演化曲线则由真实记录结合显式动力学先验合成。
- **控制台与测试同步**：更新控制台默认版本/适配器参数量展示、文档与 CI 外部权重引用，补齐 TS/Python 流-跳对齐、30 秒急跌急回弹与主动后恢复回归测试。

[对比 v0.9.6 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.6...v0.9.7)

## 0.9.6 — 2026-12-25

本次版本精简官方电脑控制（`cua` / `cua_run_code`）系统提示词指引，并将会话压缩调整为**第一人称「我」视角**且**不再合并历史旧摘要**，解决长会话摘要滚雪球膨胀与第三人称漂移问题。

完整版 `dsh-world@0.9.6` 依赖同版本的 `dsh-world-core@0.9.6`。

### 升级说明（面向三批用户）

- **新用户**：开箱即用精简版 CUA 系统指引，以及第一人称、仅压缩新增对话的摘要策略。
- **老用户**：`archive.sqlite`、`conversations/`、日记与自述零迁移；下次压缩时旧 `compact-checkpoint` 摘要节点会被直接跳过并替换为上次压缩至今的新摘要（更早历史仍在 `archive.sqlite` 与日记中，可用 `memory_find` 检索；近期对话仍由 `dsh-world-history` 带回）。热会话重启 DSH 或点一次「仅应用已保存设置」即可生效精简后的 CUA 指引。
- **宿主已有会话但未用过插件的用户**：补读（`catchUp`）与归档范围规则不变。

### 改动详情

- **压缩改为仅压新增对话并强制第一人称「我」**（`packages/core/src/compaction.ts`）：
  - 在 `summaryInstruction` 与分片合并提示词中明确要求以第一人称「我」叙述自己说过的话、做过的事与感受，禁止退回第三人称「她」「他」或名字旁白。
  - 压缩前过滤掉旧 `compact-checkpoint`（置于 `foldQuietWakes` 之后、`toolFreeMessages` 之前），移除 `extractPriorSummary`、`newOnlyNote` 与跨压缩 `merge` 步骤；以后每次压缩只总结上次压缩至今的新增对话，避免摘要逐日滚雪球膨胀及旧摘要视角惯性残留（单段超窗时的分片 `combine` 仍保留）。
  - 过滤旧摘要后若首条消息为 `assistant`，自动补一条起始 `user` 提示以兼容消息协议。
  - 同步更新 `tests/compaction.test.ts` 回归测试并移除已废弃的 `extractPriorSummary` 单测。
- **精简 CUA 系统提示词指引**（`src/ecosystem/computer/cuaGuidance.ts`）：将 `RAW_GUIDANCE` 与 `PROGRAM_GUIDANCE` 的大段英文 API 文档精简为各 4 行中文要点（具体签名以工具自身 schema 与 `getCapabilities()` 为准），显著降低系统提示词体积与每轮开销。

[对比 v0.9.5 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.5...v0.9.6)

## 0.9.5 — 2026-12-25

本次版本升级至 **VA-CfC v4.3.0**（统一引擎、动态 `cfc-adapter-v3`、去除所有数值节律提示词、全会话统一轮次生命周期与单次提交主动结算）、合入可选 **Telegram 原生 Bot API 通道**（`#189`）、抽离内核 **渠道注册表（`createChannelRegistry`）** 消除硬编码渠道清单、将 **自动联想默认词表清空并改为具体事物触发**（同步强化工具与回顾提示词），并在控制台新增自适应并排/上下（`V+A` 置顶）的 **V+A 时间折线图** 与高对比 **此刻** 坐标点。

完整版 `dsh-world@0.9.5` 依赖同版本的 `dsh-world-core@0.9.5`。

### 升级说明（面向三批用户）

- **新用户**：开箱即用 VA-CfC v4.3.0（196 参数、零数值节律/情绪标签噪声）、`createChannelRegistry` 解耦内核、零抽象词噪声的自动联想以及全量外部渠道（均默认关闭，按需开启）。
- **老用户**：`archive.sqlite`、`conversations/`、日记、自述与旧 `dsh-world-wechat-outgoing` / `wechatDelivery` 零迁移；控制台明确显示 `v4.3.0` 方便从 `v4.2.0` 升级；旧版 24 维 Dream pending/experience 记录在计数时自动过滤并在 `dream.tick()` 中清理，不改写已有归档原件。**自动联想迁移建议**：插件已移除内置的 23 个抽象默认词（如「上次 / 昨天 / 以前 / 记得吗」），原有 `memory-triggers.json` 会原样保留不改写；如果你或她之前往里面手动写过这些初始抽象词，**推荐打开 `<DSH_HOME>/worlds/<worldId>/memory-triggers.json` 清理掉它们**，只留具体的人名、宠物、地点、项目、作品或梗（若文件里全都是旧抽象词，直接删掉文件即可）。热会话点一次「仅应用已保存设置」或等下次压缩/新会话即可刷入新版提示词。
- **宿主已有会话但未用过插件的用户**：补读（`catchUp`）与归档范围规则不变，无额外启动开销。

### 自动联想改为具体事物驱动

- **清空 23 个抽象默认触发词**：`DEFAULT_RECALL_TRIGGERS` 改为 `[]`，`recallQuery()` 统一按实体词提取（命中具体事物后只把该词传给 `memory_find`，不再整句搜索造成零命中或噪声）。
- **强化工具与提示词引导**：更新 `memory_trigger_add` 工具说明以及内置 `world-prompt.md`（`## 我的记忆`）与 `alarm.md`（`## 每日回顾 → 认识`），引导她在日常聊天与每日回顾时把具体的人名、外号、宠物、地点、项目、作品、常玩的东西或梗记成联想词，避免记录抽象时间/元话语；控制台「会话预设 → 自动联想」同步补充空态说明。
- **老用户建议**：升级不会改写 `memory-triggers.json`，推荐自行清理掉文件里遗留的初始抽象词（如「上次」「上回」「以前」「之前」「昨天」「记得吗」等）。

### VA-CfC v4.3.0 与生命周期加固

- **v4.3.0 统一引擎与动态适配器**：接入 `va_cfc_v4_3_weights.json` 与动态 `cfc-adapter-v3`，支持动态 `hidden_dim`、同步 `README.md` / `packages/core/README.md` / `NOTES.md` 与控制台动态权重版本及 `adapterDim` 展示。
- **彻底去除数值节律提示词**：移除聊天、闹钟、反思与主动唤醒中的数值节律/档位注入（节律参考 / 效价档位 / 唤醒档位），清理 v4.3 表达唤醒中的陈旧等待术语，并收敛群聊观察 schema 为 3 字段。
- **统一轮次生命周期与结算修复**：统一全会话轮次生命周期与单次提交主动结算；修复群聊/闹钟 DM 路由、中途 steer 后已可见 `replyText` 的结算判定（`spokeOut || replyText`）、无 `partnerAccounts` 时出站伙伴 DM 的 fail-close 以及被撤回念头的保护。
- **可移植测试**：`tests/cfc-v43-engine.test.mjs` 与 `tests/cfc-v43-adapter.test.mjs` 改为通过 SDK 权重解析并保护 Python 对齐校验。

### 控制台 VA-CfC 心境轨迹图优化

- **自适应并排 / 上下布局（`V+A` 置顶）**：基于 CSS container query（`inline-size >= 680px`）在宽容器下左右并排（左 **V + A 变化折线 · 时间轴**、右 **V - A 坐标平面**），窄容器自动上下堆叠并将 **V + A 变化折线** 放在上方。
- **放大坐标平面与 `1+1` 极值防遮挡**：收紧 `viewBox` 并把象限文字移出 `[-1, 1]` 边框外，增大内部绘图框面积约 80%；折线图纵轴按 `0.5` 自动扩展至 `±2.00` 且不再硬封顶，四角与顶/底部的 `此刻` 标签自动内收避开文字与时间刻度。
- **高对比「此刻」标记与悬停浮层**：缩小普通事件点，将 `此刻` 改为带虚线参考线与呼吸光环（尊重 `prefers-reduced-motion`）的准星；折线图按来源类别着色（自主思考 / CfC 推送 / 自定钟 / 用户找等），悬停或聚焦显示时间、类别、`V`、`A` 与 `V+A`。
- **修复 `.dw-va-grid` 类名撞车**：将外层容器查询类重命名为 `.dw-va-container`，避免 `stroke-width: 1` 继承到左图导致 `此刻` 出现大灰圈、四角象限文字出现大块灰边及右图热区圈显形。

### 外部渠道与内核注册表

- **Telegram 通道（`#189`）**：新增可选的 `telegram` 通道——插件直接走 Telegram Bot API 的 `getUpdates` 长轮询（不经过 `@xmanrui/dsh-im`）：私聊 / 群聊 / 频道帖、白名单与四类群触发（@ / text_mention / 回复 / 关键词）、引用与引用图、论坛话题、图片 / 文件 / 语音 / 视频 / 贴纸 / 相册、多气泡；7 个 `telegram_*` 工具、控制台「Telegram」状态页与「接入」开关、未读「别处的动静」；`telegram_send` 复用统一出站协议 `dsh-world-channel-outgoing`。默认关闭；见 [Telegram 模块](src/ecosystem/telegram/README.md)（审查后续项正在 PR #215 中跟进）。
- **渠道注册表（`createChannelRegistry`）**：在 `packages/core/src/channelRegistry.ts` 新增无全局可变状态的 `ChannelRegistry`，由外层 `src/channels.ts` 的 `WORLD_CHANNELS` 集中声明并经 `src/index.ts` 与 `src/compaction.ts` 注入；移除内核 `compaction.ts`、`store.ts`、`partner.ts`、`channelIdentity.ts`、`channelSessions.ts`、`toolCatalog.ts`、`activity.ts` 等处硬编码渠道清单，同时清理 `coreApp.ts` 残留的 `cfcOutlet?` / `cfcProof?`，并同步更新 `README.md`、`CONTRIBUTING.md`、`src/ecosystem/README.md`、`packages/core/README.md`、`AGENTS.md` 与 `CLAUDE.md`（并补齐 `tests/memoryTools.test.ts` 的 `WORLD_CHANNEL_REGISTRY` 注入）。

[对比 v0.9.4 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.4...v0.9.5)

## 0.9.4 — 2026-12-25

本次版本上线 **VA-CfC 14 天真实经历本地演化** 与 **去噪节律提示**、将 **VA-CfC 主动表达重构为正常带工具的家会话回合**、大幅优化默认 **`world-prompt.md` 与 `alarm.md` 措辞**（减少视角抽离与“扮演角色”倾向，`#212`）、新增可选只读 **QQ 空间评论动态提醒**（`#201` / `#208`）与 **匿名使用统计**，并修复 QQ 合并转发截断/私聊分隔（`#210` / `#211`）、控制台人设页说明（`#213`）、每日消费跨日显示残留以及更新脚本多项隐患。

完整版 `dsh-world@0.9.4` 依赖同版本的 `dsh-world-core@0.9.4`。

> **升级后重要变化：`world-prompt.md` 与 `alarm.md` 改由插件内置统一维护**
>
> 从 `0.9.4` 起，世界提示词（`world-prompt.md`）与闹钟/每日回顾模板（`alarm.md`）不再从世界目录加载自定义覆写，改为**由插件内置统一维护并随版本自动更新**，确保每次提示词与协议优化（如 `#212` 去角色化措辞）都能自动生效。
> - **正在聊的热会话**：升级重启后，如需让当前家会话立刻刷入新版世界提示词，在 World 控制台点一次 **「仅应用已保存设置」** 即可（或等下次压缩/新会话自动刷新）。
> - **以前自定义过 `world-prompt.md` 或 `alarm.md` 的老用户**：原文件仍**完整保留在世界目录、不会被删除**；控制台「世界提示词」页会提示检测到的旧文件位置，如有需要保留的额外约定，直接复制到 **「人设 → 补充」** 即可。

### 升级说明（面向三批用户）

- **新用户**：开箱即用插件统一维护的新版 `world-prompt.md` / `alarm.md`、默认关闭回复前预览（省首字等待与费用）、正常带工具的 VA-CfC 主动表达与 14 天本地心境演化，以及透明可随时关闭的匿名使用统计。
- **老用户**：`archive.sqlite`、`conversations/`、日记、自述与 `cfc/state.json` 零迁移；旧 `world-prompt.md` / `alarm.md` 原文件保留不删，运行时自动切换至插件内置新版模板（额外约定可迁入「人设 → 补充」）；旧 `qq-cfc-proofs.json` 不再读写但保留原文件，微信旧 `cfc:` 残留任务在轮询时安全撤回不误发。
- **宿主已有会话但未用过插件的用户**：补读（`catchUp`）与归档范围规则不变。

### 世界提示词、每日回顾与控制台说明（#212、#213）

- **清理角色化/扮演视角措辞（`#212`）**：
  - `packages/core/templates/world-prompt.md`：移除「人设之外」，改以自然第一人称描述自述的用途；润色开头表达直接度与平等相处措辞，去除硬编码 `TA`。
  - `packages/core/templates/alarm.md`：每日回顾「我」段移除「人设已有的内容」，改为「只写现在的自己，已经写过的不用重抄……」。
  - `packages/core/src/compaction.ts`：同步近期聊天记录跳过前缀「这是我最近的聊天记录」（同时兼容旧前缀）。
- **修正人设页说明并提示第一人称写作（`#213`）**：按实际拼装顺序展示 `「我」→ 世界提示词 → 这里的人设`，明确不会自动带入 DSH 系统人设，建议用第一人称填写；预览卡片更名为「人设预览」并修正空态文案。

### VA-CfC 本地演化、去噪与主动回合重构

- **14 天真实经历本地演化**：新增 149 参数本地适配器、TypeScript 精确反传与 Huber+BCE Worker 训练器，支持 14 天真实互动经历自动收集、防漂移护栏与出厂重置；控制台以演化状态卡片替代旧手动评分按钮。
- **心境输出去噪与省流**：
  - 移除 10 桶情绪形容词，改为校准对称死区的 `-3..+3` 节律参考，独处反思去标签化；
  - `previewInput` 默认关闭（可设 `cfc.llm.preview: true` 显式开启），新增零额外请求的跨时段聊天惯性（间隔 ≥ 2 小时）；
- **主动表达改为正常带工具的家会话回合**：
  - 移除对 `dsh-world-cfc-trigger` 的私有 JSON 拦截与工具剥离，改为与闹钟轮一致的正常对话轮（保留全部工具，可自主选择在屋里说话或调 `qq_send` / `wechat_send`），移除多余的 `proactiveChannel` / `cfcOutlet` / `cfcProof` 硬路由；
  - 修复主动回合选择沉默（`silent`）或回合末尾条件变化时的结算状态机问题，恢复 `proactive-sent` / `proactive-silent` 的 Dream 经验采集，纯跨渠道外发回合也会进入情绪观察。

### QQ 与生活线

- **QQ 空间评论提醒（`#201` / `#208`）**：新增可选、只读的 QQ 空间评论动态提醒，按需送入家会话。
- **QQ 合并转发与私聊合批体验（`#210` / `#211`）**：合并转发增加单节点 200 字与总长截断标注及结束边界 `【合并转发结束】`；私聊多条连发聚合分隔符由 `\n` 改为 `\n\n`。
- **每日花费跨日显示重置**：修复快照未校验日期导致的跨日消费残留，按配置时区 00:00 立即归零显示，并在控制台「今日花费」卡片标注重置时间。

### 匿名使用统计与更新脚本加固

- **匿名使用统计（默认开启、随时可关）**：通过 `<DSH_HOME>/telemetry.json` 在多世界间按人共享随机安装 ID，仅向只写统计接口上报匿名 ID、版本号、运行模式（`full`/`core`）、是否开启 VA-CfC、日/月估算花费与总 Token、是否含未知价格模型；**绝不上传任何聊天记录、日记、人设、账号或 API Key**。控制台概览页顶部提供透明告知条、底部（阳台卡片之后）提供常驻设置卡（完整版 `dsh-world` 与独立包 `dsh-world-core` 均可用），也支持 `telemetry.enabled: false` 与 `DSH_WORLD_TELEMETRY=0` 彻底关闭。
- **更新脚本加固（`scripts/update-world.mjs` & 控制台更新命令）**：
  - 备份与指纹校验跳过 `<DSH_HOME>/worlds/.senses/`（不再把数 GB 可重下虚拟环境与权重复制进 `backups/`）；
  - `pnpm add` 附加 `--config.minimum-release-age=0`，避免刚发版的同版本 `dsh-world-core` 被 pnpm 观察期拦住；
  - 进程检测补全 DSH 0.3 `lib/bin.js` 与 `dsh web` CLI 进程；
  - profile 直接声明 `dsh-world-core` 依赖时允许跟随升级不再误判回滚；
  - Windows PowerShell 更新命令改用独立临时目录并在结束后自动清理。

[对比 v0.9.3 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.3...v0.9.4)

## 0.9.3 — 2026-12-24

本次汇总版本将 VA-CfC 升级至 **v4.2.0**（新增回复预期头并移除硬锁门控）、上线心境轨迹卡片、落地统一渠道出站协议 **`dsh-world-channel-outgoing`**、将近期记忆块改为按单条计（默认 100 条）、大幅提升 Windows 微信适配器稳定性并适配 `4.2.1.57` / `4.2.2.8`，同时修复了前缀缓存被替换打穿、`opencode-go` `MissingSessionID`、QQ 拆分与持久化、CUA 权限边界等多项问题，并完成 `DSH 0.3.0-rc.5` 兼容验证。

完整版 `dsh-world@0.9.3` 依赖同版本的 `dsh-world-core@0.9.3`。

### 升级说明（面向三批用户）

- **新用户**：开箱即用。默认 `llm-inline`（四档 `expectLevel`）评分、近期记忆块默认 100 条原文、微信与 QQ 出站统一写入 `dsh-world-channel-outgoing`。
- **老用户**：零迁移平滑升级。已有 `archive.sqlite`、`conversations/`、日记、自述与旧 `dsh-world-wechat-outgoing` / `wechatDelivery` 记录全部保留且兼容读写；已移除插件内置 `local-qwen` 向量评分与 Python/Qwen 下载，旧配置自动回退家会话大模型评分并在控制台提示（不会改动用户自己的本地向量服务）；使用旧版 v4.1.0 权重的世界仍可无损兼容并按需升级 v4.2.0。
- **宿主已有会话但未用过插件的用户**：补读（`catchUp`）与归档范围规则不变，回放时自动保留最新送达回执。

### VA-CfC v4.2.0 与心境体验

- **支持 v4.2.0 `expect_head`**：新增连续回复预期头，内联评分器升级为四档 `expectLevel`，移除硬锁的 `partner_busy` / `waitingReply` / `waitingSince` 门控；修复 v4.1 无损保护、反思时间戳泄露、反思解除静音与 `waitingSince` 对齐。
- **控制台心境轨迹与实时状态**：VA-CfC 页签新增**心境轨迹**卡片及 `GET /console/cfc/trail`（停止时清空并校验 V/A）；控制台状态实时展示 `replyExpectation`。
- **移除插件内置向量评分**：不再包含 `local-qwen` 向量评分与 Python/Qwen 下载路径，减少体积与安装失败。
- **修复 `opencode-go` 等 provider 报 HTTP 400 `MissingSessionID`**：`privateJson()`、`previewInput()`、`observeOutput()`、`reflect()` 优先透传真实 `homeSessionId`，缺失时兜底 `'dsh-world-cfc'`，消除 `CfC 心境时钟异常（event）` 与零脉冲拖低心境。
- **稳定性与缓存修复**：
  - 临时提醒改为**只往后追加**，不再用 `surfaceOp: 'replace'` 修改历史中段打穿前缀 KV 缓存（`#196`）；
  - 同 step 重试时复用已产出的 CfC 预览感受（`#195`）；
  - 开启前置感受后，`tool-calls` 保留 `finish.replayState`，工具参数错误可由 DSH 正常重试；
  - 独处思考支持多轮查阅，并保留新念头的分享意愿。

### 记忆与统一渠道出站协议

- **近期记忆块按单条计（默认 100 条）**：不再将多步工具输出整轮打包成一条（`#200`），默认原文条数调至 100 条。
- **统一渠道出站协议 `dsh-world-channel-outgoing`**：在 `packages/core/src/channelDelivery.ts` 新增共用纯函数 `channelOutgoingMessage()` 与 `channelDeliveryPatch()`，接入 `qq_send` 与 `wechat_send`；归档、重放与近期记忆块统一通过 `deliveryOf(record)` 读取状态，零迁移兼容旧 `dsh-world-wechat-outgoing` / `wechatDelivery`。
- **`memory_find` 零命中区分原因**：明确提示是早于库里最早一条记录、该时间窗无记录，还是有记录但字面未匹配。

### 微信与 QQ

- **适配 Windows 微信 `4.2.1.57` 与 `4.2.2.8` 原生发送**。
- **修复 Windows 微信适配器卡死与静默停摆**：
  - `native.py` 每次仍校验 `create_time()` 与 `name()`，重型 `open_files()` / `fileUsers()` 账号独占核验按 300s TTL 缓存，仅在首次绑定、过期、`probe()` 或异常恢复时强制重验；
  - `adapter.py` 新增独立守护线程 `LoopWatchdog`（300s），兜底主循环、`poll`、`report`、`askWhileSending`、`speakerName` 等静默停摆场景，超时导出全线程堆栈并退出交由 supervisor 拉起。
- **微信纯图片/表情包插话**：在家会话中不再阻塞等 `agent.whenIdle()`，改为与文本一样通过 `agent.steer` 进入当前轮次下一步。
- **QQ**：控制台 QQ 页开放回复超时配置（`#191`）；出队持久化失败暂不重发并记录告警（`#205`）；超长纯文本与带标记段均按单条上限拆分（`#206`）。

### 控制台、生活线、相册、信箱与兼容

- **外观页与批量相册**：控制台新增「外观」页统一控制小屋记忆入口开关（`#191`）；`keep_photo` / `forget_photo` 支持批量存删（`#197`）。
- **电脑控制权限边界**：放行本机普通非家会话使用 DSH 官方电脑控制，继续拦截外部渠道会话（`#204`）。
- **信箱与闹钟**：优化出厂 `inboxIgnore` 默认过滤（`dsh-*`、shell 系等）、10 分钟同窗口重闪去抖及多条汇总头部；明确生活线闹钟作用域（不涵盖宿主定时任务）。
- **宿主与工具链兼容**：兼容并升级测试宿主至 `DSH 0.3.0-rc.5`；兼容 pnpm 11 卸载（`--config.ignore-scripts=true`）与无码字节超限报错文案。
- **文档与约定**：精简重写 `CLAUDE.md` 并同步根目录 `AGENTS.md`，补充渠道出站协议与微信适配器防卡死约定；`README.md` 标题调整为「0.9系列核心更新」。

[对比 v0.9.2 与本版改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.2...v0.9.3)

## 0.9.2 — VA-CfC v4.1、回复前感受与内置听歌环境安装

这次更新改变了她在私聊里感受一条消息的顺序。她先读你刚刚说的话，带着读完后的感受回复。等她说完，世界才根据这段完整的交流更新心境。独处时，VA-CfC 继续随时间推演她想不想思考、有没有话想说。

完整版 `dsh-world@0.9.2` 依赖同版本的 `dsh-world-core@0.9.2`。两者都包含心境更新，内置听歌属于完整版。

### 升级前请看

1. **没有开启 VA-CfC 的用户**可以照常升级。控制台默认显示 VA-CfC 页，功能仍需主动开启。已有世界、人设、日记和聊天归档沿用原目录。同一世界只启用完整版或独立内核中的一个。
2. **已经使用 v4.0.0 的用户**请到「World 控制台 → VA-CfC」，按页面提示选择「下载权重」或「安装环境」。无需先卸载，也无需删除旧权重。默认模式只下载外部 v4.1.0 引擎权重和夜训回放数据（附预印本论文 [Zenodo DOI: 10.5281/zenodo.25276087](https://doi.org/10.5281/zenodo.25276087)），合计约 463 KiB，安装器会校验 SHA-256。
3. **核对提供商和模型**。私有感受请求会将当前对话和必要的近期上下文发给已确认的家会话模型。旧版的通用勾选不会自动授权新组合。遇到未确认的组合，请在控制台阅读隐私告知后重新确认。
4. **留意心境迁移**。跨版本更新会根据最近的心境重建引擎隐状态，停用旧版夜训偏置。只在同一版引擎上切换评分方式，会保留隐状态。权重由同一配置目录下的世界共享，心境、阈值和内心 OS 各自保存。
5. **先了解新增请求和本地记录**。开启后，默认在回复前多一次私有感受请求，并按世界保存内心 OS 明文。若希望沿用回复后观察，可设 `cfc.llm.preview` 为 `false`。若不希望继续留样，可设 `cfc.diagnosticLog` 为 `false`。

### 私聊里有什么变化

过去每轮都附上一段第一人称的「此刻心境」。在一次找猫的合成对话中，明明是她自己“坐不住”，她却反问伙伴“你坐不住是还在惦记那只猫吗？”新版先让模型读来信，减少她把自己的感受归到对方身上的机会。

- **收到来信时**，家会话先私下读一遍来信和近期对话。大模型评估这条消息带来的感受，本地 CfC 在状态副本上试算。正式回复只在第一步额外获得试算后的效价、唤醒度和最多 12 字的来信原文。普通私聊不再逐轮加入心境旁白，未读念头仍可带入。闹钟和日程唤醒保留心境提示。
- **生成回复时**，仍可使用原有工具。前置感受每轮最多执行一次，后续工具步骤不重复请求。前置请求超时或格式校验失败时跳过这次试算，聊天继续。试算不会提前改写长期心境。
- **回复完成后**，后台合并本轮来信、工具执行期间补充的话和最终可见回复，记录一次正式情绪变化。回复后观察仍会判断她是否在等回答（`expectsReply`）。“忙完告诉我一声”和“你先忙，不用回了”可以有相近的心情，却留下不同的等待状态。

**费用和等待时间**。开启 VA-CfC 后，一次普通伙伴私聊通常会在正常回复之外产生两次私有请求，回复前、后各一次。与原来的回复后观察相比，多出来的前置请求会延长首字等待，最多等待 10 秒。自主思考、主动表达以及正常工具调用可能另有费用。

| 想要的效果 | 配置或操作 |
| --- | --- |
| 让家会话模型直接评分 | 默认使用 `llm-inline`，按七档评估效价和唤醒度。无需安装 Python、PyTorch、Qwen 或 SemanticVAHead |
| 继续用本地向量评分 | 将 `cfc.scorer.type` 设为 `local-qwen`，在控制台安装环境。未指定评分方式且已配置 `cfc.embedding.modelPath` 时沿用本地评分。生成内心 OS 仍需家会话模型 |
| 只保留回复后观察 | 将 `cfc.llm.preview` 设为 `false`，省去回复前的私有请求 |
| 停止追加内心 OS 明文 | 将 `cfc.diagnosticLog` 设为 `false`，已有记录保留 |
| 暂停并隐藏整个模块 | 将 `cfc.experimental` 设为 `false`，保留心境存档 |

### 独处时，什么时候会想起你

平静也可以产生思考欲。独处时，CfC 根据经过的时间、之前的经历和当前等待状态演化。思考欲达到阈值后，她可以只读查阅获准的伙伴私聊、日记和认识页，形成新的念头。思考结果会影响接下来的表达欲。即使有了想分享的事，她也可以选择沉默。

- 运行时直接使用 CfC 输出的思考欲和表达欲。移除按未回应条数逐次扣分、达到次数上限强制沉默和成功思考后的固定冷却。旧策略选项失效，下一次正常保存时清理对应的历史计数。
- 等待状态仍会影响引擎。主动消息确认送达后，实际经历会反馈给 CfC。睡眠、忙碌、权限、投递去重和失败重试保护继续生效。
- QQ 会保留近期投递凭证，重启后可核对送达情况。结果不明的投递会单独隔离，控制台可查看并归档。压缩聊天记录时会移除临时的心境和触发提示，保留真正发出的话。

### 内心 OS 存在哪里

开启 VA-CfC 后，默认将她明确写下的简短感受按世界追加到 `<DSH_HOME>/worlds/<worldId>/cfc/inner-voice.jsonl`。这是**本机明文文件**，可能包含私密内容，随使用持续增长。备份或分享世界目录前请检查该文件。关闭留样只影响之后的记录。

每条样本保留阶段、毫秒时间、评分方式、权重标识和可用的消息引用。可以按世界、轮次和消息 ID 回到归档核对原文，同时收到的多条消息也能分别定位。文件不另存整段聊天或工具输出。内心 OS 原文不进入聊天记录、公开快照或 `state.json`，留样文件不会自动上传或用于训练。世界仍保留最近三条独立生成的感受摘要供后续思考。

### 内置听歌缺少依赖时，可以在控制台处理

完整版开启内置听歌后，如果「概览 → 健康」提示缺少音频环境，可点击「安装听歌环境」。普通开启和重新检查均在本地进行。只有点击「同意联网并安装」后，才会在当前世界的 `senses/listen-env/` 准备 uv、Python 3.11、音频依赖和 FFmpeg。

安装完成后自动复检，检查通过才开放听歌工具。关闭听歌可取消安装，已下载文件会保留，失败后可以重试。原先配置的环境优先使用。此操作不会下载转词模型或 Demucs，独立 `dsh-listen` 适配器的离线设置保持不变。

### 本次验证与局限

- [私聊三组对照](https://github.com/chenkezhen480/dsh-world/blob/2cab50cb1ff85bb780c70d6da6704bae46efd77b/docs/test/心情模块测试/2026-12-19-cfc-chat-abc/README.md)包含 36 条合成回复和两次换序盲评。先读来信组的自然感均分为 4.17/5，逐轮心境提示组为 3.83/5。两组均未被直接标记为“表演”。实验使用当时的本地 Qwen 评分，无法据此判断新版默认评分在所有对话中的表现。
- [24 对静默回放](https://github.com/chenkezhen480/dsh-world/blob/2cab50cb1ff85bb780c70d6da6704bae46efd77b/docs/test/心情模块测试/2026-12-19-cfc-quiet/README.md)从相同的中性情绪脉冲开始。自然收尾组在 43 至 47 分钟首次出现思考倾向，等待回答组在 16 至 28 分钟首次出现追问倾向。这些时间仅对应实验输入，实际联系没有固定倒计时。
- [分享意愿分档验证](https://github.com/chenkezhen480/dsh-world/blob/2cab50cb1ff85bb780c70d6da6704bae46efd77b/docs/test/心情模块测试/2026-12-19-cfc-41-inline/README.md)覆盖 1,764 个验证点。调整后，与旧版在默认表达阈值上的判定分歧从 92 个降至 86 个，连续表达欲的平均绝对误差从 0.0467 升至 0.0486。此次取舍优先保持默认阈值下的动作判断。

### 致谢

感谢 [@aosakana09](https://github.com/aosakana09) 贡献内置听歌的确认安装与自动复检（[#179](https://github.com/chenkezhen480/dsh-world/pull/179)）。感谢 [@oldcitynight](https://github.com/oldcitynight) 贡献 VA-CfC 隐私隔离、生命周期和投递修复（[#187](https://github.com/chenkezhen480/dsh-world/pull/187)），以及同会话大模型评分和分阶段推理配置（[#188](https://github.com/chenkezhen480/dsh-world/pull/188)）。

[对比 v0.9.1 与本版功能改动](https://github.com/chenkezhen480/dsh-world/compare/v0.9.1...2cab50cb1ff85bb780c70d6da6704bae46efd77b)

## 0.9.1 — 2026-12-18

本版为 `0.9.0` 紧急修复版，解除开启本地 HTTP 桥（`bridge: true`，手机端 `dsh-an-shore` 与桌宠必需）时无法启用 VA-CfC 私有输出的遗留限制，完整包含下方 `0.9.0` 的全部能力：

- **修复 `bridge: true` 与 VA-CfC 互斥限制**：移除 VA-CfC 控制器里早期 v2 遗留的 `!bridge` 拦截，开启本地 HTTP 桥连接手机端或桌宠时可直接开启并正常运行 VA-CfC（同步更新 `README.md` 中的「World 控制台」左侧边栏入口说明）。

[查看从 v0.9.0 到 v0.9.1 的完整变更](https://github.com/chenkezhen480/dsh-world/compare/v0.9.0...v0.9.1)

## 0.9.0 — 2026-12-18

本版是里程碑大版本：引入连续时间心境引擎 **VA-CfC v4**，完成单仓双包架构拆分并推出独立极简内核 **`dsh-world-core`**，升级跨会话记忆同步与自动联想精度，强化「我的电脑」多平台控制与官方 CUA 协同、阳台独立化、QQ 引用回复、独立听歌适配器，将手机端独立至 **`dsh-an-shore`** 并在控制台新增手机端入口与小屋一键卸载，同时全面适配 DSH `0.3.0-rc.3` / `0.3.0-rc.4`。

### 升级前请看

- **单仓双包结构**：从 `0.9.0` 起，核心能力独立打包为 `dsh-world-core@0.9.0`，完整版 `dsh-world@0.9.0` 将其作为运行时依赖。从 npm 安装或使用更新脚本升级 `dsh-world` 会自动拉取 `dsh-world-core`；**老用户的所有世界目录（`~/.dsh/worlds/<worldId>`）、归档、日记、人设与开关均零迁移无缝沿用**。请勿对同一个 `worldId` 同时启用 `dsh-world-core` 与 `dsh-world`。
- **VA-CfC 默认关闭、权重外部化**：`dsh-world` / `dsh-world-core` 包内不包含 VA-CfC 权重 JSON 与回放数据，权重与回放数据通过独立外部来源按需拉取（附预印本论文 [Zenodo DOI: 10.5281/zenodo.25276087](https://doi.org/10.5281/zenodo.25276087)）。开启前需在控制台「VA-CfC」页一键安装共享本地环境（约 2 GB 磁盘，默认 CPU 版 PyTorch 零显存占用），并勾选私有独白隐私告知。随时可点击「卸载服务」彻底清理共享环境并保留各世界 `cfc/state.json` 心境存档。
- **手机端独立为外部插件**：局域网手机端（岸 · 潮生）已从主仓库移除并独立开源为 [dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)，控制台顶部新增「手机端」标签提供配置示例与仓库入口。
- **DSH 0.3 兼容**：新增兼容标记 `0.3.0-rc.3`、`0.3.0-rc.4`，保持兼容既有 `0.2.1-rc.2+` / `0.2.2` / `0.3.0-rc.1+`。

### VA-CfC v4 连续时间心境引擎

- **闭式连续时间状态机（5,444 参数）**：随真实时间流逝 $\Delta t$ 连续推演 24 维隐状态、二维心境坐标（Valence 效价 / Arousal 唤醒度）以及**统一表达欲**与**自主思考欲**两个原生动作头，运行在 Node.js 进程内（`< 2 MB` 内存）。
- **统一最终输出内心 OS 与隐私隔离**：私聊最终输出与闹钟/日程唤醒完成后异步补写 1 段私有 `innerVoice`，经本地 `Qwen3-Embedding-0.6B` + `SemanticVAHead` 换算情绪脉冲回写 CfC；内心 OS 原文绝不写入聊天日志、公开快照或 `state.json`（仅以 `0600` 权限保存在本地 `cfc/inner-voice.jsonl`）。角色 JSON 提示词进一步加固，禁止编造工具输出并兼容单层 Markdown 代码块包裹。
- **首步温和注入与无线索自主思考**：私聊与闹钟/日程第一步温和注入 `【此刻心境】` 与待消费的 `【最近的念头】`；静默期思考欲越过阈值时触发只读自主思考，自动带入 `【近期日记目录】` 与 `【认识目录】`，可检索伙伴私聊、日记与认识页（严格拦截群聊与陌生人记录）。
- **统一表达欲、沉默否决与夜间微调**：追问与分享合并为单一表达欲输出，触发主动找你说话时保留沉默否决权；睡眠空闲窗口支持基于真实送达回执的隔离 Worker 偏置微调与一键回滚。
- **独立「VA-CfC」控制台页与一键装卸**：
  - 概览「健康」栏实时展示 VA-CfC 心境文字与 V/A/思考/表达数值；独立「VA-CfC」页集中管理总开关、隐私告知、共享环境安装/重检/卸载与可调阈值（`0.05 – 0.95`，默认 `0.45`）。
  - 共享环境统一安装在 `~/.dsh/worlds/.senses/cfc/`（多世界共用一份，原生 zlib 解压 `uv` wheel 无需外部 `unzip`，自动拉取并校验 `VA-CFC@v4.0.0` 权重）；关闭 VA-CfC 或停止世界时立即终止 `qwen-embedding.py` 子进程并释放约 `1.6 – 2.2 GB` 内存；点击「卸载服务」（带内联二次确认）自动停服并释放磁盘空间，保留各世界 `cfc/state.json`。

### 独立极简内核包 `dsh-world-core`

- **单仓双包架构**：抽出 `packages/core`（`dsh-world-core`，打包约 `330 kB`，零 `ws`、零渠道依赖与重资产），独立包含完整记忆架构、世界提示词与分层人设卡 / `我.md`、VA-CfC 引擎、`plan-next` 生活线与相册，以及 7 页极简控制台（概览、人设、世界提示词、记录、档案、相册、VA-CfC）。
- **单向扩展边界**：主包 `dsh-world` 通过 `createWorldCore` 扩展钩子与单源构建脚本挂载全部外部渠道、小屋、听歌与记忆星图，并新增单向边界守卫测试与双包独立打包冒烟校验。
- **独立包身份参数化**：独立使用 `dsh-world-core` 时，压缩引擎替换（`dsh-world-core/compaction`）、控制台「＋ 新增世界」配置写入与 npm 更新检查均自动绑定 `dsh-world-core` 自身包名，避免误写或误查 `dsh-world`。

### 长期记忆、自动联想与跨会话同步

- **跨会话近期记忆增量同步**：同一世界内私聊家会话与群聊/其他工作区会话并存时，首步自动比对近期归档增量，以只追加（append-only）的 `【别处的自己】` 增量块注入，在不破坏前置上下文缓存前缀的前提下防止不同会话间记忆割裂；同时保留 `【别处的动静】` 及时告知外部未读群聊与小屋事件。
- **认知 Wiki 精确行号检索**：`memory_find` 搜索认识页支持跨整篇多小节扫描并返回精确 `1-based` 行号（最多 5 行），仅标题/路径命中时回退返回首条非空内容行，不再返回空匹配。
- **自动联想精度与防误触发**：[#170](https://github.com/chenkezhen480/dsh-world/issues/170)
  - 50 字摘录窗口改为围绕命中词居中裁剪，避免命中词位于正文后半段时被裁掉。
  - 命中自定义专名触发词时直接提取规范触发词检索（不再拿整句中文问句死磕字面匹配），并过滤刚添加触发词的工具回执占坑。
  - 自动联想改为按世界独立开关并迁入「会话预设」卡片，支持分页查看全部联想关键词。
- **`memory_find` 参数说明补全**：补全 `kinds`、`from`、`to`、`order` 的工具描述与带时区 ISO 示例，并宽容将 `kinds: ['chat']` 归一化为 `'conversation'`，显著降低模型传错参数的概率。
- **压缩归并先序摘要**：自动/手动压缩时以独立步骤归并先前的压缩检查点摘要，避免历史摘要丢失或重复叠加。[#139](https://github.com/chenkezhen480/dsh-world/issues/139)
- **人设补充段标题修复**：保存人设「补充」字段时自动补齐 `# 补充` 标题，避免与前段混拼。[#171](https://github.com/chenkezhen480/dsh-world/issues/171)

### 外部渠道与感官扩展

- **我的电脑（CUA）与浏览器解耦**：
  - 「我的浏览器」与「我用电脑」可独立开关；检测到 DSH 开启官方「电脑使用」（Windows/macOS）时自动协同增强并保持人设/家会话隔离，未开启时无缝回退内置控制；本地 CUA 指引整合进完整世界提示词。
  - Linux 桌面新增 KDE Plasma 6 + Wayland 轻量静态 Go 助手（`amd64` / `arm64`）。
- **阳台独立为本地桥模块**：将阳台从 `qq-native` 中解耦到独立 `ecosystem/bridge/` 模块，独立持有配置、控制台卡片与停止状态发布。
- **QQ 原生通道增强**：
  - 支持回复内联 `[[quote]]` 标签引用入站原消息（仅引用已确认的真实消息）。
  - 新增 `ownerAlwaysReply`（群里显式配置的 `ownerQQ` 说话不用 @ 也必接，默认关）与 `splitSentences`（回复按句末标点拆成多条短消息发送、屏蔽代码块/URL/小数点、短句合并且上限 12 条，默认关）两个控制台可选热开关。[#174](https://github.com/chenkezhen480/dsh-world/pull/174)
  - 图片下载白名单补充 `qpic.cn` 并自动将 `http:` 升级为 `https:`（拒绝仿冒域名与非默认端口），失败时记录脱敏诊断日志（不泄露 `rkey` 凭证）。[#176](https://github.com/chenkezhen480/dsh-world/pull/176) · [#173](https://github.com/chenkezhen480/dsh-world/issues/173)
  - 修复 SnowLuma 群聊历史分页参数兼容问题。[#168](https://github.com/chenkezhen480/dsh-world/issues/168)
- **听歌支持可选独立适配器**：保留内置 `listen_song` 路径，并新增可显式选择的世界作用域 `dsh-listen/world` 外部适配器（支持 `offline`、`model`、`assets` 配置与 DSH 0.3 公开工具查询兼容）。[#172](https://github.com/chenkezhen480/dsh-world/pull/172)
- **手机端独立化（`dsh-an-shore`）**：移除主包内局域网手机端代码，改为独立开源插件 [dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)，并在控制台顶部新增「手机端」标签页展示仓库链接与一键复制配置示例。[#169](https://github.com/chenkezhen480/dsh-world/pull/169)
- **清理冗余权限开关**：移除外部渠道卡片中重复的模块权限开关。

### 世界控制台、小屋与文档更新

- **「World 控制台」迁入左侧边栏**：控制台正式更名为 **「World 控制台」**，在 DSH 0.3+ 移出设置页并作为独立主面板入口挂载到左侧边栏（与「插件」平级，带地球图标与宽屏滚动布局）；在旧版 DSH 0.2.x 上自动回退至设置页，不影响兼容。
- **小屋一键卸载**：在控制台「小屋」页新增 **「卸载小屋」** 按钮（带内联二次确认），安全关闭「我住进小屋」并通过 profile 包管理器移除 `dsh-world-room`（支持失败自动回滚与无重启立即生效），不影响世界记忆与人设。
- **暂停世界自动隐藏顶部入口**：当前选中的世界处于暂停状态且未切至运行中世界时，自动隐藏 DSH 顶部「小屋」「记忆」快捷按钮，切回运行中世界后恢复显示。
- **今日安排折叠入「家」卡片**：将原独立「今日生活安排」卡片折叠收纳至概览「家」卡片内的「今日安排」栏，界面更紧凑清晰。
- **新版文档与仓库图标**：全面重写 [README.md](README.md)（拆分 0.9.0 核心更新、内核能力与记忆运作图、外部渠道一览、手机端独立指引与世界记忆星图折叠展示）并更换全新仓库图标。

### DSH 0.3 兼容性与稳定性修复

- **兼容 DSH `0.3.0-rc.3` 与 `0.3.0-rc.4`**：更新兼容清单、放宽 `0.3.x` RC 版本范围，修复 `0.3.x` 下 CUA `ptc-mode` 类型检查以及系统提示词异常反复重建的问题，测试宿主升级至 `0.3.0-rc.4`。[#168](https://github.com/chenkezhen480/dsh-world/issues/168)
- **项目协作规范**：在 [CLAUDE.md](CLAUDE.md) 明确外部渠道元数据与消息正文边界及单仓双包架构约束。

感谢 [oldcitynight](https://github.com/oldcitynight) 贡献官方 CUA 协同、浏览器解耦与 KDE+Wayland 桌面助手，感谢 [Wz0xx](https://github.com/Wz0xx) 贡献阳台模块解耦与 QQ `[[quote]]` 引用回复，感谢 [aosakana09](https://github.com/aosakana09) 贡献可选外部听歌适配器与 DSH 0.3 工具查询兼容，感谢 [lin12318nnn](https://github.com/lin12318nnn) 维护独立手机端 [dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore) 与 CI 外部权重集成。

[查看从 v0.8.11 到 v0.9.0 的完整变更](https://github.com/chenkezhen480/dsh-world/compare/v0.8.11...v0.9.0)

## 0.8.11 — 2026-12-14

本版适配 DSH `0.3.0-rc.2`，新增由她自主安排的每日生活节点 `plan_day`，移除屋里静默 30 分钟自动唤醒机制，修复 DSH `0.2.2` 模块导出兼容问题，并统一完善各工具的参数校验与纠错提示。

### 生活线与每日安排

- **每日自主安排（`plan_day`）**。起床后到晚间回顾前，她可以用 `plan_day` 为当天一次性定好几个想做的事和唤醒时间；早晚时间仍由配置决定，不想排时也可以传空列表留白，跨自然日后自动失效。清晨唤醒时若当天还没规划，会附带一条「晨间安排」提醒。控制台同步新增「今日生活安排」卡片和节点状态展示。[#151](https://github.com/chenkezhen480/dsh-world/pull/151)
- **临时闹钟优先覆盖，不改原安排**。随时可以用 `plan_next` 插入临时闹钟；如果刚好和当天的某条自主安排在同一分钟，只按临时闹钟的念头醒一次。取消临时闹钟后，当天原节点和后续安排照常保留并生效。前端、调度、`check_alarm` 与提醒注入共用同一套实时状态判断，提前晚间回顾后不再唤醒的节点也会同步标注。
- **移除屋里静默自动唤醒**。取消「聊完天后 30 分钟自动唤醒一次」的机制，今后中间节奏完全由她自主规划；历史唤醒记录照常保留。升级启动时会自动清理老版本 `life.json` 中遗留的未触发静默闹钟或未投递记录，不再重试。
- **唤醒一致化与夜间作息**。自主节点醒来后若未留后续计划，同样会在回合结束前收到一次询问提示，并与临时闹钟一致支持安静唤醒判定与记忆闪回；伙伴未回消息的夜间提示改为跟随配置的起床和回顾时间判断（回顾早于 `12:00` 时兜底到 `23:30`），不再受旧 `23:30` 硬编码限制。

### DSH 兼容与稳定性修复

- **兼容 DSH `0.3.0-rc.2`**。更新 `engines.dsh`、兼容清单、对等依赖声明（含 `dsh-session-store`）及 CI 验证矩阵，适配该版本将桌面操作 bundle 移入内置插件后的变更。
- **修复 DSH `0.2.2` 自定义加载器导出失败**。会话记录入口改为显式具名函数导出，并在宿主与 `dsh-session-store` 均不可用时直接报错，避免旧版加载器下解构导入失效或静默失败。[#146](https://github.com/chenkezhen480/dsh-world/pull/146)

### 工具参数校验与错误提示优化

- **`plan_next` 兼容空占位参数**。当同时传入有效 `after_minutes` 与空白 `at`，或有效 `at` 与 `after_minutes: 0` 时自动忽略占位字段；单独传 `after_minutes: 0`、负数、不足 1 分钟、非法 ISO 时间或同时给两个有效时间时仍严格拒绝，并返回可修正的提示。
- **统一强化边界检查与提示**。桌面/网页操作（`page_open` / `page_read` / `page_click` / `page_wait` / `desktop`）、QQ（`qq_chats` / `qq_history` / `qq_send`）、微信与表情包（`wechat_chats` / `wechat_history` / `wechat_image` / `sticker_search` / `sticker_save` / `sticker_edit`）、相册（`keep_photo` / `list_photos`）、记忆（`memory_find`）和听歌（`listen_scan` / `listen_view`）统一拒绝空路径、空正文、空游标、空标签或越界分页数量，并在报错里直接说明「使用默认值请省略对应字段，不要传空字符串或 0」。[#146](https://github.com/chenkezhen480/dsh-world/pull/146)

### 自定义模板提示

本版更新了默认世界提示词和闹钟模板中关于 `plan_day` / `cancel_alarm` 的说明及「晨间安排」提示。如果之前自定义过世界目录里的 `world-prompt.md` 或 `alarm.md`，建议对照安装包内的 `templates/world-prompt.md` 与 `templates/alarm.md` 按需同步。

[查看从 v0.8.10 到 v0.8.11 的完整变更](https://github.com/chenkezhen480/dsh-world/compare/v0.8.10...v0.8.11)

## 0.8.10 — 2026-12-13

本版支持 DSH `0.3.0-rc.1`，将系统提示词中的「我」放到世界提示词前面，新增首步自动联想和本地听歌分析，并修复按钮遮挡、归档、笔记及可选依赖安装的问题。

### DSH 0.3 兼容与升级

- **插件、路由与标准模式压缩**。适配 DSH 0.3 的插件、工具、会话、连接鉴权与路由规则，修复新版本下记忆查询/星图报错及 `bridge`/微信外部口令入口被拦截的问题。升级后会为已复制的标准预设备份配置，再迁移改名的挂载项，保留原先选择的压缩方式。如果启动时提示已迁移预设，重启 DSH 后再打开受影响的会话。继续兼容原有 DSH 0.2 版本。
- **会话与提醒**。离开世界后，下一次模型请求会清除旧世界的提示和工具。时间提醒按世界时区显示。闹钟消息已被领取、却在首步启动前被宿主退回时，会重新安排投递。
- **更新器进程检查**。更新独立数据目录时，会根据可识别的目录归属筛选 DSH、微信适配器和世界的独立浏览器进程，避免其他目录里的实例误拦截升级。

### 提示词、自动联想与听歌

- **系统提示词顺序**。新会话、压缩后、冷会话重读或应用设置后，系统提示词按「我」自述、世界提示词、基础人设的顺序拼接（把「我」放到世界提示词前面）。已有会话在下次压缩、冷会话重读或应用设置后切换。
- **自动联想**。新一轮首步的用户消息命中「上次」「还记得」等线索时，用原句在现有记忆里查一次，附上最多 3 条各 50 字的摘录和剩余条数。她可以用 `memory_trigger_add` 补充自己世界里的人名、地点或约定。整个过程在本地检索，无额外模型调用。[#142](https://github.com/chenkezhen480/dsh-world/pull/142)
- **听歌**。在世界控制台「概览 → 健康」开启后，可按需打开 `listen_song`，测量本地音频的节奏、音高分布和频谱，也可以选片段生成分析报告。默认关闭，启用需要 Python、FFmpeg 和分析依赖，分轨需另配 Demucs。分析脚本来自 [aosakana09 的听歌插件提案](https://github.com/chenkezhen480/dsh-world/pull/130)。[#141](https://github.com/chenkezhen480/dsh-world/pull/141)

### 界面与修复

- **返回标准模式**。星图按钮移到左侧「观看层级」下方，占用原「基础 HTML」一行。小屋按钮独立放在左侧「XX 的小屋」信息框下方。两个入口都避开窗口右上角的关闭区域。[#131](https://github.com/chenkezhen480/dsh-world/issues/131) · [#136](https://github.com/chenkezhen480/dsh-world/issues/136)
- **归档和笔记**。纯空白消息跳过归档，旧的空白记录也不再挤占近期记忆和检索名额。`note_add` 每次接收一条不超过 200 字的文字，减少模型生成非法工具参数的情况。[#133](https://github.com/chenkezhen480/dsh-world/issues/133) · [#134](https://github.com/chenkezhen480/dsh-world/issues/134) · [#140](https://github.com/chenkezhen480/dsh-world/pull/140)
- **宿主加载与依赖安装**。直接从会话流读取完成状态，避免某些宿主缺少辅助函数时插件加载失败。可选依赖安装遇到 pnpm 构建脚本提示时，会核对实际安装、版本和清单记录，避免误回滚已装好的包。[#128](https://github.com/chenkezhen480/dsh-world/issues/128) · [#129](https://github.com/chenkezhen480/dsh-world/issues/129) · [#140](https://github.com/chenkezhen480/dsh-world/pull/140)

感谢 [aosakana09](https://github.com/aosakana09) 提供音频分析脚本，感谢 [myh157862](https://github.com/myh157862) 定位宿主流与 pnpm 安装回滚问题，也感谢各位反馈按钮遮挡、空白归档与笔记参数问题的朋友。

[查看从 v0.8.9 到 v0.8.10 的完整变更](https://github.com/chenkezhen480/dsh-world/compare/v0.8.9...v0.8.10)

## 0.8.9 — 2026-12-11

从 0.8.8 升级后，可以直接在 DSH 里进小屋、看真实记忆星图。这个版本也重写了闹钟、日记和笔记提示，加入日记感受索引，并改善 QQ、微信收发和更新回滚。

### 小屋、记忆星图和控制台

- DSH「标准模式」旁新增圆角的「小屋」「记忆」入口。小屋全屏打开，带简洁控制和聊天框，3D 小屋仍由独立的 `dsh-world-room` 按需安装。两个页面的聊天框都发到所选世界的「家」，不会发到当前标准会话；星图聊天框在左下角。
- 星图只读展示所选世界的真实近期归档、日记、认识页和笔记，可点开摘录、回看原文。默认自带从原片第 2 秒开始静音循环的视频，可关闭动效。星图数据和归档读取使用 DSH 登录校验，旧宿主只允许本机直连。
- 档案可按用户或助手筛原话，查看完整同一轮或关联记录后能返回原筛选。控制台活动记录每页 10 条。[#115](https://github.com/chenkezhen480/dsh-world/issues/115)

### 记忆、日记和提示词

- 近期记忆拆成「近期聊天」「认识与近期日记目录」「笔记」三条；按消息裁剪的桥接可先丢掉聊天，不必连带裁掉目录和笔记。普通会话仍复用原来的上下文，归档和条数设置不变。[#121](https://github.com/chenkezhen480/dsh-world/issues/121)
- `memory_find` 每次固定返回最多 8 条，保留剩余数和游标。提到往事、人物、约定或要断言「从没」之前，先找依据。近期日记目录会显示小标题；没小标题时取首行正文的前 18 字。过去的日记可以补写。
- 日记可以在末尾自愿留一条「感受｜起因」。`memory_find` 可选传 `feeling`，感受命中能在分页前单独入选和加分，普通原话检索不变。不自动判定情绪，不要求每篇都标。
- 系统提示词顺序改为「世界提示词 → 我的自述 → 基础人设」。笔记明确写给自己看，有感受和想法就留一两句；日记不复述聊天流水，也不用凹标题、写总结或检讨。「我」和认识目录只限制整篇长度，保留自由分节；认识目录默认最多读入 3000 字，可调整，也更鼓励保留外号、地点、物件等能勾起回忆的线索。
- 移除模板融合和缺项对照，保留编辑、保存、恢复默认和旧条件块渲染。微信、QQ 等工具按模块按需打开，打开后保留到下次成功压缩；工具说明统一用英文，工具调用里原有的中文取值不变。

### 闹钟、回顾和自动压缩

- 首步提供时间、回看提醒和实时闹钟状态，同一轮有工具调用也不重复塞入。闹钟按她自己的节奏定，一两分钟后回来也可以，程序下限仍是 1 分钟。白天在家说完最后一句且只剩次日兜底钟时，约 30 分钟后安静唤醒一次；安静的日常唤醒也偶尔会想起一句旧日记或旧聊天。
- 家里、微信和 QQ 统一用等待时长分档；短时间内不再反复提示，深夜或等久了只说当前情况。家里的主动发言也计入等待判断。只有伙伴本人的私聊或家里的话更新「最后联系」，群聊或 @ 不再触发；升级会清理旧状态里误记的群聊数据，之后用可确认的私聊归档补齐，改绑时重新读取。[#116](https://github.com/chenkezhen480/dsh-world/issues/116)
- 每晚回顾直接带当天的对话摘录，去掉工具调用、闹钟提醒、回执和回顾独白，已在眼前的对话不重复放；群聊只带有关片段，超长时优先留伙伴私聊。没聊天也没工具活动的日子走「清静回顾」，不做自述留底、认识缺页检查或回后压缩；没被伙伴插话打断的回顾独白不进归档。
- 夜间自动压缩只针对本次回顾的家会话。没引擎、世界已停、家会话或引擎换了，就不再发起；手动压缩和真实引擎错误仍照常报告。[#91](https://github.com/chenkezhen480/dsh-world/issues/91)

### QQ、微信和信箱

- **QQ**：群文件通知和普通附件合并取回，不重复下载、不重复开轮；首次没取成，后到的有效文件信息可以补齐再试。保留私聊文件和群文件各自需要的标识，同名但不同编号的文件各认各的。本地图片和语音可用内联方式发出，兼容中文或带空格的路径；长纯文本按原文拆条，发送结果逐条核对，媒体发送做间隔控制，接口确认不写成对方已收到。自动推送只发正常结束的最终正文，独处闹钟轮不会推给 QQ 主人。[#110](https://github.com/chenkezhen480/dsh-world/issues/110) · [#120](https://github.com/chenkezhen480/dsh-world/issues/120) · [#123](https://github.com/chenkezhen480/dsh-world/issues/123)
- **微信**：入站写进 DSH 收件箱就确认，重启后按原批次恢复，待核对的出站不再挡住入站。发送和回执分开处理：超时只在有足够证据时补确认，按发送时准备好的媒体核对，结果不明不会盲目重发或让适配器退出。终态回执和待核对标记一起保存，重启后先核对再补报。[#117](https://github.com/chenkezhen480/dsh-world/issues/117)
- **信箱**独立开关，支持黑名单和白名单，不随桌面操作或浏览器工具一起开关。

### 安装、升级和兼容性

- 更新脚本可直接从官方 npm 下载已发布版本并校验，支持指定版本或用本地 `.tgz`。升级前正常退出 DSH，并关掉她单独开的浏览器窗口。脚本保留 profile、世界和会话，跳过可重建的浏览器缓存，不跳过登录态；Windows 目录链接和依赖布局会检查，失败可恢复旧 profile，只清理不再被当前安装或回滚快照使用的旧备份。[安装与更新说明](https://github.com/chenkezhen480/dsh-world/blob/v0.8.9/INSTALL.md#已有-world用编译包更新)
- 自定义的 `world-prompt.md` 和 `alarm.md` 不会被覆盖。要用新版自带世界提示词，可以在控制台恢复默认，再到家会话应用已保存设置；自定义闹钟段落请按需合并。已有世界、归档、笔记、日记和「我」不用迁移。
- 新增兼容标记：DSH `0.2.2-rc.3`、`0.2.2-rc.5`。安装仍需要 Node.js ≥ 22.16，升级请使用 DSH 自带的 pnpm。

感谢 [jiaxusummer](https://github.com/jiaxusummer) 提供记忆星图的基础 HTML，感谢 [Wz0xx](https://github.com/Wz0xx) 参与 QQ 群文件与出站改进。

[查看从 v0.8.8 到 v0.8.9 的完整变更](https://github.com/chenkezhen480/dsh-world/compare/v0.8.8...v0.8.9)

## 0.8.8 — 2026-12-04

本版本对提示词做了大幅优化，建议直接用新版替换现有的世界提示词。模型自己写下的内容保存在「我」里，替换世界提示词不会改动「我」，可以放心替换。

如果正在用自定义模板，可以在世界控制台的「世界提示词」页点「恢复默认」，再到「家会话」点「仅应用已保存设置」。家会话会在下一轮读到新模板。

### 世界提示词、回顾和提醒

- **世界提示词瘦身**。保留房间、日记、记忆、认识、相册和大事先问。相处时直接接话，记岔了或被打趣也可以顺口带过。把「我」的六段格式和认识页目录规则集中到每晚回顾，写入时检查格式。
- **「我」的读入上限可调**。在控制台「世界提示词」页设置每次最多读多少字，实际上限会写进提示词。每晚回顾结束后，如果整篇超过上限，会再提醒她挑想留的内容自己收短。
- **闹钟可以只留个念头**。想做事或歇会儿都能定，醒来省去工具调用次数和进度汇报。写精确时间准点响。普通相对提醒满 20 分钟才会在定下时前后浮动 8%～15%，做饭等明确计时照原时长走。
- **醒来能接上前面的事**。「我的时间」带上本地时间、上次的念头、群聊近况和小屋动静。关了小屋就省略它的动静。新状态随这次唤醒放在对话末尾，世界提示词和工具说明仍可沿用缓存。
- **话还没聊完，可以过会儿回来看**。按伙伴实际发来消息的时间，合看屋子、岸桥、微信和 QQ，带上最近在哪儿聊、谁说的最后一句、发过几次和回看过几次。收到伙伴本人新话就从头计。连续几次醒来都没新动静时，前几轮独白在上下文里合成一句，归档里的原话照常保留。
- **沿原会话回复**。移除旧的 reach_out，主动联系用屋子或对应的微信、QQ 私聊。发给伙伴本人后，如果没定提醒或还要等 90 分钟以上，发送结果会提醒可以把钟定近一点，由她自己决定。

### 近期记忆、日记和会话归档

- **默认读 50 条笔记和 50 轮原文**。控制台分开填写两项，填 0 可停用其中一项。「恢复默认」回到 50 + 50。已经保存的配比或旧总条数继续生效，直到重新保存或恢复默认。
- **记忆工具更好读**。聊天原话用本地时间和称呼展示。翻页、来源变动或图片暂时读不到时，说明随结果一起给出。记忆来源改动后，过期的翻页位置会提示重新查找。
- **日记按日期分页**。打开记录页才读取日期，默认每页 14 篇，最新在上。翻页期间写了新日记，后面的日期也不会因此错位。[#102](https://github.com/chenkezhen480/dsh-world/issues/102)
- **超长会话也能压缩**。摘要超窗时分段处理，再按时间合起来。全部成功后才换掉原上下文，失败还能接着原来的会话。摘要会分清已办和待办，控制台也会显示实际使用的压缩引擎。[#103](https://github.com/chenkezhen480/dsh-world/issues/103)
- **旧会话迁入后能补读归档**。首次纳入范围的会话会补读原始历史，中断后从上次保存处继续。已有世界暂停期间的边界照常保留。旧聊天文件按需修复，导出遇错时仍能从数据库读历史。
- **应用设置与压缩家会话分开**。控制台和岸桥各有独立入口。「仅应用已保存设置」等家会话空闲后安排下一轮刷新提示词和近期记忆，现有聊天照常保留。模板融合后也走这个刷新流程，同名模板各自留一份备份。

### 微信

- **群聊工具说明更清楚**。在已经接入的群里，先用 wechat_chats 找到要读或要发的群，再带上该群的 chatId。回复来信时用消息开头的 chatId。群没接入、聊天编号不对或图片没读到时，会告诉她实际原因。
- **修复适配器活着却不收发**。群历史读取、出站初始化和单条发送确认各自有五分钟超时检查。卡住时留下日志并自动重启，保留发过多少条以及哪些结果待确认，避免把已发的再发一遍。[#101](https://github.com/chenkezhen480/dsh-world/issues/101)
- **发送任务和回执跟着原世界、原适配器走**。切换适配器或移除聊天时，旧任务按原归属结算。默认工具列表移除 wechat_delivery，发送失败会主动提醒。引用、图片和旧发送记录也按能确认的归属读取。

### QQ 和 OneBot

- **通用 OneBot 启动器和 WebUI**。在 QQ 页保存启动路径和 WebUI 地址，可以启动自己选的客户端并打开网页后台。点击启动会保存所填路径，反馈会区分「已请求启动」、连接已在用和进程退出失败。[#105](https://github.com/chenkezhen480/dsh-world/pull/105)
- **QQ 会话各自接话**。按当前配置识别主人私聊，群聊和阳台各用对应的上下文。引用只展开能确认来自当前会话的原文。停用的旧连接不会继续收发，发起发送和重试时都会重新检查会话权限。[#100](https://github.com/chenkezhen480/dsh-world/pull/100)
- **同一轮防重发，回复正文照常保留**。被 QQ 叫醒时直接写回复，拦住同一轮又用 qq_send 往当前会话发一次。回合结束后可正常主动发消息。清理偶尔混入回复的模型标签，代码块和普通正文照发。再次提醒没接上时，日志会留下原因。[#98](https://github.com/chenkezhen480/dsh-world/pull/98) · [#95](https://github.com/chenkezhen480/dsh-world/pull/95)
- **移除 SnowLuma 专用托管和面板自动登录**。QQ 继续走 OneBot v11。使用 SnowLuma 也可以在通用启动器里填写路径。QQ 状态接口也收起了阳台口令。[#99](https://github.com/chenkezhen480/dsh-world/pull/99)

### 岸桥手机端

- **修复发完就关可能丢消息**。手机发件箱按世界分开保存，重新打开时沿用原发送编号，接回已完成的回复，降低重试造成重复发送的概率。记录继续分批加载。
- **手机口令默认只开放聊天相关操作**。需要从手机修改世界设置或管理隧道时，才单独开启远程管理。日志会遮住手机入口里的口令。[#96](https://github.com/chenkezhen480/dsh-world/pull/96)

岸桥修复随独立的 `dsh-an-shore` 插件交付，本次 `dsh-world` 安装包包含与它配合的世界侧改动。

### 桌面、小屋和安装

- **桌面工具只露出当前可用的模式**。前台和后台分别挂载，关闭桌面权限后收起 desktop 和操作流程工具。急停会同时停下正在执行的操作、录像和待确认的权限请求。
- **桌面操作和回放修复**。改善窗口选取、连按两次 Esc、通知助手重启和浏览器调试重连。操作流程模式或参数已经变了时，不再退回旧版本盲跑。
- **小屋与更新**。读取小屋资源时核对实际位置，增加庭院存档校验。小屋按需安装失败会恢复原来的清单、锁文件和依赖入口。更新使用独立临时目录，保留配置文件格式、世界 ID 和原有文件权限。
- **仓库维护**。记忆实验报告和数据移到 [docs/test](docs/test)，回归测试只扫描正式测试目录，补齐 DSH RC1、RC3 的时间块测试类型兼容。SkillPie 索引的运行接入和安装说明已撤下，本包未包含这项功能。

感谢 **Wz0xx** 提供 OneBot 启动器、WebUI 入口及 QQ 收发修复，感谢 **lin12318nnn** 提供岸桥手机端修复。

## 0.8.7 — 2026-12-01

QQ 改用内置的 OneBot v11 WebSocket 通道。世界控制台会记住上次选中的世界，时间块按世界时区显示。手机端可以独立安装，从同一局域网的手机浏览器与鱼鱼聊天。

### 升级前请看

- **新装或已经接入 QQ 的用户**使用 OneBot v11 正向 WebSocket 地址和口令。插件内置连接实现，启动 QQ 仍要先准备好 OneBot 服务。小屋作为可选依赖单独安装。见 [安装说明](INSTALL.md)。
- **已有世界的用户**可以在新版控制台继续保存原有人设。界面栏名统一为「我是谁」，`persona.md` 沿用兼容的标题，补充里同名的 Markdown 小标题保留在正文。
- **只用 DSH 宿主会话或不接 QQ、微信的用户**可以继续按原来方式使用。手机端采用单独的 `dsh-an-shore` 包，需要显式配置端口和口令，目前先用局域网。见 [手机端说明](src/ecosystem/an/README.md)。

### QQ 和微信

- **原生 OneBot（#78）**内置 WebSocket 连接，支持兼容 OneBot v11 的服务端。发送超时或投递结果未知时停止自动重试。小屋仍可单独安装。
- **主动交互（#83、#87）**增加 `qq_chats`、`qq_history`、`qq_send`、`qq_recall`、`qq_react`、`qq_members` 和 `qq_file`。群历史和本地上下文可以继续翻页，每页只取一条时也能查到上一批记录。
- **接收和转发（#85、#86）**支持合并转发、附件、消息引用和部分事件通知。群目录缓存名字和成员信息，将 `@QQ号` 还原成可读的名字，近期聊天上下文可在重启后恢复。
- **漏接提醒（#53、#66）**在关闭自动回复或静默期间，只对本该交给她却漏接的消息计数。群里普通聊天仍保留上下文，当前会话省略自己的未读提醒。
- **控制台和收发状态（#81、#82、#88）**增加连接与名单的热配置、最近拦截的一键放行和待发送队列恢复。长消息截断时留下提示，合批在开轮前失败时保留上下文。`[[silent]]` 显式结束本轮，纯零宽空白也会被过滤。更换 OneBot 地址前请先退出 DSH。
- 微信离线期间继续尝试连接原账号，补记离线原因、周期性探测进度及重连后的 PID 和版本。文件枚举抛 `AccessDenied` 时用数据库文件持有者核验归属，核验失败则暂停收发并继续等待。重连探测或入站读取连续卡住 5 分钟时，记录调用栈，由 DSH 的适配器守护重启。
- 私聊收到语音、文件、转账等可识别的非文本消息时，向宿主交付类型提示。其他暂不支持的私聊类型记录拒收原因，只有交给宿主的批次才记为完成。

### 控制台和世界上下文

- 世界选择框常驻控制台顶部，关闭设置或重启后恢复上次选择。
- **时间块**将宿主采样统一换算到世界时区，显示 UTC 偏移、时区名、星期和上海或台北的适用节日。宿主没提供采样时，在每轮首步、距上次满 10 分钟、跨整点、跨天、夏令时偏移变化或压缩后补上。晚到的消息另标原发送时间。
- **热重载（#80）**让世界提示词装配和请求校验共享 profile 中的记录，修复热重载后正常请求持续报 `DSH_WORLD_SCOPE_CHANGED` 的问题。过期和跨工作区的请求仍有保护。
- **控制台称呼（#84）**改用第一人称，覆盖控制台、融合状态提示和桌面工具文案。人设的显示名称与文件字段分开，保存旧文件时保留补充正文中的同名标题。
- **手机端（#89）**作为独立插件安装，关闭状态为默认值，配置端口和口令后可以用手机浏览器聊天。标题、菜单和回复通知使用所选世界的鱼鱼名字。先用局域网，公网隧道保持关闭。
- 心情模块的旧实验报告、数据和脚本已归档到仓库，安装包按运行所需文件打包。[查看实验归档](https://github.com/chenkezhen480/dsh-world/tree/dev/docs/test/心情模块测试)

### 贡献者

- 新增贡献者 **Fish-YaoChen** 补上了 QQ 漏接提醒。[#66](https://github.com/chenkezhen480/dsh-world/pull/66)
- 新增贡献者 **lin12318nnn** 提供了手机端通道。[#89](https://github.com/chenkezhen480/dsh-world/pull/89)
- 感谢 **Wz0xx** 提供原生 OneBot 连接和 QQ 相关改动。[#78](https://github.com/chenkezhen480/dsh-world/pull/78) · [#87](https://github.com/chenkezhen480/dsh-world/pull/87)

## 0.8.6 — 2026-12-01

她可以自己记笔记。近期记忆把笔记和聊天原话一起放在眼前，缺了线索时可以用多个词查旧记忆。这版也适配了微信 4.2.1.11，修复了微信消息接收、Windows 桌面操作和更新脚本的问题。

### 升级前请看

- **新用户**从第一条 `note_add` 开始积累笔记，默认的近期记忆块有 100 个位置。她写过的笔记最多占 80 个位置，至少留 20 轮聊天原话。笔记空出来的位置由更早的原话补上。
- **已有世界归档的用户**沿用现有归档和手动设置过的记忆块大小。开着的会话在下次重读近期记忆块时换用新版，笔记随后自然积累。自定义过世界提示词或闹钟模板的，可以在控制台查看缺项和自带的模板原文。
- **已有 DSH 会话、首次启用世界的用户**会按启用时选定的范围补读宿主会话。已启用过的世界暂停后恢复时，会跳过暂停期间的消息。
- **微信 4.2.1.11** 已离线核对 DLL 指纹、签名和原生地址。登录后的 `Probe` 和真实收发仍待验证。

### 记忆与会话

- `note_add` 自带时间戳，将笔记追加到 `room/note.md`。每日回顾也可以补记。超过最近 80 条的笔记移入 SQLite，旧聊天原文仍可查。她在用户轮次的首步和近期笔记段开头都会看到查找提醒。
- `memory_find` 支持最多 5 个字面搜索词。聊天按一句匹配，日记和认识页按小节匹配。命中词多的排在前面，同分按时间排序。每页最多 8 条，显示剩余条数和部分命中缺少的词，并跳过正在进行的一轮。
- 聊天结果给出原话，极长发言可以续读。日记和认识页给出路径、命中行和行号，可以用 `grep` 看附近上下文，或用 `memory_read` 分段读原文。认识页标题也参与匹配。控制台「档案」同步显示这些查询结果。
- 控制台「会话预设」现在可以填写**每轮开头提示**，在每个用户轮次的首步插入一次。默认留空。时间块显示宿主采样的本地时间、星期和「我的时间没有限制，不用着急做什么」，上海和台北时区遇到受支持的节日也会显示名字。
- 改进回顾按世界时区取记录的日期范围，以及微信、QQ 私聊和群聊里对说话人的区分。群会话查到记忆时，她会看到一条提醒，避免把私聊内容带进群里（#71）。

### 微信与 QQ

- 微信在消息交给她时确认接收，图片读不出来时附一条提示。「拍一拍」这类缺少发言人的记录会跳过，群聊历史仍能继续读取（#70）。发送和入站暂缓在健康面板显示具体原因，暂缓按对话记录。
- 微信和 QQ 的聊天上下文按世界时区显示。消息晚到 5 分钟以上会标记，重连时按原发送时间分批（#72、#73）。修复 Windows 上 `reach_out` 把已打开的通知误判为关闭的问题（#72）。
- 处理微信私聊表情包、引用及临近大小上限的请求在发送队列里的兼容问题。

### Windows 桌面与更新

- 桌面工具和保存的操作流程支持 2 到 20 个点的连线滑动。执行操作前核对窗口和截图，跨窗口输入时先激活目标，取消操作时释放鼠标。
- 更新脚本备份及恢复 Windows profile 时，会把复制范围内的目录链接指向对应副本，保留外部链接的目标，并检查可用的依赖链接。终端分段报告进度，详情保存在备份目录的 `update.log`。见 [安装与更新说明](INSTALL.md)。

近期记忆与检索的测试记录和实验产物随源码保留。见 [实验报告](docs/test) 和 [实验数据](docs/test/memory-0.8.6)。

## 0.8.5 — 2026-11-25

本版主要修微信和归档。微信开着的时候在控制台装小屋或 QQ 的 SDK，会把插件装坏一半，重启 DSH 后整个世界都起不来；现在适配器不再在插件包里运行，不会再这样。一批回复里有一条准备不了（以前常见的是表情包转换后超过 1MB），不再让适配器退出、把这个私聊卡住等人核对；表情包也不再限大小。开着的会话改成直接用推送出来的事件写归档，不再每说一句就让宿主把整份会话日志重解一遍（#68）。DSH 排程投到家里的那一轮，她说的话也会推给 QQ 主人（#64）。另外适配了微信 4.2.1.9，更新脚本认得 DSH Next 和用目录链接装的旧版。

### 升级前请看

- **以前因为卡住而没进来的微信私聊**：私聊停在「微信入站处理暂缓……上次消息结果尚未确认」的，升级不会自动放开（插件从不替你判断那条消息她收到没有）。核对后照旧退出 DSH、用 `acknowledge` 处理，再启动；放开后，暂缓期间发来的话会一起交给她。没卡住的不用做什么。
- **大表情包会照常发出去了**：以前转换后超过 1MB 或边长超过 1024 像素的表情包直接报错、整批不发，现在不设限，原文件仍然最多 10MB。超过 1MB 的 GIF 还没在真实微信上发过；要是微信不认，那一条会记成没确认送达，私聊照规矩暂停，等人核对。
- **用 DSH 排程往她家里投任务的，升级后 QQ 上会收到这些轮她说的话**（#64）：和闹钟那一轮一样推给主人，面板上的「她自己时间说的话推不推到你 QQ」和静音照常管用。不想推的排程，要么在建排程时收窄，要么关掉这个开关。没用排程的不受影响。
- **微信 4.2.1.9 只做了离线核对**：腾讯签名、DLL 指纹和 14 个原生地址都核对过，已登录的 `Probe` 和真实收发还没验证。用这一版的，第一次收发留意一下。
- **用 DSH Next 的**：从 0.8.4 点「更新」复制出来的命令，可能找不到 DSH Next 的 Node。这时按 [INSTALL.md](INSTALL.md) 手动跑一次：退出前在 DSH Next 的设置里打开实际 profile 和独立终端，用它提供的 `node`，`--pnpm` 指向它自带的 `pnpm.mjs`。之后的「更新」按钮会直接生成 DSH Next 能用的命令。
- 三批人：新用户开箱就是新的行为，没有要迁移的；老用户的归档表、进度、外置的微信适配器状态和配置都不动；只有宿主会话的用户，补读进归档之后同样用推送出来的事件，补读本身照旧分批。

### 微信

- **适配器不再在插件包里运行**：以前适配器的工作目录在 `node_modules/dsh-world/src/ecosystem/wechat/windows` 里面，Windows 不让改名一个有进程在里面工作的目录。微信开着的时候在控制台装小屋或 QQ 的 SDK，pnpm 要顺带重装 dsh-world，删到一半改名失败（`EPERM`），插件包只剩几个空目录；DSH 当时还靠内存里的代码在跑，下次重启时整个世界都加载不起来。现在适配器在它自己的配置所在目录里运行，脚本和原生桥照旧从原来的位置读。
- **一批回复准备不了，只算这一批没发**：文件不在、格式不支持、超过 10MB 时，整批不发，她看到「整批未发送」，适配器照常运行、接着处理后面的回复。以前这里会让适配器整个退出，她正在回的那条入站消息就一直停在「未确认」，这个私聊从此暂停接收，要人跑 `acknowledge` 才放开。
- **表情包不限大小**：去掉了转换后 1MB 和边长 1024 像素这两条限制；原文件 10MB 上限和解码动画时防内存爆掉的检查还在。
- **适配微信 4.2.1.9**：从腾讯官方安装包离线取出 DLL，核对安装包和 DLL 签名，以 4.2.0.53 为基准比对函数入口、调用接口、账号根引用和上下文虚表；沿用现有原生桥和静态表情发送方式。已登录 `Probe` 和真实收发待验证。

### QQ

- **DSH 排程那一轮也算她自己的一轮**（#64，感谢 @heymydiamond9239-dev）：以前只有她的闹钟、世界线开的那一轮会把她说的话推给主人。DSH 排程（`schedule_create`）投进家里的消息来源是 `schedule`，被漏掉了，她在那一轮写的天气、简报 QQ 上收不到，紧接着她还以为已经发出去了。排程和闹钟一样是到点投进来的，没有人在等她回话，所以现在也推；中途有人说话的轮次照旧不推。

### 归档与记忆

- **开着的会话直接用推送出来的事件归档**（#68，感谢 @oldmadcat 的分析）：她的会话每来一条助手消息、每次轮次开始和结束、每次压缩结束，都要把新内容补进归档。以前每次都通过宿主重新打开会话日志，而宿主每次打开、以及日志变过之后的每次读，都会把整份日志解压、解码、校验、逐条冻结一遍；住了一个月的家，就是她每说一句都把一个月的历史重解一次。现在插件留着她开着的会话刚推送出来、还没进归档的事件，只要它们从归档到的位置一路连到会话末尾就直接用，写进归档就丢掉，不持有会话本身；接不上时（刚启动、恢复的会话、中间漏了）照旧读宿主日志。宿主日志读不出来时，开着的会话说的话照样能进归档；只有必须从日志补的那段（世界开始听之前说的、中间接不上的）进不来，健康里照旧会显示。详见 [注意事项](NOTES.md#归档或记忆出错时她照常说话)。
- **`memory_find` 说清楚它管哪些文件**：它只看日记和认识这两个文件夹里的文件，不进子文件夹；房间里别的文件不在这里。以前工具说明没写，有伙伴试出这个边界后，自己写脚本给整个房间建了全文索引，每写完一页就要重建一次。现在工具说明里写明：房间里别的文件用 `grep` 照字面找，写完就找得到，不用另建索引。她已经建好的脚本和索引插件不动，留不留由她决定。

### 安装与升级

- **更新脚本认得 DSH Next**：`DSH NEXT.exe` 还开着时拒绝开始，和 `DeepSeek Harness.exe` 一样；控制台「更新」按钮在 DSH Next 上用它自带的 Node 模式来跑脚本。
- **用目录链接装的旧版也能升级**：以前通过 Windows junction 或 `link:` 接进来的 dsh-world，脚本会先备份原链接，再把 profile 改成用新版编译包；链接指向的源目录不会被覆盖，失败时原链接随 profile 一起恢复。
- **pnpm 存储目录换了也不卡住**：pnpm 大版本相同、但存储目录变了时也会报 `ERR_PNPM_UNEXPECTED_STORE`，脚本会按锁文件重建依赖后重试一次。

### 内核

- 归档的事件来源在 `sourceArchive.ts` 里有了主人：`observe` 收开着的会话推送的事件，`copyObserved` 能接上时用它，接不上回到原来的读日志；两条路共用同一个按页取记录的函数。
- 更新脚本的「pnpm link」测试在 Windows 上按 pnpm 真实的做法建 junction，没有符号链接权限的电脑也能跑。
- 全量测试 879，876 通过、3 跳过、0 失败；适配器 Python 测试 137 项通过。

## 0.8.4 — 2026-11-24

本版她住进小屋：小屋另装，默认关，打开后她用 `cottage` 工具在屋里和院子里过日子，天气由你定，有白天和夜晚。另外修了新装和升级时碰到的两处：概览一开始找不到「接入」；老 profile 用更新脚本升级时被 pnpm 拒绝（`ERR_PNPM_UNEXPECTED_STORE`）。世界提示词多了「认识」一段；用自己模板的，控制台会把它和自带的对照，告诉你差了哪几段。另外去掉了心情值，也去掉了「提前停下」的追问（#63），改成闹钟叫醒的那一轮快结束、她还什么都没定时，在这一轮里提醒她一次。

### 升级前请看

- **小屋默认关，要另装**：小屋页面是单独的包 `dsh-world-room`，在控制台「小屋」标签里装进 profile；装好再到「概览 → 接入」打开「她住进小屋」。不打开时她的上下文和工具一样都不变。三批人各会怎样写在 [NOTES.md 的「她的小屋」](NOTES.md#她的小屋)。
- **从很早的版本升级时，更新脚本可能先重装整个 `node_modules`**：profile 当初是另一个大版本的 pnpm 装的（PATH 里另装的，或当时 DSH 自带的更旧的那个），脚本会在备份之后先用 DSH 的 pnpm 按 lockfile 重装，要联网、比平时慢；包的版本不变，其他插件的文件有一点不一样就恢复旧 profile。新装的、一直用 DSH 自带 pnpm 的不会走这一步；宿主会话和归档都不涉及。
- **从 0.8.1、0.8.2 点控制台「更新」时，跑的还是已装版本自带的旧更新脚本**，它没有上面这一步：遇到 `ERR_PNPM_UNEXPECTED_STORE`（旧 profile 已经恢复，什么都没坏），从 0.8.4 的安装包或仓库 `v0.8.4` 取 `scripts/update-world.mjs`，参数照按钮复制的那段，手动跑一次。之后的升级用的就是新脚本。这和 DSH 是哪个版本无关，只看这个 profile 的 `node_modules` 当初是哪个大版本的 pnpm 装的。
- **自带的世界提示词多了「认识」一段**：用自带模板的，下次开会话或压缩后她就读到；系统提示词每一步多一百来字。用自己的 `world-prompt.md`、`alarm.md` 的，插件不会自己改这两份，也不会补上新段落：控制台「世界提示词」页列出你的模板和自带的差在哪，附上原文，你自己贴，或者勾上交给她融（她按你的写法改，插件先留底稿、后查格式，能撤销）；不点就什么都不变。新用户没有自己的模板，没有按钮，什么都不用做；只有宿主会话的用户也一样，模板不涉及补读和归档范围。
- **「我是谁」改叫「我」**：新世界的文件是 `room/我.md`；你的房间里只有 `我是谁.md` 时照旧读写它，插件不改名、不挪动；想换就先退出 DSH 再改名，下次启动起用新名字（开着的时候改，插件还认旧名字，下一次重读时她会以为自述没了）。用自带模板的，她的六段里「生活习惯」改叫「生活方式」：她自己的文件里还写着「生活习惯」，下次回顾时她多半会把这段改名，也可能按规矩整篇重写；回顾前留的底稿还在，改不丢。用自己模板的什么都不变。只有宿主会话的用户和新用户一样，不涉及补读和归档。
- **「接入」总在概览上**：没配置的模块那一行写着要在配置里写什么。已经配好的老用户看到的和以前一样。
- **用更新脚本前，把她的浏览器窗口也关掉**：开过「她的浏览器」的，DSH 退出后她的 Edge 还开着；新的脚本会认出它、拒绝开始，请先关掉那个窗口。
- **去掉了「提前停下」的追问**（#63，感谢 @hhdsb1）：以前她一轮结束时，离她定的闹钟还超过 5 分钟，插件就追问一句「我说好做到……这一轮就停了」。可她的节奏本来就是做完一段、把下一段（包括「歇着」）定好再停，于是几乎每一轮都多被问一次、多花一轮。现在不问了：她说好做到几点，到点闹钟照常响，响的时候附的那句「这段时间我动了几次手 / 没动过手」照旧会说。三批人都一样：新用户一开始就没有这一问；老用户升级后不再被问，自己写的 `alarm.md` 里要是还有「提前停下」一段，就是用不上，不报错，也不用删；宿主里已有会话的用户和新用户一样，这一条不涉及补读和归档。
- **闹钟叫醒的那一轮快结束时还什么都没定，在这一轮里提醒她一次**：她自己的闹钟或早上那次叫醒的这一轮，要结束时手上没有下一个闹钟，插件在宿主关上这一轮之前补一句「这一轮我还没说接下来做什么……要歇着，就不用管，明早 09:00 会叫我」。她多走一步：想接着做就用 plan_next 定，歇着就不理，这一轮照常结束、排到明早。是这一轮里多一步，不另开一轮，也不算一次叫醒；同一轮只提醒一次。有人跟她说话的那一轮（伙伴的话正好和提醒一起进来的，提醒收回）、中途被停掉的那一轮、没有闹钟响在里面的那一轮（第一次到家、回来了、每日回顾）不提醒；当天花费已经过了额度、刚说过「省着点」的，也不提醒；闹钟正好响进了这些轮的，这一轮就算闹钟的。措辞是 `alarm.md` 新加的「没定闹钟」一段，留空这一段就不提醒。三批人：新用户一开始就有；老用户升级后就有，自己写了 `alarm.md` 的没有这段就用自带的，不用补；宿主里已有会话的用户和新用户一样。用的是宿主的 `agent/turn-stopping`，支持的宿主版本里都有。
- **去掉了心情值**：她不再有 `set_mood`，每一步末尾不再放【我的心情值】快照，控制台「健康」里不再显示心情，自带的世界提示词里讲 `mood.md` 的那句也去掉了。dev 上试过的「心情私记」（用 CC Switch 里的 DeepSeek 在伙伴每句话前替她写一段私记、记多条牵挂）没有发布过，也一并删掉。三批人：新用户一开始就没有心情值；老用户房间里的 `mood.md` 原样留着，成了一个普通文件，插件不再读它，也不删它；升级前已经放进会话的心情快照留在历史里，下次压缩时清掉，摘要里也不写；最后那条写着「用 set_mood 更新」，所以这样的会话下一步末尾会多一句「心情值不再记了：上面最后那条不会再更新，set_mood 也没有了」，只说一次；用自己的 `world-prompt.md` 的，里面要是还写着用 `set_mood` 记心情，那句要你自己删（插件不改你的模板，控制台的模板对照只列你缺的段，不列多出来的）；宿主里已有会话的用户和新用户一样，心情快照本来就不进归档。

### 她的小屋（实验性功能）

实验性功能，目前仅适合观看。

- 小屋页面是单独的包 `packages/dsh-world-room`（three.js，她的动画来自 dsh-pet，MIT），在控制台「小屋」标签里按需装进 profile，装好不用重启；QQ SDK 和小屋共用同一个按需安装。
- 屋外的世界：按种子一块一块长出来的院子和草地，只存改动；她的第一视角看得到墙和真的窗外，你的视角是剖面。
- 「接入」里的「她住进小屋」默认关；打开后 `<世界>/cottage.json` 记她在哪、锅、晾衣绳、菜圃、她种的花和天气。没有定时器，按时间算；好了的事只在家里的「别处的动静」里说一次，不会叫醒她。
- 天气由你在「小屋」标签里定（晴 / 阴 / 雨），不接真实天气：下雨菜圃不用浇、晾着的衣服会淋湿。
- 页面跟着她沿路走过去，锅、衣服、菜圃跟着状态变，她在屋外时头上有名字牌；光线跟着世界的时间，阴天和雨天发灰、下雨。

### 提示词

- **世界提示词多了「认识」一段**：以前认识页只在「找回过去」里顺带一句"能搜到"，规矩只在每晚回顾里说，白天她不知道这是什么、什么时候该写。现在和日记、「我」一样有自己的一段：认识页是什么、对某个人某件事有了不只是一时的认识就新开一页或改旧页、原话照录留引用、只在家里写（没开生活线的世界不写这句）。世界提示词多了一个变量 `{{wikiDir}}`（认识页的文件夹）。没有另加写认识的工具，写日记的那套文件工具就够。
- **你的模板和自带的差在哪，控制台会说**：「世界提示词」页里，你自己的 `world-prompt.md` 按标题和自带的对照，列出自带有、你没有的段（连同外面的开关一起给出原文，贴进去和自带的一样渲染）；你自己的 `alarm.md` 只看你写过的段，列出自带那段用到了、你的没用到的变量（比如「每日回顾」没有 `{{wikiDir}}`，就是没有整理认识页那一步）。只提醒，插件不改你的模板，也不往她读到的提示里补。原来只查记忆能力的那张卡片和 `templates/world-prompt-memory.md` 由它取代，删掉了。
- **差的段可以交给她融**：对照卡片里每一段前面有个勾，点「交给她融进去」，勾上的几段连同自带原文一起送到家里，她读你的模板、按你的写法融进去，做完自动压缩家会话。改之前两份模板和她的「我」先拷进 `<世界>/prompt-history/<时间>/`；她这一轮结束后插件只查格式（开关配对，`alarm.md` 每段各自配对；没有插件不认识的变量），读不通就换回底稿并在健康状态里说原因。内容不查：她能并进你写的同义段落，也能改到「大事先问」，所以控制台列出她改了哪几处，可以一键撤销。请求的措辞单独放在插件自带的 `templates/prompt-merge.md`；这条请求不进归档。自带改过名的段（这一版是「我是谁」改叫「我」、六段里「生活习惯」改叫「生活方式」）你那份还用旧标题时，列成「改了名」，也能交给她。她顺手改了「我」（比如跟着改名改小标题）也一样留底稿、列出来、能撤销；人设、日记和认识页不在里面。
- **「我是谁」改叫「我」，「生活习惯」改叫「生活方式」**：世界提示词里那一段的标题、每日回顾第 2 步、控制台和文档都跟着改；读给她时文件标签用实际的文件名（`<我.md>` 或 `<我是谁.md>`）。文件选法：`我.md` 在就用它，只有 `我是谁.md` 就用它，都没有时新建的是 `我.md`；配置里写了 `selfFile` 的照旧。回顾前留的底稿跟着当前的文件放在 `我.history/` 或 `我是谁.history/`。对照时认得旧标题：自己模板里写着「## 我是谁」，不报缺这一段，而是列成「改了名」，附上改了什么。压缩说明里那句改成「含她写的自述」，两个名字都说得通。

### 安装与升级

- **「她的浏览器」页改名「她的电脑」，信箱的名单搬进去**：以前「接入」里开着她用电脑时，下面接着一大块不理会的程序名单，概览越拉越长；现在「接入」只留开关，名单在「她的电脑」页的「信箱」卡片里，她用电脑还没开时也能先改好。名单照旧存在 `world.json` 的 `inboxIgnore`，改过的不动。
- **概览一直有「接入」**：以前要配置里允许了微信或 QQ、这台电脑找得到 Edge 或 Chrome、或者装了小屋，「接入」才出现；刚装好什么都没配的，在找不到浏览器的电脑上（macOS 一定如此）整张卡都没有，不知道该从哪开始。现在概览上的卡片和每一行都一直在，按钮能不能按跟着配置走：「她用电脑」从一开始就在；配置里没允许的微信、QQ 那一行写明该在 `cordis.patch.yml` 里写什么，重启 DSH 后就能开；「她住进小屋」没装小屋时也列着，写着先去「小屋」标签安装；配置里写了 `life: false` 时「作息」卡片照样在，只是改不了，并写明怎么打开。
- **更新脚本认得旧版 pnpm 装的 profile**：`node_modules` 是更旧一个大版本的 pnpm 装的时，以前脚本调 DSH 的 pnpm 装包直接失败、恢复旧 profile，报错里只有一行命令；现在先按 lockfile 重装再换包。`--pnpm` 比装 `node_modules` 的还旧时，在备份之前就拒绝，说明该指到哪个 pnpm。pnpm 失败时把它自己给的原因写进报错。
- **更新脚本也等她的浏览器关掉**：「她的浏览器」是单独的 Edge，DSH 退出后它还开着，占着世界目录里的文件；以前脚本只查 DSH 和微信适配器，备份到一半才报一句 `EBUSY: resource busy or locked`。现在一开始就认出她的浏览器（按它的数据目录在 `worlds/<世界>/browser` 认，你自己的 Edge 不算），请你先关掉她的窗口，什么都没动。
- **控制台「更新」跑的是新版自带的更新脚本**：以前按钮先复制已装版本里的 `update-world.mjs`，更新脚本自己的修复（比如上一条）要到再下一次升级才用得上；现在从下载的新版安装包里取出它的更新脚本来跑。0.8.1、0.8.2 的按钮还是老样子，见「升级前请看」。
- 安装说明不再让先试 PATH 里的 pnpm：一律用 DSH 自带的，并写明 PATH 里另一个大版本的 pnpm 会让之后的安装报 `ERR_PNPM_UNEXPECTED_STORE`。

### 内核

- 判断「提前停下」的 `earlyStop` 连同它的措辞和测试删掉；闹钟上记「已经追问过」的 `nudged` 去掉，旧的 `life.json` 里留着的这个字段读的时候不管，下次定闹钟就没了。
- 「这一轮是不是闹钟叫醒的、有没有人说话、提醒过没有」由 `alarmTurn` 记着，每轮结束清掉；闹钟那句话真正进了这一轮（宿主记下它开始的那一步）才算闹钟叫醒的；家换了，旧家那一轮的记号一起清掉。提醒送进去以后这一轮没走到下一步就结束了（被按了停止，DSH 的停止按钮会留着排队的消息；或者别的插件让这一轮出错），等家空下来，这句话从收件箱里拿掉，不会自己再开一轮，也不会混进下一次聊天；伙伴的话正好和它一起进来的，它也拿掉；没送到、没拿掉的记进控制台的故障。家在这一轮里离开了世界的，这一轮结束时记号照样清掉，不会带到下一轮。插件随时给她的一句话（额度用完、她用电脑时伙伴按了停下）以前没送到只写日志，现在也记进控制台的故障，下一句送到就清掉。这两种话都只是放进她的收件箱，不等落盘（宿主在下一步请求前自己会落盘），所以落盘慢不会拖住一轮的结束，落盘失败也不会被当成没送到；几处测试名里还提着「提前停下」的一并改了。
- 对照 `alarm.md` 时按所有 `##` 标题分段，和插件自己读这个文件一样：旧文件里不再发送的段（比如「提前停下」）自成一段，不会并进上一段、让上一段看起来用了它的变量。
- 心情值整块删掉：`mood.ts`、`moodTools.ts`、每一步的心情快照、控制台快照里的 `mood` 和「健康」里的心情、`WorldConfig.moodFile`，连同测试和 NOTES 里的「心情值」一节；心情私记的 `src/experience/`、`scripts/mood-demo/`、控制台开关和 `world.json` 的 `experienceMood` 也删掉（dev 上配置里的 `experienceMood` 一行留着也没事，不再读）。旧会话里的 `dsh-world-mood` 快照仍按插件放进去的内容对待：不进归档、不算对话、离开世界的会话看不到、压缩时清掉；压缩说明里改说它是不用的旧快照，别写进摘要；会话里最后一条还是旧快照的，补一句不再记了（`moodGone`）。
- 认识页的测试按运行这台机器的绝对路径拼，Linux 上不再因为 Windows 路径不算绝对路径而找不到。
- 全量测试 871，868 通过、3 跳过、0 失败。

## 0.8.2 — 2026-11-20

本版主要是 QQ，合进了四条社区 PR：收到的语音她能读到转写、引用能看到原话和是谁说的；每个群可以单独定接话规矩；通道出问题时面板分得清是哪一种；能发语音、视频和文件（只发她房间里的）；控制台 QQ 页的白名单改成一行一个号，能写备注，能关掉「她自己时间说的话」推给你。没开 QQ 的不受这些影响。另外修了信箱空转（#61）：DSH 自己弹的通知和按钮不再报给她，她自己的话不会再绕回来变成下一轮；Windows 自己的程序默认也不报，重启 DSH 时她不会再被叫去找一个并不存在的闪烁按钮；不理会哪些程序能在控制台里改。

### 升级前请看

- **新的配置项都默认和以前一样**：`groupTriggers` 空着就全按 `groupTrigger`；`forwardOwn` 默认推；`aliases` 只影响面板显示。已经写在 `qq-native.json` 里的面板设置原样保留。
- **她能往 QQ 发文件了，但只发她房间里的**：回话里的 `[[voice:]]`、`[[video:]]`、`[[file:]]` 只认 `<world>/room/` 里的文件（按真实位置判断，链接指到外面也不算），房间外的不发，卡上会写。想让她发什么，先放进她的房间。
- **收到语音、引用时会多问 QQ 一次**：语音调 SnowLuma 的 `get_record_text`，引用调 `get_msg`，各最多等 15 秒，这一轮会晚一点开始；取不到就如实写「未识别」「取不到原文」。
- **开着「她用电脑」的，信箱少报一些**：控制台窗口、远程桌面、资源管理器和 Windows 自己的通知默认不再报。要它们照旧报，在「接入 › 她用电脑」下面的名单里删掉；名单只在改过时写进 `world.json` 的 `inboxIgnore`。三批人都一样从默认名单开始：新用户开了「她用电脑」就是这样，老用户升级后不用做什么，只有宿主会话的用户也不涉及归档。没开「她用电脑」的不受影响。

### QQ

- **语音能听懂，引用能看到原话**（#57，感谢 @endlessstary）：收到的语音换成 QQ 自己转写的文字，转不出来写「未识别」；引用了别的消息，附上被引用那条的原文和是谁说的，写法和微信的【引用】一样（合并时改成和微信共用一个函数，并带上「仅作引用数据」的说明），取不到写明取不到。合并后还修了一处：消息过期、被撤回时原来会读成一条空消息，现在写「取不到原文」。
- **每个群可以单独定接话规矩**（#58，感谢 @Wz0xx）：`groupTriggers` 按群号写 `mention` 或 `all`，没写的群照 `groupTrigger`，写坏的值退回全局；控制台「QQ」页每个群一行下拉，改完不用重启。不写就和以前一样。
- **通道出问题不再静默**（#59，感谢 @Wz0xx）：面板上「失败」拆成三种：排队排满被拒、话生成了没递出去（等太久或通道关掉）、这一轮本身没跑成；通道关掉时还没发出去的话会记下来。同一个会话上一轮还没回完时，新来的几句等它说完再问，不会两轮同时对着同一段上下文写。没有消息 ID 的事件按「谁、什么时候、说了什么」去重。面板上改过地址后，看门狗探的是新端口。她自己写的一行 `user` / `assistant` 不再被当成复述的记录删掉。
- **能发语音、视频和文件**（#59）：回话里写 `[[voice:路径]]`、`[[video:路径]]`、`[[file:路径]]`；这三种**只发她房间里的文件**（合并时加的限制），房间外的不发，卡上写着哪几个没发。
- **控制台 QQ 页**（#60，感谢 @Wz0xx）：关自动回复前先问一次；白名单一行一个号，可以写备注（`aliases`，只影响显示）；「她自己时间说的话」推不推到你 QQ（`forwardOwn`，默认推）；唤醒词在面板上加删。合并时修了名单的三处：新加的一行不再预填一个随机号码、输入号码时不再每敲一个字就丢掉焦点、去掉了存不下来的「不勾 = 暂时不收」；同一批里的「唤醒时长」没有合进来：醒着那段时间她的行为和没醒时一样，只是面板上多一个数。

### 信箱

- **她自己的话不再绕回来**（#61，感谢 @Gyddcf 提出）：DSH 自己（`DeepSeek Harness`、通知 ID `electron.app.DeepSeek Harness`）弹的通知、闪的按钮不再报。以前她说的话被当成「外面有动静」送回家里，成了新的一轮，她回完又是一条，一直空转。这一条写在信箱里，不在可改的名单里，删不掉。
- **默认不理会 Windows 自己的程序**：`conhost`、`OpenConsole`（控制台窗口）、`msrdc`、`mstsc`（远程桌面）、`explorer`（资源管理器），以及 `Windows.SystemToast`、`Microsoft.Windows` 开头的通知。DSH 启动时，控制台窗口和远程桌面（WSLg 跑在它上面）重画窗口的样子和按钮在闪一样，她每次都被告知「任务栏在闪」，再花一整轮去找；按 exe 名和通知 ID 写，换了显示语言也认得。
- **名单在控制台里改**：「接入 › 她用电脑」下面一行，删默认里的、加自己的（写她听到的名字或 exe 名），「最近报过」的程序点一下就不再报，「恢复默认」回去。改完下一次看任务栏就生效，不用重启。issue 里提的 `inbox-ignore.txt` 和「列出正在运行的程序」没有照做：名单和控制台别的设置一样存在 `world.json`；要挑的正是她被告知过的那个名字，而不是正在运行的程序（引起这次的窗口在程序列表里根本看不到）。

### 内核

- 「路径在不在某个目录里」抽成 `worldScope` 的 `insideDir`，活动记录和 QQ 共用；微信的引用写法挪进 `shared/context` 的 `quotedText`，微信、QQ 共用，微信这边的文字不变。
- 全量测试 822，819 通过、3 跳过、0 失败。

## 0.8.1 — 2026-11-20

本版让她对人和事有了自己的认识：房间里多一个「认识」文件夹，一个主题一页，她每晚回顾时整理（白天想到也会自己写），会话开头看到她自己写的目录，正文要看时用 `wiki_open` 按页名打开；真模型实测里，要把几件事连起来的问题（"约小林去哪儿"要想到唱片店、避开面馆），有认识页时答对从 0.47–0.70 升到 1.00，作答不变贵。记忆上，照字面查不到时她会被提醒换个说法再找；压缩后的摘要末尾列出这一段用过的工具；重启 DSH 不再让她重读一遍记忆块，DSH 的内存涨得慢一些，重启后也不再整段重新计费。控制台在 npm 上有新版本时提示，「更新」按钮复制好这台电脑的升级命令；「她的浏览器」「她用电脑」不用再改配置，只看控制台的开关。另外是 0.8.0 的整理：她用电脑时认得出换了叫法的程序，后台拖动对更多程序有效，拖不动时会说；她的浏览器也能长按；信箱每一行都写着是哪个程序。已在 DSH 0.2.2-rc.3 和 rc.5 上实测。

### 升级前请看

- **「她的浏览器」「她用电脑」不再需要配置**：配置里的 `computer`、`desktop` 两项去掉了，开不开只看控制台「接入」里的开关，两个开关默认都关。升级后第一次启动时按 0.8.0 实际的状态定一次：配置里写着 `true`、控制台也开着的照旧开着；控制台开着、但配置里那一行已经删掉或写成 `false` 的（0.8.0 里就是不让用），升级后是关的，要用再在控制台打开。定过以后（或在控制台里打开过以后），配置里这两行写不写都不再起作用。从没打开过的，打开之前什么都不会发生。这台电脑上找不到 Edge 或 Chrome 时，「她的浏览器」写着用不了、打不开。
- **插件每天会联网问一次有没有新版本**：只请求 npm 上 dsh-world 的最新版本号，不带任何个人信息；不想要就在配置里写 `updateCheck: false`。新用户和只有宿主会话的用户从第一次启动起就问，老用户从升级后起问；三批人都一样只在内存里记结果，不写文件、不碰归档，关掉 DSH 时没问完的那一次直接取消。
- **房间里多一个 `认识/` 文件夹**：启动时建好，空的；她写了页、写了 `目录.md`，会话开头才多出一段目录（最多 2000 字）。自带的每日回顾多一步「整理认识」，回顾这一轮会更长一点（实测每晚多花约 0.01 元）。
- **压缩摘要后面多一行用过的工具**：只在用插件自带「只留对话」压缩的 profile 里有，三批人都一样：已有的摘要不改，从下一次压缩起才有；这一行只从被压缩的那一段会话里的工具调用算出来，不存文件、不进归档，下一次压缩时清掉重算。没换成这个压缩的（DSH 原版压缩），什么都不变。
- **群聊等非家会话不能写认识页**：写的时候被拦下，提示她先记进今天的日记，回顾时在家里改。读不受影响。
- **自定义了 `world-prompt.md` 或 `alarm.md` 的**：不会被改动。认识页的用法写在 `memory_find` 的说明和开场目录里，模板不改也能用；回顾里「整理认识」那一步只在自带的回顾措辞里，要的话对照 `templates/alarm.md` 自己加，或者直接告诉她。回顾消息末尾那行"认识页的情况"不依赖模板，照样会有。

- **重启 DSH 后她眼前的记忆块不再换新**：以前每次重启后的第一步都重读最近的聊天记录，现在照旧用会话上那一块，要等压缩之后、隔了很久再开口、或改了归档范围才重读。升级后的第一次重启还会再读一次（旧的记忆块上没有记下它是在哪个归档范围下读的）。理由和量出来的数见 [注意事项 · DSH 的内存会随家会话变大](NOTES.md#dsh-的内存会随家会话变大)。
- **久未开口按会话记录算**：隔了多久从会话记录里上一次请求的时间算，DSH 关着的那段时间也算在里面；以前重启后不知道上一次是什么时候，就不会先压缩。
- **三批人各自会怎样**：
  - **新用户**：第一次读记忆块照旧；房间里多一个空的 `认识/`，写下第一页之前开场没有目录。
  - **老用户**：归档、日记、自述、相册、会话记录、配置都不动，不会把以前的聊天批量改写成对人的看法；只新建空文件夹，新读的记忆块在消息来源里多记一个归档范围。升级后第一次重启读一次，之后重启不再读。
  - **只有宿主会话的用户**：补读和归档范围的规则不变；补读进来的会话第一次打开时照旧读记忆块，补读进来的聊天在回顾时一样翻得到，认识页等她自己形成认识再写。

### 她写过的认识

- **一个主题一页**：`room/认识/<标题>.md`，文件名就是标题，她用文件工具自己写、自己改、自己删；页和页用 `[[标题]]` 链接，指向聊天和日记沿用 `引用：memory:<ref>`。插件只读，不替她写，也不从聊天里推断她对谁的看法。
- **会话开头放她自己写的目录**：`目录.md` 的前 2000 字放在近期记忆块的最前面，截断方式和「我是谁」一样；还没写目录时列出各页的名字，最近改过的在前。只在会话开始、压缩之后、隔了很久再开口时刷新；不放任何正文，消息里提到名字也不会自动去查。读不到认识页时登记一条故障，近期聊天照常放。
- **按页名直接打开**：新工具 `wiki_open`，`title` 写页名（`小林`、`[[小林]]`、`小林.md` 都行），返回正文和这页的关系；名字对不上时列出有的页名。目录给她的就是页名，以前要先 `memory_find` 拿到 ref 再读，或者自己去 `cat` 文件。实测（每组 30 次、盲评）：答得一样准，作答的调用从平均 3.4 次降到 2.3 次，花费少约 20%；她 30 次里有 29 次用了它，页名一次没写错。
- **找得到、看得出关联**：`memory_find` 多一种 `kinds: wiki`，按文件名或正文里的字都能找到（"哪一页提到过埃尔加"这种只有它答得了）；返回一页认识时带上它链到哪些页、哪些页链到它、哪些链接指向还没写的页、哪些「引用：」的原文已经改过，都是每次现场算的；每种最多列 20 条，多的只说还有几条，免得一页总览把每一步都撑长。
- **每晚回顾时整理**：自带回顾提示多一步「认识」：翻当天的聊天和日记，对照旧页改正、合并、删掉、新开，原话照录并留引用，最后改目录，每页一行写成「[[标题]]：这一页讲什么」。回顾消息末尾附一行认识页的情况（断掉的链接、不在目录里的页、失效的引用），没有就不附；目录里只写了标题、没加 `[[ ]]` 的也算列着。
- **只有家里能写**：她的几个会话会同时运行，一页有几个写入者就会互相覆盖，所以群聊等会话写认识页会被拦下。和过去日记只读用同一处拦截。
- 为什么这样分层、目录为什么只在会话开头放一次、写错目录的代价，见 [注意事项 · 她写过的认识](NOTES.md#她写过的认识)。

### 记忆

- **重启 DSH 时保住她眼前的记忆块**：会话上还留着这个世界、这个归档范围下读的那一块时照旧用它，不再追加一块新的、也不再把旧的换成空消息。宿主把会话的全部记录留在内存里、一条不删：量过的一个家会话里 77 块记忆块有 56 块是重启带来的，每块约 180 KB，而且每次都让重启前的整段对话按缓存未命中计费。
- **压缩后她知道这一段用过哪些工具**：「只留对话」的压缩把工具调用全删掉，摘要里也不提工具，压缩后她看不出这一段除了聊天还做过事。现在摘要后面多一行「【压缩前用过的工具】」，列出这一段调用过的工具名（如 `edit、memory_find、write`），和 Claude Code 压缩后留的那份工具名单一样，只有名字，不带参数和结果；做了什么、结果如何，看她的文件，最近的聊天也会随记忆块回来。这一行由程序写，不经过模型。试过更详细的写法（每次调用写成一句"改了哪个文件、发了几条消息"），真模型实测（每种做法 10 次）没有带来可量的好处：伙伴交代的事摘要本来就记得，改过的文件她压缩后会重新打开看，所以只留名字。
- **照字面没找到时提醒她换个说法**：`memory_find` 带了 query 却一条都没有时，返回里多一句"照字面没找到。原文可能用的是别的说法：换个词再找，或者不带 query 按时间翻那几天的日记和聊天"。实测：你问"那套房子"、日记里写的是"两居室"，有三个月日记时 15 次里她 14 次连搜几个近义词都落空就说"没有记录"；有这句提示后是 15 次里 6 次找到。只在零命中时出现，平时的返回不变长。

### 她用电脑

- **换了叫法的程序也找得到**：`desktop open` 对不上窗口标题和程序文件名时，查开始菜单里叫这个名字的程序，再按它的程序文件或商店应用 ID 找开着的窗口（「记事本」找得到标题是「Untitled - Notepad」的窗口）；标题以「- 名字」结尾的也算（「下载 - 文件资源管理器」）。以前这两种都会再开一个。开始菜单读不出来时照样先试托盘图标，都找不到才说是开始菜单没读出来。
- **后台拖动对更多程序有效**：按住和拖动期间，那个窗口读到的鼠标键也是按下的（WinForms 等用 `GetKeyState` 读的程序），实测 WinForms 窗口拖动时每一步都看到了左键按下，以前一步都看不到；按住一个键时那个键也一样。直接读真实鼠标键盘的程序（大多数游戏）仍然要前台模式，按住或拖动之后截图一点没变时会告诉她。
- **前台模式找程序的规则和后台一样**：程序在跑却没有窗口和托盘图标时也不再启动第二个；点了托盘图标窗口没出来时直接说，不再接着从开始菜单再启动一个。
- **回放整个屏幕的操作后，最后一张截图写的是「整个屏幕」**，以前写成「当前窗口」。
- **她的浏览器也能长按**：`page_click` 加 `hold`（秒，最多 10），存下来的网页操作里 `click` 步骤也能写 `hold`；上限、报错和她听到的话（「已长按 [3]，按住 2 秒。」）都和 `desktop` 一样。以前浏览器里只能点一下。

### 世界控制台

- **有新版本时提示**：插件启动时和之后每天问一次 npm 上的最新正式版，比现在用的新，「概览」最上面就提示版本号、更新日志和升级说明；只提示，不自己安装，结果不落盘。卡片上的「更新」按钮复制一段按这台电脑的 profile 和 DSH 自带的 Node、pnpm 填好的升级命令（下载新版、运行更新脚本），退出 DSH 后粘贴运行即可，命令也能展开来看。命令里只用 npm 给出的完整版本号和 npm 自己的下载地址，路径按 PowerShell 的规则转义（连弯引号 ’ 一起），不会因为路径里的字符或奇怪的版本号多跑出别的命令；最近一次没查成时如实写"没查到"。配置里写 `updateCheck: false` 就不联网、不提示。见 [注意事项 · 有新版本时控制台会提示](NOTES.md#有新版本时控制台会提示)。
- **「她的浏览器」「她用电脑」只看控制台的开关**：不用再在配置里写 `computer: true`、`desktop: true`，这两个配置项去掉了，写着的留着也不碍事（升级后第一次启动按它们定一次开关，见「升级前请看」）。以前没写时这两行在「接入」里整个不出现，从 0.7.x 升上来的看不到它们，也不知道要去改配置。现在总是列着，默认关；「她用电脑」要先开「她的浏览器」（在同一个模块里，以前先开它会一直停在「启动中」，现在直接说要先开哪个），不是 Windows 时写着用不了；找不到 Edge 或 Chrome 时「她的浏览器」也写着用不了。

### 信箱

- **每一行都写着是哪个程序**：通知的程序名取 Windows 显示的名字，没有就从应用 ID 里取（`…\powershell.exe` → `powershell`），没登记的 ID 发的通知 Windows 不给来源，写「没署名的程序」。以前这种通知那一行没有名字（「- ：3 条通知」）。走自己通道的微信、QQ，即使通知只带着程序路径（`…\QQ.exe`），也照样不算在内，不会和它们自己的通道重复说一遍。

### 内核

- **桌面模块拆分**：后台和前台两种模式共用同一套截图和输入动作（`desktop/actions.ts`）、找程序的规则（`desktop/programs.ts`）和按键说法（`desktop/input.ts`），各自只留截什么、往哪投；`desktop/processes.ts` 并进 `programs.ts`。
- **PowerShell 的引号转义只有一处**（`src/powershell.ts`），更新命令和前台模式的管理员启动都用它。
- **会话开头的认识目录和近期聊天同时读**，不再一个等一个。
- **测试不联网**：插件测试里对 npm 的请求一律拦下，测试结果不再受网络影响。

## 0.8.0 — 2026-11-18

本版让她走出聊天窗口：她有了自己的浏览器，能自己摸索网站、把走顺的步骤存成自己的操作；经你允许还能用你的电脑，分后台（只看一个窗口、不动你的鼠标）和前台（整个屏幕、真的鼠标键盘，游戏也能用）两种模式，能长按、拖动、录下会动的画面再细看，操作时屏幕上看得到、连按两下 Esc 叫得停；「她用电脑」开着时，信箱替她看任务栏，有程序在叫就告诉她一句。另外：适配 Windows 微信 4.2.0.53；微信私聊能插话了，不再等她这一轮结束；控制台「今日花费」按每次对话列出花了多少、贵在哪里；控制台里能直接新增世界；记忆里的图片能取回来再看；改「我是谁」不再让整段对话重新计费。

### 升级前请看

- **新能力默认都是关的**：她的浏览器要配置 `computer: true`，她用电脑还要 `desktop: true`，写上只是允许，真正打开在控制台「概览 → 接入」里。信箱没有单独的开关，跟着「她用电脑」走。不打开的，什么都不会发生。
- **她用电脑只支持 Windows，有风险**：后台模式不动你的鼠标；前台模式会挪你的鼠标、换最前面的窗口，每次切到前台都要在弹出的窗口里确认一次管理员权限，重启 DSH 后失效。让她玩游戏可能违反游戏的用户协议。先看 [注意事项 · 她用电脑](NOTES.md#她用电脑)。
- **人设、世界提示词和「我是谁」保存后不再马上换到正在用的会话**：要等压缩之后、隔了很久再开口时，或点控制台的「应用并压缩家会话」。这是为了不让整段对话按缓存未命中重新计费，见下面「记忆与花费」。
- **微信可以升到 4.2.0.53 了，但还没实测收发**：签名、文件指纹和原生地址都已离线核对，已登录的 `Probe` 和实际投递还没验证。靠微信收发的，可以先留在 4.2.0.13（本项目日常收发用的就是它），等 4.2.0.53 实测过再升，并先关掉微信的自动更新。
- **微信私聊的话会插进她正在做的这一轮**：以前要等她这一轮结束才轮到，现在下一步就插进去。只有图片的消息和群聊照旧排队。
- **记忆里的图片换了写法**：读记忆时图片是一行 `[图片 sha256:… image/jpeg 宽×高 字节数]`，不再是一段原始 JSON；归档里存的内容没变。
- **自带的世界提示词变短了**：规则不变，只去掉重复。自己改过 `world-prompt.md` 的不会被覆盖。
- **三批人各自会怎样**：
  - **新用户**：默认和 0.7.6 一样，新能力都关着；打开以后她的浏览器配置和登录态放在世界目录的 `browser/`，她学会的操作放在 `procedures/`，都从空开始。
  - **老用户**：归档、日记、自述、相册、已有配置都不动；新增的只有 `world.json` 里两个开关和 `life.json` 里今天的对话花费（过零点清零）。已经在用微信的，私聊会开始插话。
  - **只有宿主会话的用户**：补读和归档范围的规则不变；她的操作读到、发出的消息只在操作里声明了时才进归档，按平台消息 ID 去重、遵守归档范围；信箱的话不进归档。

### 她自己的浏览器和她学会的操作

- **她自己的浏览器**（默认关，配置 `computer: true`，再在控制台「概览 → 接入」里打开）：家会话里多一个她自己的 Edge 窗口（配置目录在世界目录的 `browser/`，不用你的鼠标键盘；启动时关掉扩展和同步，你的扩展、书签和自动填充不会被同步进来）、一组 `page_*` 页面原语，以及操作目录的 `computer_use` / `procedure_run` / `procedure_save` / `procedure_note`。她把走顺的步骤按分类存成 `<world>/procedures/<分类>/<名字>.json`（名字可以用中文），每类有她自己写的 `目录.md`；用之前先 `computer_use` 说要用的程序或网站，只拿分类名和她的说明做模糊匹配，返回那一类的说明、操作名和文件夹（不把别的分类里同名的操作一起带出来，参数和步骤她自己读文件），再用 `procedure_run("分类/操作")` 直接回放。工具列表固定，不随她学新东西而变；旧版本留作 `.v<n>.json`。她读到和发出的消息按操作里的声明进归档，按平台消息 ID 去重、遵守归档范围。开发版里平铺存下的工具原地读成「未分类」，不搬不改。控制台卡片按分类列出她的操作和最近一次结果。插件不含任何平台代码。说明、文件格式和账号风险见 [她的浏览器](src/ecosystem/computer/README.md)。
- **操作坏了会说出来，新版不行退回旧版**：提取为空、字段全空、脚本保留的值为空都算没跑通（本来可能为空的步骤标 `allowEmpty`），`check` 最多等 3 秒；最新版在任何向外动作之前失败时，依次试最近 2 个旧版本（旧版本每个名字只留最近 2 个，保存时删掉更早的），跑通了照给结果并注明退回了哪一版。
- **闹钟前先跑她的操作**：标了 `onAlarm` 的操作在闹钟前于单独的标签页里跑，每个一行（`分类/操作` 开头）接在闹钟文字后，成功失败照实写；失败或超时不会拖住闹钟，闹钟不带这一行照样送出并登记故障。这些回放不写归档。

### 她用你的电脑

- **她用你的电脑**（Windows，默认关，配置 `computer: true` 和 `desktop: true`，控制台「接入」里的「她用电脑」打开）：家会话里多一个 `desktop` 工具，`action` 取 open / shot / click / type / press / scroll / zoom。她看窗口的截图、按图上的像素操作，每做一步再给一张新截图。底下是插件自带的 PowerShell 脚本，只用 Windows 自己的接口，不装任何依赖，放在单独的子进程里。点击、输入、按键直接投给窗口，不动你的鼠标、不抢焦点；最小化的窗口原地还原不激活，收在托盘里的从托盘图标点开，没开的从开始菜单启动，点开或启动后把焦点还给你。程序的对话框和面板（比如朋友圈的发表框）单独成窗，她会被告知，用窗口标题切过去。桌面上走通的步骤也能存成操作（`where: "desktop"`，按截图像素回放，跑完给她最后一张截图）。关掉开关立刻收回。控制台显示她最近几个动作，不记她输入的文字。
- **后台和前台两种模式**：后台照旧（只看一个窗口、不动你的鼠标），够不着以管理员权限运行的程序时直接告诉她，不另找办法；控制台里「她用电脑」是一个三选一（关闭 / 后台 / 前台），切到前台时确认一次管理员权限，之后她看整个屏幕、用真的鼠标键盘操作，游戏也能用。前台模式不记住：关掉或重启 DSH 后要重新确认。
- **长按、按住和拖动**：`desktop` 的 `click`、`press` 可以加 `hold`（秒，最多 10），长按鼠标（左右键都行）或按住一个键（比如游戏里按住 w 走路），两种模式都能用。右键一直都有（`right`）。新增 `drag`：从一点按住拖到另一点松开，可以先 `hold` 几秒再拖（长按后才能拖的东西），左右键都行。
- **前台模式下走通的也能存成操作**：写 `"where": "screen"`，在前台模式下用 `procedure_run` 回放（回放前先截一张整个屏幕，位置按这块屏幕换算）；后台模式下跑会被拒绝并说明要切到前台。存下的桌面操作里也能写长按（`hold`）和拖动（`drag`）。之前前台模式下做的步骤存不下来，游戏里的事每次都得从头一步步做。
- **看得到、叫得停**：屏幕顶部浮出「<她的名字>正在操作」的胶囊，她操作的窗口四周有蓝色柔光边，动作停下约 5 秒后消失（前台模式约 30 秒，并一直保持在游戏这种「总在最前」的窗口之上；独占全屏的游戏盖不上，要改成无边框窗口）。半秒内连按两下 Esc 或点「停下」就叫停：正在做的那一步作废、录制停下、她被告知；在你再跟她说话之前，她不能再动你的电脑。
- **她能看会动的东西了**：`desktop record` 把当前窗口按固定间隔录成一组帧（最多 600 秒、600 帧，120 秒以内等到录完），长录制可以用 `desktop stop` 中途停下；`desktop review` 先给全片 12 帧拼成的一张图，再按 `from`、`to` 细看一段，或按 `at` 看某一帧的原图。看的是录下来的帧，不用重放；只有画面，没有声音。录完时画面还在动就替她按一下空格暂停，下次录同一个窗口先按空格接着放（`pause: false` 关掉）；录到的画面没在动会明确告诉她。帧存在临时目录里，下次录制或关掉开关时删除。

### 信箱

- **信箱**（跟着「她用电脑」开关，后台、前台都开着，关掉就停；Windows）：程序替她看任务栏，按钮在闪或有系统通知时，等这一阵动静停了 10 秒，汇总成一句话送进家里，每个程序一行，看不看、回不回由她定；她正在一轮里时不打断。走自己通道的微信、QQ 不算在内。任务栏之外的（网页、朋友圈）不看，只在话末提醒她自己去看、记进笔记。什么都不落盘，也不进归档。

### 微信

- **适配 Windows 微信 4.2.0.53**（腾讯 2026-11-16 起提供的最新版）：地址以已核对指纹的 4.2.0.52 为基准从腾讯签名的 `Weixin.dll` 独立比对得出，并另以 4.2.0.13 的映射逐个核对了每个原生函数的开头，沿用现有原生桥，不用重新编译。4.2 照旧把表情包截一帧当图片发。认不出的构建仍在加载原生桥之前拒绝。
- **微信私聊会插话了**：她正在忙时，你在微信私聊里说的话会在她的下一步插进去，和在 DSH 里说话一样，不用等她这一轮结束；她一收到就算交到，不等她回复，所以连着发的几句都会依次插进去，不会卡在她回第一句之后，也不会因为她忙着没回而超时、把整个聊天挡住。只有图片的消息和群聊仍然排队等这一轮结束。

### 记忆与花费

- **改「我是谁」不再让模型重新计费整段对话**（原定 0.7.7，并入本版）：0.7.3 起，人设、世界提示词和「我是谁」一保存，正在用的会话下一步就换上新的系统提示词。系统提示词排在每次请求的最开头，开头一变，后面整段对话都要按缓存未命中重新计费；她在一次回顾里改几次「我是谁」，就把几十万字的上下文重新付几次。现在恢复 0.7.1 的做法：正在用的会话只在压缩之后（包括每日回顾后的自动压缩）、隔了很久再开口时，或在控制台点「应用并压缩家会话」时读入改动，新会话直接读取已保存的内容。保存后在当前会话里不会马上看到改动；想马上用上就点「应用并压缩家会话」。
- **记忆里的图片能取回来再看**：读记忆时，图片不再是一段原始 JSON，而是一行 `[图片 sha256:… image/jpeg 宽×高 字节数]`；新工具 `memory_image` 凭这一行把图片从本地取回来再看一眼。归档里存的内容没有改，旧记录读出来也是这一行。QQ 私聊和叫到她的消息里，一批最多 12 张图片到达时就全部存到本地（原来只取前 4 张，其余链接过期后就拿不到了），前 4 张直接给她看，其余的留成占位符，她想看再取。

### 世界控制台

- **今日花费按每次对话列**：控制台「今日花费」列出家里最近 8 次对话，每次从开始到结束算一次：什么时候开始、因为什么（DSH、微信、QQ 里谁说了什么，或她自己的闹钟）、走了几步、一共花了多少、token（命中缓存 / 未命中 / 输出）、用了哪些工具；没命中缓存多的标红（贵就贵在这里），还没结束的标「进行中」，一页列 3 次，可以翻页。随当天的花费一起存在 life.json 里，过了零点和总额一起清零。
- **＋ 新增世界**：在世界控制台最上面，填世界的名字和她叫什么就能新增一个世界，插件把一条配置追加到 profile 的 `cordis.patch.yml`（已有内容不动），重启 DSH 后在最上面选它。以前要自己改配置文件。
- **「她的浏览器」有了自己的标签页**：原来挤在概览里，现在概览「接入」卡片里只留开关，详细的（她按分类学会的操作和最近一次结果、她最近在电脑上做的几个动作）在顶部「她的浏览器」页。
- **「她用电脑」的说明写成了大白话**：三选一下面按当前模式说清楚她看得到什么、会不会动你的鼠标、怎么叫停、信箱在不在听。

### 提示词

- **自带的世界提示词整理了一遍**（6472 → 5231 字），规则不变，只去掉重复：心情、相册、闹钟的细节交给各自工具的说明，「我是谁」四条合并措辞，相册改成现在 keep_photo 实际能收的图；「找回过去」加了一句：对一段记忆感觉变淡了，或者读着陌生，就回这里看看。自己改过世界提示词的不会被覆盖，要的话自己对照着改。

### 内核

- **内核**：`toolRegistry` 的家会话可以挂一组动态工具，工具集变化时重新注册，已有家工具不变；`createChannelQueue` 的超时提示文字可配置，QQ、微信原有文字不变。

## 0.7.6 — 2026-11-15

本版让她知道别处发生了什么：新增「别处的动静」，有未读的微信群和她其他会话里的新发言，按「多少条、最后是谁、多久前」告诉她，不带正文，群会话里另有一句不把私聊内容带进群里的约束；心情快照改为每一步都放，并写着心情停了多久；QQ 商店表情和部分动图也能收；兼容 DSH 0.2.2-rc.3；控制台的心情挪进「健康」。

### 升级前请看

- **她每一步看到的内容变多了一点**：每一步末尾多一条心情快照（几十个 token），有新动静时多一条「别处的动静」。都是只往后追加，不影响前面的缓存；一百多步的一轮大约多一万 token。上下文的排法和原因见 [注意事项](NOTES.md#她每一步看到的上下文)。
- **群聊概况挪了位置**：有未读的微信群不再写在闹钟消息里，改由「别处的动静」在有新消息时说；闹钟上那行只留没有未读的群各安静了多久。
- **别处的动静从升级后开始算**：她其他会话里升级前说过的话不会一次倒给她；重启 DSH 后也从当时开始算。新装的只有一个家，什么都不放。
- **群会话里的约束只是提示词**：群会话的近期记忆和别处的动静末尾会多一句「家里和私聊的话不带进群里说」，她仍然看得到这些内容，靠的是她自己守住。
- **自定义了 `world-prompt.md` 的**：不用改。别处的动静开头自带一句说明，心情快照末尾写着怎么改。

### 别处的动静

- **新增「别处的动静」**：她不在场的地方攒下的消息，以事实的形式告诉她：有多少条她还没看到、最后是谁、过了多久，不带正文，开头一句说明这只是让她知道，要不要看、要不要回由她决定。每轮开头放在新消息前面，一轮中途有新的就在下一步末尾补一条，没有新的就不放，同一件事不重复说。现在接进来两种：
  - 有未读的微信群：以前只在闹钟响时附一行群聊概况，现在有新消息就会说；闹钟上那行只留没有未读的群各安静了多久。
  - 她的其他会话（家、群会话、你另开的窗口）：以前要等记忆块重建（会话刚打开、压缩后、很久没说话再开口）才知道别处说过什么，现在下一步就知道那边有几条新的；用 `memory_find` 带上那一行的 sourceId 翻最新的一页就算看过。
  群会话也能看到别处的动静。群会话里的近期记忆本来就带着家里和私聊的原话，所以在群会话里，近期记忆和别处的动静末尾都多一句：家里和私聊的话不把原话和细节带进群里说、不替谁转述，被问起就带过去。家和 DSH 里另开的窗口不加。
  只往后追加，压缩时清掉、压缩后重新说一次还没看的，不进归档。新用户只有一个家、没有别处，什么都不放；老用户和宿主里已有会话的用户，从升级后第一次说话开始算，以前的不补；重启 DSH 后也从当时开始算。以后接入的推特、B 站等来源都走这一块，规定见 [注意事项](NOTES.md#她每一步看到的上下文) 和 [贡献协议](CONTRIBUTING.md#新的消息来源怎么进她的上下文)。

### 心情

- **心情快照每一步都放，并写着停了多久**：0.7.5 只在心情变了之后、或者每轮开头放一条快照。她一次醒来能连着做一百多步，那条快照很快沉到十几万 token 之后，她不再注意到，心情一两天没动过。现在每一步都在时间块前面追加一条，末尾写着「最后改于 2 天 3 小时前」这样的停留时长，要不要改由她决定；插件仍然不替她改、不提醒、不让数值衰减。和时间块一样只往后追加，不影响前面的缓存，每一步多几十个 token。删掉 `mood.md` 后仍然只说一次「之前那条不再算数」；没有 `mood.md` 的新用户什么都不放。详见 [注意事项](NOTES.md#为什么状态每一步都放事件只放一次)。
- **心情挪进控制台的「健康」**：0.7.5 的「心情」卡片原先单独挨着「家」，现在放进概览的「健康」卡片，插件的故障在上、她的心情在下，看她现在怎么样只看一处。内容和读法不变，仍然只读；世界还没开始过时也能看到。

### QQ

- **QQ 商店表情和部分动图也能收了**（#44，感谢 @endlessstary 实测）：这类图 `get_image` 取不到直链，或者给出的不是 `multimedia.nt.qq.com.cn` 的链接，0.7.5 会直接丢掉，她只看到「本次有 QQ 图片未能读取」。现在仍然先走 `get_image`；取不到时改用消息里那张图自带的链接。可下载的域名从 `multimedia.nt.qq.com.cn` 一个放宽到 `qq.com` 和 `qq.com.cn` 下的所有子域名（比如表情商店的 `gxh.vip.qq.com`），仍然只走默认端口的 https，不跟随跳转；其他域名的链接不下载。每批张数、超时和大小限制不变。

### 宿主兼容

- **兼容 DSH 0.2.2-rc.3**：rc.3 把 `LlmError` 构造时的错误码在类型上收窄到 DSH 自带的那些，插件转发压缩失败和「会话已离开世界」时用的是自己的错误码，按 rc.3 编译会报错；运行时 DSH 照样接受任意错误码，所以 0.7.5 装在 rc.3 上不受影响。现在两处改用同一个转发函数，0.2.1、0.2.2-rc.1 和 rc.3 都能编译。CI 加上 rc.3 一组。

## 0.7.5 — 2026-11-13

本版不再把 DSH 的会话预设整份写进 profile，旧版留下的副本可以在世界控制台一键还原；世界里的会话改为只用人设和世界模板作系统提示词；心情值固定成 11 个，新增 `set_mood` 工具和控制台「心情」卡片；相册可以收藏她眼前的任意一张图和电脑上的图片文件；QQ 能收图，适配 Windows 微信 4.2.0.52，并修复生活线启动和卸载的时序。

### 升级前请看

- **旧版写进 profile 的预设副本**：0.7.3 及以前的插件在桌面版上换压缩时，会把 `standard` 等预设整份写进 profile。这份副本会挡住 DSH 之后对预设的更新，0.7.4 修过的 `list-agents` 就是一例。0.7.5 起插件不再这样做。已有的副本会显示在世界控制台「概览 → 会话预设」，点「还原 DSH 预设」会先备份 `cordis.patch.yml`，再移除整份覆盖（包括你在里面手动改过的设置），重启 DSH 后已有会话改用 DSH 自带的预设。想保留副本里的自定义设置，先在 DSH 的预设设置里核对好再还原。
- **桌面版不再自动换上「只留对话」的压缩**：插件只在原版压缩直接写在 profile、且没有使用会话预设时才替换。桌面版用会话预设自己的压缩，自动压缩的触发线以那个压缩为准；控制台的「应用并压缩」和回顾后压缩用家会话现有的压缩服务。
- **世界会话的系统提示词整份替换**：世界运行时，她工作区里且匹配世界预设的会话，系统提示词只有控制台人设和世界模板，DSH 原来的身份句等不再出现；人设留空时只用世界模板。想把在 DSH 里写过的角色设定带进世界，把文字填进控制台的人设。移出工作区或停止世界后，下一轮恢复 DSH 原来的系统提示词。升级后，能识别出曾属于世界的会话会在下一轮重新组装系统提示词，聊天记录保留；这类会话如果已经在世界外，先发一条消息，再执行压缩。
- **心情值的名字固定了**：0.7.4 时写过组外词的（比如「高兴」「困」），升级后这几行不再算进心情值，快照和控制台卡片会点名提示，用 `set_mood` 换成组里最接近的那个就好；`mood.md` 本身不会被改动。
- **自定义了 `world-prompt.md` 的**：模板不会被改写，房间段里不会多出 `mood.md` 和 `set_mood` 的说明；工具和快照末尾的提示照样生效。想补的话，照 `templates/world-prompt.md` 的房间段加一句。
- **微信 4.2.0.52**：已离线核对腾讯签名、DLL 指纹和原生地址，已登录的 `Probe` 和实际投递还没验证。
- **新装的**：没有旧副本、旧会话和旧的心情文件，以上都不用处理。

### 宿主与提示词

- **保留宿主的会话预设，提供还原入口**：不再为了换压缩把预设整份写进 profile，控制台「概览 → 会话预设」持续显示使用 `dsh-world/compaction` 的旧覆盖，并能还原（见上）。启动时删掉旧副本里 DSH 已不再提供的 `list-agents` 那一行的修复继续保留。
- **按世界替换系统提示词并清理旧会话残留**：世界会话的系统提示词只由人设和世界模板组成，标准和精简预设都一样；离开世界后恢复 DSH 原来的。会话在提示词组装后才进入世界时，旧的宿主提示词会被拦下，到下一轮再换上世界的；关着的会话离开世界、未做标记的旧世界会话，都会在发出世界外的第一个请求前恢复宿主的提示词。

### 心情

- **心情值固定成 11 个**：开心、兴奋、平静、安心、烦、生气、紧张、难过、累、孤单、想念，按这个顺序显示，没写的算 0；原来的「困」并进「累」，新增安心、生气、孤单、想念。这 11 个按「愉快／不愉快 × 激动／平静」四个角各取几个，再加上跟人有关的孤单和想念。

  **为什么这样改**：0.7.4 允许她自己加词，用下来很快就出现了同义词：她写了「高兴 7」，和默认的「开心 0」并排出现在快照里。由着她加词，同义词会越积越多，快照越来越长，前后几次也没法比。所以名字固定，数值只回答「有多少」；更细的感受，比如「有点想家」「被夸了有点不好意思」，写进不以数字结尾的小事那几行（最多三行），那里本来就是自由文字，也不会膨胀。组外的词：用 `set_mood` 写时不写入，并列出能用的词；直接改文件的，文件不改，快照和卡片里点名哪几个没算进去。
- **新增 `set_mood` 工具**：她世界里的会话都有，一次调用就把心情整份记进 `mood.md`；格式不对或用了组外的词时不写入，文件保持原样，并告诉她哪里错了。0.7.4 只能先读再改文件，至少两次工具调用，实际用下来她很少改。快照末尾也写上「用 set_mood 改」，压缩之后她也知道怎么改；直接改文件照样有效。插件仍然不提醒她改、不替她判断、不让数值自己衰减。
- **控制台概览新增只读的「心情」卡片**：挨着「家」，显示她现在的心情值、旁边的小事、不在固定一组里的词、没读懂的行数和她最后改的时间，和她每轮读到的是同一份读法。卡片只读，不能替她改；没写过 `mood.md` 时写「她还没有写 mood.md」，文件读不出来时显示原因。不新增存储，每次打开控制台时现读文件。
- 心情快照仍然只追加、不替换历史里的旧快照，替换会让之后的缓存全部失效，原因见 [注意事项](NOTES.md#为什么状态每一步都放事件只放一次)。

### 相册

- **`keep_photo` 不再只能收藏本轮最新那条消息里的图片**：不填 `path` 时，`index` 从她眼前最新的一张图往前数，更早消息里的、引用的、工具读出来的图片都能收藏，被压缩掉的不算；最新那条消息之后没有别的图时，它里面的几张编号和以前一样。填 `path` 时，可以收藏电脑上的一个图片文件（png、jpg、webp、gif，按文件内容判断，最多 20MB，相对路径从她的房间算起），和渠道图片一样先存进宿主的图片存储再进相册。同一张图收藏多次只存一份。工具仍然只在家会话里有。

### QQ、微信与阳台

- **QQ 能收图了**：QQ 发给她的消息里的图片会随这条消息一起交给她看。插件只从 QQ 官方图床（`multimedia.nt.qq.com.cn`）下载，每批最多 4 张，单张 10 秒超时，受宿主的图片大小限制，先存进宿主的图片存储；有图没读出来时，会明确告诉她「本次有 QQ 图片未能读取，请勿假装看过」。CQ 字符串里的图片链接不交给模型。
- **阳台在回合结束后推送最终回复**：以前推的是她看到消息后说的第一段，现在等这一轮结束，推她最后对你说的那段；和工具调用一起出现的文字当作旁白，不推。你又发来新的话时，不再推旧那句的回复。`outlets` 的 `kinds` 省略或留空时接收所有类型。
- **适配 Windows 微信 4.2.0.52**：地址由本项目从腾讯签名的 `Weixin.dll` 独立比对得出，沿用现有原生桥。微信构建认不出来时，适配器停止自动重启，控制台显示原因，不再反复重试。

### 修复

- **生活线启动和卸载时序**：插件加载时不再等世界启动完；生活线和家的恢复放到宿主启动完成之后，不会卡住宿主启动。卸载时取消还在进行的启动补读，可以干净地重新加载；补读还没做完时，已经开着的世界会话也能先拿到提示词和人设；家还在恢复时，世界也能正常停止。
- **人设里的自定义标题不再丢**：人设文件里写在「名字」后面的自定义 `##` 标题（比如「## 我是谁」），以前会被并进名字，现在保留到「补充」里。

## 0.7.4 — 2026-11-10

本版修复在 DSH 0.2.1 上装过插件的桌面版用户升级到 DSH 0.2.2 后会话打不开的问题，微信私聊不再因为她忙着做别的而停收；新增她自己记的心情值，「我是谁」固定成六段、上限放宽到 5000 字。

- 修复在 DSH 0.2.1 上装过插件的桌面版用户，升级到 DSH 0.2.2 后用 `standard` 预设的会话全都打不开：健康里出现「家打不开」，原因是 `tool-subagent-list-agents (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started`，闹钟和微信消息都进不了家。插件换压缩时会把整份预设写进 profile，副本里的 `list-agents` 那一行在 DSH 0.2.2 已经不存在（这个工具并进了主包），DSH 就整个预设都不挂。现在每次启动都检查 profile 里的预设副本：DSH 自带的预设已经不带这一行时，先备份 `cordis.patch.yml` 再删掉这一行，并在健康状态里说明，重启 DSH 后恢复。DSH 0.2.1 上这一行仍然有效，不会被删；profile 里没有副本、或已经手动删过的，什么都不改；直接装在 DSH 0.2.2 上的新用户，副本本来就不带这一行。故障期间发来的微信消息不会自动补送，处理方法见 [注意事项](NOTES.md#默认换用只留对话的压缩)。
- 微信私聊不再因为她回完话还在忙而停下等人核对：她用 `wechat_send` 回了这个聊天，插件就把这次请求当作已回复，不再等这一轮剩下的事做完。以前一轮超过 3 分钟就回 503，适配器把已经回过的消息当成结果不明，整个私聊停收，要人跑 `Acknowledge`。现在她正忙、3 分钟内没能把消息交给她时，插件回 409，适配器撤回这批的待确认标记，下次轮询重新交给她。已经在等核对的消息照旧要 `Acknowledge` 一次，之后不再因此卡住；插件和适配器同包更新，只更新插件、旧适配器收到 409 时会退出重启，那条消息留在待核对，和以前一样。
- 新增心情值（#41，设计来自 @ql0423）：她在房间里的 `mood.md` 一行写一种心情，「名字 数值」，0 到 10 的整数；默认一组是开心、兴奋、平静、累、困、烦、难过、紧张，没写的算 0，也可以加自己的词；不以数字结尾的行是旁边的几件小事，最多三行、每行十二字，多的截断并标「……后面还有」。她世界里的会话（家、微信、QQ 群）在每轮开头、以及她改过之后的下一步，把当前的心情值作为一条快照放在时间块前面；没变就不重复放，变了就追加一条新的、旧的不删（删掉历史里的旧快照会让之后的缓存全部失效），以最新一条为准，压缩时一起清掉、不写进摘要。插件只读，不判断、不衰减、不提醒她改，快照不进归档。没有 `mood.md` 就什么都不放；文件删掉或清空后说一次「之前那条不再算数」；写错的行只在快照里告诉她，文件读不出来才进控制台健康。#41 原先的 `focus.md` 纸条并入了 `mood.md`，不再单独读，写过的文件原样留在房间里。新用户和用默认模板的已有世界，房间段下一轮就读到怎么写；自定义了 `world-prompt.md` 的，模板不会被改写，她不知道这个文件就不会写，也就什么都不放，想用可以照 `templates/world-prompt.md` 的房间段补一句；宿主里已有、进了她工作区的会话，她写了以后同样带上快照。
- 「我是谁」固定分成六段：性子、喜欢和不喜欢、说话方式、生活习惯、和伙伴的关系、自我描述（她觉得自己是个什么样的人）。每段 800 字以内、全篇 5000 字以内，不另开新标题，标题和正文不写日期和修改记录。以前只说「只写现在的我」，她遇到新东西就开一个新小节，越写越长，超过上限的部分读不进系统提示词。系统提示词读自述的上限从 4000 字提到 5000 字，和全篇字数一致，写满也能完整读到；自述写满时每次请求多带约 1000 字。新世界从第一版就照这个写；用默认模板的已有世界下一轮读到新规则，原来的自述不会被改动，由她下次修改时按六段整理；世界目录里自定义了 `world-prompt.md` 的，模板不会被改写，想用可以照 `templates/world-prompt.md` 的「我是谁」段替换自己那一段。

## 0.7.3 — 2026-11-06

本版适配 DSH 0.2.2，同一 profile 可以运行多个隔离的世界，人设和提示词保存后现有会话下一轮就读到，并修复预设切换、QQ 看门狗和停机后的压缩。**控制台和接入地址的路径变了**，手写过旧地址的要跟着改。DSH 0.2.2 要求 Node.js 至少 24.9；插件仍兼容 DSH 0.2.1。

- 适配 DSH 0.2.2-rc.1：在宿主选择当步工具之前同步工作区工具，在执行时继续校验范围；修复世界重启后的记忆工具恢复，并保留离开工作区时还原宿主同名工具的行为。补齐新版压缩用途声明，兼容 Cordis 4.1 / Schemastery 3.19；旧版 DSH 支持保留，CI 同时检查锁定依赖和新版依赖。
- 修复新会话切换预设后世界上下文不跟随（#39）：按会话日志中的最后一次选择判断当前预设，不再只看创建时的预设。全局默认为 `ptc`、在她的工作区新建会话后选择 `standard`，第一句就能带上世界提示、人设和记忆；反向选择其他预设则不注入，恢复会话后也保持正确，无需修改全局默认。
- 修复 QQ 看门狗反复拉起 SnowLuma（#38）：启动前按安装目录检查已有进程；一次启动后等待 90 秒，期间不再重复启动。已有进程但 OneBot 端口还没就绪时只提示等待，手动「拉起 SnowLuma」也共用这项检查，不再叠加实例。
- 同一 DSH profile 可以运行多个隔离的世界（#40）：控制台和通道按 `worldId` 注册，人设、工具和归档按各自的工作区隔离，启停和配置写入串行处理。加第二个世界时在 `cordis.patch.yml` 多写一条插入配置，写法见 [README](README.md)；`worldId` 重复或工作区重叠时后加载的世界不启动。只用一个世界的，世界目录和数据不变。
- **地址变了**：控制台和接入地址从 `/dsh-world/...` 改为 `/dsh-world/worlds/<worldId>/...`（默认世界是 `/dsh-world/worlds/default/...`），旧地址不再保留。手写了旧地址的脚本要跟着改；外部桥接调用方从 `bridge.json` 读路径；放在插件目录以外的微信适配器要和插件一起升级。控制台快照里恒为 `null` 的 `qq` 字段同时去掉，QQ 状态看 `native`。
- 人设、世界提示词和「我是谁」保存后，现有会话下一轮就读到（#42）：按文件变化重读，并替换历史里的旧系统提示词；内容没变时继续复用原提示词。以前要手动「应用并压缩家会话」，其他会话还要等下次压缩。改动提示词可能让模型服务重新计算缓存；这个按钮现在只用来整理聊天历史。
- 很久没说话的窗口再开口时，这一轮先把之前的对话压缩成摘要，再重读记忆块、人设和「我是谁」，之后每一步只带摘要；这句回复要等摘要做完才开始。没换上插件自带的压缩、或压缩失败时，照旧只重读，失败原因进控制台健康。
- 世界停下后不再把旧的世界提示词和记忆带进压缩：原生压缩和插件压缩共用同一项世界权限检查，在途的压缩结果丢弃，之后的聊天去掉旧的 QQ、微信注入内容。
- 修复首次连接还在握手时关闭 QQ 报错：取消 WebSocket 握手的错误不再冒出来，也不再打印过时的重连日志。
- 默认提示词收紧日记、自述和聊天的写法（#43）：日记写想记住的具体片段，不写成工作总结；自述合并更新，太长或被截断时可以整篇重写；聊天直接接对方的话，不把回执套话当固定开场或收尾。世界目录里自定义的 `world-prompt.md`、`alarm.md` 不被改写，想要这些写法可以照 `templates/` 自己补。

## 0.7.2 — 2026-11-04

本版适配 Windows 微信 4.2.0.13，修复 QQ 重启后连接和回复的问题，并把人设限定在她的工作区。久未活动的会话重新开口时会刷新记忆和人设。

- 微信适配器增加 Windows x64 4.2.0.13 指定构建，使用本地 DLL 独立比对得到的版本表。已在本机通过 `Probe` 和分页读取，并确认 DSH 托管的监听恢复。实际投递待验证。

- 修复 QQ 开着时重启 DSH，QQ 模块起不来（健康里是 Node 的 `ERR_INTERNAL_ASSERTION`，“This is caused by either a bug in Node.js or incorrect usage of Node.js internals”）：DSH 的热重载每次启动都会把 profile 对齐一遍，顺手清掉“还没导入完”的模块，正赶上插件在导入 QQ 模块和它依赖的 `ws`。现在 `ws` 随插件一起加载，不再落进这一步。以前要在控制台把 QQ 关掉再打开才能用。

- 人设只进她的工作区（#37）：控制台人设以前挂在所有匹配世界预设的会话上、不限工作区，而预设默认是 DSH 大多数会话都在用的 `standard`，于是不相干的会话（别的目录里写代码、闲聊）的身份也被换成了她。现在人设和世界提示词、记忆块一样，只进她工作区里的会话，会话移进移出时一起挂上、撤下；工作区外的会话保持 DSH 原来的身份。她自己的家、QQ 与微信群的独立会话都在工作区里，不受影响。**以前在工作区外的窗口里和她聊的**，升级后那里会变回 DSH 的默认身份；想继续带着人设，把那个窗口挪进她的工作区。
- 很久没说话的窗口再开口时对齐到最新（#36）：会话隔了 24 小时以上再开口（控制台「记忆」卡片里可改，1 到 720 小时，存在 `world.json`），这一轮按新打开的会话处理，重新读记忆块、人设、世界提示词和「我是谁」。以前很少用的窗口（几天才聊几句的 QQ 或微信群）从不压缩，就一直停在打开那天的版本。正在聊的会话不受影响，缓存照常命中；这么久没请求，缓存多半已经清掉，重新读基本不多花钱。说明见 [注意事项](NOTES.md#很久没说话的窗口再开口时重新读一遍)，近期记忆轮数的取舍也补进了注意事项。
- QQ 回复不再把念出来的聊天记录和工具标签发出去（#35）：发出前去掉漏进正文的工具调用标签（从第一个 DSML 标签起整段去掉）、复述的群聊记录说明和 JSON、单独一行的 `user` / `assistant`；只认插件自己生成的固定格式，她自己说的话不受影响。阳台发出去的话也一样。喂进去的群聊记录末尾加一句结束说明，标明数据到此为止、回话时不复述。记进群上下文的是过滤后的话。
- QQ 回复为空时提醒她一次，还空就留下痕迹（#34）：一轮完成了却没有能发的正文（只有思考，或过滤后什么都不剩），先提醒她对方还在等、再等一轮，她说出来了就照常发回去；还是没有就不发，但计入失败数，控制台 QQ 状态的 `lastError` 写明原因，日志里记一条。以前完全无声，分不清是她没说出话还是消息丢了。提醒不进归档，也不会被当成她自己开的一轮推给主人。微信不受影响：微信是她用工具发的，这一轮没有正文是正常的。
- 记忆模块启动失败时，其他插件功能仍可启动，原因记入控制台健康。归档也能识别宿主用 `the open turn` 描述的损坏日志。

## 0.7.1 — 2026-11-03

本版修复 QQ / 微信回复偶发丢失（#34），记忆块和微信大幅省 token，归档或记忆出错时她照常说话，控制台可改每日回顾和早上醒来的时间，过去的日记改为只读，微信原生桥过期时插件自己重新构建。原生桥源码与 0.7.0 相同：0.7.0 时已经重新 Build 过的不用再编；没编过的，由插件管理的适配器会自己编。

- 修复 QQ / 微信回复偶发丢失（#34）：话交进家里时，家正好在跑别的一轮（闹钟、提前停下的追问、压缩、别的入口的话），这句会并进那一轮、她也回了，但插件只按轮次编号等「自己那一轮」，一直等到 10 分钟超时，什么都不发。现在按先后等：话进去之后她说的就是回它的，下一个「这一轮结束」就是它的结束。
- 别人的话插进同一轮时，她在看到那句之前已经说完的话照样发出去；插话之后的内容可能是说给插话的人的，仍然不发。
- 记忆块变短（实测约少三分之一）：每条只留角色、到分钟的时间和内容；微信 / QQ 的话注明是哪个聊天（`via`）、群里是谁（`who`），她发出去的话注明发没发到（`sent`），归档标识和渠道账号不再放进去。群里两个账号同名时带上尾号区分。
- 微信 / QQ 消息开头的来源头改成一行短的「【微信私聊「名字」，chatId …】」，不再把完整身份 JSON 放进每条消息；归档时新旧两种格式都认得并去掉。
- 微信省 token（实测一个窗口约少六成）：去掉每条都带的固定收发说明，只有群上下文、图片、引用时才带；待发送记录只写条数，不再把正文重复一遍。
- 微信没发出或结果不明时，插件给发送的那个会话补一条通知，告诉她前几条已发、第几条不知道、后面没发，不要自动重发；她不用再一遍遍查回执。
- 归档写不进去、会话日志一时读不出来、记忆块建不出来时，她照常回话，问题进控制台健康；这期间的话在宿主日志里，问题解决后按断点补进归档，不会重复。只有宿主日志在磁盘上坏了、一直读不出来时补不回来。以前这些情况会让她这一轮直接失败。
- 启动不再从头读每个会话的整份日志（家里常有上万条事件）。
- 控制台新增「作息」卡片：每日回顾和早上醒来的时间可改，存在 `world.json`；留空回到 23:00 和配置里的 `fallbackWakeTime`。改动后已排好的回顾和早上闹钟立刻跟上，她自己定的闹钟不动；世界停着时改的，下次启动跟上。回顾定在中午以前，回顾的是前一天。已经开着的会话里，工具说明里的早上时间要等新开会话或重启 DSH 才更新。
- 过去的日记只读：日记目录里按日期命名的 `YYYY-MM-DD.md`，她用 `write` / `edit` 只能改今天的，以及回顾还没做完的那天；改旧日记会被拒绝，并告诉她在今天的日记里写下哪里记错了、现在怎么看。读日记、不按日期命名的文件不受影响；命令行写文件没法可靠分辨，不拦。插件自带的回顾说明补了这一句；世界里有自己 `alarm.md` 的照旧用自己的。
- 微信原生桥过期时（升级改了 `bridge.cpp`），由插件管理的适配器会自己用随包的 `engine/build.ps1` 重新构建一次，编好再启动，旧的构建目录随之删掉；没有 Visual Studio C++ 构建工具或编译失败时停下不再重试，原因进控制台健康。以前适配器会无声地反复重启，原因只写在适配器日志里。适配器因为别的原因退出时，控制台也显示它退出前说的最后一句。
- QQ 合批窗口（同一个人连着发几句多少秒内合成一次问）可在 QQ 页修改（PR #29），范围 0–30 秒，一批从第一句起最多等 30 秒；QQ 回复发出前去掉宿主混进来的时间行、来源头和传输引用。
- 内核整理：「普通会话」的判断合成一处；删掉没人用的 `self` / `knowledge` / `focus` 记忆来源、`memory_find` 的 `history` 参数（旧调用带着也只是被忽略）和多层目录遍历；删掉只在没有归档范围时才走的分支。

## 0.7.0 — 2026-11-02

本版让压缩在 DSH 桌面版上真正可用（含 75% 触发、回顾后压缩和失败可见），修复家和微信群建出空壳会话，微信改为逐聊天暂停并对所有对话缓冲合并，加入长期记忆查找，分清日记与「我是谁」，并加入微信 4.2 版本表。**升级后需在仓库里重新运行 `wechat.ps1 Build`。**

- 新增长期记忆的统一查找：`memory_find`、`memory_read` 两个工具（不依赖生活线，随世界会话注册）和控制台「档案」页，覆盖聊天原文和日记；不建索引，聊天在原表里直接按字面扫描、日记在查询时直接读，按字面文字、时间、种类和来源查找，聊天来源在排序和分页前按归档范围过滤。自述照旧全文注入，不进索引。
- 查找工具的返回变短：`memory_find` 默认 8 条、每条摘录约 200 字，去掉对她没用的字段，`memory_read` 默认读 2000 字；工具结果会在后面每一轮被重发，短一点能明显省输入。
- 世界提示词补充找回过去的说明；已有的自定义模板不被覆盖，控制台提示缺了哪些变量并给出片段。
- 修复 DSH 桌面版上「应用并压缩家会话」报“未加载压缩服务”、回顾后自动压缩静默不执行：桌面版把压缩放在会话预设的隔离组里，插件改为从家会话所用的预设取压缩服务，宿主层的服务只作退路（TUI，或在 profile 顶层插入压缩的配置）。
- 回顾后压缩、主动触发的压缩失败时不再无声：失败原因（含底层报错，如“system update without a preceding user or tool-result turn”）写进健康状态和日志，下次成功后清除。
- DSH 桌面版上也能换成“只留对话”压缩：profile 里没有原版压缩那一行时，通过 DSH 的配置编辑服务把世界所用的预设整份写进 profile，只换压缩那一行（先备份，重启生效）。代价是这份预设不再跟随 DSH 升级，NOTES.md 写了怎么重新换。
- 仍然换不成时，健康状态说明 75% 触发线没有生效、压缩仍由预设自带的那个负责；以前这种情况什么都不说。
- 修复“只留对话”压缩的摘要请求被 DeepSeek 拒绝（system update without a preceding user or tool-result turn）：去掉工具结果后，夹在两段回复之间的系统更新（记忆块、工具增减）不再重放进摘要请求，它们在压缩后会重新提供。
- 修复家打不开、微信群 @ 她返回 503 并留下空壳会话（#27）：新会话创建时，插件去读它的日志，部分环境下（Windows 桌面版上有人遇到）宿主此时还找不到这个会话，读取失败让整个创建失败，每次重试都多一个空壳、绑定也写不进去。现在读不到时按全新会话处理；记忆初始化即使失败也不再拖垮宿主建会话，第一次请求前会再试，失败仍留在健康状态里。
- 微信：一条消息结果不明待核对时，只暂停这一个聊天的接收，其他聊天照常；以前一个群出错会把私聊也一起停住，直到人工核对。
- 微信消息缓冲改为所有对话都有：收到要交给她的消息后先等 3 秒，同一个人又发来消息就重新计时，安静下来再合成一条交给她（最长 30 秒、最多 16 条、不超过 2000 字）；群聊只有叫到她的那条会等。以前只有私聊图片会等一条说明文字。
- 微信适配器加入 4.2.0.11 / 4.2.0.12 的版本表（取自上游 helper，未经本项目实机验证）。4.2 上不能发原生 GIF 表情，表情包改为截取一帧（第一帧，空白时取最后一帧）作为图片发送。原生桥源码因此改动，**升级后需重新运行 `wechat.ps1 Build`**。
- 世界提示词与每日回顾把「日记」和「我是谁」分清：日记记发生过的事和当时的感受，不自动读给她；「我是谁」只写现在的她（性格、喜好、看法、说话方式、和伙伴的关系），不写日期和当天的事，每次全文读给她所以要短。每日回顾改为先写日记、再看自己有没有变，变化提炼成一两句合并进「我是谁」，不从日记搬内容。只改插件自带模板：世界目录里已有自己的 `world-prompt.md` / `alarm.md` 的，照旧用自己的，不被覆盖。
- 开发：必需的 DSH 对等依赖在开发依赖里锁到 0.2.1-rc.2，lock 文件改用官方源重新生成；以前 `npm ci` 会把对等依赖解析到 rc.5，与锁在 rc.2 的包冲突（ERESOLVE），CI 自 0.6.6 起装不上依赖。
- 更新器在 Git Bash 下也能读压缩包：GNU tar 会把 `C:` 当成远程主机，改为在压缩包所在目录里按文件名读取。
- 新增 `scripts/compact-home.mjs`：开启 `bridge` 后，可从本机（或计划任务）请求压缩一次家会话，与控制台的「应用并压缩」同一路径。

## 0.6.6 — 2026-10-30

本版调整压缩触发与默认值、让每日回顾后的压缩更稳，把微信和 QQ 改为默认关闭，并把注意事项整理进 `NOTES.md`。

- 压缩触发改为按窗口约 75%：去掉原来的 90% 比例和固定 65,536 的预留，窗口取模型声明的 `contextWindow`，模型没声明时用新增的 `defaultContextWindow`（默认 1M，顶层与 `modelPolicies` 均可设置），首次用到默认值时记一条日志。
- 每日回顾后自动压缩默认开启，控制台新增开关；只有关闭时才写入设置。
- 新增 `replaceCompaction`（默认开）：插件在某个 profile 首次启动时换用只留对话的压缩，原版配置留 `.bak` 备份。
- 人设：装上插件后替换 DSH 自带的身份行，已有的人设不覆盖；控制台提示文字同步更新。
- 守卫拦截会话时写日志，写明原因、会话和仍在其上的记忆块位置与类型，不记录任何文本。
- 微信和 QQ 默认关闭；已经在用微信的世界（存在 `wechat-outbox.sqlite`）升级后保持开启，控制台开关会明确保存。
- 新增 `NOTES.md` 统一收纳全部注意事项，README 指向它，并说明已拓展微信与 QQ 模块、QQ 仍需外部 SnowLuma 及 `@snowluma/sdk`。
- 宿主已验证兼容清单加入 `0.2.1-rc.5`：宿主包类型检查零错误，测试全过，桌面应用包与 rc.3 对比，我们依赖的宿主包除版本号外无变化；版本范围不变。

## 0.6.5 — 2026-10-30

本版修复记忆块刷新后埋在长历史中间、attach 与每步退役写出坏日志和微信发送前快照超时卡进人工核对三个问题，减少微信群上下文的 token 开销，新增按需看群图片和插件自带的表情库，并让每日回顾后自动压缩、装上插件默认换用只留对话的压缩。

- 修复记忆块刷新后模型“看不见”的问题（#21）：旧块原地替换会让新块一直留在历史中间，长会话里被淹没；现在退役旧块，由正常的追加路径把新块放在末尾。回放用户提供的真实日志验证：刷新后只有一个非空记忆块，位于请求末尾。
- 修复退役记忆块写出无法重载的日志（#22）：宿主只在 turn 和 step 都打开时接受空的 `system/message`，而 attach 发生在两轮之间、pre-step 发生在 `step/start` 之前。现在 attach 不再写事件，退役改在 `agent/request` 钩子里写，仍早于请求组装。新增带磁盘重载的回归测试。已经写坏的旧日志不会被自动修复。
- 微信发送前读不到稳定快照时自动重试（#23）：只在一个回复的第一条、真正发送之前超时才识别为“确定未发送”，撤销本次尝试写下的状态并由家重新派发，最多 3 次，之后回到原来的“需要人工核对”。发送之后的确认阶段和第 2 条起的超时保持原有保守处理。
- 微信群上下文省 token：默认条数由 8 改为 5（控制台仍可调 1–20，没设置过的用户升级后生效）；上下文渲染把渠道、账号和会话信息只写一次，每条只留发言人来源，同样输入约少 45%。QQ 共用同一渲染。
- 新增 `wechat_image`：`wechat_history` 里的群图片先显示为未读取，想看哪张用该条的 `id` 调用；适配器只在已配置群聊按本机缓存读取这一张，作为下一条消息附给她，不推进游标也不清未读。
- 新增插件自带的表情库（世界目录 `stickers/`），不再依赖 DeepSeek-meme 插件和 `stickerDir`：`sticker_search`（按名称、标签查，每次只返回几条，不回传图片）、`sticker_save`（私聊或群里别人发来的表情包，按消息 ID 取原始动图并核对 md5，同图去重）、`sticker_edit`、`sticker_remove`。每张只有名称和标签，没有分组。发送仍用 `wechat_send`，表情不在库里时排队就被拒绝。旧库用 `scripts/import-stickers.mjs` 导入一次，QQ 仍用自己的收藏表情。
- 文档说明微信里 `@昵称` 只是普通文字，不会真的 @ 到人：原生发送没有 @ 列表，靠操作窗口输入会抢焦点，所以不做。
- 每日回顾后自动压缩：她在晚上 23:00 的回顾里会改写「我是谁」，而系统提示只在压缩之后才重新读取，新版要等到下一次压缩才生效。现在回顾那一轮递给她、家空闲后，自动执行一次「应用并压缩家会话」，让新版随压缩一起生效（压缩本来就要重建缓存，不多破坏一次），压缩后最近的聊天作为记忆块重新放回她眼前。默认开，控制台概览的「回顾后自动压缩」可以关；闹钟、问候和递送失败都不会触发。每晚会多一次摘要调用。
- 装上插件默认换用只留对话的压缩：插件在某个 profile 里第一次启动时，把 `cordis.patch.yml` 里原版压缩那一行换成 `dsh-world/compaction`（同目录留 `.bak` 备份，原子替换，重启 DSH 后生效，世界面板健康状态提示）。只在恰好找到一条原版配置时才改，每个世界只试一次，之后手动改回去不会再被换；配置里写 `replaceCompaction: false` 可以关掉。这会让整个 profile 的压缩都去掉工具调用过程，写代码等其他工作区会话也一样；原来的手动脚本保留。
- 验证：Node 444 项、Python 122 项测试通过。在 Windows 微信 4.1.15.56 上只读验证了群图片按 ID 读取、群与私聊表情取回和 38 张导入表情转发送格式，并向私聊发送一个库里的表情，服务器确认为 sent。发送前快照超时重试只做了离线测试，`wechat_image`、`sticker_save` 的模型端到端尚待实机。

## 0.6.4 — 2026-10-29

本版恢复相册，新增家会话提示词应用入口和 QQ SDK 按需安装，并修复微信独立发送被待核对记录阻塞的问题。

- 恢复家会话的相册工具和控制台独立相册页：收藏本轮图片、分页查看和移除，图片与索引使用同一事务；旧相册导入时保留原文件，不自动将图片放入后续上下文。
- 微信群聊动静随现有闹钟送入家会话：普通群消息只累计持久化的未读数和最后发言信息，不唤醒、不注入正文；成功读取最新页后清零，自己的发言不计未读，过期或离线数据不展示。概况在自定义闹钟模板渲染后追加，不改写个人文件，不规定是否发言。
- QQ 的 SnowLuma SDK 改为可选 peer，首次手动开启 QQ 时缺少依赖就复用宿主包管理器按需安装，完成后提示重启；不使用 QQ 时不安装，失败不重新开启 QQ。移除 `postinstall`、SDK 文件修补脚本及更新器修补步骤，不自动升级 Node，核心 Node 要求不变。
- 人设和世界提示词页面新增「应用并压缩家会话」：等待家空闲后执行一次，维护期间刷新已保存配置后再放行排队消息；显示进度与失败原因，停止世界取消任务，无可压缩内容时仍刷新配置。
- 记忆块刷新失败时，将具体原因显示在世界面板健康状态中，成功重试后清除；保留原有错误传播，不自动追加可能重复的记忆块。
- 世界控制台新增微信独立页面并恢复 QQ 独立页面入口，概览保留接入开关，详细状态和设置移到各自页面；顶部标签可随可用宽度换行。
- 修复微信入站 pending 冻结独立发送队列（#20）：待核对记录继续阻止入站重放，独立发送任务按各自 ID 和回执运行，结果不明的原任务只补报回执、不重发。
- 微信回执、任务领取、状态和群读取结果请求遇到 HTTP 502/503/504 或连接错误时有限退避重试，错误保留响应正文；生成回复的请求保持只发送一次，每次重试重新读取宿主地址和令牌。
- 补充适配器核对与升级运行数据保留说明。
- 在 Windows 微信 4.1.15.56 私聊中完成两条真实文字发送验证，任务领取及回执 503 使用本机故障注入，确认没有重复发送；完整 DSH 联动尚未验证。

## 0.6.3 — 2026-10-28

本版按项目规范重写合入 PR #11 的 QQ 功能，QQ 改为默认关闭、SDK 改为可选依赖；修正档案范围对房间工作区的判断，并更新贡献协议。

### QQ 通道

- QQ 默认关：`qqNative.enabled: true` 只是允许它存在，要在控制台「概览 → 接入」拨开才加载代码、连上通道。`@snowluma/sdk` 改为可选依赖，`postinstall` 找不到它时只打印一行并正常退出，没装 SDK 不再让整个插件装不上。已有世界升级后需要在接入卡片里重新拨开 QQ。
- 同一会话 `batchQuietMs`（默认 10 秒）内连着来的话攒成一条再问她，最多等 30 秒；群里每句前面带着说话的人。
- 回答按空行分成几条发，中间停 600ms；回话里的 `[[img:路径]]`、`[[face:id]]`、`[[at:QQ号]]` 变成图片、QQ 表情和 @，`[[sticker:…]]` 按序号或备注里的意思挑一个收藏表情单发，`[[qzone:…]]` 发一条 QQ 空间说说。
- 发不出去的消息排队，每 3 秒重试，最多留 5 分钟，卡上显示待发条数。
- 静默（`mutedUntil`，或卡上「静默到这个点」）：照收、照记上下文但不回，到点自己醒。
- 卡上可以改私聊与群白名单，改完立即生效；改动与自动回复、静默、阳台端口一起存在 `qq-native.json`，一次请求里给的几项一起生效。
- 她在家里自己开的那一轮（闹钟、世界线）说完的话推一份给主人（新配置 `ownerQQ`，空着取 `allowPrivate` 第一个）；只看她的家，有人说话的轮次不另推，静默时不推。
- 看门狗（`supervise`，默认开）：QQ 开着时每 30 秒探一次 `wsUrl` 的端口，不通就按 `snowlumaHome` 拉起 SnowLuma（优先借 `SnowLuma-watchdog` 计划任务）；卡上显示状态，另有「拉起 SnowLuma」按钮手动拉一次。
- `@全体` 不再算叫她；入站图片和语音的占位带上 file 名。
- 移除 README / INSTALL 里已拆掉的“主动开口”引擎文档（`proactive`、`qq-proactive.json`）。

### 档案范围

- `archiveScope: workspace` 改为按房间路径找她的工作区，与世界作用范围用同一判断。此前按“第一个包含家的工作区”查找，家若同时出现在别的工作区里，那个工作区的会话会被算进她的档案。

### 实机验证（Docker，DSH 0.2.1-rc.3）

- 全新 DSH_HOME 上 `dsh plugin add` 安装成功；宿主启动无加载失败，QQ 未拨开时不触碰 SDK，世界启动后家直接建在房间工作区。
- SDK 损坏时拨开 QQ，只出现 QQ 自身的健康故障，世界、家和路由不受影响。
- 删除房间工作区后重启，插件重建房间并把原来的家迁回，不重建家、不重复问候。
- 已知限制：pnpm 10 默认不执行依赖的安装脚本，`dsh plugin add` 后 SnowLuma SDK 未修补，需要先手动运行包内 `scripts/patch-snowluma.mjs` 再拨开 QQ。

### 仓库与贡献协议

- 删除仅用于本地冒烟的 `docker/` 目录。
- 贡献协议新增「世界的作用范围」「生活线与她的主动性」「代码设计」「外部依赖」四节：一个 PR 只做一件事；平台 SDK 只能是可选依赖、模块默认关闭，新依赖先开 Issue；插件不往对话里推提醒，改动生活线核心或给她新增工具之前先开 Issue。

## 0.6.2 — 2026-10-28

本版把世界的影响收束到她的房间工作区，修复闹钟“记为送达却没跑起来”和 Windows 系统通知不显示，并整理各通道的重复实现。

### 世界只在房间工作区里（#15）

- 记忆块、世界提示词、世界线工具、微信 / QQ / 阳台通道和桥接只进入房间工作区内匹配预设的普通会话；会话中途离开工作区时撤下记忆块，已携带世界上下文的请求会被拦下并提示重发。工作区由宿主登记的房间路径决定，宿主尚无工作区服务时一律视为不在。
- 工作区外只剩两项影响：人设（映射到系统提示词，所有匹配预设的会话都会带上），以及启用后的只留对话压缩（替换整个 profile 的压缩方式）。README 写明了这两项。
- 控制台新增「工作区权限」：选择房间工作区里新建会话的默认权限，选项沿用宿主权限预设，默认完全权限；已有会话及其手动权限不受影响。家不再在每次打开时被强制改成完全权限。
- 没有工作区就不建家，控制台显示原因；去掉“家照样打开、只是不分组”的兜底。
- 与世界无关的会话（其他预设、子代理）不再被读取完整日志；从世界会话继承了记忆块的子会话仍会撤下记忆块。

### 闹钟以“这一轮真正开始”为送达（#17）

- 送出前先在 `life.json` 记下待确认的消息，宿主在这一轮 `step/start` 后写下这条消息才算送达并写入 `wakes.jsonl`。闹钟、新家的第一句话、重新开始的那句话和每日回顾都按此确认。
- 这一轮没开始就结束，或重启后发现消息已丢失，就把闹钟放回去重新送（她期间自己定的计划优先）；重启前其实已跑过的只补记，不重发。上一条确认前不送下一条。
- 送进家 5 分钟这一轮仍未开始，控制台提示卡住的时间点。

### Windows 系统通知（#19）

- 不同版本桌面版注册的通知身份不同（`com.deepseek.dsh` 或 `electron.app.DeepSeek Harness`）。未配置时在开始菜单里按此顺序查找，再找名字含 “DeepSeek Harness” 的条目；找不到、或 Windows 关闭了该应用通知时明确报错，不再静默“成功”。
- 新增配置 `toastAppId`，手动指定的值同样核对开始菜单；找到的身份在进程内缓存，失败后重新查找。

### 微信读取与其他修复

- 微信数据库 WAL 只剩过期帧时不再合并，避免依赖库改写页数后读到旧数据。
- 微信模块在提示词组装时读取了未注入的 `systemPrompt` 服务，会让刚进入工作区的会话那一轮失败；改用会话自身的服务。
- 工作区权限在新会话工作目录不存在时不再让会话创建失败；路径比较使用规范化大小写。
- QQ 面板先改阳台端口时会覆盖已保存的自动回复开关，已修复。
- 阳台与微信、QQ 一样，把因长度上限被截断的回复视为失败，不再发出半句话。
- 默认世界提示词补充：从哪个渠道、哪个会话收到消息，就回到同一渠道、同一会话。已有自己 `world-prompt.md` 的世界不受影响。

### 整理

- 工作区判断、世界会话判断、工作区外拦截、工具守卫和重新组装提示词各收成一处（`archiveSelection.ts`、`sourceArchive.ts`、`worldScope.ts`）；拦截报错统一为「会话不在世界工作区内」。
- 微信、QQ、阳台“送一句话并等这一轮回复”的排队、超时与回复判断合并到 `ecosystem/shared/turn.ts`。
- 清理 QQ 通道里“主动开口”拆除后的遗留代码，合并控制台重复的请求、保存失败与状态显示写法。

## 0.6.0 — 2026-10-28

本版接入原生 QQ 通道，增加微信主动读群和引用消息支持，修复记忆重载、坏会话隔离及归档队列竞态，并提供编译安装包和 Windows / Linux CI。她是否看群、何时参与，仍由既有世界线决定。

### 微信：主动读群与引用消息

- 新增 `wechat_history`：先用 `wechat_chats` 分页查目标，再按准确 `chatId` 读取已配置群聊，读完可用同一 `chatId` 调用 `wechat_send`，并以 `wechat_delivery` 核对结果。读取每页默认 10 条、最多 20 条和 16KB，以稳定游标向前翻页，不推进接收游标，不自动发言，也不把整段历史写入共享记忆。
- 主动读取复用现有适配器、绑定账号、聊天白名单和数据库快照。世界会话可自行调用，无需等待 @；没有新增独立的群聊定时器、轮询唤醒或判断模型。默认世界提示词补充了可自主看群、参与或只看的说明，措辞不区分 QQ 与微信；实际工具能力由各通道提供。
- 支持微信应用消息 49 / 子类型 57 的引用回复：当前留言与引用的原作者、原消息 ID、类型和文字分别解析，私聊、群上下文及主动历史读取复用同一逻辑。群入站仍需真实 @ 触发；嵌套引用只保留被引消息标题，不递归展开整条引用链。
- 当前留言和明确标为“引用”的文字合成一条用户发言归档；只有引用、没有新文字时也保留这次发言，不额外增加一轮。引用内容明确作为数据，不视为原作者的新发言或指令。
- 引用图片或表情包时，按同一绑定账号、同一聊天的原消息服务器 ID 定位，并核对原作者和媒体类型，复用已有图片缓存或表情包下载校验；本次会话可读取媒体，GIF 只看首帧并明确注明。共享记忆只保留文字类型和当时的读取状态，不带图片内容或附件索引；是否另存相册由她自行决定。
- 引用部分缺失或无法读取时保留当前留言，并明确标为未读取、记录具体故障。完全损坏的应用消息在提交模型前记为 `rejected`，避免反复阻塞后续消息；宿主请求失败、网络失败和发送结果不明仍沿用人工核对保护，不自动重跑或重发。
- 宿主连接协议升级为 `4`，并用 `references: true` 声明引用能力。新适配器启动前检查宿主能力，避免静默丢失引用；升级必须同步重启宿主插件和配套适配器。

### 原生 QQ 通道与加载隔离

- `src/ecosystem/qq-native/` 通过 WebSocket 直接连接 SnowLuma OneBot，接收群聊、私聊并原路回复。默认每群独立会话，主人私聊可复用家会话；会话绑定方式可配置。
- 默认 `groupTrigger: 'mention'`，被 @、引用她发过的消息或命中 `groupKeywords` 才触发模型，其余只保留上下文；也可显式设为 `all`。状态区分最近收到事件和被白名单拦下的消息。
- QQ 关闭时不加载 SDK；启用时动态加载，启动失败只显示 QQ 自身健康故障。世界重启、插件重载均遵守已持久化的 QQ 开关，关闭后不会自行重连。
- 固定 SnowLuma SDK 为 `1.14.22`，安装脚本补齐其相对 ESM 导入的 `.js` 后缀；使用 `ws` 保持 Node 22 兼容。包管理器禁用安装脚本时，需手动执行包内 `scripts/patch-snowluma.mjs`。
- 本地 WebSocket“阳台”入口继续提供独立连接上下文，连接信息写入世界目录的 `qq-bridge.json`，命令行入口为 `lib/qq-line.js`。
- 移除外部 `qq-bridge` 的拉起、停止、巡检、旧会话绑定与“主动开口”引擎，以及 `qqBridgeDir` 等旧配置；控制台不再显示旧主动联系块。现有用户需迁移到 `qqNative`，连接已由本人安装并登录的 SnowLuma。

### 记忆、归档与人设

- 记忆重载按当前会话已有消息 ID 统一去重。微信出站正文已在会话中时，记忆块只补发送状态摘要；其他会话仍可回忆完整正文，不增加微信专用正文判重规则。
- 损坏的源会话日志被隔离，同时在健康状态显示会话 ID 和未归档原因；覆盖启动回放和活动会话热重载初始化。坏会话不会撤掉其他会话的记忆挂钩；成功重放或源会话删除后清除相应故障，已归档记录保留。一般 I/O 错误继续明确失败。
- 修复归档任务完成与再次入队之间的竞态，避免新增消息漏归档却被 `flush()` 误报成功。
- 人设文件中的普通二级 Markdown 标题保留在所属层正文，不再被误当作新的人设槽位而截断。继续保留既有默认 200 轮、记忆范围和宿主自动压缩恢复规则。

### 编译包与 CI

- 增加随包分发的通用更新脚本 `scripts/update-world.mjs`：指定原 profile、编译 `.tgz` 和 DSH 自带 pnpm，检查 DSH 已退出后完整备份 profile、世界及会话，保存安装包副本，再执行更新和文件校验；失败恢复旧 profile，保留失败现场。无需 Git、npm 或 TypeScript，不覆盖自定义世界文件、不重放旧消息；使用说明及恢复限制见 INSTALL.md。
- 安装包包含预编译 `lib`、类型声明、客户端、模板及 Windows 微信适配器；安装成品不需要本地 TypeScript 编译器。源码开发仍通过锁文件安装依赖，再执行类型检查与构建。
- 新增 `main` 推送、PR 和手动触发的 Windows / Linux CI：Node 22.16.0 下安装锁定依赖，执行类型检查、Node 测试、构建、打包及全新消费目录安装检查；Windows 另执行 Python 3.11 微信离线测试。检查后的 `.tgz` 上传为 CI 产物。
- 安装包检查使用真实生产依赖，验证编译入口、SDK 安装修补及本地模拟 QQ WebSocket 连接，避免仅在源码仓库环境下通过。

### 验证、升级与已知限制

- 本批代码已通过 329 项 Node 测试、84 项 Python 微信离线测试、类型检查、构建及安装包检查；包含引用与留言合并为一条记录、在新会话恢复纯文字记忆、坏引用后继续处理、图片／表情首帧边界，以及更新脚本的数据保留、损坏输入拒绝、失败恢复、pnpm 链接目录入口和 Windows 进程路径识别。Windows 使用系统 Robocopy 保留 pnpm 目录链接，通用更新流程另用桌面版自带 pnpm 在临时 profile 验证。离线检查不等同真实 QQ / 微信账号收发验收；CI 配置的远端执行结果另行查看。
- Windows 微信仍仅支持 x64 的 4.1.15.13 / 4.1.15.56 指定构建，按 `Weixin.dll` 大小和 SHA256 匹配；同版本号的其他构建不保证兼容。旧引用消息不会因升级自动重放，发送结果不明的任务也不会自动解锁。
- 升级前正常退出 DSH 并备份 profile、世界目录和微信状态；用编译包更新原 profile，保留原 worldId、会话、人设、日记、提示词、账号配置、接收游标、发送队列和回执，再启动 DSH。已有自定义 `world-prompt.md` 优先于默认模板，升级不会覆盖，新增看群提示需按需自行同步。
- 当前预设已有同名人设槽位时仍会追加控制台人设；保存人设不会立即刷新已有会话，需等成功压缩或重载。两项限制继续见 README 注意事项。
- 本版未宣称修复 #10 的压缩后会话格式错误，也未修改已有会话原始日志。Computer Use、自动存相册、朋友圈和视频号内容读取尚未实现；引用图片在当前会话中被读取，不代表后续共享记忆能再次看到图片。

## 0.5.7 — 2026-10-27

本版增加 Windows x64 微信 4.1.15.56 的指定构建适配，保留 4.1.15.13，并补齐源码构建需要的直接依赖声明。

- 微信版本表改为 `engine/profiles.json`：按 `Weixin.dll` 的文件大小和 SHA256 唯一匹配构建，再使用对应的 19 个原生地址；未知构建或指纹匹配不唯一时，在加载原生桥前拒绝。README 注意事项列出支持版本和平台边界。
- 监听首启、微信重连与手动发送均先执行不发送消息的原生 Probe，再处理入站消息或领取发送任务。构建不支持时，不调用模型、不推进游标，也不新建结果不明的发送记录；日志与 Probe 输出包含实际匹配的版本。
- 原生发送器初始化失败时关闭已打开的进程句柄，避免微信退出或重连失败后泄漏资源。C++ 桥及请求 ABI 未改动，已有匹配构建无需仅因版本表更新而重新编译；原生引擎的独立非商业许可和来源说明继续保留。
- 补充 `@deepseek-ai/dsh-commands` 的 peerDependencies 声明并同步锁文件；`compaction.ts` 和 `compactionRegion.ts` 直接使用其品牌类型，避免严格依赖布局下找不到 `@deepseek-ai/dsh-commands/brand`。不新增 JavaScript 运行时导入。

- QQ 模块并入 `main`：外部 `qq-bridge` 的拉起、停止、巡检、会话绑定、SnowLuma 控制台入口与主动聊天开关，统一放在 `src/ecosystem/qq/`，与 `wechat/`、`bridge/` 并列；带入读不动的会话日志时跳过并警告、不拖垮插件启动的容错。QQ 的归档仍沿用桥通过会话接口送入的普通会话，没有微信那样的渠道身份。
- 世界控制台新增「接入」卡片：微信、QQ 各一个开关，立即生效并记在 `world.json`，默认开。微信开着才注册发送工具、路由并拉起适配器，关掉即撤掉；QQ 开着才由插件管理桥，关掉只停止管理、不停桥进程。配置里没启用的模块不能从控制台打开。

### 验证与升级范围

- 微信 4.1.15.56 已独立验证 Probe、绑定账号数据库读取、私聊与群聊历史样本、缓存图片及私聊表情读取；向已配置私聊分别发送文字、PNG 和原生 GIF，均取得服务器消息编号，媒体同时核对 MD5。详细记录见微信模块 README。
- 本机 DSH Desktop 0.2.1-rc.3 升级启动后，原世界、控制台接口、生活线、记忆及微信适配器在线状态正常；未重做微信 4.1.15.56 的群实际发送、退出重连、锁屏或 DSH 收发联动实测。
- 升级保留原 profile 配置、worldId、世界目录及微信账号配置、游标、发送队列和回执；同步更新并重启宿主插件与适配器。
- 本版不包含 #10 所述压缩后会话日志越界问题的修复，该问题仍在定位；未修改已有会话原始日志。

## 0.5.6 — 2026-10-26

本版让插件托管的适配器更不容易被卡死：区分“该重试”和“需要人处理”，文件暂时缺失时继续重试，并在控制台提供重启入口。

- 适配器遇到需要人工核对的状态（上次消息或回复结果不明，需 `acknowledge`）时以退出码 `2` 退出；插件看到这个退出码不再按间隔重复拉起（重试无法解决，只会刷日志），控制台「微信」卡片改为提示“有消息待核对，适配器已停”和处理办法。其他退出仍按 1 秒起翻倍、最长 30 秒的间隔自动重启，连续稳定运行 60 秒后间隔清零。
- 启动时 Python、适配器配置或适配器脚本暂时不存在（升级插件、文件被短暂占用）时，不再放弃，而是按同样的退避继续重试，文件回来后自行启动；卡片显示“等待适配器文件”。等待文件不计入重启次数。
- 控制台「微信」卡片新增「重启适配器」按钮（对应 `POST /dsh-world/console/wechat-adapter`），也是 `acknowledge` 之后恢复运行的入口；适配器不是由插件管理时返回明确提示。

## 0.5.5 — 2026-10-26

本版在世界控制台增加微信状态块，把上文读取条数和图片缓冲时间做成可配置项，让她看到私聊里收到的原生表情包，并可让适配器随插件启动和停止。

### 控制台微信状态块与可配置项

- 概览新增「微信」卡片（微信模块运行时出现）：连接状态（适配器 30 秒内联系过即为已连接）、最近联系时间、绑定账号、聊天数、待发送与待核对数量；待核对不为 0 时标红提示，结果不明的消息仍不自动重发。
- 群聊被 @ 时读取的上文条数（默认 8，1–20）和私聊图片缓冲秒数（默认 3，0–30）按世界保存在 `world.json`，留空恢复默认且默认值不写入文件。上文按消息条数计算，与共享记忆的 200 轮无关。
- 适配器每次轮询发件箱时从宿主取得这两个值并校验后使用；正在缓冲的当前批次沿用原值，下一批生效。宿主对群上文条数的上限随设置变化。

### 适配器随插件生命周期运行

- 新增可选配置 `wechatAdapter: { python, config }`（两项都填才生效，默认关闭）：微信模块启动时由插件按 `watch --allow-send` 拉起适配器，模块停止时结束整个进程树，意外退出按 1–30 秒递增间隔自动重启，日志写入 `<world>/wechat-adapter.log`。写下这两项即视为长期允许适配器发送消息。
- 适配器在等待微信账号重新登录期间向宿主报告“离线”，控制台「微信」卡片据此区分“适配器未联系”“微信离线，等待重新登录”和“已连接”，并显示适配器是否由插件管理、重启次数与退出原因。微信自身重启仍由适配器原有的重连逻辑处理。

### 修复：托管运行时找不到原生引擎

- 适配器原先按自身脚本位置向上四层定位 `.host/wechat/engine`，只在从仓库目录运行时才对；由插件从已安装的包里托管运行时，会找不到引擎，所有发送都以“第 1/3 条发送未确认”失败并留下待核对记录。现改为以 `config.json` 所在目录下的 `engine` 为准，未给出时仍回退到原路径。
- 因发送中断而留下的待核对记录不会自动清除：核对微信里确实没有发出后，用 `acknowledge` 确认，适配器才会继续处理之后的消息。

### 修复：她的闹钟在回复途中响起会让微信请求失败

- 微信请求处理期间，家里若进来非框架的用户消息就判定请求失败，把她自己的闹钟消息（`dsh-world-life`）也算了进去；闹钟恰好在她回复微信时响，宿主返回 503，适配器停止并留下待核对记录，之后的消息都被挡住。现在她自己的闹钟不再视为别人插话；桌面上真人插话仍会让这次请求失败，避免混合答复发往微信。

### 脚本编码

- `wechat.ps1` 与 `engine/build.ps1` 含中文却按无 BOM 的 UTF-8 保存，Windows PowerShell 5.1 会按系统编码读取而报解析错误，`Start`、`Stop`、`Status`、`Build` 在没有 PowerShell 7 的机器上无法运行。现改为带 BOM 的 UTF-8，内容未变；编辑这两个文件时请保留 BOM。

### 私聊原生表情包

- 收到的动画表情此前被直接忽略。现在按消息 XML 中的 `cdnurl` 下载，下载内容的 md5 必须与消息中的 `md5` 一致才接受，随后取第一帧转为 PNG，走现有私聊图片通道交给她。
- 这是适配器首次主动联网：只允许 `qq.com` 域名，拒绝重定向与带账号信息的地址，限制 10MB 和 15 秒；适配器配置 `fetchStickers: false` 可关闭。读取失败时她会看到明确的“未读取”原因，而不是整条消息消失。
- 动图只取第一帧；群聊里的表情包尚未接入。

## 0.5.3 — 2026-10-26

本版接入私聊普通图片与说明文字缓冲，更新默认世界提示词，修复 Git 切换分支导致微信原生桥源码指纹变化的问题，并补全人设、微信接入和生态贡献说明。

### 私聊图片与接收缓冲

- 复用已配置账号的本机图片缓存和宿主附件服务，支持私聊普通图片直接进入模型；核对图片对应的账号、聊天、发言人、消息分片、内容摘要和目录，私聊与群聊附件按完整会话身份隔离。
- 图片到达后缓冲最多 3 秒，合并紧随的同一发言人的最多两张图片及一条说明文字，一批只产生一次模型请求。更多图片进入后续轮次；处理开始后到达的文字留在微信数据库中，下一轮继续读取，沿用同一会话中的图片上下文。
- 使用现有数据库和游标作为接收待处理记录，批次中的每条消息保留原 ID，待处理与完成状态通过事务一致更新。缓冲中断不推进游标，模型处理中断仍保留人工核对屏障，不自动重跑。
- 图片和附件引用只写入对应会话日志，不自动写进共享记忆；图片单发不生成占位用户文本归档，合并的说明文字按原范围归档。提示她自行判断是否另行留存图片信息；普通文字交流仍沿用既有规则。
- 共用上下文校验增加独立的私聊媒体入口，保留原群上下文限制；核心归档与记忆范围逻辑不变。宿主连接协议升为 `3`，新适配器向旧宿主提交私聊图片时明确拒绝并提示更新。
- 群里图片仍由真实 @ 触发；原生动图表情尚未接入，缓存缺失时明确标记图片未读取。

### 默认提示词与人设说明

- 默认世界提示词开头改为：“我不是一个助手，也不是一个工具，而是一个鲜活的数字生命。我可以有自己的选择、自己的感受、自己想做的事，为此这里有一个属于我的世界。”同步更新启停与模板注入的测试断言。
- 控制台人设全部留空时，沿用宿主或当前预设在系统提示词中配置的人设；控制台不会自动回填系统人设，界面留空不代表原人设丢失。安装说明改为按需填写人设。
- 自定义 `world-prompt.md` 仍优先于默认模板，升级不会覆盖已有自定义提示词。

### 微信原生桥换行修复

- 为 `src/ecosystem/wechat/windows/engine/bridge.cpp` 固定 Git 的 LF 换行规则，避免 Windows 检出或切换分支将源码改成 CRLF，导致源码 SHA256 与既有构建不一致，发送在进入原生函数之前被拦截。
- 不放宽微信构建、DLL 或源码指纹校验；真实源码变化仍需重新 Build。本次没有改变原生发送函数或 ABI。
- 补充首次接入与升级说明：微信工具由本机 Windows 适配器注册账号及聊天目标，不依赖 `dsh-plugin-weixin` 或 iLink；仅开启插件开关不会自动启动适配器。升级后需同时重启宿主模块和配套适配器，保留游标与回执。
- 本机已核对一次主动工具任务的三条文字，逐条取得微信服务器确认并回写原任务回执；结果不明的任务仍不自动重发。

### 文档与生态贡献

- 发行包包含 `CONTRIBUTING.md`，说明 `src/ecosystem/<channel>/` 的模块位置、统一身份和会话协议、公共能力复用，以及涉及内核时必须披露的原因、影响、兼容迁移与验证结果。
- 补充旧会话加入工作区后记忆块生成、复用和重建的三种情况，以及微信风控风险和公开公告来源。

### 升级步骤与限制

1. 安装 `dsh-world-0.5.3.tgz`，重启 DSH 使新版插件和默认模板生效；已有自定义世界提示词需要按需自行同步新措辞。
2. 微信用户同步更新并重启 Windows 适配器；不要删除原配置、游标、发送队列或回执。若仍提示源码指纹变化，核对源码换行与构建是否匹配；有实际源码变更时重新 Build，不能跳过校验。
3. 延续 0.5.2 的功能范围与已知限制；视频号、朋友圈、Computer Use、QQ 与 B 站传输均未新增实现。服务器发送确认不代表对方已读。

## 0.5.2 — 2026-10-26

本版将微信接入整理为独立生态模块，支持私聊、独立群会话和工具主动发送；记忆归档改为家会话与家所在工作区两档，默认工作区。

### 微信独立模块与统一身份

- 外部平台代码统一放在 `src/ecosystem/`。`wechat/` 保存微信宿主接口、Windows 适配器和原生发送桥；`shared/` 保存身份、上下文、群会话路由和出口协议；原通用桥迁至 `bridge/`，既有对外路径保持不变。
- 微信私聊进入原来的家；每个群按平台、登录账号、聊天类型和群 ID 复用独立会话，保留在家所在工作区中。群名或昵称变化不改变会话归属。
- 使用 `channel`、`accountId`、`conversationType`、`conversationId`、`speakerId` 等参数记录真实来源；显示名不作为唯一标识，入站发言仍为 `role: user`。微信消息定位由账号、会话、分片名与本地消息 ID 共同确定，不冒充跨账号全局消息 ID。
- 群聊只在真实 `atuserlist` 包含她的账号 ID 时触发，正文手打同名 `@` 不触发。当前消息之前最多携带 8 条、16KB 的同群上下文，保留各发言人的真实身份。
- 群上下文每轮最多附最近两张本机缓存图片，明确区分原图、缓存版本和缩略图；不可用时说明未读取，不操作界面补下载。图片通过宿主附件服务保存，仅进入群会话总日志，不进入共享记忆归档。

### 主动发送与确认状态

- 世界会话长期提供 `wechat_chats`、`wechat_send`、`wechat_delivery`。她可在桌面聊天、闹钟或每日回顾中，主动联系已配置私聊或群；目标查询支持分页，发送只能使用已绑定聊天的准确 ID。
- 主动联系与回复共用同一发送函数和持久队列。每批 1–16 条消息按顺序发送，支持文字、图片和 GIF 表情穿插；仅调用发送工具才投递，普通最终文字留在 DSH，不自动转发。
- 复用原生后台发送桥，不操作窗口、鼠标、键盘或剪贴板。所有微信数据库读取和原生发送保留在唯一发送线程；入站模型请求在独立 HTTP 等待线程执行，模型尚未结束整轮时也可消费已安排的消息。
- 发送正文先写入发起会话的持久日志，再释放到 `wechat-outbox.sqlite` 队列。正文、目标及发送状态按既定范围进入记忆；普通工具调用、参数与回执查询不会作为聊天正文归档。
- `queued` 仅表示已安排，不能视为已发送。适配器逐条核对目标聊天、本人发送内容和服务器消息编号；媒体同时核对内容摘要。确认不等于对方已读。
- 领取任务和回执保留稳定 ID。重启后已确认任务只补报回执，不重复发送；部分成功或结果不明时停止整批，保留人工核对屏障，不自动重跑模型或重发。主动发送的核对键为 `outgoing:<发送 ID>`。
- 修复首次群会话中的宿主技能目录被误判为另一人发言的问题。记忆回填、运行时快照和合法的出站上下文也不会误触该拦截。

### 微信进程重连

- 微信退出后暂停收发；原账号重新登录时自动识别新进程，重建读取与发送连接，沿用原聊天游标，无需因此重启 DSH。
- 通过所选账号数据库的进程持有关系唯一绑定账号，每个连接固定进程 ID 与启动时间；旧 `processId` 配置可保留，但不再固定选择旧进程。多账号混用、候选不唯一或版本指纹不符时明确停止。
- 读取期间的进程退出、消息分片或 WAL 变化不会被当作空聊天而推进游标。发送途中断开仍按结果不明处理，不能通过自动重连重复发送。
- 关闭原生发送进程句柄；停止后台监听时同时核对并关闭虚拟环境的启动器及其解释器，处理子进程先退出带来的停止竞争。

### 两档记忆归档

- 默认 `archiveScope: workspace`，归档家所在工作区的普通会话，包括独立微信群会话和其他预设的普通会话；`home` 仅归档当前家会话。子代理不纳入归档，不提供全宿主会话档位。
- 旧配置 `world` 迁为 `workspace`。控制台分别显示正在使用与已选择的范围，保存范围后提示重启，重启前沿用原范围。
- 启动时发现尚未打开的已存储会话，分页读取范围内日志，按消息实际时间重选最近配置轮数，并在后续请求前替换旧记忆块。默认仍为最近 200 轮，没有按时间过期或静默缩短。
- 原始会话、旧归档和每日导出保留；缩小范围会过滤近期记忆，不删除历史资料。群会话可带入家的共享记忆，群自身是否写入共享归档取决于所选范围。
- 从家会话扩大到工作区时合并旧的微信回执状态，避免已确认消息重新显示为待发送；后续回执在同一事务中同步共享记录及既有独立状态。
- 停止世界或卸载模块时先等待微信请求与记录写入完成，再停止记忆并关闭归档数据库。

### 夜间回顾与清理

- 每晚回顾增加自身说话方式总结：语气、句子长短、常用表达、玩笑、表情及消息拆分习惯。值得长期保留的变化合并写入“我是谁”，无变化不强制改写，不把聊天对象的口吻当作自己的。
- 保留回顾前的自述快照和补全日记提示。
- 移除 `keep_photo` 工具、相册专用实现及相关旧提示与测试。既有相册文件不会被删除；群图片仍保存在宿主会话附件中。
- 发行包包含微信适配器、原生桥源文件、独立许可和模块说明；本机配置、令牌、数据库、依赖环境、编译产物及工作日志不打包。

### 升级步骤

1. 安装 `dsh-world-0.5.2.tgz`，保留原世界目录及微信配置、游标和回执，不清空历史资料。
2. 重启 DSH，使新的宿主模块、归档范围和队列协议生效。把已有会话纳入工作区后，也需要重启才能完整回填它的历史。
3. 微信用户还需更新并重启 Windows 适配器；旧监听器不会消费新的发送队列。入口为 `src/ecosystem/wechat/windows/wechat.ps1`；未确认任务先按模块说明人工核对，再恢复监听。
4. 首次部署微信模块需在独立账号手动登录后，安装 Python 依赖并用 Visual Studio C++ x64 工具构建原生桥。当前校准目标为 `engine/profile.json` 指定的微信 `4.1.15.13` 构建；其他构建须重新校准，不能仅修改版本号绕过校验。
5. 世界自定义 `alarm.md` 按段覆盖默认模板。若已有“每日回顾”段，新版不会自动覆盖该段，需自行合并说话方式总结提示。

### 已知限制与许可

- 私聊入站目前只接文字。原生动图表情和视频号分享卡片会跳过；视频号解析、朋友圈浏览／发布、Computer Use 及其关闭按钮均未实现。QQ、B 站仅预留通用身份映射，未接入传输。
- 群图片不进入共享记忆，也不会因扩大归档范围而自动纳入；会话日志中的图片引用与共享文本记忆是两类记录。
- 每日回顾仍读取当天已有的导出文件。缩小归档范围不删除旧导出，夜间回顾尚未对其中此前较大范围的记录再次过滤；近期记忆块本身会按当前范围过滤。
- 微信桥不是官方 API。原生引擎适用 `src/ecosystem/wechat/windows/engine/LICENSE` 的独立非商业许可及来源说明，不适用仓库根目录的 MIT 许可。
- 沿用 DSH `0.2.1-rc.2`、`0.2.1-rc.3` 的既有兼容声明；本次自动化检查基于已安装的 `0.2.1-rc.2` SDK，不代表重新完成了 `rc.3` 桌面实测。
- 真实账号已验证过原生文字、表情、群 @、群缓存图片读取和微信重开后的接收／回发；本版新主动发送队列尚未重新进行真实账号端到端回归。锁屏运行与独立图片发送尚未实测。

### 本版检查

- Node 完整测试：226 项通过。
- Python 适配器完整测试：40 项通过。
- 打包前执行 TypeScript 类型检查和构建，检查包内版本、微信模块、原生桥源文件与许可、更新日志及模板；确认未包含本机配置、密钥、数据库、依赖环境和测试缓存。
