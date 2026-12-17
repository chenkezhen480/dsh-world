import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { writePrivateFile } from '../../life/lifeStore.ts';

/** 收紧 JSON 文件权限到 0600（Windows 上只给本人 ACL），适合存放口令等凭据。 */
export function writePrivateJsonState(file: string, value: unknown, pretty = false): void {
  mkdirSync(dirname(file), { recursive: true });
  const text = `${pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)}\n`;
  writePrivateFile(file, text);
}
