import assert from 'node:assert/strict';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { TelegramApiError, type TelegramApi } from '../../src/ecosystem/telegram/api.ts';
import { resolveTelegramConfig, type TelegramConfig } from '../../src/ecosystem/telegram/config.ts';
import { createTelegramModule } from '../../src/ecosystem/telegram/module.ts';

async function until(check: () => boolean, what: string, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${what}`);
    await new Promise<void>(resolve => setTimeout(resolve, 5));
  }
}

function makeModule(options: {
  config?: Partial<TelegramConfig>;
  consoleEnabled?: boolean;
  sleep?: (ms: number) => Promise<void>;
  getUpdates?: () => Promise<void>;
} = {}) {
  let getUpdatesCalls = 0;
  const api = {
    apiBase: 'http://127.0.0.1:1',
    getMe: async () => ({ id: 777, is_bot: true, first_name: 'test', username: 'test_bot' }),
    getUpdates: async () => {
      getUpdatesCalls += 1;
      await options.getUpdates?.();
      await new Promise<void>(resolve => setTimeout(resolve, 1));
      return [];
    },
  } as unknown as TelegramApi;
  const config = { ...resolveTelegramConfig(undefined), ...(options.config ?? {}) } as TelegramConfig;
  const module = createTelegramModule({
    ctx: { on: () => () => {} } as unknown as Context,
    host: {} as never,
    store: { channelSession: () => undefined, bindChannelSession: () => {}, channelKey: () => undefined } as never,
    roomDir: 'Z:/no/such/dir', roomTitle: '房间', agentPreset: 'test',
    logger: { info() {}, warn() {}, error() {} },
    config: () => config,
    consoleEnabled: () => options.consoleEnabled ?? true,
    api,
    sleep: options.sleep ?? (async () => {}),
    pollTimeoutSec: 0,
  });
  return { module, calls: () => getUpdatesCalls };
}

test('Telegram module 启停：enabled false 时 start 不轮询（console 开关真也没用）', async () => {
  const { module, calls } = makeModule({ config: { enabled: false, botToken: '123:tok' }, consoleEnabled: true });
  module.start();
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  assert.equal(calls(), 0);
  assert.equal(module.status().running, false);
  assert.equal(module.status().available, false);
  module.stop();
});

test('Telegram module 启停：enabled true 但 console telegramEnabled false 不轮询', async () => {
  const { module, calls } = makeModule({ config: { enabled: true, botToken: '123:tok' }, consoleEnabled: false });
  module.start();
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  assert.equal(calls(), 0);
  assert.equal(module.status().running, false);
  assert.equal(module.status().enabled, false);
  module.stop();
});

test('Telegram module 启停：两个都为真才轮询；stop 后 running 归 false', async () => {
  const { module, calls } = makeModule({ config: { enabled: true, botToken: '123:tok' }, consoleEnabled: true });
  assert.equal(module.status().running, false);
  module.start();
  await until(() => calls() > 0, 'getUpdates called');
  assert.equal(module.status().running, true);
  assert.equal(module.status().available, true);
  await until(() => module.status().botId === 777, 'bot info loaded');
  assert.equal(module.status().botUsername, 'test_bot');
  module.stop();
  await until(() => !module.status().running, 'loop stopped');
});

test('Telegram module：token 空时显示未配置、不崩、不轮询', () => {
  const { module, calls } = makeModule({ config: { enabled: true, botToken: '' } });
  module.start();
  assert.equal(calls(), 0);
  const status = module.status();
  assert.equal(status.hasToken, false);
  assert.equal(status.configured, false);
  assert.equal(status.message, '未配置：telegram.botToken 为空');
  module.stop();
});

test('Telegram module：401 停轮询并写 fault，不再 getUpdates', async () => {
  const { module, calls } = makeModule({
    config: { enabled: true, botToken: 'bad' },
    getUpdates: async () => { throw new TelegramApiError({ kind: 'unauthorized', method: 'getUpdates', message: 'Telegram token 无效或已失效（401）' }); },
  });
  module.start();
  await until(() => module.status().fault !== null, 'fault set');
  assert.match(module.status().fault!, /401/);
  assert.equal(module.status().running, false);
  const at = calls();
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  assert.equal(calls(), at, '401 后不再轮询');
  module.stop();
});

test('Telegram module：409 停轮询并写 fault', async () => {
  const { module } = makeModule({
    config: { enabled: true, botToken: 'tok' },
    getUpdates: async () => { throw new TelegramApiError({ kind: 'conflict', method: 'getUpdates', message: 'Telegram getUpdates 被另一个消费者占用（409）' }); },
  });
  module.start();
  await until(() => module.status().fault !== null, 'fault set');
  assert.match(module.status().fault!, /409/);
  assert.equal(module.status().running, false);
  module.stop();
});

test('Telegram module：429 按 retry_after 睡（毫秒）再继续', async () => {
  const sleeps: number[] = [];
  let rateLimited = false;
  const { module } = makeModule({
    config: { enabled: true, botToken: 'tok' },
    sleep: async ms => { sleeps.push(ms); },
    getUpdates: async () => {
      if (!rateLimited) {
        rateLimited = true;
        throw new TelegramApiError({ kind: 'rate_limit', method: 'getUpdates', message: 'Telegram API 限流（429）', retryAfter: 7 });
      }
    },
  });
  module.start();
  await until(() => sleeps.includes(7000), 'retry_after sleep');
  assert.equal(module.status().running, true, '429 之后还继续轮询');
  module.stop();
  await until(() => !module.status().running, 'loop stopped');
});
