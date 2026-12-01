# 心情实验

在仓库根目录用 Node 24 运行。默认使用 CC Switch 中名为 DeepSeek 的 Claude 配置，读取其中的模型名和密钥，只向 DeepSeek 官方接口发送请求。实验采用非思考模式。交互聊天发送你输入的内容，批量实验只发送脚本里的虚构场景。

```powershell
node --disable-warning=ExperimentalWarning scripts/mood-demo/run.mjs chat
```

直接输入消息即可聊天。`/life 经历` 让她独自经历一件事，`/idle` 让她决定空闲时做什么，`/newchat` 清空公开聊天历史并保留个人状态，`/state` 查看留下的文字，`/quit` 结束。状态只在本次进程内保存。她在 demo 中说要分享照片或去做一件事，只代表她形成了这个意图。

### 怎么运行

她先读当前消息，能独立接住就直接回复。需要核对前文中的事实时，使用公开对话。涉及她自身经历时，读取仍然在意的事和近期留下的精力与兴致。她在这一轮确有感受才更新记录。需要她自由安排时，另用一次推理形成自己的决定，随后用自己的话告诉对方。模型没有心情分数、示例动作或规定台词。

可以同时留下多件牵挂。对方提到新情况时，已有的分流调用会给出话题线索，程序用这些线索找相关私记。模型只能更新或结束本轮读到的编号，也可以单独新增另一件事。旧版单条记录在读取时自动转成第一项。短期余感仍使用两小时窗口。工具中间步骤不触发感受判断。

每次取回的牵挂片段默认共用 1024 token 预算，可用环境变量 `DSH_MOOD_CONCERN_TOKENS` 调整。预算只管本轮送入感受判断的牵挂片段，按序列化内容的 UTF-8 字节数保守计数。超长片段只节选，完整记录保留在世界状态里。只有原话给出时间时才允许设置以后想起这件事的时机，`/idle` 可以在到时后取得一次这样的机会。程序不会因此定闹钟或直接发消息。

### 重跑对照

每组使用一个新批次名。基线和新版的自由选择盲评可以写入同一批次，等两个命令均完成再评分。完整记录位于 `artifacts/mood-demo/<批次名>/`。

```powershell
node scripts/mood-demo/run.mjs holdout 6 my-arc
node scripts/mood-demo/run.mjs baseline-holdout 6 my-arc
node scripts/mood-demo/blind.mjs my-arc
node scripts/mood-demo/run.mjs gallery 6 my-gallery
node scripts/mood-demo/run.mjs baseline-gallery 6 my-gallery
node scripts/mood-demo/blind.mjs my-gallery
node scripts/mood-demo/trust.mjs my-photo photo
node scripts/mood-demo/blind.mjs my-photo
node scripts/mood-demo/run.mjs everyday 2 my-conversation
node --test scripts/mood-demo/experience.test.mjs
```

`trust.mjs` 也支持 `draft` 和 `voice`。关系实验使用完全相同的外部事实、隔日问题和公开历史，只改变她对先前经历的理解。自由安排实验先模拟两种经历，再使用相同的公开输入，另取两次空状态作对照。评审只看到回复，会交换顺序再评一次。两次都选中同一条才计入该方向。每次重复都是一次独立 API 采样。

基线使用仓库当前的世界提示词心情段、真实 `set_mood` 实现、真实快照格式与工具调用循环，运行在临时房间中。这里模拟模型请求链，未启动完整宿主、生产渠道或用户世界。

### 在完整 DSH 宿主复测

`run-world.py` 使用已装有 `/host/node_modules/.bin/dsh` 的 Linux 测试容器。它复制本机 `default` 的世界资料，用 SQLite 在线备份复制归档，在副本里启动正式 Web 宿主、生活线和房间工作区。每条伙伴消息通过 `sessionController.prompt` 进入宿主。主回复保留原生人设、工具、世界记忆和模型适配器。实验插件只负责处理本轮私记。容器名按本机实际情况填入。

```powershell
npm run build
python scripts/mood-demo/run-world.py dsh-world-compat-20261105 --seed-numeric
python scripts/mood-demo/run-world.py dsh-world-compat-20261105 --arms experience --endings return-to-topic quiet
```

每次运行会打印新报告目录。加 `--arms experience --state-pair <上次报告目录>` 可以在全新会话中对同一句邀约只置换已保存的两种状态。另加 `--free-time` 会只取两份非空的短期余感，将其都置于十五分钟前，比较同一句开放问题。`--first-reply` 专测第一条公开决定，已给出决定且接着调用工具时主动结束会话回合。原生事件核验保存在对应的 `-events.json` 中。成功运行后，脚本清理这次的容器世界副本。[正式宿主实测结果](WORLD-RESULTS.md)
