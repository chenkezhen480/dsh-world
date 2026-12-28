import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCfcDream, nightIdFor, trainDream } from 'dsh-world-core/internal/cfc/dream';
import { adapterDimFor } from 'dsh-world-core/internal/cfc/dreamAdapter';
import { factoryWeights } from 'dsh-world-core/internal/cfc/dreamTrainer';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';

const day = '2026-12-14';
const ts = `${day}T15:00:00+08:00`;
const origin = `${day}T15:15:00+08:00`;
const night = '2026-12-15T03:00:00+08:00';
const engine = new VACfCEngineV3TS(factoryWeights());
engine.onEvent({ts, type:'self_emotional_hook'});
const anchor = engine.dumpState();
const shared = {worldId:'world', conversationId:'home', deliveryId:'first'};
const evidence = {...shared, status:'delivered', action:'followup', deliveredAt: `${day}T15:16:00+08:00`, origin:{ts:origin,anchor}};
const feedback = {...shared, source:'partner', outcome:'rejected', at:`${day}T15:17:00+08:00`, text:'never persisted'};
const deferred = () => { let resolve; const promise=new Promise(r=>resolve=r); return {promise,resolve}; };
function harness(train=trainDream) {
  let state, idle=true;
  const c = createCfcDream({worldId:'world', load:()=>state, save:next=>{state=structuredClone(next);}, idle:()=>idle, fault:()=>assert.fail('unexpected fault'), train});
  return {c, state:()=>state, busy:()=>{idle=false;}};
}

test('only confirmed, uniquely attributed human feedback contributes masked numeric labels', () => {
  const f=harness();
  for (const e of [{...evidence,status:'unknown'},{...evidence,conversationId:'other'},{...evidence,ambiguous:true}]) assert.equal(f.c.recordFeedback(feedback,e),false);
  assert.equal(f.c.recordFeedback({...feedback,outcome:'silence'},evidence),false);
  assert.equal(f.c.recordFeedback({...feedback,source:'model'},evidence),false);
  assert.equal(f.c.recordFeedback(feedback,evidence),true);
  assert.equal(f.c.recordFeedback(feedback,evidence),false);
  assert.deepEqual(f.state().pending[0].target,{followup:0});
  assert.equal(JSON.stringify(f.state()).includes('never persisted'), false);
});

test('actual isolated training improves the attributed objective without altering hidden state architecture', async () => {
  const f=harness();
  const owner=new AbortController();
  assert.equal(f.c.recordFeedback(feedback,evidence),true);
  assert.equal(await f.c.tick(owner.signal,night,false),'skip');
  assert.equal(await f.c.tick(owner.signal,night,true),'published');
  assert.ok(f.state().active?.id);
  assert.deepEqual(f.state().pending,[]);
  assert.equal(await f.c.tick(owner.signal,night,true),'skip');
  assert.equal(f.c.rollback(owner.signal),true);
  assert.equal(f.state().active,null);
});

test('stop wins against a valid completed candidate; pending labels are not lost', async () => {
  const d=deferred();
  const f=harness(()=>d.promise);
  const owner=new AbortController();
  assert.equal(f.c.recordFeedback(feedback,evidence),true);
  const sample=f.state().pending[0];
  const candidate=await trainDream({examples:[sample]},owner.signal);
  assert.ok(candidate);
  const job=f.c.tick(owner.signal,night,true);
  owner.abort();
  d.resolve(candidate);
  assert.equal(await job,'cancelled');
  assert.equal(f.state().active,null);
  assert.equal(f.state().pending.length,1);
  assert.equal(f.c.rollback(owner.signal),false);
});

test('candidate publication and rollback write pointer, cursor and capped snapshots together', async () => {
  const f=harness();
  const owner=new AbortController();
  for (let i=0; i<8; i++) {
    const nextId=String(i);
    assert.equal(f.c.recordFeedback({...feedback,deliveryId:nextId},{...evidence,deliveryId:nextId}),true);
    assert.equal(await f.c.tick(owner.signal,`2026-12-${15+i}T03:00:00+08:00`,true),'published');
    assert.deepEqual(f.state().pending,[]);
    assert.equal(f.state().snapshots.length,Math.min(7,i+1));
  }
  assert.equal(f.state().snapshots.length,7);
  assert.equal(f.state().attemptedNight,'2026-12-22');
  const previous=f.state().snapshots.at(-1);
  assert.equal(f.c.rollback(owner.signal),true);
  assert.deepEqual(f.state().active,previous);
  assert.equal(f.state().attemptedNight,'2026-12-22');
});

test('unsafe or unvalidated candidates never change the active weights or consume feedback', async () => {
  const f=harness(async()=>({id:'forged',biases:[0,0,0,0]}));
  const owner=new AbortController();
  assert.equal(f.c.recordFeedback(feedback,evidence),true);
  assert.equal(await f.c.tick(owner.signal,night,true),'rejected');
  assert.equal(f.state().active,null);
  assert.equal(f.state().pending.length,1);
  assert.equal(await f.c.tick(owner.signal,night,true),'skip');
});

test('engine readout hot restore does not change hidden state, flags, or other worlds', () => {
  const first = new VACfCEngineV3TS(factoryWeights());
  const second = new VACfCEngineV3TS(factoryWeights());
  first.onEvent({ts,type:'self_emotional_hook'});
  second.onEvent({ts,type:'self_emotional_hook'});
  const before=first.dumpState(), base=second.probe(origin);
  const weights=factoryWeights().weights;
  const a=weights['affect_head.3.bias'], u=weights['urge_head.3.bias'];
  first.setDreamBiases([a[0]+0.02,a[1],u[0],u[1]]);
  assert.notEqual(first.probe(origin).valence,base.valence);
  assert.deepEqual(first.dumpState(),before);
  assert.deepEqual(second.probe(origin),base);
  first.setDreamBiases();
  assert.deepEqual(first.probe(origin),base);
});

test('dream status filters mismatched-dim experiences, reports dynamic adapterDim, and tick prunes stale mismatched pending entries', async () => {
  const base = factoryWeights();
  const wrongDim = base.hidden_dim === 24 ? 32 : 24;
  const staleAnchor = { ...anchor, h: new Array(wrongDim).fill(0.05) };
  let state = {
    active: null,
    snapshots: [],
    pending: [
      { key: 'legacy-pend-1', origin: { ts: origin, anchor: staleAnchor }, target: { expression: 0.2 } },
    ],
    seen: ['legacy-pend-1', 'legacy-exp-1', 'fresh-exp-1'],
    experiences: [
      { key: 'legacy-exp-1', recordedAt: origin, source: 'reflection', weight: 1.0, origin: { ts: origin, anchor: staleAnchor }, target: { expression: 0.7 } },
      { key: 'fresh-exp-1', recordedAt: origin, source: 'reflection', weight: 1.0, origin: { ts: origin, anchor }, target: { expression: 0.7 } },
    ],
  };
  const dream = createCfcDream({
    worldId: 'world',
    load: () => state,
    save: next => { state = structuredClone(next); },
    idle: () => true,
    fault: () => assert.fail('unexpected fault'),
    train: async () => null,
  });

  const st = dream.status(night);
  assert.equal(st.experienceCount, 1, 'status.experienceCount must exclude mismatched-dim legacy experiences');
  assert.equal(st.adapterDim, adapterDimFor(base), 'status.adapterDim must report dynamic adapter dimension');

  // Even when only mismatched-dim pending entries remain (no new compatible experiences), tick prunes them cleanly.
  state = {
    ...state,
    experiences: [state.experiences[0]],
    lastTrainedExperienceKey: 'fresh-exp-1',
  };
  const owner = new AbortController();
  assert.equal(await dream.tick(owner.signal, night, true), 'skip');
  assert.deepEqual(state.pending, [], 'tick must prune incompatible-dim pending items from persisted state');
  assert.deepEqual(state.experiences, [], 'tick must prune incompatible-dim experiences from persisted state');
});

test('post-review dream runs once on idle, deduplicates across midnight, and respects wakeTime (#220)', async () => {
  assert.equal(nightIdFor('2026-12-28T23:40:00+08:00', '09:00'), '2026-12-28');
  assert.equal(nightIdFor('2026-12-29T00:30:00+08:00', '09:00'), '2026-12-28');
  assert.equal(nightIdFor('2026-12-29T08:59:00+08:00', '09:00'), '2026-12-28');
  assert.equal(nightIdFor('2026-12-29T09:00:00+08:00', '09:00'), '2026-12-29');

  let state, idle = false;
  const dream = createCfcDream({
    worldId: 'world', wakeTime: '09:00',
    load: () => state, save: next => { state = structuredClone(next); },
    idle: () => idle, fault: () => assert.fail('unexpected fault'),
  });
  const owner = new AbortController();
  assert.equal(dream.recordExperience({
    source: 'reflection', recordedAt: '2026-12-28T20:00:00+08:00',
    origin: { ts: origin, anchor }, target: { expression: 0.72 },
  }), true);
  dream.requestAfterReview('2026-12-28T23:40:00+08:00');
  // While the review turn is still running (busy), the request stays armed and does not train yet.
  assert.equal(await dream.tick(owner.signal, '2026-12-28T23:40:00+08:00', false), 'skip');
  idle = true;
  assert.equal(await dream.tick(owner.signal, '2026-12-28T23:41:00+08:00', false), 'published');
  assert.equal(state.attemptedNight, '2026-12-28');
  // Cross-midnight sleep window shares the same night id and must not double-train.
  assert.equal(await dream.tick(owner.signal, '2026-12-29T00:30:00+08:00', true), 'skip');
  assert.equal(state.active.trainedNights, 1);
});

test('missed-night catch-up runs once for untrained pre-wake experiences without firing on fresh daytime ones (#220)', async () => {
  let state, idle = true;
  const dream = createCfcDream({
    worldId: 'world', wakeTime: '09:00',
    load: () => state, save: next => { state = structuredClone(next); },
    idle: () => idle, fault: () => assert.fail('unexpected fault'),
  });
  const owner = new AbortController();
  assert.equal(dream.recordExperience({
    source: 'reflection', recordedAt: '2026-12-28T20:00:00+08:00',
    origin: { ts: origin, anchor }, target: { expression: 0.72 },
  }), true);
  state = { ...state, attemptedNight: '2026-12-27' };
  // Next morning after wakeTime, sleeping=false: catches up 2026-12-28 once.
  assert.equal(await dream.tick(owner.signal, '2026-12-29T09:15:00+08:00', false), 'published');
  assert.equal(state.attemptedNight, '2026-12-28');
  // A fresh daytime experience after wakeTime does not trigger another daytime train.
  assert.equal(dream.recordExperience({
    source: 'reflection', recordedAt: '2026-12-29T09:20:00+08:00',
    origin: { ts: '2026-12-29T09:19:00+08:00', anchor: { ...anchor, lastEventTs: '2026-12-29T09:18:00+08:00' } },
    target: { expression: 0.65 },
  }), true);
  assert.equal(await dream.tick(owner.signal, '2026-12-29T09:25:00+08:00', false), 'skip');
  assert.equal(state.active.trainedNights, 1);

  // Even when a daytime experience exists before wake, an already-trained pre-wake experience must not trigger catch-up.
  state = { ...state, attemptedNight: '2026-12-28' };
  assert.equal(dream.recordExperience({
    source: 'reflection', recordedAt: '2026-12-30T09:10:00+08:00',
    origin: { ts: '2026-12-30T09:09:00+08:00', anchor: { ...anchor, lastEventTs: '2026-12-30T09:08:00+08:00' } },
    target: { expression: 0.5 },
  }), true);
  state = { ...state, lastTrainedExperienceKey: state.experiences[1].key };
  assert.equal(await dream.tick(owner.signal, '2026-12-30T09:15:00+08:00', false), 'skip');
});
