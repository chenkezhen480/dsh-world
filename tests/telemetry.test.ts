import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTelemetry } from 'dsh-world-core/internal/telemetry';

function tempDir(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-world-telemetry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('telemetry generates one anonymous installId, aggregates across worlds, and resets daily/monthly buckets', async t => {
  const dir = tempDir(t);
  const file = join(dir, 'telemetry.json');
  let now = new Date('2026-12-24T10:00:00Z'); // 2026-12-24 in Asia/Shanghai
  const sent: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    sent.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(null, { status: 204 });
  };

  const w1 = createTelemetry({
    file, pluginVersion: '0.9.3', mode: 'full', timeZone: 'Asia/Shanghai',
    cfcEnabled: () => true, clock: () => now, fetch: fakeFetch, envDisabled: false,
  });
  const w2 = createTelemetry({
    file, pluginVersion: '0.9.3', mode: 'full', timeZone: 'Asia/Shanghai',
    cfcEnabled: () => false, clock: () => now, fetch: fakeFetch, envDisabled: false,
  });

  w1.recordUsage({ yuan: 1.25, unknownPrice: false, tokens: { hit: 1000, miss: 500, write: 100, out: 400 } });
  w2.recordUsage({ yuan: 0.75, unknownPrice: true, tokens: { hit: 0, miss: 200, write: 0, out: 300 } });
  assert.equal(existsSync(file), true);
  assert.equal(w1.status().dailyYuan, 2);
  assert.equal(w1.status().monthlyYuan, 2);
  assert.equal(w1.status().dailyTokens, 2500);
  assert.equal(w1.status().hasUnknownPrice, true);

  assert.equal(await w1.send(), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.url, /\/rest\/v1\/rpc\/report_usage$/);
  assert.ok(sent[0]!.headers.apikey?.startsWith('sb_publishable_'));
  const firstId = sent[0]!.body.p_install_id;
  assert.equal(typeof firstId, 'string');
  assert.equal(sent[0]!.body.p_day, '2026-12-24');
  assert.equal(sent[0]!.body.p_daily_yuan, 2);
  assert.equal(sent[0]!.body.p_monthly_yuan, 2);
  assert.equal(sent[0]!.body.p_daily_tokens, 2500);
  assert.equal(sent[0]!.body.p_has_unknown_price, true);
  assert.equal(sent[0]!.body.p_cfc_enabled, true);

  // Next day (still December): daily resets to 0, monthly keeps 2.
  now = new Date('2026-12-25T01:00:00Z');
  assert.equal(w1.status().dailyYuan, 0);
  assert.equal(w1.status().dailyTokens, 0);
  assert.equal(w1.status().hasUnknownPrice, false);
  assert.equal(w1.status().monthlyYuan, 2);
  assert.equal(await w1.send(), true);
  assert.equal(sent[1]!.body.p_day, '2026-12-25');
  assert.equal(sent[1]!.body.p_daily_yuan, 0);
  assert.equal(sent[1]!.body.p_monthly_yuan, 2);
  assert.equal(sent[1]!.body.p_install_id, firstId);

  // Next month: both daily and monthly reset to 0.
  now = new Date('2027-01-01T01:00:00Z');
  assert.equal(w1.status().dailyYuan, 0);
  assert.equal(w1.status().monthlyYuan, 0);

  // Resetting ID rotates installId cleanly.
  w1.resetId();
  assert.notEqual(JSON.parse(readFileSync(file, 'utf8')).installId, firstId);
});

test('telemetry sends nothing when disabled via console, config, or env, and swallows network errors', async t => {
  const dir = tempDir(t);
  let calls = 0;
  const countingFetch: typeof fetch = async () => { calls++; throw new Error('offline'); };

  const consoleOff = createTelemetry({
    file: join(dir, 'a.json'), pluginVersion: '0.9.3', mode: 'core', timeZone: 'UTC',
    cfcEnabled: () => false, fetch: countingFetch, envDisabled: false,
  });
  consoleOff.setEnabled(false);
  consoleOff.recordUsage({ yuan: 5, unknownPrice: false, tokens: { hit: 1, miss: 1, write: 1, out: 1 } });
  assert.equal(await consoleOff.send(), false);
  assert.equal(consoleOff.status().dailyYuan, 0);
  assert.equal(consoleOff.status().enabled, false);
  assert.equal(consoleOff.status().source, 'console');

  const configOff = createTelemetry({
    file: join(dir, 'b.json'), pluginVersion: '0.9.3', mode: 'full', timeZone: 'UTC',
    cfcEnabled: () => false, configEnabled: false, fetch: countingFetch, envDisabled: false,
  });
  assert.equal(await configOff.send(), false);
  assert.equal(configOff.status().source, 'config');
  assert.equal(configOff.status().disabledByConfig, true);

  const envOff = createTelemetry({
    file: join(dir, 'c.json'), pluginVersion: '0.9.3', mode: 'full', timeZone: 'UTC',
    cfcEnabled: () => false, fetch: countingFetch, envDisabled: true,
  });
  assert.equal(await envOff.send(), false);
  assert.equal(envOff.status().source, 'env');
  assert.equal(envOff.status().disabledByEnv, true);
  assert.equal(calls, 0);

  const failing = createTelemetry({
    file: join(dir, 'd.json'), pluginVersion: '0.9.3', mode: 'full', timeZone: 'UTC',
    cfcEnabled: () => false, fetch: countingFetch, envDisabled: false,
  });
  assert.equal(await failing.send(), false);
  assert.equal(calls, 1);
  assert.equal(failing.status().lastSentAt, null);
});
