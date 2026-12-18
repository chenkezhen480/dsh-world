import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

const repoRoot = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const coreRoot = join(repoRoot, 'packages', 'core');

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTs(full, out);
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

const FORBIDDEN_IMPORTS = [
  /ecosystem\//i,
  /cottage\//i,
  /listen_song/i,
  /memoryStarmap/i,
  /dsh-world-room/i,
  /^ws$/,
];

test('packages/core/src has zero reverse imports into ecosystem, cottage, listen_song, starmap, or ws', () => {
  const srcRoot = join(coreRoot, 'src');
  const files = walkTs(srcRoot);
  assert.ok(files.length > 40, 'core source tree must be populated');
  const violations: string[] = [];
  const importRe = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(text))) {
      const spec = match[1]!;
      if (FORBIDDEN_IMPORTS.some(pattern => pattern.test(spec))) {
        violations.push(`${relative(coreRoot, file)} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Forbidden imports inside packages/core/src:\n${violations.join('\n')}`);
});

test('packages/core/package.json stays lean with zero channel dependencies or heavy assets', () => {
  const pkg = JSON.parse(readFileSync(join(coreRoot, 'package.json'), 'utf8')) as {
    name: string;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    files?: string[];
  };
  assert.equal(pkg.name, 'dsh-world-core');
  assert.ok(!('ws' in (pkg.dependencies ?? {})), 'core must not depend on ws');
  assert.ok(!('dsh-world-room' in (pkg.peerDependencies ?? {})), 'core must not declare dsh-world-room peer');
  const files = (pkg.files ?? []).join('\n');
  assert.doesNotMatch(files, /starmap|kde-wayland|wechat|listen_song/i, 'core package files exclude ecosystem assets');
  for (const required of [
    join(coreRoot, 'templates', 'world-prompt.md'),
    join(coreRoot, 'templates', 'alarm.md'),
    join(coreRoot, 'assets', 'cfc', 'qwen-embedding.py'),
    join(coreRoot, 'cordis.patch.yml'),
  ]) {
    assert.ok(existsSync(required), `missing required core asset: ${relative(coreRoot, required)}`);
  }
});
