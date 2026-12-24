import * as sessionHost from '@deepseek-ai/dsh-session';
import type { PluginRecord, PluginRecordMap, PluginRecordType, Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session';

interface SessionRecords {
  appendPluginRecord<K extends Extract<keyof PluginRecordMap, PluginRecordType>>(session: Session, type: K, data: NoInfer<PluginRecordMap[K]>): SessionSeq;
  pluginRecordOf(event: SessionEvent): PluginRecord | undefined;
}

function hasRecordHelpers(candidate: unknown): candidate is SessionRecords {
  return !!candidate && typeof candidate === 'object'
    && typeof Reflect.get(candidate, 'appendPluginRecord') === 'function'
    && typeof Reflect.get(candidate, 'pluginRecordOf') === 'function';
}

// DSH 0.3 moved the record helpers from the session contract to the store plugin.
const sessionStorePackage = '@deepseek-ai/dsh-session-store';
async function loadSessionRecords(): Promise<SessionRecords> {
  const candidate: unknown = hasRecordHelpers(sessionHost) ? sessionHost : await import(sessionStorePackage);
  if (!hasRecordHelpers(candidate)) {
    throw new Error('dsh-world: host session record helpers (appendPluginRecord, pluginRecordOf) are unavailable');
  }
  return candidate;
}

const records = await loadSessionRecords();

export function appendPluginRecord<K extends Extract<keyof PluginRecordMap, PluginRecordType>>(
  session: Session,
  type: K,
  data: NoInfer<PluginRecordMap[K]>,
): SessionSeq {
  return records.appendPluginRecord(session, type, data);
}

export function pluginRecordOf(event: SessionEvent): PluginRecord | undefined {
  return records.pluginRecordOf(event);
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'agent-preset/selected': { agentPreset: string };
  }
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { compaction: true; }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Each part keeps its archive scope. No batch marker means the legacy one-message format. */
    'dsh-world-history': { kind: 'dsh-world-history'; form: 'recall'; worldId?: string; scope?: string;
      syncedSeq?: number; syncedAt?: number;
      batch?: { id: string; size: number; part: 'chat' | 'catalog' | 'notes' } };
    /** 别处的近期记录：热会话首步按块追加的跨会话新增轮次，不动开头缓存前缀，不进归档，压缩时清掉。 */
    'dsh-world-history-delta': { kind: 'dsh-world-history-delta'; form: 'recall'; worldId: string; syncedSeq?: number; syncedAt?: number };
    'dsh-world-summary-input': { kind: 'dsh-world-summary-input' };
    'dsh-world-life': { kind: 'dsh-world-life'; alarmWake?: true; quietWake?: true; wakeClosing?: true; reviewWake?: true };
    /** 她在 mood.md 里写的心情值（0.8.4 起不再有）：快照，不是谁说的话，不进归档；旧会话里留着的压缩时清掉。 */
    'dsh-world-mood': { kind: 'dsh-world-mood'; form: 'snapshot'; worldId: string };
    'dsh-world-cfc-trigger': { kind: 'dsh-world-cfc-trigger'; worldId: string; sessionId: string; triggerId: string };
    'dsh-world-cfc-mood': { kind: 'dsh-world-cfc-mood'; form: 'notice'; worldId: string; sessionId: string };
    /** 别处的动静：她不在场的地方攒下多少条、最后是谁，只是事实，不是谁说的话，不进归档。 */
    'dsh-world-elsewhere': { kind: 'dsh-world-elsewhere'; form: 'notice'; worldId: string };
    /** 控制台设置的提示，放在对方开口的每轮首步。 */
    'dsh-world-turn-prompt': { kind: 'dsh-world-turn-prompt'; form: 'notice'; worldId: string };
    /** 旧版的回看提醒（0.8.9 起不再生成）：旧会话里留着的不进归档、压缩时清掉，世界停了也不重放。 */
    'dsh-world-look-back': { kind: 'dsh-world-look-back'; form: 'notice'; worldId: string };
    /** Automatic memory previews are context, never a person's words. */
    'dsh-world-auto-recall': { kind: 'dsh-world-auto-recall'; form: 'notice'; worldId: string };
    /** 她现在的闹钟：设没设、定在什么时候、留了什么念头。每轮首步放一次当前状态，不是谁说的话，不进归档，压缩时清掉。 */
    'dsh-world-alarm-state': { kind: 'dsh-world-alarm-state'; form: 'notice'; worldId: string };
    'dsh-world-channel-context': { kind: 'dsh-world-channel-context'; form: 'recall'; worldId?: string; forMessageId?: import('@deepseek-ai/dsh-llm').MessageId };
    /** 统一的对外渠道出站消息记录（QQ/微信/未来渠道主动发送），进归档与近期记忆块，不冒充人类输入。 */
    'dsh-world-channel-outgoing': { kind: 'dsh-world-channel-outgoing'; form: 'recall'; worldId?: string; identity: import('./channelIdentity.ts').SpeakerIdentity; messages: import('./channelDelivery.ts').ChannelOutgoingMessage[]; delivery?: import('./types.ts').DeliveryState };
    'dsh-world-wechat-outgoing': { kind: 'dsh-world-wechat-outgoing'; form: 'recall'; worldId?: string; identity: import('./channelIdentity.ts').SpeakerIdentity; messages: import('./channelDelivery.ts').ChannelOutgoingMessage[] };
    'dsh-world-wechat-delivery': { kind: 'dsh-world-wechat-delivery'; worldId?: string };
    /** 门外有程序敲了一下门（阳台那条线）：「外面有人等着」，不是谁发来的话。 */
    'dsh-world-outside': { kind: 'dsh-world-outside'; form: 'ring' };
    /** QQ 的一轮完成了却没说出能发的话：提醒她对方还在等，不是谁发来的话，不进归档。 */
    'dsh-world-reply-nudge': { kind: 'dsh-world-reply-nudge' };
  }
}
