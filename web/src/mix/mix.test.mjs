import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { NamEngine } from 'neural-amp-modeler-wasm';
import { checkArena, compare, disposeOfflineNode, level, match } from './audio.ts';
import { advance, checkEntries, draw, heatLabel, maxEntries, openEntry, pedal } from './arena.ts';
import { constantPcm, makeWav, readRig, saveRig } from './files.ts';

function audio(...channels) {
  const data = channels.map(values => Float32Array.from(values));
  return {
    length: data[0].length, numberOfChannels: data.length, sampleRate: 48000,
    getChannelData: c => data[c],
  };
}

function inputWorklet(sampleRate = 48000) {
  const messages = [];
  let processor;
  runInNewContext(readFileSync(new URL('../../public/mix-input.js', import.meta.url), 'utf8'), {
    sampleRate,
    Float32Array,
    AudioWorkletProcessor: class {
      port = { postMessage: value => messages.push(value) };
    },
    registerProcessor(name, Processor) {
      assert.equal(name, 'mix-input');
      processor = new Processor();
    },
  });
  return { processor, messages };
}

test('recording flushes the actual mono samples once, including a partial block', () => {
  const { processor, messages } = inputWorklet();
  processor.process([[]]);
  const block = Float32Array.of(0.5, 0, -0.5);
  processor.process([[block]]);
  processor.port.onmessage();
  processor.port.onmessage();
  assert.equal(processor.process([[block]]), false);
  assert.deepEqual(messages.filter(value => typeof value !== 'number'), [block]);
});

test('the recorder stops at 30 seconds even if the UI never asks it to stop', () => {
  const { processor, messages } = inputWorklet();
  const block = new Float32Array(512).fill(0.25);
  for (let i = 0; i < 2812; i++) assert.equal(processor.process([[block]]), true);
  assert.equal(processor.process([[block]]), false);
  const output = messages.at(-1);
  assert.equal(output.length, 30 * 48000);
  assert.equal(output.at(-1), 0.25);
  processor.port.onmessage();
  assert.equal(messages.at(-1), output);
});

test('a 44.1 kHz recording preserves input 1 and counts seconds at the capture rate', () => {
  const { processor, messages } = inputWorklet(44100);
  const left = new Float32Array(4410).fill(0.5);
  const right = new Float32Array(4410).fill(-0.5);
  for (let i = 0; i < 10; i++) processor.process([[left, right]]);
  assert.equal(messages.at(-1), 1);
  processor.port.onmessage();
  assert.equal(messages.at(-1).length, 44100);
  assert.ok(messages.at(-1).every(sample => sample === 0.5));
});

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

test('every arena size has balanced heats, no byes and one winner from each heat', () => {
  for (let size = 2; size <= maxEntries; size++) {
    let pool = Array.from({ length: size }, (_, i) => new File(['nam'], i + '.nam'));
    checkEntries(pool);
    let round = draw(pool);
    for (let number = 1; number <= 3; number++) {
      assert.equal(round.number, number);
      assert.deepEqual(new Set(round.heats.flat()), new Set(pool));
      assert.equal(round.heats.flat().length, pool.length);
      const { heats } = round;
      assert.ok(heats.every(heat => heat.length >= 2 && heat.length <= 4));
      if (heats.length === 1) break;
      pool = [];
      for (const [i, heat] of heats.entries()) {
        assert.equal(heatLabel(round), 'Round ' + number + ' · Heat ' + (i + 1) + ' of ' + heats.length);
        const winner = heat.at(-1);
        pool.push(winner);
        round = advance(round, heat.length - 1);
      }
    }
    assert.equal(heatLabel(round), 'Final');
  }
});

test('arena bounds the selection and only opens saved models when needed', async () => {
  const saved = new File([await saveRig(rig, 1)], 'saved.mix.json');
  const bad = new File(['broken'], 'bad.mix.json');
  checkEntries([rig.first, saved, bad]);
  assert.throws(() => checkEntries([saved]), /between/);
  assert.throws(() => checkEntries(Array(maxEntries + 1).fill(saved)), /between/);
  assert.throws(() => checkEntries([saved, rig.cab]), /NAM/);
  assert.throws(() => checkEntries([saved, { name: saved.name, size: 19 * 1024 * 1024 }]), /18 MiB/);
  assert.equal((await openEntry(rig.first)).first, rig.first);
  assert.equal((await openEntry(saved)).cab.name, rig.cab.name);
  await assert.rejects(openEntry(bad), /valid/);
});

test('a cancelled render cannot start decoding or publish progress', async () => {
  await assert.rejects(compare(null, null, [], () => assert.fail(), AbortSignal.abort()), { name: 'AbortError' });
});

function mockPreflight(t, loadModel) {
  const previous = { window: globalThis.window, offline: globalThis.OfflineAudioContext };
  globalThis.window = globalThis;
  globalThis.OfflineAudioContext = class {};
  t.after(() => {
    globalThis.window = previous.window;
    globalThis.OfflineAudioContext = previous.offline;
  });
  const calls = { created: 0, disposed: 0 };
  t.mock.method(NamEngine, 'attach', async () => ({
    async createNode() {
      calls.created++;
      return {
        loadModel,
        async setNormalize() {},
        async dispose() { calls.disposed++; },
        disconnect() {},
        port: { close() {} },
      };
    },
  }));
  return calls;
}

test('preflight rejects a broken final entry before voting, with one disposable test node', async t => {
  const calls = mockPreflight(t, async text => ({ sampleRate: Number(text) }));
  const good = Array.from({ length: 31 }, (_, i) => new File(['48000'], i + '.nam'));
  for (const bad of [new File(['{'], 'broken.mix.json'), new File(['44100'], 'wrong-rate.nam')]) {
    await assert.rejects(checkArena([...good, bad], () => {}, new AbortController().signal), /Rig 32/);
  }
  assert.deepEqual(calls, { created: 2, disposed: 2 });
});

test('each rig gets its own minute and a stalled model can be cancelled', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const calls = mockPreflight(t, async text => {
    if (text === 'cancel') controller.abort();
    else t.mock.timers.tick(Number(text));
    if (text !== '2000') return new Promise(() => {});
    return { sampleRate: 48000 };
  });
  const good = Array.from({ length: 64 }, (_, i) => new File(['2000'], i + '.nam'));
  await checkArena(good, () => {}, controller.signal);
  const slow = new File(['60000'], 'slow.nam');
  await assert.rejects(checkArena([good[0], slow], () => {}, controller.signal), /Checking rig 2 \(slow.nam\) took too long/);
  const cancelled = new File(['cancel'], 'cancel.nam');
  await assert.rejects(checkArena([cancelled, good[0]], () => {}, controller.signal), { name: 'AbortError' });
  assert.deepEqual(calls, { created: 3, disposed: 3 });
});

test('a MIDI footswitch steps once per CC press on each channel and ignores releases', () => {
  const step = pedal();
  assert.deepEqual([127, 92, 0, 62, 64].map(value => step([0xb0, 81, value])), [1, 0, 0, 0, 1]);
  assert.equal(step([0xbf, 81, 127]), 1);
  assert.equal(step([0xb0, 80, 127]), -1);
  assert.equal(step([0x92, 60, 127]), -1);
  assert.equal(step([0x90, 62, 1]), 1);
  assert.equal(step([0xc3, 0]), -1);
  assert.equal(step([0xc3, 1]), 1);
  for (const msg of [[0xb0, 7, 120], [0xb0, 80], [0x90, 60, 0], [0x80, 62, 127], [0xf8]]) {
    assert.equal(step(msg), 0);
  }
});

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
