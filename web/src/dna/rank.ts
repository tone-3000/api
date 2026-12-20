import { keys, type Metric } from './probes.ts';
import type { Result } from './render';

// A pin is a constraint, never another candidate. Of the responses that
// move far enough to change a displayed tenth of a dB, prefer the closest
// on the other three dimensions. All are in dB, weighted equally.
export function rank(rows: Result[], query: string, key: Metric, more: boolean, pin?: Result) {
  function distance(row: Result) {
    if (!pin) return 0;
    return keys.reduce((sum, k) =>
      k === key ? sum : sum + (pin.scores[k] - row.scores[k]) ** 2, 0);
  }
  const direction = more ? 1 : -1;
  return rows.filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()))
    .filter(row => !pin || direction * (row.scores[key] - pin.scores[key]) >= 0.1)
    .sort((a, b) => distance(a) - distance(b) || direction * (b.scores[key] - a.scores[key]));
}
