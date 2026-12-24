import { DatabaseSync } from 'node:sqlite';
import type { Context } from '@deepseek-ai/cordis';
import { SessionId, type Session, type SessionEvent } from '@deepseek-ai/dsh-session';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { conversationRecordId } from 'dsh-world-core/internal/archive';
import { replyingToWechat } from 'dsh-world-core/internal/life/partner';
import { channelOutgoingMessage } from 'dsh-world-core/internal/channelDelivery';
import { chatLabel, speakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { deliveryNotice, replyMessages, wechatSendTool, wechatTextOutput } from './messages.ts';
import type { PreparedReply, WechatReceipt } from './archive.ts';
import { admit, type InWorld } from 'dsh-world-core/internal/worldScope';

interface Target { id: string; name: string }
interface Job { id: string; accountId: string; chatId: string; messages: ReturnType<typeof replyMessages> }
interface Row { id: string; sessionId: string; messageId: string; status: string; body: string; confirmed: number; error: string | null; adapterId: string | null }
const adapterIdentity = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const isWechatOutgoing = (event: SessionEvent): event is Extract<SessionEvent, { type: 'user/message' }> & { data: { source: { kind: 'dsh-world-channel-outgoing' | 'dsh-world-wechat-outgoing'; identity: unknown; messages: unknown } } } =>
  event.type === 'user/message'
  && ((event.data.source.kind === 'dsh-world-channel-outgoing' && event.data.source.identity.channel === 'wechat')
    || event.data.source.kind === 'dsh-world-wechat-outgoing');

/** The existing adapter owns all sending; a claim survives disconnects until its receipt is recorded. */
export function createWechatSending(deps: { ctx: Context; file: string; worldId: string; inWorld?: InWorld; queuedMessage?(id: string, chatId: string, text: string): void; hasSticker?(id: string): Promise<boolean>; isOffline?(): boolean; record?(reply: PreparedReply): Promise<string>; receipt?(receipt: WechatReceipt): Promise<void>; cfcReceipt?(receipt: WechatReceipt, target: string): void; cfcAllowed?(id: string, target: string): boolean }) {
  const db = new DatabaseSync(deps.file);
  db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS binding (accountId TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, messageId TEXT NOT NULL,
      status TEXT NOT NULL, body TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0, error TEXT, adapterId TEXT);
    CREATE INDEX IF NOT EXISTS queueOrder ON jobs(status);`);
  let accountId: string | undefined;
  let chats: Target[] = [];
  let stopped = false;
  const pending = new Set<Promise<void>>();
  const rowOf = (id: string) => db.prepare('SELECT * FROM jobs WHERE id=? LIMIT 1').get(id) as unknown as Row | undefined;
  /**
   * A batch that did not go out, or may have gone out only in part, is told once to the session that sent it, at its
   * next step (it is not woken for it), so she need not check every receipt. A session that is gone keeps it in the archive.
   */
  function tell(id: string, outcome: Parameters<typeof deliveryNotice>[2]): void {
    const row = rowOf(id);
    const agent = row && deps.ctx.agents.get(SessionId(row.sessionId));
    if (!row || !agent) return;
    const job: Job = JSON.parse(row.body);
    const chat = chatLabel('wechat', job.chatId.endsWith('@chatroom') ? 'group' : 'private', chats.find(chat => chat.id === job.chatId)?.name ?? job.chatId);
    try { agent.inject(createUserMessage({ source: { kind: 'dsh-world-wechat-delivery', worldId: deps.worldId }, content: [{ type: 'text', text: deliveryNotice(chat, job.messages, outcome) }] })); }
    catch (error) { deps.ctx.logger.warn('dsh-world: WeChat delivery notice not delivered:', error); }
  }
  /** Fails a batch that never reached the adapter; only the first failure is told. */
  function fail(id: string, error: string, onlyStaged: boolean): void {
    const { changes } = db.prepare(`UPDATE jobs SET status='failed',error=? WHERE id=?${onlyStaged ? " AND status='staged'" : ''}`).run(error, id);
    if (changes) tell(id, { status: 'failed', error });
  }
  function transaction<T>(run: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try { const result = run(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  transaction(() => {
    if (!db.prepare('PRAGMA table_info(jobs)').all().some(column => column.name === 'adapterId')) db.exec('ALTER TABLE jobs ADD COLUMN adapterId TEXT');
  });
  // While another adapter owns a claim, only pick new targets this adapter actually serves.
  const nextJob = db.prepare(`
    SELECT * FROM jobs
    WHERE (status='claimed' AND (adapterId IS NULL OR adapterId=?))
      OR (status='queued' AND (
        error IS NOT NULL
        OR NOT EXISTS (SELECT 1 FROM jobs WHERE status='claimed' AND adapterId<>?)
        OR json_extract(body, '$.chatId') IN (SELECT value FROM json_each(?))
      ))
    ORDER BY CASE status WHEN 'claimed' THEN 0 ELSE 1 END, rowid LIMIT 1
  `);
  /** A removed target no longer blocks the head. Only an unclaimed job is known not to have gone out. */
  async function claim(adapterId: string, registeredAccount: string, targets: Target[]): Promise<Job | undefined> {
    const targetIds = targets.map(chat => chat.id);
    const targetList = JSON.stringify(targetIds);
    while (!stopped) {
      const next = transaction(() => {
        const row = nextJob.get(adapterId, adapterId, targetList) as unknown as Row | undefined;
        if (!row) return;
        const job: Job = JSON.parse(row.body);
        if (row.status === 'queued' && row.error !== null) return { job, removed: row, reason: row.error };
        if (row.status === 'queued' && row.messageId.startsWith('cfc:') && !deps.cfcAllowed?.(job.id, job.chatId)) {
          const reason = 'CfC 主动表达已撤回';
          db.prepare('UPDATE jobs SET error=? WHERE id=?').run(reason, row.id);
          return { job, removed: row, reason };
        }
        const unowned = row.status === 'claimed' && row.adapterId === null;
        if (unowned || job.accountId !== registeredAccount || !targetIds.includes(job.chatId)) {
          const reason = unowned ? '旧版适配器已领取，需核对发送结果' : '待发送任务的账号或聊天已不在配置中';
          // Reserve the cancellation before its asynchronous archive write.
          if (row.status === 'queued') db.prepare('UPDATE jobs SET error=? WHERE id=?').run(reason, row.id);
          return { job, removed: row, reason };
        }
        db.prepare("UPDATE jobs SET status='claimed', adapterId=? WHERE id=?").run(adapterId, job.id);
        return { job };
      });
      if (!next?.removed) return next?.job;
      const { id, confirmed, status: previous } = next.removed;
      const status = previous === 'claimed' ? 'uncertain' : 'failed';
      const error = next.reason;
      // Match the receipt path: write the archive first and let the next poll retry if that write fails.
      try {
        if (next.removed.messageId.startsWith('cfc:')) deps.cfcReceipt?.({ id, status, confirmed }, next.job.chatId);
        else await deps.receipt?.({ id, status, confirmed });
      }
      catch (error) {
        if (stopped) return;
        const current = rowOf(id);
        if (current && (current.status !== previous || current.confirmed !== confirmed)) continue;
        throw error;
      }
      if (stopped) return;
      const { changes } = transaction(() => db.prepare('UPDATE jobs SET status=?,error=? WHERE id=? AND status=? AND confirmed=?').run(status, error, id, previous, confirmed));
      if (changes) tell(id, status === 'failed' ? { status, error } : { status, confirmed });
    }
  }
  async function release(sessionId: string, event: SessionEvent, turn: number): Promise<void> {
    if (!isWechatOutgoing(event)) return;
    const id = conversationRecordId(deps.worldId, sessionId, event.data.id);
    const row = rowOf(id);
    if (!row || row.status !== 'staged') return;
    const source = event.data.source;
    const job: Job = JSON.parse(row.body);
    const identity = speakerIdentity(source.identity);
    const messages = replyMessages(source.messages);
    if (job.accountId !== identity.accountId || job.chatId !== identity.conversationId || JSON.stringify(job.messages) !== JSON.stringify(messages)) throw new Error('微信发送正文与持久化队列不一致');
    const recorded = await deps.record?.({ sessionId, messageId: event.data.id, seq: event.seq, turn, time: event.time, identity, messages });
    if (recorded && recorded !== id) throw new Error('微信发送记录 ID 不一致');
    db.prepare("UPDATE jobs SET status='queued' WHERE id=? AND status='staged'").run(id);
  }
  async function ready(session: Session, event: SessionEvent): Promise<void> {
    await deps.ctx.sessions.flush(session);
    const turn = session.snapshotEvents().findLast(item => item.type === 'turn/start' && item.seq < event.seq);
    if (turn?.type !== 'turn/start') throw new Error('微信发送记录缺少来源轮次');
    await release(session.id, event, turn.data.turn);
  }
  const dispose = deps.ctx.on('session/event', (session, event) => {
    if (stopped || !isWechatOutgoing(event)) return;
    const job = Promise.resolve().then(() => ready(session, event)).catch(error => {
      fail(conversationRecordId(deps.worldId, session.id, event.data.id), String(error), true);
      deps.ctx.logger.error(error);
    }).finally(() => pending.delete(job));
    pending.add(job);
  });
  async function settle() { while (pending.size) await Promise.all(pending); }
  async function recover(): Promise<void> {
    await settle();
    let after = '';
    while (true) {
      const rows = db.prepare("SELECT * FROM jobs WHERE status='staged' AND id>? ORDER BY id LIMIT 50").all(after) as unknown as Row[];
      if (!rows.length) return;
      for (const row of rows) {
        after = row.id;
        const live = deps.ctx.sessions.get(SessionId(row.sessionId));
        if (deps.ctx.agents.get(SessionId(row.sessionId))?.status === 'running') continue;
        if (live) await deps.ctx.sessions.flush(live);
        const handle = await deps.ctx.sessionPersistence.open(SessionId(row.sessionId), 'read');
        try {
          let next = 0, found = false, turn = 0;
          for (;;) {
            const { events } = await handle.read(next, 128);
            if (!events.length) break;
            for (const event of events) {
              if (event.type === 'turn/start') turn = event.data.turn;
              if (isWechatOutgoing(event) && event.data.id === row.messageId) {
                await release(row.sessionId, event, turn);
                found = true; break;
              }
            }
            if (found) break;
            next = events.at(-1)!.seq + 1;
          }
          if (!found) fail(row.id, '发送内容尚未写入会话，未发送', false);
        } finally { await handle.close(); }
      }
    }
  }
  function target(chatId: string) {
    if (stopped || !accountId) throw new Error('微信适配器尚未连接');
    const chat = chats.find(chat => chat.id === chatId);
    if (!chat) throw new Error('只能使用 wechat_chats 列出的已配置聊天');
    return speakerIdentity({ channel: 'wechat', accountId, speakerId: `wechat:${accountId}`, conversationId: chat.id, conversationName: chat.name, conversationType: chat.id.endsWith('@chatroom') ? 'group' : 'private' });
  }
  const chatsTool = defineTool({
    name: 'wechat_chats', description: 'List reachable WeChat contacts and groups to obtain their chatId.',
    parameters: { limit: { type: 'integer' }, offset: { type: 'integer' } }, output: wechatTextOutput,
    execute: async ({ limit = 20, offset = 0 }) => {
      if (stopped || !accountId) throw new Error('微信适配器尚未连接');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('limit 要填 1 到 100 的整数，offset 要填 0 或更大的整数；默认数量请省略 limit。');
      const next = offset + limit;
      const hasMore = next < chats.length;
      return JSON.stringify({ accountId, chats: chats.slice(offset, next).map(chat => ({ chatId: chat.id, name: chat.name, type: chat.id.endsWith('@chatroom') ? 'group' : 'private' })), hasMore, ...(hasMore ? { note: `还有聊天没列出来，接着找时把 offset 填成 ${next}。` } : {}) });
    },
  });
  async function sendTo(chatId: string, input: unknown, context: ToolRunContext): Promise<string> {
    const agent = context.agent;
    if (!agent) throw new Error('微信发送需要来源会话');
    admit(deps.inWorld, agent);
    context.signal.throwIfAborted();
    target(chatId);
    const messages = replyMessages(input);
    for (const message of messages) if ('stickerId' in message && deps.hasSticker && !await deps.hasSticker(message.stickerId)) throw new Error(`表情库里没有 ${message.stickerId}，先用 sticker_search 查到准确的 id`);
    const identity = target(chatId);
    admit(deps.inWorld, agent);
    context.signal.throwIfAborted();
    const message = channelOutgoingMessage({
      worldId: deps.worldId,
      identity,
      messages,
      delivery: { status: 'pending', confirmed: 0, total: messages.length },
      note: `（已排队发往${chatLabel('wechat', identity.conversationType, identity.conversationName ?? chatId)}，共 ${messages.length} 条。发送确认前不要重发。）`,
    });
    const id = conversationRecordId(deps.worldId, agent.id, message.id);
    transaction(() => db.prepare("INSERT INTO jobs(id,sessionId,messageId,status,body) VALUES (?,?,?,'staged',?)").run(id, agent.id, message.id, JSON.stringify({ id, accountId: identity.accountId, chatId, messages } satisfies Job)));
    context.deferContext(message);
    const last = messages.at(-1)!;
    const preview = last.type === 'text' ? last.text : last.type === 'image' ? '【图片】' : '【表情】';
    // A private chat she is not already answering here went out of her own accord: her contact records it.
    if (identity.conversationType === 'private' && !replyingToWechat(agent.session, chatId)) deps.queuedMessage?.(id, chatId, preview);
    const note = deps.isOffline?.() ? '微信离线，已保存到发送队列，等待重连后发送' : '已排队，由适配器发送';
    return JSON.stringify({ id, status: 'queued', total: messages.length, note: note + '。没发出或结果不明时会另行通知，先别重发。' });
  }
  return {
    tools: [chatsTool, wechatSendTool(sendTo)],
    target,
    cfcAvailable(chatId: string) {
      return !stopped && Boolean(accountId) && !deps.isOffline?.() && !chatId.endsWith('@chatroom') && chats.some(chat => chat.id === chatId);
    },
    cfcSend(id: string, chatId: string, sessionId: string, text: string, signal: AbortSignal): 'failed' | 'unknown' | 'cancelled' {
      if (signal.aborted) return 'cancelled';
      if (stopped || !accountId || deps.isOffline?.() || chatId.endsWith('@chatroom') || !chats.some(chat => chat.id === chatId)
        || !/^[a-f0-9]{64}$/.test(id) || !text.trim() || text.includes('\0') || Buffer.byteLength(text) >= 4095) return 'failed';
      const body = JSON.stringify({ id, accountId, chatId, messages: [{ type: 'text', text }] } satisfies Job);
      const tag = 'cfc:' + id;
      transaction(() => {
        const old = rowOf(id);
        if (old) {
          if (old.body !== body || old.messageId !== tag || old.sessionId !== sessionId) throw new Error('Conflicting CfC queue binding');
          return;
        }
        db.prepare("INSERT INTO jobs(id,sessionId,messageId,status,body) VALUES (?,?,?,'queued',?)").run(id, sessionId, tag, body);
      });
      return 'unknown'; // only the authenticated adapter can confirm this queue ID.
    },
    cfcProof(id: string, targetId: string) {
      if (stopped) return;
      const row = rowOf(id);
      if (!row || row.messageId !== 'cfc:' + id || (JSON.parse(row.body) as Job).chatId !== targetId) return;
      if (row.status === 'sent' && row.confirmed === 1) return 'sent' as const;
      if (row.status === 'failed' && row.confirmed === 0) return 'failed' as const;
    },
    /** Bound account, chats the adapter reported, and jobs waiting to go out or needing a human check. */
    status() {
      const count = (...states: string[]) => (db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status IN (${states.map(() => '?').join(',')})`).get(...states) as { n: number }).n;
      return { accountId: accountId ?? null, chats: chats.length, privateChats: chats.filter(chat => !chat.id.endsWith('@chatroom')).map(({ id, name }) => ({ id, name })), pending: count('staged', 'queued', 'claimed'), uncertain: count('uncertain') };
    },
    async poll(value: unknown): Promise<Job | undefined> {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的适配器绑定');
      const input = value as { accountId?: unknown; chats?: unknown; adapterId?: unknown };
      if (input.adapterId !== undefined && !adapterIdentity(input.adapterId)) throw new Error('无效的适配器实例 ID');
      speakerIdentity({ channel: 'wechat', accountId: input.accountId, speakerId: `wechat:${input.accountId}`, conversationId: 'binding' });
      if (!Array.isArray(input.chats) || !input.chats.length || input.chats.length > 1000) throw new Error('无效的目标列表');
      const targets = input.chats.map((value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的聊天');
        const chat = value as Target;
        speakerIdentity({ channel: 'wechat', accountId: input.accountId, speakerId: `wechat:${input.accountId}`, conversationId: chat.id, conversationName: chat.name });
        if (typeof chat.name !== 'string' || !chat.name.trim()) throw new Error('聊天缺少名称');
        return { id: chat.id, name: chat.name };
      });
      if (new Set(targets.map(chat => chat.id)).size !== targets.length) throw new Error('聊天 ID 不能重复');
      transaction(() => {
        const previous = db.prepare('SELECT accountId FROM binding LIMIT 1').get()?.accountId;
        if (previous && previous !== input.accountId) throw new Error('微信发送队列已绑定其他账号，拒绝切换');
        db.prepare('INSERT OR IGNORE INTO binding VALUES (?)').run(input.accountId as string);
      });
      accountId = input.accountId as string; chats = targets;
      // Old adapters can still report presence and finish legacy receipts while their executable is being upgraded.
      if (!adapterIdentity(input.adapterId)) return;
      await recover();
      return claim(input.adapterId, input.accountId as string, targets);
    },
    async receipt(receipt: WechatReceipt, adapterId?: unknown) {
      if (adapterId !== undefined && !adapterIdentity(adapterId)) throw new Error('无效的适配器实例 ID');
      const row = rowOf(receipt.id);
      if (!row && !deps.receipt) throw new Error('回执存储不可用');
      if (row) {
        if (row.adapterId !== null && row.adapterId !== adapterId) throw new Error('微信任务归属其他适配器');
        const job: Job = JSON.parse(row.body);
        if (!['claimed', 'sent', 'uncertain', 'failed'].includes(row.status) || receipt.confirmed < row.confirmed || receipt.confirmed > job.messages.length || (receipt.status === 'sent') !== (receipt.confirmed === job.messages.length) || (receipt.status === 'failed' && receipt.confirmed !== 0) || (row.status === 'sent' && receipt.status !== 'sent')) throw new Error('无效或过时的微信回执');
      }
      const privateJob = row?.messageId.startsWith('cfc:');
      if (!privateJob) await deps.receipt?.(receipt);
      if (!row) return;
      transaction(() => db.prepare('UPDATE jobs SET status=?,confirmed=?,error=NULL WHERE id=?').run(receipt.status, receipt.confirmed, receipt.id));
      if (privateJob) deps.cfcReceipt?.(receipt, (JSON.parse(row.body) as Job).chatId);
      if (row.status !== receipt.status && receipt.status !== 'sent') tell(receipt.id, receipt.status === 'failed' ? { status: 'failed' } : { status: 'uncertain', confirmed: receipt.confirmed });
    },
    async stop() { if (stopped) return; stopped = true; dispose(); await settle(); db.close(); },
  };
}
