import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { speakerIdentity } from '../ecosystem/shared/identity.ts';
import { directPartnerInput } from '../life/partner.ts';

interface PartnerScope {
  isHome(sessionId: string): boolean;
  partnerAccounts?(): ReadonlySet<string>;
}

/** Only host-authenticated home input or a configured partner on a private channel. */
export function cfcPartnerInput(sessionId: string, source: UserMessage['source'], scope: PartnerScope): boolean {
  if (directPartnerInput(source)) return scope.isHome(sessionId);
  if (source.kind !== 'user' || !('identity' in source)) return false;
  try {
    const identity = speakerIdentity(source.identity);
    return identity.conversationType === 'private' && scope.partnerAccounts?.().has(identity.speakerId) === true;
  } catch { return false; }
}
