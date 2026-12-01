# 0.8.6 记忆实验数据

这里收录了用于决定 0.8.6 记忆块和检索行为的输入与输出。实验只使用 LongMemEval 样本和自建合成用例。每次作答的原始 JSON 保留模型回复、工具调用与回包、token 用量及该次种子概况。失败、空回复和先导运行也保留在各自目录，汇总只计报告说明的样本。

| 实验 | 报告和数据 |
| --- | --- |
| A、B1、C、C20、D、D30 记忆块对照 | [报告](reports/2026-11-29-memory-arms.md) · [原始作答、判分和生成记录](memlab/results/) |
| 单词组匹配与多词匹配，99 对 | [报告](reports/2026-11-30-multi-term-search.md) · [原始作答和判分](memlab/multi-term-20261130/results/) · [先导运行](memlab/multi-term-20261130/pilot-original-greeting/) |
| 全文分页复跑 14 个错题 | [逐题对照](memlab/full-text-wrong-20261130/results/comparison.json) · [原始作答和判分](memlab/full-text-wrong-20261130/results/) |
| 词距排序复跑同一批错题 | [复核报告](memlab/proximity-wrong-20261130/results/audit.md) · [原始作答、判分和离线回放](memlab/proximity-wrong-20261130/results/) |
| BM25 复跑同一批错题 | [复核报告](memlab/bm25-wrong-20261130/results/audit.md) · [原始作答、判分和离线回放](memlab/bm25-wrong-20261130/results/) |

[抽中的 54 个 LongMemEval 样本与答案标注](longmemeval/sample.json)由 LongMemEval S cleaned 版抽样而来。抽样脚本、原始进度记录和许可证随附。[LongMemEval 数据集](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned) · [论文](https://arxiv.org/abs/2410.10813) · [MIT 许可证](longmemeval/LICENSE)

[自建用例脚本的输入与生成历史](memlab/own/)、[运行用例](memlab/cases/)、[多词对照用例](memlab/multi-term-20261130/cases/)和[判分标准](memlab/answers.json)与原始记录一起保存。[逐晚改写的笔记](memlab/notes/)、[早期笔记先导](memlab/notes-v1/)和[逐条追加的笔记](memlab/note/)包含笔记内容与生成统计。`results/` 中保留每次独立作答的 `result.json`、可用的 `trace.jsonl` 和对应的汇总判分。

[测速输入](memlab/multi-term-20261130/benchmark-input/)是两版共同使用的 50,000 条合成 SQLite 归档和日记。解压 `archive.sqlite.gz` 后可用同目录的 SHA-256 校验。词距和 BM25 子目录中的 `prototype/` 是实验时替换到插件 `lib/` 的模块，供查看排序实现。实验文件位于 npm 包的发布范围之外。

从 `memlab/multi-term-20261130/` 运行 `node verify-results.mjs` 可以核对 99 对记录、判分和费用。三轮错题目录各自的 `compare.mjs` 可重新生成逐题对照。离线回放脚本保留了原来的实验构建路径。
