import { appendFileSync, closeSync, constants, fchmodSync, fstatSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationMessageRef } from '../archive.ts';
import type { AffectPulse } from './backends.ts';
import type { Turn } from './turn.ts';

export interface VoiceSource {
  sourceSessionId?: string;
  turnId?: string;
  inputMessages?: readonly ConversationMessageRef[];
  replyMessage?: ConversationMessageRef;
}

interface VoiceSample extends VoiceSource {
  ts: string;
  recordedAt: string;
  triggeredAt?: string;
  reflectionCalls?: number;
  kind: Turn['kind'] | 'preview' | 'alarm' | 'reflection' | 'group';
  stage: 'preview' | 'committed' | 'decision';
  innerVoice: string;
  provider?: string;
  model?: string;
  pulse?: AffectPulse;
  degraded?: boolean;
  expectsReply?: boolean;
  expectReply?: number;
  silent?: boolean;
  memoryRefs?: readonly string[];
  ref?: string | null;
  valence?: number;
  arousal?: number;
  mood?: string;
}

interface ArchiveOptions {
  worldDir: string;
  worldId: string;
  weightsId: string;
  scorer: 'llm-inline' | 'local-qwen';
  scale?: 'levels' | 'numeric';
  onWrite(success: boolean): void;
}

/** One private stream per world. Never truncate previous samples or read them into the chat context. */
export function createVoiceArchive({ worldDir, worldId, weightsId, scorer, scale, onWrite }: ArchiveOptions) {
  const dir = join(worldDir, 'cfc');
  const file = join(dir, 'inner-voice.jsonl');
  return ({ degraded, ...sample }: VoiceSample) => {
    try {
      const scoreStatus = degraded ? 'degraded' : sample.pulse ? 'ok' : 'unscored';
      const line = JSON.stringify({ schemaVersion: 1, worldId, weightsId, scorer, scale, scoreStatus, ...sample }) + '\n';
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND;
      const fd = openSync(file, process.platform === 'win32' ? flags : flags | constants.O_NOFOLLOW, 0o600);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unexpected voice archive target');
        if (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
        appendFileSync(fd, line, 'utf8');
      } finally {
        closeSync(fd);
      }
    } catch {
      // Never put private text or filesystem errors in the world console.
      onWrite(false);
      return;
    }
    onWrite(true);
  };
}
