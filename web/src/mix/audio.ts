import { NamEngine, type NamNode } from 'neural-amp-modeler-wasm';
import { checkStage, constantPcm, rate, type Rig } from './files.ts';

const retiring = new WeakSet<NamNode>();

// Keep the port open for a destroy reply, but never block playback waiting
// for a completed offline context to service another worklet message.
export function disposeOfflineNode(node: NamNode) {
  if (retiring.has(node)) return;
  retiring.add(node);
  node.disconnect();
  node.onprocessorerror = null;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    node.port.onmessage = null;
    node.port.close();
  }
  const timer = setTimeout(close, 1000);
  void node.dispose().then(close, close);
}

async function decode(file: File, impulse = false) {
  const maxSeconds = impulse ? 2 : 30;
  const invalid = new Error(file.name + ' must be a mono or stereo WAV up to ' + maxSeconds + ' seconds.');
  if (file.size > 32 * 1024 * 1024 || !/\.wav$/i.test(file.name)) throw invalid;
  const bytes = await file.arrayBuffer();
  const header = new TextDecoder().decode(bytes.slice(0, 12));
  if (!header.startsWith('RIFF') || !header.endsWith('WAVE')) throw invalid;
  if (!impulse && constantPcm(bytes)) throw new Error('Silent recording. Choose a clip with audio.');
  const ctx = new OfflineAudioContext(2, 1, rate);
  const buffer = await ctx.decodeAudioData(bytes).catch(() => { throw invalid; });
  if (buffer.duration > maxSeconds || buffer.numberOfChannels > 2) throw invalid;
  return buffer;
}

// Render before playback, so even a pair of expensive models never runs on the
// listener's audio thread. Prime from the end of the loop to include cab tails.
async function render(rig: Rig, dry: AudioBuffer, length: number) {
  if (rig.cab) checkStage(rig.cab, 'ir');
  const ir = rig.cab && await decode(rig.cab, true);
  const lead = Math.round(0.5 * rate) + (ir?.length ?? 0);
  const ctx = new OfflineAudioContext(ir?.numberOfChannels ?? 1, length + lead, rate);
  const nodes: NamNode[] = [];
  let ended = false;
  let timer: number | undefined;
  let fail: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => {
    fail = reject;
    timer = window.setTimeout(() => reject(new Error('Rendering took too long. Try a shorter clip.')), 60000);
  });

  async function run() {
    const engine = await NamEngine.attach(ctx, { assetBaseUrl: '/engine/' });
    const input = ctx.createBufferSource();
    input.buffer = dry;
    input.loop = true;
    input.loopEnd = length / rate;
    let tail: AudioNode = input;
    for (const file of [rig.first, rig.second]) {
      if (!file) continue;
      checkStage(file, 'nam');
      const node = await engine.createNode();
      if (ended) {
        disposeOfflineNode(node);
        throw new Error('The render has ended.');
      }
      nodes.push(node);
      node.onprocessorerror = () => fail(new Error('The audio engine stopped while loading ' + file.name));
      const info = await node.loadModel(await file.text()).catch(() => {
        throw new Error('Could not load ' + file.name + '. Choose a supported 48 kHz NAM capture.');
      });
      if (info.sampleRate && info.sampleRate !== rate) throw new Error('Replace ' + file.name + ' with a 48 kHz capture.');
      await node.setNormalize(false);
      tail.connect(node);
      tail = node;
    }
    if (ir) {
      const cabinet = ctx.createConvolver();
      cabinet.normalize = false;
      cabinet.buffer = ir;
      tail.connect(cabinet);
      tail = cabinet;
    }
    tail.connect(ctx.destination);
    input.start(0, ((length - lead % length) % length) / rate);
    return excerpt(await ctx.startRendering(), length, lead);
  }

  try {
    return await Promise.race([run(), failure]);
  } finally {
    ended = true;
    clearTimeout(timer);
    nodes.forEach(disposeOfflineNode);
  }
}

function excerpt(input: AudioBuffer, length: number, start = 0) {
  const clip = new AudioBuffer({ numberOfChannels: input.numberOfChannels, length, sampleRate: rate });
  for (let c = 0; c < input.numberOfChannels; c++) {
    clip.getChannelData(c).set(input.getChannelData(c).subarray(start, start + length));
  }
  return clip;
}

// Measure only the audible signal. Leave the raw DI unchanged when validating
// it, and remove offsets only on the backing and completed playback buffers.
export function level(audio: AudioBuffer, center = false) {
  let peak = 0;
  let sum = 0;
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    let dc = 0;
    for (let i = 0; i < data.length; i++) dc += data[i];
    dc /= data.length;
    for (let i = 0; i < data.length; i++) {
      const sample = data[i] - dc;
      if (center) data[i] = sample;
      peak = Math.max(peak, Math.abs(sample));
      sum += sample * sample;
    }
  }
  const rms = Math.sqrt(sum / (audio.length * audio.numberOfChannels));
  if (!Number.isFinite(rms) || rms < 1e-7 || rms > 1e3) throw new Error('Silent or invalid audio. Check the source files and levels.');
  return { audio, peak, rms };
}

// Leave room for both buses at full gain, including a crossfade between rigs.
export function match(buffers: AudioBuffer[]) {
  const measured = buffers.map(audio => level(audio, true));
  const target = Math.min(0.08, ...measured.map(({ rms, peak }) => 0.45 * rms / peak));
  return measured.map(({ audio, rms }) => ({ audio, gain: target / rms }));
}

export async function compare(dryFile: File, mixFile: File, rigs: Rig[], progress: (message: string) => void) {
  const input = await decode(dryFile);
  const mix = await decode(mixFile);
  const length = Math.min(input.length, mix.length);
  if (length < rate / 2) throw new Error('Choose clips at least half a second long.');
  // NAM has one input. Fold stereo once so the waveform and the capture agree.
  const dry = new AudioBuffer({ numberOfChannels: 1, length, sampleRate: rate });
  const mono = dry.getChannelData(0);
  for (let c = 0; c < input.numberOfChannels; c++) {
    const channel = input.getChannelData(c);
    for (let i = 0; i < length; i++) mono[i] += channel[i] / input.numberOfChannels;
  }
  level(dry);
  const backing = excerpt(mix, length);
  level(backing);
  const clips = [];
  for (const rig of rigs) {
    progress('Rendering rig ' + (clips.length + 1) + ' of ' + rigs.length + '…');
    clips.push(await render(rig, dry, length));
  }
  const matched = match([backing, ...clips]);
  const choices = rigs.map((rig, i) => ({ rig, ...matched[i + 1] }));
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [choices[i], choices[j]] = [choices[j], choices[i]];
  }
  return { choices, backing: matched[0], dry };
}

export type Comparison = Awaited<ReturnType<typeof compare>>;

// The only live work is gain automation. All sources share one start time,
// length and loop boundary, even the muted ones.
export function player(session: Comparison, selected: number, mix: number) {
  const context = new AudioContext({ sampleRate: rate });
  const start = context.currentTime + 0.03;
  const taps = [...session.choices, session.backing].map(({ audio, gain }, i) => {
    const src = context.createBufferSource();
    src.buffer = audio;
    src.loop = true;
    const out = context.createGain();
    out.gain.value = gain * (i === session.choices.length ? mix : Number(i === selected));
    src.connect(out).connect(context.destination);
    src.start(start);
    return { out, gain };
  });
  return {
    context,
    progress: () => (Math.max(0, context.currentTime - start) % session.dry.duration) / session.dry.duration,
    select(index: number, backing: number) {
      const now = context.currentTime;
      taps.forEach(({ out, gain }, i) => {
        const amount = i === session.choices.length ? backing : Number(i === index);
        out.gain.setTargetAtTime(gain * amount, now, 0.006);
      });
    },
  };
}
