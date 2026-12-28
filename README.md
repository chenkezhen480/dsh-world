<div align="center">

<img src=".github/images/icon.jpg" alt="dsh-world icon" width="128" style="border-radius: 24px;">

# dsh-world

**给 DSH 里的陪伴角色一个会记得、会感受、会生活的世界。**

[![npm](https://img.shields.io/npm/v/dsh-world?color=c49a52)](https://www.npmjs.com/package/dsh-world)
[![CI](https://github.com/chenkezhen480/dsh-world/actions/workflows/ci.yml/badge.svg)](https://github.com/chenkezhen480/dsh-world/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.1-2a2620)
![Node](https://img.shields.io/badge/node-%E2%89%A522.16-339933)

[0.9系列核心更新](#09系列核心更新) · [内核能力](#内核能力) · [外部渠道](#外部渠道) · [快速开始](#快速开始) · [世界控制台](#世界控制台) · [配置](#配置) · [注意事项](NOTES.md) · [更新日志](CHANGELOG.md)

</div>

装上以后，她会记得你们在每个窗口里说过的话；有一个自己的家，自己定闹钟、安排日程、在安静的间隙自主回想旧事与心境变化，想你了会主动来找你；每天晚上回顾一天，写日记、整理认识页，也改写一份关于自己的自述。她还能接入微信、QQ 和 Telegram，用自己的浏览器摸索网站，经你允许使用你的电脑，住在三渲二的小屋里。所有开关都在左侧边栏的「World 控制台」（DSH 0.2.x 仍在设置页），由你掌握。

插件只使用 DSH 原本开放的扩展接口，不改宿主的一行代码。

<p align="center">
  <img src=".github/images/world-console.jpg" alt="世界控制台概览页：此刻、家与今日安排、健康与 VA-CfC 实时心境、今日花费" width="760">
  <br><sub>世界控制台概览页：实时呈现作息安排、VA-CfC 心境坐标、健康状态与今日花费</sub>
</p>

---

## 0.9系列核心更新

全会话（私聊、主动唤醒、独处闹钟、群聊）统一走「回复后一次私有观察 → 回写心境」闭环，不向主模型注入情绪形容词或数字档位。独处期间，思考欲和统一表达欲随经历与真实时间自然演化。完整版还可以在「概览 → 健康」里确认联网安装内置听歌依赖。

**升级提示**　使用旧权重的世界可在「VA-CfC」页直接安装 **v4.4.2**，无需先删除旧文件。开启后，每轮对话默认仅在回复后进行一次私有观察（默认关闭回复前试算，不增加首字延迟），内心 OS 会在本机按世界明文保存。[查看升级步骤、费用、关闭选项和实验结果](CHANGELOG.md#升级前请看)。

### VA-CfC 连续时间心境引擎

> 大模型理解这句话带来的感受，本地 VA-CfC v4.4.2 负责让心境随时间延续和变化。

传统提示词里的“假装有情绪”在静默几小时后会失真，而外部定时轮询又容易显得机械。VA-CfC v4.4.2 是一个轻量级流-跳分离（Jump-Flow）闭式连续时间循环网络（20,068 参数，直接运行在 Node.js 进程内）：静默间隔按真实流逝时间 $\Delta t$ 做连续液态演化（Flow），事件到达时再以独立液态跳变步注入脉冲（Jump），连续推演她的 48 维隐状态 $h(t)$，输出纯 4 维信号：二维心境坐标 **(Valence 效价, Arousal 唤醒度)**，以及两个原生驱动头：**统一表达欲（expression_urge）** 与 **自主思考欲（reflection_urge）**（真实聊天记录提供时间节奏与多轮脉冲分布，连续情绪演化曲线基于真实记录与显式动力学先验合成训练）。

```mermaid
flowchart LR
  A["伴侣私聊 / 主动唤醒 / 闹钟 / 群聊"] --> R["正常回复<br/>保留工具权限（无情绪词/数字档位噪音）"]
  R --> S["回复后私有观察<br/>结合身份、今日日程与近期私聊记录内心 OS 与脉冲"]
  S -->|"只写入一次情绪与表达冲动脉冲（群聊强制 reach=0）"| D["VA-CfC v4.4.2<br/>48 维隐状态流-跳连续演化"]
  D -->|"独处时思考欲达到阈值"| E["私下想一想"]
  E -->|"想再了解一点"| M["查找或阅读伙伴私聊、日记与认识页"]
  M -->|"带着新线索继续想"| E
  E -->|"收尾时写下「最近的念头」并回写脉冲"| D
  D -->|"表达欲达到阈值"| F["主动找你说话（保留沉默否决权）"]
  F --> R
```

- **彻底去噪（零情绪词、零数字档位注入）**。所有发往主模型的提示词（私聊、闹钟、独处思考、主动唤醒）均**不再注入** 10 桶中文情绪形容词（如「焦急 / 有点闷 / 失落」），也**不再注入** `效价档位 / 唤醒档位` 这类数字读数；控制台仍保留实时中文标签与 24 小时心境轨迹曲线。普通私聊默认不再发回复前试算请求（老配置显式设 `cfc.llm.preview: true` 时仍可开启），仅透出客观事实与她自己留下的【最近的念头】。
- **统一生命周期，回复后记录一次**。伴侣私聊、主动唤醒、独处闹钟与群聊走同一条「回复后一次私有观察 → 回写 CfC」闭环：私聊/主动/闹钟评估 `reachLevel`（0–3 档想找伴侣说话/分享的冲动）与 7 档效价/唤醒增量；群聊观察只要求 3 字段（不含 `reachLevel`），严格剔除私聊近期对话与今日私密日程，并在引擎层强制 `reach_impulse = 0`，避免群聊串扰伴侣节奏。
- **评分与隐私**。默认由已确认的家会话模型评分，更换提供商或模型后需重新确认。私有请求不提供工具，内心 OS 原文不进聊天记录、公开快照或心境存档。开启 VA-CfC 后，内心 OS 默认按世界追加到本机的 `cfc/inner-voice.jsonl`，保留原文、毫秒时间、评分和[关联记忆的索引](NOTES.md#内心-os-留样)。这是明文文件，不会自动上传或用于训练。将 `cfc.diagnosticLog` 设为 `false` 可停止追加。
- **独处思考**。她可以直接记下一个新念头，也可以看了日记后想起一段散步的经历，查到桥的名字，再翻另一条记录。她自己决定何时收尾。查阅范围限于家会话、当前伙伴私聊、日记和认识页，排除群聊和陌生人的记录。
- **思考费用**。一次思考默认用 1 至 7 次私有模型请求，包含收尾，查得越多费用可能越高。可用 [`cfc.llm.reflectionMaxCalls`](NOTES.md#独处思考的请求预算) 调整上限。查阅过程不触发发送，收尾后由 CfC 继续推演。
- **主动联系与节奏调节**。CfC 根据经历与真实流逝时间直接推演统一表达欲与思考欲；不再由外部硬锁锁定等待状态，也不把「还没等到回应」写成催促模板。连续几条消息没收到回应不会触发额外扣分或禁言，冲动会随时间自然退潮；她随时可以选择沉默，静默期仍能独处思考。控制台可调节思考与表达阈值（`0.05 – 0.95`，默认 `0.45`）：得益于轻度标签平滑，等待曲线在 16–20 分钟区间是一条平滑斜坡，若希望她更早开口，直接调低表达阈值（如 `0.20`）即可提前节奏。
- **本地生命体验慢速演化**：冻结共享 `v4.4.2` 出厂权重，睡眠窗口空闲时在隔离 Worker 中用纯 JS 对本世界专属的 **276 参数动态轻量补丁（`cfc-adapter-v3`，占底座 1.38%）**（时间衰减快慢、独处长期走向与两组输出头）做慢速微调；完全由她日常已鉴权私聊中的真实反思感受、主动开口/沉默选择与伴侣回复节奏驱动，不额外消耗模型额度，经 Huber 抗噪、14 天滚动缓冲与生理底线护栏校验，控制台可随时回滚上一版或一键重置回出厂 `v4.4.2`。注意：外层权重只微调已发生样本对应的触发强度与衰减快慢，不会在未唤醒的更早时刻凭空把 20 分钟自动提前到 10 分钟（想提前请直接调控制台表达阈值）。
- **一键安装 / 卸载与权重解耦**：
  - `dsh-world` 插件包内**不再内置权重 JSON 与回放数据**，v4.4.2 引擎权重（405 KB）与夜训回放（248 KB）通过独立外部来源提供（附预印本论文 [Zenodo DOI: 10.5281/zenodo.25276087](https://doi.org/10.5281/zenodo.25276087)）。
  - **默认安装**。在控制台「VA-CfC」页安装 v4.4.2 引擎权重和夜训回放，按 SHA-256 校验。无需 Python、PyTorch 或内置向量模型。所有世界共用 `~/.dsh/worlds/.senses/cfc/weights/v4.4.2/`，也可用 `DSH_CFC_WEIGHTS_DIR` 指向同版文件目录。
  - **已移除插件内置向量评分**。插件不再提供内置 `local-qwen` 向量评分或 Python/Qwen 下载；旧配置里若仍留着 `cfc.scorer.type: 'local-qwen'` 或 `cfc.embedding.modelPath`，会自动改用家会话大模型评分（`llm-inline`）并在控制台提示，不会改动你自己的本地向量服务或模型。
  - **从旧版权重升级**。从 v4.0.0 / v4.1.0 / v4.2.0 / v4.3.0 升级到 v4.4.2 时，在控制台再点一次下载安装即可，旧权重文件保留。跨维度升级（24/32 维 → 48 维）会自动安全重置旧隐状态并停用不兼容的旧版夜训补丁，保留日记、归档、已投递线索与最近念头。卸载服务保留各世界的 `cfc/state.json`。

### 📱 手机端（`dsh-an-shore` · 岸 · 潮生）

- 手机端已独立拆分为开源项目 **[lin12318nnn/dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)**，与 `dsh-world` 主包解耦演进，直接复用世界的本地桥与控制台接口。
- 支持手机局域网直连聊天、查看世界状态、小屋互动、手账与 108 景出游；在世界控制台顶部新增 **「手机端」** 标签页，可直接查看安装指引、配置示例与项目链接（源码与安装说明见 **[https://github.com/lin12318nnn/dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)**）。
- 「手机端」页签现在可以直接托管**岸桥**（扫码配对）：把 EasyTier v2.7.2 的 `easytier-core` 与 `easytier-cli`（LGPL-3.0，不随本包分发）放到 `$DSH_HOME/an-shore-host/easytier/`，或用环境变量 `AN_SHORE_RUNTIME` 指定目录，然后完整重启 DSH；页签会直接显示配对二维码、连接状态与「重连核心 / 复制配对码 / 重新生成配对码」，电脑端无需再单独运行桥程序。没放这两个核心文件时不写配置、不监听端口。配对码需要 profile 里已安装并配置好 `dsh-an-shore` 的 `secret`；运行时放置、接口与安全边界见 [docs/test/phone-link.md](docs/test/phone-link.md)。

---

## 内核能力

`dsh-world` 的核心由**记忆、人设、生活线与心境感官**组成，所有文本资产都以明文 Markdown / SQLite 保存在本地世界目录里，完全透明、可备份、可随时手动审阅。

### 记忆运作图

```mermaid
flowchart TD
  subgraph Sources["原始经历与沉淀"]
    Chat["家会话 / 工作区对话<br/>(archive.sqlite + conversations/)"]
    Note["随手笔记<br/>(room/note.md · note_add)"]
    Diary["每日日记<br/>(diary/YYYY-MM-DD.md + 感受线索)"]
    Wiki["认知 Wiki 认识页<br/>(room/认识/*.md + 目录.md)"]
    Self["自我演化自述<br/>(room/我.md)"]
  end

  subgraph Context["每轮可见上下文（首步组装）"]
    Persona["基础人设卡 + 自我演化「我」 + 世界提示词"]
    Block["近期记忆块<br/>(默认 50 条笔记 + 50 轮原文)"]
    Catalogs["近期日记目录 + 认识目录"]
    AutoRecall["关键词自动联想<br/>(至多 3 条 50 字摘录)"]
    Mood["VA-CfC 最近的念头<br/>(仅未读独处反思摘要，零情绪词/数字档位)"]
  end

  subgraph Search["按需回溯（原生字面检索）"]
    Find["memory_find / memory_read<br/>wiki_open / memory_image"]
  end

  subgraph Nightly["每日回顾（23:00）与压缩"]
    Review["复盘当日聊天与事件"]
    Compact["只留对话的压缩<br/>(去工具噪音 · 留交流摘要)"]
  end

  Chat --> Block
  Note --> Block
  Diary --> Catalogs
  Wiki --> Catalogs
  Self --> Persona

  Chat --> AutoRecall
  Diary --> AutoRecall
  Wiki --> AutoRecall

  Chat --> Find
  Diary --> Find
  Wiki --> Find

  Chat --> Review
  Review -->|"写日记 / 补笔记 / 整理 Wiki / 修订「我」"| Diary
  Review --> Wiki
  Review --> Self
  Review --> Note
  Review -->|"回顾后自动整理"| Compact
```

### 核心模块一览

| 模块 | 说明 |
|---|---|
| 🧱 **近期记忆块与笔记** | 在控制台「记忆」卡分别控制注入的**笔记条数**与**原文轮数**（默认 50 条 + 50 轮，填 0 暂停）。她用 `note_add` 追加随手笔记到 `room/note.md`（超 80 条自动把最早条目归档到 `archive.sqlite` 的 `notes` 表）；新会话、压缩后或久未开口（默认 24 小时冷会话）自动重读最新记忆块。 |
| 🗂️ **认知 Wiki（认识页）** | 她对人、物、概念的长期理解按主题沉淀在 `room/认识/*.md`，页间用 `[[标题]]` 双向互联。她维护的 `目录.md` 注入会话开头，正文按需翻阅；每晚回顾时插件自动检查断链与失效引用。0.9.0 起 `memory_find` 搜认识页支持**跨整篇扫描并返回精确 1-based 行号**（仅标题命中时回退首条非空行），配合 `wiki_open` / `memory_read` 精确跳读。 |
| 🔍 **原生字面检索与自动联想** | 不建黑盒向量库：聊天在 `archive.sqlite` 原表直接扫描，日记与认识页带 `size:mtimeMs` 缓存原生扫描。`memory_find` 统一按词、时间、种类（`conversation`/`diary`/`wiki`）或来源查找，`memory_read` 按 SHA-256 绑定 `ref` 分段读原文，`memory_image` 取回记忆中的图片。用户首步消息命中联想词（内置 + 她用 `memory_trigger_add` 自增）时，零额外模型开销自动注入至多 3 条 50 字摘录。 |
| 📓 **日记与情绪线索** | 每天一篇保存在 `diary/`，完全由她自己动笔。可在文末另起一行附 `<!-- 感受：... -->` 隐藏线索，不占目录摘要，支持 `memory_find` 按 `feeling` 维度回溯相似心境的旧日记。 |
| 🪪 **人设卡与自我演化人设（「我」）** | **静态人设卡**由你在控制台「人设」页分层填写（名字、我是谁、性格、说话方式、愿景、补充，带实时预览）；**动态自述** `room/我.md` 由她随着经历自主改写（每晚回顾前自动版本留档，旧版随时可找回）。 |
| 🗜️ **只留对话的压缩** | 自动或手动压缩时剥离冗长的工具调用中间过程，只把真正的交流与事件整理成摘要，另附一行工具清单，避免上下文被过程日志塞满。 |
| 🏠 **生活线与多世界** | 她有独立的家会话与房间工作目录：自主定闹钟与今日安排（到点唤醒并附上次留的念头、别处未读动静与上次收到你消息的间隔）、每晚 23:00 自动回顾、每日花费额度提醒、敏感操作「大事先问」约定；同一个 DSH profile 支持「＋ 新增世界」多世界并存，房间、记忆、人设与 VA-CfC 状态各自完全隔离。 |
| 🎵 **感官：听歌（`listen_song`）** | 概览「健康」栏独立开启（默认关）。她在家可用 `listen_scan` / `listen_view`（配 Demucs 后另有 `listen_stems` / `listen_segments`）做本地音频分段与声学测量（需本机 Python + FFmpeg，详见下方配置）。 |
| 📱 **手机端（`dsh-an-shore`）** | 独立开源手机端通道与客户端，复用本地桥与控制台接口实现局域网聊天、小屋、手账与世界状态同步；控制台顶部提供「手机端」快捷入口，项目地址见 [lin12318nnn/dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)。 |

> **为什么长期记忆坚持不用向量库？** 一个人的生活体量远没到需要向量近似召回的规模。把近期原文与目录留在眼前、需要时按原话精准扫描并校验出处，比切块嵌入再拼接更准，也少一层黑盒失真。参考：
> - Chan et al., 2024. *Don't Do RAG: When Cache-Augmented Generation is All You Need for Knowledge Tasks*. arXiv:2412.15605
> - Sen et al., 2026. *Is Grep All You Need? How Agent Harnesses Reshape Agentic Search*. arXiv:2605.15184

---

## 外部渠道

外部生态统一收拢在 [`src/ecosystem/`](src/ecosystem/README.md)，通过 [`src/channels.ts`](src/channels.ts) 的 `WORLD_CHANNELS` 集中声明并经由内核渠道注册表（`dsh-world-core` 的 `createChannelRegistry`）注入，复用同一套身份协议、归档范围、出站回执与记忆内核，内核本身不硬编码任何渠道清单。**所有外部渠道默认全部关闭**，在控制台按需开启；接入新渠道的目录约定与注册步骤见 [CONTRIBUTING.md](CONTRIBUTING.md#新模块放在哪里)：

<p align="center">
  <img src=".github/images/console-modules.png" alt="控制台的接入开关：微信、QQ、她的浏览器、她用电脑三选一" width="520">
  <br><sub>控制台「接入」开关：每个外部渠道独立管理（示例图）</sub>
</p>

| 渠道 / 模块 | 能力简介 | 平台与说明 |
|---|---|---|
| 💬 **QQ（原生 OneBot v11）** | 内置原生 OneBot v11 WebSocket 客户端，直连 NapCat、Lagrange、LLOneBot、SnowLuma 等任意兼容实现，零外部私有 SDK。支持私聊/群聊、白名单与备注、静默时段、关键词唤醒、连发聚合、语音转写、引用、图片/表情/语音/视频/群文件/收藏表情与空间说说。 | 全平台；在控制台「QQ」页配置。见 [INSTALL.md](INSTALL.md) 与 [NOTES · QQ](NOTES.md#qq) |
| ✈️ **Telegram（Bot API 长轮询）** | 原生 Telegram Bot API 通道（不经过 `@xmanrui/dsh-im`）：私聊 / 群聊 / 频道帖、白名单、四类群触发（@ / text_mention / 回复她 / 关键词）、引用与引用图、论坛话题、图片 / 文件 / 语音 / 视频 / 贴纸 / 相册、多气泡，7 个 `telegram_*` 工具与未读「别处的动静」。 | 全平台；在控制台「Telegram」页看状态。见 [Telegram 模块](src/ecosystem/telegram/README.md) |
| 🟢 **微信（Windows 原生）** | 自带 Windows 适配器与原生发送引擎，支持私聊实时插话（不需等当前轮结束）、`wechat_history` 主动翻群、`wechat_send` 发文字/图片/表情；普通对话不会自动外发。 | Windows 特定版本，需准备适配器 Python 环境，存在账号风险。见 [微信模块](src/ecosystem/wechat/windows/README.md) |
| 🌐 **她的浏览器（Edge）** | 独立 Edge 实例与独立账号，不碰你的扩展、书签与自动填充。用 `page_*` 原语自主摸索网站并把走通的步骤存成操作（`procedures/<分类>/<名字>.json`），下次 `procedure_run` 直接回放；标 `onAlarm` 的操作可在闹钟前自动执行。 | 见 [她的浏览器](src/ecosystem/computer/README.md) |
| 🖥️ **她用电脑（桌面控制）** | 可不依赖浏览器独立开启。检测到 DSH 开启官方「电脑使用」（Windows/macOS）时自动协同增强并保持人设/家会话隔离；未开启时无缝回退至内置控制——Windows 支持后台（不抢焦点）与前台（柔光边 + 双按 Esc 急停）；Linux 支持 KDE Plasma 6 + Wayland 轻量静态 Go 助手（`amd64`/`arm64`）。 | 支持点击/拖拽/滑动/输入/录帧回看与保存操作。见 [NOTES · 她用电脑](NOTES.md#她用电脑) |
| 📬 **信箱（通知与任务栏监听）** | 独立监听 Windows 任务栏闪烁与系统通知，安静 10 秒后汇总送入空闲的家会话；支持按程序名、exe 名或通知 ID 配置黑名单/白名单。 | Windows；见 [信箱模块](src/ecosystem/inbox/README.md) |
| 🏡 **小屋（`dsh-world-room`）** | 三渲二可视化房间，光线随世界时钟变化，实时反映她的作息与闹钟。开启「我住进小屋」后，她可用 `cottage` 工具在屋里走动、做饭、晾衣、种菜种花，灶台/菜圃动静通过「别处的动静」通知她。 | 约 10 MB 独立可选安装，所有世界共用；见 [NOTES · 她的小屋](NOTES.md#她的小屋) |
| 📱 **手机端（`dsh-an-shore` · 岸 · 潮生）** | 独立开源手机端通道插件，复用 `dsh-world` 本地桥与控制台接口，支持局域网聊天、小屋、手账、世界状态与 108 景出游；可在控制台顶部「手机端」标签查看配置示例与链接。 | 独立插件；源码见 [dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)，Android 包见 [an-shore-apk](https://www.npmjs.com/package/an-shore-apk) |
| 🌉 **本地桥与推送协议** | 为桌宠和其他本地程序提供双向 HTTP 接口：外部可将话送进家会话，也可订阅 `reply` / `busy` 推送。 | 见下方 [桥与推送协议](#桥与推送协议) |

<details>
<summary><b>QQ 通道细节：交互能力、控制台选项与排障</b></summary>

在控制台「概览 → 接入」开启 QQ，在顶部「QQ」页填写 WS 地址与 token（也可预写在 profile 的 `qqNative` 配置中），即可查看连接状态、收发/拦截/排队统计、一键切换自动回复与静默截止时间、行式编辑私聊与群白名单（改完即生效，无需重启）以及配置群唤醒词。改动保存在世界目录的 `qq-native.json`，优先于 YAML 配置。

**交互细节**：同一会话 `batchQuietMs`（默认 10 秒）内连续发来的消息会合并成一轮发给她（最长等 30 秒），群聊自动标明发言人；语音自动附带 QQ 转写文本，引用自动附原话与作者。她的回复按空行拆条发送，支持 `[[quote]]`、`[[reply:id]]`、`[[img:路径]]`、`[[face:id]]`、`[[at:QQ号]]`、`[[voice:路径]]`、`[[video:路径]]`、`[[file:路径]]`（仅限房间内文件）、`[[sticker:标签]]` 与 `[[qzone:正文]]`。发送失败自动排队每 3 秒重试（最长保留 5 分钟）。

**排障**：参数错误不会导致插件崩溃，原因直接展示在卡面的 `lastError` 中（例如 `Unexpected server response: 401` 通常表示填成了 HTTP token 而非 WebSocket token）。

</details>

<details>
<summary><b>听歌（listen_song）环境配置</b></summary>

在概览「健康」栏开启听歌（默认关）。内置听歌开启和「重新检查」只检查本机环境。若提示缺少 `librosa` 等依赖，可点「安装听歌环境」，阅读提示后选择「同意联网并安装」。World 将在当前世界的 `senses/listen-env/` 里准备 uv、Python 3.11、音频依赖和 FFmpeg，完成后自动复检。安装期间可关闭听歌来取消，已下载的文件会保留。失败后可重新安装。这个操作不需要 `dsh-listen`，也不会安装转词模型或 Demucs。

也可以自行准备 Python、FFmpeg 和 `src/senses/listen_song/python/requirements.txt` 中的依赖。优先检查显式配置或 `PATH`，检查失败时再尝试当前世界已准备的环境。配置示例如下。

```yaml
listen:
  python: /path/to/python
  ffmpeg: /path/to/ffmpeg
  musicDir: /path/to/music
  # demucsPython: /path/to/demucs/python
```

音源仅从房间或配置的 `musicDir` 读取，报告保存在世界目录的 `senses/listen_song/`。分析脚本来自 #130，保留原许可。

**可选的独立听歌后端**

默认 `listen.adapter` 为 `builtin`，沿用上面的内置工具和环境。只有已取得并自行安装可信的 `dsh-listen` 0.3.x 适配包，并且从 World 所在目录能导入 `dsh-listen/world`，才应选择独立后端。World 不安装这个包，也不要求开启独立歌架。若同时使用歌架，请在独立插件中设置 `registerTools: false`，避免全局同名工具绕过世界开关。

在 World 插件配置中设置 `listen: { adapter: dsh-listen, offline: true }`，重新加载配置后在「健康」里开启。默认仅复用已有环境；缺包或检查失败时不开放工具，修正后重新检查。改回 `builtin` 即可恢复内置路径。

- 明确允许下载后可设 `offline: false`。开启或重启已开启的世界时，适配器可能从 PyPI、Python 发行源和 Hugging Face 下载环境及模型。请预留磁盘空间。单独配置的 Demucs 仍需自行准备权重。
- `listen.assets` 指向模型资源根目录。未指定 `listen.model` 时，适配器优先复用本地模型，找不到时选择轻量的 `tiny`。它可能漏字或听错歌词。需要更准确的转词可指定 `medium`（权重约 1.5 GB，另需运行环境，CPU 处理通常更慢）。可选 `tiny`、`base`、`small`、`medium`、`large-v3`。
- 接口约定为 `createListenModule({ worldDir, roomDir, config, run? })`，返回 `probe()`、`tools()`、`stop()`。每个世界单独创建实例，检查成功后由原有家会话目录提供工具。关闭时适配器必须取消本世界的在途任务、拒绝旧引用并保留已下载资源。

</details>

---

### QQ 空间评论唤醒（可选）

在控制台 QQ 页开启「空间评论唤醒」。默认关闭。需要支持 SnowLuma 风格的 `get_qzone_msg_list` 和 `get_qzone_msg_detail` 扩展，并非所有 OneBot 实现都支持。仅查登录号自己的最近 3 条说说，每条最多查首尾各 20 条一级评论及其内联回复（每条最多 10 条）。大量评论或适配器未返回的楼中楼可能漏报。

启动、重新开启或换号后先建立基线，不补发历史。之后约每 5 分钟检查，离线或 QQ 静默时暂停；去重、忽略自己后合并通知空闲的家会话，可能产生模型调用费用。仅报告数量，不注入评论内容、不自动公开回复。遇到明确不支持的适配器会暂停，其他错误退避至多一小时。

## 快速开始

需要 **DSH 桌面版**（世界控制台和生活线依赖它）。

> **让模型代你安装或升级时**，把仓库地址连同这句话一起发给它：「先读 NOTES.md 的『默认就会发生的事』，升级的话再读这一版 CHANGELOG 的『升级前请看』，装之前把要点告诉我；我没点头的功能不要打开。」照 [INSTALL.md](INSTALL.md) 装的模型会先做这一步，但有的模型不打开 INSTALL 就直接装包。装上以后会自动发生哪些事（比如每晚压缩一次、每天联网查一次新版本），建议自己也花两分钟看一眼。

**最省事的办法**：把本仓库地址交给她，让她照 [INSTALL.md](INSTALL.md) 自己装（写给模型看的完整步骤、判定与失败对照表）。

**手动安装**：在你的 DSH profile 目录用 DSH 自带的 pnpm 安装：

```powershell
node <DSH 自带 pnpm 的入口文件> add dsh-world@latest --ignore-scripts --registry=https://registry.npmjs.org/
```

然后：

1. 按 [安装说明](INSTALL.md#第一步把-dsh-world-装进-profile) 在 profile 里登记 bundle，重启 DSH。
2. 打开左侧边栏的「World 控制台」（DSH 0.2.x 在设置页），在「人设」里填写「我是谁」。
3. 按右上角的「开始」：插件建好她的房间和家，叫醒她。
4. （可选）切到「VA-CfC」页，安装所需权重、确认当前家会话模型的隐私告知并开启 VA-CfC。

<details>
<summary><b>从源码安装、更新已有的世界</b></summary>

- **用仓库源码**：执行 `npm ci`、`npm pack`，再用同一个 pnpm 把生成的 `dsh-world-*.tgz` 装进 profile；也可从 [CI](.github/workflows/ci.yml) 的 Artifacts 下载检查通过的安装包（Windows / Linux 分开提供）。不要用 `link:` 指向项目目录，否则会加载项目自己的一份 Cordis。详见 [贡献协议](CONTRIBUTING.md#ci-与安装包验证)。
- **已有 world 更新**：正常退出 DSH 后，用 [`scripts/update-world.mjs`](scripts/update-world.mjs) 指定原 profile 和 DSH 自带的 pnpm。脚本默认直接从 npm 拉取最新发布包并校验，安装前完整备份 profile、世界和会话，失败自动回滚；支持 `--version` 或 `--package`。详见 [已有 world 升级](INSTALL.md#已有-world用编译包更新)。
- **只留对话的压缩**：仅当原版压缩直接写在 profile 且未使用会话预设时，插件才会替换为 `dsh-world/compaction`；已有旧副本可在控制台「概览 → 会话预设」还原。详见 [注意事项 · 安装与升级](NOTES.md#安装与升级)。

</details>

第一次装或升级之前，建议先看一眼 [默认就会发生的事](NOTES.md#默认就会发生的事)。

---

## 世界控制台

在左侧边栏的「World 控制台」（与「插件」平级；DSH 0.2.x 自动回退至设置页）可以集中管理一切：

- **概览**：她此刻的状态与下个闹钟、家会话与折叠展示的「今日安排」、健康状态（含 VA-CfC 实时坐标与听歌开关）、今日花费（最近 8 轮明细与缓存命中标红）、记忆块设置、作息、额度、工作区权限、回顾后自动压缩、全部接入开关。
- **VA-CfC**：总开关、隐私告知确认、共享本地环境一键「安装环境 / 重新检查 / 卸载服务」、思考与表达阈值调节（默认 `0.45`）。
- **人设 / 世界提示词**：分层人设编辑与实时预览；查看插件内置的世界提示词，调节 `我.md` / `认识目录` 注入字数上限。
- **记录 / 档案 / 相册**：活动日志、日记与压缩记录；按发言方（用户/助手）与关键词分页检索归档原文；查看 `keep_photo` 收藏的照片（点开才加载，不占上下文）。
- **小屋 / QQ / 微信 / Telegram / 我的电脑 / 信箱 / 手机端**：各自独立的配置、接入指引与状态页面。
- **＋ 新增世界**：可视化创建并切换多个独立世界。

<details>
<summary><b>记忆可视化：世界记忆星图（只读预览）</b></summary>

在 DSH 顶部「标准模式」同一排打开「记忆」，可以以三层同心球壳的只读星图浏览当前世界的人设、近期归档（至多 24 条）、日记与认识页（各 16 篇）及笔记（24 条），点击节点可查看摘录或原文；左下角聊天框直连所选世界的家会话。基础 HTML 由 [jiaxusummer](https://github.com/jiaxusummer) 编写；找更早记录仍以控制台「档案」为准。

<p align="center">
  <img src=".github/images/memory-starmap.jpg" alt="世界记忆星图：三层同心球壳只读可视化" width="680">
  <br><sub>世界记忆星图（可选视觉预览）</sub>
</p>

</details>

<details>
<summary><b>归档范围与注入范围</b></summary>

- **归档范围**：默认 `workspace`，归档家所在工作区的普通会话（含独立微信群会话）；`home` 仅归档当前家会话。切换范围后重启生效，启动时分页回扫并按消息实际时间重选最新轮数，旧归档保留不删。
- **注入范围**：世界记忆、世界提示词、世界线工具和微信 / QQ / Telegram 通道仅进入世界工作区内匹配预设的普通会话，不越界影响其他工作区。

对世界工作区以外的会话，唯一可能生效的是「只留对话的压缩」。详见 [注意事项](NOTES.md#对世界工作区以外的影响)。

</details>

---

## 配置

绝大多数选项直接在世界控制台修改；其余项写在 profile 的 `cordis.patch.yml` 里（按 `id` 覆盖，只写需要修改的项）：

```yaml
- id: dsh-world
  name: dsh-world
  config:
    companionName: 小鱼          # 她的名字（控制台人设里写了名字时以人设为准），默认 TA
    partnerName: TA              # 她对你的称呼，默认 TA
    worldId: default             # 当前 profile 使用的世界目录名
    agentPreset: standard        # 她所在的预设
    timeZone: Asia/Shanghai      # 默认系统时区
    life: true                   # 生活线，默认开启
    replaceCompaction: true      # 自动替换直接写在 profile 里的原版压缩；对会话预设不生效
    archiveScope: workspace      # workspace：家的工作区；home：仅当前家会话
    fallbackWakeTime: '09:00'    # 没定闹钟时，早上几点叫醒她；控制台「作息」里改过的优先
    diaryDir: C:/path/to/日记    # 日记目录，默认在世界目录里
    selfMaxChars: 5000           # 「我」文件初始注入上限，控制台「世界提示词」中保存的值优先
    wikiCatalogMaxChars: 3000    # 「认识目录」初始注入上限，控制台「世界提示词」中保存的值优先
    bridge: false                # 打开本地的桥
    outlets: []                  # 接收她的话的本地程序，见「桥与推送协议」
    updateCheck: true            # 每天问一次 npm 有没有新版本，有就在控制台最上面提示；false 不联网
    allowedHosts: []             # 通过反向代理从局域网访问控制台时，放行的域名或 IP
    qqNative:                    # OneBot 连接参数
      wsUrl: ws://127.0.0.1:3003 # OneBot 的 WS 服务地址（不是 HTTP 那个）
      accessToken: ''            # OneBot WS 服务端自己的 token，与 HTTP 那份不是一码事
      allowPrivate: []           # 谁能私聊她；留空 = 谁都不理
      ownerQQ: ''                # 伙伴的 QQ 号；排程结果默认推给 allowPrivate 的第一个
      allowGroups: []            # 群白名单
      autoReply: true            # false = 只看不回
      forwardOwn: true           # 家会话的 DSH 排程结果是否也推到你的 QQ
      aliases: {}                # 名单号码的备注，如 { '100100100': '小林' }，只影响面板显示
      contextMessages: 6         # 每轮带上最近的几条
      batchQuietMs: 10000        # 同一会话这几毫秒内的话攒成一条问她；0 = 一条一问
      groupTrigger: mention      # mention：@ 她／引用她／命中关键词才接；all：每句都接
      groupTriggers: {}          # 每个群自己的规矩，键是群号：{ '681528723': all }；没写的群照 groupTrigger
      groupKeywords: []          # groupTrigger: mention 时算「在叫她」的词
      mutedUntil: ''             # 静默到这个时间（ISO）：只收不回，到点自己醒
      bindHomeSession: owner     # owner：主人私聊用家会话、群各自独立；all：都用；none：各建一个
    telegram:                    # Telegram Bot API 通道（默认关）
      enabled: false             # 允许层：true 才可能在控制台打开
      botToken: ''               # @BotFather 给的 bot token
      allowUsers: []             # 允许私聊她的 Telegram 用户 id（空 = 谁都不收）
      ownerTelegramId: ''        # 你的 Telegram 用户 id（partnerAccounts / 主动推送）
      allowGroups: []            # 允许的群 / 超级群 / 频道 id
      autoReply: true
      forwardOwn: true
      contextMessages: 6
      batchQuietMs: 10000
      groupTrigger: mention      # mention：@ / text_mention / 回复她 / 关键词才接；all：每句都接
      groupTriggers: {}          # 每组自己的规矩：{ '-100123': all }
      groupKeywords: []
      mutedUntil: ''
      bindHomeSession: owner     # owner / all / none
```

微信、QQ、Telegram、浏览器、电脑控制、信箱与 VA-CfC 开关均保存在 `world.json`，以世界控制台状态为准。

<details>
<summary><b>多个世界</b></summary>

在控制台顶部点「＋ 新增世界」，填写世界 ID（字母、数字、`-`、`_`）和她的名字，重启 DSH 后即可切换并启动。若需手动配置，在 profile 的 `cordis.patch.yml` 末尾追加：

```yaml
- insert:
    - id: dsh-world-tata
      name: dsh-world
      config:
        worldId: tata
```

控制台与接入路由统一以 `/dsh-world/worlds/<worldId>/` 为前缀；VA-CfC 本地环境目录由同 profile 下所有世界共享，但每个世界的 `cfc/state.json` 心境隐状态与开关阈值完全独立。

</details>

<details>
<summary><b>压缩的配置</b></summary>

写在压缩那一行的 `config` 里（`name: 'dsh-world/compaction'`）：

```yaml
- id: compaction-basic
  name: 'dsh-world/compaction'
  config:
    thresholdRatio: 0.75           # 用量超过上下文窗口的这个比例就压缩，默认 0.75
    defaultContextWindow: 1048576  # 适配器没声明窗口的模型按这个估算，默认 1M
    auto: true                     # false = 只手动压缩（「压缩家会话」仍可用）
    # maxTokens: 65536             # 压缩时摘要回复的长度上限
    # headroomTokens: 65536        # 仅在没写 maxTokens 时作为摘要回复长度上限
    # maxOverflowRetries: 1        # 超窗拒绝后的压缩重试次数
    # modelPolicies: []            # 按 provider/model 单独覆盖
```

触发点计算与窗口来源见 [注意事项](NOTES.md#自动压缩什么时候触发)。

</details>

<details>
<summary><b>长期记忆查找的参数</b></summary>

- 聊天在 `archive.sqlite` 的原表直接扫描，日记与认识页在查询时带缓存直接读盘。系统提示词按「我」自述、世界提示词、基础人设的顺序拼接，`我.md` 默认上限 5000 字。
- `memory_find` 支持 `query`（字面匹配、区分大小写，最多 5 个空白分隔的词）、`kinds`（`conversation`、`diary`、`wiki`）、`from`/`to`（带时区 ISO 时间，左闭右开）、`sourceId`、`turnId`、`role`（`user` 或 `assistant`，仅查聊天）、`order`、`cursor`。每页固定最多 8 条，翻页凭 `nextCursor`。
  - 查旧日记可额外传 `feeling`（最多 5 个词，匹配文末 `<!-- 感受：... -->` 线索），命中线索单独返回在 `matchedFeeling`。
  - 聊天结果带 `ref`、`time`、`kind`、`who` 与原话；极长发言附 `nextOffset` 可分段续读。
  - 日记与认识页带 `ref`、时间、`title` 与 `path`：日记返回最佳小节命中行与行号；认识页支持**跨整篇多小节扫描（最多 5 行）并返回精确 1-based 行号**，仅标题命中时回退首条非空行，同时返回 `related`（正反向链接、缺页与失效引用）。
- `memory_read`：`ref`、`offset`（按字，默认 0）、`limit`（默认 2000，最多 16000）。原文改过则旧 `ref` 报 `sourceChanged`。
- `wiki_open`：`title`（`小林`、`[[小林]]`、`小林.md` 均可，不分大小写）、`offset`、`limit`。
- `note_add`：`notes`（每条不超过 200 字），自动加世界时区时间戳并追加到 `room/note.md`；超过 80 条自动归档最早条目到 `archive.sqlite` 的 `notes` 表。
- 范围：聊天严格遵循「归档范围」；日记与认识页不受此限。0.8.6 检索对照实验见 [实验报告](docs/test/memory-0.8.6/README.md)。

</details>

**世界提示词与闹钟模板**：从 0.9.4 起，`world-prompt.md` 与 `alarm.md` 均由插件内置统一维护，随版本自动更新；想额外补充长期约定或措辞，直接写在控制台「人设 → 补充」中（旧版留下的自定义文件仍保留在磁盘不删除，详见 [NOTES](NOTES.md#世界提示词与闹钟模板由插件统一维护)）。

**时间**：每次请求第一步自动注入一次世界时区的当前时间（含主动唤醒），后续工具步骤不重复追加。

---

## 她的东西放在哪

单世界数据均位于 `<DSH_HOME>/worlds/<worldId>/`（`DSH_HOME` 默认为用户目录下的 `.dsh`），跨世界共享的 VA-CfC 本地环境位于 `<DSH_HOME>/worlds/.senses/cfc/`：

| 位置 | 是什么 |
|---|---|
| `archive.sqlite`、`conversations/` | 聊天原文正本与按天导出的可读副本 |
| `room/` | 她的房间：`room/我.md`（动态自述）、`room/认识/`（认知 Wiki 与 `目录.md`）、`room/note.md`（最近 80 条笔记） |
| `diary/` | 她的每日日记（可用 `diaryDir` 换位置） |
| `cfc/` | `state.json`（VA-CfC 32 维隐状态、最近 3 条念头摘要、196 参数动态本地演化补丁与 14 天脱敏体验缓冲池）、`inner-voice.jsonl`（本地内心 OS 样本，按时间追加，默认开启，不进界面与聊天记忆） |
| `persona.md` | 基础人设卡（含「补充」段；旧版曾自定义的 `world-prompt.md` / `alarm.md` 仍保留在磁盘但不再生效） |
| `memory-triggers.json` | 她自行添加的自动联想关键词 |
| `world.json`、`life.json` | 世界运行状态、预算/记忆/归档/模块与 VA-CfC 开关阈值；生活线家会话、闹钟、回顾与今日花费 |
| `activity/`、`photos/album.sqlite`、`stickers/` | 工具活动记录、收藏相册与表情库 |
| `browser/`、`procedures/` | 她的独立 Edge 配置与学会的网页/桌面操作 |
| `wechat.json`、`wechat-outbox.sqlite`、`qq-native.json`、`telegram.json` | 微信、QQ 与 Telegram 通道本地配置与发送队列（含令牌，勿公开） |
| `../.senses/cfc/`（跨世界共享） | 默认只安装 `weights/v4.4.2/`（引擎权重与夜训回放，不含 Python/PyTorch/向量模型） |

备份时建议先退出 DSH，打包整个 `<DSH_HOME>/worlds/<worldId>/` 即可（若要保留历史图片请一并备份 `<DSH_HOME>/attachments/`，见 [NOTES · 图片](NOTES.md#图片)）。

---

## 桥与推送协议

给桌宠等本地程序用。

**把话送进她的家**（`bridge: true`）：插件启动时写出 `<世界目录>/bridge.json`（含 `origin`、`sayPath`、`compactPath`、`token`、`name` 等）。向 `POST {origin}{sayPath}` 发 `{ "text": "..." }`，请求头带 `x-dsh-world-token: <token>`，立即返回 `202`，这句话会作为你本人说的话进入她的家和记忆。

**接收她的话**（`outlets`）：每个目标配置 `name` 与 `url`（或 `urlFile` + `path`），`kinds` 按类型过滤（省略则全收）：

- `reply`：通过桥送入的话进入回合后，等回合正常结束推送最终回复（每轮最多一次）。
- `busy`：送入后 3 分钟仍在等回复时发出的忙碌提示。

插件向目标发 `POST`（目标返回 2xx 视为送达，失败显示在控制台「健康」栏）：

```json
{ "text": "她的话（纯文本）", "kind": "reply", "name": "她的名字", "images": ["http://…"] }
```

---

## 注意事项

容易踩的地方都集中写在 [NOTES.md](NOTES.md)，按主题分类：

- [默认就会发生的事](NOTES.md#默认就会发生的事)：装上、升级之后不用你做什么就会发生的。
- [安装与升级](NOTES.md#安装与升级) · [人设与提示词](NOTES.md#人设与提示词) · [压缩与记忆](NOTES.md#压缩与记忆) · [她每一步看到的上下文](NOTES.md#她每一步看到的上下文)
- [世界范围与会话](NOTES.md#世界范围与会话) · [她用电脑](NOTES.md#她用电脑) · [图片](NOTES.md#图片) · [微信](NOTES.md#微信) · [QQ](NOTES.md#qq) · [Telegram](NOTES.md#telegram)

## 参与贡献

**PR 统一提到 `dev` 分支**，`main` 由维护者从 `dev` 并入后发布，详见 [贡献协议](CONTRIBUTING.md#分支与-pr)。

几条硬性要求：一个 PR 只做一件事；平台代码放在 `src/ecosystem/<channel>/`，复用统一身份、会话和归档能力；平台 SDK 只能是可选依赖，模块默认关闭，新依赖先开 Issue；涉及内核的修改要说明原因、影响、兼容性与验证结果。她的主动性来自她自己的安排与心境演化，改动生活线核心或给她新增工具之前先开 Issue 讨论。

## 许可

[MIT](LICENSE)。微信原生发送引擎单独适用非商业许可，见该模块的许可说明。VA-CfC 训练代码、合成语料与模型权重单独托管，不包含在本插件包内。
