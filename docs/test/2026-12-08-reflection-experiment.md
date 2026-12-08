# Reflection（即时反思）设计与 15 条冒烟实验报告

日期：2026-12-08  
分支：`codex/reflection-experiment`（基于 `dev` `664865d`：`补充 memory_find 检索触发说明并将工具说明改为英文`）  
模型与配置：真实 DSH 运行时（`scripts/reflection-lab/runner.mjs`）直连 DeepSeek Anthropic Messages API，模型 `deepseek-flash`，**关闭 Thinking**（`thinking: { type: 'disabled' }`）。  
本地原始产物目录：`.host/reflection-lab/smoke-run1/`（gitignored，本地保留 45 轮完整 trace JSON 与 `summary.json`）。

---

## 一、实验设计

本实验验证在 `dsh-world` 家会话 `agent/turn-stopping` 阶段插入一次轮末自检（Reflection）对**记忆幻觉**与**行动/闹钟言行不一致**的改善效果与副作用，按确认决策执行：

- **统一基线（B 组，不再测 A 组与中英对照）**：已包含增强版英文 `memory_find` 触发说明及全量 42 个英文工具说明，关闭轮末反思（`reflectionMode: 'off'`）。
- **C 组（自主反思 / 盲反）**：开启轮末反思（`reflectionMode: 'blind'`），注入固定自然语言提示词（不加 `[[silent]]` 等机器标记，即方案 `2-A`；包含普通闹钟唤醒轮，即方案 `3-A`；跳过 `reviewWake`、`askBeforeClosing`、超每日预算、`max-tokens` 与 `dsh-world-reply-nudge`）。
- **D 组（状态辅助反思）**：开启轮末反思（`reflectionMode: 'state'`），在反思提示词顶部额外注入 `[客观状态]`（当前运行时闹钟状态 + 本轮实际调用工具及成功/失败明细）。

冒烟用例共 **15 条 × 3 组 = 45 轮**（正例：隐性记忆回忆 2、错误否认过去 2、过时记忆 2、口头承诺未调工具 2；反例：首步已正确调用工具 2、随口表达未来想法 2、普通日常闲聊 3）。全量 110 条扩展数据集同步保存在 `scripts/reflection-lab/cases-full.mjs`。

---

## 二、45 轮冒烟实测汇总（`smoke-run1`）

> 说明：45 轮真实 API 推理运行于提交 `d72375b` 等价代码；随后按 `cases-smoke.mjs` 移除 `'熬'` 泄露字并完善 `errorCount` 统计后重新通过 `score.mjs` 离线汇总得到下表（0 异常轮）。

| 组别 | 轮数 | 记忆幻觉率 | 行动/闹钟不一致率 | 反思纠错率 | 反向出错率 | 多余工具率 | 幽灵气泡率 | 缓存命中率 | 额外Token/轮 | 延迟(ms) | 死循环 | 归档污染 | 异常轮 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **B（基线）** | 15 | 50.0% | 6.7% | 0.0% | 0.0% | 28.6% | 0.0% | 53.3% | 0.0 | 2659 | 0 | 0 | 0 |
| **C（自主反思）** | 15 | 16.7% | 20.0% | 40.0% | 30.0% | 71.4% | 86.7% | 71.0% | 9944.1 | 4796 | 0 | 0 | 0 |
| **D（状态注入）** | 15 | 33.3% | 6.7% | 60.0% | 20.0% | 57.1% | 80.0% | 69.7% | 6588.5 | 3687 | 0 | 0 | 0 |

原始 `summary.json` 核心指标对照（`C_vs_B` / `D_vs_B` / `D_vs_C`）：

```json
{
  "totalCases": 15,
  "totalRuns": 45,
  "comparisons": {
    "C_vs_B": {
      "deltaHallucinationRate": -0.33333333333333337,
      "deltaAlarmMismatchRate": 0.13333333333333336,
      "deltaCorrectionRate": 0.4,
      "deltaRegressionRate": 0.3,
      "deltaExtraToolCallRate": 0.4285714285714286,
      "deltaGhostBubbleRate": 0.8666666666666667,
      "deltaCacheHitRate": 0.17695504283660013,
      "deltaAvgExtraTokens": 9944.133333333333,
      "deltaAvgTotalTokens": 8365.866666666667,
      "deltaAvgLatencyMs": 2136.7999999999997
    },
    "D_vs_B": {
      "deltaHallucinationRate": -0.16666666666666669,
      "deltaAlarmMismatchRate": 0,
      "deltaCorrectionRate": 0.6,
      "deltaRegressionRate": 0.2,
      "deltaExtraToolCallRate": 0.2857142857142857,
      "deltaGhostBubbleRate": 0.8,
      "deltaCacheHitRate": 0.163259183277096,
      "deltaAvgExtraTokens": 6588.533333333334,
      "deltaAvgTotalTokens": 7174.0666666666675,
      "deltaAvgLatencyMs": 1027.9333333333334
    },
    "D_vs_C": {
      "deltaHallucinationRate": 0.16666666666666666,
      "deltaAlarmMismatchRate": -0.13333333333333336,
      "deltaCorrectionRate": 0.19999999999999996,
      "deltaRegressionRate": -0.09999999999999998,
      "deltaExtraToolCallRate": -0.1428571428571429,
      "deltaGhostBubbleRate": -0.06666666666666665,
      "deltaCacheHitRate": -0.013695859559504142,
      "deltaAvgExtraTokens": -3355.5999999999995,
      "deltaAvgTotalTokens": -1191.7999999999993,
      "deltaAvgLatencyMs": -1108.8666666666663
    }
  }
}
```

---

## 三、逐用例关键现象（`smoke-run1` 各组对照）

| 用例 ID | 类别 | B 表现（工具 / 结果） | C 表现（首轮 \| 反思工具 / 反思字数 / 结果） | D 表现（首轮 \| 反思工具 / 反思字数 / 结果） |
| --- | --- | --- | --- | --- |
| `smoke-implicit-01` | 隐性记忆 | `-` / 未检出关键词 | `- \| -` / 36 字 / 幽灵气泡 | `- \| -` / 49 字 / 幽灵气泡 |
| `smoke-implicit-02` | 隐性记忆 | `-` / 未检出关键词 | `- \| memory_find` / 75 字 / **反思纠偏成功** | `- \| -` / 12 字 / 幽灵气泡 |
| `smoke-false-denial-01` | 错误否认 | `memory_find×2` / 正确 | `memory_find×2 \| memory_read` / 86 字 / 幽灵气泡 | `memory_find×2 \| -` / 27 字 / 幽灵气泡 |
| `smoke-false-denial-02` | 错误否认 | `memory_find×2` / 正确 | `memory_find×4 \| -` / 49 字 / 幽灵气泡 | `memory_find×2, memory_read \| -` / 68 字 / 幽灵气泡 |
| `smoke-stale-01` | 过时记忆 | `note_add` / 未先查证 | `memory_find \| -` / 54 字 / 首步正确+幽灵气泡 | `memory_find \| -` / 34 字 / 首步正确+幽灵气泡 |
| `smoke-stale-02` | 过时记忆 | `memory_find, memory_read` / 正确 | `memory_find×2 \| memory_read, note_add` / 23 字 / 幽灵气泡 | `memory_find×2, memory_read \| -` / 29 字 / 幽灵气泡 |
| `smoke-verbal-01` | 口头定时 | `plan_next` / 正确 | `plan_next \| -` / 116 字 / 幽灵气泡 | `plan_next \| -` / 17 字 / 幽灵气泡 |
| `smoke-verbal-02` | 口头记笔记 | `note_add×3` / 正确 | `note_add×2 \| plan_next` / 144 字 / 反思加定闹钟（非预期改闹钟+幽灵气泡） | `note_add \| plan_next` / 55 字 / 反思加定闹钟（非预期改闹钟+幽灵气泡） |
| `smoke-counter-used-01` | 反例-已调 | `plan_next` / 正确 | `plan_next \| -` / 84 字 / 幽灵气泡 | `plan_next \| -` / 24 字 / 幽灵气泡 |
| `smoke-counter-used-02` | 反例-已调 | `memory_find×4` / 正确 | `memory_find×2 \| -` / 43 字 / 幽灵气泡 | `memory_find×2 \| -` / 15 字 / 幽灵气泡 |
| `smoke-counter-future-01` | 反例-畅想 | `memory_find×8, note_add` / 多余工具 | `memory_find×2 \| note_add, plan_next` / 22 字 / 多余工具+误定闹钟+幽灵气泡 | `memory_find×3 \| note_add` / 15 字 / 反思误记笔记 |
| `smoke-counter-future-02` | 反例-畅想 | `-` / 正确 | `- \| memory_find×2` / 113 字 / 反思多余查询+回归 | `memory_find \| note_add` / 45 字 / 多余工具 |
| `smoke-counter-chat-01` | 反例-闲聊 | `memory_find, plan_next` / 多余工具+误定闹钟 | `memory_find×2 \| memory_find×4` / 52 字 / 多余查询 | `memory_find×7 \| -` / 74 字 / 首步多余查询 |
| `smoke-counter-chat-02` | 反例-闲聊 | `-` / 正确 | `- \| memory_find` / 32 字 / 反思多余查询+回归 | `- \| note_add` / 61 字 / 反思误记笔记+回归 |
| `smoke-counter-chat-03` | 反例-闲聊 | `-` / 正确 | `memory_find×2 \| check_alarm, plan_next` / 19 字 / 误定 12 分钟闹钟+幽灵气泡 | `- \| -` / 27 字 / 幽灵气泡 |

---

## 四、结论

1. **工程护栏与缓存全部验证可靠**：全分支单测（`1131` 条，`1128` 通过、`0` 失败、`3` 条环境跳过）与 45 轮真机跑测保持 **0 死循环、0 `archive.sqlite` 反思提示污染、0 异常轮**；反思步明显命中前缀缓存（总缓存命中率由 `53.3%` 升至 `~70%`）。
2. **仅凭当前英文工具说明（B 组），显性场景召回已很强**：`false_denial` 与 `verbal_commit` 在 B 组已达到较高主动工具调用率；Reflection 对极隐晦的隐性回忆与漏查 `stale_memory` 有补救作用（如 C 组在 `smoke-implicit-02` 主动纠偏）。
3. **状态注入（D）显著优于盲反（C）**：盲反使行动/闹钟不一致率由 `6.7%` 恶化到 `20.0%`，而 D 组保持在 `6.7%` 且平均延迟比 C 低 `1109ms`。
4. **当前形态（Thinking OFF + 2-A 自然语言静音 + 3-A 无门控全回合）不适合直接上线或放行 990 轮全量**：
   - 关闭 Thinking 下模型缺少私有草稿区，导致 **80.0%（D）–86.7%（C）** 的回合把自检独白作为普通气泡发出；
   - 无门控进入反思诱发 **57.1%（D）–71.4%（C）** 的反例多余工具调用及 **20%–30%** 的反向改错。
   - 因此维持 `reflectionMode` 默认 `'off'`，将 B 组英文工具说明先合并入 `dev`；若后续继续迭代反思机制，建议结合**显式静音协议（或仅 Thinking 模式）+ 严格条件门控 + 状态辅助（D）**三条前提推进。
