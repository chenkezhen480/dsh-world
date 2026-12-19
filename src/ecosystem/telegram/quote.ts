/**
 * Telegram 引用的展示文本（M3）：reply_to_message → telegramReference() → 同 QQ 的 quotedText 形状。
 *
 * 拼出来的是正文里的【引用 {…}】块（紧跟在正文后）；QUOTED_NOTE 的那句说明由 home.ask 的 quoted 接口加
 * （M2 home.ts 在 quoted:true 时附）。引用图片的 image block（§10.4）留给 M4 的 loadImages 接口。
 */
import type { TelegramMessage } from './api.ts';
import { telegramReference } from './identity.ts';
import { quotedText, type ChannelReference } from '../shared/context.ts';

export interface TelegramQuoteContent {
  /** 原文 + 【引用 …】块；没有引用时就是原文。 */
  text: string;
  /** true：这条带引用，调用 home.ask 时 quoted 传 true（附 QUOTED_NOTE）。 */
  quoted: boolean;
  reference?: ChannelReference;
}

export function telegramQuote(text: string, replyTo: TelegramMessage | undefined): TelegramQuoteContent {
  const reference = telegramReference(replyTo);
  if (!reference) return { text, quoted: false };
  return { text: quotedText(text, reference), quoted: true, reference };
}

export { QUOTED_NOTE } from '../shared/context.ts';
