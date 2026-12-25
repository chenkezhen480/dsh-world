import type { Message } from '@deepseek-ai/dsh-llm';
import BaseToolFreeCompaction, { foldQuietWakes as foldCoreQuietWakes } from 'dsh-world-core/compaction';
import { WORLD_CHANNEL_REGISTRY } from './channels.ts';

export * from 'dsh-world-core/compaction';

export function foldQuietWakes(messages: readonly Message[], isSendTool: (name: string) => boolean = WORLD_CHANNEL_REGISTRY.isSendTool): readonly Message[] {
  return foldCoreQuietWakes(messages, isSendTool);
}

export default class ToolFreeCompaction extends BaseToolFreeCompaction {
  protected override isSendTool(name: string): boolean {
    return WORLD_CHANNEL_REGISTRY.isSendTool(name);
  }
}
