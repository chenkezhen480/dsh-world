import { SessionLogOffset, type Session } from '@deepseek-ai/dsh-session';
import { assistantInterrupted } from '../assistantStream.ts';
import { contentDigest } from './nativeChat.ts';
import type { DeliveryRoute } from './delivery.ts';

/** A restarted process may settle only a visible frame attributable to the recorded room and turn. */
export function roomDeliveryProof(session: Session, route: DeliveryRoute): { status: 'sent'; at: number } | undefined {
  if (route.channel !== 'room' || session.id !== route.target || !route.bodyDigest || !/^[0-9]+$/.test(route.transportId)) return;
  const turn = Number(route.transportId);
  if (!Number.isSafeInteger(turn)) return;
  for (let to = Number(session.seq), remaining = 4096; to > 0 && remaining > 0;) {
    const count = Math.min(to, remaining, 128);
    const from = to - count;
    const events = session.snapshotEvents(SessionLogOffset(from), SessionLogOffset(to));
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index];
      if (event?.type === 'turn/start' && event.data.turn <= turn) return;
      if (event?.type !== 'assistant/message' || event.data.turn !== turn || assistantInterrupted(event.data)) continue;
      const { content } = event.data.message;
      if (content.some(block => block.type === 'tool-call')) continue;
      const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
      if (contentDigest(text) === route.bodyDigest) return { status: 'sent', at: event.time };
    }
    to = from;
    remaining -= count;
  }
}
