import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ElsewhereSource } from 'dsh-world-core/internal/elsewhere';
import { durableWrite } from 'dsh-world-core/internal/life/lifeStore';
import { act, changeWeather, describe, describePlace, goTo, newCottage, news, readCottage, cottageView, ACTION_NAMES, type Layout, type CottageState, type Weather } from './life.ts';

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

// Match the room observer's admission window and its three preceding deeds.
const ACTIVITY_MS = 20_000;
const animations: Record<string, string> = {
  做饭: 'cook', 吃饭: 'eat', 晾衣服: 'hang', 收衣服: 'collect',
  种菜: 'plant', 浇水: 'water', 收菜: 'harvest', 种花: 'flowers',
};
type Deed = { kind: string; spot: string; seq: number; until: number };

/** The room package's places and land, read from where it is installed (it is not part of this plugin). */
export async function loadLayout(roomDir: string): Promise<Layout> {
  const layout = await import(pathToFileURL(join(roomDir, 'js', 'places.js')).href) as Layout;
  if (!layout.PLACES || typeof layout.chunkOf !== 'function' || typeof layout.chunkKey !== 'function' || !Number.isSafeInteger(layout.GENERATOR)) {
    throw new Error('装着的小屋包里没有她要用的地方和土地（js/places.js）');
  }
  return layout;
}

function toolNote(partner: string): string {
  return `Interact with the cottage and yard; ${partner} can see your location, cooking, laundry, and crops in the console cottage view. `
    + 'Set action to: look (check current place, surroundings, activities, and reachable places) | '
    + 'go (set place to a Chinese location name such as 厨房, 餐桌, 扶手椅, 书桌, 床上, 窗边, 菜圃, 晾衣绳, 院门口) | '
    + `do (go to the matching place first, then set do to one of: ${ACTION_NAMES.join(', ')}; pass what for cooking dish or crop name). `
    + 'Cooking, drying laundry, and growing crops take time; updates appear in 「别处的动静」 when awake next, without waking you—set plan_next yourself to return on time.';
}

/**
 * Her life in the cottage, for her home only: `<world>/cottage.json` holds where she is, what is cooking, drying and
 * growing, what she changed in the yard and the weather; the land itself is made again from its seed. Nothing runs on a timer:
 * what became ready is worked out from the time whenever she or the console looks.
 */
export function createCottageModule(deps: { worldDir: string; layout: Layout; timeZone: string; partner(): string; isHome(sessionId: string): boolean; now?(): number }) {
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
  let seq = 0;
  let current: Deed | undefined;
  const recent: Deed[] = [];
  function change(done: { state: CottageState; text: string }, kind?: string): string {
    if (done.state === state) return done.text;
    const before = state.at;
    state = save(done.state);
    // Walking away ends the pose, but a second deed between polls may still follow the first.
    if (state.at !== before) current = undefined;
    if (kind) {
      current = { kind, spot: state.at, seq: ++seq, until: now() + ACTIVITY_MS };
      recent.push(current);
      if (recent.length > 4) recent.shift();
    }
    return done.text;
  }

  function activity(at: number): (Deed & { previous?: Deed[] }) | undefined {
    const last = current;
    if (!last || last.until <= at || last.until > at + ACTIVITY_MS) return;
    const previous = recent.slice(0, -1).filter(d => d.until > at && d.until <= last.until).map(d => ({ ...d }));
    return previous.length ? { ...last, previous } : { ...last };
  }

  const tool: ToolDefinition = defineTool({
    name: 'cottage', description: toolNote(deps.partner()), output,
    parameters: { action: { type: 'string', required: true }, place: { type: 'string' }, do: { type: 'string' }, what: { type: 'string' } },
    execute: async ({ action, place, do: deed, what }) => {
      const text = (value: unknown) => typeof value === 'string' ? value : '';
      switch (action) {
        case 'look': return describe(state, deps.layout, now(), deps.timeZone);
        case 'go': if (!text(place).trim()) throw new Error('go 要写 place'); return change(goTo(state, deps.layout, text(place), now()));
        case 'do': {
          const name = text(deed).trim();
          if (!name) throw new Error(`do 要写做什么：${ACTION_NAMES.join('、')}`);
          return change(act(state, deps.layout, name, text(what), now()), animations[name]);
        }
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
    view() {
      const at = now(), signal = activity(at);
      return { ...cottageView(state, at), ...(signal && { activity: signal }) };
    },
    alarmFacts: (at: Date) => describePlace(state, deps.layout, at.getTime(), deps.timeZone),
    /** Her partner sets the weather from the console. */
    setWeather(kind: Weather): void { change({ state: changeWeather(state, kind, now()), text: '' }); },
  };
}
export type CottageModule = ReturnType<typeof createCottageModule>;
