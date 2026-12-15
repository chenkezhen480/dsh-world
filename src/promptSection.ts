import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Session } from '@deepseek-ai/dsh-session';
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt';
import { readPersona, renderPersona } from './persona.ts';
import { DEFAULT_SELF_MAX_CHARS, renderSelf } from './self.ts';
import { belongsToWorld, inWorld } from './sourceArchive.ts';
import type { WorldConfig } from './types.ts';
import { readTemplate, renderWorldPrompt, type WorldNames, type WorldPrompt, type WorldSelfPrompt } from './worldPrompt.ts';
import { syncBetweenSteps } from './worldScope.ts';
import { CUA_PROMPT_SECTION, officialCuaToolFor } from './ecosystem/computer/cua.ts';

// The complete prompt uses DSH's section name, so the request guard reads ownership from the assembly context.
export type WorldPromptAssemblies = WeakMap<AssembleContext, { worldId: string; token: symbol; text: string; renderedText?: string }>;
const promptSlots = new WeakMap<Agent, () => void>();
const PERSONA_SECTION = 'deployment:persona-prefix';

/**
 * Whether this host's `system-prompt` supports incremental per-section retirement (`retire: true`).
 * DSH 0.3 attaches numeric `order` onto assembled sections and consumes `retire` in `assembleSystemAdmission`;
 * DSH 0.2.x concatenates all returned sections as plain text and ignores `retire`.
 */
function supportsIncrementalPromptRetire(section: { order?: unknown }): boolean {
  return typeof section.order === 'number';
}

export interface WorldPromptSource {
  prompt: WorldPrompt; isHome(sessionId: string): boolean; archiveSession?(sessionId: string): boolean;
  promptAssemblies?: WorldPromptAssemblies;
  /** Resolved with the persona, so a rename appears in both parts of the prompt together. */
  names?(): WorldNames;
  /** Her room's workspace; her world and persona reach only its sessions. Absent, every session of hers. */
  inWorkspace?(sessionId: string): boolean;
  /** Whether DSH's official Computer Use prompt section (`computer-use:dsh-cua`) is allowed through for this agent. */
  allowOfficialCua?(agent: Agent): boolean;
  /** Additional tool guard applied to all world sessions (e.g. official CUA access control). */
  toolGuard?: import('@deepseek-ai/dsh-tools').ToolGuard;
  /** Long-term memory; its two tools are registered on world sessions. */
  memory?: import('./memory.ts').MemoryService;
  /** Her own cues for first-step automatic memory lookup. */
  recallTriggers?: import('./memoryRecall.ts').RecallTriggers;
  /** Her notes (`note.md`): the newest lead her memory block, and note_add is registered beside the memory tools. */
  notes?: import('./notes.ts').Notes;
  /** News from where she is not, told to her world sessions. */
  elsewhere?: import('./elsewhere.ts').Elsewhere;
  /** Optional console text, read at the first step of a conversation turn. */
  turnPrompt?(): string;
  /** Her pending alarm as the plugin writes it, read at each turn's first step; absent or undefined, nothing is said. */
  alarmState?(): string | undefined;
  /** Read with the self file whenever the prompt is refreshed. */
  selfMaxChars?(): number;
  /** Her partner's own accounts on other apps (`channel:id`), so her memory says it was them. */
  partnerAccounts?(): ReadonlySet<string>;
}
/** Her persona, template and 「我」 as last read for one session. */
interface Sources { persona: string; names: WorldNames; template: string; self?: WorldSelfPrompt & { text: string } }
interface Entry { text?: string; sources?: Sources; reload: boolean; restart: boolean; disposeSync: () => void; disposePrompt?: () => void }

/** Replace the system prompt only for this world's preset and workspace. */
export function createPromptSections(config: WorldConfig, world: WorldPromptSource, token: symbol, deps: { logger: { warn(...args: unknown[]): void } }) {
  const entries = new Map<Agent, Entry>();
  const agents = new WeakMap<Session, Agent>();
  function readSources(): Sources {
    const template = readTemplate(world.prompt.file);
    const maxChars = world.selfMaxChars?.() ?? config.selfMaxChars ?? DEFAULT_SELF_MAX_CHARS;
    if (template.error) deps.logger.warn(`dsh-world: ${template.error}`);
    return {
      persona: world.prompt.persona ? renderPersona(readPersona(world.prompt.persona)) : '',
      names: world.names?.() ?? world.prompt.names,
      template: template.text,
      ...(config.selfFile ? { self: { file: config.selfFile, text: renderSelf(config.selfFile, maxChars), maxChars } } : {}),
    };
  }
  /**
   * Her files are read when the session opens or enters her workspace, and again only when `refresh` asks (after a
   * compaction, a cold session's return, or the console's apply). The prompt sits at the head of every request, so
   * re-reading it on each save would make the provider bill the whole conversation again after every edit she makes.
   */
  function render(agent: Agent, entry: Entry): string {
    if (!entry.sources || entry.reload) { entry.sources = readSources(); entry.reload = false; }
    const { persona, names, template, self } = entry.sources;
    const body = renderWorldPrompt({ ...world.prompt, names }, template, self, world.isHome(agent.id));
    // Her self-description leads, followed by the world prompt and the base persona.
    return [self?.text, body, persona].filter(Boolean).join('\n\n');
  }

  function sync(agent: Agent, entry: Entry): void {
    const active = inWorld(agent.session, config, world.inWorkspace);
    if (active === Boolean(entry.disposePrompt)) return;
    if (!active) { entry.disposePrompt?.(); return; }

    // A session moving between worlds can reach the new world's listener before the old one.
    promptSlots.get(agent)?.();
    const prompt = agent.ctx.systemPrompt;
    // Shadow the preset's persona slot without `complete: true`: this overrides `minimal`'s complete flag while
    // letting our scoped `system-prompt/assemble` filter keep the prompt isolated and still pass through
    // `computer-use:dsh-cua` incrementally on DSH 0.3 without breaking prefix KV caching.
    const disposeSection = prompt.section({
      name: PERSONA_SECTION,
      order: prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
      interpolate: false,
      text: context => {
        const text = render(agent, entry);
        world.promptAssemblies?.set(context, { worldId: config.worldId, token, text });
        if (text !== entry.text) { entry.text = text; entry.restart = true; }
        return text;
      },
    });
    const disposeFilter = agent.ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const result = await next();
      if (context.agent !== agent) return result;
      // Only pass through official CUA instructions when both allowed by the world AND an official CUA tool
      // is actually exposed to this agent (guards against global provider vs preset mismatch on 0.2.2/custom presets).
      const allowCua = world.allowOfficialCua?.(agent) === true && officialCuaToolFor(agent) !== undefined;
      const sections = result.sections.flatMap(section => {
        if (section.name === PERSONA_SECTION) return [section];
        const extended = section as typeof section & { order?: number; retire?: true };
        const supportsRetire = supportsIncrementalPromptRetire(extended);
        if (section.name === CUA_PROMPT_SECTION) {
          if (extended.retire) return supportsRetire ? [section] : [];
          if (allowCua) return [section];
          // On DSH 0.3, mark disallowed CUA instructions as retired so a previously admitted section is retired cleanly;
          // if never admitted in this session, DSH's admission layer drops the retirement at zero cost.
          return supportsRetire
            ? [{ ...extended, text: 'The CUA instructions no longer apply.', interpolate: false, retire: true }]
            : [];
        }
        // Any other host section is dropped on 0.2.x, or converted to a retirement on 0.3.x so sections admitted
        // before entering the world are cleanly retired while never-admitted sections are silently ignored.
        if (!supportsRetire) return [];
        if (extended.retire) return [section];
        return [{ ...extended, text: `The earlier instructions from ${section.name} no longer apply.`, interpolate: false, retire: true }];
      });
      const existing = world.promptAssemblies?.get(context);
      if (existing) {
        const renderedText = sections
          .filter(section => !(section as { retire?: boolean }).retire && section.text.length > 0)
          .map(section => section.text)
          .join('\n\n');
        world.promptAssemblies?.set(context, { ...existing, renderedText });
      }
      return { ...result, sections };
    });
    entry.restart = true;
    const release = () => {
      disposeFilter();
      disposeSection();
      entry.restart = true;
      promptSlots.delete(agent);
      delete entry.disposePrompt;
      delete entry.sources; // read afresh when the session comes back into her workspace
    };
    entry.disposePrompt = release;
    promptSlots.set(agent, release);
  }
  function forget(agent: Agent): void {
    const entry = entries.get(agent);
    if (!entry) return;
    entry.disposeSync();
    entry.disposePrompt?.();
    entries.delete(agent);
    if (agents.get(agent.session) === agent) agents.delete(agent.session);
  }
  return {
    add(agent: Agent): void {
      if (entries.has(agent) || !belongsToWorld(agent.session, config)) return;
      // The host captures complete sections before assembly listeners and restores them afterwards.
      const entry: Entry = { reload: false, restart: false, disposeSync: syncBetweenSteps(agent.ctx, current => {
        if (current === agent) sync(agent, entry);
      }) };
      entries.set(agent, entry); agents.set(agent.session, agent);
      sync(agent, entry);
    },
    active(session: Session): boolean {
      const agent = agents.get(session);
      return !!(agent && entries.get(agent)?.disposePrompt);
    },
    /** On in-history routes, start a new series to replace the old prompt instead of appending to it. */
    takeRestart(session: Session): boolean {
      const agent = agents.get(session); const entry = agent && entries.get(agent);
      if (!entry?.restart) return false;
      entry.restart = false;
      return true;
    },
    /** Her files are read again at the next assembly; one that already ran keeps what it read. */
    refresh(session: Session): void {
      const agent = agents.get(session); const entry = agent && entries.get(agent);
      if (entry?.disposePrompt) entry.reload = true;
    },
    forget,
    clear(): void {
      for (const agent of entries.keys()) forget(agent);
    },
  };
}
