import assert from 'node:assert/strict';
import test from 'node:test';
import { disposeOfflineNode, level, match } from './audio.ts';
import { constantPcm, makeWav, readRig, saveRig } from './files.ts';

function audio(...channels) {
  const data = channels.map(values => Float32Array.from(values));
  return {
    length: data[0].length, numberOfChannels: data.length, sampleRate: 48000,
    getChannelData: c => data[c],
  };
}

test('worklet ports close once on reply, failure or timeout, including a late reply', async () => {
  const stub = () => {
    const reply = Promise.withResolvers();
    const calls = { disconnect: 0, dispose: 0, close: 0 };
    const node = {
      disconnect() { calls.disconnect++; },
      dispose() { calls.dispose++; return reply.promise; },
      port: { onmessage() {}, close() { calls.close++; } },
    };
    disposeOfflineNode(node);
    disposeOfflineNode(node);
    assert.deepEqual(calls, { disconnect: 1, dispose: 1, close: 0 });
    assert.equal(typeof node.port.onmessage, 'function');
    return { reply, node, calls };
  };
  const ok = stub(), failed = stub(), lost = stub();
  ok.reply.resolve();
  failed.reply.reject(new Error('Offline context closed'));
  await Promise.resolve();
  assert.equal(ok.calls.close, 1);
  assert.equal(failed.calls.close, 1);
  assert.equal(lost.calls.close, 0);
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.equal(lost.calls.close, 1);
  lost.reply.resolve();
  await Promise.resolve();
  for (const { node, calls } of [ok, failed, lost]) {
    disposeOfflineNode(node);
    assert.equal(node.port.onmessage, null);
    assert.deepEqual(calls, { disconnect: 1, dispose: 1, close: 1 });
  }
});

test('level matching uses every channel and leaves room for the backing', () => {
  const pulse = Array(160).fill(0);
  pulse[32] = 0.9;
  pulse[33] = -0.9;
  const [steady, quiet, transient] = match([audio([1, -1]), audio([0, 0], [0.125, -0.125]), audio(pulse)]);
  assert.ok(Math.abs(steady.gain - quiet.gain * 0.125 / Math.SQRT2) < 1e-8);
  assert.ok(Math.abs(steady.gain - transient.gain * 0.9 / Math.sqrt(80)) < 1e-8);
  assert.ok(quiet.gain * 0.125 + transient.gain * 0.9 <= 0.901);
});

test('a different DC bias per channel does not change the playback trim or input drive', () => {
  const biased = audio([0.75, 0.25], [-0.5, -1]);
  assert.equal(level(biased).rms, 0.25);
  assert.deepEqual([...biased.getChannelData(0)], [0.75, 0.25]);
  const [clean, processed] = match([audio([0.25, -0.25]), biased]);
  assert.equal(processed.gain, clean.gain);
  for (const c of [0, 1]) assert.deepEqual([...processed.audio.getChannelData(c)], [0.25, -0.25]);
});

test('constant recordings are silent even with opposite biases on each channel', () => {
  assert.throws(() => level(audio([0.8, 0.8, 0.8])), /Silent/);
  assert.throws(() => match([audio([0.5, 0.5], [-0.5, -0.5])]), /Silent/);
});

test('before resampling, detect constant stereo frames and retain a right-only signal', async () => {
  const dc = audio([0.25, 0.25, 0.25], [-0.5, -0.5, -0.5]);
  dc.sampleRate = 44100;
  const bytes = await makeWav(dc, 1).arrayBuffer();
  assert.equal(constantPcm(bytes), true);
  assert.equal(constantPcm(bytes.slice(0, -1)), false);
  dc.getChannelData(1)[2] = 0.25;
  assert.equal(constantPcm(await makeWav(dc, 1).arrayBuffer()), false);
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

test('odd 24-bit mono WAVs count padding only in RIFF length', async () => {
  for (const frames of [1, 2, 3]) {
    const wav = Buffer.from(await makeWav(audio(Array(frames).fill(1)), 1).arrayBuffer());
    assert.equal(wav.readUInt32LE(40), frames * 3);
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.length, 44 + frames * 3 + frames % 2);
    assert.equal(wav.at(-1), frames % 2 ? 0 : 127);
  }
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
