import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { registerScopedTool } from './worldScope.ts';

const labels = {
  qq: 'QQ 聊天、群成员和文件',
  wechat: '微信聊天、图片和表情包',
  computer: '浏览器、电脑和已学会的操作',
  photos: '相册里的照片',
};
type GroupName = keyof typeof labels;
type Dispose = () => void;
interface Group { tools: readonly ToolDefinition[]; allowed(): boolean; close?: Dispose }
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
  close?.();
}

export function createToolCatalog(ctx: Context) {
  const entries = new WeakMap<Session, CatalogEntry>();
  ctx.on('agent/disposed', ({ agent }) => { entries.delete(agent.session); });
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return;
    for (const group of entries.get(session)?.groups.values() ?? []) closeGroup(group);
  });

  function advertise(agent: Agent, entry: CatalogEntry): void {
    entry.directory?.();
    delete entry.directory;
    if (!entry.groups.size) return;
    const names = [...entry.groups.keys()].sort();
    const tool = defineTool({
      name: 'open_tool_group',
      description: `需要使用某个模块时先打开它的目录，下一步就能调用该组工具。${names.map(name => `${name}：${labels[name]}`).join('；')}。`,
      parameters: { group: { type: 'string', enum: names, required: true } },
      output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
      execute: async ({ group: name }) => {
        const key = name as GroupName;
        const group = entry.groups.get(key);
        if (!group?.allowed()) throw new Error(`工具目录「${name}」当前不可用`);
        group.close ??= registerTools(agent, group.tools, () => group.close !== undefined && group.allowed());
        return `已打开「${labels[key]}」目录。下一步可用：${group.tools.map(tool => tool.name).join('、')}。`;
      },
    });
    entry.directory = registerScopedTool(agent, tool, () => [...entry.groups.values()].some(group => group.allowed()));
  }

  return {
    offer(agent: Agent, name: GroupName, tools: readonly ToolDefinition[], allowed: () => boolean): Dispose {
      const entry = entries.get(agent.session) ?? { groups: new Map<GroupName, Group>() };
      entries.set(agent.session, entry);
      if (entry.groups.has(name)) throw new Error(`工具目录重复注册：${name}`);
      const group: Group = { tools, allowed };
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
export function offerToolGroup(catalog: ToolCatalog | undefined, agent: Agent, name: GroupName, tools: readonly ToolDefinition[], allowed: () => boolean, left?: Dispose): Dispose {
  return catalog ? catalog.offer(agent, name, tools, allowed) : registerTools(agent, tools, allowed, left);
}
