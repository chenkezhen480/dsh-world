/**
 * Telegram 出站文本格式：兼容她常用的微信方括号表情，但不碰代码、行内代码和链接。
 * 由发送路径在拆气泡之前调用；未知方括号内容原样保留。
 */
const WECHAT_EMOJI: Readonly<Record<string, string>> = {
  微笑: '🙂', 撇嘴: '😞', 色: '😍', 偷笑: '🤭', 难过: '😔', 哭: '😭', 害羞: '😊', 可爱: '🥰',
  白眼: '🙄', 傲慢: '😤', 发怒: '😡', 惊慌: '😰', 冷汗: '😰', 憨笑: '😄', 悠闲: '😌', 呲牙: '😁',
  得意: '😎', 流泪: '😂', 大哭: '😭', 捂脸: '🤭', 愉快: '😄', 惊恐: '😱', 惊讶: '😮', 叹气: '😮‍💨',
  调皮: '😜', 睡: '😴', 困: '😪', 发懵: '😵‍💫', 疑问: '❓', 月亮: '🌙',
  太阳: '☀️', 玫瑰: '🌹', 爱心: '❤️', 心碎: '💔', 强: '👍', 弱: '👎', 胜利: '✌️', 抱拳: '🙏',
  勾引: '🫦', 嘿哈: '😆', 让我看看: '👀', 打脸: '👋', 旺柴: '🐶', 奸笑: '😏', 机智: '🤓',
  哇: '😲', 哇瑞: '🤩', 耶: '✌️', 吃瓜: '🍉', 嘿: '😀', 庆祝: '🎉',
  拥抱: '🤗', 桃花: '😍', 骷髅: '💀', 火: '🔥', 加油: '💪',
};
const PROTECTED = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s<>]+/g;
function formatInline(text: string): string {
  return text.replace(/\[([^\[\]\n]{1,8})\]/g, (whole, code: string) => WECHAT_EMOJI[code] ?? whole);
}
export function formatTelegramText(text: string): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(PROTECTED)) {
    const index = match.index!;
    out += formatInline(text.slice(last, index)) + match[0];
    last = index + match[0].length;
  }
  return out + formatInline(text.slice(last));
}
