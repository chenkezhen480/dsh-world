import { defineTool } from '@deepseek-ai/dsh-tools';
import { exampleTime, fillMessage, readAlarmMessages } from './messages.ts';

export interface AlarmDescriptions { plan: string; check: string; cancel: string }
export interface LifeToolHost {
  planNext(input: { at?: string; after_minutes?: number }, note: string): string;
  /** With both, check_alarm and cancel_alarm are offered too. */
  checkAlarm?(): string;
  cancelAlarm?(): string;
  /** From the alarm template; the shipped wording otherwise. */
  descriptions?: AlarmDescriptions;
}
export function alarmDescriptions(messages = readAlarmMessages(undefined), values: Record<string, string> = { example: exampleTime('UTC'), fallbackWakeTime: '09:00' }): AlarmDescriptions {
  return { plan: fillMessage(messages, 'plan_next 说明', values), check: fillMessage(messages, 'check_alarm 说明', values), cancel: fillMessage(messages, 'cancel_alarm 说明', values) };
}
const text = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

export function lifeTools(host: LifeToolHost) {
  const descriptions = host.descriptions ?? alarmDescriptions();
  const planNext = defineTool({
    name: 'plan_next',
    description: descriptions.plan,
    parameters: { at: { type: 'string' }, after_minutes: { type: 'number' }, note: { type: 'string', required: true } },
    output: text,
    execute: async ({ at, after_minutes, note }) => {
      // #146: some model routes supply an empty alternate selector instead of omitting it.
      // This exception belongs to plan_next alone; the alarm service still validates the actual time.
      const relative = typeof after_minutes === 'number' && Number.isFinite(after_minutes) && after_minutes > 0;
      const absolute = typeof at === 'string' && at.trim() !== '';
      const paddedAt = relative && typeof at === 'string' && !at.trim();
      const paddedMinutes = absolute && after_minutes === 0;
      return host.planNext({
        ...(at === undefined || paddedAt ? {} : { at }),
        ...(after_minutes === undefined || paddedMinutes ? {} : { after_minutes }),
      }, note);
    },
  });
  const { checkAlarm, cancelAlarm } = host;
  const controls = checkAlarm && cancelAlarm ? [
    defineTool({ name: 'check_alarm', description: descriptions.check, parameters: {}, output: text, execute: async () => checkAlarm.call(host) }),
    defineTool({ name: 'cancel_alarm', description: descriptions.cancel, parameters: {}, output: text, execute: async () => cancelAlarm.call(host) }),
  ] as const : [] as const;
  return [planNext, ...controls] as const;
}

/** The daily outline is a separate tool; the temporary alarm contract stays unchanged. */
export function dayPlanTool(planDay: (plans: readonly { at: string; note: string }[]) => string, description: string) {
  return defineTool({
    name: 'plan_day', description,
    parameters: { plans: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { at: { type: 'string', required: true }, note: { type: 'string', required: true } } } } },
    output: text,
    execute: async ({ plans }) => planDay(plans),
  });
}
