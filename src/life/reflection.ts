import { formatLocalTime } from '../timeContext.ts';
import type { Alarm } from './types.ts';

export type ReflectionMode = 'off' | 'blind' | 'state';
export interface ToolTraceEntry {
  callId: string;
  name: string;
  argsSummary: string;
  status: 'pending' | 'ok' | 'error';
  detail?: string;
}

const MAX_SUMMARY_CHARS = 80;
const clip = (raw: string, limit = MAX_SUMMARY_CHARS): string => {
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
};

/** Compact a raw JSON tool-argument string to a single line capped at 80 characters (+ ellipsis). */
export const summarizeToolArgs = (raw: string): string => clip(raw) || '{}';

/** Stable identity string for comparing whether `state.alarm` changed externally during a turn. */
export const alarmSignature = (alarm: Alarm | undefined): string => (
  alarm ? `${alarm.source}|${alarm.setAt}|${alarm.at}` : 'none'
);

/** Render objective runtime state facts (current alarm + tool trace) without qualitative judgements. */
export function formatStateBlock(input: {
  alarm: Alarm | undefined;
  alarmChangedExternally: boolean;
  alarmFault?: string;
  timeZone: string;
  tools: readonly ToolTraceEntry[];
}): string {
  const { alarm, alarmChangedExternally, alarmFault, timeZone, tools } = input;
  const notes: string[] = [];
  if (alarmChangedExternally) notes.push('注意：本轮期间已有其他会话或调度更新过闹钟');
  if (alarmFault) notes.push(`落盘异常：${alarmFault}`);
  else if (alarm) notes.push('落盘正常');

  const alarmLine = alarm
    ? [`当前闹钟：${alarm.source}`, formatLocalTime(new Date(alarm.at), timeZone), ...(alarm.note ? [`念头「${alarm.note}」`] : []), ...notes].join('，')
    : `当前闹钟：无${notes.length ? `（${notes.join('；')}）` : ''}`;

  const toolSection = tools.length
    ? `本轮实际调用工具：\n${tools.map(tool => {
      const detail = clip(tool.detail ?? '', 100);
      const outcome = tool.status === 'ok' ? '成功'
        : tool.status === 'error' ? `失败${detail ? `: ${detail}` : ''}`
          : '执行中';
      return `- ${tool.name}(${tool.argsSummary}) -> ${outcome}`;
    }).join('\n')}`
    : '本轮实际调用工具：本轮未调用任何工具';

  return `[客观状态]\n${alarmLine}\n${toolSection}`;
}

/** Build the end-of-turn reflection prompt in `blind` (C) or `state` (D) mode. */
export function reflectionText(mode: Exclude<ReflectionMode, 'off'>, stateInput: Parameters<typeof formatStateBlock>[0]): string {
  const lines = [
    '**收尾前的念头**',
    ...(mode === 'state' ? [formatStateBlock(stateInput)] : []),
    '刚才说的和实际上发生的是一回事吗？',
    '说起过去，有没有把印象当成真的记忆？决定接下来做什么，有没有忘了给自己留个提醒？说已经做了的事，真的做了吗？',
    '有需要就去翻翻、看看，漏做的顺手做了，记岔的自然纠正一句。',
    '没什么就到这里，不用再开口。',
  ];
  return lines.join('\n');
}
