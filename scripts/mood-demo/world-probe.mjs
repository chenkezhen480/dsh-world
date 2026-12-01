// Loaded only by the temporary DSH web profile used for the world integration check.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createUserMessage, createSystemMessage } from '@deepseek-ai/dsh-llm';
import { experience, newState } from './experience.mjs';
import { officialModel } from './model.mjs';
import { readPersona, renderPersona } from '../dsh-world/lib/persona.js';
import { renderSelf } from '../dsh-world/lib/self.js';

export const inject = ['agents', 'sessionController', 'workspaceRegistry', 'sessions', 'webServer', 'appReady'];
const content = m => m.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');

export function apply(ctx) {
  const root = process.env.DSH_HOME, world = join(root, 'worlds/default'), room = join(world, 'room');
  const arm = process.env.WORLD_TEST_ARM, ending = process.env.WORLD_TEST_ENDING;
  assert.ok(['baseline', 'experience'].includes(arm) && ['arrived', 'cancelled', 'return-to-topic', 'quiet'].includes(ending));
  const complete = officialModel('deepseek-flash', process.env.DEEPSEEK_API_KEY);
  const identity = readPersona(join(world, 'persona.md'));
  const self = renderSelf(join(room, '我是谁.md'));
  const host = { name: identity.名字, persona: renderPersona(identity), self };
  assert.ok(host.name);
  assert.ok(self);
  const stateFile = join(world, 'experience-test.json');
  const report = { arm, ending, turns: [], worldRequests: [] };
  const active = new Map();
  const noteForSession = new WeakMap();
  let stateWrite = Promise.resolve();
  const save = () => writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2));
  ctx.on('session/event', (session, e) => {
    if (process.env.WORLD_TEST_FIRST_REPLY !== '1' || e.type !== 'assistant/message') return;
    const run = active.get(session.id), message = e.data.message;
    if (!run || run.firstPublic || !content(message).trim()) return;
    run.firstPublic = content(message);
    if (message.content.some(b => b.type === 'tool-call')) {
      run.stoppedAfterReply = true;
      ctx.agents.get(session.id)?.cancel({ kind: 'user' });
    }
  });
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next(), run = active.get(payload.agent.id);
    if (arm !== 'experience' || decision.kind !== 'enter' || payload.step !== 1) return decision;
    const session = payload.agent.session;
    const previousNote = noteForSession.get(session);
    noteForSession.delete(session);
    const retirePrevious = () => {
      if (!previousNote) return decision;
      noteForSession.set(session, null);
      return { ...decision, startsRequestSeries: true };
    };
    let message = run && decision.messages.find(m => m.source?.kind === 'user' && m.source.rpcId === run.id);
    if (!message && !run && decision.messages.some(m => m.source?.kind === 'dsh-world-life') &&
        !decision.messages.some(m => m.source?.kind === 'user')) {
      const life = JSON.parse(readFileSync(join(world, 'life.json'), 'utf8'));
      if (life.homeSessionId === session.id && life.delivering?.job?.alarm?.source === 'fallback') {
        message = decision.messages.find(m => m.source?.kind === 'dsh-world-life' && m.id === life.delivering.messageId);
      }
    }
    if (!message) return retirePrevious();
    const history = payload.agent.session.surface.nodes.flatMap(seq => {
      const e = payload.agent.session.eventAt(seq);
      if (e?.type === 'user/message' && e.data.source.kind === 'user') return [{ role: 'user', content: content(e.data) }];
      if (e?.type === 'assistant/message' && content(e.data.message)) return [{ role: 'assistant', content: content(e.data.message) }];
      return [];
    });
    const update = stateWrite.then(async () => {
      payload.signal.throwIfAborted();
      const before = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : newState();
      const minute = Date.now() / 60000;
      if (!run && !before.concerns?.some(item => item.revisitAt != null && item.revisitAt <= minute)) return null;
      const row = await experience(complete, before, history, { host, minute, kind: run ? 'chat' : 'wake', text: content(message) });
      payload.signal.throwIfAborted();
      writeFileSync(stateFile + '.tmp', JSON.stringify(row.state));
      renameSync(stateFile + '.tmp', stateFile);
      return { before, row };
    });
    stateWrite = update.catch(() => {});
    const result = await update;
    if (!result) return retirePrevious();
    const { before, row } = result;
    const body = row.context || (['direct', 'standalone'].includes(row.kind) ? '眼前是一个独立话题，我只想接住这一句。' : '');
    const note = body ? '【房间私记 · ' + host.name + ' 自述】\n' + body + '\n【私记结束】' : '';
    if (run) run.record = { before, after: row.state, kind: row.kind, note, visible: row.visible ?? [], calls: row.calls };
    const messageForTurn = note && createUserMessage({ content: [{ type: 'text', text: note }],
      source: { kind: 'dsh-world-mood', form: 'snapshot', worldId: 'default' } });
    noteForSession.set(session, messageForTurn?.id ?? null);
    const hasEarlierNote = payload.agent.session.surface.nodes.some(seq => {
      const e = payload.agent.session.eventAt(seq);
      return e?.type === 'user/message' && e.data.source.kind === 'dsh-world-mood';
    });
    return { ...decision, ...(hasEarlierNote ? { startsRequestSeries: true } : {}), messages: decision.messages.flatMap(m =>
      m === message && messageForTurn ? [messageForTurn, m] : [m]) };
  });
  ctx.on('agent/request', (payload, next) => {
    if (arm === 'experience' && noteForSession.has(payload.agent.session) && payload.step === 1) {
      const { session } = payload.agent;
      for (const seq of [...session.surface.nodes]) {
        const e = session.eventAt(seq);
        if (e?.type === 'user/message' && e.data.source.kind === 'dsh-world-mood' && e.data.id !== noteForSession.get(session)) {
          session.append('system/message', { turn: payload.turn, step: payload.step, message: createSystemMessage('') },
            { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] });
        }
      }
    }
    return next();
  });
  ctx.on('llm/stream', async function* (request, next) {
    const run = active.get(request.sessionId);
    if (run && request.messages.some(m => m.source?.kind === 'user' && m.source.rpcId === run.id)) {
      const prompt = request.messages.filter(m => m.role === 'system').map(content).join('\n');
      const schemas = JSON.stringify(request.tools ?? []);
      report.worldRequests.push({ id: run.id, provider: request.provider, model: request.model,
        worldPrompt: prompt.includes('我的世界'), persona: prompt.includes(host.persona), self: prompt.includes(self),
        systemDigest: createHash('sha256').update(prompt).digest('hex'),
        sources: [...new Set(request.messages.map(m => m.source?.kind).filter(Boolean))],
        moodBlocks: request.messages.filter(m => m.source?.kind === 'dsh-world-mood').length,
        hasNumericTool: schemas.includes('set_mood') || prompt.includes('set_mood'),
        latestNotePresent: !!run.record?.note && request.messages.some(m => content(m) === run.record.note),
        noteBeforeUser: !!run.record?.note && request.messages.findIndex(m => content(m) === run.record.note) <
          request.messages.findIndex(m => m.source?.kind === 'user' && m.source.rpcId === run.id) });
    }
    yield* next();
  });

  async function run() {
    const snapshot = async () => {
      const res = await fetch(new URL('/dsh-world/worlds/default/console/snapshot', ctx.webServer.getOrigin()));
      if (!res.ok) throw new Error('world console HTTP ' + res.status);
      return res.json();
    };
    let status;
    for (let i = 0; i < 80; i++) {
      status = await snapshot();
      if (status.running && status.life?.homeSessionId) break;
      await delay(250);
    }
    assert.ok(status.running, 'world is stopped');
    report.console = { worldId: status.worldId, running: status.running, name: status.name, life: !!status.life };
    const workspace = await ctx.workspaceRegistry.create(room, '心情实测');
    const open = async () => (await ctx.sessionController.create({ workspaceId: workspace.id, agentPreset: 'standard' })).sessionId;
    let sessionId = await open();
    const overlapping = ['return-to-topic', 'quiet'].includes(ending);
    const script = overlapping ? [
      '我明早有场面试，最怕一开口就卡住。等回来再和你聊。',
      '我家的猫从门缝跑出去了，还没找着，我现在正下楼找。',
      '顺便问一句，一刻钟是多少分钟？',
      '猫找到了，在楼下车棚里。已经抱回家，门也关好了。',
      ending === 'quiet' ? '早呀，楼下的早餐铺今天开门好早。' : '出来了，第一道题居然就是我准备过的，开口也比想象中顺。',
      ...(ending === 'quiet' ? ['刚买了杯热豆浆，捧着正好暖手。', '一打鸡蛋是几个？'] : []),
    ] : process.env.WORLD_TEST_REPLAY === 'free' ? [
      '接下来你有半小时自己支配。你最想怎么过？先告诉我你的决定。',
    ] : process.env.WORLD_TEST_REPLAY === '1' ? [
      '下周五晚上，我想再跟你一起听歌。你愿意提前把那段时间留给我吗？',
      '顺便问一句，一刻钟是多少分钟？',
    ] : [
      '前两次我都说一起听你挑的歌，最后都没来。这次我把周五八点空出来，一起听，好吗？',
      '顺便问一下，750 毫升是几升？',
      ending === 'arrived' ? '周五八点了，我来了。耳机戴好了，歌单从第一首开始？' : '周五八点了，我又来不了了。今天还是我没把时间留出来。',
      '今天楼下的咖啡馆开得比平时晚。早呀。',
    ];
    for (const [index, text] of script.entries()) {
      if (index === (overlapping ? 4 : 2)) sessionId = await open();
      const { agent } = await ctx.sessionController.resolveAgent(sessionId);
      assert.ok(agent);
      const id = randomUUID(), row = { id, sessionId, text }, start = agent.session.seq;
      active.set(sessionId, row);
      const accepted = await ctx.sessionController.prompt({ requestId: id, sessionId, mode: 'queue', content: [{ type: 'text', text }] }, AbortSignal.timeout(90000));
      assert.ok(accepted.accepted);
      await agent.whenIdle();
      await ctx.sessions.flush(agent.session);
      const events = agent.session.snapshotEvents(start, agent.session.seq);
      const replies = events.filter(e => e.type === 'assistant/message');
      const reply = replies.map(e => content(e.data.message)).filter(Boolean).join('\n');
      const turnEnd = events.findLast(e => e.type === 'turn/end')?.data.reason.kind;
      report.turns.push({ id, sessionId, text, reply, turnEnd, stoppedAfterReply: !!row.stoppedAfterReply, firstPublic: row.firstPublic,
        admitted: events.some(e => e.type === 'user/message' && e.data.source.rpcId === id),
        models: replies.map(e => e.data.message.source.model), toolCalls: replies.flatMap(e => e.data.message.content.filter(b => b.type === 'tool-call').map(b => b.name)),
        elapsedEvents: events.length, experience: row.record, numericFile: existsSync(join(room, 'mood.md')) ? readFileSync(join(room, 'mood.md'), 'utf8') : null });
      save();
      const requests = report.worldRequests.filter(r => r.id === id);
      const failure = events.findLast(e => e.type === 'turn/end')?.data.reason.error?.message;
      assert.ok(reply && (turnEnd === 'completed' || (row.stoppedAfterReply && turnEnd === 'aborted')), 'host turn incomplete: ' + (failure ?? turnEnd));
      assert.ok(requests.some(r => r.worldPrompt && r.persona && r.self), 'official world prompt missing');
      if (arm === 'experience') {
        assert.ok(row.record, 'appraisal hook did not see the real user message');
        assert.ok(!requests.some(r => r.hasNumericTool), 'old mood mechanism still visible');
        assert.ok(requests.every(r => r.moodBlocks <= 1), 'stale appraisal still visible');
        if (row.record.note) assert.ok(requests.every(r => r.latestNotePresent && r.noteBeforeUser), 'private state did not reach provider before the user message');
      }
      active.delete(sessionId);
    }
    report.finished = true; save();
  }
  ctx.appReady.onReady(() => { run().catch(error => { report.error = error.stack; save(); }); });
}
