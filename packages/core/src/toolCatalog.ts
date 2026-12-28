import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-compaction';
import type { Session } from '@deepseek-ai/dsh-session';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ChannelRegistry } from './channelRegistry.ts';
import { registerScopedTool } from './worldScope.ts';

const coreLabels = {
  photos: 'Album photos',
};
type GroupName = keyof typeof coreLabels | (string & {});
type Dispose = () => void;
export interface ToolGroupOptions {
  description?: string;
  beforeOpen?(): void;
  left?: Dispose;
}
interface Group { tools: readonly ToolDefinition[]; allowed(): boolean; description?: string; beforeOpen?(): void; close?: Dispose; closeAtTurnEnd?: boolean }
interface CatalogEntry { groups: Map<GroupName, Group>; directory?: Dispose }

function registerTools(agent: Agent, tools: readonly ToolDefinition[], allowed: () => boolean, left?: Dispose): Dispose {
  const registrations: Dispose[] = [];
  const dispose = () => {
    for (const stop of registrations.splice(0).reverse()) {
      try { stop(); } catch { /* The host may already have disposed the agent scope. */ }
    }
  };
  try { for (const tool of tools) registrations.push(registerScopedTool(agent, tool, allowed, left)); }
  catch (error) { dispose(); throw error; }
  return dispose;
}

function closeGroup(group: Group): void {
  const close = group.close;
  delete group.close;
  delete group.closeAtTurnEnd;
  close?.();
}

export function createToolCatalog(ctx: Context, channels?: ChannelRegistry) {
  const labels: Record<string, string> = { ...coreLabels, ...channels?.toolGroupLabels() };
  const labelOf = (name: string, entry?: CatalogEntry) => entry?.groups.get(name)?.description ?? labels[name] ?? name;
  const entries = new WeakMap<Session, CatalogEntry>();
  const openTurns = new WeakSet<Session>();
  ctx.on('agent/disposed', ({ agent }) => {
    openTurns.delete(agent.session);
    for (const group of entries.get(agent.session)?.groups.values() ?? []) closeGroup(group);
    entries.delete(agent.session);
  });
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') { openTurns.add(session); return; }
    if (event.type === 'compaction/end' && event.data.error === undefined) {
      const inTurn = openTurns.has(session) || event.data.turn !== null;
      for (const group of entries.get(session)?.groups.values() ?? []) {
        if (!group.close) continue;
        // An in-turn compaction (cold or pressure) runs after this step's tool assembly; wait until turn/end so tools don't vanish mid-step.
        if (inTurn) group.closeAtTurnEnd = true;
        else closeGroup(group);
      }
      return;
    }
    if (event.type !== 'turn/end') return;
    openTurns.delete(session);
    for (const group of entries.get(session)?.groups.values() ?? []) {
      if (group.closeAtTurnEnd) closeGroup(group);
    }
  });

  function advertise(agent: Agent, entry: CatalogEntry): void {
    entry.directory?.();
    delete entry.directory;
    if (!entry.groups.size) return;
    const names = [...entry.groups.keys()].sort();
    const tool = defineTool({
      name: 'open_tool_group',
      description: `Open a module's tool group when its tools are not yet available so you can call them on the next step. ${names.map(name => `${name}: ${labelOf(name, entry)}`).join('; ')}.`,
      parameters: { group: { type: 'string', enum: names, required: true } },
      output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
      execute: async ({ group: name }) => {
        const key = name as GroupName;
        const group = entry.groups.get(key);
        if (!group?.allowed()) throw new Error(`工具目录「${name}」当前不可用`);
        if (!group.close) group.beforeOpen?.();
        const alreadyOpen = group.close !== undefined;
        delete group.closeAtTurnEnd;
        group.close ??= registerTools(agent, group.tools, () => group.close !== undefined && group.allowed());
        const available = group.tools.map(tool => tool.name).join('、');
        return alreadyOpen
          ? `「${labelOf(key, entry)}」目录已开启，可以直接使用：${available}。`
          : `已打开「${labelOf(key, entry)}」目录。下一步可用：${available}。`;
      },
    });
    entry.directory = registerScopedTool(agent, tool, () => [...entry.groups.values()].some(group => group.allowed()));
  }

  return {
    isOpen(session: Session, name: GroupName): boolean {
      const group = entries.get(session)?.groups.get(name);
      return group?.close !== undefined && group.allowed();
    },
    offer(agent: Agent, name: GroupName, tools: readonly ToolDefinition[], allowed: () => boolean, options?: Pick<ToolGroupOptions, 'description' | 'beforeOpen'>): Dispose {
      const entry = entries.get(agent.session) ?? { groups: new Map<GroupName, Group>() };
      entries.set(agent.session, entry);
      if (entry.groups.has(name)) throw new Error(`工具目录重复注册：${name}`);
      const group: Group = {
        tools, allowed,
        ...(options?.description ? { description: options.description } : {}),
        ...(options?.beforeOpen ? { beforeOpen: options.beforeOpen } : {}),
      };
      entry.groups.set(name, group);
      try { advertise(agent, entry); }
      catch (error) { entry.groups.delete(name); advertise(agent, entry); throw error; }
      return () => {
        if (entry.groups.get(name) !== group) return;
        closeGroup(group);
        entry.groups.delete(name);
        advertise(agent, entry);
      };
    },
  };
}

export type ToolCatalog = ReturnType<typeof createToolCatalog>;

/** A module can also be mounted directly by a host without the world's shared catalog. */
export function offerToolGroup(catalog: ToolCatalog | undefined, agent: Agent, name: GroupName, tools: readonly ToolDefinition[], allowed: () => boolean, extra?: Dispose | ToolGroupOptions): Dispose {
  const options = typeof extra === 'function' ? { left: extra } : extra;
  return catalog ? catalog.offer(agent, name, tools, allowed, options) : registerTools(agent, tools, allowed, options?.left);
}
