import { rate } from './probes.ts';

// The probe leaves room for 6,347 samples of A2 history. A longer
// dilation can change the history without changing the weight count.
const cycle = [1, 3, 7, 17, 41, 101, 239];
const dilations = [...cycle, ...cycle, 1, 13, ...cycle];
const kernels = dilations.map((_, i) => i === 14 || i === 15 ? 15 : 6);

function same(values: unknown, expected: number[]) {
  return Array.isArray(values) && values.length === expected.length
    && expected.every((value, i) => value === values[i]);
}

export function checkCapture(json: string) {
  const root = JSON.parse(json);
  if (root?.sample_rate !== rate) throw new Error('Choose a 48 kHz A2 model.');
  const container = root.architecture === 'SlimmableContainer';
  const tiers = container ? root.config?.submodels : [{ model: root }];
  const unsupported = 'Choose a standard A2 Lite or Full capture.';
  if (!Array.isArray(tiers) || (container &&
    (tiers.length !== 2 || tiers[0]?.max_value !== 0.5 || tiers[1]?.max_value !== 1))) {
    throw new Error(unsupported);
  }
  for (const [i, tier] of tiers.entries()) {
    const model = tier?.model;
    // Some containers specify the rate once, on the outside.
    if (model?.sample_rate !== undefined && model.sample_rate !== rate) {
      throw new Error('Every model in the capture must use 48 kHz.');
    }
    const layers = model?.config?.layers;
    const layer = layers?.[0];
    const channels = layer?.channels;
    if (model?.architecture !== 'WaveNet' || !Array.isArray(layers) || layers.length !== 1
      || model.config.head != null || model.config.condition_dsp != null
      || layer?.input_size !== 1 || layer.condition_size !== 1 || layer.bottleneck !== channels
      || (channels !== 3 && channels !== 8) || (container && channels !== (i === 0 ? 3 : 8))
      || !same(layer.dilations, dilations) || !same(layer.kernel_sizes, kernels)
      || layer.head?.kernel_size !== 16 || layer.head.out_channels !== 1 || layer.head.bias !== true
      || !Array.isArray(model.weights) || model.weights.length !== (channels === 3 ? 1871 : 12146)
      || !model.weights.every(Number.isFinite)) {
      throw new Error(unsupported);
    }
  }
  const gear = root.metadata?.gear_type;
  return typeof gear === 'string' ? gear.slice(0, 40).replace(/_/g, ' ') : 'NAM';
}
