import { existsSync, readFileSync } from 'node:fs';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { durableWrite } from './life/lifeStore.ts';

const adaptableTools = ['memory_find', 'memory_read', 'wiki_open', 'memory_image', 'note_add'] as const;
const descriptionLimit = 800;
const reasonLimit = 300;
type AdaptableTool = typeof adaptableTools[number];
interface Adaptation { tool: AdaptableTool; description: string; reason: string; day: string }

function validate({ tool, description, reason, day }: Adaptation): Adaptation {
  if (!adaptableTools.includes(tool)) throw new Error('这个工具不支持改写说明');
  if (typeof description !== 'string') throw new Error('description 须为字符串');
  if (typeof reason !== 'string' || !reason.trim() || reason.length > reasonLimit) throw new Error(`reason 填一条不超过 ${reasonLimit} 字的回顾依据`);
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('缺少回顾日期');
  return { tool, description: description.trim(), reason: reason.trim(), day };
}

export function createToolAdaptations(file: string) {
  const stored: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  if (!Array.isArray(stored)) throw new Error('工具适配记录应为列表');
  let entries = new Map<string, Adaptation>(stored.map(entry => {
    const checked = validate(entry);
    return [checked.tool, checked];
  }));
  let revision = 0;
  return {
    revision: () => revision,
    apply(tool: ToolDefinition): ToolDefinition {
      const description = entries.get(tool.name)?.description;
      return description && description.length <= descriptionLimit ? { ...tool, description } : tool;
    },
    save(input: { tool: AdaptableTool; description: string; reason: string }, day: string): void {
      const entry = validate({ ...input, day });
      const length = entry.description.length;
      if (length > descriptionLimit) throw new Error(`description 最多 ${descriptionLimit} 个 UTF-16 码元，当前为 ${length}，请缩短后再提交`);
      const updated = new Map(entries).set(entry.tool, entry);
      durableWrite(file, JSON.stringify([...updated.values()], null, 2) + '\n');
      if ((entries.get(entry.tool)?.description ?? '') !== entry.description) revision++;
      entries = updated;
    },
  };
}

export type ToolAdaptations = ReturnType<typeof createToolAdaptations>;
export const RSI_REVIEW_PROMPT = '回放实际调用时，留意有没有因为工具说明写得不合手而选错工具、填错参数或反复试错。有具体调用作依据时，可以用 rsi_adapt_tool 改写这个工具给自己看的完整说明。保留正确的用法和限制，把容易选错的地方写清楚。没有看到说明和实际用法的偏差就跳过。';

export function rsiTool(adaptations: ToolAdaptations, reviewDay: () => string | undefined) {
  return defineTool({
    name: 'rsi_adapt_tool',
    description: `在家会话的每日回顾中改写以后送给我的工具说明。description 填完整的新说明，最多 ${descriptionLimit} 个 UTF-16 码元，空字符串恢复内置说明。reason 简述哪次调用促成这一改动。保留正确的参数用法和已有的限制。`,
    parameters: {
      tool: { type: 'string', enum: adaptableTools, required: true },
      description: { type: 'string', required: true },
      reason: { type: 'string', required: true },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (input) => {
      const day = reviewDay();
      if (!day) throw new Error('等下一次每日回顾时再改写工具说明');
      adaptations.save(input, day);
      return input.description.trim() ? `已更新 ${input.tool} 的工具说明。` : `已恢复 ${input.tool} 的内置说明。`;
    },
  });
}
