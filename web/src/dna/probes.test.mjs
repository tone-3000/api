import test from 'node:test';
import assert from 'node:assert/strict';
import { makeProbe, measure, rate, keys } from './probes.ts';
import { rank } from './rank.ts';

const input = makeProbe();
const reference = measure(input);

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} ≠ ${expected}`);
}

test('pairs differ by exactly 18 dB and a linear gain with DC preserves all four traits', () => {
  const peak = clip => clip.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
  const slot = 0.64 * rate;
  near(20 * Math.log10(peak(input.slice(0, slot))), -30);
  near(20 * Math.log10(peak(input.slice(slot, 2 * slot))), -12);
  near(reference.scores.attack, 6.0014);
  for (const k of ['compression', 'cleanup', 'bass']) near(reference.scores[k], 0);
  const shifted = measure(input.map(x => 2 * x + 0.1));
  for (const k of keys) near(shifted.scores[k], reference.scores[k]);
  assert.equal(shifted.plucks.length, slot * 2);
  assert.ok(peak(shifted.plucks) <= 0.400001);
  near(peak(shifted.plucks.slice(slot)) / peak(shifted.plucks.slice(0, slot)), 10 ** (18 / 20));
});

test('saturation softens the attack, reduces level differences and cleans up at low drive', () => {
  const { scores } = measure(input.map(x => Math.tanh(x * 12)));
  assert.ok(scores.attack < reference.scores.attack - 3);
  assert.ok(scores.compression > 3);
  assert.ok(scores.cleanup > 20);
  near(scores.bass, 0);
});

test('a one-pole filter gives the expected independent bass ratio', () => {
  let prev = 0;
  const a = 0.99;
  const lowpass = input.map(x => prev = (1 - a) * x + a * prev);
  const response = hz => (1 - a) / Math.sqrt(1 + a * a - 2 * a * Math.cos(2 * Math.PI * hz / rate));
  near(measure(lowpass).scores.bass, 20 * Math.log10(response(55) / response(220)));
});

test('silent, truncated or non-finite output never gets a score', () => {
  assert.throws(() => measure(new Float32Array(input.length)), /quiet/);
  assert.throws(() => measure(input.slice(1)), /incomplete/);
  const invalid = input.slice();
  invalid[0] = NaN;
  assert.throws(() => measure(invalid), /invalid/);
});

test('the pin limits direction and ranks by the remaining three traits', () => {
  const row = (name, attack, bass) => ({ name, scores: { attack, compression: 1, cleanup: 0, bass } });
  const pin = row('Clean', 0, 3);
  const rows = [pin, row('Gold', 6, 8), row('Gold II', 1, 3), row('Red', -2, 1), row('Blue', 0.01, 3)];
  const names = items => items.map(r => r.name);
  assert.deepEqual(names(rank(rows, ' goLD ', 'attack', true)), ['Gold', 'Gold II']);
  assert.deepEqual(names(rank(rows, '', 'attack', true, pin)), ['Gold II', 'Gold']);
  assert.deepEqual(names(rank(rows, '', 'attack', false, pin)), ['Red']);
  assert.deepEqual(names(rank(rows, 'red', 'attack', true, pin)), []);
  assert.equal(rows[0], pin);
});
