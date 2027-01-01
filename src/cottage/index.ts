import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ElsewhereSource } from 'dsh-world-core/internal/elsewhere';
import { durableWrite } from 'dsh-world-core/internal/life/lifeStore';
import { act, changeWeather, describe, describePlace, goTo, newCottage, news, readCottage, cottageView, actionNames, type Layout, type CottageState, type Weather } from './life.ts';

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

/** The room package's places and land, read from where it is installed (it is not part of this plugin). */
export async function loadLayout(roomDir: string): Promise<Layout> {
  const layout = await import(pathToFileURL(join(roomDir, 'js', 'places.js')).href) as Layout;
  if (!layout.PLACES || typeof layout.chunkOf !== 'function' || typeof layout.chunkKey !== 'function' || !Number.isSafeInteger(layout.GENERATOR)) {
    throw new Error('装着的小屋包里没有她要用的地方和土地（js/places.js）');
  }
  return layout;
}

function toolNote(partner: string, layout: Layout): string {
  const catalog = layout.FURNITURE;
  return `Interact with the cottage and yard; ${partner} can see your location, cooking, laundry, and crops in the console cottage view. `
    + 'Set action to: look (check current place, surroundings, activities, and reachable places) | '
    + `go (use a place from look, such as 厨房, ${catalog ? '餐桌 or 画桌' : '餐桌'}, 扶手椅, 书桌, 床上, 窗边, 菜圃, 晾衣绳, 院门口) | `
    + `do (go to the matching place first, then set do to one of: ${actionNames(layout).join(', ')}; pass what for cooking dish or crop name). `
    + (catalog ? `Indoors, do=换桌子 with what=${Object.values(catalog.tables).join('、')}. At 画桌, do=换画 with what=${Object.values(catalog.pictures).join('、')}. The computer desk stays put. ` : '')
    + 'Cooking, drying laundry, and growing crops take time; updates appear in 「别处的动静」 when awake next, without waking you—set plan_next yourself to return on time.';
}

/**
 * Her life in the cottage, for her home only: `<world>/cottage.json` holds where she is, what is cooking, drying and
 * growing, what she changed in the yard and the weather; the land itself is made again from its seed. Nothing runs on a timer:
 * what became ready is worked out from the time whenever she or the console looks.
 */
export function createCottageModule(deps: { worldDir: string; layout: Layout; timeZone: string; partner(): string; isHome(sessionId: string): boolean; now?(): number }) {
  const ACTION_NAMES = actionNames(deps.layout);
  const file = join(deps.worldDir, 'cottage.json'), now = deps.now ?? Date.now;
  let state: CottageState;
  if (existsSync(file)) {
    // A broken/current file is refused (and left as it was); a generator-1 file is migrated in place:
    // seed and layout-independent life are kept, while the old place and yard changes are dropped.
    const stored = readCottage(JSON.parse(readFileSync(file, 'utf8')), deps.layout, now());
    state = stored.migrated ? save(stored.state) : stored.state;
  } else {
    state = save(newCottage(randomInt(1, 2 ** 31), deps.layout, now()));
  }

  function save(next: CottageState): CottageState {
    durableWrite(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }
  function change(done: { state: CottageState; text: string }): string {
    if (done.state !== state) state = save(done.state);
    return done.text;
  }

  const tool: ToolDefinition = defineTool({
    name: 'cottage', description: toolNote(deps.partner(), deps.layout), output,
    parameters: { action: { type: 'string', required: true }, place: { type: 'string' }, do: { type: 'string' }, what: { type: 'string' } },
    execute: async ({ action, place, do: deed, what }) => {
      const text = (value: unknown) => typeof value === 'string' ? value : '';
      switch (action) {
        case 'look': return describe(state, deps.layout, now(), deps.timeZone);
        case 'go': if (!text(place).trim()) throw new Error('go 要写 place'); return change(goTo(state, deps.layout, text(place), now()));
        case 'do': if (!text(deed).trim()) throw new Error(`do 要写做什么：${ACTION_NAMES.join('、')}`); return change(act(state, deps.layout, text(deed), text(what), now()));
        default: throw new Error('action 只能是 look、go 或 do');
      }
    },
  });

  // Told at home only: that is where her cottage tool is.
  const elsewhere: ElsewhereSource = { look: '小屋用 cottage look 看', news: (at, session) => deps.isHome(session.id) ? news(state, at.getTime()) : [] };
  return {
    /** Her tools while the module runs (the tool registry keeps them to her world). */
    tools: () => [tool],
    elsewhere,
    view: () => cottageView(state, now()),
    alarmFacts: (at: Date) => describePlace(state, deps.layout, at.getTime(), deps.timeZone),
    /** Her partner sets the weather from the console. */
    setWeather(kind: Weather): void { change({ state: changeWeather(state, kind, now()), text: '' }); },
  };
}
export type CottageModule = ReturnType<typeof createCottageModule>;
