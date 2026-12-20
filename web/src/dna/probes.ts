// Mono, 48 kHz. Each signal gets over 160 ms of silence before it,
// longer than the 6,347 samples of A2's receptive field.
export const rate = 48000;
const ms = rate / 1000;
const slot = 640 * ms;
const onset = (i: number) => i * slot + 180 * ms;
const start = onset(0);
const samples = 400 * ms;
const soft = -30, hard = -12;
const db = (ratio: number) => 20 * Math.log10(ratio);

export const metrics = {
  attack: {
    name: 'Attack',
    detail: 'How much the start of the hard pluck stands out above the body of the note.',
  },
  compression: {
    name: 'Compression',
    detail: 'How much of an 18 dB jump in picking level is lost at the output. Negative means expansion.',
  },
  cleanup: {
    name: 'Clean-up',
    detail: 'How far harmonic distortion falls when you turn down the input. A negative value means it rose.',
  },
  bass: {
    name: 'Low end',
    detail: 'Level of a low A (55 Hz) relative to an A two octaves higher (220 Hz), at equal input levels.',
  },
};
export type Metric = keyof typeof metrics;
export const keys = Object.keys(metrics) as Metric[];

// The two plucks differ only in level. Four steady tones isolate harmonic
// distortion from the changing spectrum of a decaying string.
export function makeProbe() {
  const input = new Float32Array(slot * 6);
  function note(index: number, hz: number, level: number, pluck = false) {
    const at = onset(index);
    let peak = 0;
    for (let i = 0; i < samples; i++) {
      const t = i / rate;
      const phase = 2 * Math.PI * hz * t;
      const envelope = Math.min(1, i / (2 * ms), (samples - i) / (20 * ms));
      let y = Math.sin(phase);
      if (pluck) {
        for (let k = 2; k <= 18; k++) y += Math.sin(k * phase) * Math.exp(-k * 2 * t) / k;
        y *= Math.exp(-5 * t);
      }
      input[at + i] = envelope * y;
      peak = Math.max(peak, Math.abs(input[at + i]));
    }
    const gain = 10 ** (level / 20) / peak;
    for (let i = 0; i < samples; i++) input[at + i] *= gain;
  }
  note(0, 110, soft, true);
  note(1, 110, hard, true);
  note(2, 200, soft);
  note(3, 200, hard);
  note(4, 55, -24);
  note(5, 220, -24);
  return input;
}

function audible(level: number) {
  if (!Number.isFinite(level) || level < 1e-8) throw new Error('The signal is too quiet or out of range.');
  return level;
}

export function measure(audio: Float32Array) {
  if (audio.length !== slot * 6 || !audio.every(Number.isFinite)) {
    throw new Error('The engine returned an incomplete or invalid signal.');
  }
  // Estimate DC in the quiet interval after the engine's initial fade.
  let dc = 0;
  for (let i = start - 20 * ms; i < start; i++) dc += audio[i] / (20 * ms);
  const plucks = audio.slice(0, 2 * slot);
  let peak = 0;
  for (let i = 0; i < plucks.length; i++) {
    plucks[i] -= dc;
    peak = Math.max(peak, Math.abs(plucks[i]));
  }
  function rms(at: number, length: number) {
    let power = 0;
    for (let i = at; i < at + length; i++) power += plucks[i] ** 2;
    return audible(Math.sqrt(power / length));
  }
  // Exactly 200 ms, hence an integer number of cycles at each probe
  // frequency. Quadrature magnitude is independent of phase and DC.
  function amplitude(index: number, hz: number) {
    const at = onset(index) + 160 * ms;
    const length = 200 * ms;
    let x = 0, y = 0;
    for (let i = 0; i < length; i++) {
      const a = i * 2 * Math.PI * hz / rate;
      x += audio[at + i] * Math.cos(a);
      y += audio[at + i] * Math.sin(a);
    }
    return 2 * Math.hypot(x, y) / length;
  }
  function thd(index: number) {
    let power = 0;
    for (let k = 2; k <= 12; k++) power += amplitude(index, 200 * k) ** 2;
    return db(Math.max(1e-4, Math.sqrt(power) / audible(amplitude(index, 200))));
  }
  const scores = {
    attack: db(rms(onset(1) + 5 * ms, 30 * ms) / rms(onset(1) + 100 * ms, 75 * ms)),
    compression: hard - soft - db(rms(onset(1), samples) / rms(start, samples)),
    cleanup: thd(3) - thd(2),
    bass: db(audible(amplitude(4, 55)) / audible(amplitude(5, 220))),
  };
  if (!Object.values(scores).every(Number.isFinite)) throw new Error('The response is out of range.');
  // A single trim for both notes preserves compression. Never audition
  // the loud test tones, even on headphones.
  const gain = Math.min(0.06 / rms(0, plucks.length), 0.4 / peak);
  for (let i = 0; i < plucks.length; i++) {
    plucks[i] *= gain * Math.min(1, i / 480, (plucks.length - 1 - i) / 480);
  }
  return { scores, plucks };
}
