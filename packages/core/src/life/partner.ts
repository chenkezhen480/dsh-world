import { existsSync, readFileSync } from 'node:fs';
import { assistantInterrupted } from '../assistantStream.ts';
import { SessionLogOffset, isAppendSurfaceEvent, type Session } from '@deepseek-ai/dsh-session';
import type { SpeakerIdentity } from '../channelIdentity.ts';
import type { ChannelRegistry } from '../channelRegistry.ts';
import { plainMessage } from '../outlets.ts';
import { ago } from '../elsewhere.ts';
import { isDaytime } from './alarm.ts';
import type { DailySchedule } from './types.ts';

export type PartnerChannel = '屋子里' | (string & {});
export interface PartnerWords { at: number; text: string; channel?: PartnerChannel }
interface PartnerState {
  /** 2: incoming keys were written after the conversation type was checked; older state kept a speakerId alone. */
  version?: number;
  incoming: Record<string, PartnerWords>;
  outgoing?: PartnerWords;
  /** New generic async outgoing queue keyed by delivery id. */
  queuedOutgoing?: Record<string, PartnerWords>;
  /** Legacy WeChat-only queue kept read-compatible for in-flight receipts across upgrades. */
  queuedWechat?: Record<string, number | PartnerWords>;
}
export interface PartnerProgress { partnerContact?: PartnerState; unansweredPings?: number }
/** A channel message must say it came from a private chat; native DSH input has no identity at all. */
export type PartnerMessageInput = Pick<SpeakerIdentity, 'speakerId' | 'conversationType'>;

export function partnerChannel(channel?: string, channels?: ChannelRegistry): PartnerChannel {
  return channel && channels?.has(channel) ? channels.label(channel) : '屋子里';
}

const excerpt = (text: string) => {
  if (text.trimStart().startsWith('【本次消息快照】')) return '';
  const plain = plainMessage(text).text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*|_|~~)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/^\s*(?:>+\s*|[-+*]\s+|\d+[.)]\s+)/, '');
  const [sentence = ''] = plain.split(/(?<=[。！？!?])|\n/, 1);
  const chars = [...sentence.replace(/[\s\u0000-\u001f「」]+/g, ' ').trim()];
  return chars.slice(0, 100).join('') + (chars.length > 100 ? '…' : '');
};

const NATIVE = 'dsh';
/** Bumped when the shape or trust rules of `partnerContact` change; 1 had incoming keyed by speakerId alone. */
const CONTACT_VERSION = 2;
const ROOM_ACTIVE_MS = 2 * 60_000;
const HALF_HOUR = 30 * 60_000;
const HOUR = 2 * HALF_HOUR;
const PAGE_SIZE = 128;

function wakeLine(partner: string, words: PartnerWords | undefined, pending: PartnerWords | undefined, pings: number, now: number, timeZone: string, schedule?: DailySchedule): string | undefined {
  const channel = words?.channel ?? '屋子里';
  const sinceInput = words ? now - words.at : undefined;
  const received = sinceInput === undefined ? '' : `上次在${channel}收到${partner}的话是 ${ago(sinceInput)}`;
  if (!pending) {
    const quote = words && excerpt(words.text);
    return received ? received + (quote ? `：「${quote}」` : '。') : undefined;
  }
  const sinceSend = now - pending.at;
  const elapsed = sinceInput ?? sinceSend;
  const duration = ago(elapsed).replace(/前$/, '');
  if (!isDaytime(new Date(now), timeZone, schedule) || elapsed > 12 * HOUR) {
    const start = words ? `距上次收到${partner}的话过了 ${duration}，` : '';
    return `${start}前面发的话还没回音，屋里挺安静的。`;
  }
  if (pings >= 2 && elapsed >= 6 * HOUR) {
    const start = words ? `离${partner}上次说话已经过了 ${duration}，` : '';
    return `${start}前面发的话一直空着没回音，屋里静悄悄的。`;
  }
  if (pings >= 2 || sinceSend >= HOUR) {
    const start = words ? `上次收到${partner}的话已经 ${duration} 了，` : '';
    return `${start}刚才那句也还没回音。${partner}去干嘛了？要不抬头看一眼？`;
  }
  return `${received ? received + '；' : ''}${ago(sinceSend)}发过一句，还没回。要不再问问？`;
}

/** DSH and its authenticated bridge use user input without an external speaker identity. */
export function directPartnerInput<T extends { kind: string }>(source: T): boolean {
  return source.kind === 'user' && !('identity' in source);
}

function* latestTurnEvents(session: Session) {
  for (let to: number = session.seq; to > 0;) {
    const from = Math.max(0, to - PAGE_SIZE);
    const events = session.snapshotEvents(SessionLogOffset(from), SessionLogOffset(to));
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!;
      yield event;
      if (event.type === 'turn/start') return;
    }
    to = from;
  }
}

export function replyingToChannel(session: Session, channelId: string, chatId: string): boolean {
  for (const event of latestTurnEvents(session)) {
    if (event.type !== 'user/message' || !isAppendSurfaceEvent(event) || event.data.source.kind !== 'user') continue;
    const { identity } = event.data.source as { identity?: SpeakerIdentity };
    return identity?.channel === channelId && identity.conversationType === 'private' && identity.conversationId === chatId;
  }
  return false;
}

/** Find the final text delivered in the room, apart from narration around tools or a reply going elsewhere. */
export function roomTurnMessage(session: Session, isSendTool: (name: string) => boolean = () => false): { text: string; proactive: boolean } | undefined {
  let text: string | undefined;
  let alarm = false, sentElsewhere = false;
  for (const event of latestTurnEvents(session)) {
    if (event.type === 'turn/start') return text && alarm && !sentElsewhere ? { text, proactive: true } : undefined;
    if (event.type === 'assistant/message') {
      const { message } = event.data;
      const hasCalls = message.content.some(block => block.type === 'tool-call');
      if (text === undefined) text = hasCalls || assistantInterrupted(event.data) ? ''
        : message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
      if (hasCalls && message.content.some(block => block.type === 'tool-call' && isSendTool(block.name))) sentElsewhere = true;
    }
    if (event.type !== 'user/message' || !isAppendSurfaceEvent(event)) continue;
    const { source } = event.data;
    if (source.kind === 'user') return text && directPartnerInput(source) ? { text, proactive: false } : undefined;
    if (source.kind === 'dsh-world-life' && source.alarmWake) alarm = true;
  }
  return undefined;
}

export function createPartnerContact(deps: {
  accounts(): ReadonlySet<string>; timeZone: string; progress?: PartnerProgress; legacyFile?: string;
  channels?: ChannelRegistry;
  schedule?(): DailySchedule;
  /** The newest trusted private line the archive holds for the current accounts: migration drops state the archive keeps. */
  archived?(): PartnerWords | undefined;
  changed?(received?: boolean): void; fault?(error: unknown): void;
}) {
  const progress = deps.progress ?? {};
  // Every timing decision starts from the same last word the alarm reads. Migration only keeps native input, and the
  // partner's accounts move at run time (QQ owner, the WeChat chat chosen in the console), so the floor is read again
  // whenever that set changes — once per change, never per message.
  let archivedWord: PartnerWords | undefined, archivedFor: string | undefined;
  function archivedFloor(): PartnerWords | undefined {
    if (!deps.archived) return undefined;
    const accounts = deps.accounts();
    const key = [...accounts].sort().join('\n');
    if (key === archivedFor) return archivedWord;
    archivedFor = key;
    try { archivedWord = deps.archived(); }
    catch (error) { archivedWord = undefined; deps.fault?.(error); }
    return archivedWord;
  }
  let state: PartnerState = progress.partnerContact ?? { incoming: {}, version: CONTACT_VERSION };
  if (!progress.partnerContact && deps.legacyFile && existsSync(deps.legacyFile)) {
    try {
      const restored: unknown = JSON.parse(readFileSync(deps.legacyFile, 'utf8'));
      if (!isPartnerState(restored)) throw new Error('联系记录的格式无效');
      state = restored;
    }
    catch (error) { deps.fault?.(error); }
  }
  // The old incoming was keyed by speakerId alone, so a group line by the partner looked just like a private one.
  // Keep only native DSH input here; trusted private lines come back through `latest(now, archived)`.
  const trusted = trustedIncoming(state);
  const migrated = trusted !== state;
  progress.partnerContact = state = trusted;
  progress.unansweredPings ??= 0;
  if (migrated) deps.changed?.(false);
  function save(next: PartnerState, received = false): void {
    progress.partnerContact = state = next;
    deps.changed?.(received);
  }
  const roomActivity = new Map<string, { at: number; sequence: number; active: boolean }>();
  const allows = (speakerId?: string) => speakerId === undefined || deps.accounts().has(speakerId);
  const knownIncoming = (speakerId: string) => speakerId === NATIVE || allows(speakerId);
  /** Private chat and a configured partner account; anything else never reaches the contact state. */
  const speaksToPartner = (identity?: PartnerMessageInput) => identity === undefined || (identity.conversationType === 'private' && deps.accounts().has(identity.speakerId));

  /** Newest trusted word: the archive's line is the floor, so `latest(Infinity)` never falls behind what she was told. */
  function latest(now: number, archived = archivedFloor()): PartnerWords | undefined {
    let newest = archived && archived.at <= now ? archived : undefined;
    for (const [speakerId, words] of Object.entries(state.incoming)) {
      if (knownIncoming(speakerId) && words.at <= now && (!newest || words.at >= newest.at)) {
        newest = { ...words, channel: words.channel ?? partnerChannel(speakerId.split(':')[0], deps.channels) };
      }
    }
    return newest;
  }

  function sent(words: PartnerWords, next = state, startedAt = words.at): void {
    if (startedAt > (latest(Infinity)?.at ?? -Infinity)) {
      progress.unansweredPings = (progress.unansweredPings ?? 0) + 1;
      if (words.at >= (next.outgoing?.at ?? -Infinity)) next = { ...next, outgoing: words };
      save(next);
    } else if (next !== state) {
      save(next);
    }
  }

  return {
    latest,
    lastChannel(now: number, archived = archivedFloor()): PartnerChannel | undefined {
      const words = latest(now, archived);
      const outgoing = state.outgoing;
      if (outgoing && outgoing.at <= now && (!words || outgoing.at > words.at)) {
        return outgoing.channel ?? words?.channel;
      }
      return words?.channel;
    },
    receive(identity: PartnerMessageInput | undefined, text: string, at: number): void {
      if (!speaksToPartner(identity) || !Number.isFinite(at)) return;
      const key = identity?.speakerId ?? NATIVE;
      const previous = state.incoming[key], last = latest(Infinity);
      const quote = excerpt(text);
      if (previous && (previous.at > at || previous.at === at && previous.text === quote)) return;
      const incoming = Object.fromEntries(Object.entries(state.incoming).filter(([key]) => knownIncoming(key)));
      // Replacing the sender's own entry keeps its place, so a same-millisecond tie is settled by the order the words
      // first arrived rather than by whoever wrote last — the write must not move whose word `latest` picks.
      if (!last || at >= last.at) progress.unansweredPings = 0;
      save({ ...state, incoming: { ...incoming, [key]: { at, text: quote } } }, true);
    },
    roomActivity(client: string, sequence: number, active: boolean, now: number): void {
      for (const [id, activity] of roomActivity) if (now - activity.at >= ROOM_ACTIVE_MS) roomActivity.delete(id);
      if ((roomActivity.get(client)?.sequence ?? 0) < sequence) roomActivity.set(client, { at: now, sequence, active });
    },
    roomActive(now: number): boolean {
      return [...roomActivity.values()].some(activity => activity.active && now - activity.at < ROOM_ACTIVE_MS);
    },
    sent(channel: PartnerChannel, text: string, at: number, proactive = true): void {
      if (proactive) sent({ at, text: excerpt(text), channel });
    },
    queueOutgoing(channelId: string, id: string, text: string, at: number): void {
      const channel = partnerChannel(channelId, deps.channels);
      const queuedOutgoing = { ...state.queuedOutgoing, [id]: { text: excerpt(text), at, channel } };
      save({ ...state, queuedOutgoing });
    },
    outgoingReceipt(id: string, status: string, at: number): void {
      let pending: number | PartnerWords | undefined;
      let next: PartnerState;
      let fallbackChannel: PartnerChannel | undefined;
      if (Object.hasOwn(state.queuedOutgoing ?? {}, id)) {
        const queuedOutgoing = { ...state.queuedOutgoing };
        pending = queuedOutgoing[id]!;
        delete queuedOutgoing[id];
        next = Object.keys(queuedOutgoing).length ? { ...state, queuedOutgoing } : (() => { const { queuedOutgoing: _old, ...rest } = state; return rest; })();
      } else if (Object.hasOwn(state.queuedWechat ?? {}, id)) {
        const queuedWechat = { ...state.queuedWechat };
        pending = queuedWechat[id]!;
        delete queuedWechat[id];
        fallbackChannel = partnerChannel('wechat', deps.channels);
        next = Object.keys(queuedWechat).length ? { ...state, queuedWechat } : (() => { const { queuedWechat: _old, ...rest } = state; return rest; })();
      } else {
        return;
      }
      if (status === 'sent') {
        const queued = typeof pending === 'number'
          ? { at: pending, text: '', ...(fallbackChannel ? { channel: fallbackChannel } : {}) }
          : { ...pending, ...(pending.channel ? {} : fallbackChannel ? { channel: fallbackChannel } : {}) };
        sent({ ...queued, at }, next, queued.at);
      } else {
        save(next);
      }
    },
    fact(partner: string, now: number, archived?: PartnerWords, roomActive = false): string | undefined {
      const words = latest(now, archived);
      const outgoing = state.outgoing;
      const pings = progress.unansweredPings ?? 0;
      const pending = pings > 0 && outgoing && outgoing.at <= now && (!words || outgoing.at > words.at) ? outgoing : undefined;
      const lastContact = pending ?? words;
      if (lastContact && now - lastContact.at < HALF_HOUR) return;
      const line = wakeLine(partner, words, pending, pings, now, deps.timeZone, deps.schedule?.())
        ?? (roomActive ? `${partner}刚才在小屋里有过操作。` : undefined);
      return line ? `【${partner}这边】\n${line}` : undefined;
    },
  };
}

/** Old state kept an external speaker's words without saying whether they were said in a private chat. Only native input survives; archived private lines are read again as needed. */
function trustedIncoming(state: PartnerState): PartnerState {
  if ((state.version ?? 0) >= CONTACT_VERSION) return state;
  return { ...state, incoming: Object.fromEntries(Object.entries(state.incoming).filter(([key]) => key === NATIVE)), version: CONTACT_VERSION };
}

function isPartnerState(value: unknown): value is PartnerState {
  const object = (candidate: unknown): candidate is Record<string, unknown> => candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate);
  const words = (candidate: unknown): candidate is PartnerWords => object(candidate)
    && typeof candidate.at === 'number' && Number.isFinite(candidate.at) && typeof candidate.text === 'string';
  return object(value) && (value.version === undefined || typeof value.version === 'number' && Number.isFinite(value.version))
    && object(value.incoming) && Object.values(value.incoming).every(words)
    && (value.outgoing === undefined || words(value.outgoing))
    && (value.queuedOutgoing === undefined || object(value.queuedOutgoing) && Object.values(value.queuedOutgoing).every(words))
    && (value.queuedWechat === undefined || object(value.queuedWechat) && Object.values(value.queuedWechat).every(item => typeof item === 'number' && Number.isFinite(item) || words(item)));
}
