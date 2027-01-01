import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ElsewhereSource } from 'dsh-world-core/internal/elsewhere';
import { durableWrite } from 'dsh-world-core/internal/life/lifeStore';
import { act, weatherAt, describe, describePlace, goTo, newCottage, news, readCottage, cottageView, ACTION_NAMES, type Layout, type CottageState, type Weather } from './life.ts';

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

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
export function createCottageModule(deps: {
  worldDir: string; layout: Layout; timeZone: string; partner(): string; isHome(sessionId: string): boolean;
  now?(): number; onWeatherError?(error?: string): void;
}) {
  const file = join(deps.worldDir, 'cottage.json'), now = deps.now ?? Date.now;
  let weatherWriteFailed = false;
  let state: CottageState;
  if (existsSync(file)) {
    // A broken/current file is refused (and left as it was); a generator-1 file is migrated in place:
    // seed and layout-independent life are kept, while the old place and yard changes are dropped.
    const stored = readCottage(JSON.parse(readFileSync(file, 'utf8')), deps.layout, now());
    state = stored.migrated ? save(stored.state) : stored.state;
  } else {
    state = save(newCottage(randomInt(1, 2 ** 31), deps.layout, now()));
  }

  function observe(at: number, writing = false, choice?: Weather | 'simulated') {
    // A delayed alarm or clock adjustment cannot move a settled interval backwards.
    if (state.simulationFrom !== undefined || choice === 'simulated') {
      at = Math.max(at, state.simulationFrom ?? 0, Date.parse(state.since),
        state.weather ? Date.parse(state.weather.since) : 0, state.crop ? Date.parse(state.crop.countedAt) : 0);
    }
    const current = weatherAt(state, at, choice);
    if (current !== state) {
      try { state = save(current); }
      catch {
        if (!weatherWriteFailed) deps.onWeatherError?.('小屋天气存档失败');
        weatherWriteFailed = true;
        if (writing) throw new Error('小屋天气存档失败，未执行操作');
      }
    }
    return { current, at };
  }

  function save(next: CottageState): CottageState {
    durableWrite(file, `${JSON.stringify(next, null, 2)}\n`);
    if (weatherWriteFailed) {
      weatherWriteFailed = false;
      deps.onWeatherError?.();
    }
    return next;
  }
  function change(done: { state: CottageState; text: string }): string {
    if (done.state !== state) state = save(done.state);
    return done.text;
  }

  const tool: ToolDefinition = defineTool({
    name: 'cottage', description: toolNote(deps.partner()), output,
    parameters: { action: { type: 'string', required: true }, place: { type: 'string' }, do: { type: 'string' }, what: { type: 'string' } },
    execute: async ({ action, place, do: deed, what }) => {
      const text = (value: unknown) => typeof value === 'string' ? value : '';
      const { current, at } = observe(now(), action !== 'look');
      switch (action) {
        case 'look': return describe(current, deps.layout, at, deps.timeZone);
        case 'go': if (!text(place).trim()) throw new Error('go 要写 place'); return change(goTo(current, deps.layout, text(place), at));
        case 'do': if (!text(deed).trim()) throw new Error(`do 要写做什么：${ACTION_NAMES.join('、')}`); return change(act(current, deps.layout, text(deed), text(what), at));
        default: throw new Error('action 只能是 look、go 或 do');
      }
    },
  });

  // Told at home only: that is where her cottage tool is.
  const elsewhere: ElsewhereSource = {
    look: '小屋用 cottage look 看',
    news(date, session) {
      if (!deps.isHome(session.id)) return [];
      const { current, at } = observe(date.getTime());
      return news(current, at);
    },
  };
  return {
    /** Her tools while the module runs (the tool registry keeps them to her world). */
    tools: () => [tool],
    elsewhere,
    view() {
      const { current, at } = observe(now());
      return cottageView(current, at);
    },
    alarmFacts(date: Date) {
      const { current, at } = observe(date.getTime());
      return describePlace(current, deps.layout, at, deps.timeZone);
    },
    setWeather(choice: Weather | 'simulated'): void { observe(now(), true, choice); },
  };
}
export type CottageModule = ReturnType<typeof createCottageModule>;
