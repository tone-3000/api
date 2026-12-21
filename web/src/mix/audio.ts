import { NamEngine, type NamNode } from 'neural-amp-modeler-wasm';
import { openEntry, shuffled } from './arena.ts';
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

type LoadModel = (file: File, reuse?: NamNode) => Promise<NamNode>;
type EngineTask<T> = (load: LoadModel, startTimeout: (message: string) => void) => Promise<T>;

async function withEngine<T>(ctx: OfflineAudioContext, signal: AbortSignal, task: EngineTask<T>) {
  signal.throwIfAborted();
  const nodes: NamNode[] = [];
  let ended = false;
  let timer: number | undefined;
  let fail: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => { fail = reject; });

  function assertRunning() {
    signal.throwIfAborted();
    if (ended) throw new Error('The audio engine has stopped.');
  }

  function startTimeout(message: string) {
    assertRunning();
    clearTimeout(timer);
    timer = window.setTimeout(() => fail(new Error(message)), 60000);
  }

  async function run() {
    startTimeout('Loading the audio engine took too long.');
    const engine = await NamEngine.attach(ctx, { assetBaseUrl: '/engine/' });
    assertRunning();
    return task(async (file, reuse) => {
      assertRunning();
      checkStage(file, 'nam');
      const node = reuse ?? await engine.createNode();
      if (ended) {
        disposeOfflineNode(node);
        throw new Error('The render has ended.');
      }
      if (!reuse) nodes.push(node);
      node.onprocessorerror = () => fail(new Error('The audio engine stopped while loading ' + file.name));
      const model = await file.text();
      assertRunning();
      const info = await node.loadModel(model).catch(() => {
        throw new Error('Could not load ' + file.name + '. Choose a supported 48 kHz NAM capture.');
      });
      if (info.sampleRate && info.sampleRate !== rate) throw new Error('Replace ' + file.name + ' with a 48 kHz capture.');
      assertRunning();
      await node.setNormalize(false);
      assertRunning();
      return node;
    }, startTimeout);
  }

  const cancel = () => fail(signal.reason);
  signal.addEventListener('abort', cancel);
  try {
    return await Promise.race([run(), failure]);
  } finally {
    ended = true;
    signal.removeEventListener('abort', cancel);
    clearTimeout(timer);
    nodes.forEach(disposeOfflineNode);
  }
}

// Try every stage before asking for a single vote. One reusable worklet loads
// the models in sequence without retaining decoded rigs or rendering loops.
export async function checkArena(entries: File[], progress: (message: string) => void, signal: AbortSignal) {
  await withEngine(new OfflineAudioContext(1, 1, rate), signal, async (load, startTimeout) => {
    let node: NamNode | undefined;
    for (const [i, entry] of entries.entries()) {
      startTimeout('Checking rig ' + (i + 1) + ' (' + entry.name + ') took too long.');
      progress('Checking rig ' + (i + 1) + ' of ' + entries.length + '…');
      try {
        const rig: Rig = await openEntry(entry);
        node = await load(rig.first, node);
        if (rig.second) await load(rig.second, node);
        if (rig.cab) await decode(rig.cab, true);
      } catch (reason) {
        if (reason instanceof Error && !signal.aborted) {
          throw new Error('Rig ' + (i + 1) + ' (' + entry.name + '). ' + reason.message);
        }
        throw reason;
      }
    }
  });
}

// Render before playback, so even a pair of expensive models never runs on the
// listener's audio thread. Prime from the end of the loop to include cab tails.
async function render(rig: Rig, dry: AudioBuffer, length: number, signal: AbortSignal) {
  if (rig.cab) checkStage(rig.cab, 'ir');
  const ir = rig.cab && await decode(rig.cab, true);
  const lead = Math.round(0.5 * rate) + (ir?.length ?? 0);
  const ctx = new OfflineAudioContext(ir?.numberOfChannels ?? 1, length + lead, rate);
  return withEngine(ctx, signal, async (load, startTimeout) => {
    startTimeout('Rendering took too long. Try a shorter clip.');
    const input = ctx.createBufferSource();
    input.buffer = dry;
    input.loop = true;
    input.loopEnd = length / rate;
    let tail: AudioNode = input;
    for (const file of [rig.first, rig.second]) {
      if (!file) continue;
      const node = await load(file);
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
    const result = await ctx.startRendering();
    signal.throwIfAborted();
    return excerpt(result, length, lead);
  });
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

export async function compare(dryFile: File, mixFile: File | undefined, entries: (Rig | File)[],
  progress: (message: string) => void, signal: AbortSignal) {
  signal.throwIfAborted();
  const input = await decode(dryFile);
  signal.throwIfAborted();
  const mix = mixFile && await decode(mixFile);
  signal.throwIfAborted();
  const length = mix ? Math.min(input.length, mix.length) : input.length;
  if (length < rate / 2) throw new Error('Choose clips at least half a second long.');
  // NAM has one input. Fold stereo once so the waveform and the capture agree.
  const dry = new AudioBuffer({ numberOfChannels: 1, length, sampleRate: rate });
  const mono = dry.getChannelData(0);
  for (let c = 0; c < input.numberOfChannels; c++) {
    const channel = input.getChannelData(c);
    for (let i = 0; i < length; i++) mono[i] += channel[i] / input.numberOfChannels;
  }
  level(dry);
  const backing = mix && excerpt(mix, length);
  if (backing) level(backing);
  const clips = [], rigs = [];
  for (const entry of entries) {
    signal.throwIfAborted();
    progress('Rendering rig ' + (clips.length + 1) + ' of ' + entries.length + '…');
    const rig = entry instanceof File ? await openEntry(entry) : entry;
    signal.throwIfAborted();
    clips.push(await render(rig, dry, length, signal));
    rigs.push(rig);
  }
  const matched = match(backing ? [...clips, backing] : clips);
  const choices = rigs.map((rig, i) => ({ rig, index: i, ...matched[i] }));
  return { choices: shuffled(choices), backing: backing && matched[clips.length], dry };
}

export type Comparison = Awaited<ReturnType<typeof compare>>;

// The only live work is gain automation. All sources share one start time,
// length and loop boundary, even the muted ones.
export function player(session: Comparison, selected: number, mix: number) {
  const context = new AudioContext({ sampleRate: rate });
  const start = context.currentTime + 0.03;
  const buses = session.backing ? [...session.choices, session.backing] : session.choices;
  const taps = buses.map(({ audio, gain }, i) => {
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
