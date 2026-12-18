import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VACfCEngineV3TS, PureTSSemanticVAHead } from 'dsh-world-core/internal/cfc/engine';
import { resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';
import { prepareTurn, bindDelivery, settle } from 'dsh-world-core/internal/cfc/turn';
import { activeContext, renderMood } from 'dsh-world-core/internal/cfc/mood';

const weights = JSON.parse(readFileSync(resolveCfcWeightFile('engine'), 'utf8'));
const semantic = JSON.parse(readFileSync(resolveCfcWeightFile('head'), 'utf8'));
const head = new PureTSSemanticVAHead(semantic);
const ts = '2026-12-14T15:00:00+08:00';
const later = '2026-12-14T15:15:00+08:00';
const identity = { worldId: 'w', homeSessionId: 'home', conversationId: 'c', turnId: 't', revision: 1 };
const chat = { ...identity, kind: 'chat', userText: '我先去忙了' };
const initial = new VACfCEngineV3TS(weights);
initial.onEvent({ ts, type: 'self_emotional_hook' });
const follow = { ...identity, kind: 'followup', triggerId: 'tr', origin: { ...initial.probe(later), ts: later } };
const memory = new VACfCEngineV3TS(weights);
memory.onEvent({ ts, type: 'memory_fragment_spark', clue_id: 'A', clue_valence: -.6, clue_urgency: .81 });
const recall = { ...identity, kind: 'recall', triggerId: 'r1', clueId: 'A', origin: { ...memory.probe(later), ts: later } };
const receipt = { ...identity, status: 'sent', ts, messageId: 'm' };
const role = { reply: '你刚才那句「还好吗？」我记住啦。', innerVoice: '我有点舍不得。', expectsReply: false };
const vector = semantic.clue_tone_prototypes.caring_urgent;
const score = { head, dimension: semantic.mrl_dim, embed: async () => vector, reportEmbeddingFailure: assert.fail };
const engine = () => new VACfCEngineV3TS(weights);

test('普通私聊只编码用户原话与角色感受一次，引用问号不创建期待', async () => {
  const inputs = [];
  const p = await prepareTurn(chat, role, { ...score, embed: async s => { inputs.push(s); return vector; } });
  assert.deepEqual(inputs, [semantic.instruction + 'Prev: 我先去忙了\nCurr: 我有点舍不得。']);
  assert.equal(p.visible, role.reply);
  assert.deepEqual(p.pulse, head.predictVA(vector));
  const pending = bindDelivery(chat, p, 'm');
  for (const value of [role.innerVoice, role.reply, chat.userText]) assert.ok(!JSON.stringify(pending).includes(value));
  assert.deepEqual(settle(pending, receipt, 1).event, { ts, type: 'partner_reply', ...p.pulse });
});

test('没有问号也可以期待回复，只有已送达才能开启等待', async () => {
  const p = await prepareTurn(chat, { ...role, reply: '等你回来告诉我呀', expectsReply: true }, score);
  const pending = bindDelivery(chat, p, 'm');
  assert.equal(settle(pending, receipt, 1).event.type, 'self_emotional_hook');
  for (const status of ['failed', 'cancelled']) {
    assert.equal(settle(pending, { ...receipt, status }, 1).event.type, 'partner_reply');
  }
  assert.equal(settle(pending, { ...receipt, status: 'unknown' }, 1).kind, 'hold');
  const busy = { ...chat, intent: 'busy' };
  const result = await prepareTurn(busy, { ...role, expectsReply: true }, score);
  assert.equal(result.expectsReply, false);
  assert.equal(settle(bindDelivery(busy, result, 'm'), receipt, 1).event.type, 'partner_declared_busy');
});

test('拒绝畸形结构，错误不包含原始响应，不能把沉默当成发送', async () => {
  for (const raw of [role.reply, { ...role, innerVoice: '' }, { ...role, innerVoice: '嗯'.repeat(65) },
    { ...role, expectsReply: 'true' }, { ...role, extra: 'x' }, { ...role, reply: null, expectsReply: true }]) {
    await assert.rejects(prepareTurn(chat, raw, score), e => e instanceof TypeError && !e.message.includes(role.reply));
  }
  const result = await prepareTurn(chat, { ...role, reply: null }, score);
  assert.throws(() => bindDelivery(chat, result, 'm'));
  const p = bindDelivery(chat, result, null);
  assert.equal(settle(p, { ...receipt, messageId: null, status: 'sent' }, 1).kind, 'ignore');
  assert.equal(settle(p, { ...receipt, messageId: null, status: 'silent' }, 1).event.type, 'partner_reply');
});

test('主动沉默不编码、不写情绪、不核销线索', async () => {
  let calls = 0;
  const result = await prepareTurn(recall, { ...role, reply: null }, { ...score, embed: async () => { calls++; return vector; } });
  const pending = bindDelivery(recall, result, null);
  assert.equal(calls, 0);
  assert.deepEqual(settle(pending, { ...receipt, messageId: null, status: 'silent', triggerId: 'r1' }, 1), { kind: 'close' });
});

test('回执严格核对世界、家、对话、回合、版本、触发和消息，按原线索核销', async () => {
  const p = bindDelivery(recall, await prepareTurn(recall, role, score), 'm');
  const ack = { ...receipt, triggerId: 'r1' };
  for (const key of [...Object.keys(identity), 'messageId', 'triggerId']) {
    assert.equal(settle(p, { ...ack, [key]: 'wrong' }, 1).kind, 'ignore');
  }
  assert.equal(settle(p, ack, 2).kind, 'ignore');
  assert.equal(settle(undefined, ack, 1).kind, 'ignore');
  assert.deepEqual(settle(p, { ...ack, status: 'failed' }, 1), { kind: 'close' });
  const event = settle(p, ack, 1).event;
  assert.equal(event.clue_id, 'A');
  const e = engine();
  e.onEvent({ ts, type: 'memory_fragment_spark', clue_id: 'A', clue_valence: -.6, clue_urgency: .81 });
  const snapshot = e.probe(later);
  assert.equal(snapshot.action, 'recall');
  const context = { now: Date.parse(later), moment: { kind: 'recall', clueId: 'A', excerpt: '那天的约定' } };
  assert.match(renderMood(snapshot, context), /那天的约定/);
  assert.throws(() => renderMood(snapshot, { ...context, moment: { ...context.moment, clueId: 'B' } }));
  e.onEvent({ ...event, ts: later });
  const afterHandoff = e.probe(later);
  assert.equal(afterHandoff.action, 'none');
  assert.equal(afterHandoff.clue_id, null);
});

test('主动表达没有伪造新用户消息，追问成功后允许明确结束等待', async () => {
  let input;
  const result = await prepareTurn(follow, role, { ...score, embed: async text => { input = text; return vector; } });
  assert.equal(input, semantic.instruction + 'Prev: ' + activeContext(follow.origin) + '\nCurr: ' + role.innerVoice);
  assert.ok(!input.includes('(none)'));
  await assert.rejects(prepareTurn({ ...recall, clueId: 'B' }, role, score));
  const event = settle(bindDelivery(follow, result, 'm'), { ...receipt, ts: later, triggerId: 'tr' }, 1).event;
  assert.equal(event.type, 'self_followup_sent');
  assert.equal(event.expectsReply, false);
  const e = engine();
  e.onEvent({ type: 'self_emotional_hook', ts });
  assert.equal(e.probe(later).action, 'followup');
  e.onEvent(event);
  assert.equal(e.probe('2026-12-14T16:00:00+08:00').action, 'none');
});

test('向量异常仍保留有效正文，不把异常传入心境', async () => {
  for (const bad of [[], Array(128).fill(0), Array(128).fill(NaN)]) {
    let errors = 0;
    const p = await prepareTurn(chat, role, { ...score, embed: async () => bad, reportEmbeddingFailure: () => errors++ });
    assert.equal(errors, 1);
    assert.equal(p.visible, role.reply);
    assert.equal(p.pulse, undefined);
    assert.equal(settle(bindDelivery(chat, p, 'm'), receipt, 1).event.pulse_v, 0);
  }
});

test('同一标签不同强度，正常私聊不会继承主动表达提示', () => {
  const state = { ...engine().probe(ts), mood_label: 'slightly_uneasy', arousal: .2 };
  const lines = [-.15, -.45, -.90].map(valence => renderMood({ ...state, valence },
    { now: Date.parse(ts), moment: { kind: 'chat' } }));
  assert.equal(new Set(lines).size, 3);
  for (const s of lines) assert.doesNotMatch(s, /urge|valence|arousal|等到回应|[0-9]/);
});

test('真实 CfC 推演、趋势、闹钟避让和插话撤销，probe 不回写', () => {
  const e = engine();
  e.onEvent({ type: 'self_emotional_hook', ts });
  const context = { now: Date.parse(later), moment: { kind: 'followup', waitingSince: Date.parse(ts) }, afterEvent: e.probe(ts) };
  const snapshot = e.probe(later);
  assert.match(renderMood(snapshot, context), /约 15 分钟/);
  assert.match(renderMood(snapshot, context), /相比/);
  assert.equal(renderMood(e.probe(later, 10), context), renderMood(snapshot, context));
  assert.throws(() => renderMood(e.probe(later, 0, undefined, true), context));
  assert.deepEqual(e.probe(later), snapshot);
  const anchorH = e.dumpState().h;
  e.partnerArrived();
  assert.equal(e.probe(later).action, 'none');
  assert.deepEqual(e.dumpState().h, anchorH);
});
