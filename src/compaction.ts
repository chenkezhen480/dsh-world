import type { RequestMessage } from '@deepseek-ai/dsh-llm';
import BaseToolFreeCompaction, { foldQuietWakes as foldCoreQuietWakes } from 'dsh-world-core/compaction';
import { WORLD_CHANNEL_REGISTRY } from './channels.ts';

export * from 'dsh-world-core/compaction';

export function foldQuietWakes(messages: readonly RequestMessage[], isSendTool: (name: string) => boolean = WORLD_CHANNEL_REGISTRY.isSendTool): readonly RequestMessage[] {
  return foldCoreQuietWakes(messages, isSendTool);
}

export default class ToolFreeCompaction extends BaseToolFreeCompaction {
  protected override isSendTool(name: string): boolean {
    return WORLD_CHANNEL_REGISTRY.isSendTool(name);
  }
}
