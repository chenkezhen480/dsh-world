import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { LifeOptions } from './life/types.ts';
import { DEFAULT_SELF_MAX_CHARS } from './self.ts';

/** The template shipped with the plugin; a `world-prompt.md` in the world directory replaces it. */
export const DEFAULT_TEMPLATE_FILE = fileURLToPath(new URL('../templates/world-prompt.md', import.meta.url));

export interface WorldNames { companion: string; partner: string }
export interface WorldSelfPrompt { file: string; maxChars?: number }
export const DEFAULT_PARTNER_NAME = 'TA';
/** No name is assumed for either side. */
export function worldNames(config: { companionName?: string; partnerName?: string }): WorldNames {
  return { companion: config.companionName?.trim() || 'TA', partner: config.partnerName?.trim() || DEFAULT_PARTNER_NAME };
}
export const homeTitle = (names: WorldNames) => `${names.companion}的家`;
/** Her room as a workspace in the host's sidebar. */
export const roomTitle = (names: WorldNames) => `${names.companion}的房间`;

export interface WorldPrompt {
  /** Her template, when present; the shipped default otherwise. */
  file?: string;
  /** Her layered persona (`persona.md`), placed after the world prompt when written. */
  persona?: string;
  /** Where the daily exports of her archive are (`<world>/conversations`). */
  conversationsDir?: string;
  names: WorldNames;
  /** Present when the life line runs: room, diary, world line, ask-first rules. */
  life?: LifeOptions;
  /** The memory_find and memory_read tools are on her sessions. */
  memoryTools?: boolean;
  /** Her wiki's folder (`<room>/认识`): what it is for and when she writes a page. */
  wikiDir?: string;
  /** Her notes (`<room>/note.md`): what to note, and that the newest are read to her. */
  noteFile?: string;
}
export interface TemplateRead { text: string; error?: string }
/** Never throws: a template that cannot be read falls back to the shipped one and says why. */
export function readTemplate(file: string | undefined): TemplateRead {
  if (file && existsSync(file)) {
    try { return { text: readFileSync(file, 'utf8').trim() }; }
    catch (error) { return { text: readFileSync(DEFAULT_TEMPLATE_FILE, 'utf8'), error: `世界提示词模板 ${file} 读不了，先用默认模板：${error instanceof Error ? error.message : String(error)}` }; }
  }
  return { text: readFileSync(DEFAULT_TEMPLATE_FILE, 'utf8') };
}

const section = /\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}/;
/**
 * A small Mustache subset: `{{#flag}}…{{/flag}}` keeps its body when the flag is on, `{{^flag}}…{{/flag}}`
 * when it is off (different flags may nest), and `{{name}}` is replaced in one pass, so values such as her
 * 「我」 are never scanned for tags themselves. Unknown names stay as written.
 */
export function renderTemplate(template: string, flags: Record<string, boolean>, values: Record<string, string>): string {
  let text = template.replace(/\r\n?/g, '\n');
  for (let match = section.exec(text); match; match = section.exec(text)) {
    const [whole, kind, flag, body] = match as unknown as [string, '#' | '^', string, string];
    text = text.replace(whole, () => (kind === '#') === Boolean(flags[flag]) ? body : '');
  }
  return text.replace(/\{\{(\w+)\}\}/g, (tag, name: string) => values[name] ?? tag).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * The one world prompt every world session carries in its system prompt. `template` and `self` are read when a session
 * opens, after a compaction or a cold return, or on the console's apply, never on save, so the cached prefix stays. The
 * world line's tools live in the home alone; the template tells other sessions where to find them.
 */
export function renderWorldPrompt(prompt: WorldPrompt, template: string, self: WorldSelfPrompt | undefined, home: boolean): string {
  const { life, names } = prompt;
  const selfMaxChars = self?.maxChars ?? DEFAULT_SELF_MAX_CHARS;
  if (self) {
    // Older custom templates can still contain the exact shipped size rule.
    template = template.replace('每段 800 字以内，全篇 5000 字以内', '全篇 {{selfMaxChars}} 字以内（最多读前 {{selfMaxChars}} 字）');
  }
  // Older copies of the world line can still name the retired notification tool.
  template = template
    .replace(/^[ \t]*[-*] 想找\{\{partner\}\}(?:（[^）\r\n]*）)?，就在这里(?:把话说出来|直接说)，再用 reach\\?_out (?:把这句话送到|送到)\{\{partner\}\}面前。\r?\n/gm, '')
    .replace(/；找\{\{partner\}\}（reach\\?_out）只有家里能用。/g, '。');
  // Clear the legacy {{self}} slot: the assembly places her self-description as its own part.
  // The switches below mirror what the shipped template used to branch on. A world's own template may still carry
  // them, so they stay supplied even where the shipped one no longer asks.
  const rendered = renderTemplate(template, { life: Boolean(life), home, selfFile: Boolean(self), conversationsDir: Boolean(prompt.conversationsDir), memoryTools: Boolean(prompt.memoryTools), wikiDir: Boolean(prompt.wikiDir), noteFile: Boolean(prompt.noteFile) }, {
    name: names.companion, partner: names.partner, homeTitle: homeTitle(names), selfFile: self?.file ?? '', self: '', selfMaxChars: String(selfMaxChars), conversationsDir: prompt.conversationsDir ?? '', wikiDir: prompt.wikiDir ?? '', noteFile: prompt.noteFile ?? '',
    ...(life ? { roomDir: life.roomDir, diaryDir: life.diaryDir, fallbackWakeTime: life.schedule().wake } : {}),
  });
  // Only when memoryTools is explicitly false (master memory switch off) omit the shipped memory guide;
  // strip after mustache rendering so conditional tags wrapping neighbouring sections stay balanced.
  return prompt.memoryTools === false
    ? rendered.replace(/^## 我的记忆\n[\s\S]*?(?=^## |$(?!\n))/m, '').replace(/\n{3,}/g, '\n\n').trim()
    : rendered;
}
