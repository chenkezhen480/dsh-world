import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Faults } from 'dsh-world-core/internal/faults';
import { errorText } from 'dsh-world-core/internal/faults';
import type {
  VoiceChannelIntegration,
  VoiceInput,
  VoiceRecentEvent,
  VoiceTranscriber,
  VoiceTranscript,
} from 'dsh-world-core/internal/voice';
import { createVoiceTurnScheduler, type VoiceCueKind, type VoiceDispatch } from 'dsh-world-core/internal/voiceLatency';
import type { VoiceSwitchSettings } from 'dsh-world-core/internal/worldSwitch';
import { decodeToWav16k } from './decode.ts';
import { createVoiceInstaller, type VoiceEnvSnapshot, type VoiceInstallerDeps } from './installer.ts';
import { resolveVoiceModel, VOICE_MODELS } from './manifest.ts';

export const VOICE_WORKER_SCRIPT = fileURLToPath(new URL('../../../src/senses/voice/python/voice_worker.py', import.meta.url));
const MAX_RECENT = 20;
const CALL_TIMEOUT_MS = 45_000;
const WORKER_READY_TIMEOUT_MS = 12_000;
const execFileAsync = promisify(execFile);

export interface VoiceMicrophone {
  index: number;
  name: string;
  default: boolean;
}

function normalizeMicrophones(raw: unknown): VoiceMicrophone[] {
  if (!Array.isArray(raw)) return [];
  const out: VoiceMicrophone[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawName = typeof rec.name === 'string' ? rec.name : '';
    const name = rawName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      index: typeof rec.index === 'number' && Number.isFinite(rec.index) ? rec.index : -1,
      name,
      default: rec.default === true,
    });
  }
  return out;
}

export type VoiceRuntimeState = 'off' | 'installing' | 'starting' | 'listening' | 'ptt' | 'paused' | 'ready' | 'failed';

export interface VoiceSnapshot {
  enabled: boolean;
  running: boolean;
  worldRunning: boolean;
  canPtt: boolean;
  state: VoiceRuntimeState;
  settings: VoiceSwitchSettings;
  models: ReadonlyArray<{ id: string; label: string; description: string; sizeBytes: number }>;
  env: VoiceEnvSnapshot;
  scheduler: ReturnType<ReturnType<typeof createVoiceTurnScheduler>['stats']>;
  channels: readonly VoiceChannelIntegration[];
  microphones: readonly VoiceMicrophone[];
  recent: readonly VoiceRecentEvent[];
  lastPartial: string;
  lastError?: string;
}

export interface VoiceModuleDeps {
  faults: Faults;
  settings(): VoiceSwitchSettings;
  updateSettings(patch: Partial<VoiceSwitchSettings>): VoiceSwitchSettings;
  /** Persisted console switch state so status().enabled stays consistent while the world is stopped. */
  switchEnabled?(): boolean;
  /** Whether the host world life line is currently active; PTT and worker lifecycle follow both this and the switch. */
  worldActive?(): boolean;
  installer?: VoiceInstallerDeps;
  ffmpegBin?: string;
  /** Keep false unless the consumer actually delivers speculative turns; otherwise final() would be suppressed as redundant. */
  enableSpeculative?: boolean;
  onDispatch?(dispatch: VoiceDispatch): void;
  onCue?(cue: VoiceCueKind, text: string): void;
  onAbort?(turnId: number, reason: 'stop' | 'turn_around' | 'superseded'): void;
  onChange?(): void;
}

interface PendingCall {
  resolve(data: Record<string, unknown>): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Shared real-time local voice ASR service + unified channel voice transcriber.
 * - Lifecycle follows the console `voice` switch (`enable` / `disable`), with `suspend()`
 *   keeping the instance reusable across world stop/start cycles and `stop()` disposing permanently.
 * - Supports both continuous streaming listening and explicit F8 push-to-talk (`pttStart`/`pttStop`/`pttCancel`).
 * - Exposes `pipeline: VoiceTranscriber` consumed uniformly by WeChat, QQ, and Telegram voice handlers.
 */
export function createVoiceModule(deps: VoiceModuleDeps) {
  const installer = createVoiceInstaller({
    ...deps.installer,
    onChange: () => deps.onChange?.(),
  });
  const recent: VoiceRecentEvent[] = [];
  const pending = new Map<number, PendingCall>();
  const readyWaiters = new Set<{ resolve(): void; reject(err: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let enabled = false;
  let state: VoiceRuntimeState = 'off';
  let lastError: string | undefined;
  let microphones: VoiceMicrophone[] = [];
  let micProbeInFlight: Promise<VoiceMicrophone[]> | undefined;
  let child: ChildProcess | undefined;
  let workerReady = false;
  let nextId = 1;
  let disposed = false;
  let lifecycleGen = 0;
  let dispatchSeq = 0;

  const isWorldActive = () => deps.worldActive ? deps.worldActive() : true;
  const reportedEnabled = () => deps.switchEnabled ? deps.switchEnabled() : enabled;

  const scheduler = createVoiceTurnScheduler({
    askEveryMs: deps.settings().askEveryMs,
    pauseMs: deps.settings().pauseMs,
    enableSpeculative: deps.enableSpeculative ?? false,
    onDispatch: dispatch => {
      if (!dispatch.speculative) dispatchSeq++;
      deps.onDispatch?.(dispatch);
    },
    onCue: (cue, text) => deps.onCue?.(cue, text),
    onAbort: (turnId, reason) => deps.onAbort?.(turnId, reason),
  });

  function pushRecent(entry: VoiceRecentEvent): void {
    recent.unshift(entry);
    if (recent.length > MAX_RECENT) recent.length = MAX_RECENT;
  }

  function settleReadyWaiters(error?: Error): void {
    for (const waiter of readyWaiters) {
      clearTimeout(waiter.timer);
      if (error) waiter.reject(error);
      else waiter.resolve();
    }
    readyWaiters.clear();
  }

  function waitForWorkerReady(): Promise<void> {
    if (workerReady && child) return Promise.resolve();
    if (!child) return Promise.reject(new Error('实时语音服务未启动'));
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          readyWaiters.delete(waiter);
          reject(new Error('等待本地语音服务就绪超时'));
        }, WORKER_READY_TIMEOUT_MS),
      };
      readyWaiters.add(waiter);
    });
  }

  function failAll(reason: string): void {
    settleReadyWaiters(new Error(reason));
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  }

  function stopWorker(): void {
    const proc = child;
    child = undefined;
    workerReady = false;
    failAll('实时语音服务已停止');
    if (proc) {
      try { proc.stdin?.write(`${JSON.stringify({ op: 'stop' })}\n`); } catch { /* closing */ }
      try { proc.kill(); } catch { /* already exited */ }
    }
    scheduler.reset();
    if (state !== 'installing') state = enabled && isWorldActive() ? 'ready' : 'off';
  }

  function startWorker(): boolean {
    if (disposed || !enabled || !isWorldActive() || child) return Boolean(child);
    const snap = installer.snapshot();
    if (snap.status !== 'ready') return false;
    const cfg = deps.settings();
    const modelDir = installer.paths.modelDir(cfg.modelId);
    const args = [
      VOICE_WORKER_SCRIPT,
      '--model-dir', modelDir,
      '--pause-ms', String(cfg.pauseMs),
      ...(cfg.microphone ? ['--mic', cfg.microphone] : []),
      ...(cfg.mode === 'always' ? ['--listen'] : []),
    ];
    state = 'starting';
    workerReady = false;
    lastError = undefined;
    const proc = spawn(installer.paths.venvPython, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child = proc;
    let stderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-500); });
    proc.on('error', error => {
      if (child !== proc) return;
      child = undefined;
      workerReady = false;
      lastError = errorText(error);
      state = 'failed';
      deps.faults.set('voice', `实时语音进程启动失败：${lastError}`);
      failAll(lastError);
      deps.onChange?.();
    });
    proc.on('exit', (code, signal) => {
      if (child !== proc) return;
      child = undefined;
      workerReady = false;
      if (enabled && isWorldActive() && !disposed) {
        lastError = stderr.trim().split('\n').at(-1)?.trim() || `退出码 ${code ?? signal}`;
        state = 'failed';
        deps.faults.set('voice', `实时语音进程已退出：${lastError}`);
        failAll(lastError);
        deps.onChange?.();
      }
    });
    createInterface({ input: proc.stdout! }).on('line', line => {
      if (child !== proc) return;
      let msg: { id?: number; event?: string; mode?: string; text?: string; ms?: number; message?: string; fatal?: boolean; data?: Record<string, unknown>; error?: string };
      try { msg = JSON.parse(line) as typeof msg; } catch { return; }
      if (typeof msg.event === 'string') {
        if (msg.event === 'ready') {
          workerReady = true;
          state = cfg.mode === 'always' ? 'starting' : 'ready';
          deps.faults.clear('voice');
          settleReadyWaiters();
          void refreshMicrophones();
          deps.onChange?.();
        } else if (msg.event === 'listening') {
          state = msg.mode === 'ptt' ? 'ptt' : 'listening';
          deps.faults.clear('voice');
          deps.onChange?.();
        } else if (msg.event === 'idle') {
          if (state !== 'failed') state = enabled && isWorldActive() ? 'ready' : 'off';
          deps.onChange?.();
        } else if (msg.event === 'partial' && typeof msg.text === 'string') {
          scheduler.partial(msg.text);
          deps.onChange?.();
        } else if (msg.event === 'final' && typeof msg.text === 'string') {
          const clean = msg.text.trim();
          scheduler.final(clean);
          pushRecent({
            at: new Date().toISOString(),
            source: 'mic',
            status: clean ? 'ok' : 'empty',
            engine: 'local-sherpa',
            ...(typeof msg.ms === 'number' && Number.isFinite(msg.ms) ? { latencyMs: msg.ms } : {}),
            chars: clean.length,
          });
          deps.onChange?.();
        } else if (msg.event === 'error' && typeof msg.message === 'string') {
          lastError = msg.message;
          if (msg.fatal) state = 'failed';
          deps.faults.set('voice', msg.message);
          deps.onChange?.();
        }
        return;
      }
      if (msg.id === undefined) return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error !== undefined) entry.reject(new Error(msg.error));
      else entry.resolve(msg.data ?? {});
    });
    return true;
  }

  function refreshMicrophones(): Promise<VoiceMicrophone[]> {
    if (micProbeInFlight) return micProbeInFlight;
    const task = (async () => {
      try {
        if (child && workerReady) {
          const data = await callWorker('list_mics');
          microphones = normalizeMicrophones(data.microphones);
        } else if (existsSync(installer.paths.venvPython)) {
          const { stdout } = await execFileAsync(installer.paths.venvPython, ['-u', VOICE_WORKER_SCRIPT, '--probe'], {
            timeout: 5_000,
            windowsHide: true,
          });
          const parsed = JSON.parse(stdout.trim() || '{}') as { microphones?: unknown };
          microphones = normalizeMicrophones(parsed.microphones);
        }
      } catch {
        // Keep last known device list on transient probe failure.
      } finally {
        micProbeInFlight = undefined;
        deps.onChange?.();
      }
      return [...microphones];
    })();
    micProbeInFlight = task;
    return task;
  }

  function callWorker(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (!child?.stdin) return Promise.reject(new Error('实时语音服务未运行'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('本地语音识别超时'));
      }, CALL_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      child!.stdin!.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  }

  async function transcribeLocal(input: VoiceInput): Promise<VoiceTranscript> {
    const started = Date.now();
    if (!enabled) return { status: 'unavailable', text: '', engine: 'none', latencyMs: 0, error: '实时语音开关未开启' };
    if (!isWorldActive()) return { status: 'unavailable', text: '', engine: 'none', latencyMs: 0, error: '世界尚未启动' };
    if (installer.snapshot().status !== 'ready') return { status: 'unavailable', text: '', engine: 'none', latencyMs: 0, error: '本地语音模型尚未安装完成' };
    if (!child && !startWorker()) return { status: 'unavailable', text: '', engine: 'none', latencyMs: 0, error: '本地语音服务未能启动' };
    let wav;
    try {
      wav = await decodeToWav16k({
        ...(input.audioPath !== undefined ? { audioPath: input.audioPath } : {}),
        ...(input.audioBytes !== undefined ? { audioBytes: input.audioBytes } : {}),
        ...(input.format !== undefined ? { format: input.format } : {}),
        ...(deps.ffmpegBin !== undefined ? { ffmpegBin: deps.ffmpegBin } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      });
      await waitForWorkerReady();
      const result = await callWorker('transcribe', { path: wav.path });
      const text = typeof result.text === 'string' ? result.text.trim() : '';
      const latencyMs = typeof result.ms === 'number' ? result.ms : (Date.now() - started);
      return {
        status: text ? 'ok' : 'empty',
        text,
        engine: 'local-sherpa',
        latencyMs,
        ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }),
      };
    } catch (error) {
      return {
        status: 'failed',
        text: '',
        engine: 'local-sherpa',
        latencyMs: Date.now() - started,
        error: errorText(error),
        ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }),
      };
    } finally {
      await wav?.cleanup();
    }
  }

  const pipeline: VoiceTranscriber = {
    status: () => {
      if (!enabled) return { ready: false, engine: 'none', reason: '实时语音开关未开启' };
      if (!isWorldActive()) return { ready: false, engine: 'none', reason: '世界未运行' };
      const env = installer.snapshot();
      if (env.status !== 'ready') return { ready: false, engine: 'none', reason: env.error || env.stage || '本地语音模型未就绪' };
      return { ready: true, engine: 'local-sherpa' };
    },
    async transcribe(input: VoiceInput): Promise<VoiceTranscript> {
      const started = Date.now();
      let result: VoiceTranscript;
      if (input.providerTranscript) {
        try {
          const text = (await input.providerTranscript())?.trim() ?? '';
          if (text) {
            result = {
              status: 'ok',
              text,
              engine: 'channel',
              latencyMs: Date.now() - started,
              ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }),
            };
            pushRecent({ at: new Date().toISOString(), source: input.source, ...(input.channel ? { channel: input.channel } : {}), status: result.status, engine: result.engine, latencyMs: result.latencyMs, ...(result.durationSeconds === undefined ? {} : { durationSeconds: result.durationSeconds }), chars: text.length });
            deps.onChange?.();
            return result;
          }
        } catch (error) {
          if (!input.audioPath && !input.audioBytes) {
            result = { status: 'failed', text: '', engine: 'channel', latencyMs: Date.now() - started, error: errorText(error) };
            pushRecent({ at: new Date().toISOString(), source: input.source, ...(input.channel ? { channel: input.channel } : {}), status: result.status, engine: result.engine, latencyMs: result.latencyMs, chars: 0, error: result.error });
            deps.onChange?.();
            return result;
          }
        }
      }
      if (input.audioPath || input.audioBytes) {
        result = await transcribeLocal(input);
      } else {
        result = {
          status: 'unavailable',
          text: '',
          engine: 'none',
          latencyMs: Date.now() - started,
          error: '通道未提供语音转写文本或可解码音频',
          ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }),
        };
      }
      pushRecent({ at: new Date().toISOString(), source: input.source, ...(input.channel ? { channel: input.channel } : {}), status: result.status, engine: result.engine, latencyMs: result.latencyMs, ...(result.durationSeconds === undefined ? {} : { durationSeconds: result.durationSeconds }), chars: result.text.length, ...(result.error ? { error: result.error } : {}) });
      deps.onChange?.();
      return result;
    },
  };

  async function enable(): Promise<void> {
    if (disposed) return;
    const gen = ++lifecycleGen;
    enabled = true;
    lastError = undefined;
    if (!isWorldActive()) {
      state = 'off';
      deps.onChange?.();
      return;
    }
    const cfg = deps.settings();
    const probed = await installer.probe(cfg.modelId, { denoise: cfg.denoise, voiceprint: cfg.voiceprint });
    if (gen !== lifecycleGen || !enabled || !isWorldActive() || disposed) return;
    if (probed.status !== 'ready') {
      state = 'installing';
      deps.onChange?.();
      const installed = await installer.install(cfg.modelId, { denoise: cfg.denoise, voiceprint: cfg.voiceprint });
      if (gen !== lifecycleGen || !enabled || !isWorldActive() || disposed) return;
      if (installed.status !== 'ready') {
        state = 'failed';
        lastError = installed.error;
        if (lastError) deps.faults.set('voice', `实时语音模型安装失败：${lastError}`);
        deps.onChange?.();
        return;
      }
    }
    deps.faults.clear('voice');
    startWorker();
    deps.onChange?.();
  }

  function disable(): void {
    lifecycleGen++;
    enabled = false;
    installer.cancel();
    stopWorker();
    state = 'off';
    lastError = undefined;
    deps.faults.clear('voice');
    deps.onChange?.();
  }

  /** Suspends the worker/download when the world stops while keeping the instance reusable on next start. */
  function suspend(): void {
    lifecycleGen++;
    enabled = false;
    installer.cancel();
    stopWorker();
    state = 'off';
    lastError = undefined;
    deps.faults.clear('voice');
    deps.onChange?.();
  }

  const channels = (): readonly VoiceChannelIntegration[] => [
    { channel: 'qq', label: 'QQ', mode: 'provider-first', detail: '优先使用 OneBot get_record_text；有本地音频文件时直接复用模型解析，不依赖麦克风模式' },
    { channel: 'telegram', label: 'Telegram', mode: 'local-decode', detail: '接收 .ogg/opus 后通过 ffmpeg 解码并复用本地模型解析，不依赖麦克风模式' },
    { channel: 'wechat', label: '微信', mode: 'awaiting-adapter-audio', detail: 'TS 边界已接入统一语音管线；待 Windows 适配器提供音频文件后直接复用模型解析，不依赖麦克风模式' },
  ];

  return {
    pipeline,
    scheduler,
    enable,
    disable,
    suspend,
    installNow: () => {
      const gen = lifecycleGen;
      const cfg = deps.settings();
      state = 'installing';
      lastError = undefined;
      deps.onChange?.();
      return installer.install(cfg.modelId, { denoise: cfg.denoise, voiceprint: cfg.voiceprint }).then(snap => {
        if (gen !== lifecycleGen) {
          if (!enabled) state = snap.status === 'failed' ? 'failed' : 'off';
          deps.onChange?.();
          return snap;
        }
        if (snap.status === 'ready') {
          if (enabled && isWorldActive()) {
            deps.faults.clear('voice');
            startWorker();
          } else {
            state = 'off';
          }
        } else if (snap.status === 'failed') {
          state = 'failed';
          lastError = snap.error;
          if (lastError) deps.faults.set('voice', `实时语音模型安装失败：${lastError}`);
        } else {
          state = enabled && isWorldActive() ? 'ready' : 'off';
        }
        deps.onChange?.();
        return snap;
      });
    },
    recheck: async () => {
      const cfg = deps.settings();
      const env = await installer.probe(cfg.modelId, { denoise: cfg.denoise, voiceprint: cfg.voiceprint });
      void refreshMicrophones();
      return env;
    },
    refreshMicrophones,
    async pause(): Promise<boolean> {
      if (!child) return false;
      await callWorker('pause');
      state = 'paused';
      deps.onChange?.();
      return true;
    },
    async resume(): Promise<boolean> {
      if (!child) return false;
      await callWorker('resume');
      state = deps.settings().mode === 'always' ? 'listening' : 'ready';
      deps.onChange?.();
      return true;
    },
    async pttStart(): Promise<{ ok: true } | { ok: false; error: string }> {
      if (disposed || !enabled) return { ok: false, error: '实时语音开关未开启' };
      if (!isWorldActive()) return { ok: false, error: '世界尚未启动' };
      const env = installer.snapshot();
      if (env.status !== 'ready') {
        return { ok: false, error: env.status === 'installing' ? '本地语音模型正在下载中，请稍候' : '本地语音模型未就绪，请先在「实时语音」页下载模型' };
      }
      if (!child && !startWorker()) return { ok: false, error: '本地语音服务未能启动' };
      try {
        await waitForWorkerReady();
        if (!enabled || !isWorldActive() || !child) return { ok: false, error: '实时语音已关闭' };
        await callWorker('ptt_start');
        state = 'ptt';
        deps.onChange?.();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    },
    async pttStop(): Promise<{ ok: true; text: string; ms: number; dispatched: boolean } | { ok: false; error: string }> {
      if (!child) return { ok: false, error: '当前没有进行中的按住说话' };
      const beforeDispatch = dispatchSeq;
      try {
        const res = await callWorker('ptt_stop');
        const text = typeof res.text === 'string' ? res.text.trim() : '';
        const ms = typeof res.ms === 'number' && Number.isFinite(res.ms) ? res.ms : 0;
        const dispatched = dispatchSeq > beforeDispatch;
        deps.onChange?.();
        return { ok: true, text, ms, dispatched };
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    },
    async pttCancel(): Promise<{ ok: true } | { ok: false; error: string }> {
      if (!child) return { ok: true };
      try {
        await callWorker('ptt_cancel');
        scheduler.abort();
        deps.onChange?.();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    },
    clearRecent(): void { recent.length = 0; deps.onChange?.(); },
    updateSettings(patch: Partial<VoiceSwitchSettings>): VoiceSwitchSettings {
      const next = deps.updateSettings(patch);
      scheduler.configure({
        ...(patch.askEveryMs !== undefined ? { askEveryMs: next.askEveryMs } : {}),
        ...(patch.pauseMs !== undefined ? { pauseMs: next.pauseMs } : {}),
      });
      if (enabled && isWorldActive() && (patch.modelId !== undefined || patch.mode !== undefined || patch.microphone !== undefined || patch.pauseMs !== undefined)) {
        stopWorker();
        if (installer.snapshot().status === 'ready') startWorker();
      }
      if (patch.denoise !== undefined || patch.voiceprint !== undefined || patch.modelId !== undefined) {
        void installer.probe(next.modelId, { denoise: next.denoise, voiceprint: next.voiceprint });
      }
      deps.onChange?.();
      return next;
    },
    status: (): VoiceSnapshot => {
      const stats = scheduler.stats();
      const env = installer.snapshot();
      const worldRunning = isWorldActive();
      const switchOn = reportedEnabled();
      const canPtt = enabled && worldRunning && env.status === 'ready';
      return {
        enabled: switchOn,
        worldRunning,
        canPtt,
        running: child !== undefined && (state === 'listening' || state === 'ptt' || state === 'ready' || state === 'paused'),
        state: env.status === 'installing' ? 'installing' : state,
        settings: deps.settings(),
        models: VOICE_MODELS.map(m => ({ id: m.id, label: m.label, description: m.description, sizeBytes: m.archive.size })),
        env,
        scheduler: stats,
        channels: channels(),
        microphones: [...microphones],
        recent: [...recent],
        lastPartial: stats.lastPartial,
        ...(lastError ? { lastError } : {}),
      };
    },
    isEnabled: () => enabled,
    resolveModel: resolveVoiceModel,
    stop(): void {
      disposed = true;
      suspend();
      scheduler.dispose();
    },
  };
}
export type VoiceModule = ReturnType<typeof createVoiceModule>;
