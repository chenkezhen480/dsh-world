import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { Faults } from 'dsh-world-core/internal/faults';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import {
  createChannelOnlyVoicePipeline,
  formatVoiceTranscript,
  isVoicePlaceholder,
  REALTIME_VOICE_PREFIX,
  voiceFormatFromMime,
  voiceFormatFromPath,
  type VoiceInput,
  type VoiceTranscriber,
} from 'dsh-world-core/internal/voice';
import { extractRecallSourceText } from 'dsh-world-core/internal/memoryRecall';
import {
  classifyVoiceCue,
  createVoiceTurnScheduler,
  endsInStopCue,
  isConfirmCue,
  isFinishedCue,
  isRefusalCue,
  isShortUtterance,
  isStopCue,
  isTailOnly,
  turnedAround,
  type VoiceCueKind,
  type VoiceDispatch,
} from 'dsh-world-core/internal/voiceLatency';
import { DEFAULT_VOICE_SETTINGS, type VoiceSwitchSettings } from 'dsh-world-core/internal/worldSwitch';
import { decodeToWav16k } from '../src/senses/voice/decode.ts';
import { createVoiceModule } from '../src/senses/voice/index.ts';
import { voiceRoute } from '../src/senses/voice/route.ts';
import { createTelegramMedia } from '../src/ecosystem/telegram/media.ts';
import { createTelegramTextLine } from '../src/ecosystem/telegram/index.ts';
import { openTelegramState } from '../src/ecosystem/telegram/state.ts';
import type { TelegramApi } from '../src/ecosystem/telegram/api.ts';
import { createWechatModule } from '../src/ecosystem/wechat/index.ts';
import { WRITE_HEADER } from 'dsh-world-core/internal/console/routes';

function makeFakeTimers() {
  let nextId = 1;
  let now = 0;
  const tasks = new Map<number, { at: number; fn: () => void }>();
  const timers: LifeTimers = {
    set(fn, ms) {
      const id = nextId++;
      tasks.set(id, { at: now + ms, fn });
      return id;
    },
    clear(handle) {
      tasks.delete(handle as number);
    },
  };
  return {
    clock: () => now,
    timers,
    advance(ms: number) {
      const target = now + ms;
      while (true) {
        let soonest: [number, { at: number; fn: () => void }] | undefined;
        for (const entry of tasks) {
          if (entry[1].at <= target && (!soonest || entry[1].at < soonest[1].at)) soonest = entry;
        }
        if (!soonest) break;
        now = soonest[1].at;
        tasks.delete(soonest[0]);
        soonest[1].fn();
      }
      now = target;
    },
  };
}

function mockRes() {
  let status = 0;
  let headers: Record<string, string | number | string[]> = {};
  let body = '';
  const res = {
    writeHead(code: number, hdrs?: Record<string, string | number | string[]>) {
      status = code;
      if (hdrs) headers = hdrs;
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) body += chunk.toString();
      return res;
    },
  } as unknown as ServerResponse;
  return {
    res,
    get status() { return status; },
    get headers() { return headers; },
    json: () => JSON.parse(body) as Record<string, unknown>,
  };
}

function mockReq(method: string, url: string, headers: Record<string, string> = {}, payload?: unknown): IncomingMessage {
  const raw = payload === undefined ? '' : JSON.stringify(payload);
  const stream = Readable.from(raw ? [Buffer.from(raw)] : []);
  return Object.assign(stream, {
    method,
    url,
    headers: { host: '127.0.0.1:3000', ...headers },
  }) as unknown as IncomingMessage;
}

test('voice contract helpers format transcripts, detect placeholders, and infer formats', () => {
  assert.equal(formatVoiceTranscript({ status: 'ok', text: ' 你好世界 ', engine: 'local-sherpa' }), '[语音：你好世界]');
  assert.equal(formatVoiceTranscript({ status: 'empty', text: '', engine: 'local-sherpa', durationSeconds: 2.6 }), '[语音 3 秒（无有效内容）]');
  assert.equal(formatVoiceTranscript({ status: 'unavailable', text: '', engine: 'none' }), '[语音（未识别）]');
  assert.equal(formatVoiceTranscript({ status: 'failed', text: '', engine: 'local-sherpa', durationSeconds: 4 }), '[语音 4 秒（未识别）]');

  assert.equal(isVoicePlaceholder('[语音]'), true);
  assert.equal(isVoicePlaceholder('[语音 5 秒]'), true);
  assert.equal(isVoicePlaceholder('[语音（未识别）]'), true);
  assert.equal(isVoicePlaceholder('[语音 3 秒（无有效内容）]'), true);
  assert.equal(isVoicePlaceholder('【微信语音，内容暂未读取】'), true);
  assert.equal(isVoicePlaceholder('[语音：今天有点累]'), false);
  assert.equal(isVoicePlaceholder('刚才发的语音听到了吗'), false);

  assert.equal(voiceFormatFromMime('audio/ogg; codecs=opus'), 'ogg-opus');
  assert.equal(voiceFormatFromMime('audio/silk'), 'silk');
  assert.equal(voiceFormatFromMime('audio/mpeg'), 'mp3');
  assert.equal(voiceFormatFromMime('application/octet-stream'), 'unknown');
  assert.equal(voiceFormatFromPath('voice-12.ogg'), 'ogg-opus');
  assert.equal(voiceFormatFromPath('msg.slk'), 'silk');
  assert.equal(voiceFormatFromPath('clip.wav'), 'wav');
  assert.equal(voiceFormatFromPath('clip.m4a'), 'aac');
});

test('channel-only voice pipeline prefers providerTranscript and fails honestly otherwise', async () => {
  const pipe = createChannelOnlyVoicePipeline();
  assert.equal(pipe.status().ready, false);

  const ok = await pipe.transcribe({ source: 'channel', channel: 'qq', providerTranscript: async () => ' 今天有点累 ' });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.text, '今天有点累');
  assert.equal(ok.engine, 'channel');

  const empty = await pipe.transcribe({ source: 'channel', channel: 'qq', providerTranscript: async () => '   ' });
  assert.equal(empty.status, 'unavailable');

  const failed = await pipe.transcribe({ source: 'channel', channel: 'qq', providerTranscript: async () => { throw new Error('boom'); } });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error ?? '', /boom/);

  const noProvider = await pipe.transcribe({ source: 'channel', channel: 'wechat' });
  assert.equal(noProvider.status, 'unavailable');
  assert.equal(noProvider.engine, 'none');
});

test('voiceLatency cues distinguish commands from rhetorical questions', () => {
  assert.equal(isTailOnly('吧了啊嗯'), true);
  assert.equal(isTailOnly('帮我打开'), false);
  assert.equal(isShortUtterance('好了'), true);
  assert.equal(isConfirmCue('嗯确认发吧'), true);
  assert.equal(isRefusalCue('先不发'), true);
  assert.equal(isStopCue('停一下'), true);
  assert.equal(endsInStopCue('打开浏览器。算了，停下。'), true);
  assert.equal(isFinishedCue('好了谢谢'), true);

  // Real self-corrections trigger turn_around.
  assert.equal(turnedAround('帮我发给张三', '帮我发给张三不对'), true);
  assert.equal(classifyVoiceCue('打开微信', '打开微信等等'), 'turn_around');
  // Rhetorical questions must NOT trigger abort.
  assert.equal(turnedAround('今天', '今天是不是下雨了'), false);
  assert.equal(turnedAround('这样', '这样做对不对'), false);
  assert.equal(turnedAround('明天', '明天要不要出去'), false);
  assert.equal(turnedAround('这', '这不是挺好的吗'), false);
});

test('voiceTurnScheduler dispatches speculatively, preempts on correction/stop, and tracks tails', () => {
  const fake = makeFakeTimers();
  const dispatches: VoiceDispatch[] = [];
  const aborts: Array<{ turnId: number; reason: string }> = [];
  const cues: Array<{ cue: VoiceCueKind; text: string }> = [];

  const scheduler = createVoiceTurnScheduler({
    askEveryMs: 1000,
    pauseMs: 700,
    secondPauseOffsetMs: 800,
    clock: fake.clock,
    timers: fake.timers,
    onDispatch: d => dispatches.push(d),
    onAbort: (turnId, reason) => aborts.push({ turnId, reason }),
    onCue: (cue, text) => cues.push({ cue, text }),
  });

  // First partial dispatches immediately (interval elapsed = Infinity).
  scheduler.partial('帮我打开记事本');
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0]!.speculative, true);
  assert.equal(dispatches[0]!.reason, 'interval');

  // Adding a filler tail before final deduplicates instead of double-dispatching.
  scheduler.final('帮我打开记事本吧');
  assert.equal(dispatches.length, 1);
  assert.equal(scheduler.stats().lastFinal, '帮我打开记事本吧');

  // Speculative turn superseded by correction phrase -> abort & tail tracked.
  scheduler.partial('发给张三');
  assert.equal(dispatches.length, 2);
  scheduler.partial('发给张三不对发给李四');
  assert.equal(aborts.length, 1);
  assert.equal(aborts[0]!.reason, 'turn_around');
  assert.equal(cues.at(-1)?.cue, 'turn_around');
  assert.equal(scheduler.stats().inFlightTails, 1);
  scheduler.markTailDone(aborts[0]!.turnId);
  assert.equal(scheduler.stats().inFlightTails, 0);

  // Stop cue aborts without firing pause lookahead.
  fake.advance(1200);
  const countBeforeStop = dispatches.length;
  scheduler.partial('停下');
  assert.equal(cues.at(-1)?.cue, 'stop');
  fake.advance(2000);
  assert.equal(dispatches.length, countBeforeStop);

  // Silence pause lookahead fires when utterance grows within askEveryMs.
  scheduler.partial('查一下今天天气');
  const afterStart = dispatches.length;
  fake.advance(300);
  scheduler.partial('查一下今天天气和明天天气');
  fake.advance(750);
  assert.equal(dispatches.length, afterStart + 1);
  assert.ok(dispatches.at(-1)?.reason === 'interval' || dispatches.at(-1)?.reason === 'pause');
  scheduler.dispose();
});

test('decodeToWav16k rejects raw SILK and missing inputs honestly', async () => {
  await assert.rejects(() => decodeToWav16k({ format: 'silk', audioBytes: new Uint8Array([1, 2, 3]) }), /SILK/);
  await assert.rejects(() => decodeToWav16k({ audioBytes: new Uint8Array(0) }), /没有可用的语音数据/);
  await assert.rejects(() => decodeToWav16k({ audioPath: join(tmpdir(), 'definitely-missing-voice.ogg') }), /不存在/);
});

test('createVoiceModule handles provider-first routing, honest failure on download error, and voiceRoute checks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-voice-mod-'));
  try {
    const faults = new Faults();
    let cfg: VoiceSwitchSettings = { ...DEFAULT_VOICE_SETTINGS };
    const voice = createVoiceModule({
      faults,
      settings: () => cfg,
      updateSettings: patch => { cfg = { ...cfg, ...patch }; return cfg; },
      installer: {
        sharedDir: dir,
        fetcher: async () => new Response('offline', { status: 503 }),
      },
    });

    // Disabled by default -> unavailable without local audio.
    const unavail = await voice.pipeline.transcribe({ source: 'channel', channel: 'wechat' });
    assert.equal(unavail.status, 'unavailable');

    // Provider transcript still works even while local ASR is disabled.
    const prov = await voice.pipeline.transcribe({ source: 'channel', channel: 'qq', providerTranscript: async () => '晚安' });
    assert.equal(prov.status, 'ok');
    assert.equal(prov.text, '晚安');
    assert.equal(voice.status().recent.length, 2);

    // First enable triggers auto-download and reports honest failure when network fails.
    await voice.enable();
    assert.equal(voice.status().state, 'failed');
    assert.equal(voice.status().env.status, 'failed');
    assert.ok(faults.list().some(msg => msg.includes('实时语音')));

    // Route checks: cross-site denied, missing write header denied, bad model/mic rejected, PTT while off -> 409.
    const route = voiceRoute('/dsh-world/worlds/test', ['127.0.0.1:3000'], () => voice);
    const cross = mockRes();
    await route.handler(mockReq('GET', '/dsh-world/worlds/test/console/voice/', { 'sec-fetch-site': 'cross-site' }), cross.res);
    assert.equal(cross.status, 403);

    const noHdr = mockRes();
    await route.handler(mockReq('POST', '/dsh-world/worlds/test/console/voice/settings', { 'content-type': 'application/json' }, { pauseMs: 800 }), noHdr.res);
    assert.equal(noHdr.status, 403);

    const badModel = mockRes();
    await route.handler(mockReq('POST', '/dsh-world/worlds/test/console/voice/settings', { 'content-type': 'application/json', [WRITE_HEADER]: '1' }, { modelId: 'unknown' }), badModel.res);
    assert.equal(badModel.status, 400);

    const badMic = mockRes();
    await route.handler(mockReq('POST', '/dsh-world/worlds/test/console/voice/settings', { 'content-type': 'application/json', [WRITE_HEADER]: '1' }, { microphone: 'mic\nname' }), badMic.res);
    assert.equal(badMic.status, 400);

    const pttOff = mockRes();
    await route.handler(mockReq('POST', '/dsh-world/worlds/test/console/voice/ptt/start', { 'content-type': 'application/json', [WRITE_HEADER]: '1' }, {}), pttOff.res);
    assert.equal(pttOff.status, 409);

    const pauseOff = mockRes();
    await route.handler(mockReq('POST', '/dsh-world/worlds/test/console/voice/pause', { 'content-type': 'application/json', [WRITE_HEADER]: '1' }, {}), pauseOff.res);
    assert.equal(pauseOff.status, 409);

    const okSettings = mockRes();
    await route.handler(mockReq('POST', '/dsh-world/worlds/test/console/voice/settings', { 'content-type': 'application/json', [WRITE_HEADER]: '1' }, { modelId: 'multi-zh-hans-int8', pauseMs: 900, askEveryMs: 800 }), okSettings.res);
    assert.equal(okSettings.status, 200);
    assert.equal(voice.status().settings.modelId, 'multi-zh-hans-int8');
    assert.equal(voice.status().settings.pauseMs, 900);

    // suspend() keeps the instance reusable across world stop/start cycles.
    voice.suspend();
    assert.equal(voice.status().state, 'off');
    await voice.enable();
    assert.equal(voice.isEnabled(), true);
    assert.equal(voice.status().state, 'failed');

    // installNow() while disabled never leaves state stuck in 'installing'.
    voice.disable();
    await voice.installNow();
    assert.notEqual(voice.status().state, 'installing');

    const getRes = mockRes();
    await route.handler(mockReq('GET', '/dsh-world/worlds/test/console/voice/'), getRes.res);
    assert.equal(getRes.status, 200);
    assert.equal((getRes.json().channels as unknown[]).length, 3);

    voice.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Telegram media & textLine transcribe saved ogg/opus voice via injected VoiceTranscriber', async () => {
  const room = await mkdtemp(join(tmpdir(), 'dsh-tg-voice-'));
  try {
    const calls: VoiceInput[] = [];
    const voice: VoiceTranscriber = {
      status: () => ({ ready: true, engine: 'local-sherpa' }),
      async transcribe(input) {
        calls.push(input);
        return { status: 'ok', text: '晚上吃什么', engine: 'local-sherpa', latencyMs: 120 };
      },
    };
    const fakeApi = {
      getMe: async () => ({ id: 99, is_bot: true, first_name: 'Bot', username: 'test_bot' }),
      getUpdates: async () => [],
      getFile: async () => ({ file_id: 'f1', file_path: 'voice/a.ogg', file_size: 4 }),
      downloadFile: async () => Buffer.from('OggS'),
      sendMessage: async () => ({ message_id: 1, date: 1, chat: { id: 42, type: 'private' } }),
    } as unknown as TelegramApi;

    const media = createTelegramMedia({ api: fakeApi, roomDir: room, voice });
    let capturedText = '';
    const line = createTelegramTextLine({
      api: fakeApi,
      state: openTelegramState(join(room, 'telegram.json')),
      media,
      roomDir: room,
      config: { allowUsers: ['42'], allowGroups: [] },
      reply: input => { capturedText = input.text; return '想吃面条'; },
    });

    const result = await line.handleUpdate({
      update_id: 1,
      message: {
        message_id: 7,
        date: 1_700_000_000,
        chat: { id: 42, type: 'private', first_name: 'Alice' },
        from: { id: 42, is_bot: false, first_name: 'Alice' },
        voice: { file_id: 'f1', file_unique_id: 'u1', duration: 3, mime_type: 'audio/ogg', file_size: 4 },
      },
    });
    assert.equal(result.handled, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.channel, 'telegram');
    assert.equal(calls[0]!.format, 'ogg-opus');
    assert.equal(capturedText, '[语音：晚上吃什么]');
  } finally {
    await rm(room, { recursive: true, force: true });
  }
});

test('WeChat module confines voice audioPath to incomingDir and routes valid audio through VoiceTranscriber', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wx-voice-'));
  const incomingDir = join(dir, 'incoming');
  const outsideFile = join(dir, 'secret.ogg');
  const insideFile = join(incomingDir, 'v1.ogg');
  try {
    await (await import('node:fs/promises')).mkdir(incomingDir, { recursive: true });
    await writeFile(outsideFile, 'secret');
    await writeFile(insideFile, 'OggS');
    const seen: VoiceInput[] = [];
    const asked: string[] = [];
    const voice: VoiceTranscriber = {
      status: () => ({ ready: true, engine: 'local-sherpa' }),
      async transcribe(input) {
        seen.push(input);
        return { status: 'ok', text: '我快到了', engine: 'local-sherpa', latencyMs: 80 };
      },
    };
    const wechat = createWechatModule({
      ctx: {
        on: () => () => {},
        agents: { list: () => [] },
        logger: { warn: () => {}, info: () => {} },
        sessions: { flush: async () => {} },
      } as never,
      home: async () => ({
        id: 'home-1',
        status: 'idle',
        ctx: { tools: { register: () => () => {} } },
        session: { id: 'home-1' },
        whenIdle: async () => {},
        inject: () => {},
        steer: () => {},
        followup: (msg: { content: Array<{ type: string; text?: string }> }) => {
          asked.push(msg.content.map(c => c.text ?? '').join(''));
        },
      }) as never,
      file: join(dir, 'wechat.json'),
      incomingDir,
      origin: () => 'http://127.0.0.1:3000',
      allowedHosts: ['127.0.0.1:3000'],
      voice,
    });
    wechat.start();
    const token = (JSON.parse(await readFile(join(dir, 'wechat.json'), 'utf8')) as { token: string }).token;
    const identity = { channel: 'wechat', accountId: 'wx_bot', conversationType: 'private', conversationId: 'wx_alice', speakerId: 'wechat:wx_alice', speakerName: 'Alice' };

    try {
      // Traversal outside incomingDir and directories inside incomingDir are both refused.
      await (await import('node:fs/promises')).mkdir(join(incomingDir, 'subdir'), { recursive: true });
      const dirRes = mockRes();
      await wechat.route.handler(mockReq('POST', '/dsh-world/worlds/default/wechat/ask', { 'content-type': 'application/json', 'x-dsh-world-token': token }, {
        text: '【微信语音，内容暂未读取】',
        identity,
        voice: { audioPath: 'subdir' },
      }), dirRes.res);
      assert.equal(dirRes.status, 400);
      assert.equal(seen.length, 0);

      const badRes = mockRes();
      await wechat.route.handler(mockReq('POST', '/dsh-world/worlds/default/wechat/ask', { 'content-type': 'application/json', 'x-dsh-world-token': token }, {
        text: '【微信语音，内容暂未读取】',
        identity,
        voice: { audioPath: '../secret.ogg' },
      }), badRes.res);
      assert.equal(badRes.status, 400);
      assert.equal(seen.length, 0);

      // Real spoken text is never overwritten when voice metadata also arrives.
      const keepTextRes = mockRes();
      await wechat.route.handler(mockReq('POST', '/dsh-world/worlds/default/wechat/ask', { 'content-type': 'application/json', 'x-dsh-world-token': token }, {
        text: '这是普通文字',
        identity,
        voice: { audioPath: 'v1.ogg', mimeType: 'audio/ogg' },
      }), keepTextRes.res);
      assert.equal(keepTextRes.status, 200);
      assert.equal(seen.length, 0);
      assert.match(asked[0] ?? '', /这是普通文字/);

      // Valid audio inside incomingDir is transcribed via the unified contract when text is placeholder.
      const okRes = mockRes();
      await wechat.route.handler(mockReq('POST', '/dsh-world/worlds/default/wechat/ask', { 'content-type': 'application/json', 'x-dsh-world-token': token }, {
        text: '【微信语音，内容暂未读取】',
        identity,
        voice: { audioPath: 'v1.ogg', mimeType: 'audio/ogg', durationSeconds: 2 },
      }), okRes.res);
      assert.equal(okRes.status, 200, JSON.stringify(okRes.json()));
      assert.equal(seen.length, 1);
      assert.equal(seen[0]!.channel, 'wechat');
      assert.match(asked[1] ?? '', /\[语音：我快到了\]/);
    } finally {
      await wechat.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('console client renders the 实时语音 tab honestly with progress bar and 3-channel status', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (req: () => unknown) => { __test(id: string): { View: unknown } } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, {
    fetch: async () => { throw new Error('unexpected fetch'); },
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  const tested = loaded!.factory(() => react).__test('demo');
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join(' ');
    if (typeof node !== 'object') return String(node);
    const el = node as { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const snap = {
    worldId: 'demo',
    timeZone: 'UTC',
    now: '2026-12-31T00:00:00.000Z',
    running: true,
    name: '小鱼',
    life: null,
    health: [],
    memory: { turns: 0, windowTurns: 100, approxTokens: 0, records: 0, sessions: 0 },
    modules: { voice: { available: true, enabled: true, running: false }, wechat: { available: true, enabled: false, running: false }, qq: { available: true, enabled: false, running: false } },
    voice: {
      enabled: true,
      running: false,
      state: 'installing',
      settings: DEFAULT_VOICE_SETTINGS,
      models: [{ id: 'x-asr-160ms-punct-int8', label: 'X-ASR 160ms 中英流式（推荐）', description: '', sizeBytes: 133_898_007 }],
      env: { status: 'installing', modelId: 'x-asr-160ms-punct-int8', modelsReady: false, pythonReady: false, stage: '正在下载 X-ASR', downloadedBytes: 50 * 1024 * 1024, totalBytes: 100 * 1024 * 1024, sharedDir: '/tmp/voice' },
      scheduler: { activeTurnId: null, lastPartial: '你好', lastFinal: '', dispatches: 2, canceledSpeculative: 1, inFlightTails: 0 },
      channels: [
        { channel: 'qq', label: 'QQ', mode: 'provider-first', detail: '优先 get_record_text' },
        { channel: 'telegram', label: 'Telegram', mode: 'local-decode', detail: 'ogg/opus 本地解码' },
        { channel: 'wechat', label: '微信', mode: 'awaiting-adapter-audio', detail: '待适配器提供音频' },
      ],
      microphones: [{ index: 7, name: 'USB Mic', default: true }],
      recent: [],
      lastPartial: '你好',
    },
  };
  const overview = text(react.createElement(tested.View, { snap, error: null, tick: 0, refresh: () => {} }));
  assert.match(overview, /实时语音/);

  const Voice = (loaded!.factory(() => react) as unknown as { __test(id: string): { Voice: unknown } }).__test('demo').Voice;
  const tabHtml = text(react.createElement(Voice, { voice: snap.voice, zone: 'UTC', refresh: () => {} }));
  assert.match(tabHtml, /不是机器翻译/);
  assert.match(tabHtml, /50\.0 MB \/ 100\.0 MB \(50%\)/);
  assert.match(tabHtml, /QQ/);
  assert.match(tabHtml, /Telegram/);
  assert.match(tabHtml, /微信/);
  assert.match(tabHtml, /抢占取消 1 次/);
  assert.match(tabHtml, /F8/);
  assert.match(tabHtml, /USB Mic（默认）/);
  assert.match(tabHtml, /系统默认设备/);
  assert.match(tabHtml, /刷新/);
});

test('memoryRecall strips REALTIME_VOICE_PREFIX and drops unread voice placeholders', () => {
  assert.equal(extractRecallSourceText(`${REALTIME_VOICE_PREFIX}明天记得带伞`), '明天记得带伞');
  assert.equal(extractRecallSourceText('【微信语音，内容暂未读取】'), '');
  assert.equal(extractRecallSourceText('[语音（未识别）]'), '');
  assert.equal(extractRecallSourceText('[语音 4 秒（无有效内容）]'), '');
  assert.equal(extractRecallSourceText('[语音 3 秒]'), '');
});

test('scheduler configure updates pause and interval thresholds dynamically and reset avoids onAbort', () => {
  const fake = makeFakeTimers();
  const dispatches: VoiceDispatch[] = [];
  const aborts: number[] = [];
  const scheduler = createVoiceTurnScheduler({
    askEveryMs: 5000,
    pauseMs: 5000,
    clock: fake.clock,
    timers: fake.timers,
    onDispatch: d => dispatches.push(d),
    onAbort: turnId => aborts.push(turnId),
  });
  scheduler.partial('第一句');
  assert.equal(dispatches.length, 1);
  scheduler.reset();
  assert.equal(aborts.length, 0);
  assert.equal(scheduler.stats().canceledSpeculative, 0);
  scheduler.configure({ askEveryMs: 500, pauseMs: 300 });
  fake.advance(600);
  scheduler.partial('第一句加上第二句');
  assert.equal(dispatches.length, 2);
  scheduler.dispose();
});

test('createVoiceModule keeps status().enabled synced with persisted switchEnabled while world is stopped', () => {
  const faults = new Faults();
  let persisted = true;
  let worldRunning = false;
  const voice = createVoiceModule({
    faults,
    settings: () => ({ ...DEFAULT_VOICE_SETTINGS }),
    updateSettings: patch => ({ ...DEFAULT_VOICE_SETTINGS, ...patch }),
    switchEnabled: () => persisted,
    worldActive: () => worldRunning,
  });
  assert.equal(voice.status().enabled, true);
  assert.equal(voice.status().worldRunning, false);
  assert.equal(voice.status().canPtt, false);
  assert.ok(voice.status().channels.every(ch => ch.detail.includes('不依赖麦克风模式')));
  persisted = false;
  assert.equal(voice.status().enabled, false);
  voice.stop();
});

test('console client registers the F8 voice HUD overlay slot and keeps F8 disabled when switch is off', async () => {
  const source = await readFile('client/index.js', 'utf8');
  let loaded: { factory: (req: (name: string) => unknown) => { apply(ctx: unknown): void } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
    useEffect: (fn: () => void) => { fn(); },
    useRef: (current: unknown) => ({ current }),
    Fragment: 'fragment',
  };
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const fetches: string[] = [];
  runInNewContext(source, {
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: async (url: string) => {
      fetches.push(url);
      return { ok: true, json: async () => ({ worldIds: ['demo'], defaultWorldId: 'demo', nextOffset: null, enabled: false, worldRunning: false, canPtt: false }) };
    },
    window: {
      __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } },
      addEventListener: (name: string, fn: (e: unknown) => void) => { listeners.set(name, [...(listeners.get(name) ?? []), fn]); },
      removeEventListener: () => {},
    },
  });
  const plugin = loaded!.factory(() => react);
  const registered = new Map<string, () => unknown>();
  plugin.apply({
    sessions: {},
    slots: {
      inject: (_name: string, register: () => unknown) => register(),
      register: (meta: Record<string, unknown>, render: () => unknown) => { registered.set(`${String(meta.name)}:${String(meta.id ?? meta.key ?? '')}`, render); return () => {}; },
    },
  });
  assert.ok(registered.has('shell.overlay:dsh-world-voice-hud'));
  assert.ok(registered.has('conversation.session.header.actions:dsh-world-cottage'));

  // Render overlay HUD so global listeners attach, then verify F8 does nothing while voice switch is off.
  const hudTree = registered.get('shell.overlay:dsh-world-voice-hud')!() as { children: Array<{ type: unknown }> };
  const hudComp = hudTree.children.find(child => typeof child?.type === 'function')?.type as (() => unknown);
  assert.equal(hudComp(), null);
  let prevented = false;
  for (const fn of listeners.get('keydown') ?? []) {
    fn({ key: 'F8', code: 'F8', repeat: false, isComposing: false, preventDefault: () => { prevented = true; } });
  }
  assert.equal(prevented, false);
  assert.ok(!fetches.some(url => url.includes('ptt/start')));

  // Conversation header always keeps a muted mic button when off, clicking prompts to enable 实时语音.
  const launchNode = registered.get('conversation.session.header.actions:dsh-world-cottage')!() as { type: () => { children: Array<{ type?: unknown; props?: Record<string, unknown> } | null> } };
  const launchTree = launchNode.type();
  const micNode = launchTree.children.find(child => child && typeof child.type === 'function' && child.type.name === 'VoiceMicButton');
  assert.ok(micNode, 'VoiceMicButton should mount even when 实时语音 is off');
  const micBtn = (micNode!.type as () => { props: Record<string, unknown>; children: unknown[] })();
  assert.match(String(micBtn.props.className), /\bis-off\b/);
  assert.equal(micBtn.props['aria-disabled'], 'true');
  let toastText = '';
  const prevHud = hudComp;
  assert.equal(prevHud(), null);
  (micBtn.props.onClick as () => void)();
  const afterTree = hudComp() as { children: Array<{ children?: Array<{ children?: unknown[] }> }> };
  toastText = JSON.stringify(afterTree);
  assert.match(toastText, /实时语音/);
});

test('VOICE_WORKER_SCRIPT resolves to packaged src/senses/voice/python/voice_worker.py from both src and lib', async () => {
  const srcMod = await import('../src/senses/voice/index.ts');
  const libMod = await import('../lib/senses/voice/index.js');
  assert.ok(existsSync(srcMod.VOICE_WORKER_SCRIPT), `missing src worker: ${srcMod.VOICE_WORKER_SCRIPT}`);
  assert.ok(existsSync(libMod.VOICE_WORKER_SCRIPT), `missing lib worker: ${libMod.VOICE_WORKER_SCRIPT}`);
  assert.equal(libMod.VOICE_WORKER_SCRIPT, srcMod.VOICE_WORKER_SCRIPT);
  assert.match(libMod.VOICE_WORKER_SCRIPT, /[\\/]src[\\/]senses[\\/]voice[\\/]python[\\/]voice_worker\.py$/);
  const pySource = await readFile(srcMod.VOICE_WORKER_SCRIPT, 'utf8');
  assert.match(pySource, /if __name__ == "__main__":\s*\n\s*main\(\)/);
});

test('scheduler with enableSpeculative=false always dispatches final utterance after pause/interval', () => {
  const fake = makeFakeTimers();
  const dispatches: VoiceDispatch[] = [];
  const scheduler = createVoiceTurnScheduler({
    askEveryMs: 500,
    pauseMs: 400,
    enableSpeculative: false,
    clock: fake.clock,
    timers: fake.timers,
    onDispatch: d => dispatches.push(d),
  });
  scheduler.partial('你好');
  fake.advance(2000);
  assert.equal(dispatches.length, 0, 'speculative turns stay disabled');
  scheduler.final('你好');
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0]!.speculative, false);
  assert.equal(dispatches[0]!.reason, 'final');
  assert.equal(dispatches[0]!.text, '你好');
  scheduler.dispose();
});
