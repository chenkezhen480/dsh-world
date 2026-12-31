import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { VoiceFormat } from 'dsh-world-core/internal/voice';

const execFileAsync = promisify(execFile);
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const DECODE_TIMEOUT_MS = 30_000;

export interface DecodedWav {
  path: string;
  cleanup(): Promise<void>;
}

/**
 * Decodes channel voice audio (ogg-opus, wav, mp3, aac, amr, pcm16) into a temporary
 * 16 kHz mono 16-bit PCM WAV file for local Sherpa-ONNX recognition. Uses strict argv
 * execution (no shell interpolation) and always exposes cleanup.
 */
export async function decodeToWav16k(input: {
  audioPath?: string;
  audioBytes?: Uint8Array;
  format?: VoiceFormat;
  ffmpegBin?: string;
  signal?: AbortSignal;
}): Promise<DecodedWav> {
  if (input.format === 'silk') {
    throw new Error('暂不支持直接解码 SILK 语音（需先由通道层或 SILK 解码器转换）');
  }
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-voice-'));
  const cleanup = async () => { await rm(workDir, { recursive: true, force: true }).catch(() => {}); };
  try {
    let sourcePath = input.audioPath;
    if (!sourcePath) {
      if (!input.audioBytes || input.audioBytes.byteLength === 0) throw new Error('没有可用的语音数据');
      if (input.audioBytes.byteLength > MAX_AUDIO_BYTES) throw new Error('语音数据超过 20 MB 上限');
      sourcePath = join(workDir, 'input.bin');
      await writeFile(sourcePath, input.audioBytes);
    } else {
      if (!existsSync(sourcePath)) throw new Error(`语音文件不存在：${sourcePath}`);
      const info = await stat(sourcePath);
      if (!info.isFile() || info.size === 0) throw new Error('语音文件为空或不是普通文件');
      if (info.size > MAX_AUDIO_BYTES) throw new Error('语音文件超过 20 MB 上限');
    }

    const outPath = join(workDir, 'audio-16k.wav');
    const ffmpeg = input.ffmpegBin?.trim() || 'ffmpeg';
    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (input.format === 'pcm16') {
      args.push('-f', 's16le', '-ar', '16000', '-ac', '1');
    }
    args.push('-i', sourcePath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outPath);
    try {
      await execFileAsync(ffmpeg, args, { timeout: DECODE_TIMEOUT_MS, windowsHide: true, signal: input.signal });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') throw new Error('未找到 ffmpeg，无法解码该语音格式');
      throw new Error(`ffmpeg 解码语音失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return { path: outPath, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
