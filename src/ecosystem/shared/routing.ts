import z from '@deepseek-ai/schemastery';

export function sharedChannelConfigFields(labels: {
  forwardOwn: string;
  contextMessages?: string;
  batchQuietMs?: string;
  bindHomeAll?: string;
  bindHomeNone?: string;
}) {
  return {
    autoReply: z.boolean().default(true),
    forwardOwn: z.boolean().default(true).description(labels.forwardOwn),
    contextMessages: labels.contextMessages ? z.number().default(6).description(labels.contextMessages) : z.number().default(6),
    batchQuietMs: labels.batchQuietMs ? z.number().default(10_000).description(labels.batchQuietMs) : z.number().default(10_000),
    groupTrigger: z.union([z.const('mention').description('只接被叫到的（被 @ / 被引用我的话 / 命中关键词）'), z.const('all').description('每句都接')]).default('mention'),
    groupTriggers: z.dict(z.union([z.const('mention').description('只接被叫到的'), z.const('all').description('每句都接')])).default({}),
    groupKeywords: z.array(z.string()).default([]),
    mutedUntil: z.string().default(''),
    bindHomeSession: z.union([
      z.const('owner').description('只有主人私聊用我的家会话'),
      z.const('all').description(labels.bindHomeAll ?? '群和私聊都用我的家会话'),
      z.const('none').description(labels.bindHomeNone ?? '各自用独立会话'),
      z.const(''),
    ]).default('owner'),
  };
}
