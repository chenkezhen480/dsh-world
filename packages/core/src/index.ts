import type { Context } from '@deepseek-ai/cordis';
import { CoreConfigSchema, createWorldCore, type CoreConfig } from './coreApp.ts';

export { createWorldRuntime } from './runtime.ts';
export { createWorldCore, CoreConfigSchema, coreConfigFields } from './coreApp.ts';
export type { CoreConfig, WorldCoreHandle, WorldCoreRuntimeHooks, WorldCoreLifeEnv, WorldCoreLifeExtension, WorldCoreOptions } from './coreApp.ts';
export { createChannelRegistry, EMPTY_CHANNEL_REGISTRY } from './channelRegistry.ts';
export type { ChannelDescriptor, ChannelRegistry } from './channelRegistry.ts';
export type { WorldConfig, ConversationRecord, ConversationTurn, ArchiveCursor } from './types.ts';

export const name = 'dsh-world-core';
export const inject = ['agents', 'sessions', 'sessionPersistence', 'llm'];
export type Config = CoreConfig;
export const Config = CoreConfigSchema;

export function apply(ctx: Context, config: Config): void {
  createWorldCore(ctx, config, { packageManifestUrl: new URL('../package.json', import.meta.url) });
}
