import { existsSync, readFileSync } from 'node:fs';
import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionLogOffset, isAppendSurfaceEvent, type Session } from '@deepseek-ai/dsh-session';
import { ago } from '../elsewhere.ts';

export type PartnerChannel = '屋子里' | '微信' | 'QQ';
export interface PartnerWords { at: number; text: string; channel?: PartnerChannel }
interface PartnerState {
  incoming: Record<string, PartnerWords>;
  reachedAt?: number;
  outgoing?: PartnerWords;
  queuedWechat?: Record<string, number | PartnerWords>;
}
export interface PartnerProgress { partnerContact?: PartnerState; unansweredPings?: number; silentChecks?: number }

export function partnerChannel(channel?: string): PartnerChannel {
  return channel === 'wechat' ? '微信' : channel === 'qq' ? 'QQ' : '屋子里';
}

const excerpt = (text: string) => {
  const chars = [...text.replace(/[\s\u0000-\u001f「」]+/g, ' ').trim()];
  return chars.slice(0, 100).join('') + (chars.length > 100 ? '…' : '');
};

const NATIVE = 'dsh';
const ROOM_ACTIVE_MS = 2 * 60_000;
const PAGE_SIZE = 128;

/** DSH and its authenticated bridge use user input without an external speaker identity. */
export function directPartnerInput<T extends { kind: string }>(source: T): boolean {
  return source.kind === 'user' && !('identity' in source);
}

/** Find the final text delivered in the room, apart from narration around tools or a reply going elsewhere. */
export function roomTurnMessage(session: Session): { text: string; proactive: boolean } | undefined {
  let text: string | undefined;
  let alarm = false, sentElsewhere = false;
  for (let to: number = session.seq; to > 0;) {
    const from = Math.max(0, to - PAGE_SIZE);
    const events = session.snapshotEvents(SessionLogOffset(from), SessionLogOffset(to));
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!;
      if (event.type === 'turn/start') return text && alarm && !sentElsewhere ? { text, proactive: true } : undefined;
      if (event.type === 'assistant/message') {
        const { message, interrupted, stream } = event.data;
        const hasCalls = message.content.some(block => block.type === 'tool-call');
        if (text === undefined) text = interrupted || hasCalls || lastAssistantStreamChunk(stream, 'finish')?.reason.kind === 'max-tokens' ? ''
          : message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
        if (hasCalls && message.content.some(block => block.type === 'tool-call' && ['wechat_send', 'qq_send'].includes(block.name))) sentElsewhere = true;
      }
      if (event.type !== 'user/message' || !isAppendSurfaceEvent(event)) continue;
      const { source } = event.data;
      if (source.kind === 'user') return text && directPartnerInput(source) ? { text, proactive: false } : undefined;
      if (source.kind === 'dsh-world-life' && source.alarmWake) alarm = true;
    }
    to = from;
  }
  return undefined;
}

export function createPartnerContact(deps: { accounts(): ReadonlySet<string>; progress?: PartnerProgress; legacyFile?: string; changed?(received: boolean): void; fault?(error: unknown): void }) {
  const progress = deps.progress ?? {};
  let state: PartnerState = progress.partnerContact ?? { incoming: {} };
  if (!progress.partnerContact && deps.legacyFile && existsSync(deps.legacyFile)) {
    try {
      const restored: unknown = JSON.parse(readFileSync(deps.legacyFile, 'utf8'));
      if (!isPartnerState(restored)) throw new Error('联系记录的格式无效');
      state = restored;
    }
    catch (error) { deps.fault?.(error); }
  }
  progress.partnerContact = state;
  progress.unansweredPings ??= 0;
  progress.silentChecks ??= 0;
  function save(next: PartnerState, received = false): void {
    progress.partnerContact = state = next;
    deps.changed?.(received);
  }
  const roomActivity = new Map<string, { at: number; sequence: number; active: boolean }>();
  const allows = (speakerId?: string) => speakerId === undefined || deps.accounts().has(speakerId);
  const knownIncoming = (speakerId: string) => speakerId === NATIVE || allows(speakerId);

  function latest(now: number, archived?: PartnerWords): PartnerWords | undefined {
    let newest = archived && archived.at <= now ? archived : undefined;
    for (const [speakerId, words] of Object.entries(state.incoming)) {
      if (knownIncoming(speakerId) && words.at <= now && (!newest || words.at >= newest.at)) {
        newest = { ...words, channel: words.channel ?? partnerChannel(speakerId.split(':')[0]) };
      }
    }
    return newest;
  }

  function sent(words: PartnerWords, proactive: boolean, next = state): void {
    const { at } = words;
    const afterLastInput = at > (latest(Infinity)?.at ?? -Infinity);
    if (proactive && afterLastInput) progress.unansweredPings = (progress.unansweredPings ?? 0) + 1;
    save(at >= (next.outgoing?.at ?? -Infinity) ? { ...next, outgoing: words } : next);
  }

  return {
    latest,
    receive(speakerId: string | undefined, text: string, at: number): void {
      if (!allows(speakerId) || !Number.isFinite(at)) return;
      const key = speakerId ?? NATIVE;
      const previous = state.incoming[key], last = latest(Infinity);
      const quote = excerpt(text);
      if (previous && (previous.at > at || previous.at === at && previous.text === quote)) return;
      const incoming = Object.fromEntries(Object.entries(state.incoming).filter(([key]) => knownIncoming(key)));
      const received = !last || at >= last.at;
      if (received) {
        progress.unansweredPings = 0;
        progress.silentChecks = 0;
        delete incoming[key];
      }
      save({ ...state, incoming: { ...incoming, [key]: { at, text: quote } } }, received);
    },
    roomActivity(client: string, sequence: number, active: boolean, now: number): void {
      for (const [id, activity] of roomActivity) if (now - activity.at >= ROOM_ACTIVE_MS) roomActivity.delete(id);
      if ((roomActivity.get(client)?.sequence ?? 0) < sequence) roomActivity.set(client, { at: now, sequence, active });
    },
    roomActive(now: number): boolean {
      return [...roomActivity.values()].some(activity => activity.active && now - activity.at < ROOM_ACTIVE_MS);
    },
    sent(channel: PartnerChannel, text: string, at: number, proactive = true): void {
      sent({ at, text: excerpt(text), channel }, proactive);
    },
    checked(): void {
      progress.silentChecks = (progress.silentChecks ?? 0) + 1;
    },
    queuedWechat(id: string, text: string, at: number): void {
      const queuedWechat = { ...state.queuedWechat, [id]: { text: excerpt(text), at, channel: '微信' as const } };
      save({ ...state, queuedWechat });
    },
    wechatReceipt(id: string, status: string, at: number): void {
      if (!Object.hasOwn(state.queuedWechat ?? {}, id)) return;
      const queuedWechat = { ...state.queuedWechat };
      const pending = queuedWechat[id]!;
      delete queuedWechat[id];
      const next = { ...state, queuedWechat };
      if (status === 'sent') sent(typeof pending === 'number' ? { at, text: '', channel: '微信' } : pending, true, next);
      else save(next);
    },
    fact(partner: string, now: number, archived?: PartnerWords, roomActive = false, checking = false): string | undefined {
      const words = latest(now, archived);
      const activity = roomActive ? `${partner}刚才在小屋里有过操作。` : '';
      const outgoing = state.outgoing;
      const last = outgoing && outgoing.at <= now && (!words || outgoing.at > words.at) ? outgoing : words;
      const quote = (value: PartnerWords) => value.text ? `「${excerpt(value.text)}」` : '一条消息';
      const channel = (value: PartnerWords) => `在${value.channel ?? '屋子里'}`;
      const incoming = words ? `上次收到${partner}的话是${ago(now - words.at).replace(/^(\d)/, ' $1')}${last === words ? '，最后一句是' : '，当时'}${partner}${channel(words)}说的${quote(words)}。` : '';
      const outgoingLine = last && last === outgoing ? `最后一句是我${channel(last)}发的${quote(last)}。` : '';
      const pings = progress.unansweredPings ?? 0;
      const waiting = pings > 0 ? `这期间我发过 ${pings} 次消息，还没等到回信。`
        : words && last === outgoing ? '还没收到新的回话。'
          : words && (state.reachedAt ?? -Infinity) > words.at ? '上次发过的话还没等到回信。' : '';
      const checks = (progress.silentChecks ?? 0) + Number(checking);
      const check = checking ? `这是第 ${checks} 次回来看。` : '';
      const line = incoming + outgoingLine + waiting + check + activity;
      return line ? `【${partner}这边】\n${line}` : undefined;
    },
  };
}

function isPartnerState(value: unknown): value is PartnerState {
  const object = (candidate: unknown): candidate is Record<string, unknown> => candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate);
  const words = (candidate: unknown): candidate is PartnerWords => object(candidate)
    && typeof candidate.at === 'number' && Number.isFinite(candidate.at) && typeof candidate.text === 'string';
  return object(value) && object(value.incoming) && Object.values(value.incoming).every(words)
    && (value.reachedAt === undefined || typeof value.reachedAt === 'number' && Number.isFinite(value.reachedAt))
    && (value.outgoing === undefined || words(value.outgoing))
    && (value.queuedWechat === undefined || object(value.queuedWechat) && Object.values(value.queuedWechat).every(item => typeof item === 'number' && Number.isFinite(item) || words(item)));
}
