import type { SpeakerIdentity } from './channelIdentity.ts';

export type VoiceSourceKind = 'mic' | 'channel';

export type VoiceFormat = 'pcm16' | 'wav' | 'ogg-opus' | 'silk' | 'amr' | 'mp3' | 'aac' | 'unknown';

export type VoiceTranscriptStatus = 'ok' | 'empty' | 'unavailable' | 'failed';

export type VoiceEngineKind = 'channel' | 'local-sherpa' | 'external' | 'none';

/**
 * Unified inbound voice descriptor shared by real-time microphone ASR and external channels
 * (WeChat, QQ, Telegram, etc.). Channels pass either a platform-native transcript callback,
 * a readable local audio file/buffer, or both; the pipeline resolves them in priority order
 * without fabricating text when audio cannot be read.
 */
export interface VoiceInput {
  source: VoiceSourceKind;
  channel?: string;
  messageId?: string;
  identity?: SpeakerIdentity;
  durationSeconds?: number;
  format?: VoiceFormat;
  mimeType?: string;
  audioPath?: string;
  audioBytes?: Uint8Array;
  /** Optional platform-native transcription hook (e.g. QQ OneBot `get_record_text`). */
  providerTranscript?: () => Promise<string | undefined>;
  signal?: AbortSignal;
}

export interface VoiceTranscript {
  status: VoiceTranscriptStatus;
  text: string;
  engine: VoiceEngineKind;
  durationSeconds?: number;
  latencyMs?: number;
  error?: string;
  partial?: boolean;
}

export interface VoiceTranscriberStatus {
  ready: boolean;
  engine: VoiceEngineKind;
  reason?: string;
}

export interface VoiceTranscriber {
  transcribe(input: VoiceInput): Promise<VoiceTranscript>;
  status(): VoiceTranscriberStatus;
}

export interface VoiceChannelIntegration {
  channel: string;
  label: string;
  mode: 'provider-first' | 'local-decode' | 'awaiting-adapter-audio';
  detail: string;
}

export interface VoiceRecentEvent {
  at: string;
  source: VoiceSourceKind;
  channel?: string;
  status: VoiceTranscriptStatus;
  engine: VoiceEngineKind;
  latencyMs?: number;
  durationSeconds?: number;
  chars: number;
  error?: string;
}

/** Canonical display format for transcribed channel voice messages across WeChat, QQ, and Telegram. */
export function formatVoiceTranscript(result: VoiceTranscript, options?: { durationSeconds?: number }): string {
  const clean = result.text.trim();
  if (result.status === 'ok' && clean) return `[语音：${clean}]`;
  const dur = options?.durationSeconds ?? result.durationSeconds;
  const durationLabel = typeof dur === 'number' && Number.isFinite(dur) && dur > 0 ? ` ${Math.round(dur)} 秒` : '';
  if (result.status === 'empty') return `[语音${durationLabel}（无有效内容）]`;
  return `[语音${durationLabel}（未识别）]`;
}

/** Canonical display prefix for real-time microphone utterances sent to the home session. */
export const REALTIME_VOICE_PREFIX = '[实时语音] ';

/** Identifies unread/placeholder voice markers that must not be treated as spoken human text. */
export const VOICE_PLACEHOLDER_RE = /^\[语音(?:\s+\d+\s*秒)?(?:（[^）]*）)?\]$|^【微信语音，内容暂未读取】$/;

export function isVoicePlaceholder(text: string): boolean {
  return VOICE_PLACEHOLDER_RE.test(text.trim());
}

export function voiceFormatFromMime(mimeType: string | undefined): VoiceFormat {
  const mime = (mimeType ?? '').trim().toLowerCase().split(';', 1)[0] ?? '';
  if (!mime) return 'unknown';
  if (mime === 'audio/ogg' || mime === 'audio/opus' || mime === 'application/ogg') return 'ogg-opus';
  if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave') return 'wav';
  if (mime === 'audio/pcm' || mime === 'audio/l16') return 'pcm16';
  if (mime === 'audio/silk' || mime === 'audio/x-silk') return 'silk';
  if (mime === 'audio/amr' || mime === 'audio/amr-wb') return 'amr';
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return 'mp3';
  if (mime === 'audio/aac' || mime === 'audio/mp4' || mime === 'audio/m4a' || mime === 'audio/x-m4a') return 'aac';
  return 'unknown';
}

export function voiceFormatFromPath(filePath: string | undefined): VoiceFormat {
  const lower = (filePath ?? '').trim().toLowerCase();
  if (!lower) return 'unknown';
  if (/\.(ogg|oga|opus)$/.test(lower)) return 'ogg-opus';
  if (/\.wav$/.test(lower)) return 'wav';
  if (/\.(pcm|s16le)$/.test(lower)) return 'pcm16';
  if (/\.(silk|slk|aud)$/.test(lower)) return 'silk';
  if (/\.amr$/.test(lower)) return 'amr';
  if (/\.mp3$/.test(lower)) return 'mp3';
  if (/\.(aac|m4a|mp4)$/.test(lower)) return 'aac';
  return 'unknown';
}

/**
 * Minimal fallback transcriber used when no local/external ASR runtime is configured:
 * delegates solely to `input.providerTranscript()` and reports honest `unavailable` otherwise.
 */
export function createChannelOnlyVoicePipeline(): VoiceTranscriber {
  return {
    status: () => ({ ready: false, engine: 'none', reason: '实时本地语音 ASR 未开启或模型未下载' }),
    async transcribe(input: VoiceInput): Promise<VoiceTranscript> {
      const started = Date.now();
      if (input.providerTranscript) {
        try {
          const text = (await input.providerTranscript())?.trim() ?? '';
          const latencyMs = Date.now() - started;
          if (text) return { status: 'ok', text, engine: 'channel', latencyMs, ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }) };
          return { status: 'unavailable', text: '', engine: 'channel', latencyMs, error: '平台未返回语音转写文本' };
        } catch (error) {
          return {
            status: 'failed',
            text: '',
            engine: 'channel',
            latencyMs: Date.now() - started,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      return {
        status: 'unavailable',
        text: '',
        engine: 'none',
        latencyMs: Date.now() - started,
        error: '未开启本地语音识别且通道未提供转写结果',
      };
    },
  };
}
