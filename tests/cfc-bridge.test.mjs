import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';
import { bindDelivery, settle } from 'dsh-world-core/internal/cfc/turn';
import { renderMood } from 'dsh-world-core/internal/cfc/mood';

const weights = JSON.parse(readFileSync(resolveCfcWeightFile('engine'), 'utf8'));
const ts = '2026-12-14T15:00:00+08:00';
const later = '2026-12-14T15:25:00+08:00';
const identity = { worldId: 'w', homeSessionId: 'home', conversationId: 'c', turnId: 't', revision: 1 };
const chat = { ...identity, kind: 'chat', userText: '我先去忙了' };
const initial = new VACfCEngineV3TS(weights);
initial.onEvent({ ts, type: 'self_emotional_hook' });
const follow = { ...identity, kind: 'followup', triggerId: 'tr', origin: { ...initial.probe(later), ts: later } };
const memory = new VACfCEngineV3TS(weights);
memory.onEvent({ ts, type: 'memory_fragment_spark', clue_id: 'A', clue_valence: -.6, clue_urgency: .81 });
const recall = { ...identity, kind: 'recall', triggerId: 'r1', clueId: 'A', origin: { ...memory.probe(later), ts: later } };
const receipt = { ...identity, status: 'sent', ts, messageId: 'm' };
const pulse = { pulse_v: .2, pulse_a: .1 };
const prepared = (over = {}) => ({ visible: '你刚才那句「还好吗？」我记住啦。', feeling: '我有点舍不得。', expectsReply: false, pulse, ...over });
const engine = () => new VACfCEngineV3TS(weights);

test('普通私聊绑定投递时不序列化隐私原文，结算按期待标记选择事件类型', () => {
  const p = prepared();
  const pending = bindDelivery(chat, p, 'm');
  for (const value of [p.feeling, p.visible, chat.userText]) assert.ok(!JSON.stringify(pending).includes(value));
  assert.deepEqual(settle(pending, receipt, 1).event, { ts, type: 'partner_reply', ...pulse, expect_reply: 0, reach_impulse: 0 });
  const hooked = bindDelivery(chat, prepared({ expectsReply: true }), 'm');
  assert.equal(settle(hooked, receipt, 1).event.type, 'self_emotional_hook');
  assert.equal(settle(hooked, receipt, 1).event.expect_reply, 0.65);
  for (const status of ['failed', 'cancelled']) {
    assert.equal(settle(hooked, { ...receipt, status }, 1).event.type, 'partner_reply');
  }
  assert.equal(settle(hooked, { ...receipt, status: 'unknown' }, 1).kind, 'hold');
  const busy = bindDelivery({ ...chat, intent: 'busy' }, prepared({ expectsReply: false }), 'm');
  assert.equal(settle(busy, receipt, 1).event.type, 'partner_declared_busy');
});

test('不能把沉默当成发送，主动沉默不写情绪也不核销线索', () => {
  const silent = prepared({ visible: null, pulse: undefined });
  assert.throws(() => bindDelivery(chat, silent, 'm'));
  const p = bindDelivery(chat, silent, null);
  assert.equal(settle(p, { ...receipt, messageId: null, status: 'sent' }, 1).kind, 'ignore');
  assert.equal(settle(p, { ...receipt, messageId: null, status: 'silent' }, 1).event.type, 'partner_reply');
  const recallSilent = bindDelivery(recall, silent, null);
  assert.deepEqual(settle(recallSilent, { ...receipt, messageId: null, status: 'silent', triggerId: 'r1' }, 1), { kind: 'close' });
});

test('回执严格核对世界、家、对话、回合、版本、触发和消息，按原线索核销', () => {
  const p = bindDelivery(recall, prepared(), 'm');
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

test('追问成功后明确结束等待，缺少脉冲的聊天回退为零脉冲', () => {
  const event = settle(bindDelivery(follow, prepared(), 'm'), { ...receipt, ts: later, triggerId: 'tr' }, 1).event;
  assert.equal(event.type, 'self_followup_sent');
  assert.equal(event.expectsReply, false);
  const e = engine();
  e.onEvent({ type: 'self_emotional_hook', ts });
  assert.equal(e.probe(later).action, 'expression');
  e.onEvent(event);
  assert.equal(e.probe('2026-12-14T16:00:00+08:00').action, 'none');
  const fallback = settle(bindDelivery(chat, prepared({ pulse: undefined }), 'm'), receipt, 1).event;
  assert.equal(fallback.pulse_v, 0);
  assert.equal(fallback.pulse_a, 0);
});

test('大死区静默与显著偏离对称档位，正常私聊不继承主动唤醒与情绪形容词', () => {
  const state = { ...engine().probe(ts), mood_label: 'slightly_uneasy', arousal: .1 };
  const lines = [-.15, -.45, -.90].map(valence => renderMood({ ...state, valence },
    { now: Date.parse(ts), moment: { kind: 'chat', gapMs: 5 * 3_600_000 } }));
  assert.equal(lines[0], '');
  assert.notEqual(lines[1], '');
  assert.notEqual(lines[2], '');
  assert.notEqual(lines[1], lines[2]);
  for (const s of lines) assert.doesNotMatch(s, /urge|valence|arousal|等到回应|焦急|不安|失落|有点闷/);
});

test('真实 CfC 推演、趋势、闹钟避让和插话撤销，probe 不回写', () => {
  const e = engine();
  e.onEvent({ type: 'self_emotional_hook', ts, pulse_v: -0.5, pulse_a: 0.45 });
  const context = { now: Date.parse(later), moment: { kind: 'expression', gapMs: Date.parse(later) - Date.parse(ts), fromReflection: false }, afterEvent: e.probe(ts) };
  const snapshot = e.probe(later);
  assert.match(renderMood(snapshot, context), /约 25 分钟/);
  assert.equal(renderMood(e.probe(later, 10), context), renderMood(snapshot, context));
  assert.throws(() => renderMood(e.probe(later, 0, undefined, true), context));
  assert.deepEqual(e.probe(later), snapshot);
  const anchorH = e.dumpState().h;
  e.partnerArrived();
  assert.equal(e.probe(later).action, 'none');
  assert.deepEqual(e.dumpState().h, anchorH);
});
