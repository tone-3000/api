// Model preview: a looping DI guitar through one model, on the
// neural-amp-modeler-wasm engine. One preview plays at a time, and a model's
// file downloads the first time it is played.
import { Chain, IrNode, NamEngine, fetchIr, fetchModel } from 'neural-amp-modeler-wasm';
import type { NamNode } from 'neural-amp-modeler-wasm';
import { inputs, irs, models } from 'neural-amp-modeler-wasm/library';

/**
 * What a model needs around it to be heard:
 * - `amp-head`: a NAM amp head, played through a stock cab IR
 * - `capture`: any other NAM capture (amp + cab, pedal, …), played as it is
 * - `ir`: an impulse response, played behind a stock amp
 */
export type PreviewKind = 'amp-head' | 'capture' | 'ir';

export interface PreviewSource {
  id: string;
  kind: PreviewKind;
  /** The model's file (`.nam` or `.wav`). Called once, on first play. */
  load: () => Promise<Blob>;
}

export type PreviewState = 'idle' | 'loading' | 'playing';

// The AudioWorklet and wasm binary, copied into public/ by scripts/copy-engine.mjs.
const ENGINE_ASSETS = { assetBaseUrl: '/engine/' };

// The engine doesn't resample: a model runs at the AudioContext's rate, so that
// has to be the rate it was trained at, whatever the output device runs at (the
// browser converts on the way out). The stock amp and most captures are 48 kHz.
const DEFAULT_RATE = 48000;

const DEMO_INPUT = inputs[0];
const STOCK_AMP = models[0];
const STOCK_CAB = irs[0];

interface Rig {
  context: AudioContext;
  amp: NamNode;
  cab: IrNode;
  guitar: HTMLAudioElement;
}

interface OpenRig {
  rate: number;
  context: AudioContext;
  ready: Promise<Rig>;
}

let rig: OpenRig | null = null;

function createContext(sampleRate: number): AudioContext {
  try {
    return new AudioContext({ sampleRate });
  } catch {
    // The browser can't run at this rate, so use the device's.
    return new AudioContext();
  }
}

async function buildRig(context: AudioContext): Promise<Rig> {
  const engine = await NamEngine.attach(context, ENGINE_ASSETS);
  const amp = await engine.createNode();
  const cab = new IrNode(context);
  const chain = new Chain(context, [amp, cab]);
  chain.output.connect(context.destination);

  const guitar = new Audio(DEMO_INPUT.url);
  guitar.crossOrigin = 'anonymous';
  guitar.loop = true;
  context.createMediaElementSource(guitar).connect(chain.input);
  return { context, amp, cab, guitar };
}

// The element outlives its closed context: stop it and let go of the download.
function releaseGuitar({ guitar }: Rig): void {
  guitar.pause();
  guitar.removeAttribute('src');
  guitar.load();
}

// The end of a rig: replaced, failed or unable to start. The context is closed
// right away, because the build may never settle.
function dropRig(dropped: OpenRig): void {
  if (rig === dropped) rig = null;
  void dropped.ready.then(releaseGuitar, () => {});
  void dropped.context.close().catch(() => {});
}

// Built on the first play, which is a user gesture, as browsers require. There
// is only ever one; a context's rate is fixed, so another rate replaces it. One
// that isn't running is replaced too: it may never be let to start, and an
// older load's deadline may still close it.
function getRig(rate: number): OpenRig {
  if (rig?.rate === rate && rig.context.state === 'running') return rig;

  const context = createContext(rate);
  if (rig) dropRig(rig);
  const next = { rate, context, ready: buildRig(context) };
  rig = next;
  next.ready.catch(() => dropRig(next));
  return next;
}

// Resumes the rig and waits until it is built. A browser may not let a context
// made after the click start: resume() then stays pending, and the engine may
// never answer. If the context still isn't running after a while, drop the rig;
// the next click makes one inside the click, at the model's now known rate.
function startRig(opened: OpenRig): Promise<Rig> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      // Running but still building is only a slow download.
      if (opened.context.state === 'running') return;
      dropRig(opened);
      reject(new Error('The browser did not start audio'));
    }, 5000);
    Promise.all([opened.ready, opened.context.resume()])
      .then(([built]) => resolve(built), reject)
      .finally(() => clearTimeout(deadline));
  });
}

const files = new Map<string, Promise<Blob>>();
function fileOf(source: PreviewSource): Promise<Blob> {
  let file = files.get(source.id);
  if (!file) {
    file = source.load();
    files.set(source.id, file);
    file.catch(() => files.delete(source.id));
  }
  return file;
}

/** The rate a `.nam` file says it was trained at; one that doesn't say is 48 kHz. */
function trainedRate(nam: string): number {
  try {
    // Read as the engine reads it: past a BOM, up to the first NUL.
    const text = nam.replace(/^\uFEFF/, '').split('\0', 1)[0];
    const { sample_rate: rate } = JSON.parse(text) as { sample_rate?: unknown };
    if (typeof rate === 'number' && rate > 0) return rate;
  } catch {
    // Not a model: loadModel rejects it and says why.
  }
  return DEFAULT_RATE;
}

// Known after a model's first load, so later plays open its rig inside the click.
const rates = new Map<string, number>();

/** Put `source` into a rig at its model's rate; `null` if superseded on the way. */
async function load(source: PreviewSource, superseded: () => boolean, opened: OpenRig): Promise<Rig | null> {
  // An IR is heard behind the stock amp; any other source is the amp model.
  const [file, stockAmp] = await Promise.all([
    fileOf(source),
    source.kind === 'ir' ? fetchModel(STOCK_AMP.url) : null,
  ]);
  const nam = stockAmp ?? (await file.text());
  if (superseded()) return null;

  const rate = trainedRate(nam);
  rates.set(source.id, rate);
  // The rig its click opened will do; only another rate needs another one.
  const r = await startRig(rate === opened.rate ? opened : getRig(rate));
  const ir =
    source.kind === 'ir'
      ? await r.context.decodeAudioData(await file.arrayBuffer())
      : source.kind === 'amp-head'
        ? await fetchIr(r.context, STOCK_CAB.url)
        : null;

  // The rig is shared, so a superseded load must not put its model or cab in it.
  if (superseded()) return null;
  await r.amp.loadModel(nam);
  if (superseded()) return null;
  r.cab.load(ir, source.kind === 'ir' ? {} : { mix: STOCK_CAB.mix });
  return r;
}

// ─── The current preview ─────────────────────────────────────────────────────

let current: { id: string; state: PreviewState } | null = null;
const listeners = new Set<() => void>();

function setCurrent(next: typeof current): void {
  current = next;
  listeners.forEach((listener) => listener());
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function previewState(id: string): PreviewState {
  return current?.id === id ? current.state : 'idle';
}

// Safe while the rig is still being built, and if that fails.
function silence(): void {
  void rig?.ready.then(({ guitar }) => guitar.pause(), () => {});
}

/** Stop whatever is playing. */
export function stopPreview(): void {
  setCurrent(null);
  silence();
}

/** Play `source`, or stop it if it is the one playing. Rejects if it fails to load. */
export async function togglePreview(source: PreviewSource): Promise<void> {
  if (current?.id === source.id) return stopPreview();

  const request = { id: source.id, state: 'loading' as const };
  setCurrent(request);
  // A later toggle or a stop supersedes this one while it loads.
  const superseded = () => current !== request;
  try {
    // The previous preview is quiet while this one loads. Only the newest
    // request touches the shared element from here on.
    silence();
    // Until its file says otherwise, an unseen model takes the present rate, and
    // an unseen IR the stock amp's, which it plays behind. Started before
    // anything is awaited, to be inside the click.
    const present = source.kind === 'ir' ? undefined : rig?.rate;
    const opened = getRig(rates.get(source.id) ?? present ?? DEFAULT_RATE);
    await startRig(opened);
    if (superseded()) return;
    const r = await load(source, superseded, opened);
    if (!r) return;
    r.guitar.currentTime = 0;
    await r.guitar.play();
    if (superseded()) return;
    setCurrent({ id: source.id, state: 'playing' });
  } catch (e) {
    // A superseded load can fail just because it was replaced; only report the current one.
    if (superseded()) return;
    setCurrent(null);
    throw e;
  }
}
