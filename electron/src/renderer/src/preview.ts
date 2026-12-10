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

const DEMO_INPUT = inputs[0];
const STOCK_AMP = models[0];
const STOCK_CAB = irs[0];

interface Rig {
  context: AudioContext;
  amp: NamNode;
  cab: IrNode;
  guitar: HTMLAudioElement;
}

let rig: Promise<Rig> | null = null;

// Built on the first play, which is a user gesture, as browsers require.
function getRig(): Promise<Rig> {
  rig ??= (async () => {
    const context = new AudioContext();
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
  })();
  rig.catch(() => (rig = null));
  return rig;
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

async function loadInto({ context, amp, cab }: Rig, source: PreviewSource): Promise<void> {
  const file = await fileOf(source);
  if (source.kind === 'ir') {
    const [nam, ir] = await Promise.all([
      fetchModel(STOCK_AMP.url),
      file.arrayBuffer().then((bytes) => context.decodeAudioData(bytes)),
    ]);
    await amp.loadModel(nam);
    cab.load(ir);
    return;
  }
  const [nam, ir] = await Promise.all([
    file.text(),
    source.kind === 'amp-head' ? fetchIr(context, STOCK_CAB.url) : null,
  ]);
  await amp.loadModel(nam);
  cab.load(ir, { mix: STOCK_CAB.mix });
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

/** Stop whatever is playing. */
export function stopPreview(): void {
  setCurrent(null);
  void rig?.then(({ guitar }) => guitar.pause());
}

/** Play `source`, or stop it if it is the one playing. Rejects if it fails to load. */
export async function togglePreview(source: PreviewSource): Promise<void> {
  if (current?.id === source.id) return stopPreview();

  setCurrent({ id: source.id, state: 'loading' });
  // A later toggle supersedes this one while it loads.
  const superseded = () => current?.id !== source.id;
  try {
    const r = await getRig();
    r.guitar.pause();
    await loadInto(r, source);
    if (superseded()) return;
    await r.context.resume();
    r.guitar.currentTime = 0;
    await r.guitar.play();
    if (superseded()) return r.guitar.pause();
    setCurrent({ id: source.id, state: 'playing' });
  } catch (e) {
    if (!superseded()) setCurrent(null);
    throw e;
  }
}
