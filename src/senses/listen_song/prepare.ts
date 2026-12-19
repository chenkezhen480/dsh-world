import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedCfcPaths, runCommand } from 'dsh-world-core/internal/senses/cfc/env';
import { defaultEnsureUv } from 'dsh-world-core/internal/senses/cfc/installer';
import { runProcess } from './backend.ts';

const requirements = fileURLToPath(new URL('../../../src/senses/listen_song/python/requirements.txt', import.meta.url));

/** Only called after the console receives explicit network consent. */
export async function prepareListen(worldDir: string, signal: AbortSignal, run = runProcess, ensure = defaultEnsureUv) {
  const paths = sharedCfcPaths(join(worldDir, 'senses', 'listen-env'));
  const uv = await ensure(paths, signal, runCommand);
  const env = { ...process.env, UV_PYTHON_INSTALL_DIR: paths.pythonDir, UV_CACHE_DIR: join(paths.sharedDir, 'cache'), UV_NO_CONFIG: '1' };
  await run(uv, ['venv', '--allow-existing', '--python', '3.11', paths.venvDir], signal, 300000, env);
  await run(uv, ['pip', 'install', '--python', paths.venvPython, '--only-binary', ':all:', '-r', requirements, 'imageio-ffmpeg'], signal, 900000, env);
}
