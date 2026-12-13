import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { createAudioBackend, type ListenConfig, type Run } from './backend.ts';

const output = { schema: { type: 'string' as const }, render: (_args: unknown, text: string) => [{ type: 'text' as const, text }] };

export function createListenModule(deps: { worldDir: string; roomDir: string; config?: ListenConfig; run?: Run }) {
  const backend = createAudioBackend(deps);
  const lifetime = new AbortController();
  const active = (signal: AbortSignal) => AbortSignal.any([signal, lifetime.signal]);
  const path = { type: 'string' as const, required: true as const, description: 'Local audio path in your room or the configured music directory' };
  const tools: ToolDefinition[] = [
    defineTool({ name: 'listen_scan', description: 'Measure a local song: duration, tempo estimate, pitch classes and frequency-band energy. Measurements are not subjective listening impressions.', output,
      parameters: { path, window: { type: 'number', description: 'Seconds per block, default 10' } },
      execute: async ({ path, window: rawWindow }, context) => {
        const window = (rawWindow === undefined || rawWindow === null || rawWindow === 0 ? 10 : rawWindow) as number;
        return backend.scan(path, window, active(context.signal));
      } }),
    defineTool({ name: 'listen_view', description: 'Inspect a song or time interval: spectrum, per-second measurements and plots.', output,
      parameters: { path, start: { type: 'number', description: 'Start in seconds, default 0' }, end: { type: 'number', description: 'End in seconds, optional' } },
      execute: async ({ path, start: rawStart, end: rawEnd }, context) => {
        const start = (rawStart === undefined || rawStart === null ? 0 : rawStart) as number;
        const end = (rawEnd === undefined || rawEnd === null || (rawEnd === 0 && start === 0) ? undefined : rawEnd) as number | undefined;
        return backend.view(path, start, end, active(context.signal));
      } }),
  ];
  if (backend.demucs) {
    tools.push(defineTool({ name: 'listen_stems', description: 'Separate a local song into vocals and accompaniment using the configured Demucs environment. First use may download model weights.', output,
      parameters: { path }, execute: async ({ path }, context) => backend.stems(path, active(context.signal)) }));
    tools.push(defineTool({ name: 'listen_segments', description: 'Measure a song by sections using a previous stem directory and a local JSON file containing sections [{name,a,b}] in seconds.', output,
      parameters: { path, stemDir: { type: 'string', required: true }, sections: { type: 'string', required: true } },
      execute: async ({ path, stemDir, sections }, context) => backend.segments(path, stemDir, sections, active(context.signal)) }));
  }
  return { tools: () => lifetime.signal.aborted ? [] : tools, probe: () => backend.probe(lifetime.signal), stop: () => lifetime.abort() };
}
