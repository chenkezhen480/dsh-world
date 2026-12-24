import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { VACfCEngineV3TS, type CfcState } from './engine.ts';
import { factoryEngineId, factoryWeights, validDreamVersion, type DreamExample, type DreamTarget, type DreamTrainRequest, type DreamVersion } from './dreamTrainer.ts';

interface Binding { worldId:string; conversationId:string; deliveryId:string }
/** Trusted authenticated input only. Do not construct from model or free text inference. */
export interface DreamFeedback extends Binding {
  source:'partner'|'human-correction'; outcome:'welcomed'|'rejected'|'correction'; at:string;
  valence?:number; arousal?:number;
}
/** Derived from the host's actual confirmed delivery record, not from the attempted send. */
export interface DreamEvidence extends Binding {
  status:'delivered'|'failed'|'unknown'; ambiguous?:boolean; action:'followup'|'recall'|'expression'; deliveredAt:string;
  origin:{ ts:string; anchor:CfcState };
}
interface Queued extends DreamExample { key:string; failures?:number }
export interface DreamState {
  active: DreamVersion | null;
  snapshots: (DreamVersion | null)[];
  pending: Queued[];
  quarantined?: Queued[];
  seen: string[];
  attemptedNight?: string;
}
interface Options {
  worldId:string;
  weightsDir?:string;
  engineWeightsId?:string;
  load():DreamState|undefined;
  /** One synchronous, atomic host checkpoint, including active pointer, h, cursor and snapshots. */
  save(next:DreamState):void;
  idle():boolean;
  fault():void;
  train?:typeof trainDream;
}
const MAX_ITEM_FAILURES = 3;
const empty = ():DreamState => ({ active:null,snapshots:[],pending:[],seen:[] });
const validAxis = (x:number|undefined): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1;
const validTs = (x:string): boolean => typeof x === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(x) && Number.isFinite(Date.parse(x));
function sanitizeAnchor(anchor:CfcState, weightsDir?:string): CfcState | undefined {
  const verifier = new VACfCEngineV3TS(factoryWeights(weightsDir));
  try { verifier.loadState(anchor); } catch { return; }
  const result = verifier.dumpState();
  const delivered = result.activeClueId !== null && result.deliveredClueIds.includes(result.activeClueId);
  return {
    ...result,
    ...(result.thought && { thought: { ...result.thought, ref: result.thought.ref ? 'clue' : null } }),
    reflectedRefs: undefined,
    activeClueId: result.activeClueId ? 'clue' : null,
    deliveredClueIds: delivered ? ['clue'] : [],
  };
}

/** Worker computes and gates a candidate, with no storage handles or publication permissions. */
export function trainDream(request:DreamTrainRequest, signal:AbortSignal):Promise<DreamVersion|null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve,reject)=>{
    // Use source extension under test; packaged TypeScript emits a sibling .js worker.
    const source = import.meta.url.endsWith('.ts');
    const worker = new Worker(new URL(source ? './dreamWorker.ts' : './dreamWorker.js',import.meta.url),{
      workerData:request, execArgv:source ? ['--experimental-strip-types'] : [],
    });
    let done = false;
    const finish = (candidate:DreamVersion|null,error?:Error) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      signal.removeEventListener('abort',abort);
      void worker.terminate();
      if (error) reject(error); else resolve(candidate);
    };
    const abort = () => finish(null);
    const deadline = setTimeout(()=>finish(null,new Error('CfC dream timed out')),30_000).unref();
    signal.addEventListener('abort',abort,{once:true});
    worker.once('message',result=>finish(result as DreamVersion|null));
    worker.once('error',error=>finish(null,error));
    worker.once('exit',()=>finish(null,new Error('CfC dream worker exited without a result')));
  });
}

export function createCfcDream(options:Options) {
  const read = () => options.load() ?? empty();
  let running:Promise<string>|undefined;
  let sleepEligible = false;
  let work:AbortController|undefined;
  return {
    recordFeedback(feedback:DreamFeedback,evidence:DreamEvidence):boolean {
      if (feedback.worldId !== options.worldId || evidence.worldId !== options.worldId ||
        !feedback.conversationId || !feedback.deliveryId || feedback.deliveryId !== evidence.deliveryId ||
        feedback.conversationId !== evidence.conversationId || evidence.status !== 'delivered' || evidence.ambiguous ||
        (evidence.action !== 'followup' && evidence.action !== 'recall' && evidence.action !== 'expression') || !validTs(evidence.origin.ts) ||
        !validTs(evidence.deliveredAt) || !validTs(feedback.at) || Date.parse(evidence.origin.ts)>Date.parse(evidence.deliveredAt) ||
        Date.parse(evidence.deliveredAt)>Date.parse(feedback.at)) return false;
      const target:DreamTarget = {};
      if (feedback.source === 'partner' && (feedback.outcome === 'welcomed' || feedback.outcome === 'rejected')) {
        target[evidence.action] = Number(feedback.outcome === 'welcomed');
      } else if (feedback.source === 'human-correction' && feedback.outcome === 'correction') {
        if (validAxis(feedback.valence)) target.valence = feedback.valence;
        if (validAxis(feedback.arousal)) target.arousal = feedback.arousal;
        if (target.valence === undefined && target.arousal === undefined) return false;
      } else return false;
      const key = createHash('sha256').update(JSON.stringify([options.worldId,evidence.conversationId,evidence.deliveryId])).digest('hex');
      const state = read();
      if (state.seen.includes(key) || state.pending.some(item=>item.key===key) || state.pending.length >= 128) return false;
      const anchor = sanitizeAnchor(evidence.origin.anchor, options.weightsDir);
      if (!anchor || !anchor.lastEventTs || Date.parse(anchor.lastEventTs)>Date.parse(evidence.origin.ts)) return false;
      options.save({...state,pending:[...state.pending,{key,target,origin:{ts:evidence.origin.ts,anchor}}],seen:[...state.seen,key].slice(-1024)});
      return true;
    },
    async tick(owner:AbortSignal,localIso:string,sleeping:boolean,nightId = localIso.slice(0,10)):Promise<string> {
      sleepEligible = sleeping && options.idle();
      if (owner.aborted || !sleepEligible || !validTs(localIso) || !/^\d{4}-\d{2}-\d{2}$/.test(nightId)) {
        work?.abort();
        return 'skip';
      }
      if (running) return 'busy';
      const state = read();
      if (!state.pending.length || state.attemptedNight===nightId) return 'skip';
      const ownerWork = new AbortController();
      work = ownerWork;
      const signal = AbortSignal.any([owner,ownerWork.signal]);
      const selected = state.pending.slice(0,32);
      const selectedKeys = new Set(selected.map(item=>item.key));
      const expectedEngineId = options.engineWeightsId ?? factoryEngineId(options.weightsDir);
      const rotateRejected = (cur: DreamState) => {
        const rest = cur.pending.filter(item => !selectedKeys.has(item.key));
        const requeued: Queued[] = [];
        const newlyQuarantined: Queued[] = [];
        for (const item of cur.pending) {
          if (!selectedKeys.has(item.key)) continue;
          const nextFailures = (item.failures ?? 0) + 1;
          if (nextFailures >= MAX_ITEM_FAILURES) newlyQuarantined.push({ ...item, failures: nextFailures });
          else requeued.push({ ...item, failures: nextFailures });
        }
        const quarantined = [...(cur.quarantined ?? []), ...newlyQuarantined].slice(-64);
        options.save({
          ...cur,
          pending: [...rest, ...requeued],
          ...(quarantined.length ? { quarantined } : {}),
        });
      };
      running = (async()=>{
        try {
          options.save({...state,attemptedNight:nightId});
          const candidate = await (options.train ?? trainDream)({
            active: state.active?.biases,
            activeDelta: state.active?.delta,
            trainedNights: state.active?.trainedNights,
            ...(options.weightsDir ? { weightsDir: options.weightsDir } : {}),
            expectedEngineId,
            examples: selected.map(({ origin, target }) => ({ origin, target })),
          }, signal);
          if (signal.aborted || !sleepEligible || !options.idle()) return 'cancelled';
          if (!candidate || !validDreamVersion(candidate, options.weightsDir, expectedEngineId)) {
            const latest = read();
            if (latest.attemptedNight === nightId) rotateRejected(latest);
            return 'rejected';
          }
          const next = read();
          if (next.active?.id !== state.active?.id || next.attemptedNight !== nightId || candidate.id === next.active?.id) return 'cancelled';
          options.save({...next,active:candidate,snapshots:[...next.snapshots,next.active].slice(-7),
            pending:next.pending.filter(item=>!selectedKeys.has(item.key))});
          return 'published';
        } catch {
          if (signal.aborted) return 'cancelled';
          try {
            const latest = read();
            if (latest.attemptedNight === nightId) rotateRejected(latest);
          } catch { /* ignore secondary persistence error */ }
          options.fault();
          return 'failed';
        }
      })();
      try { return await running; }
      finally { running = undefined; work = undefined; }
    },
    rollback(owner:AbortSignal):boolean {
      if (owner.aborted || running) return false;
      const next = read();
      if (!next.snapshots.length) return false;
      const previous = next.snapshots[next.snapshots.length-1];
      if (previous && !validDreamVersion(previous, options.weightsDir)) return false;
      options.save({...next,active:previous,snapshots:next.snapshots.slice(0,-1)});
      return true;
    },
  };
}
