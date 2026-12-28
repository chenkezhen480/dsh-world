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

function appendPrivateJsonl(dir: string, file: string, record: object) {
  const line = JSON.stringify(record) + '\n';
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
}

/** One private stream per world. Never truncate previous samples or read them into the chat context. */
export function createVoiceArchive({ worldDir, worldId, weightsId, scorer, scale, onWrite }: ArchiveOptions) {
  const dir = join(worldDir, 'cfc');
  const file = join(dir, 'inner-voice.jsonl');
  return ({ degraded, ...sample }: VoiceSample) => {
    try {
      const scoreStatus = degraded ? 'degraded' : sample.pulse ? 'ok' : 'unscored';
      appendPrivateJsonl(dir, file, { schemaVersion: 1, worldId, weightsId, scorer, scale, scoreStatus, ...sample });
    } catch {
      // Never put private text or filesystem errors in the world console.
      onWrite(false);
      return;
    }
    onWrite(true);
  };
}

export interface ReflectionErrorClassification {
  reason:
    | 'timeout'
    | 'expired'
    | 'budget_exhausted'
    | 'route_unavailable'
    | 'invalid_json'
    | 'invalid_summary'
    | 'invalid_operation'
    | 'invalid_reflection'
    | 'invalid_memory'
    | 'invalid_pulse'
    | 'invalid_budget'
    | 'invalid_role'
    | 'http_error'
    | 'unknown';
  errorName: string;
  message?: string;
  status?: number;
  code?: string;
}

const KNOWN_REFLECTION_REASONS: Readonly<Record<string, ReflectionErrorClassification['reason']>> = {
  'Reflection expired': 'expired',
  'Expired private call': 'expired',
  'Reflection request budget exhausted': 'budget_exhausted',
  'Private route unavailable': 'route_unavailable',
  'Private JSON must be an object': 'invalid_json',
  'Invalid reflection summary': 'invalid_summary',
  'Invalid reflection operation': 'invalid_operation',
  'Invalid reflection': 'invalid_reflection',
  'Memory revoked': 'invalid_memory',
  'Invalid memory query': 'invalid_memory',
  'Invalid memory choice': 'invalid_memory',
  'Memory already read': 'invalid_memory',
  'Memory not opened': 'invalid_memory',
  'Missing inline reflection pulse': 'invalid_pulse',
  'Invalid reflection pulse': 'invalid_pulse',
  'Invalid reflection request budget': 'invalid_budget',
  '角色输出格式无效': 'invalid_role',
  '角色字段无效，禁止转发原始响应': 'invalid_role',
};

function safeSingleLine(text: string, maxLen = 200): string {
  const cleaned = text.replace(/[\r\n\t\0]+/g, ' ').replace(/\s+/g, ' ').trim();
  return [...cleaned].slice(0, maxLen).join('');
}

/** Classify a CfC reflection error without echoing private JSON snippets or long response bodies. */
export function classifyReflectionError(
  error: unknown,
  ctx: { callAborted: boolean; outerAborted: boolean; localAborted: boolean },
): ReflectionErrorClassification {
  const errObj = error && typeof error === 'object' ? error as Record<string, unknown> : undefined;
  const errorName = error instanceof Error && error.name ? safeSingleLine(error.name, 48) : typeof error;
  const rawMessage = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const statusCandidate = errObj?.status ?? errObj?.statusCode;
  const status = typeof statusCandidate === 'number' && Number.isInteger(statusCandidate) && statusCandidate >= 100 && statusCandidate <= 599
    ? statusCandidate
    : undefined;
  const codeCandidate = errObj?.code;
  const code = typeof codeCandidate === 'string' && /^[A-Za-z0-9_.:-]{1,48}$/.test(codeCandidate)
    ? codeCandidate
    : undefined;

  if ((ctx.callAborted && !ctx.outerAborted && !ctx.localAborted) || errorName === 'TimeoutError') {
    return { reason: 'timeout', errorName, ...(rawMessage ? { message: safeSingleLine(rawMessage) } : {}), ...(status ? { status } : {}), ...(code ? { code } : {}) };
  }
  if (error instanceof SyntaxError) {
    // V8 SyntaxError messages can echo tokens from private JSON payloads; never persist the raw message.
    return { reason: 'invalid_json', errorName, message: 'JSON parse error' };
  }
  const known = KNOWN_REFLECTION_REASONS[rawMessage];
  if (known) {
    return { reason: known, errorName, message: rawMessage };
  }
  if (status !== undefined) {
    return { reason: 'http_error', errorName, status, ...(rawMessage ? { message: safeSingleLine(rawMessage) } : {}), ...(code ? { code } : {}) };
  }
  return {
    reason: 'unknown',
    errorName,
    ...(rawMessage ? { message: safeSingleLine(rawMessage) } : {}),
    ...(code ? { code } : {}),
  };
}

export interface CfcErrorRecord extends ReflectionErrorClassification {
  ts: string;
  recordedAt: string;
  slot: 'reflection';
  triggeredAt: string;
  durationMs: number;
  phase?: string;
  call?: number;
  provider?: string;
  model?: string;
  aborted: { outer: boolean; local: boolean; call: boolean };
  revisionChanged: boolean;
  ledgerPending: boolean;
  roomAllowed?: boolean;
}

/** Best-effort private error stream for diagnosing CfC failures without exposing private content. */
export function createCfcErrorLog({ worldDir, worldId, weightsId }: { worldDir: string; worldId: string; weightsId: string }) {
  const dir = join(worldDir, 'cfc');
  const file = join(dir, 'errors.jsonl');
  return (record: CfcErrorRecord) => {
    try {
      appendPrivateJsonl(dir, file, { schemaVersion: 1, worldId, weightsId, ...record });
    } catch {
      // Never cascade an error-log write failure into another fault slot.
    }
  };
}
