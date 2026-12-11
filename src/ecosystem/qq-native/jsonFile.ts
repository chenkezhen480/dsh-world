import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { durableWrite, writePrivateFile } from '../../life/lifeStore.ts';

export type JsonLoadResult<T> =
  | { ok: true; found: false }
  | { ok: true; found: true; data: T }
  | { ok: false; error: string };

/**
 * Reads a persisted JSON state file while stripping UTF-8 BOM.
 * Distinguishes ENOENT (first run) from read/parse/shape corruption so callers can enter
 * read-only mode instead of overwriting a damaged file with empty defaults.
 */
export function readJsonState<T>(
  file: string,
  validate: (value: unknown) => value is T,
): JsonLoadResult<T> {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: true, found: false };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const stripped = raw.replace(/^\uFEFF/, '');
  try {
    const parsed: unknown = JSON.parse(stripped);
    if (!validate(parsed)) return { ok: false, error: 'JSON 顶层结构不符合预期' };
    return { ok: true, found: true, data: parsed };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Atomically writes a JSON state file via temp-file + fsync + Windows-safe rename. */
export function writeJsonState(file: string, value: unknown, pretty = false): void {
  mkdirSync(dirname(file), { recursive: true });
  const text = `${pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)}\n`;
  durableWrite(file, text);
}

/**
 * 同 writeJsonState，但文件权限收紧到 0600（Windows 上再加一条只给本人的 ACL）。
 *
 * 给放凭据的文件用。默认的 0666 会被 umask 放成 0644，同机别的账号就能读到
 * 口令；而口令是接入阳台的唯一凭据。
 */
export function writePrivateJsonState(file: string, value: unknown, pretty = false): void {
  mkdirSync(dirname(file), { recursive: true });
  const text = `${pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)}\n`;
  writePrivateFile(file, text);
}
