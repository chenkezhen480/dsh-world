# CfC v2：心境、私有输出、主动表达与夜训

基线：`dev` 的 `ce5a712`；按 v2 对接，不叠加 v1 的 8 维补丁。World 启停控制 CfC，只有一套 TS 推演时钟。默认不开启任何新功能，也不会发出主动消息。

```yaml
cfc:
  enabled: true
  observeOnly: true
  moodPrompt: false
  innerVoice: false
  proactive: false
  proactiveChannel: room
  dream:
    enabled: false
```

观察模式不改模型请求、不运行向量、不开主动交接。现有控制台停机写 `<worldDir>/cfc/state.json`，同时保留真实事件 anchor 和停止探测点。启动只 probe 当前点、不重演离线时间。旧版单 checkpoint 自动读入；新版单文件原子提交回执、等待起点和隐状态。

## 内心 OS

1. 本地准备原始 `Qwen/Qwen3-Embedding-0.6B`；若只要心境提示可不设置 embedding。
2. 设 `observeOnly: false` 与 `moodPrompt: true` 才将心境提示加入授权的聊天轮。
3. 要启用结构化角色表达，设 `innerVoice: true`，并提供 `embedding: {modelPath: '/local/model', pythonPath: '/local/venv/bin/python'}` 以及 `privateRoute: {provider: '部署中的精确路由', model: '精确模型', audited: true, finalOnly: true}`。只有自行核实供应商及本机 adapter 不记录原始私有请求/响应后，才设 audited。此实现仅对 `@deepseek-ai/dsh-llm@0.2.1-rc.2` 已验证的适配器边界生效，其他版本或未审核路由不启用；配置旧阳台 bridge 时不接管。
4. `finalOnly: true` 明确把这条房间私聊分支设为无工具的最终表达。设置为 false 时，带工具的普通 DSH 回合保持原样，不注入结构化协议。不会为此额外请求主模型。其他会话、群、闹钟和普通工具回合不改。
5. 完整缓冲并校验 `reply / innerVoice / expectsReply`，只释放 reply。格式错、出现私有工具调用、世界停机或授权变化时不转发原流。独白只在进程内短暂存在，不读供应商 reasoning，不落库、不再注入历史。向量模块只编码当前 Prev/Curr；向量失败时仍允许已验证的可见正文，普通回合按零脉冲事实事件结算。

## 主动回合和回执

明确设 `proactive: true`，并启用已审核的 final-only 路由，才允许从当前 CfC 越阈点抢占。用现有房间队列，重新核对空闲、真实用户排队、忙碌、预算和临近闹钟；冻结起点，不用后续时刻补发。允许的 `proactiveChannel` 是 `room`、`qq`、`wechat`，默认房间。QQ 必须配置明确且在白名单中的 owner（不会退到第一个联系人）；微信只用设置中的已确认伴侣私聊。

房间以来源会话、回合和完整可见正文匹配为准。QQ 只认 OneBot 确认的消息 ID，超时或未知不重试。微信排队不是送达，适配器认领后返回完整 ID 回执才写脉冲；用户插话能撤销尚未认领的任务。重启只核对原投递，不重新生成或重发。无法查证的结果保持待核对；旧回执只核账，不改新一轮 h。真实账号和第三方服务日志没有被本地测试验证。

主动召回只接受可见、未变化且有版本的聊天引用。已登录所有者使用现有控制台写请求（本机旧版只允许直接 loopback），`POST .../console/cfc/clue`，JSON 为 `{"ref":"记忆检索返回的原始引用","expiresMinutes":60}`，沿用控制台写请求头。不要提供群聊引用；World 会再次核对权限、目标线索和有效期。没有有效线索不生成召回。

## 夜训

设 `dream.enabled: true` 后，仅在 World 运行、睡眠时段且生活线空闲时考虑新反馈。已登录所有者可从 `GET .../console/cfc/feedback` 读取最近的确切已送达投递编号，再以带控制台写请求头的 `POST` 显式登记 `{"deliveryId":"…","outcome":"welcomed"}`、`rejected` 或 `correction`（再带至少一个 -1 到 1 的 `valence` / `arousal` 值）。未送达、未知、重复、不可归因的投递不采样。沉默和角色独白从不充当训练标签。

独立 worker 只优化四个输出偏置，不改 24 维隐状态、CfC 递推、语义头或 Qwen。候选经过出厂留出集与行为检查后，用同一原子保存切换权重并清空趋势基准；有界留存最近七个版本。世界空闲时，所有者可用带控制台写请求头的 `POST .../console/cfc/rollback` 和空 JSON 回滚一个版本。世界停止、忙碌或离开睡眠窗后不会发布。样本与检查只存数值和去标识锚点。当前没有在真实用户反馈上做效果验证。

## 迁移与本地验收

- 新用户默认关闭，无历史迁移；观察模式只需随包权重。
- 已装 World 保持归档、模板、配置原件不变，只新增 CfC 状态；旧 mood 文件不覆盖。
- 新装 World 但有宿主历史时，仍沿用既有可读范围和补读，不把历史回放成 CfC 事件。

`npm run typecheck`、`npm test`、`npm pack --pack-destination artifacts`（先建 artifacts）及 `npm run test:package`。Qwen 离线自检：

```sh
node --experimental-strip-types scripts/check-cfc-embedding.mjs \
  --model /path/to/Qwen3-Embedding-0.6B --python /path/to/venv/bin/python
```

实际验证使用官方 Qwen revision `97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3`；`model.safetensors` SHA-256 `0437e45c94563b09e13cb7a64478fc406947a93cb34a7e05870fc8dcd48e23fd`，PyTorch 2.7.1 CPU 与 Transformers 4.57.6。自检只用固定样例，验证 128 维归一化向量、Curr 不被长 Prev 截断及有限的 VA 输出，不证明情绪识别准确。
