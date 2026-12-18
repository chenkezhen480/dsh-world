export { createWorldRuntime } from './runtime.ts';
export type { WorldConfig, ConversationRecord, ConversationTurn, ArchiveCursor } from './types.ts';
export const name = 'dsh-world-core';
export const inject = ['agents', 'sessions', 'sessionPersistence', 'llm'];
