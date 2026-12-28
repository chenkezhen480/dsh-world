import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';

export function usesQqHome(identity: SpeakerIdentity, mode: 'owner' | 'all' | 'none' | '', ownerQQ: string): boolean {
  if (identity.channel !== 'qq' || mode === 'none') return false;
  if (mode === 'all') return true;
  return identity.conversationType === 'private' && ownerQQ !== '' && identity.speakerId === `qq:${ownerQQ}`;
}

export interface QqQuotedMessage {
  text: string;
  userId: string;
  name: string;
  messageType?: 'group' | 'private';
  groupId?: string;
  targetId?: string;
}

export function quoteBelongsToConversation(quoted: QqQuotedMessage, identity: SpeakerIdentity): boolean {
  if (identity.conversationType === 'group') {
    return quoted.messageType === 'group' && quoted.groupId === identity.conversationId;
  }
  if (quoted.messageType !== 'private' || quoted.groupId) return false;
  if (quoted.userId === identity.accountId) return quoted.targetId === identity.conversationId;
  return quoted.userId === identity.conversationId && (!quoted.targetId || quoted.targetId === identity.accountId);
}
