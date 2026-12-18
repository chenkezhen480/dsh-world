import { existsSync } from 'node:fs';
import { sharedCfcPaths } from 'dsh-world-core/internal/senses/cfc/env';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { insideDir } from 'dsh-world-core/internal/worldScope';

export interface ListenConfig { python?: string; ffmpeg?: string; demucsPython?: string; musicDir?: string }
export type Run = (command: string, args: string[], signal: AbortSignal, timeout: number, env: NodeJS.ProcessEnv) => Promise<string>;
const scripts = fileURLToPath(new URL('../../../src/senses/listen_song/python/', import.meta.url));
const audioExtensions = new Set(['.wav', '.mp3', '.flac', '.ogg', '.opus', '.m4a', '.aac', '.mp4', '.webm', '.aiff', '.aif', '.wma', '.mkv']);
const tail = (text: string, limit = 12000) => text.trim().slice(-limit);

/** No shell, bounded output and a lifetime owned by the caller. Kill the process tree on cancellation. */
export const runProcess: Run = (command, args, signal, timeout, env) => {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const windows = process.platform === 'win32';
    const child = spawn(command, args, { env, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', failure: Error | undefined;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else accept(tail(out));
    };
    const kill = (error: Error) => {
      if (failure) return;
      failure = error;
      if (!child.pid) return;
      try {
        if (!windows) process.kill(-child.pid, 'SIGKILL');
        else {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.once('error', () => child.kill('SIGKILL'));
          killer.once('close', code => { if (code !== 0) child.kill('SIGKILL'); });
        }
      } catch { child.kill('SIGKILL'); }
    };
    const abort = () => kill(new Error('听歌任务已取消'));
    const timer = setTimeout(() => kill(new Error('听歌任务超时')), timeout);
    child.stdout.on('data', chunk => { out = tail(out + chunk, 100000); });
    child.stderr.on('data', chunk => { err = tail(err + chunk, 16000); });
    child.once('error', error => finish(failure ?? error));
    child.once('close', code => finish(failure ?? (code === 0 ? undefined : new Error(tail(err || out || `进程退出：${code}`, 3000)))));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
};

async function hash(file: string, signal: AbortSignal): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) digest.update(chunk);
  return digest.digest('hex');
}

export function createAudioBackend(deps: { worldDir: string; roomDir: string; config?: ListenConfig; run?: Run }) {
  const cfg = deps.config ?? {};
  let python = cfg.python || (process.platform === 'win32' ? 'python' : 'python3');
  const ffmpeg = cfg.ffmpeg || 'ffmpeg';
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', FFMPEG_PATH: ffmpeg };
  const run = deps.run ?? runProcess;
  const reports = join(deps.worldDir, 'senses', 'listen_song');
  const roots = [deps.roomDir, ...(cfg.musicDir ? [resolve(cfg.musicDir)] : [])];
  async function file(path: string, allowed: string[], audio = false): Promise<string> {
    if (typeof path !== 'string' || !path.trim() || /^[a-z]+:\/\//i.test(path)) throw new Error('请指定本地文件');
    const target = await realpath(isAbsolute(path) ? path : resolve(deps.roomDir, path));
    const realRoots = await Promise.all(allowed.map(root => realpath(root).catch(() => undefined)));
    if (!realRoots.some(root => root && insideDir(root, target))) throw new Error('文件不在她的房间或允许的音乐目录内');
    const info = await stat(target);
    if (!info.isFile() || !info.size) throw new Error('文件不存在或为空');
    if (audio && !audioExtensions.has(extname(target).toLowerCase())) throw new Error('不支持的本地音频格式');
    return target;
  }
  const py = (name: string, args: string[], signal: AbortSignal, timeout = 600000) => run(python, [join(scripts, name), ...args], signal, timeout, env);
  async function verifyOutput(path: string): Promise<void> {
    const info = await stat(path);
    if (!info.isFile() || !info.size) throw new Error('分析产物缺失：' + basename(path));
  }
  async function report(kind: string, input: string, signal: AbortSignal, action: (path: string, dir: string) => Promise<{ text: string; artifacts: string[] }>) {
    signal.throwIfAborted();
    const path = await file(input, roots, true);
    const sha256 = await hash(path, signal);
    await mkdir(reports, { recursive: true });
    const dir = await mkdtemp(join(reports, kind + '-'));
    const result = await action(path, dir);
    signal.throwIfAborted();
    for (const artifact of result.artifacts) await verifyOutput(artifact);
    if (await hash(path, signal) !== sha256) throw new Error('分析期间音源发生变化，请重新分析');
    signal.throwIfAborted();
    await writeFile(join(dir, 'report.json'), JSON.stringify({ kind, input: { path, sha256 }, artifacts: result.artifacts, createdAt: new Date().toISOString() }, null, 2), { signal });
    return tail(result.text) + '\n报告：' + join(dir, 'report.json') + '\n产物：\n' + result.artifacts.join('\n');
  }
  return {
    demucs: Boolean(cfg.demucsPython),
    async probe(signal: AbortSignal): Promise<void> {
      const check = ['-c', 'import librosa,numpy,soundfile,PIL'];
      try {
        await run(python, check, signal, 30000, env);
        await run(ffmpeg, ['-version'], signal, 10000, env);
      } catch (error) {
        signal.throwIfAborted();
        const managed = sharedCfcPaths(join(deps.worldDir, 'senses', 'listen-env')).venvPython;
        if (!existsSync(managed)) throw error;
        await run(managed, check, signal, 60000, env);
        let binary = ffmpeg;
        try { await run(binary, ['-version'], signal, 10000, env); }
        catch {
          signal.throwIfAborted();
          binary = (await run(managed, ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], signal, 30000, env)).trim();
          if (!isAbsolute(binary)) throw new Error('独立环境缺少 FFmpeg');
          await run(binary, ['-version'], signal, 10000, env);
        }
        python = managed;
        env.FFMPEG_PATH = binary;
      }
    },
    scan(path: string, window: number, signal: AbortSignal) {
      if (!Number.isFinite(window) || window <= 0) throw new Error('window 必须大于零；默认 10 秒请省略 window');
      return report('scan', path, signal, async (source, dir) => {
        const basic = join(dir, 'basic.json'), blocks = join(dir, 'blocks.json');
        const a = await py('basic.py', [source, '4', '--json', basic], signal);
        const b = await py('blocks.py', [source, String(window), '--json', blocks], signal);
        return { text: a + '\n' + b, artifacts: [basic, blocks] };
      });
    },
    view(path: string, start: number, end: number | undefined, signal: AbortSignal) {
      if (!Number.isFinite(start) || start < 0 || (end !== undefined && (!Number.isFinite(end) || end <= start))) throw new Error('时间范围须满足 0 <= start < end；分析到歌曲结尾请省略 end');
      return report('view', path, signal, async (source, dir) => {
        const args = [source, '--out', dir, '--start', String(start)];
        if (end !== undefined) args.push('--end', String(end));
        const text = await py('看听.py', args, signal);
        return { text, artifacts: ['spectrogram.png', 'deviation.png', 'per_second.tsv', '摘要.md'].map(name => join(dir, name)) };
      });
    },
    stems(path: string, signal: AbortSignal) {
      const command = cfg.demucsPython;
      if (!command) throw new Error('尚未配置 Demucs 环境');
      return report('stems', path, signal, async (source, dir) => {
        await run(command, ['-m', 'demucs', '--two-stems=vocals', '-n', 'htdemucs', '-o', dir, source], signal, 1800000, env);
        const stemDir = join(dir, 'htdemucs', basename(source, extname(source)));
        return { text: '分轨目录：' + stemDir, artifacts: ['vocals.wav', 'no_vocals.wav'].map(name => join(stemDir, name)) };
      });
    },
    segments(path: string, stemDir: string, sections: string, signal: AbortSignal) {
      return report('segments', path, signal, async (source, dir) => {
        const vocals = await file(join(stemDir, 'vocals.wav'), [reports], true);
        const sectionFile = await file(sections, roots);
        if (extname(sectionFile).toLowerCase() !== '.json') throw new Error('段落文件须为 JSON');
        const before = await Promise.all([hash(vocals, signal), hash(sectionFile, signal)]);
        const text = await py('分段量.py', [source, dirname(vocals), sectionFile], signal);
        const after = await Promise.all([hash(vocals, signal), hash(sectionFile, signal)]);
        if (before.some((value, i) => value !== after[i])) throw new Error('分段输入发生变化');
        const dest = join(dir, 'segments.txt');
        await writeFile(dest, text, { signal });
        return { text: text + '\n时长匹配不代表音源版本相同。', artifacts: [dest] };
      });
    },
  };
}
