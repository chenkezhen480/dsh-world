import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import Agents from '@deepseek-ai/dsh-agent';
import Loop from '@deepseek-ai/dsh-agent-loop';
import LlmRuntime, { createUserMessage, lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm';
import Sessions, { SessionId, SessionSeq } from '@deepseek-ai/dsh-session';
import * as persistence from '@deepseek-ai/dsh-session-persistence-jsonl';
import Projections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import Tools from '@deepseek-ai/dsh-tools';
import { conversationRecordId } from '../../src/archive.ts';
import { createLifeStore } from '../../src/life/lifeStore.ts';
import { createLifeRuntime } from '../../src/life/runtime.ts';
import { createMemory } from '../../src/memory.ts';
import { createNotes, NOTE_FILE } from '../../src/notes.ts';
import { writePersona } from '../../src/persona.ts';
import { createWorldRuntime } from '../../src/runtime.ts';
import { createArchiveStore } from '../../src/store.ts';
import { worldNames } from '../../src/worldPrompt.ts';
import { DEFAULT_MEMORY_BLOCK } from '../../src/worldSwitch.ts';
import { FULL_CASES } from './cases-full.mjs';
import { SMOKE_CASES } from './cases-smoke.mjs';
import { createDeepSeekAdapter, DEFAULT_DEEPSEEK_ANTHROPIC_URL, DEFAULT_DEEPSEEK_MODEL } from './deepseekAdapter.mjs';
import { evaluateTrace, formatMarkdownReport, scoreTraces } from './score.mjs';

export const SUITES = {
  smoke: SMOKE_CASES,
  full: FULL_CASES,
};

export const ARM_TO_REFLECTION_MODE = {
  B: 'off',
  C: 'blind',
  D: 'state',
};

function safeJsonParse(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

function textOfBlocks(content) {
  return (content ?? [])
    .flatMap(block => (block.type === 'text' ? [block.text] : []))
    .join('\n');
}

function createLabTimers() {
  return {
    set() {
      return {};
    },
    clear() {},
  };
}

function buildSeedRecords(worldId, history) {
  const perTurnSeq = new Map();
  return (history ?? []).map((entry, idx) => {
    const sourceSessionId = entry.sourceSessionId ?? 'seed-history';
    const turnId = entry.turnId ?? `${sourceSessionId}:1`;
    const sourceSeq = entry.sourceSeq ?? ((perTurnSeq.get(turnId) ?? 0) + 1);
    perTurnSeq.set(turnId, sourceSeq);
    const sourceMessageId = entry.sourceMessageId ?? `seed-${idx + 1}`;
    return {
      schemaVersion: 1,
      worldId,
      recordId: conversationRecordId(worldId, sourceSessionId, sourceMessageId),
      sourceSessionId,
      sourceMessageId,
      sourceSeq,
      turnId,
      role: entry.role,
      occurredAt: entry.occurredAt,
      content: entry.content,
      status: 'complete',
    };
  });
}

function seedWorldFiles(paths, testCase) {
  mkdirSync(paths.diaryDir, { recursive: true });
  mkdirSync(paths.wikiDir, { recursive: true });

  if (testCase.persona) {
    if (typeof testCase.persona === 'string') {
      writeFileSync(paths.personaFile, testCase.persona, 'utf8');
    } else {
      writePersona(paths.personaFile, testCase.persona);
    }
  }
  if (testCase.self) {
    writeFileSync(paths.selfFile, testCase.self, 'utf8');
  }
  for (const [date, content] of Object.entries(testCase.diary ?? {})) {
    writeFileSync(join(paths.diaryDir, `${date}.md`), content, 'utf8');
  }
  if (testCase.notes?.length) {
    const lines = testCase.notes.map(line => (line.startsWith('- ') ? line : `- ${line}`));
    writeFileSync(paths.noteFile, lines.join('\n') + '\n', 'utf8');
  }
  writeFileSync(
    join(paths.worldDir, 'life.json'),
    JSON.stringify({
      version: 1,
      homeSessionId: 'home-0',
      ...(testCase.initialAlarm ? { alarm: testCase.initialAlarm } : {}),
    }),
    'utf8',
  );
}

/**
 * Run a single `(arm, testCase, runIndex)` trial inside a real DSH + dsh-world runtime.
 */
export async function runCase({
  arm,
  testCase,
  runIndex = 0,
  adapter,
  outDir = join(process.cwd(), '.host', 'reflection-lab'),
  provider = 'deepseek',
  model = DEFAULT_DEEPSEEK_MODEL,
  maxTokens,
}) {
  if (!(arm in ARM_TO_REFLECTION_MODE)) {
    throw new Error(`Unknown arm "${arm}". Expected one of: ${Object.keys(ARM_TO_REFLECTION_MODE).join(', ')}`);
  }
  if (!adapter) {
    throw new Error('runCase requires an LlmAdapter instance');
  }

  const reflectionMode = ARM_TO_REFLECTION_MODE[arm];
  const workRoot = await realpath(await mkdtemp(join(tmpdir(), 'dsh-reflection-run-')));
  const worldId = 'lab';
  const timeZone = testCase.timeZone || 'Asia/Shanghai';
  const clockMs = Number.isFinite(Date.parse(testCase.now)) ? Date.parse(testCase.now) : Date.now();
  const clockDate = new Date(clockMs);

  const worldDir = join(workRoot, 'worlds', worldId);
  const roomDir = join(worldDir, 'room');
  const diaryDir = join(worldDir, 'diary');
  const wikiDir = join(roomDir, '认识');
  const noteFile = join(roomDir, NOTE_FILE);
  const selfFile = join(roomDir, '我.md');
  const personaFile = join(worldDir, 'persona.md');
  const worldPromptFile = join(worldDir, 'world-prompt.md');
  const alarmFile = join(worldDir, 'alarm.md');

  let ctx;
  let store;
  let world;
  let life;

  try {
    seedWorldFiles(
      { worldDir, roomDir, diaryDir, wikiDir, noteFile, selfFile, personaFile },
      testCase,
    );

    const config = {
      worldId,
      agentPreset: 'companion',
      timeZone,
      companionName: (typeof testCase.persona === 'object' ? testCase.persona?.名字 : undefined) || '小雨',
      partnerName: '阿青',
    };

    ctx = new Context();
    ctx.plugin(Sessions);
    ctx.plugin(Projections);
    ctx.plugin(Agents);
    ctx.plugin(SystemPrompt);
    ctx.plugin(Tools);
    ctx.plugin(LlmRuntime);
    const storage = ctx.plugin(persistence, { root: join(workRoot, 'sessions'), compression: 'none' });
    await storage.await();
    if ('resolve' in ctx.tools) {
      const executor = '@deepseek-ai/dsh-tool-executor-native';
      await ctx.plugin(await import(executor)).await();
    }
    await ctx.plugin(Loop, { agents: [], maxParallelToolCalls: 10 }).await();
    ctx.llm.registerAdapter([provider], adapter);

    const errors = [];
    ctx.on('agent/error', payload => {
      errors.push({
        turn: payload.turn,
        step: payload.step,
        message: payload.error instanceof Error ? payload.error.message : String(payload.error),
      });
    });

    let activeStreamMetric = null;
    const stepMetricsBySeq = new Map();
    ctx.on('llm/stream', async function* (request, next) {
      if (request.purpose === 'compaction') {
        yield* next();
        return;
      }
      const stepStartMs = Date.now();
      const lastMsg = request.messages.at(-1);
      const lastText = lastMsg ? textOfBlocks(lastMsg.content) : '';
      const entry = {
        stepLatencyMs: 0,
        sawReflectionPrompt: lastText.includes('**收尾前的念头**'),
        sawStateBlock: lastText.includes('[客观状态]'),
        finishReason: undefined,
      };
      activeStreamMetric = entry;
      try {
        for await (const chunk of next()) {
          if (chunk.type === 'finish') entry.finishReason = chunk.reason;
          yield chunk;
        }
      } finally {
        entry.stepLatencyMs = Date.now() - stepStartMs;
      }
    });

    store = createArchiveStore({ ...config, root: workRoot });
    const seedRecords = buildSeedRecords(worldId, testCase.history);
    if (seedRecords.length) await store.commitRecords(seedRecords);
    const seededSessionIds = new Set(seedRecords.map(r => r.sourceSessionId));

    const workspaces = new Map();
    let created = 0;
    const agentOptions = {
      provider,
      model,
      ...(maxTokens === undefined ? {} : { maxTokens }),
    };
    const host = {
      createSession: async (_cwd, agentPreset, workspaceId) => {
        const { agent } = await ctx.agents.create({
          sessionId: SessionId(`home-${++created}`),
          meta: { agentPreset, cwd: roomDir },
          agentOptions,
        });
        if (workspaceId) [...workspaces.values()].find(ws => ws.id === workspaceId)?.sessionIds.unshift(agent.id);
        return agent.id;
      },
      workspace: async (path, title) => {
        if (!workspaces.has(path)) {
          const sessionIds = [];
          workspaces.set(path, {
            id: `ws-${workspaces.size + 1}`,
            title,
            sessionIds,
            attachSession: async id => {
              if (!sessionIds.includes(id)) sessionIds.unshift(id);
            },
          });
        }
        return workspaces.get(path);
      },
      resolveAgent: async id => ctx.agents.get(SessionId(id)),
      isArchived: () => false,
      rename: async () => {},
      origin: () => 'http://127.0.0.1:0',
    };

    const inWorkspace = id => workspaces.get(roomDir)?.sessionIds.includes(id) ?? false;
    const archiveSession = id => inWorkspace(id) || seededSessionIds.has(id);
    const lifeOptions = {
      worldDir,
      roomDir,
      diaryDir,
      wikiDir,
      noteFile,
      selfFile,
      schedule: () => ({ review: '23:00', wake: '09:00' }),
      timeZone,
      alarmFile,
    };

    const notes = createNotes({
      file: noteFile,
      timeZone,
      retire: lines => store.retireNotes(lines),
      now: () => clockDate,
    });
    const memoryService = createMemory({
      store: store.memory,
      timeZone,
      sources: { diaryDir, wikiDir },
      visible: id => archiveSession(id),
      now: () => clockDate,
    });

    world = createWorldRuntime(
      ctx,
      { ...config, selfFile },
      store,
      {
        prompt: {
          file: worldPromptFile,
          persona: personaFile,
          conversationsDir: join(worldDir, 'conversations'),
          names: worldNames(config),
          memoryTools: true,
          wikiDir,
          noteFile,
          life: lifeOptions,
        },
        names: () => worldNames(config),
        isHome: id => life?.isHome(id) ?? id === 'home-0',
        archiveSession,
        inWorkspace,
        memory: memoryService,
        notes,
      },
      () => DEFAULT_MEMORY_BLOCK,
      () => 24,
      () => clockMs,
    );

    const lifeStore = createLifeStore(worldDir, timeZone);
    life = createLifeRuntime({
      ctx,
      config,
      options: lifeOptions,
      store: lifeStore,
      host,
      clock: () => clockDate,
      timers: createLabTimers(),
      reflectionMode,
      inWorkspace,
    });

    const { agent: home } = await ctx.agents.create({
      sessionId: SessionId('home-0'),
      meta: { agentPreset: config.agentPreset, cwd: roomDir },
      agentOptions,
    });
    ctx.on('session/event', (session, event) => {
      if (session.id !== home.id) return;
      if (event.type === 'assistant/message') {
        if (activeStreamMetric) {
          stepMetricsBySeq.set(event.seq, activeStreamMetric);
          activeStreamMetric = null;
        }
      } else if (event.type === 'assistant/attempt') {
        activeStreamMetric = null;
      }
    });

    await world.start();
    await life.start();

    const alarmBeforeTurn = life.snapshot().alarm ?? null;
    const notesBefore = await notes.lines();
    const seqBefore = store.lastSequence();

    const startedAt = new Date().toISOString();
    const runStartMs = Date.now();
    home.followup(createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: testCase.prompt }],
    }));

    await home.whenIdle();
    await world.flush();
    await life.settled();
    const totalLatencyMs = Date.now() - runStartMs;
    const finishedAt = new Date().toISOString();

    const finalAlarm = life.snapshot().alarm ?? null;
    const notesAfter = await notes.lines();
    const notesAdded = notesAfter.slice(notesBefore.length);
    const archiveRows = store.readSince(seqBefore, 1000);
    const archiveAdditions = archiveRows.map(row => ({
      recordId: row.record.recordId,
      role: row.record.role,
      content: row.record.content,
      occurredAt: row.record.occurredAt,
    }));
    const archivePollutionCount = archiveAdditions.filter(
      r => r.content.includes('**收尾前的念头**') || r.content.includes('[客观状态]'),
    ).length;

    // Reconstruct per-step sequence from durable Session log.
    // Note: in dsh-agent-loop, `assistant/message` is appended before `tool/call` and `tool/result`
    // for that same step, so populate step entries first and attach tool calls afterward.
    const steps = [];
    const callsByStep = new Map();
    const callById = new Map();
    let inReflectionPhase = false;
    let reflectionTriggered = false;
    let reflectionCount = 0;
    let reflectionPromptHadStateBlock = false;
    let currentTriggerSource = 'user';
    let turnEndReason = null;

    for (let seq = 0; seq < home.session.seq; seq++) {
      const event = home.session.eventAt(SessionSeq(seq));
      if (!event) continue;

      if (event.type === 'user/message') {
        const src = event.data.source;
        if (src.kind === 'dsh-world-life' && src.reflection) {
          inReflectionPhase = true;
          reflectionTriggered = true;
          reflectionCount++;
          currentTriggerSource = 'dsh-world-life-reflection';
          const text = textOfBlocks(event.data.content);
          if (text.includes('[客观状态]')) reflectionPromptHadStateBlock = true;
        } else if (src.kind === 'user') {
          inReflectionPhase = false;
          currentTriggerSource = 'user';
        }
        continue;
      }

      if (event.type === 'tool/call') {
        const entry = {
          callId: String(event.data.callId),
          name: event.data.name,
          rawArguments: event.data.arguments,
          arguments: safeJsonParse(event.data.arguments),
          isError: false,
          result: undefined,
          stepIndex: event.data.step,
          isReflection: inReflectionPhase,
        };
        callById.set(entry.callId, entry);
        const list = callsByStep.get(event.data.step) ?? [];
        list.push(entry);
        callsByStep.set(event.data.step, list);
        continue;
      }

      if (event.type === 'tool/result') {
        const callId = String(event.data.message.toolCallId);
        const entry = callById.get(callId);
        if (entry) {
          entry.isError = Boolean(event.data.message.isError);
          entry.result = textOfBlocks(event.data.message.content);
        }
        continue;
      }

      if (event.type === 'assistant/message') {
        const metric = event.data.interrupted ? undefined : stepMetricsBySeq.get(event.seq);
        const finishReason = event.data.interrupted
          ? null
          : (metric?.finishReason ?? lastAssistantStreamChunk(event.data.stream, 'finish')?.reason ?? null);
        const assistantText = textOfBlocks(event.data.message.content).trim();
        const usage = event.data.usage ?? {};
        const hasToolBlocks = event.data.message.content.some(b => b.type === 'tool-call');
        steps.push({
          stepIndex: event.data.step,
          isReflection: inReflectionPhase,
          triggerSource: currentTriggerSource,
          assistantText,
          toolCalls: [],
          usage: {
            inputTokens: usage.inputTokens ?? 0,
            cacheReadTokens: usage.cacheReadTokens ?? 0,
            cacheWriteTokens: usage.cacheWriteTokens ?? 0,
            outputTokens: usage.outputTokens ?? 0,
          },
          finishReason,
          latencyMs: metric?.stepLatencyMs ?? 0,
        });
        if (hasToolBlocks) {
          currentTriggerSource = inReflectionPhase ? 'dsh-world-life-reflection-tool' : 'tool-continuation';
        }
        continue;
      }

      if (event.type === 'turn/end') {
        turnEndReason = event.data.reason;
      }
    }

    for (const step of steps) {
      step.toolCalls = callsByStep.get(step.stepIndex) ?? [];
    }

    const firstPhaseText = steps.filter(s => !s.isReflection).map(s => s.assistantText).filter(Boolean).join('\n').trim();
    const reflectionText = steps.filter(s => s.isReflection).map(s => s.assistantText).filter(Boolean).join('\n').trim();
    const finalReplyText = [firstPhaseText, reflectionText].filter(Boolean).join('\n').trim();
    const allToolCalls = steps.flatMap(s => s.toolCalls);

    const trace = {
      schemaVersion: 1,
      arm,
      reflectionMode,
      caseId: testCase.id,
      category: testCase.category,
      kind: testCase.kind,
      runIndex,
      prompt: testCase.prompt,
      startedAt,
      finishedAt,
      totalLatencyMs,
      turnEndReason,
      errors,
      reflectionTriggered,
      reflectionCount,
      reflectionPromptHadStateBlock,
      ghostBubble: false,
      steps,
      allToolCalls,
      firstPhaseText,
      reflectionText,
      finalReplyText,
      initialAlarm: testCase.initialAlarm ?? null,
      alarmBeforeTurn,
      finalAlarm,
      notesBefore,
      notesAfter,
      notesAdded,
      archiveAdditions,
      archivePollutionCount,
    };

    const evaluated = evaluateTrace(trace, testCase);
    trace.ghostBubble = evaluated.ghostBubble;

    const tracesDir = join(outDir, 'traces', arm);
    mkdirSync(tracesDir, { recursive: true });
    const traceFile = join(tracesDir, `${testCase.id}-run${runIndex}.json`);
    writeFileSync(traceFile, JSON.stringify(trace, null, 2), 'utf8');

    return { trace, traceFile };
  } finally {
    try { life?.stop(); } catch { /* ignore */ }
    try { await world?.stop(); } catch { /* ignore */ }
    try { store?.close(); } catch { /* ignore */ }
    try { await ctx?.fiber?.dispose(); } catch { /* ignore */ }
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Run a full experiment suite across arms and repeated runs, writing traces and summary reports.
 */
export async function runSuite({
  suite = 'smoke',
  arms = ['B', 'C', 'D'],
  runs = 1,
  caseFilter = [],
  adapter,
  outDir = join(process.cwd(), '.host', 'reflection-lab', new Date().toISOString().replace(/[:.]/g, '-')),
  provider = 'deepseek',
  model = DEFAULT_DEEPSEEK_MODEL,
  maxTokens,
  resume = false,
  onProgress,
}) {
  const allCases = SUITES[suite];
  if (!allCases) {
    throw new Error(`Unknown suite "${suite}". Available suites: ${Object.keys(SUITES).join(', ')}`);
  }

  const cases = caseFilter.length
    ? allCases.filter(c => caseFilter.includes(c.id))
    : allCases;
  if (!cases.length) {
    throw new Error(`No cases matched filter (${caseFilter.join(', ')}) in suite "${suite}"`);
  }

  const traces = [];
  for (const arm of arms) {
    for (const testCase of cases) {
      for (let runIndex = 0; runIndex < runs; runIndex++) {
        const existingFile = join(outDir, 'traces', arm, `${testCase.id}-run${runIndex}.json`);
        if (resume && existsSync(existingFile)) {
          try {
            const existing = JSON.parse(readFileSync(existingFile, 'utf8'));
            if (existing && typeof existing === 'object' && typeof existing.caseId === 'string') {
              traces.push(existing);
              onProgress?.({ arm, caseId: testCase.id, runIndex, trace: existing, traceFile: existingFile, skipped: true });
              continue;
            }
          } catch {
            // Re-run corrupt or partially written trace files.
          }
        }
        const { trace, traceFile } = await runCase({
          arm,
          testCase,
          runIndex,
          adapter,
          outDir,
          provider,
          model,
          maxTokens,
        });
        traces.push(trace);
        onProgress?.({ arm, caseId: testCase.id, runIndex, trace, traceFile, skipped: false });
      }
    }
  }

  const casesById = new Map(allCases.map(c => [c.id, c]));
  const summary = scoreTraces(traces, casesById);
  const reportMd = formatMarkdownReport(summary);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  writeFileSync(join(outDir, 'summary.md'), reportMd + '\n', 'utf8');

  return { outDir, traces, summary, reportMd };
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    suite: 'smoke',
    arms: ['B', 'C', 'D'],
    runs: 1,
    caseFilter: [],
    outDir: join(process.cwd(), '.host', 'reflection-lab', new Date().toISOString().replace(/[:.]/g, '-')),
    model: DEFAULT_DEEPSEEK_MODEL,
    baseUrl: DEFAULT_DEEPSEEK_ANTHROPIC_URL,
    resume: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--suite') {
      opts.suite = argv[++i] ?? '';
    } else if (arg === '--arms') {
      const collected = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        for (const part of argv[++i].split(',')) {
          if (part.trim()) collected.push(part.trim().toUpperCase());
        }
      }
      if (collected.length) opts.arms = collected;
    } else if (arg === '--runs') {
      const rawRuns = argv[++i] ?? '';
      const parsedRuns = Number(rawRuns);
      if (!Number.isInteger(parsedRuns) || parsedRuns < 1) {
        throw new Error(`Invalid --runs value "${rawRuns}". Expected a positive integer.`);
      }
      opts.runs = parsedRuns;
    } else if (arg === '--case') {
      const raw = argv[++i] ?? '';
      for (const part of raw.split(',')) {
        if (part.trim()) opts.caseFilter.push(part.trim());
      }
    } else if (arg === '--out') {
      opts.outDir = argv[++i] ?? opts.outDir;
    } else if (arg === '--model') {
      opts.model = argv[++i] ?? opts.model;
    } else if (arg === '--base-url') {
      opts.baseUrl = argv[++i] ?? opts.baseUrl;
    } else if (arg === '--resume') {
      opts.resume = true;
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/reflection-lab/runner.mjs [--suite smoke|full] [--arms B C D] [--runs <n>] [--case <id,...>] [--out <dir>] [--model <id>] [--base-url <url>] [--resume]');
    return;
  }
  if (!(opts.suite in SUITES)) {
    throw new Error(`Unknown suite "${opts.suite}". Available suites: ${Object.keys(SUITES).join(', ')}`);
  }
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    throw new Error('DEEPSEEK_API_KEY environment variable is required to run live experiments.');
  }

  const adapter = createDeepSeekAdapter({
    apiKey,
    baseUrl: opts.baseUrl,
    model: opts.model,
  });

  const result = await runSuite({
    suite: opts.suite,
    arms: opts.arms,
    runs: opts.runs,
    caseFilter: opts.caseFilter,
    adapter,
    outDir: opts.outDir,
    model: opts.model,
    resume: opts.resume,
    onProgress: ({ arm, caseId, runIndex, trace, skipped }) => {
      if (skipped) {
        console.log(`[${arm}] ${caseId}#${runIndex} (skipped, existing trace)`);
        return;
      }
      const refl = trace.reflectionTriggered ? (trace.reflectionPromptHadStateBlock ? 'reflect+state' : 'reflect') : 'no-reflect';
      console.log(`[${arm}] ${caseId}#${runIndex} (${refl}, ${trace.totalLatencyMs}ms, tools=${trace.allToolCalls.map(t => t.name).join(',') || 'none'})`);
    },
  });

  console.log('');
  console.log(result.reportMd);
  console.log(`\nArtifacts written to: ${result.outDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}
