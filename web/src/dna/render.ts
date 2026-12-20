import { NamEngine } from 'neural-amp-modeler-wasm';
import { makeProbe, measure, rate } from './probes';

export type Result = ReturnType<typeof measure> & {
  name: string;
  source: string;
  id: string;
};

const probe = makeProbe();

async function render(json: string, calibrate: boolean) {
  const model = JSON.parse(json);
  if (model?.sample_rate !== rate) throw new Error('Choose a 48 kHz A2 model.');
  const full = model.architecture === 'SlimmableContainer'
    ? model.config?.submodels?.at(-1)?.model
    : model;
  // Only the two A2 sizes have been characterized with this probe spacing.
  const layer = full?.config?.layers?.[0];
  if (full?.architecture !== 'WaveNet' || !Array.isArray(full.weights)
    || !full.weights.every(Number.isFinite)
    || !(layer?.channels === 3 && full.weights.length === 1871
      || layer?.channels === 8 && full.weights.length === 12146)) {
    throw new Error('Choose a standard A2 Lite or Full capture.');
  }

  const context = new OfflineAudioContext(1, probe.length, rate);
  const engine = await NamEngine.attach(context, { assetBaseUrl: '/engine/' });
  const node = await engine.createNode();
  try {
    await node.setNormalize(false);
    const info = await node.loadModel(json);
    if (calibrate) {
      if (!Number.isFinite(info.inputLevelDbu)) throw new Error('No input calibration. Try the digital comparison.');
      await node.setCalibration(12);
    }
    const source = context.createBufferSource();
    source.buffer = context.createBuffer(1, probe.length, rate);
    source.buffer.getChannelData(0).set(probe);
    source.connect(node).connect(context.destination);
    source.start();
    const rendered = await context.startRendering();
    const gear = model.metadata?.gear_type;
    const sourceType = typeof gear === 'string' ? gear.slice(0, 40).replace(/_/g, ' ') : 'NAM';
    return { ...measure(rendered.getChannelData(0)), source: sourceType };
  } finally {
    node.disconnect();
    // Some browsers stop servicing worklet messages after an offline render.
    // The entire context, including its private heap, is per capture.
    void node.dispose().catch(() => {});
  }
}

export async function analyze(json: string, name: string, calibrate: boolean, seen: ReadonlySet<string>): Promise<Result> {
  if (!window.isSecureContext) throw new Error('Open the page over HTTPS or localhost.');
  const bytes = new TextEncoder().encode(json);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (seen.has(id)) throw new Error('Already measured.');
  let timer: number | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('Offline audio timed out. Try another browser.')), 20000);
    });
    const data = await Promise.race([render(json, calibrate), timeout]);
    return { ...data, id, name };
  } finally {
    window.clearTimeout(timer);
  }
}
