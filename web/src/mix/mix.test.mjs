import assert from 'node:assert/strict';
import test from 'node:test';
import { match } from './audio.ts';
import { makeWav, readRig, saveRig } from './files.ts';

const audio = (...channels) => ({
  length: channels[0].length, numberOfChannels: channels.length, sampleRate: 48000,
  getChannelData: c => Float32Array.from(channels[c]),
});

test('level matching uses every channel and leaves room for the backing', () => {
  const pulse = Array(80).fill(0);
  pulse[32] = 0.9;
  const [steady, quiet, transient] = match([audio([1, -1]), audio([0, 0], [0.125, -0.125]), audio(pulse)]);
  assert.ok(Math.abs(steady.gain - quiet.gain * 0.125 / Math.SQRT2) < 1e-8);
  assert.ok(Math.abs(steady.gain - transient.gain * 0.9 / Math.sqrt(80)) < 1e-8);
  assert.ok(quiet.gain * 0.125 + transient.gain * 0.9 <= 0.901);
});

test('silent or invalid audio never gets an infinite gain', () => {
  for (const x of [0, NaN, Infinity]) assert.throws(() => match([audio([x])]), /Silent/);
});

test('24-bit stem interleaves left and right with the selected gain', async () => {
  const wav = Buffer.from(await makeWav(audio([-1, 0], [0, 1]), 0.25).arrayBuffer());
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(40), 12);
  assert.deepEqual([44, 47, 50, 53].map(i => wav.readIntLE(i, 3)), [-2097152, 0, 0, 2097152]);
});

const rig = {
  first: new File(['first'], 'first.nam'),
  second: new File(['second'], 'second.nam'),
  cab: new File([Uint8Array.of(0, 255, 13, 10)], 'cab.wav'),
};

test('reopening a rig keeps original stage bytes, order and names', async () => {
  for (const chain of [{ first: rig.first }, { first: rig.first, cab: rig.cab }, rig]) {
    const saved = await saveRig(chain, 0.5);
    const json = JSON.parse(await saved.text());
    assert.equal(json.format, 't3k-mix');
    assert.equal(json.version, 1);
    assert.ok(Math.abs(json.outputGainDb + 6.0206) < 1e-5);
    const loaded = await readRig(saved);
    assert.deepEqual(Object.keys(loaded), Object.keys(chain));
    for (const [k, file] of Object.entries(chain)) {
      assert.equal(loaded[k].name, file.name);
      assert.deepEqual(await loaded[k].arrayBuffer(), await file.arrayBuffer());
    }
  }
});

test('unsupported routes and damaged saves fail before rendering', async () => {
  const saved = JSON.parse(await (await saveRig(rig, 1)).text());
  const [first, second, cab] = saved.stages;
  const invalid = [
    { version: 2 }, { sampleRate: 44100 }, { outputGainDb: 121 },
    { stages: [] }, { stages: [cab, first] }, { stages: [first, cab, second] },
    { stages: [first, second, first] }, { stages: [{ ...first, data: '***' }] },
    { stages: [{ ...first, name: '../first.nam' }] }, { stages: [{ ...first, type: 'vst3' }] },
  ];
  for (const part of invalid) {
    await assert.rejects(readRig(new Blob([JSON.stringify({ ...saved, ...part })])), /valid/);
  }
  await assert.rejects(readRig({ size: 18 * 1024 * 1024 + 1 }), /valid/);
});
