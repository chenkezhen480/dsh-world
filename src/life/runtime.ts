import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import type {} from '@deepseek-ai/dsh-agent-loop';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-system-prompt';
import '../hostContract.ts';
import { errorText, Faults } from '../faults.ts';
import { capOwn, DEFAULT_SELF_MAX_CHARS, keepSelfCopy, readSelfText } from '../self.ts';
import { formatLocalTime } from '../timeContext.ts';
import { createPartnerContact, directPartnerInput, roomTurnMessage } from './partner.ts';
import { inWorld } from '../sourceArchive.ts';
import type { WorldConfig } from '../types.ts';
import { DEFAULT_WIKI_CATALOG_MAX_CHARS } from '../wiki.ts';
import { homeTitle, roomTitle, worldNames } from '../worldPrompt.ts';
import { admit, reassembleOnChange } from '../worldScope.ts';
import type { ToolCatalog } from '../toolCatalog.ts';
import { alarmStateText, budgetText, cancelReply, greetingText, checkReply, isDaytime as inDaytime, nextLocalTime, nextReview, planReply, resolveAlarmTime, reviewOf, reviewText, reviewWindow, silenceText, unplannedText, wakeText } from './alarm.ts';
import { dayBounds, dayPlanText, localDay, makeDayPlan, nextDayItem, pendingDayItems, sameMinute } from './dayPlan.ts';
import { createAlarmTimer, realTimers, type LifeTimers } from './alarmTimer.ts';
import { createAlarmTurnWatch } from './alarmTurn.ts';
import { selfWriteRefusal, wikiRefusal } from './diary.ts';
import { createHome } from './home.ts';
import type { LifeHost } from './host.ts';
import { createJournal } from './journal.ts';
import { stepCost } from './pricing.ts';
import { addStep, openTurn, turnTrigger } from './turnCost.ts';
import type { LifeStore } from './lifeStore.ts';
import { ALARM_MARK, exampleTime, fillMessage, readAlarmMessages } from './messages.ts';
import { FLASH_CHANCE, FLASH_COOLDOWN_MS, memoryFlashText, type MemoryFlashSource } from './memoryFlash.ts';
import { createToolRegistry, type HomeTools } from './toolRegistry.ts';
import { alarmDescriptions, dayPlanTool, lifeTools } from './tools.ts';
import type { PhotoStore } from './photos.ts';
import { photoTools } from './photoTools.ts';
import type { Alarm, DayPlanItem, Greeting, LifeOptions, PendingWake, Review, RoomSilence, SpendTurn, WakeRecord } from './types.ts';

/** How long a word may sit in her home without its turn starting a step before the console says so. */
const STALL_MINUTES = 5;
const withValue = <K extends string>(key: K, value: string | undefined) => (value === undefined ? {} : { [key]: value }) as Partial<Record<K, string>>;
const ALARM_FACTS_LIMIT_MS = 90_000;
/** Wait 30m after her room reply (matching partner.ts HALF_HOUR) so 【TA这边】 always has elapsed-time context. */
const ROOM_SILENCE_MS = 30 * 60_000;
export interface AlarmContextResult { text: string; quiet: boolean; partnerFact?(): string | undefined; commit?(): void }

export interface LifeDeps {
  ctx: Context; config: WorldConfig; options: LifeOptions; store: LifeStore; host: LifeHost; clock?: () => Date; timers?: LifeTimers;
  /** CNY her home may spend a day; undefined or absent is no limit. */
  dailyBudget?: () => number | undefined;
  selfMaxChars?: () => number;
  wikiCatalogMaxChars?: () => number;
  alarmJitter?: () => number;
  partner?: Pick<Parameters<typeof createPartnerContact>[0], 'accounts' | 'legacyFile' | 'archived' | 'fault'>;
  /** Called once each evening look back has been handed to her home (not for alarms or greetings, and not when delivery failed). */
  afterReview?: (agent: Agent) => void;
  /** Facts gathered from the last alarm or when this reminder was set, whichever was earlier. */
  alarmContext?: (now: Date, agent: Agent, sinceISO: string) => AlarmContextResult | string | undefined | Promise<AlarmContextResult | string | undefined>;
  memoryFlash?: (now: Date, agent: Agent, random: () => number) => MemoryFlashSource | undefined | Promise<MemoryFlashSource | undefined>;
  flashRandom?: () => number;
  /** Read-only facts appended after the evening review is rendered: what her wiki is missing. */
  reviewContext?: () => string | undefined | Promise<string | undefined>;
  /** Whether the archive has readable chat in this half-open range. */
  reviewHasConversations(from: number, to: number): boolean;
  /** Formatted pure-dialogue digest for the reviewed day, skipping messages still present on the home surface. */
  reviewConversations?(from: number, to: number, presentMessageIds: ReadonlySet<string>, homeSessionId: string): string | undefined;
  /** More tools for her home whose set changes at run time; registered again when the revision moves. */
  homeTools?: HomeTools;
  toolCatalog?: ToolCatalog;
  photos?: () => PhotoStore;
  /** Her room's workspace; the life line reaches only its sessions. Absent, every session of hers. */
  inWorkspace?: (sessionId: string) => boolean;
}

/**
 * Her life line: one temporary alarm and optional daily plan, kept in life.json and delivered into her home with `agent.steer`, the
 * tools she sets it with, the home itself, a new home's greeting and the evening look back. The parts live in
 * their own modules; this wires them.
 */
export function createLifeRuntime(deps: LifeDeps) {
  const { ctx, config, options, store, host } = deps;
  const { timeZone } = options;
  const names = worldNames(config);
  const clock = deps.clock ?? (() => new Date());
  const timers = deps.timers ?? realTimers;
  const faults = new Faults();
  const includes = (session: Agent['session']) => inWorld(session, config, deps.inWorkspace);
  const disposers: (() => void)[] = [];
  const state = store.read();
  let stopped = false;
  let delivery: Promise<void> | undefined;
  let lastAlarmAt: string | undefined;
  let lastDirectInputAt: number | undefined;
  let reviewCheckSession: string | undefined;
  let reviewHint: { agentId: string; id: UserMessage['id'] } | undefined;

  /** Bookkeeping after the fact: a failure is a fault, never a broken turn. */
  function record(work: () => void): void {
    try { work(); faults.clear('state'); }
    catch (error) { faults.set('state', `生活状态没能保存：${errorText(error)}`); ctx.logger.error(error); }
  }
  const contact = deps.partner && createPartnerContact({ ...deps.partner, progress: state, timeZone, schedule: options.schedule, changed(received) {
    if (received && state.roomSilence) { delete state.roomSilence; timer.reset(); }
    record(() => store.write(state));
  } });
  /** Her alarm wording, read when it is used; an unreadable template is a fault and the shipped one is used. */
  function alarmMessages() {
    const messages = readAlarmMessages(options.alarmFile);
    if (messages.error) faults.set('alarm-template', messages.error); else faults.clear('alarm-template');
    return messages;
  }
  const wake = () => options.schedule().wake;
  const selfMaxChars = () => deps.selfMaxChars?.() ?? config.selfMaxChars ?? DEFAULT_SELF_MAX_CHARS;
  const wikiCatalogMaxChars = () => deps.wikiCatalogMaxChars?.() ?? config.wikiCatalogMaxChars ?? DEFAULT_WIKI_CATALOG_MAX_CHARS;
  const templateValues = () => ({ name: names.companion, partner: names.partner, homeTitle: homeTitle(names), timeZone, fallbackWakeTime: wake(), reviewTime: options.schedule().review, example: exampleTime(timeZone), selfMaxChars: String(selfMaxChars()), wikiCatalogMaxChars: String(wikiCatalogMaxChars()) });
  const lifeMessage = (text: string, flags?: { alarmWake?: true; quietWake?: true; wakeClosing?: true; reviewWake?: true }) => createUserMessage({ source: { kind: 'dsh-world-life', ...flags }, content: [{ type: 'text', text }] });
  /** Into her home at its next step; the host's checkpoint before that step's request makes it durable. */
  const steerIn = (agent: Agent, message: string | UserMessage) => admit(includes, agent).steer(typeof message === 'string' ? lifeMessage(message) : message);
  /** Steered in and flushed at once, for a word the plugin then watches through to its step. */
  const say = (agent: Agent, message: string | UserMessage) => {
    steerIn(agent, message);
    return ctx.sessions.flush(agent.session);
  };

  // Delivery is a step that starts with the word, not a steer that did not throw: a turn can take the word out
  // of the inbox and never reach its first step (the host still starting, the app closed), and the word is then
  // lost. The host logs the word as a `user/message` only after its step has started, so that event is the proof.
  /** Whether the word is still queued in her home, to be taken by a coming step. */
  const queued = (agent: Agent, id: string) => [...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === id);
  let pendingClaim: { messageId: string; turn: number } | undefined;
  // DSH 0.3 returns an unopened step's input to nextTurn. Remove our own retained wake before scheduling a retry.
  function retryReturnedWake(agent: Agent, pending: PendingWake, why: string): boolean {
    const message = agent.inbox.nextTurn.find(candidate => candidate.id === pending.messageId);
    if (!message || !agent.inbox.remove(message.id)) return false;
    neverRan(why);
    return true;
  }
  let stallTimer: unknown;
  function watchStall(pending: PendingWake): void {
    if (stallTimer !== undefined) timers.clear(stallTimer);
    stallTimer = timers.set(() => {
      stallTimer = undefined;
      if (stopped || state.delivering?.messageId !== pending.messageId) return;
      faults.set('stall', `${pending.what}在 ${formatLocalTime(new Date(pending.sentAt), timeZone).slice(11, 16)} 送进了家，${STALL_MINUTES} 分钟了这一轮还没开始`);
    }, Math.max(0, Date.parse(pending.sentAt) + STALL_MINUTES * 60_000 - clock().getTime()));
  }
  function settle(): PendingWake | undefined {
    const pending = state.delivering;
    pendingClaim = undefined;
    delete state.delivering;
    if (stallTimer !== undefined) { timers.clear(stallTimer); stallTimer = undefined; }
    faults.clear('stall');
    return pending;
  }
  function confirmed(): void {
    const pending = settle();
    if (!pending) return;
    if ('alarm' in pending.job || 'dayPlan' in pending.job || 'silence' in pending.job) lastAlarmAt = pending.sentAt;
    const now = clock();
    if (pending.dayPrompt) state.dayPlanPrompted = pending.dayPrompt;
    if (pending.dayItems && state.dayPlan && state.dayPlan.day === pending.day) {
      state.dayPlan.delivered = [...new Set([...state.dayPlan.delivered, ...pending.dayItems])];
    }
    if (pending.flash) state.lastFlashAt = now.toISOString();
    faults.clear('delivery');
    record(() => { store.write(state); store.appendWake({ scheduledAt: pending.scheduledAt, deliveredAt: now.toISOString(), source: pending.source, lateMs: Math.max(0, now.getTime() - Date.parse(pending.scheduledAt)) }); });
    timer.reset();
  }
  /** Back on the schedule: her own alarm unless a plan of hers replaced it meanwhile, otherwise as it was. */
  function neverRan(why: string): void {
    const pending = settle();
    if (!pending) return;
    const { job } = pending;
    if ('alarm' in job) { if (!state.alarm || state.alarm.source === 'fallback') state.alarm = job.alarm; }
    else if ('silence' in job) { if (state.alarm?.source !== 'plan' && !state.roomSilence && isDaytime(clock())) state.roomSilence = job.silence; }
    else if ('review' in job) state.review = job.review;
    else if ('greeting' in job) state.greeting ??= job.greeting;
    // Daily nodes remain pending until confirmed; no restoration is necessary.
    record(() => store.write(state));
    faults.set('delivery', `${pending.what}没开始，${timer.failed()} 分钟后重新送：${why}`);
  }
  /**
   * After a restart: the word sent last time is in the log (it ran; counted now), still queued or in a live turn
   * (watched as if just sent), or gone with the turn that took it (sent again).
   */
  function reconcile(agent: Agent): void {
    const pending = state.delivering;
    if (!pending) return;
    if (pending.sessionId !== agent.id) return neverRan('家换过了');
    const { session } = agent;
    let insertions = 0;
    for (let seq = session.seq - 1; seq >= 0; seq--) {
      const event = session.eventAt(SessionSeq(seq));
      if (event?.type === 'user/message' && event.data.id === pending.messageId) return confirmed();
      if (event?.type === 'agent/inbox/spliced' && event.data.inserted.some(message => message.id === pending.messageId)) insertions++;
    }
    if (insertions > 1 && agent.status === 'idle' && retryReturnedWake(agent, pending, '上次那一轮没开始就中断了')) return;
    if (queued(agent, pending.messageId) || agent.status === 'running') return watchStall(pending);
    neverRan('上次那一轮没开始就中断了');
  }
  async function sendWake(agent: Agent, message: UserMessage, commitFacts?: () => void): Promise<void> {
    steerIn(agent, message);
    commitFacts?.();
    try {
      await ctx.sessions.flush(agent.session);
      faults.clear('wake-flush');
    } catch (error) {
      ctx.logger.error(error);
      faults.set('wake-flush', `生活消息没能立即保存：${errorText(error)}`);
      if (state.delivering?.messageId === message.id) reconcile(agent);
    }
  }
  /** Written before the steer, so a crash right after it still finds the word; unsaved, it is still sent and watched. */
  function expect(agent: Agent, message: UserMessage, what: string, scheduledAt: string, source: PendingWake['source'], job: PendingWake['job'], now: Date, flash?: true, daily?: { dayPrompt?: string; dayItems?: string[]; day?: string }): void {
    const pending: PendingWake = { messageId: message.id, sessionId: agent.id, sentAt: now.toISOString(), what, scheduledAt, source, job, ...daily, ...(flash ? { flash } : {}) };
    state.delivering = pending;
    record(() => store.write(state));
    watchStall(pending);
  }

  // Her alarm.
  // What is delivered next: a new home's greeting first, then whichever of the look back, her alarm, or room silence is due sooner.
  type Job =
    | { kind: 'greeting'; at: string; greeting: Greeting }
    | { kind: 'review'; at: string; review: Review }
    | { kind: 'alarm'; at: string; alarm: Alarm }
    | { kind: 'dayPlan'; at: string; alarm: Alarm }
    | { kind: 'silence'; at: string; silence: RoomSilence };
  const isDaytime = (at: Date) => inDaytime(at, timeZone, options.schedule());
  function nextJob(): Job | undefined {
    const { greeting, review, alarm, roomSilence } = state;
    if (greeting) return { kind: 'greeting', at: greeting.at, greeting };
    const item = nextDayItem(state.dayPlan, clock(), timeZone, options.schedule(), alarm);
    const daily: Alarm | undefined = item && state.dayPlan ? { ...item, setAt: state.dayPlan.setAt, source: 'plan' } : undefined;
    const jobs: Job[] = [
      ...(review ? [{ kind: 'review' as const, at: review.at, review }] : []),
      ...(alarm ? [{ kind: 'alarm' as const, at: alarm.at, alarm }] : []),
      ...(daily ? [{ kind: 'dayPlan' as const, at: daily.at, alarm: daily }] : []),
      ...(roomSilence && alarm?.source !== 'plan' ? [{ kind: 'silence' as const, at: roomSilence.at, silence: roomSilence }] : []),
    ];
    return jobs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  }
  const timer = createAlarmTimer({ clock, timers, dueAlarm: () => nextJob()?.at, fire: () => void deliver() });
  const morning = (now: Date): Alarm => ({ at: nextLocalTime(now, wake(), timeZone).toISOString(), note: '', setAt: now.toISOString(), source: 'fallback' });
  /** A new alarm replaces a failing one, so its backoff and fault go with it. Saved or not, it is armed. */
  function setAlarm(alarm: Alarm): void {
    if (stopped) return;
    state.alarm = alarm;
    if (alarm.source === 'plan') delete state.roomSilence;
    faults.clear('delivery', 'alarm');
    try { store.write(state); }
    catch (error) { faults.set('alarm', `闹钟没能保存：${errorText(error)}`); throw error; }
    finally { timer.reset(); }
  }
  /** Nothing pending means resting until the next morning. Unsaved, it still rings while the app keeps running. */
  function fallbackAlarm(): void {
    if (state.alarm || state.greeting || stopped) return;
    try { setAlarm(morning(clock())); }
    catch (error) { faults.set('alarm', `断线保护闹钟没能保存：${errorText(error)}`); ctx.logger.error(error); }
  }
  function planNext(input: { at?: string; after_minutes?: number }, note: string): string {
    if (stopped) throw new Error('生活线已停止');
    const now = clock();
    const at = resolveAlarmTime(input, now, timeZone, { note, jitter: deps.alarmJitter });
    const replaced = state.alarm;
    setAlarm({ at: at.toISOString(), note: note.trim(), setAt: now.toISOString(), source: 'plan' });
    return planReply(at, replaced, timeZone);
  }
  const pendingDay = () => pendingDayItems(state.dayPlan, clock(), timeZone, options.schedule());
  function planDay(plans: readonly DayPlanItem[]): string {
    if (stopped) throw new Error('生活线已停止');
    const now = clock();
    if (state.dayPlan?.day === localDay(now, timeZone)) throw new Error('今天已经安排过了；想临时改变某个节点，用 plan_next 定在同一时间即可。');
    const next = makeDayPlan(plans, now, timeZone, options.schedule());
    const previous = state.dayPlan;
    state.dayPlan = next;
    try { store.write(state); }
    catch (error) { if (previous) state.dayPlan = previous; else delete state.dayPlan; throw error; }
    timer.reset();
    return dayPlanText(next, timeZone, state.alarm);
  }
  const todayPlanText = () => state.dayPlan?.day === localDay(clock(), timeZone) ? dayPlanText(state.dayPlan, timeZone, state.alarm) : undefined;
  // The displayed next alarm is the earliest effective daily or temporary node, not tomorrow's fallback.
  function visibleAlarm(): Alarm | undefined {
    const item = nextDayItem(state.dayPlan, clock(), timeZone, options.schedule(), state.alarm);
    if (item && state.dayPlan && (!state.alarm || Date.parse(item.at) < Date.parse(state.alarm.at))) return { ...item, source: 'plan', setAt: state.dayPlan.setAt };
    return state.alarm;
  }
  const checkAlarm = () => [checkReply(visibleAlarm(), clock(), timeZone), todayPlanText()].filter(Boolean).join('\n\n');
  /**
   * Her alarm as it is now, for every world session's first step, so what she said about her time and what is actually
   * scheduled cannot drift apart. Read from the live state, never from a model or the check_alarm tool.
   */
  const alarmState = (): string | undefined => stopped ? undefined : [alarmStateText(visibleAlarm(), clock(), timeZone), todayPlanText()].filter(Boolean).join('\n\n');
  /** Back to the morning fallback, exactly as if she had set nothing. */
  function cancelAlarm(): string {
    if (stopped) throw new Error('生活线已停止');
    const cancelled = state.alarm;
    delete state.roomSilence;
    if (cancelled?.source === 'plan') setAlarm(morning(clock())); else { record(() => store.write(state)); fallbackAlarm(); timer.reset(); }
    return pendingDay().length ? (cancelled?.source === 'plan' ? '临时闹钟已取消；今天剩下的自主安排仍会照常唤醒我。' : '现在没有临时闹钟；今天剩下的自主安排仍会照常唤醒我。') : cancelReply(cancelled, state.alarm, timeZone);
  }
  /**
   * Moves what is pending to the console's review and morning times when they differ (changed now, or while her
   * world was stopped). The pending look back keeps its day; the plugin's morning alarm moves to the new time after
   * it was set, at once if that has passed. An alarm of hers is left alone. True when anything moved.
   */
  function followSchedule(): boolean {
    const now = clock(), { review, wake: morningTime } = options.schedule();
    const timeOf = (at: string) => formatLocalTime(new Date(at), timeZone).slice(11, 16);
    let moved = false;
    if (state.review && timeOf(state.review.at) !== review) { state.review = reviewOf(state.review.day, now, timeZone, review); moved = true; }
    if (state.alarm?.source === 'fallback' && timeOf(state.alarm.at) !== morningTime) {
      const at = nextLocalTime(new Date(state.alarm.setAt), morningTime, timeZone);
      state.alarm = { ...state.alarm, at: (at > now ? at : now).toISOString() }; moved = true;
    }
    if (state.roomSilence && (state.alarm?.source === 'plan' || !isDaytime(new Date(state.roomSilence.at)))) {
      delete state.roomSilence; moved = true;
    }
    return moved;
  }
  function reschedule(): void {
    if (stopped) return;
    if (followSchedule()) record(() => store.write(state));
    timer.reset();
  }

  // Delivery: one at a time, the next only once the last started a step; a failure backs off, and a newer alarm keeps its own time.
  function deliver(): Promise<void> {
    const job = nextJob();
    if (stopped || !job || state.delivering) return delivery ?? Promise.resolve();
    return delivery ??= (job.kind === 'alarm' ? send(job.alarm) : job.kind === 'dayPlan' ? sendDay(job.alarm) : job.kind === 'silence' ? sendSilence(job.silence) : job.kind === 'review' ? lookBack(job.review) : greet(job.greeting)).finally(() => { delivery = undefined; });
  }
  /**
   * A message of the plugin's own, taken off the schedule while it is sent and put back if it fails: it backs
   * off like an alarm. It counts once its turn starts a step.
   */
  async function sayOwn(what: string, source: WakeRecord['source'], scheduledAt: string, job: PendingWake['job'], take: () => void, putBack: () => void, text: (now: Date, agent: Agent) => string, delivered?: (agent: Agent) => void, flags?: { reviewWake?: true }): Promise<void> {
    let agent: Agent;
    try {
      agent = await home.open();
      if (stopped) return;
      take();
      const now = clock();
      const message = lifeMessage(text(now, agent), flags);
      expect(agent, message, what, scheduledAt, source, job, now);
      await sendWake(agent, message);
    } catch (error) {
      ctx.logger.error(error);
      if (stopped) return;
      settle(); putBack();
      record(() => store.write(state));
      faults.set('delivery', `${what}没送到，${timer.failed()} 分钟后重试：${errorText(error)}`);
      return;
    }
    if (stopped) return;
    try { delivered?.(agent); } catch (error) { ctx.logger.error(error); }
    faults.clear('home');
    timer.arm();
  }
  /**
   * A new home's first words, so it has a turn (the host lists no session without one) and she knows she moved;
   * or the word that her world has started again.
   */
  const greet = (greeting: Greeting) => sayOwn(greeting.kind === 'arrival' ? '新家的第一句话' : '重新开始的那句话', greeting.kind === 'arrival' ? 'first' : 'return', greeting.at, { greeting },
    () => { delete state.greeting; delete state.roomSilence; }, () => { state.greeting ??= greeting; },
    () => greetingText(greeting.kind, timeZone, wake(), alarmMessages(), templateValues()));
  /**
   * The evening look back on her day; her 「我」 is kept as it was, so she can rewrite it freely. What her wiki is
   * missing (links to pages not written, pages her catalog leaves out) follows the text her template gives, whatever
   * the template says, for her to mend while she tidies her pages.
   */
  async function lookBack(review: Review): Promise<void> {
    const existing = (dir: string) => { const file = join(options.worldDir, dir, `${review.day}.jsonl`); return existsSync(file) ? file : undefined; };
    const range = reviewWindow(review.day, timeZone);
    const hasConversations = deps.reviewHasConversations(range.from, range.to);
    const activity = existing('activity');
    const quiet = !hasConversations && !activity;
    const wiki = quiet ? undefined : await optionalFacts(deps.reviewContext, 'review-facts', '回顾附加的认识页情况');
    let snapshot: string | undefined;
    const take = () => {
      if (!quiet) {
        try { snapshot = keepSelfCopy(options.selfFile, review.day); faults.clear('snapshot'); }
        catch (error) { faults.set('snapshot', `「我」没能留底：${errorText(error)}`); ctx.logger.error(error); }
      }
      delete state.roomSilence;
      state.review = nextReview(clock(), timeZone, options.schedule().review);
    };
    return sayOwn('每日回顾', 'review', review.at, { review }, take, () => { state.review = review; }, (now, agent) => {
      const text = reviewText(review, now, {
        ...range, hasConversations, quiet,
        ...withValue('conversations', existing('conversations')), ...withValue('activity', activity), ...withValue('snapshot', snapshot),
        diaryDir: options.diaryDir, selfFile: options.selfFile, ...withValue('wikiDir', options.wikiDir), ...withValue('noteFile', options.noteFile),
      }, timeZone, wake(), alarmMessages(), templateValues());
      let digest: string | undefined;
      if (!quiet && hasConversations && deps.reviewConversations) {
        try {
          const present = new Set(agent.session.deriveMessages().map(message => message.id));
          digest = deps.reviewConversations(range.from, range.to, present, agent.id);
          faults.clear('review-conversations');
        } catch (error) {
          ctx.logger.error(error);
          faults.set('review-conversations', `回顾附加的今日对话没取到：${errorText(error)}`);
        }
      }
      return [text, wiki, digest].filter(Boolean).join('\n\n');
    }, quiet ? undefined : deps.afterReview, { reviewWake: true });
  }
  /** An optional facts line never holds up what it follows: a failure or a wait past the limit is a fault and the message goes without it. */
  async function optionalFacts<T>(get: (() => T | Promise<T>) | undefined, key: string, what: string): Promise<T | undefined> {
    if (!get) return undefined;
    let handle: unknown;
    const limit = new Promise<never>((_, reject) => { handle = timers.set(() => reject(new Error('等了太久')), ALARM_FACTS_LIMIT_MS); });
    try {
      const facts = await Promise.race([Promise.resolve().then(get), limit]);
      faults.clear(key);
      return facts;
    } catch (error) {
      ctx.logger.error(error);
      faults.set(key, `${what}没取到：${errorText(error)}`);
      return undefined;
    } finally { timers.clear(handle); }
  }
  async function deliverWake(opts: {
    stillPending(agentId: string): boolean;
    setAt: string;
    scheduledAt: string;
    source: WakeRecord['source'];
    take(): void;
    restore(): void;
    isOverwritten(): boolean;
    job(): PendingWake['job'];
    quiet?(context: AlarmContextResult | string | undefined): boolean;
    buildText(now: Date, context: AlarmContextResult | string | undefined, flash?: string): string;
    allowFlash?: boolean;
    dayItems?(now: Date): string[];
    morningPrompt?: boolean;
  }): Promise<void> {
    try {
      // Resolve (or rebuild) the home first: a rebuilt home must still see this wake as pending.
      const agent = await home.open();
      if (stopped) return;
      if (!opts.stillPending(agent.id)) { timer.arm(); return; }
      const { alarmContext, memoryFlash } = deps;
      const since = lastAlarmAt && Date.parse(lastAlarmAt) < Date.parse(opts.setAt) ? lastAlarmAt : opts.setAt;
      const context = await optionalFacts(alarmContext && (() => alarmContext(clock(), agent, since)), 'alarm-facts', '闹钟附加的信息');
      if (stopped) return;
      if (!opts.stillPending(agent.id)) { timer.arm(); return; }
      const quiet = Boolean(opts.quiet?.(context));
      const lastFlash = Date.parse(state.lastFlashAt ?? '');
      const flashRandom = deps.flashRandom ?? Math.random;
      let flash: string | undefined;
      if (opts.allowFlash && quiet && memoryFlash && (!Number.isFinite(lastFlash) || clock().getTime() - lastFlash >= FLASH_COOLDOWN_MS) && flashRandom() < FLASH_CHANCE) {
        const startedAt = clock();
        const source = await optionalFacts(() => memoryFlash(startedAt, agent, flashRandom), 'memory-flash', '脑海一闪');
        if (stopped) return;
        if (!opts.stillPending(agent.id)) { timer.arm(); return; }
        if (source && (contact?.latest(clock().getTime())?.at ?? -Infinity) < startedAt.getTime()) flash = memoryFlashText(source);
      }
      opts.take();
      const now = clock();
      const day = localDay(now, timeZone);
      const dayPrompt = opts.morningPrompt && dayBounds(now, timeZone, options.schedule()).open && state.dayPlan?.day !== day && state.dayPlanPrompted !== day ? day : undefined;
      const prompt = dayPrompt ? fillMessage(alarmMessages(), '晨间安排', templateValues()) : '';
      const dayItems = opts.dayItems?.(now);
      const message = lifeMessage([opts.buildText(now, context, flash), prompt].filter(Boolean).join('\n\n'), { alarmWake: true, ...(quiet ? { quietWake: true } : {}) });
      expect(agent, message, '闹钟', opts.scheduledAt, opts.source, opts.job(), now, flash ? true : undefined, { ...(dayPrompt ? { dayPrompt } : {}), ...(dayItems?.length ? { day, dayItems } : {}) });
      await sendWake(agent, message, typeof context === 'object' ? context.commit : undefined);
    } catch (error) {
      ctx.logger.error(error);
      if (stopped) return;
      settle();
      if (opts.isOverwritten()) { record(() => store.write(state)); faults.set('delivery', `闹钟送达失败：${errorText(error)}`); timer.arm(); return; }
      opts.restore();
      record(() => store.write(state));
      faults.set('delivery', `闹钟送达失败，${timer.failed()} 分钟后重试：${errorText(error)}`);
      return;
    }
    if (stopped) return;
    // Steered and durable; it counts as delivered once her home starts a step with it (see `confirmed`).
    faults.clear('home');
    timer.arm();
  }
  const send = (alarm: Alarm) => deliverWake({
    stillPending: agentId => state.alarm === alarm && agentId === state.homeSessionId,
    setAt: alarm.setAt,
    scheduledAt: alarm.at,
    source: alarm.source,
    allowFlash: true,
    morningPrompt: true,
    dayItems: () => alarm.source === 'plan' ? pendingDay().filter(item => sameMinute(item.at, alarm.at)).map(item => item.at) : [],
    quiet: context => alarm.source === 'plan' && typeof context === 'object' && context.quiet,
    take: () => {
      // Cleared before steering, so a turn that ends quickly already sees "no alarm" and gets the fallback.
      delete state.alarm;
      delete state.roomSilence;
    },
    restore: () => { state.alarm = alarm; },
    isOverwritten: () => Boolean(state.alarm && state.alarm !== alarm),
    job: () => ({ alarm }),
    buildText: (now, context, flash) => {
      const text = wakeText(alarm, now, timeZone, wake(), alarmMessages(), templateValues());
      const facts = typeof context === 'string' ? context : context?.text;
      const partnerFact = typeof context === 'object' ? context.partnerFact?.() : undefined;
      return [text, facts, partnerFact, flash].filter(Boolean).join('\n\n');
    },
  });
  const sendDay = (alarm: Alarm) => {
    // Coalesce overdue daily nodes, but never consume a node claimed by a temporary alarm.
    const due = () => pendingDay().filter(item => Date.parse(item.at) <= clock().getTime() && !(state.alarm?.source === 'plan' && sameMinute(item.at, state.alarm.at)));
    let items: DayPlanItem[] = [];
    return deliverWake({
      stillPending: agentId => agentId === state.homeSessionId && due().some(item => item.at === alarm.at),
      setAt: alarm.setAt, scheduledAt: alarm.at, source: 'plan',
      take: () => { items = due(); delete state.roomSilence; },
      restore: () => {}, isOverwritten: () => false,
      job: () => ({ dayPlan: alarm }),
      dayItems: () => items.map(item => item.at),
      buildText: (now, context) => {
        const note = items.length > 1 ? items.map(item => formatLocalTime(new Date(item.at), timeZone).slice(11,16) + '：' + item.note).join('；') : alarm.note;
        const text = wakeText({ ...alarm, note }, now, timeZone, wake(), alarmMessages(), templateValues());
        return [text, typeof context === 'string' ? context : context?.text, typeof context === 'object' ? context.partnerFact?.() : undefined].filter(Boolean).join('\n\n');
      },
    });
  };
  async function sendSilence(silence: RoomSilence): Promise<void> {
    if (!isDaytime(clock())) {
      if (state.roomSilence === silence) { delete state.roomSilence; record(() => store.write(state)); }
      timer.arm();
      return;
    }
    await deliverWake({
      stillPending: agentId => {
        if (state.roomSilence !== silence || state.alarm?.source === 'plan' || agentId !== state.homeSessionId) return false;
        if (!isDaytime(clock())) { delete state.roomSilence; record(() => store.write(state)); return false; }
        return true;
      },
      setAt: silence.setAt,
      scheduledAt: silence.at,
      source: 'silence',
      take: () => { delete state.roomSilence; },
      restore: () => { if (state.alarm?.source !== 'plan' && isDaytime(clock())) state.roomSilence = silence; },
      isOverwritten: () => Boolean(state.roomSilence && state.roomSilence !== silence),
      job: () => ({ silence }),
      buildText: (now, context) => {
        const text = silenceText(now, timeZone);
        const facts = typeof context === 'string' ? context : context?.text;
        const partnerFact = typeof context === 'object' ? context.partnerFact?.() : undefined;
        return [text, facts, partnerFact].filter(Boolean).join('\n\n');
      },
    });
  }

  // What her home spends: each model step priced as it lands, and added to the turn it is part of; past the daily
  // budget she is told once that day.
  const today = () => {
    const day = formatLocalTime(clock(), timeZone).slice(0, 10);
    return state.spend?.day === day ? state.spend : (state.spend = { day, yuan: 0 });
  };
  /** The turn under way, as the console lists it; opened by turn/start, closed by turn/end. */
  let turn: SpendTurn | undefined;
  let turnDay: string | undefined;
  function turnEvent(event: SessionEvent): void {
    if (event.type === 'turn/start') {
      const spend = today();
      turn = openTurn(spend, clock());
      turnDay = spend.day;
      return;
    }
    if (event.type === 'user/message' && turn) {
      if (!turn.trigger) { const trigger = turnTrigger(event.data); if (trigger) turn.trigger = trigger; }
      return;
    }
    if (event.type === 'turn/end' && turn) { turn.ended = true; turn = undefined; record(() => store.write(state)); }
  }
  function spent(usage: Parameters<typeof stepCost>[0], model: string, tools: string[]): void {
    const spend = today();
    const yuan = stepCost(usage, model, clock());
    spend.yuan += yuan;
    // A step with no turn seen opening (the plugin started mid-turn) still belongs somewhere on the list.
    if (!turn || turnDay !== spend.day) {
      const trigger = turn?.trigger;
      turn = openTurn(spend, clock());
      if (trigger) turn.trigger = trigger;
      turnDay = spend.day;
    }
    addStep(turn, { yuan, hit: usage.cacheReadTokens ?? 0, miss: usage.inputTokens, out: usage.outputTokens, tools });
    const budget = deps.dailyBudget?.();
    const remind = budget !== undefined && spend.yuan >= budget && !spend.reminded;
    if (remind) spend.reminded = true;
    record(() => store.write(state));
    if (!remind) return;
    notice(budgetText(spend.yuan, budget, alarmMessages(), templateValues()));
  }
  // An alarm's turn about to close with nothing planned: asked once, inside that turn, before the host closes it, so
  // she can still plan or let it rest till the morning; the morning alarm is set at the turn's end as for any turn.
  const alarmTurn = createAlarmTurnWatch();
  function askBeforeClosing(agent: Agent, signal: AbortSignal): void {
    // Past the day's budget she has been told to wind down; the ask would only spend another step.
    if (stopped || signal.aborted || agent.id !== state.homeSessionId || !includes(agent.session) || state.alarm?.source === 'plan' || pendingDay().length > 0 || !alarmTurn.due() || today().reminded) return;
    const text = unplannedText(wake(), alarmMessages(), templateValues());
    if (!text) { faults.clear('unplanned'); return; }
    const message = lifeMessage(text, { wakeClosing: true });
    alarmTurn.asked(agent.id, message.id);
    try { steerIn(agent, message); faults.clear('unplanned'); }
    catch (error) { faults.set('unplanned', `没定闹钟的提醒没送到：${errorText(error)}`); ctx.logger.error(error); }
  }
  function checkSelfAfterReview(agent: Agent, signal: AbortSignal): void {
    if (reviewCheckSession !== agent.id || stopped || signal.aborted || agent.id !== state.homeSessionId || !includes(agent.session)) return;
    reviewCheckSession = undefined;
    try {
      const max = selfMaxChars();
      const { rest } = capOwn(readSelfText(options.selfFile), max);
      if (rest > 0) {
        const message = lifeMessage(ALARM_MARK + '「我」现在有 ' + (max + rest) + ' 字，平时最多读前 ' + max + ' 字。挑最想留住的写，把整篇收短一点。');
        steerIn(agent, message);
        reviewHint = { agentId: agent.id, id: message.id };
      }
      faults.clear('self-after-review');
    } catch (error) {
      faults.set('self-after-review', '回顾后没能检查「我」：' + errorText(error));
      ctx.logger.error(error);
    }
  }

  /**
   * A closing reminder is taken back while it still waits: left queued by a turn that closed without its step (stopped, or failed),
   * it would start a turn of its own; and words of her partner arriving with it make the turn theirs.
   */
  function takeBackAsk(agent: Agent): void {
    const alarmAsk = alarmTurn.takeAsk(agent.id);
    const reviewAsk = reviewHint?.agentId === agent.id ? reviewHint.id : undefined;
    if (reviewAsk) reviewHint = undefined;
    for (const id of [alarmAsk, reviewAsk]) {
      if (id === undefined || !queued(agent, id)) continue;
      try { agent.inbox.remove(id); }
      catch (error) {
        if (id === reviewAsk) faults.set('self-after-review', '回顾后的提醒没能收回：' + errorText(error));
        else faults.set('unplanned', '没定闹钟的提醒没能收回：' + errorText(error));
        ctx.logger.error(error);
      }
    }
  }

  /** A word for her now: into the running turn at its next step, or a turn of its own. One that cannot be put in her inbox is a fault. */
  function notice(text: string): void {
    void faults.track('notice', '插件给她的一句话没送到', async () => {
      const agent = await home.open();
      if (!stopped) steerIn(agent, text);
    }).catch(error => ctx.logger.error(error));
  }

  /**
   * A word of the plugin's own for a home that is free: false while she is in a turn or another word is on its way,
   * so the caller keeps it and asks again.
   */
  async function tell(text: string): Promise<boolean> {
    if (stopped) return false;
    const agent = await home.open();
    if (stopped || agent.status === 'running' || state.delivering) return false;
    await say(agent, text);
    return true;
  }

  // Her tools and her home.
  const tools = createToolRegistry({
    faults, logger: ctx.logger,
    ...(deps.homeTools ? { extras: deps.homeTools } : {}),
    ...(deps.toolCatalog ? { catalog: deps.toolCatalog } : {}),
    inWorld: agent => !stopped && includes(agent.session),
    isHome: agent => agent.id === state.homeSessionId,
    // Her wiki has a single writer at home.
    guard: ({ name, arguments: args, agent }) => {
      const cwd = agent?.session.header.cwd ?? options.roomDir;
      return selfWriteRefusal(name, args, options.selfFile, cwd, selfMaxChars())
        ?? (options.wikiDir ? wikiRefusal(name, args, options.wikiDir, cwd, agent !== undefined && agent.id === state.homeSessionId, wikiCatalogMaxChars()) : undefined);
    },
    tools: agent => [
      ...lifeTools({ planNext, checkAlarm, cancelAlarm, descriptions: alarmDescriptions(alarmMessages(), templateValues()) }),
      dayPlanTool(planDay, fillMessage(alarmMessages(), 'plan_day 说明', templateValues())),
      ...deps.photos ? photoTools({ agent, store: deps.photos, attachments: () => ctx.get('attachments') as AttachmentStore | undefined, inside: () => !stopped && agent.id === state.homeSessionId && includes(agent.session) }) : [],
    ],
  });
  const attach = (agent: Agent) => !stopped && includes(agent.session) ? tools.attach(agent) : tools.detach(agent);
  const home = createHome({
    host, roomDir: options.roomDir, agentPreset: config.agentPreset, title: homeTitle(names), roomTitle: roomTitle(names), faults, logger: ctx.logger,
    current: () => state.homeSessionId,
    // A new home greets her at once (the pending alarm moves in too and rings at its own time).
    moveIn(sessionId) {
      state.homeSessionId = sessionId;
      // The old home's turn ends outside her home now, so its alarm mark is dropped here.
      alarmTurn.turnEnded();
      delete state.roomSilence;
      state.greeting = { at: clock().toISOString(), kind: 'arrival' };
      tools.releaseOldHomes();
      store.write(state);
    },
    opened: attach,
    inWorld: includes,
    stopped: () => stopped,
  });
  const journal = createJournal({ store, faults, roomDir: options.roomDir, logger: ctx.logger });

  function scheduleRoomSilence(session: Session, completed: boolean): void {
    if (!contact || !completed || stopped || today().reminded || state.alarm?.source === 'plan') return;
    const words = roomTurnMessage(session);
    if (!words || words.proactive) return;
    const now = clock();
    const latest = contact.latest(now.getTime());
    if (latest && latest.channel !== '屋子里' && (lastDirectInputAt === undefined || latest.at > lastDirectInputAt)) return;
    const baseAt = Math.max(now.getTime(), latest?.channel === '屋子里' ? latest.at : 0);
    const target = new Date(baseAt + ROOM_SILENCE_MS);
    if (!isDaytime(target)) return;
    state.roomSilence = { at: target.toISOString(), setAt: now.toISOString() };
    record(() => store.write(state));
    timer.reset();
  }

  /** `resumed`: started again from the console; unless an alarm of her own is pending, she is told she is back. */
  async function start(options: { resumed?: boolean } = {}): Promise<void> {
    disposers.push(
      ctx.on('agent/created', ({ agent }) => { attach(agent); return undefined; }),
      reassembleOnChange(ctx, attach),
      ctx.on('agent/pre-step', ({ agent }, next) => { attach(agent); return next(); }, { prepend: true }),
      ctx.on('agent/disposed', ({ agent }) => tools.forget(agent)),
      ctx.on('agent/turn-stopping', ({ agent, signal }) => {
        askBeforeClosing(agent, signal);
        checkSelfAfterReview(agent, signal);
      }),
      // Not at turn/end: the session takes no write from inside its own event, and the host checks the inbox right after.
      ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') takeBackAsk(agent); }),
      ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        if (state.delivering?.sessionId === agent.id && state.delivering.messageId === message.id) pendingClaim = { messageId: message.id, turn };
      }),
      ctx.on('agent/inbox/inserted', ({ agent, message: inserted }) => {
        attach(agent);
        if (inserted.source.kind === 'user' && agent.id === state.homeSessionId) takeBackAsk(agent);
        // Her partner's words reach her at the next step, like being called while busy.
        if (!includes(agent.session) || agent.id !== state.homeSessionId || inserted.source.kind !== 'user' || agent.status !== 'running') return;
        if (!agent.inbox.nextTurn.some(queued => queued.id === inserted.id)) return;
        agent.inbox.remove(inserted.id); agent.steer(inserted);
      }),
      ctx.on('session/event', (session, event) => {
        // Also when her home left her world during the turn, so its marks never carry into a later one.
        if (event.type === 'turn/end') {
          if (session.id === state.homeSessionId) alarmTurn.turnEnded();
          if (session.id === reviewCheckSession) reviewCheckSession = undefined;
        }
        if (!includes(session)) return;
        journal.world(session, event);
        if (session.id !== state.homeSessionId) return;
        journal.home(session, event);
        turnEvent(event);
        if (event.type === 'assistant/message' && event.data.usage) spent(event.data.usage, event.data.message.source.model, event.data.message.content.flatMap(block => block.type === 'tool-call' ? [block.name] : []));
        if (event.type === 'user/message' && event.data.source.kind === 'user') {
          alarmTurn.partnerSpoke();
          if (directPartnerInput(event.data.source)) lastDirectInputAt = clock().getTime();
          if (state.roomSilence) { delete state.roomSilence; record(() => store.write(state)); timer.reset(); }
        }
        // Before the fallback below, so a word whose turn never ran goes back first.
        const pending = state.delivering;
        if (pending?.sessionId === session.id) {
          if (event.type === 'user/message' && event.data.id === pending.messageId) {
            if ('alarm' in pending.job || 'silence' in pending.job) alarmTurn.rang();
            if (pending.source === 'review') reviewCheckSession = session.id;
            confirmed();
          }
          else if (event.type === 'turn/end') {
            const agent = ctx.agents.get(session.id);
            const reason = event.data.reason.kind;
            const why = `那一轮没开始就结束了（${reason}）`;
            if (!agent || !queued(agent, pending.messageId)) neverRan(why);
            else if (reason !== 'completed' && pendingClaim?.messageId === pending.messageId && pendingClaim.turn === event.data.turn) {
              // A session-event listener cannot append to the same log while the turn/end event is being published.
              queueMicrotask(() => {
                if (stopped || state.delivering?.messageId !== pending.messageId) return;
                try { retryReturnedWake(agent, pending, why); }
                catch (error) { ctx.logger.error(error); }
              });
            }
          }
        }
        if (event.type !== 'turn/end') return;
        home.turnEnded(session.id);
        fallbackAlarm();
        scheduleRoomSilence(session, event.data.reason.kind === 'completed');
      }),
    );
    for (const agent of ctx.agents.list()) attach(agent);
    if (!state.review) { state.review = nextReview(clock(), timeZone, deps.options.schedule().review); record(() => store.write(state)); }
    if (followSchedule()) record(() => store.write(state));
    try {
      const agent = await home.open();
      if (stopped) return;
      faults.clear('home');
      reconcile(agent);
      // The morning fallback is the plugin's, not a plan of hers: starting again wakes her rather than leaving her asleep till then.
      if (options.resumed && !state.greeting && state.alarm?.source !== 'plan') { delete state.roomSilence; state.greeting = { at: clock().toISOString(), kind: 'return' }; record(() => store.write(state)); }
      // A restart with nothing scheduled and no turn to end would otherwise never wake her again.
      if (agent.status !== 'running') fallbackAlarm();
    } catch (error) { if (!stopped) { faults.set('home', `家打不开：${errorText(error)}`); ctx.logger.error(error); } }
    timer.arm();
  }
  function stop(): void {
    if (stopped) return;
    stopped = true;
    timer.stop();
    if (stallTimer !== undefined) { timers.clear(stallTimer); stallTimer = undefined; }
    for (const dispose of disposers.splice(0).reverse()) dispose();
    tools.clear();
  }
  return {
    start, stop, planNext, planDay, checkAlarm, cancelAlarm, alarmState, deliver, reschedule, tell, notice, contact,
    snapshot: () => ({ homeSessionId: state.homeSessionId, alarm: state.alarm, nextAlarm: visibleAlarm(), temporaryAlarm: state.alarm?.source === 'plan' ? state.alarm : undefined, dayPlan: state.dayPlan?.day === localDay(clock(), timeZone) ? state.dayPlan : undefined, review: state.review, spend: state.spend, faults: faults.list() }),
    /** Resolves once no alarm delivery is in flight (its durability flush can outlast the turn it starts). */
    settled: async () => { while (delivery) await delivery; },
    home: () => home.open(),
    /** Whether this session is her home now; the world prompt gives the home its world line. */
    isHome: (sessionId: string) => !stopped && sessionId === state.homeSessionId,
  };
}
export type LifeRuntime = ReturnType<typeof createLifeRuntime>;
