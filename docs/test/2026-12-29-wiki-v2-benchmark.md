# LLM-Wiki 记忆系统改造与开源基准评测报告

日期：2026-12-29。模型：`deepseek-flash`（与 `0.8.6` / `memlab` 历史实验一致；评测时段为工作日 11:00–11:45 CST 高峰 2× 计价，判分均关闭 thinking、`temperature: 0`、盲评打乱）。脚本与原始输出保留在 `.host/memlab/wiki-v2-20261229/`（不入库），历史实验目录未作任何修改。

## 1. 改造概览与三批人影响

本次将 `room/认识/` + `目录.md` 原地升级为跨会话长期记忆核心（LLM-Wiki），并保持 `note.md` 作为会过期的短期提醒缓冲区（`archive.sqlite` 的 `notes` 表继续不进检索）、`records` 原表不动（后续新增可重建的 SQLite FTS5/BM25 衍生索引 `recordsFts`，暂不做向量库和实体图谱）。

主要改动：
- **Wiki 结构与机械巡检**（`packages/core/src/wiki.ts`、`memoryFiles.ts`）：支持可选 YAML frontmatter（`title`、`aliases`、`kind`、`status`、`updated`）与四段约定（`## 当前状态`、`## 偏好与约定`、`## 待核对 / 冲突`、`## 演变记录`）；`wiki_open` 支持别名与 `section` 切片；`catalogs()` 附加 `wikiCurrentPicture()`；`wikiLint()` / `formatWikiLint()` 零成本检测断链、漏入目录、失效引用（含 `[mem:m1.*]`）、相对日期、超长页（>6000 字）和超期进行中事项（≥14 天）；排除 `_log.md`。
- **全会话直写认识页与原子观测层**（`packages/core/src/life/diary.ts`、`wikiObservations.ts`、`coreApp.ts`）：移除原有非家会话写 `认识/` 的拦截，所有世界会话（含群聊、微信、QQ）均可直接修改认识页并使用 `wiki_obs_add` / `wiki_obs_done`（注：初版曾加过 `wiki_note`/`_inbox.jsonl` 收件箱、压缩前 `wiki-flush` 自动摘录与 `_errors.jsonl` 查空词备忘，随后均按设计评审移除，保持认知归她自己且零冗余）。
- **同轮打分、反向引用与增量提交**（`memoryStore.ts`、`memory.ts`、`memoryTools.ts`、`history.ts`、`runtime.ts`、`worldSwitch.ts`）：
  - `memory_find` 支持跨行同轮多词打分（`TURN_HAS_TERM` + `turnHits`），返回 `session`、`turnId`、`matchedInTurn` 与 `wikiRefs`；
  - `autoRecall` 改为 Wiki 优先单行指针（`wikiAutoRecall`），并按会话刷新快照固定 `state.wikiTriggers`，避免会话中途编辑 `目录.md` 造成漂移；
  - `freshBlock` 先跳过热会话已有消息 ID 再截断窗口；`historySync` 改为 `user/message` 落盘后再提交水位；
  - 默认近期记忆块收紧为 `{ notes: 30, turns: 40 }`（原 `{ notes: 50, turns: 100 }`）。
- **评测暴露并当场修复的提示词问题**（`templates/world-prompt.md`、`memoryTools.ts`）：初版在**没有 Wiki** 时仍无条件写出“先看认识页 / `目录.md` / `wiki_open`”，导致 `wiki-v2-cold` 零调用率翻倍（`7 → 13/63`）。已改为仅在 `wikiDir` 存在时渲染 Wiki 路由引导，并将“先查再答，不要先说「没提到 / 如果你记得我就去翻」”置顶。

面向三批人：
1. **新用户**：开箱可用；无 Wiki 时按 `{{#wikiDir}}` / `service.wiki.dir` 自动走强“先查再答”检索引导，默认窗口 30 笔记 + 40 轮，任意会话都可直接沉淀认识页。
2. **老用户**：`archive.sqlite` 原表、日记、自述、既有认识页与自定义 `world.json` 配比（包括旧记忆块上限）原样保留，零破坏性迁移；`_observations.jsonl` 按需增量生成，无 frontmatter 的旧认识页兼容读取。
3. **宿主已有会话、未用过插件的用户**：沿用既有归档范围与 `catchUp` 分批补读，补读完成后可配合晚间回顾逐步沉淀进认识页；无 Wiki 前仍由修复后的强检索引导兜底。

## 2. 权威开源基准评测结果

### 2.1 可用性说明
- 已实测下载并完整运行 **LoCoMo**（`snap-research/locomo` 的 `locomo10.json`，10 段多会话长对话、1,986 题，按种子 `20261229` 分层抽样 **100 题**覆盖全部 5 类）与本地已有 **LongMemEval-S**（原 `memlab` 54 题 seed `20261127` + 6 道中文 `own` + 3 道同名干扰 `common` = **63 题**）。
- 尝试拉取 **MemoryAgentBench**（`ai-hyz/MemoryAgentBench`）与 **LongMemEval-V2**（`xiaowu0162/longmemeval-v2`）：本机直连 `huggingface.co` 失败，`hf-mirror.com` 返回 `502` / `403`（`modelscope.cn` 返回 `404`），因此未能在本轮直接运行这两个数据集。

### 2.2 LoCoMo（10 段多会话对话，100 道分层抽样题，5 组完整判分）

- `base`：`0.8.6` 源码基线（100 轮窗口、无 Wiki、旧单行检索、旧提示词）。
- `wiki-v2-cold`：新默认 40 轮窗口、同轮多词检索、**无预编译 Wiki**（未包含后续提示词修复前的版本）。
- `wiki-v2-dream`（r1）：新默认 40 轮窗口 + 初版 `alarm.md` 增量编译 Wiki（10 段共 **74 页**，2× 高峰）。
- `wiki-v2-dream-r2`（r2）：第一档修复后（`alarm.md` 显式归属/短 `aliases`/严格 `kind: thread`/一实体一页、`wikiCurrentPicture` 保护 `partner` 预算、`memoryRecall` 英文词边界正则、`memoryTools` 盲搜止损、`recordInstantOrder` 索引 + 强制收尾）重编 Wiki（10 段共 **268 页**，离峰半价）。
- `wiki-v2-dream-r3`（r3）：再叠加 **SQLite FTS5/BM25 衍生索引 + 封顶计数** 与 **双层 Dreaming**（先抽 **1,377 条**带锚定 `YYYY-MM-DD` 与真实 `m1.xxx` 引用的原子观测 `_observations.jsonl`，再合并进 **252 页** Wiki；离峰半价）。
- `wiki-v2-dream-r3-think`：复用 `locomo-r3`，开启 `deepseek-flash` `thinking`（`reasoning_effort: 'medium'`，平均 `469` 推理 token/题，离峰半价）。
- `wiki-v2-dream-r3-think-v2`：同样复用 `locomo-r3` + `medium` 推理，叠加**未覆盖原子观测可检索**（`_observations.jsonl` 接入 `memory_find` / `memory_read`）与**枚举完整性改进**（`wikiMatchingLines` `5 → 10`、`memory_find` 与 `world-prompt.md` 轻度引导；未放松保守推断措辞，离峰半价）。

| 题型 | `base`（100 轮） | `wiki-v2-cold` | `r1`（74 页） | `r2`（268 页） | `r3`（关推理） | `r3-think`（盲评） | **`r3-think-v2`（盲评）** | `r3-think-v2`（保守复核） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| multi-hop（21） | 8/21 (38%) | 8/21 (38%) | **15/21 (71%)** | 14/21 (67%) | 14/21 (67%) | 14/21 (67%) | **15/21 (71%)** | **15/21 (71%)** |
| open-domain（18） | 5/18 (28%) | 4/18 (22%) | 9/18 (50%) | 9/18 (50%) | 10/18 (56%) | 10/18 (56%) | **12/18 (67%)** | **13/18 (72%)** |
| single-hop（21） | 18/21 (86%) | 21/21 (100%) | 21/21 (100%) | 20/21 (95%) | 20/21 (95%) | **21/21 (100%)** | **21/21 (100%)** | **21/21 (100%)** |
| temporal（20） | 14/20 (70%) | 14/20 (70%) | 16/20 (80%) | 16/20 (80%) | 17/20 (85%) | **18/20 (90%)** | 17/20 (85%) | 17/20 (85%) |
| abstention / adversarial（20） | 8/20 (40%) | 3/20 (15%) | 5/20 (25%) | 12/20 (60%) | 12/20 (60%) | 12/20 (60%) | 12/20 (60%) | **16/20 (80%)** |
| **ALL（100）** | **53/100** | **50/100** | **66/100** | **71/100** | **73/100** | **75/100** | **77/100** | **82/100** |
| **非对抗 80 题** | **45/80 (56.3%)** | **47/80 (58.8%)** | **61/80 (76.3%)** | **59/80 (73.8%)** | **61/80 (76.3%)** | **63/80 (78.8%)** | **65/80 (81.3%)** | **66/80 (82.5%)** |

行为与成本统计：

| 指标 | `base` | `wiki-v2-cold` | `r1` | `r2` | `r3`（关推理） | `r3-think` | **`r3-think-v2`** |
|---|---:|---:|---:|---:|---:|---:|---:|
| Wiki 总页数 / 观测数 | — | — | 74 / — | **268** / — | 252 / **1,377 条观测** | 同 `r3` | 同 `r3` |
| `wiki_open` / 题 | 0.00 | 0.00 | 1.77 | 1.53 | 1.51 | 1.68 | 1.60 |
| `memory_find` / 题 | 8.40 | 7.35 | 3.32 | 3.15 | 3.01 | 3.50 | **4.28** |
| `memory_read` / 题 | 1.16 | 0.45 | **0.26** | 0.28 | 0.53 | 0.34 | 0.47 |
| `calls` / 题（合计） | 9.58 | 7.80 | 5.35 | **4.96** | 5.06 | 5.52 | 6.37 |
| `wikiAutoRecall` 命中率 | 0% | 0% | 89% | **98%** | 97% | 97% | 97% |
| 触及 12 步上限导致空答案 | 27/100 | 27/100 | 9/100 | **0/100** | **0/100** | **0/100** | **0/100** |
| 单题均价 | ¥0.0198（高峰） | ¥0.0267（高峰） | ¥0.0248（高峰） | **¥0.0155（离峰）** | **¥0.0155（离峰）** | ¥0.0174（离峰） | ¥0.0196（离峰） |
| 10 段对话 Wiki 编译总价 | — | — | ¥2.13（高峰） | **¥1.71（离峰）** | ¥4.02（离峰，两阶段含 1,377 条观测） | 复用 `r3` | 复用 `r3` |

> 注：除 `r3-think-v2` 最后一列单独标出保守人工复核外，其余列均为原始盲评分数。
> - r1 对抗题存在至少 3 道判分假阴性（`locomo-conv-26-q177`、`locomo-conv-48-q215`、`locomo-conv-49-q192`）。
> - r2 仅有的 2 道真实退步在 r3 **均已修复且仅用 2 次调用**：`conv-41-q91`（2023-03-18 与同事参加科技向善 convention）与 `conv-42-q73`（Fort Wayne / 印第安纳州）。
> - `r3-think` 保守复核为 **`81/100`**（`abstention` +4、`open-domain` +2）；`r3-think-v2` 保守复核为 **`82/100`**（`abstention` +4：`conv-44-q145`、`conv-49-q163`、`conv-49-q192`、`conv-50-q182`；`open-domain` +1：`conv-43-q66`；`conv-43-q206` 属边界题未计入）。
> - `r3-think-v2` 中 `conv-47-q60`（4 个慈善赛游戏 `CS:GO / Fortnite / Overwatch / Apex Legends`）已翻盘通过；`观测：` 行在工具结果里仅命中 `2/100` 题（`conv-26-q77`、`conv-50-q182`），主要增量来自枚举完整性引导带动的 `memory_find` 深入翻查（`3.50 → 4.28`/题）。
> - `conv-43-q6` 金标实为 `June 2023`（此前曾误读为 `July`），我方回答 `July 2023` 属真实失分。

典型案例：
- `locomo-conv-42-q67`（“What pets does Nate have?”）：`base` 0 次调用漏掉 2022-05-20 收养的狗 Max；`wiki-v2-dream` 仅用 **1 次 `wiki_open`** 准确给出“三只乌龟 + 狗 Max”。
- `locomo-conv-30-q9`（“Which city have both Jean and John visited?”）：`base` 24 次调用超时为空；`wiki-v2-dream` 4 次调用准确答出 `Rome`。

### 2.3 原 `memlab` 套件（LongMemEval-S 54 题 + 中文 `own` 6 题 + 同名干扰 `common` 3 题）

| 组别 | 说明 | `own`+`common` (9) | LME-S (54) | 总分 (63) | 零调用 | 空答案 | 均价/题 |
|---|---|---:|---:|---:|---:|---:|---:|
| `base` | 100 轮，无 Wiki（0.8.6） | 7/9 | 41/54 | 48/63 | 7/63 | 12/63 | ¥0.0606 |
| `wiki-v2-cold` | 40 轮，无 Wiki，**修提示词前** | 5/9 | 37/54 | 42/63 | 13/63 | 9/63 | ¥0.0432 |
| **`wiki-v2-cold-fix`** | 40 轮，无 Wiki，**修提示词后 + 强制收尾** | **9/9** | **44/54** | **53/63** | **7/63** | **0/63** | **¥0.0473** |
| **`wiki-v2-dream`** | 40 轮 + 真实编译中文 Wiki | **8/9（9/9 `wrong: false`）** | 冒烟 2 题\* | — | — | — | **¥0.015–0.058** |

`wiki-v2-cold-fix` 正式盲评分题型明细（判分花费 **¥0.0133**，离峰半价）：
- `abstention`：**6/6**（`base` 2/6，`wiki-v2-cold` 3/6）
- `knowledge-update`：**7/8**（`base` 7/8）
- `multi-session`：**5/8**（`base` 5/8，`wiki-v2-cold` 3/8）
- `own` + `common`：**9/9**（`base` 7/9，`wiki-v2-cold` 5/9）
- `single-session-assistant`：**8/8**（`base` 7/8）
- `single-session-preference`：**3/8**（`base` 5/8 — 仍体现“无 Wiki 时 40 轮窗口比 100 轮少了现成偏好上下文”，有 Wiki 后才会补齐）
- `single-session-user`：**7/8**（`base` 8/8）
- `temporal-reasoning`：**8/8**（`base` 7/8）
- `memory_find` / 题：**5.24**（`base` 7.25，**-28%**）

\* LME 仅冒烟编译了 `lme-9ee3ecd6`（丝芙兰积分，26/31 批）和 `lme-dad224aa`（周六起床，28/31 批）两题（高峰 2× 触发 ¥2 上限）。
- **中文 `own` + `common` 9 题编译总花费仅 ¥0.56**（每份约 ¥0.06）；3 道同名干扰题（望远镜、茶、雨伞）**3/3 正确、2–3 次调用、仅 ¥0.015/题**；全部 9 题 **`wrong: false`（零编造、零错误否认）**。唯一未通过判分的 `own-relative` 已答出“杭州”和“请两天假”，只是没说出“表姐小芸”全名。
- **提示词修复验证（`wiki-v2-cold-fix` 已完成盲评判分）**：零调用率从 `13/63` 降回 `7/63`（与 `base` 持平），空答案从 `9/63` 降至 `0/63`，总分从 `42/63` 反弹至 **`53/63`（高于 `base` 的 `48/63`）**；此前 0 调用答错的 `lme-e66b632c`（2 次调用答出 `27分45秒`）、`lme-55241a1f`（4 次调用答出 `12 + 21 = 33`）、`lme-2e6d26dc`（13 次调用列出全部 6 个新生儿）、`lme-505af2f5`（4 次调用找回杏仁奶+香草精+蜂蜜配方）以及此前截断为空的 `own-deny`、`own-promise` 均已正常查到并完整回答。
- **LME 冒烟发现的两个真实改进点**：
  1. `lme-9ee3ecd6`（丝芙兰积分，标答 `100`）：编译出的 Wiki 明确写有 `200 points (previous 150; +50 from eyeshadow palette)`，但 38 个主题全被标成 `kind: thread, status: 进行中`，挤满了 1200 字 `wikiCurrentPicture`，且 `aliases` 长短语未能子串命中 `"Sephora"`，导致模型只看近期窗口答了 `300`。
  2. `lme-dad224aa`（周六起床，标答 `7:30 am`）：`wiki-v2-dream` 仅用 **1 次 `wiki_open`**（¥0.0317 vs `base` 13 次 ¥0.0750）就拿全了 `8:00` 目标、`9:30`（5/13）、`7:30`（5/20、5/27），但因稳健表述“7:30 到 9:30 浮动”被判 `no`。

### 2.4 LongMemEval-S 60 题全新留出集（未完成）
- 已完成 52/120 次评测（`¥3.85`），随后因 DeepSeek API 返回 `HTTP 402 Insufficient Balance` 终止，未计分。

### 2.5 本次评测总花费
- 冒烟 Dreaming：¥2.00；冒烟作答+判分：¥0.24
- `memlab` `base` vs `wiki-v2-cold`（含判分）：¥6.60
- `LoCoMo` 100 题 × 3 组 + 10 份 Wiki + 判分：¥9.36
- `memlab` `own`+`common` `wiki-v2-dream`（9 份 Wiki + 判分）：¥0.94
- `memlab` `wiki-v2-cold-fix`（63 次作答 + 判分 ¥0.0133）：¥2.99
- `lme-holdout`（52/120 次作答）：¥3.85
- `LoCoMo` `wiki-v2-dream-r2`（10 份 r2 Wiki ¥1.71 + 100 题作答 ¥1.55 + 4 组盲评 ¥0.0235，离峰半价）：**¥3.29**
- `LoCoMo` `wiki-v2-dream-r3`（10 份两阶段 r3 Wiki ¥4.02 + 100 题作答 ¥1.55 + 5 组盲评 ¥0.0227，离峰半价）：**¥5.60**
- `LoCoMo` `wiki-v2-dream-r3-think`（复用 `r3`，`medium` 推理 100 题 ¥1.7370 + 盲评 ¥0.0236，离峰半价）：**¥1.76**
- `LoCoMo` `wiki-v2-dream-r3-think-v2`（复用 `r3`，观测检索 + 枚举完整性，`medium` 推理 100 题 ¥1.9603 + 盲评 ¥0.0224，离峰半价）：**¥1.98**
- **合计约 ¥38.61**（低于 ¥50 预算上限；`lme-holdout` 剩余 68 题可选在离峰续跑）。

## 3. 5 万行合成归档 SQL 扫描基准

在 `.host/memlab/multi-term-20261130/bench/multi/worlds/lab/archive.sqlite`（50,000 行记录，临时副本，30 轮预热后取中位数/p95）上对比 `0.8.6 multi`、修复前 `0.9.8 + wiki-v2`、仅 `recordInstantOrder` 索引版与最终 **FTS5/BM25 + 封顶计数**版：

| 查询 | `0.8.6 multi` | 修复前 `0.9.8 + wiki-v2` | 仅时间索引 | **FTS5/BM25 + 封顶计数** |
|---|---:|---:|---:|---:|
| 单关键词 `林澄` | 12.45 / 15.10 ms | 274.45 / 283.40 ms | 148.85 / 158.50 ms | **`1.89 / 2.71 ms`（145×）** |
| 多关键词 `林澄 天文馆` | 81.65 / 132.90 ms | 193.15 / 290.50 ms | 215.35 / 329.40 ms | **`2.69 / 4.19 ms`（72×）** |
| 罕见多关键词 `望远镜 蓝色 天文馆` | 91.35 / 141.50 ms | 112.50 / 169.00 ms | 164.00 / 181.90 ms | **`0.92 / 1.20 ms`（122×）** |

> 索引开销：50,000 行全量 `rebuildFts(5000)` 耗时 **`1.18 s`**；库体积 `31.66 MB → 45.24 MB`（含 `recordInstantOrder` 与可重建的 `recordsFts`）。`strftime(...)` 绕开索引源自 `b9c474b`（`v0.8.6`），`store.count()` 精确全表计数源自 `6778f9b`（`v0.8.6`）。

## 4. 工程验证（构建、类型检查与测试）

- `npm run build:core`、根包 `npm run build`、`npm run typecheck`：**通过**（0 错误）。
- 全量 `npm test`（1,600 项，修复 `tests/memoryMatch.test.ts:110` 显式时间戳后复测 `11/11` 通过）：**`1,590` 通过、`8` 跳过、仅 `2` 项既有 CfC 环境失败**（`tests/plugin.test.ts:2201` 与 `:2227`，与本次改动无关）。
- 新增回归：`tests/wikiV2.test.ts`（7/7，移除 `wiki-flush` 后同步删对应钩子测试）、`tests/memoryFtsAndObs.test.ts`（4/4）。

## 5. 后续建议

1. **已完成**：`wiki-v2-cold-fix` 正式盲评（`53/63`）、第一档 `alarm.md` / `wiki.ts` / `memoryRecall.ts` / `memoryTools.ts` 优化、`strftime` 表达式索引、FTS5/BM25 衍生索引 + `store.count()` 封顶计数、双层 Dreaming 原子观测层（`_observations.jsonl`）、未覆盖观测可检索 + `uncoveredObservations` 机械覆盖校验 + `wikiMatchingLines` `5 → 10` 及枚举完整性提示，以及 LoCoMo `r2`（`71/100`）→ `r3`（`73/100`）→ `r3-think`（`75/100` 盲评 / `81/100` 复核）→ `r3-think-v2`（`77/100` 盲评 / `82/100` 复核）复测。
2. **可选离峰验证**：重编 `locomo-r4` 验证第 2 阶段 `uncoveredObservations` 覆盖检查（约 ¥5.5），或在 LongMemEval-S 54 题上验证双层 Dreaming。
3. **未采纳项**：刻意保留 `world-prompt.md` 保守推断表述（不放松“宁可不说也不猜测”边界），因此像 `Stamford → 康州`、`5/8/10 月 → 每 3 个月` 等隐含常识推断题维持保守拒绝。
4. **补全 `MemoryAgentBench` / `LongMemEval-V2`**：待网络可达 HuggingFace 或 mirror 恢复后复用同一套脚本评测。
