import { errorText, type Faults } from 'dsh-world-core/internal/faults';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { createListenModule as builtin } from './listen_song/index.ts';
import type { WorldConfig } from 'dsh-world-core/internal/types';
import type { Run } from './listen_song/backend.ts';

interface Options {
  worldDir: string;
  roomDir: string;
  config?: WorldConfig['listen'];
  run?: Run;
}
interface Listener { tools(): ToolDefinition[]; probe(): Promise<void>; stop(): void }
type Load = () => Promise<{ createListenModule(options: Options): Listener }>;
// Resolve only when explicitly selected. The built-in path never imports the optional package.
const entry: string = 'dsh-listen/world';
const loadListener: Load = async () => {
  try { return await import(entry); }
  catch (error) { throw new Error('无法加载 dsh-listen/world，请检查独立包或切回内置后端。' + errorText(error)); }
};

export function createSenses(deps: Options & { enabled(): boolean; faults: Faults }, load?: Load) {
  const external = deps.config?.adapter === 'dsh-listen';
  let current: Listener | undefined;
  let ready = false;
  let pending: Promise<void> | undefined;
  let generation = 0;
  const stop = () => {
    const old = current;
    current = undefined; pending = undefined; ready = false; generation++;
    deps.faults.clear('listen-song');
    old?.stop();
  };
  async function open(ticket: number): Promise<void> {
    try {
      const createListenModule = external ? (await (load ?? loadListener)()).createListenModule : builtin;
      if (generation !== ticket || !deps.enabled()) return;
      const module = createListenModule(external
        ? { worldDir: deps.worldDir, roomDir: deps.roomDir, config: { ...deps.config, offline: deps.config?.offline ?? true }, run: deps.run }
        : deps);
      current = module;
      await module.probe();
      if (generation !== ticket) return;
      if (!deps.enabled()) { stop(); return; }
      const names = module.tools().map(tool => tool.name);
      if (!names.includes('listen_scan') || !names.includes('listen_view') || new Set(names).size !== names.length)
        throw new Error('听歌工具缺失或重名，请核对 dsh-listen/world 版本');
      ready = true; deps.faults.clear('listen-song');
    } catch (error) {
      if (generation !== ticket) return;
      const old = current;
      current = undefined; ready = false;
      old?.stop();
      deps.faults.set('listen-song', '听歌依赖未就绪：' + errorText(error));
    }
  }
  return {
    start(): Promise<void> {
      if (!deps.enabled()) return Promise.resolve();
      if (pending) return pending;
      if (ready) return Promise.resolve();
      const ticket = ++generation;
      pending = open(ticket).finally(() => {
        if (ticket !== generation) return;
        pending = undefined;
        if (ready) generation++;
      });
      return pending;
    },
    stop,
    tools: () => ready && deps.enabled() ? current?.tools() ?? [] : [],
    revision: () => String(generation),
    status: () => ({
      ...(external ? { adapter: 'dsh-listen', offline: deps.config?.offline ?? true, model: deps.config?.model } : {}),
      enabled: deps.enabled(), running: ready && deps.enabled(), checking: pending !== undefined,
    }),
  };
}
export { createCfcInstaller, type CfcEnvSnapshot, type CfcInstaller } from 'dsh-world-core/internal/senses/cfc/installer';
export { createWorldCfcController, type CfcSnapshotView } from 'dsh-world-core/internal/senses/cfc/controller';
