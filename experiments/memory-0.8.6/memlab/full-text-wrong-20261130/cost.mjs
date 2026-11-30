const HOUR = 3_600_000;
// The simulated session clock changes the plugin's estimate. Convert back to the actual billing time.
export function peakEnds(realMs) {
  const beijing = new Date(realMs + 8 * HOUR);
  const hour = beijing.getUTCHours(), weekday = beijing.getUTCDay();
  if (weekday === 0 || weekday === 6) return undefined;
  const endHour = hour >= 9 && hour < 12 ? 12 : hour >= 14 && hour < 18 ? 18 : undefined;
  if (endHour !== undefined) return Math.floor(realMs / HOUR) * HOUR + (endHour - hour) * HOUR;
}
export function tokenCost({ hit, miss, out }, realMs) {
  return ((hit ?? 0) * 0.02 + (miss ?? 0) + (out ?? 0) * 4) * (peakEnds(realMs) ? 2 : 1) / 1_000_000;
}
export const sampleCost = result => (result.spend ?? []).reduce(
  (sum, turn) => sum + tokenCost(turn, Date.parse(turn.at) - result.offsetMs), 0,
);
