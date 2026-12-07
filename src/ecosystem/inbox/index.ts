import { createDesktopDriver } from '../computer/desktop/driver.ts';
import { createInbox, type Inbox } from './inbox.ts';

export function inboxUnavailable(platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === 'win32' ? undefined : '信箱目前只支持 Windows。';
}

type InboxOptions = Omit<Parameters<typeof createInbox>[0], 'helper'>;
type InboxHelper = Parameters<typeof createInbox>[0]['helper'] & { stop(): void };

/** Runs its own taskbar and notifications monitor. */
export function startInbox(options: InboxOptions, helper?: InboxHelper): Pick<Inbox, 'status' | 'stop'> {
  const driver = helper ?? createDesktopDriver({ faults: options.faults, as: { fault: 'inbox-helper', name: '信箱的助手', stopped: '信箱停了' } });
  const inbox = createInbox({ ...options, helper: driver });
  inbox.start();
  return { status: inbox.status, stop: () => { inbox.stop(); driver.stop(); } };
}
