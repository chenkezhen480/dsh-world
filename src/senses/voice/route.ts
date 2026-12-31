import type { IncomingMessage, ServerResponse } from 'node:http';
import { jsonObject, knownHost, readBody, sendJson, type JsonResult } from 'dsh-world-core/internal/http';
import { WRITE_HEADER } from 'dsh-world-core/internal/console/routes';
import type { VoiceSwitchSettings } from 'dsh-world-core/internal/worldSwitch';
import { errorText } from 'dsh-world-core/internal/faults';
import type { VoiceModule } from './index.ts';
import { VOICE_MODELS } from './manifest.ts';

const MAX_BODY_BYTES = 16 * 1024;
const ok = (body: unknown = { ok: true }): JsonResult => ({ status: 200, body });
const bad = (error: string): JsonResult => ({ status: 400, body: { error } });
const conflict = (error: string): JsonResult => ({ status: 409, body: { error } });
const MODEL_IDS = new Set(VOICE_MODELS.map(model => model.id));

function parseSettingsPatch(body: Record<string, unknown> | undefined): { patch?: Partial<VoiceSwitchSettings>; error?: string } {
  if (!body) return { error: '需要 JSON 对象参数' };
  const patch: Partial<VoiceSwitchSettings> = {};
  if (body.mode !== undefined) {
    if (body.mode !== 'ptt' && body.mode !== 'always') return { error: 'mode 只能是 ptt 或 always' };
    patch.mode = body.mode;
  }
  if (body.modelId !== undefined) {
    if (typeof body.modelId !== 'string' || !MODEL_IDS.has(body.modelId)) return { error: '不支持的语音模型 ID' };
    patch.modelId = body.modelId;
  }
  if (body.denoise !== undefined) {
    if (typeof body.denoise !== 'boolean') return { error: 'denoise 必须是布尔值' };
    patch.denoise = body.denoise;
  }
  if (body.voiceprint !== undefined) {
    if (typeof body.voiceprint !== 'boolean') return { error: 'voiceprint 必须是布尔值' };
    patch.voiceprint = body.voiceprint;
  }
  if (body.askEveryMs !== undefined) {
    if (typeof body.askEveryMs !== 'number' || !Number.isInteger(body.askEveryMs) || body.askEveryMs < 0 || body.askEveryMs > 10_000) {
      return { error: 'askEveryMs 必须是 0 到 10000 的整数毫秒值' };
    }
    patch.askEveryMs = body.askEveryMs;
  }
  if (body.pauseMs !== undefined) {
    if (typeof body.pauseMs !== 'number' || !Number.isInteger(body.pauseMs) || body.pauseMs < 200 || body.pauseMs > 10_000) {
      return { error: 'pauseMs 必须是 200 到 10000 的整数毫秒值' };
    }
    patch.pauseMs = body.pauseMs;
  }
  if (body.microphone !== undefined) {
    if (typeof body.microphone !== 'string' || body.microphone.length > 120 || /[\u0000-\u001f\u007f]/.test(body.microphone)) {
      return { error: 'microphone 必须是不含控制字符且不超过 120 字的字符串' };
    }
    patch.microphone = body.microphone.trim();
  }
  if (!Object.keys(patch).length) return { error: '没有需要更新的设置' };
  return { patch };
}

/**
 * Console HTTP route for real-time local streaming ASR, F8 push-to-talk control,
 * and unified channel voice status. Mounted at `<worldPrefix>/console/voice`.
 */
export function voiceRoute(worldPrefix: string, allowedHosts: readonly string[], getVoice: () => VoiceModule | undefined) {
  const prefix = `${worldPrefix}/console/voice`;
  return {
    kind: 'prefix' as const,
    path: prefix,
    async handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
      if (req.headers['sec-fetch-site'] === 'cross-site' || !knownHost(req.headers.host, allowedHosts)) {
        sendJson(res, { status: 403, body: { error: 'forbidden' } });
        return;
      }
      const url = new URL(req.url ?? prefix, 'http://localhost');
      const subPath = url.pathname.slice(prefix.length) || '/';
      const voice = getVoice();
      if (!voice) {
        sendJson(res, { status: 404, body: { error: '实时语音模块未就绪' } });
        return;
      }
      try {
        if (req.method === 'GET') {
          if (subPath === '/' || subPath === '') {
            sendJson(res, ok(voice.status()));
            return;
          }
          sendJson(res, { status: 404, body: { error: 'not found' } });
          return;
        }
        if (req.method !== 'POST') {
          sendJson(res, { status: 405, body: { error: 'method not allowed' }, headers: { allow: 'GET, POST' } });
          return;
        }
        if (req.headers[WRITE_HEADER] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
          sendJson(res, { status: 403, body: { error: 'forbidden' } });
          return;
        }
        const raw = await readBody(req, MAX_BODY_BYTES);
        const body = raw === undefined ? undefined : jsonObject(raw);
        if (body === undefined) {
          sendJson(res, bad('需要合法的 JSON 对象'));
          return;
        }
        switch (subPath) {
          case '/install':
            void voice.installNow();
            sendJson(res, ok({ ok: true, status: voice.status() }));
            return;
          case '/recheck': {
            const env = await voice.recheck();
            sendJson(res, ok({ ok: true, env, status: voice.status() }));
            return;
          }
          case '/microphones': {
            const microphones = await voice.refreshMicrophones();
            sendJson(res, ok({ ok: true, microphones, status: voice.status() }));
            return;
          }
          case '/pause': {
            const paused = await voice.pause();
            sendJson(res, paused ? ok({ ok: true, status: voice.status() }) : conflict('实时语音服务未运行'));
            return;
          }
          case '/resume': {
            const resumed = await voice.resume();
            sendJson(res, resumed ? ok({ ok: true, status: voice.status() }) : conflict('实时语音服务未运行'));
            return;
          }
          case '/ptt/start': {
            const started = await voice.pttStart();
            sendJson(res, started.ok ? ok({ ok: true, status: voice.status() }) : conflict(started.error));
            return;
          }
          case '/ptt/stop': {
            const stopped = await voice.pttStop();
            sendJson(res, stopped.ok ? ok({ ok: true, text: stopped.text, ms: stopped.ms, dispatched: stopped.dispatched, status: voice.status() }) : conflict(stopped.error));
            return;
          }
          case '/ptt/cancel': {
            const canceled = await voice.pttCancel();
            sendJson(res, canceled.ok ? ok({ ok: true, status: voice.status() }) : conflict(canceled.error));
            return;
          }
          case '/clear':
            voice.clearRecent();
            sendJson(res, ok({ ok: true, status: voice.status() }));
            return;
          case '/settings': {
            const parsed = parseSettingsPatch(body);
            if (!parsed.patch) {
              sendJson(res, bad(parsed.error ?? '设置无效'));
              return;
            }
            const settings = voice.updateSettings(parsed.patch);
            sendJson(res, ok({ ok: true, settings, status: voice.status() }));
            return;
          }
          default:
            sendJson(res, { status: 404, body: { error: 'not found' } });
        }
      } catch (error) {
        sendJson(res, { status: 500, body: { error: errorText(error) } });
      }
    },
  };
}
