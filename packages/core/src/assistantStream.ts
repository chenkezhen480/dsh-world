import type { SessionEvent } from '@deepseek-ai/dsh-session';

type AssistantMessage = SessionEvent<'assistant/message'>['data'];

/** The settled message is interrupted if the host says so or its last finish hit the output limit. */
export function assistantInterrupted({ interrupted, stream }: AssistantMessage): boolean {
  if (interrupted) return true;
  for (let i = stream.length - 1; i >= 0; i--) {
    const entry = stream[i];
    if (entry?.type === 'chunk' && entry.chunk.type === 'finish') return entry.chunk.reason.kind === 'max-tokens';
  }
  return false;
}
