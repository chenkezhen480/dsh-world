import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserCandidates, findBrowser, launchArgs, launchBrowser, runningPort } from '../src/ecosystem/computer/browser/edge.ts';
import { newTarget, pageTargets } from '../src/ecosystem/computer/browser/cdp.ts';

test('Edge is looked for before Chrome, machine-wide before per-user', () => {
  const list = browserCandidates({ 'PROGRAMFILES(X86)': 'X86', PROGRAMFILES: 'PF', LOCALAPPDATA: 'LA' });
  assert.equal(list.length, 6);
  assert.match(list[0]!, /X86.*Microsoft.*Edge.*msedge\.exe$/);
  assert.match(list[2]!, /LA.*msedge\.exe$/);
  assert.match(list[3]!, /X86.*Google.*chrome\.exe$/);
  assert.equal(findBrowser(list, path => path === list[4]), list[4]);
  assert.equal(findBrowser(list, () => false), undefined);
  const linuxList = browserCandidates({}, 'linux');
  assert.ok(linuxList.includes('/usr/bin/microsoft-edge') && linuxList.includes('/usr/bin/google-chrome') && linuxList.includes('/usr/bin/chromium'));
});

test('her browser runs on its own profile, with no origin allowed to the debugging port', () => {
  const args = launchArgs('D:/w/browser');
  assert.ok(args.includes('--user-data-dir=D:/w/browser'));
  assert.ok(args.includes('--remote-debugging-port=0'));
  assert.ok(!args.some(arg => arg.startsWith('--remote-allow-origins')));
  assert.ok(!args.some(arg => arg.startsWith('--headless')));
  assert.ok(args.includes('--disable-extensions'), 'an extension synced in from the partner opens its own windows and edits her pages');
  assert.ok(args.includes('--disable-sync'), 'the partner\'s bookmarks, autofill and extensions stay out of her browser');
});

test('a port file is trusted only when the matching browser endpoint answers on it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'computer-edge-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(await runningPort(dir), 0);
  writeFileSync(join(dir, 'DevToolsActivePort'), '9333\n/devtools/browser/x');
  const answer = (webSocketDebuggerUrl?: string) => (async () => Response.json({ webSocketDebuggerUrl })) as typeof fetch;
  const answering = answer('ws://127.0.0.1:9333/devtools/browser/x');
  assert.equal(await runningPort(dir, answering), 9333);
  for (const url of [undefined, 'ws://127.0.0.1:9333/devtools/browser/other', 'ws://127.0.0.1:9222/devtools/browser/x', 'ws://example.com:9333/devtools/browser/x']) {
    assert.equal(await runningPort(dir, answer(url)), 0);
  }
  const silent = (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch;
  assert.equal(await runningPort(dir, silent), 0);
});

test('page targets must point back to the expected local debugger and page ID', async () => {
  const target = { id: 'a1', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/a1' };
  const answer = (value: unknown) => (async () => Response.json(value)) as typeof fetch;
  assert.deepEqual(await pageTargets(9333, answer([target])), [target]);
  await assert.rejects(pageTargets(9333, answer([{ ...target, id: 'b1' }])), /调试地址不属于/);
  await assert.rejects(newTarget(9444, 'about:blank', answer(target)), /调试地址不属于/);
});

test('a browser that cannot be started is reported, not waited for', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'computer-edge-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(launchBrowser(join(dir, 'missing.exe'), dir, 2000), /浏览器没能启动/);
});
