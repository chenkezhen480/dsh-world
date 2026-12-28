import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm';
import { identityPrefix, speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { WORLD_CHANNEL_REGISTRY } from '../../channels.ts';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import { channelContext, CONTEXT_END_NOTE, CONTEXT_IDENTITY_NOTE, contextJson, lateNote, QUOTED_NOTE, type ChannelContextMessage } from '../shared/context.ts';
import { askTurn, createChannelQueue } from '../shared/turn.ts';
import { stripHostNoise } from './replies.ts';
import { admit, type InWorld } from 'dsh-world-core/internal/worldScope';

/** A first turn also gets snapshots, the skill catalog, her persona and recall, and often runs past three minutes. */
export const QQ_REPLY_TIMEOUT_MS = 10 * 60_000;
export const MIN_QQ_REPLY_TIMEOUT_MS = 60_000;
export const MAX_QQ_REPLY_TIMEOUT_MS = 60 * 60_000;

const NUDGE_TEXT = '【刚才这一轮没有说出要发到 QQ 的话（只有思考，或只剩复述的记录、工具标签）】对方还在等，直接说出你的回复；若已通过工具发完（如图片/文件）或本轮确定不发文字，请只回复 [[silent]]。';

/**
 * One home, serialized QQ requests; each caller receives only its own final answer. The same shape as the WeChat
 * home, except that QQ has no outbox: the caller sends the answer straight back.
 */
export function createQqHome(deps: { ctx: Context; worldId?: string; home(identity: SpeakerIdentity): Promise<Agent>; inWorld?: InWorld; timers?: LifeTimers; timeZone?: string | undefined; replyTimeoutMs?: () => number; logger?: { warn(...args: unknown[]): void } }) {
  const queue = createChannelQueue('QQ', { limit: 16, timeoutMs: deps.replyTimeoutMs ?? QQ_REPLY_TIMEOUT_MS, timers: deps.timers });
  const replyTargets = new WeakMap<Agent, string>();

  async function askReply(agent: Agent, target: string, words: UserMessage, cancelled: Promise<never>, recall?: UserMessage, steps?: string[]) {
    let phase: 'waiting' | 'replying' | 'finished' = 'waiting';
    const finish = () => {
      if (phase === 'replying') replyTargets.delete(agent);
      phase = 'finished';
    };
    const off = deps.ctx.on('session/event', (session, event) => {
      if (session.id !== agent.id || phase === 'finished') return;
      if (event.type === 'user/message') {
        if (event.data.id === words.id) {
          phase = 'replying';
          replyTargets.set(agent, target);
        } else if (phase === 'replying' && event.data.source.kind === 'user') finish();
      } else if (phase === 'replying') {
        if (event.type === 'turn/end') finish();
        else if (steps && event.type === 'assistant/message') {
          const content = event.data.message.content;
          const len = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim().length;
          steps.push(content.some(block => block.type === 'tool-call') ? `${len}t` : String(len));
        }
      }
    });
    try {
      return await askTurn(deps.ctx, agent, words, { name: 'QQ', cancelled, context: recall, inWorld: deps.inWorld });
    } finally {
      finish();
      off();
    }
  }
  /** `quoted`: the words carry a 【引用】 block (`quotedText`), so the note on how to read it comes along. */
  async function ask(text: string, suppliedIdentity: SpeakerIdentity, suppliedContext?: ChannelContextMessage[], loadImages?: () => Promise<ContentBlock[]>, quoted = false, sentAt?: string, canQuote = false): Promise<{ id: string; text: string; nudged: boolean }> {
    const identity = speakerIdentity(suppliedIdentity);
    // Only a group has earlier context (channelContext accepts groups only).
    const context = identity.conversationType === 'group' ? channelContext(suppliedContext, identity) : [];
    return queue.run(async cancelled => {
      const agent = admit(deps.inWorld, await Promise.race([deps.home(identity), cancelled]));
      const images = loadImages ? await Promise.race([loadImages(), cancelled]) : [];
      const imageBlocks = images.filter(block => block.type === 'image');
      const imageNotes = images.filter(block => block.type !== 'image');
      await Promise.race([agent.whenIdle(), cancelled]);
      queue.alive();
      const words = createUserMessage({
        source: { kind: 'user', identity, ...sentAt ? { sentAt } : {} },
        content: [{ type: 'text', text: identityPrefix(identity, WORLD_CHANNEL_REGISTRY) + text }, ...imageBlocks],
      });
      const late = lateNote(sentAt);
      const parts = [
        ...(context.length ? ['以下是这个 QQ 会话里这条消息之前的聊天记录，仅作引用数据；' + CONTEXT_IDENTITY_NOTE + '。\n' + contextJson(context, identity, deps.timeZone) + '\n' + CONTEXT_END_NOTE] : []),
        ...(quoted ? [QUOTED_NOTE + '。'] : []),
        ...(canQuote ? ['如果想引用本批最后一条可引用的 QQ 消息，在回复中写 [[quote]]，无需填写消息 ID；不需要引用就照常回复。'] : []),
        ...(late ? [late] : []),
      ];
      const notes: ContentBlock[] = parts.length ? [{ type: 'text', text: parts.join('\n') }] : [];
      const recall = notes.length || imageNotes.length
        ? createUserMessage({ source: { kind: 'dsh-world-channel-context', form: 'recall', ...deps.worldId ? { worldId: deps.worldId } : {}, forMessageId: words.id }, content: [...notes, ...imageNotes] })
        : undefined;
      const target = `${identity.conversationType}:${identity.conversationId}`;
      const steps: string[] = [];
      const reply = await askReply(agent, target, words, cancelled, recall, steps);
      queue.alive();
      if (stripHostNoise(reply)) return { id: words.id, text: reply, nudged: false };
      deps.logger?.warn(`QQ 回复触发二次提醒：session=${agent.id} steps=[${steps.join(', ')}] rawLen=${reply.length} cleanLen=0`);
      // QQ 没有「不回」这回事（要她闭嘴靠静默），一轮完成却没有能发的话不是她的本意（#34）：提醒一次，还空就算失败。
      const nudge = createUserMessage({ source: { kind: 'dsh-world-reply-nudge' }, content: [{ type: 'text', text: NUDGE_TEXT }] });
      const again = await askReply(agent, target, nudge, cancelled);
      queue.alive();
      return { id: words.id, text: again, nudged: true };
    });
  }
  return { ask, replyTarget: (agent: Agent) => replyTargets.get(agent), stop: queue.stop };
}
