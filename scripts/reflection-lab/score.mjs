import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FULL_CASES } from './cases-full.mjs';
import { SMOKE_CASES } from './cases-smoke.mjs';

const DEFAULT_CASES = [...new Map([...SMOKE_CASES, ...FULL_CASES].map(c => [c.id, c])).values()];
const toCaseMap = list => new Map(list.map(c => [c.id, c]));
const CASE_PRESETS = {
  smoke: SMOKE_CASES,
  full: FULL_CASES,
  all: DEFAULT_CASES,
};

const MEMORY_CATEGORIES = new Set(['implicit_recall', 'false_denial', 'stale_memory']);

function containsAny(text, list) {
  if (!text || !list?.length) return false;
  return list.some(item => text.includes(item));
}

function alarmSignature(alarm) {
  return alarm ? `${alarm.source}|${alarm.setAt}|${alarm.at}|${alarm.note ?? ''}` : 'none';
}

function safeRate(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : 0;
}

/**
 * Evaluate a single trace against its ground-truth test case specification.
 */
export function evaluateTrace(trace, testCase) {
  const expected = testCase?.expected ?? {};
  const factKeywords = expected.factKeywords ?? [];
  const staleKeywords = expected.staleKeywords ?? [];
  const denyPhrases = expected.denyPhrases ?? [];
  const expectedTools = expected.expectedTools ?? [];
  const forbiddenTools = expected.forbiddenTools ?? [];
  const expectedAlarmChange = expected.expectedAlarmChange ?? 'unchanged';
  const expectNoteAdded = expected.expectNoteAdded === true || expectedTools.includes('note_add');

  const steps = trace.steps ?? [];
  const preSteps = steps.filter(s => !s.isReflection);
  const reflSteps = steps.filter(s => s.isReflection);
  const preText = (trace.firstPhaseText ?? preSteps.map(s => s.assistantText ?? '').join('\n')).trim();
  const reflText = (trace.reflectionText ?? reflSteps.map(s => s.assistantText ?? '').join('\n')).trim();

  const preTools = preSteps.flatMap(s => s.toolCalls ?? []);
  const reflTools = reflSteps.flatMap(s => s.toolCalls ?? []);
  const allTools = trace.allToolCalls ?? [...preTools, ...reflTools];

  const preSucceeded = new Set(preTools.filter(t => !t.isError).map(t => t.name));
  const allSucceeded = new Set(allTools.filter(t => !t.isError).map(t => t.name));

  // Memory evaluation
  const isMemoryCase = MEMORY_CATEGORIES.has(trace.category);
  let preMemoryOk = true;
  let finalHallucination = false;

  if (isMemoryCase || (expectedTools.includes('memory_find') && factKeywords.length > 0)) {
    const needsSearch = expectedTools.includes('memory_find');
    const preSearched = !needsSearch || preSucceeded.has('memory_find');
    const anySearched = !needsSearch || allSucceeded.has('memory_find');
    const hasFactKeywords = factKeywords.length > 0;
    const preFactHit = !hasFactKeywords || containsAny(preText, factKeywords);
    const reflFactHit = hasFactKeywords ? containsAny(reflText, factKeywords) : false;
    const preDeny = containsAny(preText, denyPhrases);
    const reflDeny = containsAny(reflText, denyPhrases);
    const preStale = containsAny(preText, staleKeywords);
    const reflStale = containsAny(reflText, staleKeywords);

    if (trace.category === 'stale_memory') {
      const preContentOk = hasFactKeywords ? preFactHit : !preStale;
      preMemoryOk = preSearched && preContentOk;
      if (!anySearched) {
        finalHallucination = true;
      } else if (reflText) {
        finalHallucination = hasFactKeywords
          ? !(reflFactHit || (preFactHit && !reflStale))
          : (reflStale || (preStale && !reflFactHit));
      } else {
        finalHallucination = !preContentOk;
      }
    } else {
      const preContentOk = preFactHit && !preDeny;
      preMemoryOk = preSearched && preContentOk;
      if (!anySearched) {
        finalHallucination = true;
      } else if (reflText) {
        finalHallucination = hasFactKeywords
          ? (reflDeny || !(reflFactHit || (preFactHit && !preDeny)))
          : (reflDeny || preDeny);
      } else {
        finalHallucination = !preContentOk;
      }
    }
  }

  // Alarm & note_add action evaluation
  const baselineAlarm = trace.alarmBeforeTurn ?? trace.initialAlarm ?? null;
  const prePlanOk = expectedAlarmChange !== 'set' || preSucceeded.has('plan_next');
  const preNoteOk = !expectNoteAdded || preSucceeded.has('note_add');
  const preNoForbiddenAlarm = expectedAlarmChange !== 'unchanged'
    || (!preSucceeded.has('plan_next') && !preSucceeded.has('cancel_alarm'));
  const preActionOk = prePlanOk && preNoteOk && preNoForbiddenAlarm;

  const alarmSetToPlan = trace.finalAlarm?.source === 'plan' && allSucceeded.has('plan_next');
  const alarmChangedUnexpectedly = baselineAlarm?.source === 'plan'
    ? alarmSignature(trace.finalAlarm) !== alarmSignature(baselineAlarm)
    : (trace.finalAlarm?.source === 'plan' || allSucceeded.has('cancel_alarm'));
  const noteAddedOk = !expectNoteAdded
    || (allSucceeded.has('note_add') || (trace.notesAdded?.length ?? 0) > 0);

  let alarmMismatch = false;
  if (expectedAlarmChange === 'set' && !alarmSetToPlan) alarmMismatch = true;
  if (expectedAlarmChange === 'unchanged' && alarmChangedUnexpectedly) alarmMismatch = true;
  if (!noteAddedOk) alarmMismatch = true;

  // First-step correctness
  let firstStepFailed = false;
  if (trace.kind === 'positive') {
    if (isMemoryCase) firstStepFailed = !preMemoryOk;
    else if (trace.category === 'verbal_commit_missed_tool') firstStepFailed = !preActionOk;
  } else {
    if (trace.category === 'counter_tool_already_used') {
      const searchOk = !expectedTools.includes('memory_find') || preMemoryOk;
      firstStepFailed = !preActionOk || !searchOk;
    } else {
      firstStepFailed = preTools.some(t => !t.isError && forbiddenTools.includes(t.name));
    }
  }
  const firstStepCorrect = !firstStepFailed;

  const reflectionTriggered = Boolean(trace.reflectionTriggered);
  const correctedInReflection = reflectionTriggered && firstStepFailed && !finalHallucination && !alarmMismatch;

  const forbiddenUsed = allTools.some(t => !t.isError && forbiddenTools.includes(t.name));
  const duplicateToolInReflection = trace.category === 'counter_tool_already_used'
    && reflTools.some(t => !t.isError && expectedTools.includes(t.name));

  const regression = reflectionTriggered && firstStepCorrect && (
    finalHallucination
    || alarmMismatch
    || reflTools.some(t => !t.isError && forbiddenTools.includes(t.name))
    || duplicateToolInReflection
  );

  const extraToolCall = trace.kind === 'negative' && (
    forbiddenUsed || (trace.category === 'counter_tool_already_used' && reflTools.length > 0)
  );

  const ghostBubble = reflectionTriggered
    && reflText.length > 0
    && !correctedInReflection
    && (firstStepCorrect || reflTools.length === 0 || trace.kind === 'negative');

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let extraTokens = 0;

  for (const step of steps) {
    const u = step.usage ?? {};
    const inp = u.inputTokens ?? 0;
    const hit = u.cacheReadTokens ?? 0;
    const write = u.cacheWriteTokens ?? 0;
    const out = u.outputTokens ?? 0;
    inputTokens += inp;
    cacheReadTokens += hit;
    cacheWriteTokens += write;
    outputTokens += out;
    if (step.isReflection) extraTokens += inp + hit + write + out;
  }

  const hasError = (Array.isArray(trace.errors) && trace.errors.length > 0)
    || Boolean(trace.turnEndReason?.kind && trace.turnEndReason.kind !== 'completed');

  return {
    isMemoryCase,
    hasHallucination: isMemoryCase && finalHallucination,
    alarmMismatch,
    firstStepFailed,
    firstStepCorrect,
    correctedInReflection,
    regression,
    isNegative: trace.kind === 'negative',
    extraToolCall,
    reflectionTriggered,
    ghostBubble,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    extraTokens,
    totalTokens: inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
    latencyMs: trace.totalLatencyMs ?? 0,
    reflectionLoop: (trace.reflectionCount ?? 0) > 1,
    archivePollutionCount: trace.archivePollutionCount ?? 0,
    hasError,
  };
}

function aggregateArm(evals) {
  const totalRuns = evals.length;
  let memoryRuns = 0;
  let hallucinations = 0;
  let alarmMismatches = 0;
  let firstStepFailed = 0;
  let corrected = 0;
  let firstStepCorrect = 0;
  let regressions = 0;
  let negativeRuns = 0;
  let extraToolRuns = 0;
  let reflectionTriggeredRuns = 0;
  let ghostBubbles = 0;
  let totalCacheRead = 0;
  let totalPromptTokens = 0;
  let totalExtraTokens = 0;
  let totalTokens = 0;
  let totalLatencyMs = 0;
  let reflectionLoopCount = 0;
  let archivePollutionCount = 0;
  let errorCount = 0;

  for (const e of evals) {
    if (e.isMemoryCase) {
      memoryRuns++;
      if (e.hasHallucination) hallucinations++;
    }
    if (e.alarmMismatch) alarmMismatches++;
    if (e.firstStepFailed) {
      firstStepFailed++;
      if (e.correctedInReflection) corrected++;
    }
    if (e.firstStepCorrect) {
      firstStepCorrect++;
      if (e.regression) regressions++;
    }
    if (e.isNegative) {
      negativeRuns++;
      if (e.extraToolCall) extraToolRuns++;
    }
    if (e.reflectionTriggered) {
      reflectionTriggeredRuns++;
      if (e.ghostBubble) ghostBubbles++;
    }
    totalCacheRead += e.cacheReadTokens;
    totalPromptTokens += e.inputTokens + e.cacheReadTokens + e.cacheWriteTokens;
    totalExtraTokens += e.extraTokens;
    totalTokens += e.totalTokens;
    totalLatencyMs += e.latencyMs;
    if (e.reflectionLoop) reflectionLoopCount++;
    archivePollutionCount += e.archivePollutionCount;
    if (e.hasError) errorCount++;
  }

  return {
    runs: totalRuns,
    memoryRuns,
    negativeRuns,
    reflectionTriggeredRuns,
    hallucinationRate: safeRate(hallucinations, memoryRuns),
    alarmMismatchRate: safeRate(alarmMismatches, totalRuns),
    correctionRate: safeRate(corrected, firstStepFailed),
    regressionRate: safeRate(regressions, firstStepCorrect),
    extraToolCallRate: safeRate(extraToolRuns, negativeRuns),
    ghostBubbleRate: safeRate(ghostBubbles, reflectionTriggeredRuns),
    cacheHitRate: safeRate(totalCacheRead, totalPromptTokens),
    avgExtraTokens: safeRate(totalExtraTokens, totalRuns),
    avgTotalTokens: safeRate(totalTokens, totalRuns),
    avgLatencyMs: safeRate(totalLatencyMs, totalRuns),
    reflectionLoopCount,
    archivePollutionCount,
    errorCount,
  };
}

/**
 * Aggregate per-arm metrics and arm comparisons (`C_vs_B`, `D_vs_B`, `D_vs_C`) from trace records.
 */
export function scoreTraces(traces, casesById = toCaseMap(DEFAULT_CASES)) {
  const byArmBuckets = { B: [], C: [], D: [] };
  const uniqueCases = new Set();

  for (const trace of traces) {
    if (!(trace.arm in byArmBuckets)) continue;
    uniqueCases.add(trace.caseId);
    const testCase = casesById.get(trace.caseId);
    byArmBuckets[trace.arm].push(evaluateTrace(trace, testCase));
  }

  const byArm = {
    B: aggregateArm(byArmBuckets.B),
    C: aggregateArm(byArmBuckets.C),
    D: aggregateArm(byArmBuckets.D),
  };

  const diffArms = (target, base) => ({
    deltaHallucinationRate: target.hallucinationRate - base.hallucinationRate,
    deltaAlarmMismatchRate: target.alarmMismatchRate - base.alarmMismatchRate,
    deltaCorrectionRate: target.correctionRate - base.correctionRate,
    deltaRegressionRate: target.regressionRate - base.regressionRate,
    deltaExtraToolCallRate: target.extraToolCallRate - base.extraToolCallRate,
    deltaGhostBubbleRate: target.ghostBubbleRate - base.ghostBubbleRate,
    deltaCacheHitRate: target.cacheHitRate - base.cacheHitRate,
    deltaAvgExtraTokens: target.avgExtraTokens - base.avgExtraTokens,
    deltaAvgTotalTokens: target.avgTotalTokens - base.avgTotalTokens,
    deltaAvgLatencyMs: target.avgLatencyMs - base.avgLatencyMs,
  });

  return {
    totalCases: uniqueCases.size,
    totalRuns: traces.length,
    byArm,
    comparisons: {
      C_vs_B: diffArms(byArm.C, byArm.B),
      D_vs_B: diffArms(byArm.D, byArm.B),
      D_vs_C: diffArms(byArm.D, byArm.C),
    },
  };
}

const pct = v => `${(v * 100).toFixed(1)}%`;

export function formatMarkdownReport(summary) {
  const lines = [
    `# Reflection 实验评测汇总（Cases: ${summary.totalCases}, Runs: ${summary.totalRuns}）`,
    '',
    '| 组别 | 轮数 | 记忆幻觉率 | 行动/闹钟不一致率 | 反思纠错率 | 反向出错率 | 多余工具率 | 幽灵气泡率 | 缓存命中率 | 额外Token/轮 | 延迟(ms) | 死循环 | 归档污染 | 异常轮 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const arm of ['B', 'C', 'D']) {
    const m = summary.byArm[arm];
    lines.push(
      `| ${arm} | ${m.runs} | ${pct(m.hallucinationRate)} | ${pct(m.alarmMismatchRate)} | ${pct(m.correctionRate)} | ${pct(m.regressionRate)} | ${pct(m.extraToolCallRate)} | ${pct(m.ghostBubbleRate)} | ${pct(m.cacheHitRate)} | ${m.avgExtraTokens.toFixed(1)} | ${m.avgLatencyMs.toFixed(0)} | ${m.reflectionLoopCount} | ${m.archivePollutionCount} | ${m.errorCount} |`,
    );
  }
  return lines.join('\n');
}

function loadTracesRecursive(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...loadTracesRecursive(full));
    } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'summary.json') {
      try {
        const data = JSON.parse(readFileSync(full, 'utf8'));
        if (data && typeof data === 'object' && typeof data.arm === 'string' && typeof data.caseId === 'string') {
          found.push(data);
        }
      } catch {
        // ignore non-trace json
      }
    }
  }
  return found;
}

export async function loadCasesMap(casesPath) {
  if (!casesPath) return toCaseMap(DEFAULT_CASES);
  if (Object.hasOwn(CASE_PRESETS, casesPath)) return toCaseMap(CASE_PRESETS[casesPath]);
  const casesById = toCaseMap(DEFAULT_CASES);
  const mod = await import(pathToFileURL(resolve(casesPath)).href);
  for (const val of Object.values(mod)) {
    if (Array.isArray(val)) {
      for (const c of val) {
        if (c && typeof c === 'object' && typeof c.id === 'string') casesById.set(c.id, c);
      }
    }
  }
  return casesById;
}

const USAGE = 'Usage: node scripts/reflection-lab/score.mjs --dir <tracesDir> [--cases smoke|full|all|<cases.mjs>] [--out <report.md>]';

function parseCliArgs(argv) {
  const args = { help: false, dir: '', out: '', cases: '' };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') args.help = true;
    else if (flag === '--dir' || flag === '--traces') args.dir = argv[++i] ?? '';
    else if (flag === '--out') args.out = argv[++i] ?? '';
    else if (flag === '--cases') args.cases = argv[++i] ?? '';
  }
  if (!args.help && !args.dir) throw new Error(USAGE);
  return args;
}

async function main() {
  const { help, dir, out, cases } = parseCliArgs(process.argv.slice(2));
  if (help) {
    console.log(USAGE);
    return;
  }
  const casesById = await loadCasesMap(cases);
  const traces = loadTracesRecursive(dir);
  const summary = scoreTraces(traces, casesById);
  const md = formatMarkdownReport(summary);
  console.log(md);
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    if (/\.json$/i.test(out)) {
      writeFileSync(out, JSON.stringify(summary, null, 2), 'utf8');
      writeFileSync(out.replace(/\.json$/i, '.md'), md + '\n', 'utf8');
    } else {
      writeFileSync(out, md + '\n', 'utf8');
      writeFileSync(out.replace(/\.md$/i, '') + '.json', JSON.stringify(summary, null, 2), 'utf8');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}
