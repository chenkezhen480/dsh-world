import { existsSync, readFileSync, rmSync } from 'node:fs';
import { durableWrite } from './life/lifeStore.ts';
import { parseSections } from './life/messages.ts';

/** Her persona in layers, each a `## 名字` section of `<world>/persona.md`, filled in the world console. */
export const PERSONA_LAYERS = ['名字', '我是谁', '性格', '说话方式', '愿景', '补充'] as const;
export const LEGACY_PERSONA_IDENTITY = '她是谁';
export type PersonaLayer = typeof PERSONA_LAYERS[number];
export type Persona = Record<PersonaLayer, string>;

const storedLayer = (layer: PersonaLayer) => layer === '我是谁' ? LEGACY_PERSONA_IDENTITY : layer;
const STORED_LAYERS = PERSONA_LAYERS.map(storedLayer);

function readSections(text: string): Map<string, string> {
  const stored = parseSections(text, STORED_LAYERS);
  if (stored.has(LEGACY_PERSONA_IDENTITY)) return stored;

  // Earlier dev builds wrote the display label in the identity slot, before the other fields.
  // Recognize it there only. A heading with the same text inside another field stays in its body.
  for (const heading of text.matchAll(/^## (.+)$/gm)) {
    const layer = heading[1]!.trimEnd();
    if (layer === '我是谁') {
      const normalized = `${text.slice(0, heading.index)}## ${LEGACY_PERSONA_IDENTITY}${text.slice(heading.index + heading[0].length)}`;
      return parseSections(normalized, STORED_LAYERS);
    }
    if (layer !== '名字' && STORED_LAYERS.some(name => name === layer)) break;
  }
  return stored;
}

/** Missing or unreadable means not written yet: every layer empty. */
export function readPersona(file: string): Persona {
  let sections = new Map<string, string>();
  try { if (existsSync(file)) sections = readSections(readFileSync(file, 'utf8')); } catch { /* treated as not written */ }
  // The name also goes into channel metadata, so a custom heading cannot be part of it.
  const name = sections.get('名字') ?? '';
  const customHeading = name.search(/^## .+/m);
  if (customHeading >= 0) {
    sections.set('名字', name.slice(0, customHeading).trimEnd());
    sections.set('补充', [name.slice(customHeading), sections.get('补充')].filter(Boolean).join('\n\n'));
  }
  return Object.fromEntries(PERSONA_LAYERS.map(layer => [layer, sections.get(storedLayer(layer)) ?? ''])) as Persona;
}
/** Only layers with text are kept; a persona with none removes the file. */
export function writePersona(file: string, persona: Partial<Persona>): void {
  const kept = PERSONA_LAYERS.flatMap(layer => { const text = persona[layer]?.trim(); return text ? [`## ${storedLayer(layer)}\n${text}`] : []; });
  if (kept.length) durableWrite(file, `${kept.join('\n\n')}\n`); else rmSync(file, { force: true });
}
/** The persona in her own voice; empty when nothing is written. */
export function renderPersona(persona: Persona): string {
  const opening = [persona.名字 ? `我是${persona.名字}。` : '', persona.我是谁].filter(Boolean).join('');
  const layers = (['性格', '说话方式', '愿景'] as const).flatMap(layer => persona[layer] ? [`# ${layer}\n${persona[layer]}`] : []);
  const supplement = persona.补充 ? (/^#\s/.test(persona.补充) ? persona.补充 : `# 补充\n${persona.补充}`) : '';
  return [opening, ...layers, supplement].filter(Boolean).join('\n\n');
}
