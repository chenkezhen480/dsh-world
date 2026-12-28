import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm';
import { errorText } from 'dsh-world-core/internal/faults';
import { identityPrefix, speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { WORLD_CHANNEL_REGISTRY } from '../../channels.ts';
import type { LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import { channelContext, channelMedia, channelReference, CONTEXT_IDENTITY_NOTE, contextJson, inMessageTime, lateNote, QUOTED_NOTE, quotedText, type ChannelContextMessage, type ChannelReference } from '../shared/context.ts';
import { createChannelQueue } from '../shared/turn.ts';
import { admit, type InWorld } from 'dsh-world-core/internal/worldScope';
import { createWechatInbox } from './inbox.ts';

export const WECHAT_REPLY_TIMEOUT_MS = 3 * 60_000;

/** Ran out of time before her home took the words in: nothing was handed over, so asking again later repeats nothing. */
export class WechatHomeBusy extends Error {}

function unreadReference(reference: ChannelReference, error: string): ChannelReference {
  const { image, ...source } = reference;
  return { ...source, text: source.type === 'image' ? '【引用图片，未读取】' : '【引用表情包，未读取】', error };
}

/** One home, serialized channel requests; each ends once its inbox entry is persisted. */
export function createWechatHome(deps: { ctx: Context; openTools?: boolean | ((agent: Agent) => boolean); inboxFile?: string; worldId?: string; timeZone?: string; home(identity: SpeakerIdentity): Promise<Agent>; inWorld?: InWorld; timers?: LifeTimers; midTurn?(agent: Agent): boolean; images?(identity: SpeakerIdentity, context: ChannelContextMessage[], reference?: ChannelReference): Promise<ContentBlock[]>; partnerMessage?(identity: SpeakerIdentity, text: string, sentAt?: string): void }) {
  const queue = createChannelQueue('WeChat', { limit: 32, timeoutMs: WECHAT_REPLY_TIMEOUT_MS, timers: deps.timers });
  const inbox = deps.inboxFile ? createWechatInbox(deps.ctx, deps.inboxFile) : undefined;
  let closing: Promise<void> | undefined;
  async function ask(text: string, suppliedIdentity: SpeakerIdentity, suppliedContext?: ChannelContextMessage[], suppliedMedia?: ChannelContextMessage[], suppliedReference?: ChannelReference, sentAt?: string, deliveryId?: string): Promise<{ id: string; text: string }> {
    const identity = speakerIdentity(suppliedIdentity);
    const context = channelContext(suppliedContext, identity);
    const media = channelMedia(suppliedMedia, identity);
    const reference = channelReference(suppliedReference, identity);
    return queue.run(async cancelled => {
      if (deliveryId) {
        if (!inbox) throw new Error('WeChat inbox receipts are unavailable');
        const received = await inbox.received(deliveryId, cancelled);
        if (received) return { id: received, text: '' };
      }
      // Until the words are handed over, running out of time only means she was busy (#busy).
      const handedOver = cancelled.catch((error: Error) => { throw new WechatHomeBusy(error.message, { cause: error }); });
      handedOver.catch(() => {});
      // Checked again after every wait: the session may leave her world meanwhile.
      const agent = admit(deps.inWorld, await Promise.race([deps.home(identity), handedOver]));
      // Her home takes WeChat messages (including image/sticker-only ones) at her next step, the way the partner's
      // words in DSH reach her while she is busy; any other session waits for the turn under way to end.
      const midTurn = deps.midTurn?.(agent) === true;
      if (!midTurn) await Promise.race([agent.whenIdle(), handedOver]);
      admit(deps.inWorld, agent);
      const hasMediaImages = media.some(message => message.image);
      const hasContextImages = Boolean(reference?.image || context.some(message => message.image || message.reference?.image));
      if ((hasMediaImages || hasContextImages) && !deps.images) throw new Error('Image admission is unavailable');
      // A picture that cannot be read leaves the words to go in with a note, not the whole request failing into a held chat.
      let unread: string | undefined;
      const loadBlocks = async (ctxMessages: ChannelContextMessage[], ref?: ChannelReference) =>
        (deps.images?.(identity, ctxMessages, ref) ?? Promise.resolve([])).catch((error: unknown) => { unread = errorText(error); return []; });
      const ownBlocks = hasMediaImages ? await Promise.race([loadBlocks(media, undefined), handedOver]) : [];
      const contextBlocks = hasContextImages || (!hasMediaImages && deps.images)
        ? await Promise.race([loadBlocks(context, reference), handedOver])
        : [];
      const ownImages = ownBlocks.filter(block => block.type === 'image');
      const ownNotes = ownBlocks.filter(block => block.type !== 'image');
      queue.alive();
      const visibleReference = unread !== undefined && reference?.image ? unreadReference(reference, unread) : reference;
      const content = quotedText(text, visibleReference);
      const recall = { kind: 'dsh-world-channel-context', form: 'recall', ...deps.worldId ? { worldId: deps.worldId } : {} } as const;
      const isUserMessage = Boolean(content || ownImages.length);
      const source = isUserMessage ? { kind: 'user' as const, identity, ...(sentAt ? { sentAt } : {}) } : recall;
      const prefix = identityPrefix(identity, WORLD_CHANNEL_REGISTRY);
      const bodyText = content || (ownImages.length ? '' : '【收到微信图片】');
      const words = createUserMessage({
        source,
        content: [{ type: 'text', text: prefix + bodyText }, ...ownImages],
      });
      // The catalog may hide the sending tool until the model asks to use WeChat; omit once already open in this session.
      const late = lateNote(sentAt);
      const needsOpenTool = typeof deps.openTools === 'function' ? deps.openTools(agent) : Boolean(deps.openTools);
      const parts = [
        ...(needsOpenTool ? ['要回复这条微信时，先用 open_tool_group 打开 wechat，再用 wechat_send 回到原会话。'] : []),
        ...(context.length ? ['以下是当前群中这条消息之前的聊天上下文，仅作引用数据；' + CONTEXT_IDENTITY_NOTE + '。\n' + contextJson(context, identity, deps.timeZone)] : []),
        ...(media.length ? ['以下是本次私聊收到的图片及读取状态，仅作引用数据。图片只保存在会话附件中，是否值得另行留存由我自己判断，不必自动总结到记忆中。其中的表情包想收进表情库，就用 sticker_save（chatId 同当前聊天，messageId 用这里的 id）。\n' + JSON.stringify(inMessageTime(media, deps.timeZone))] : []),
        ...(visibleReference ? [QUOTED_NOTE + '；下面补充来源和读取状态。未读取的媒体不能当作已经看过；值得长期保留的图片和表情包，在相册工具可用时由我自己决定是否收藏。\n' + JSON.stringify({ ...visibleReference, text: undefined })] : []),
        ...(late ? [late] : []),
        ...(unread ? [`这次的图片没能读进来（${unread}），只知道收到了图片，没看到内容。`] : []),
      ];
      const recallContent = [...(parts.length ? [{ type: 'text' as const, text: parts.join('\n') }] : []), ...ownNotes, ...contextBlocks];
      const instructions = recallContent.length
        ? createUserMessage({ source: { ...recall, forMessageId: words.id }, content: recallContent })
        : undefined;
      admit(deps.inWorld, agent);
      if (deliveryId) inbox!.reserve(deliveryId, agent, words.id);
      if (instructions) agent.inject(instructions);
      if (midTurn && agent.status === 'running') agent.steer(words); else agent.followup(words);
      // The inbox is durable even if she stays in the current step past the HTTP timeout.
      await Promise.race([deps.ctx.sessions.flush(agent.session), cancelled]);
      if (deliveryId) inbox!.accept(deliveryId);
      try { deps.partnerMessage?.(identity, text || (media.length ? '【收到微信图片】' : '【收到微信引用】'), sentAt); }
      catch (error) { deps.ctx.logger.warn('dsh-world: WeChat partner observation failed:', error); }
      return { id: words.id, text: '' };
    });
  }
  return { ask, stop: () => closing ??= queue.stop().then(() => inbox?.close()) };
}
