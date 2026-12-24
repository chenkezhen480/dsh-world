import type { WorldConfig } from 'dsh-world-core/internal/types';
import { readJsonState, writeJsonState } from '../qq-native/jsonFile.ts';

type Channel = NonNullable<NonNullable<WorldConfig['cfc']>['proactiveChannel']>;
export type ChannelChoice = Channel | 'inherit';

export function isChannelChoice(value: unknown): value is ChannelChoice {
  return value === 'inherit' || value === 'room' || value === 'qq' || value === 'wechat';
}

/** One policy per world. Keep the plugin config intact and let the controller re-read it on each wake. */
export function createCfcChannel(base: WorldConfig['cfc']) {
  let choice: ChannelChoice = 'inherit';
  let file: string | undefined;
  const current = (): Channel => choice === 'inherit' ? base?.proactiveChannel ?? 'room' : choice;
  return {
    config: { ...base, get proactiveChannel() { return current(); } },
    current,
    load(path: string): boolean {
      const state = readJsonState(path, isChannelChoice);
      // A damaged preference must not silently enable an external destination.
      file = state.ok ? path : undefined;
      choice = !state.ok ? 'room' : state.found ? state.data : 'inherit';
      return state.ok;
    },
    status: () => ({ cfcChannel: choice, cfcDestination: current(), cfcReadOnly: !file }),
    set(next: ChannelChoice) {
      if (!file || !isChannelChoice(next)) throw new Error('主动表达渠道设置不可写');
      try { writeJsonState(file, next); }
      catch { throw new Error('主动表达渠道保存失败，原设置未变'); }
      choice = next;
    },
  };
}
