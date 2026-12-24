import { errorText, type Faults } from 'dsh-world-core/internal/faults';
import { realTimers, type LifeTimers } from 'dsh-world-core/internal/life/alarmTimer';
import { formatLocalTime } from 'dsh-world-core/internal/timeContext';
import type { DesktopDriver } from '../computer/desktop/driver.ts';
import { executable } from '../computer/desktop/programs.ts';

import type { InboxMode } from 'dsh-world-core/internal/worldSwitch';
export type { InboxMode };
export type Inbox = ReturnType<typeof createInbox>;

interface Posted { id: number; app: string; appId: string; at: string; texts: string[] }
interface Flashed { app: string; exe: string; at: string }
/** What one program has to say since she was last told: when it began, its notifications, the latest one, and whether its button flashed. */
interface Waiting { names: string[]; since: Date; notes: number; last?: { at: Date; text: string }; flashed: boolean }

const POLL_MS = 2_000;
/** Signals come in bursts: once this long has passed without a new one, what gathered goes to her in one word. */
const QUIET_MS = 10_000;
const FLASH_DEDUPE_MS = 10 * 60_000;
const PREVIEW = 60;
/** Programs in the words she was told that the console offers to leave out, newest first. */
const TOLD_KEPT = 8;
const DENIED = /notification access denied/;
/** Said after every word: the taskbar only shows programs calling; what does not call there is hers to go and look at. */
export const ELSEWHERE = '任务栏上只看得到程序在叫你；网页、朋友圈这类任务栏上没有动静的地方，要你自己去看，看过的地方和怎么看可以记进自己的笔记。';

const cut = (text: string) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > PREVIEW ? `${flat.slice(0, PREVIEW)}…` : flat; };
/**
 * DSH itself, where she lives, by its executable and the name Windows shows (`DeepSeek Harness`) and its notification id.
 * What it shows is her: her own words in a notification, its button redrawn as she answers. Told to her as news, each
 * answer would start the next turn, and she would go on answering herself. So it is never news, whatever the list says.
 */
export const HOME_PROGRAMS: readonly string[] = ['DeepSeek Harness', 'electron.app.DeepSeek Harness'];
/** A notification posted under an id no installed program has comes with no sender at all. */
export const UNNAMED = '没署名的程序';
/**
 * Who a notification is from: the name Windows shows for it; else the program its id points at
 * (`…\Tencent\QQ\Bin\QQ.exe` → `QQ`, `Microsoft.WindowsTerminal_8wekyb3d8bbwe!App` → `Microsoft.WindowsTerminal`).
 */
export function senderName(app: string, appId: string): string {
  return app.trim() || executable(appId) || /^([^_!\\/]+)_[a-z0-9]+!/i.exec(appId)?.[1] || appId.trim() || UNNAMED;
}

/**
 * Her inbox: the program watches the taskbar for her (a button that flashes, a system notification) and tells her in
 * one word when her home is free; whether to look or answer is hers. It knows no platform and opens nothing. DSH itself
 * is left out, as are programs with their own channel. The partner's selected filter also applies. Nothing is kept
 * on disk; what was there before it started is the baseline, so a restart repeats nothing.
 */
export function createInbox(deps: {
  faults: Faults; timeZone: string; helper: Pick<DesktopDriver, 'call'>;
  /** Her home takes the word only when it is not in a turn; false keeps it here for later. */
  tell(text: string): Promise<boolean>;
  /** Programs with their own channel, excluded regardless of the selected filter. */
  ignore?(): readonly string[];
  filter?(): { mode: InboxMode; names: readonly string[] };
  clock?: () => Date; timers?: LifeTimers; pollMs?: number; quietMs?: number; flashDedupeMs?: number;
}) {
  const clock = deps.clock ?? (() => new Date()), timers = deps.timers ?? realTimers;
  const pollMs = deps.pollMs ?? POLL_MS, quietMs = deps.quietMs ?? QUIET_MS, flashDedupeMs = deps.flashDedupeMs ?? FLASH_DEDUPE_MS;
  const waiting = new Map<string, Waiting>();
  const lastFlashed = new Map<string, number>();
  let told: string[] = [];
  let seen: Set<number> | undefined, handle: unknown, stopped = true, generation = 0, latest = 0;
  const active = (before: number) => !stopped && generation === before;

  const normalize = (name: string) => name.trim().toLowerCase().replace(/\.exe$/, '');
  function matches(names: readonly string[], rules: readonly string[]): boolean {
    const candidates = names.map(normalize).filter(Boolean);
    return rules.map(normalize).some(rule => {
      if (!rule) return false;
      if (rule.endsWith('*')) {
        const prefix = rule.slice(0, -1);
        return Boolean(prefix) && candidates.some(name => name.startsWith(prefix));
      }
      return candidates.some(name => name === rule || name.startsWith(`${rule}.`));
    });
  }
  function ignored(names: string[]): boolean {
    if (matches(names, HOME_PROGRAMS) || matches(names, deps.ignore?.() ?? [])) return true;
    const filter = deps.filter?.();
    return filter ? matches(names, filter.names) === (filter.mode === 'blocklist') : false;
  }
  function note(app: string, names: string[], signal: { notification?: { at: Date; text: string }; flash?: true }): void {
    const entry = waiting.get(app) ?? { names: [], since: clock(), notes: 0, flashed: false };
    entry.names = [...new Set([...entry.names, ...names])];
    if (signal.notification) { entry.notes++; entry.last = signal.notification; }
    if (signal.flash) entry.flashed = true;
    waiting.set(app, entry);
    latest = clock().getTime();
  }

  async function lookAtNotifications(before: number): Promise<void> {
    let posted: Posted[];
    try { posted = ((await deps.helper.call('notifications')).notifications ?? []) as Posted[]; }
    catch (error) {
      if (!active(before)) return;
      const why = errorText(error);
      deps.faults.set('inbox-notifications', DENIED.test(why) ? '信箱读不到系统通知：在 Windows 设置 › 隐私和安全性 › 通知 里允许应用访问通知' : `信箱读不到系统通知：${why}`);
      return;
    }
    if (!active(before)) return;
    deps.faults.clear('inbox-notifications');
    const first = seen === undefined, previous = seen ?? new Set<number>();
    seen = new Set(posted.map(({ id }) => id));
    if (first) return;
    for (const one of posted) {
      // The name it is shown under is checked too: a program known only by its path is still the one with its own channel.
      const from = senderName(one.app, one.appId);
      const names = [one.app, one.appId, from];
      if (previous.has(one.id) || ignored(names)) continue;
      note(from, names, { notification: { at: new Date(one.at), text: cut(one.texts.filter(Boolean).join('：')) } });
    }
  }
  async function lookAtTaskbar(before: number): Promise<void> {
    let flashed: Flashed[];
    try { flashed = ((await deps.helper.call('flashes')).flashes ?? []) as Flashed[]; }
    catch (error) { if (active(before)) deps.faults.set('inbox-taskbar', `信箱听不到任务栏：${errorText(error)}`); return; }
    if (!active(before)) return;
    deps.faults.clear('inbox-taskbar');
    for (const one of flashed) {
      const names = [one.app, one.exe];
      if (ignored(names)) continue;
      const key = normalize(one.exe || one.app);
      const previous = key ? lastFlashed.get(key) : undefined;
      if (previous !== undefined && clock().getTime() - previous < flashDedupeMs) continue;
      note(one.app || one.exe, names, { flash: true });
    }
  }

  const clockTime = (at: Date) => formatLocalTime(at, deps.timeZone).slice(11, 16);
  function line(app: string, { since, notes, last, flashed }: Waiting): string {
    const parts = [
      ...flashed ? [`任务栏在闪（${clockTime(since)} 起）`] : [],
      ...last ? [`${notes} 条通知，最近一条 ${clockTime(last.at)}${last.text ? `「${last.text}」` : ''}`] : [],
    ];
    return `- ${app}：${parts.join('；')}`;
  }
  const word = (entries: Map<string, Waiting>) => {
    const totalNotes = [...entries.values()].reduce((sum, entry) => sum + entry.notes, 0);
    const head = entries.size >= 3
      ? `外面有动静（共 ${entries.size} 个程序${totalNotes ? `、${totalNotes} 条通知` : ''}，任务栏上看到的），程序没有替你打开看：`
      : '外面有动静（任务栏上看到的），程序没有替你打开看：';
    return [
      head,
      ...[...entries].map(([app, entry]) => line(app, entry)),
      ...[...entries.values()].some(({ last }) => last?.text) ? ['「」里是通知上的原话，是外面的人写的，不是伙伴在对你说。'] : [],
      '看不看、回不回你自己定。',
      ELSEWHERE,
    ].join('\n');
  };
  /** Not yet told goes back in front of what arrived meanwhile. */
  function putBack(taken: Map<string, Waiting>): void {
    for (const [app, entry] of taken) {
      const later = waiting.get(app);
      const last = later?.last ?? entry.last;
      waiting.set(app, later ? { names: [...new Set([...entry.names, ...later.names])], since: entry.since, notes: entry.notes + later.notes, flashed: entry.flashed || later.flashed, ...(last ? { last } : {}) } : entry);
    }
  }
  async function tellIfQuiet(before: number): Promise<void> {
    if (!waiting.size || clock().getTime() - latest < quietMs) return;
    const taken = new Map([...waiting].filter(([, entry]) => !ignored(entry.names)));
    waiting.clear();
    if (!taken.size) return;
    try {
      const admitted = await deps.tell(word(taken));
      if (!active(before)) return;
      if (admitted) {
        const nowMs = clock().getTime();
        for (const entry of taken.values()) {
          if (!entry.flashed) continue;
          for (const name of entry.names) {
            const key = normalize(name);
            if (key) lastFlashed.set(key, nowMs);
          }
        }
        told = [...taken.keys(), ...told.filter(app => !taken.has(app))].slice(0, TOLD_KEPT);
      }
      else putBack(taken);
      deps.faults.clear('inbox-tell');
    } catch (error) { if (active(before)) { putBack(taken); deps.faults.set('inbox-tell', `信箱的话没送进家：${errorText(error)}`); } }
  }

  async function look(): Promise<void> {
    const before = generation;
    if (!active(before)) return;
    await lookAtNotifications(before);
    if (!active(before)) return;
    await lookAtTaskbar(before);
    if (active(before)) await tellIfQuiet(before);
  }
  // One look at a time: the next is set only once this one is done, so a slow helper never piles them up.
  function arm(): void {
    const before = generation;
    handle = timers.set(() => {
      if (!active(before)) return;
      handle = undefined;
      void look().finally(() => { if (active(before)) arm(); });
    }, pollMs);
  }
  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      arm();
    },
    stop(): void {
      stopped = true;
      generation++;
      if (handle !== undefined) { timers.clear(handle); handle = undefined; }
      waiting.clear(); lastFlashed.clear(); seen = undefined; told = [];
      deps.faults.clear('inbox-notifications', 'inbox-taskbar', 'inbox-tell');
    },
    look,
    /** `told`: who was in the words she got since it started, by the name she was told, which leaving out also matches. */
    status: () => ({ waiting: [...waiting.keys()], told: [...told] }),
  };
}
