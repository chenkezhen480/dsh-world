import { createChannelRegistry, type ChannelDescriptor } from 'dsh-world-core';

/**
 * Single source of truth for external channels bundled with `dsh-world`.
 * Adding a new channel's label, send tool, partner-contact eligibility, tool-catalog label,
 * or activity-log text only requires adding one entry here.
 */
export const WORLD_CHANNELS: readonly ChannelDescriptor[] = Object.freeze([
  {
    id: 'wechat',
    label: '微信',
    sendTools: ['wechat_send'],
    partnerPrivate: true,
    toolGroupLabel: 'WeChat chats, images, and stickers',
    activityLabels: {
      wechat_send: () => '给微信那边发了消息',
      wechat_chats: () => '看了看微信能发给谁',
      wechat_history: () => '翻了翻微信的聊天记录',
      wechat_image: () => '看了一张微信群里的图片',
    },
  },
  {
    id: 'qq',
    label: 'QQ',
    aliases: ['qq-bridge'],
    sendTools: ['qq_send'],
    partnerPrivate: true,
    toolGroupLabel: 'QQ chats, group members, and files',
  },
  {
    id: 'telegram',
    label: 'Telegram',
    sendTools: ['telegram_send'],
    partnerPrivate: true,
    toolGroupLabel: 'Telegram chats, members, reactions, and files',
  },
]);

export const WORLD_CHANNEL_REGISTRY = createChannelRegistry(WORLD_CHANNELS);
