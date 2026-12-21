// This worklet is a sink. The input never reaches an output or the speakers.
class MixInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(30 * sampleRate);
    this.frames = 0;
    this.nextUpdate = 0;
    this.port.onmessage = () => this.finish();
  }

  finish() {
    if (!this.samples) return;
    const data = this.samples.subarray(0, this.frames);
    this.samples = null;
    this.port.postMessage(data, [data.buffer]);
  }

  process(inputs) {
    if (!this.samples) return false;
    const input = inputs[0][0];
    if (!input) return true;
    const count = Math.min(input.length, this.samples.length - this.frames);
    this.samples.set(input.subarray(0, count), this.frames);
    this.frames += count;
    if (this.frames === this.samples.length) {
      this.finish();
      return false;
    }
    if (this.frames >= this.nextUpdate) {
      this.port.postMessage(this.frames / sampleRate);
      this.nextUpdate = this.frames + sampleRate / 10;
    }
    return true;
  }
}

registerProcessor('mix-input', MixInput);
