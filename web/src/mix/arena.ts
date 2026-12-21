import { checkStage, readRig } from './files.ts';

export const maxEntries = 64;

export function checkEntries(entries: File[]) {
  if (entries.length < 2 || entries.length > maxEntries) {
    throw new Error('Choose between 2 and ' + maxEntries + ' files together.');
  }
  for (const file of entries) {
    if (/\.mix\.json$/i.test(file.name)) {
      if (!file.size || file.size > 18 * 1024 * 1024) throw new Error('Saved rigs must be 1 byte to 18 MiB.');
    } else {
      checkStage(file, 'nam');
    }
  }
}

// Keep file handles in the draw. Only expand embedded models for the current heat.
export async function openEntry(file: File) {
  if (!/\.mix\.json$/i.test(file.name)) return { first: file };
  try {
    return await readRig(file);
  } catch {
    throw new Error(file.name + ' is not a valid .mix.json rig.');
  }
}

export function shuffled<T>(items: T[]) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export type Round = { number: number; heats: File[][]; winners: File[] };

// Distribute remainders across heats so nobody advances unopposed.
export function draw(entries: File[], number = 1): Round {
  const pool = shuffled(entries);
  const count = Math.ceil(pool.length / 4);
  const heats = Array.from({ length: count }, (_, i) =>
    pool.splice(0, Math.ceil(pool.length / (count - i))));
  return { number, heats, winners: [] };
}

export function advance(round: Round, index: number): Round {
  const winner = round.heats[round.winners.length][index];
  if (round.heats.length === 1 || !winner) throw new Error('Choose a rig from a qualifying heat.');
  const winners = [...round.winners, winner];
  return winners.length === round.heats.length
    ? draw(winners, round.number + 1)
    : { ...round, winners };
}

export function heatLabel(round: Round) {
  return round.heats.length === 1 ? 'Final' :
    'Round ' + round.number + ' · Heat ' + (round.winners.length + 1) + ' of ' + round.heats.length;
}

// One handler per input. Ignore held CC values, switch releases and note-offs.
export function pedal() {
  const held = new Set<number>();
  return (data: Uint8Array) => {
    const [status, key, value] = data;
    switch (status & 0xf0) {
      case 0xb0: {
        if (key !== 80 && key !== 81) return 0;
        const id = status * 128 + key;
        if (value < 64) held.delete(id);
        if (!(value >= 64) || held.has(id)) return 0;
        held.add(id);
        return key === 80 ? -1 : 1;
      }
      case 0x90: return value > 0 ? (key === 60 ? -1 : key === 62 ? 1 : 0) : 0;
      case 0xc0: return key === 0 ? -1 : key === 1 ? 1 : 0;
      default: return 0;
    }
  };
}
