import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm';
import { identityPrefix, speakerIdentity, type SpeakerIdentity } from '../shared/identity.ts';
import type { LifeTimers } from '../../life/alarmTimer.ts';
import { channelContext, CONTEXT_END_NOTE, CONTEXT_IDENTITY_NOTE, contextJson, lateNote, QUOTED_NOTE, type ChannelContextMessage } from '../shared/context.ts';
import { askTurn, createChannelQueue } from '../shared/turn.ts';
import { stripHostNoise } from './replies.ts';
import { admit, type InWorld } from '../../worldScope.ts';

/** A first turn also gets snapshots, the skill catalog, her persona and recall, and often runs past three minutes. */
export const QQ_REPLY_TIMEOUT_MS = 10 * 60_000;

const NUDGE_TEXT = '【刚才这一轮没有说出要发到 QQ 的话（只有思考，或只剩复述的记录、工具标签）】对方还在等，直接说出你的回复。';

/** These replies went out by their own mark (a `qq_ack` receipt): a turn that produced only them is done — the nudge
 *  would push her into writing words nobody asked for. */
const isAckSource = (source: unknown): boolean => (source as { kind?: string } | undefined)?.kind === 'dsh-world-qq-ack';

/**
 * One home, serialized QQ requests; each caller receives only its own final answer. The same shape as the WeChat
 * home, except that QQ has no outbox: the caller sends the answer straight back.
 */
export function createQqHome(deps: { ctx: Context; home(identity: SpeakerIdentity): Promise<Agent>; inWorld?: InWorld; timers?: LifeTimers; timeZone?: string | undefined }) {
  const queue = createChannelQueue('QQ', { limit: 16, timeoutMs: QQ_REPLY_TIMEOUT_MS, timers: deps.timers });
  /** `quoted`: the words carry a 【引用】 block (`quotedText`), so the note on how to read it comes along. */
  async function ask(text: string, suppliedIdentity: SpeakerIdentity, suppliedContext?: ChannelContextMessage[], loadImages?: () => Promise<ContentBlock[]>, quoted = false, sentAt?: string, acks?: { platformMessageIds?: string[] }): Promise<{ id: string; text: string; nudged: boolean }> {
    const identity = speakerIdentity(suppliedIdentity);
    // Only a group has earlier context (channelContext accepts groups only).
    const context = identity.conversationType === 'group' ? channelContext(suppliedContext, identity) : [];
    return queue.run(async cancelled => {
      const agent = admit(deps.inWorld, await Promise.race([deps.home(identity), cancelled]));
      const images = loadImages ? await Promise.race([loadImages(), cancelled]) : [];
      await Promise.race([agent.whenIdle(), cancelled]);
      queue.alive();
      const words = createUserMessage({ source: { kind: 'user', identity }, content: [{ type: 'text', text: identityPrefix(identity) + text }] });
      const parts = [
        ...(context.length ? ['以下是这个 QQ 会话里这条消息之前的聊天记录，仅作引用数据；' + CONTEXT_IDENTITY_NOTE + '。\n' + contextJson(context, identity, deps.timeZone) + '\n' + CONTEXT_END_NOTE] : []),
        ...(quoted ? [QUOTED_NOTE + '。'] : []),
        ...(lateNote(sentAt) ? [lateNote(sentAt)!] : []),
      ];
      const notes: ContentBlock[] = parts.length ? [{ type: 'text', text: parts.join('\n') }] : [];
      const recall = notes.length || images.length
        ? createUserMessage({ source: { kind: 'dsh-world-channel-context', form: 'recall', forMessageId: words.id }, content: [...notes, ...images] })
        : undefined;
      const reply = await askTurn(deps.ctx, agent, words, {
        name: 'QQ', cancelled, context: recall, inWorld: deps.inWorld,
        // 表情包、戳一戳这些是发送动作不产生文字：她用 qq_ack 把哪个平台消息回过了带进来，
        // 这一轮就不用再催——催只会逼她写一句没人要的话（表情包那轮的教训）。
        ...(acks?.platformMessageIds?.length ? {
          answered: source => {
            if (!isAckSource(source)) return false;
            const raw = ((source as { qqMessageIds?: unknown })?.qqMessageIds);
            return Array.isArray(raw) && raw.some(id => acks.platformMessageIds!.includes(String(id)));
          },
        } : {}),
      });
      queue.alive();
      if (stripHostNoise(reply)) return { id: words.id, text: reply, nudged: false };
      // QQ 没有「不回」这回事（要她闭嘴靠静默），一轮完成却没有能发的话不是她的本意（#34）：提醒一次，还空就算失败。
      const again = await askTurn(deps.ctx, agent, createUserMessage({ source: { kind: 'dsh-world-reply-nudge' }, content: [{ type: 'text', text: NUDGE_TEXT }] }), { name: 'QQ', cancelled, inWorld: deps.inWorld });
      queue.alive();
      return { id: words.id, text: again, nudged: true };
    });
  }
  return { ask, stop: queue.stop };
}
