# Telegram 主动文本出口

这是可选的 **VA-CfC 主动消息发送出口**，默认关闭，只通过官方 Bot API 给指定的一个私聊发纯文本。它复用既有家会话作用范围、主动发送条件和投递账本，不改定时逻辑，不写 Telegram 会话或记忆，也不调用 `getUpdates`。它不是双向聊天、群聊、媒体或者普通回复镜像。已有机器人接收端可继续用。

1. 用 BotFather 创建自己的机器人，并在 Telegram 私聊里先向它发送 `/start`。从自己的 Bot API 更新或已有可信集成取得私聊数字 ID；不要把 Token 或聊天 ID 发到 Issue。
2. 在启动 DSH 的进程环境中设置 `DSH_WORLD_TELEGRAM_BOT_TOKEN`。不要把 Token 放进版本库、世界目录、PR 或命令的 URL 示例里。
3. 合并如下字段到当前配置的 dsh-world 段（不要覆盖其他 VA-CfC 设置）并重新加载（还需在控制台完成 VA-CfC 的环境安装和隐私确认）：

```yaml
telegram:
  enabled: true
  privateChatId: '12345'  # 示例，换成自己的私聊 ID
cfc:
  proactive: true
  proactiveChannel: telegram
```

当 VA-CfC 原有条件允许它主动发消息时，才会往该私聊发送，不会因为开关打开就立即发一条。关闭时把 `telegram.enabled` 设回 `false`；如要恢复原渠道，也请还原 `cfc.proactiveChannel`。缺少有效 Token 或私聊 ID 时不发送，不回退到其他收件人。请求结果无法确认时由既有账本标记未知，不自动重发。无 SDK 或额外依赖，需能访问 Telegram Bot API。

本地回归测试使用假 Bot API 验证默认关闭、私聊目标、响应确认和失败处理。真实账号验收应使用单独的测试机器人与测试聊天，核对只发一次，关闭后不再发。

When a Telegram receipt is lost, the world records that dispatch as unknown.
It does not retry the message or treat it as delivered. A later independent
proactive turn is not blocked by that receipt.
