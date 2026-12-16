import { errorText, type Faults } from '../faults.ts';
import { createListenModule } from './listen_song/index.ts';
import type { ListenConfig, Run } from './listen_song/backend.ts';

export function createSenses(deps: { worldDir: string; roomDir: string; config?: ListenConfig; enabled(): boolean; faults: Faults; run?: Run }) {
  let current: ReturnType<typeof createListenModule> | undefined;
  let ready = false;
  let pending: Promise<void> | undefined;
  let generation = 0;
  const stop = () => {
    current?.stop(); current = undefined; pending = undefined; ready = false;
    generation++;
    deps.faults.clear('listen-song');
  };
  return {
    start(): Promise<void> {
      if (!deps.enabled()) return Promise.resolve();
      if (current) return pending ?? Promise.resolve();
      const module = createListenModule(deps);
      current = module;
      pending = module.probe().then(() => {
        if (current !== module) return;
        ready = true; generation++; deps.faults.clear('listen-song');
      }, error => {
        if (current !== module) return;
        module.stop(); current = undefined; ready = false;
        deps.faults.set('listen-song', '听歌依赖未就绪：' + errorText(error));
      }).finally(() => { if (!current || current === module) pending = undefined; });
      return pending;
    },
    stop,
    tools: () => ready && deps.enabled() ? current?.tools() ?? [] : [],
    revision: () => String(generation),
    status: () => ({ enabled: deps.enabled(), running: ready && deps.enabled(), checking: pending !== undefined }),
  };
}
export { createCfcInstaller, type CfcEnvSnapshot, type CfcInstaller } from './cfc/installer.ts';
export { createWorldCfcController, type CfcSnapshotView } from './cfc/controller.ts';
