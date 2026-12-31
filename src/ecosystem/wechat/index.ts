import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { jsonObject, knownHost, readBody, sendJson, type JsonResult } from 'dsh-world-core/internal/http';
import { speakerIdentity, type SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { writePrivateFile } from 'dsh-world-core/internal/life/lifeStore';
import { errorText } from 'dsh-world-core/internal/faults';
import { createWechatHome, WechatHomeBusy } from './home.ts';
import type { PreparedReply, WechatReceipt } from './archive.ts';
import { channelContext, channelMedia, channelReference, type ChannelContextMessage, type ChannelReference } from '../shared/context.ts';
import { admitContextImages } from './images.ts';
import { dirname, join } from 'node:path';
import { createWechatSending } from './sending.ts';
import { createWechatReading } from './reading.ts';
import { createStickerLibrary } from './stickerLibrary.ts';
import { createStickerTools } from './stickerTools.ts';
import { createWechatPresence } from './presence.ts';
import type { ElsewhereSource } from 'dsh-world-core/internal/elsewhere';
import { reassembleOnChange, type InWorld } from 'dsh-world-core/internal/worldScope';
import { insideDir } from 'dsh-world-core/internal/worldScope';
import { createChannelOnlyVoicePipeline, formatVoiceTranscript, isVoicePlaceholder, voiceFormatFromMime, voiceFormatFromPath, type VoiceInput, type VoiceTranscriber } from 'dsh-world-core/internal/voice';
import { offerToolGroup, type ToolCatalog } from 'dsh-world-core/internal/toolCatalog';

import { worldPath } from 'dsh-world-core/internal/worldRoutes';

interface PendingInbound { chatId: string; messageId: string; error?: string; retrying?: true }
interface PendingInboundReport { items: PendingInbound[]; total: number }
const PENDING_INBOUND_LIMIT = 8;
const REQUEST_BODY_BYTES = 64 * 1024;
// Each report row can carry two IDs and an error with JSON-escaped characters.
const INBOUND_REPORT_BYTES = PENDING_INBOUND_LIMIT * 5 * 1024;

function fitsOutboxWithReport(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { pendingInbound, ...binding } = value as Record<string, unknown>;
  return pendingInbound !== undefined && Buffer.byteLength(JSON.stringify(pendingInbound)) <= INBOUND_REPORT_BYTES
    && Buffer.byteLength(JSON.stringify({ outbox: binding })) <= REQUEST_BODY_BYTES;
}

function readPendingInbound(value: unknown): PendingInboundReport {
  const binding = value as { chats?: unknown; pendingInbound?: { items?: unknown; total?: unknown } | null } | null;
  if (binding?.pendingInbound === undefined) return { items: [], total: 0 };
  const report = binding.pendingInbound;
  if (!Array.isArray(binding.chats) || !Array.isArray(report?.items) || typeof report.total !== 'number' || !Number.isSafeInteger(report.total)
    || report.total < 0 || report.total > binding.chats.length || report.items.length !== Math.min(report.total, PENDING_INBOUND_LIMIT)) throw new Error('微信入站待核对列表无效');
  const chats = new Set(binding.chats.map(chat => chat?.id));
  const items = report.items.map((row: Partial<PendingInbound> | null): PendingInbound => {
    if (!row || typeof row.chatId !== 'string' || !chats.has(row.chatId)
      || typeof row.messageId !== 'string' || !row.messageId || row.messageId.length > 256 || /[\u0000-\u001f\u007f]/.test(row.messageId)
      || (row.retrying !== undefined && row.retrying !== true)
      || (row.error !== undefined && (typeof row.error !== 'string' || !row.error.trim() || [...row.error].length > 300))) throw new Error('微信入站待核对项无效');
    return { chatId: row.chatId, messageId: row.messageId, ...(row.error === undefined ? {} : { error: row.error }), ...(row.retrying ? { retrying: true as const } : {}) };
  });
  if (new Set(items.map(row => row.chatId)).size !== items.length) throw new Error('微信入站待核对聊天重复');
  return { items, total: report.total };
}

export function createWechatModule(deps: { ctx: Context; toolCatalog?: ToolCatalog; home(identity: SpeakerIdentity): Promise<Agent>; midTurn?(agent: Agent): boolean; file: string; worldId?: string; timeZone?: string; inWorld?: InWorld; incomingDir?: string; origin(): string; allowedHosts: readonly string[]; partnerMessage?(identity: SpeakerIdentity, text: string, sentAt?: string): void; queuedMessage?: Parameters<typeof createWechatSending>[0]['queuedMessage']; settings?(): { contextMessages: number; bufferSeconds: number }; record?(reply: PreparedReply): Promise<string>; receipt?(receipt: WechatReceipt): Promise<void>; voice?: VoiceTranscriber }) {
  const voicePipeline = deps.voice ?? createChannelOnlyVoicePipeline();
  const worldId = deps.worldId ?? 'default';
  const path = worldPath(worldId) + '/wechat/ask';
  const token = randomBytes(32).toString('hex');
  const stickerDir = join(dirname(deps.file), 'stickers');
  const stickers = createStickerLibrary(stickerDir);
  /** Only the adapter knows whether the WeChat account is logged in. */
  let accountState: 'online' | 'offline' | undefined;
  const sending = createWechatSending({ ...deps, file: join(dirname(deps.file), 'wechat-outbox.sqlite'), worldId, hasSticker: id => stickers.has(id), isOffline: () => accountState === 'offline' });
  async function images(identity: SpeakerIdentity, context: ChannelContextMessage[], reference?: ChannelReference) {
    if (!reference?.image && !context.some(message => message.image || message.reference?.image)) return [];
    if (!deps.incomingDir) throw new Error('Group image directory is unavailable');
    return admitContextImages(deps.ctx, deps.incomingDir, identity, context, reference, deps.timeZone);
  }
  const reading = createWechatReading({ worldId, timeZone: deps.timeZone, target: sending.target, images });
  const stickerTools = createStickerTools({ library: stickers, stagingDir: join(stickerDir, 'incoming'), target: sending.target, ask: reading.ask });
  const presence = createWechatPresence();
  const attached = new Map<Agent, () => void>();
  const requests = new Set<Promise<JsonResult>>();
  let closing: Promise<void> | undefined;
  let stopped = false;
  let lastContactAt: string | undefined;
  /** View of the adapter's durable holds, replaced only by a successful poll. */
  let pendingInbound: PendingInboundReport = { items: [], total: 0 };
  const settings = () => deps.settings?.() ?? { contextMessages: 5, bufferSeconds: 3 };
  const { inWorld } = deps;
  const inside = (agent: Agent) => !inWorld || inWorld(agent.session);
  function detach(agent: Agent): boolean {
    const dispose = attached.get(agent);
    if (!dispose) return false;
    attached.delete(agent);
    dispose();
    return true;
  }
  /** Gives the agent the WeChat tools while it is in her world and takes them away once it leaves; true when that changed them. */
  function attach(agent: Agent): boolean {
    if (stopped) return false;
    if (!inside(agent)) return detach(agent);
    if (attached.has(agent)) return false;
    const tools = [...sending.tools, reading.tool, reading.imageTool, ...stickerTools];
    attached.set(agent, offerToolGroup(deps.toolCatalog, agent, 'wechat', tools, () => !stopped && inside(agent), () => detach(agent)));
    return true;
  }
  // Following her world, every session is reconciled as it is created, receives a message and assembles its prompt;
  // without one, only the homes the module itself opens get the tools.
  const disposers = [
    deps.ctx.on('agent/disposed', ({ agent }) => { attached.delete(agent); }),
    ...inWorld ? [
      deps.ctx.on('agent/created', ({ agent }) => { attach(agent); return undefined; }),
      deps.ctx.on('agent/inbox/inserted', ({ agent }) => { attach(agent); }),
      reassembleOnChange(deps.ctx, attach),
    ] : [],
  ];
  const home = createWechatHome({ ...deps, openTools: agent => Boolean(deps.toolCatalog && !deps.toolCatalog.isOpen(agent.session, 'wechat')), worldId, inboxFile: join(dirname(deps.file), 'wechat-inbox.sqlite'), home: async identity => { const agent = await deps.home(identity); attach(agent); return agent; }, images });
  async function handle(req: IncomingMessage): Promise<JsonResult> {
    const given = req.headers['x-dsh-world-token'];
    if (!knownHost(req.headers.host, deps.allowedHosts) || req.headers['sec-fetch-site'] === 'cross-site' || typeof given !== 'string') return { status: 403, body: { error: 'forbidden' } };
    const bytes = Buffer.from(given), expected = Buffer.from(token);
    if (bytes.length !== expected.length || !timingSafeEqual(bytes, expected)) return { status: 403, body: { error: 'forbidden' } };
    if (stopped) return { status: 503, body: { error: 'wechat unavailable' } };
    lastContactAt = new Date().toISOString();
    if (req.method !== 'POST') return { status: 405, body: { error: 'method not allowed' }, headers: { allow: 'POST' } };
    const raw = await readBody(req, REQUEST_BODY_BYTES + INBOUND_REPORT_BYTES);
    const tooLarge = { status: 400, body: { error: 'request body too large' } };
    if (raw === undefined) return tooLarge;
    const body = jsonObject(raw);
    const extended = Buffer.byteLength(raw) > REQUEST_BODY_BYTES;
    if (extended && (!body || !('outbox' in body) || Object.keys(body).length !== 1)) return tooLarge;
    if (body && 'status' in body) {
      const reported = (body.status as { wechat?: unknown } | null)?.wechat;
      if (reported !== 'online' && reported !== 'offline') return { status: 400, body: { error: 'bad status' } };
      accountState = reported; if (reported === 'offline') presence.clear(); return { status: 200, body: { accepted: true } };
    }
    if (body && 'outbox' in body) {
      try {
        if (extended && !fitsOutboxWithReport(body.outbox)) return tooLarge;
        const pending = readPendingInbound(body.outbox);
        const job = await sending.poll(body.outbox); presence.accept(body.outbox); const read = reading.poll();
        pendingInbound = pending; accountState = 'online';
        return { status: 200, body: { accepted: true, inboundReceipts: true, settings: settings(), ...(job ? { job } : {}), ...(read ? { read } : {}) } };
      }
      catch (error) { presence.clear(); deps.ctx.logger.warn('dsh-world WeChat outbox failed:', error); return { status: 400, body: { error: 'invalid WeChat outbox binding or pending job; check adapter configuration' } }; }
    }
    if (body && 'readResult' in body) {
      try { const readAccepted = reading.accept(body.readResult); return { status: 200, body: { accepted: true, readAccepted } }; }
      catch (error) { deps.ctx.logger.warn('dsh-world WeChat read failed:', error); return { status: 400, body: { error: 'invalid WeChat history result' } }; }
    }
    if (body && 'receipt' in body) {
      const receipt = body.receipt as (Partial<WechatReceipt> & { adapterId?: unknown }) | null;
      if (!receipt || typeof receipt !== 'object' || typeof receipt.id !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.id)
        || !Number.isSafeInteger(receipt.confirmed) || receipt.confirmed! < 0 || receipt.confirmed! > 16
        || !['sent', 'uncertain', 'failed'].includes(receipt.status ?? '')) return { status: 400, body: { error: 'bad receipt' } };
      try {
        const { adapterId, id, confirmed, status } = receipt;
        await sending.receipt({ id, confirmed, status } as WechatReceipt, adapterId);
        return { status: 200, body: { accepted: true } };
      }
      catch (error) { deps.ctx.logger.warn('dsh-world WeChat receipt failed:', error); return { status: 503, body: { error: 'receipt not recorded; retry receipt only' } }; }
    }
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    const deliveryId = body?.deliveryId;
    if (deliveryId !== undefined && (typeof deliveryId !== 'string' || !/^[a-f0-9]{32}$/.test(deliveryId))) return { status: 400, body: { error: 'bad delivery id' } };
    let identity: SpeakerIdentity; let context: ChannelContextMessage[]; let media: ChannelContextMessage[]; let reference: ChannelReference | undefined;
    try { identity = speakerIdentity(body?.identity); context = channelContext(body?.context, identity, settings().contextMessages); media = channelMedia(body?.media, identity); reference = channelReference(body?.reference, identity); } catch { return { status: 400, body: { error: 'bad identity or context' } }; }
    let inboundVoice: Partial<VoiceInput> | undefined;
    if (body?.voice !== undefined) {
      const rawVoice = body.voice as Record<string, unknown> | null;
      if (!rawVoice || typeof rawVoice !== 'object' || Array.isArray(rawVoice)) return { status: 400, body: { error: 'bad voice' } };
      let audioPath: string | undefined;
      if (rawVoice.audioPath !== undefined) {
        if (typeof rawVoice.audioPath !== 'string' || !rawVoice.audioPath.trim() || !deps.incomingDir) return { status: 400, body: { error: 'bad voice path' } };
        try {
          const root = realpathSync(deps.incomingDir);
          const candidate = realpathSync(isAbsolute(rawVoice.audioPath) ? resolve(rawVoice.audioPath) : resolve(root, rawVoice.audioPath));
          if (!insideDir(root, candidate) || !statSync(candidate).isFile()) return { status: 400, body: { error: 'bad voice path' } };
          audioPath = candidate;
        } catch { return { status: 400, body: { error: 'bad voice path' } }; }
      }
      const durationSeconds = typeof rawVoice.durationSeconds === 'number' && Number.isFinite(rawVoice.durationSeconds) && rawVoice.durationSeconds >= 0 && rawVoice.durationSeconds <= 600 ? rawVoice.durationSeconds : undefined;
      const messageId = typeof rawVoice.messageId === 'string' && rawVoice.messageId.trim() ? rawVoice.messageId.trim().slice(0, 128) : undefined;
      const mimeType = typeof rawVoice.mimeType === 'string' && rawVoice.mimeType.trim() ? rawVoice.mimeType.trim().slice(0, 80) : undefined;
      const format = mimeType ? voiceFormatFromMime(mimeType) : voiceFormatFromPath(audioPath);
      inboundVoice = {
        ...(audioPath ? { audioPath } : {}),
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...(messageId ? { messageId } : {}),
        ...(mimeType ? { mimeType } : {}),
        format: format === 'unknown' ? voiceFormatFromPath(audioPath) : format,
      };
    }
    let resolvedText = text;
    if (inboundVoice && (!text || isVoicePlaceholder(text))) {
      const result = await voicePipeline.transcribe({
        source: 'channel',
        channel: 'wechat',
        identity,
        ...inboundVoice,
      });
      if (result.status === 'ok' || inboundVoice.audioPath) {
        resolvedText = formatVoiceTranscript(result, { ...(inboundVoice.durationSeconds !== undefined ? { durationSeconds: inboundVoice.durationSeconds } : {}) });
      }
    }
    if ((!resolvedText && !media.length && !reference) || [...resolvedText].length > 2000) return { status: 400, body: { error: 'bad request' } };
    if (identity.channel !== 'wechat') return { status: 400, body: { error: 'bad channel' } };
    if ((identity.conversationType === 'group') !== identity.conversationId.endsWith('@chatroom')) return { status: 400, body: { error: 'bad conversation type' } };
    try {
      // When the adapter says when it was sent: an older one leaves it out, and the message is then taken as just sent.
      const sentAt = typeof body?.sentAt === 'string' && Number.isFinite(Date.parse(body.sentAt)) ? body.sentAt : undefined;
      const answer = await home.ask(resolvedText, identity, context, media, reference, sentAt, deliveryId);
      return { status: 200, body: { accepted: true, ...answer } };
    } catch (error) {
      if (error instanceof WechatHomeBusy) return { status: 409, body: { error: 'home busy; message not taken in, ask again later' } };
      const reason = [...errorText(error).replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, 160).join('');
      deps.ctx.logger.warn('dsh-world WeChat request failed:', error);
      return { status: 503, body: { error: 'home request failed; delivery must be checked before retrying', ...(reason ? { reason } : {}) } };
    }
  }
  return {
    groupSpokeSince: (now: Date, since: number) => !stopped && accountState === 'online' && presence.spokeSince(now, since),
    elsewhere: { look: session => deps.toolCatalog && !deps.toolCatalog.isOpen(session, 'wechat') ? '先用 open_tool_group 打开 wechat，再用 wechat_history 看微信群' : '微信群用 wechat_history 看', news: now => !stopped && accountState === 'online' ? presence.unread(now) : [] } satisfies ElsewhereSource,
    status() { return { ...sending.status(), lastContactAt: lastContactAt ?? null, account: accountState ?? null, pendingInbound, ...settings() }; },
    start() {
      writePrivateFile(deps.file, JSON.stringify({ origin: deps.origin(), token, path, pid: process.pid, protocol: 4, references: true, adapterClaims: true, inboundReceipts: true }, null, 2));
      if (inWorld) for (const agent of deps.ctx.agents.list()) attach(agent);
    },
    stop() {
      if (stopped) return closing;
      stopped = true; reading.stop();
      for (const dispose of disposers) dispose();
      for (const agent of attached.keys()) detach(agent);
      try { if (JSON.parse(readFileSync(deps.file, 'utf8')).token === token) rmSync(deps.file, { force: true }); } catch { /* already absent, or a newer module owns the file */ }
      return closing = Promise.allSettled([home.stop(), ...requests]).then(() => sending.stop());
    },
    route: { kind: 'exact' as const, path, auth: 'anonymous' as const, handler: async (req: IncomingMessage, res: ServerResponse) => {
      let result: JsonResult;
      const request = handle(req); requests.add(request);
      try { result = await request; } catch { result = { status: 500, body: { error: 'internal error' } }; }
      finally { requests.delete(request); }
      sendJson(res, result);
    } },
  };
}
export type WechatModule = ReturnType<typeof createWechatModule>;
