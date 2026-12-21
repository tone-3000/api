import { makeWav, rate } from './files.ts';
import { level } from './audio.ts';

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
}

async function recording(samples: Float32Array, sampleRate: number) {
  if (samples.length < sampleRate / 2) throw new Error('Record at least half a second.');
  let audio = new AudioBuffer({ numberOfChannels: 1, sampleRate, length: samples.length });
  audio.getChannelData(0).set(samples);
  level(audio);
  // Capture at the browser's native rate. Convert only once, after releasing the input.
  if (sampleRate !== rate) {
    const render = new OfflineAudioContext(1, Math.round(samples.length * rate / sampleRate), rate);
    const input = render.createBufferSource();
    input.buffer = audio;
    input.connect(render.destination);
    input.start();
    audio = await render.startRendering();
  }
  return new File([makeWav(audio, 1)], 'Recorded DI (' + audio.duration.toFixed(1) + ' s).wav', { type: 'audio/wav' });
}

// Called only by the record button. A permission request can outlive cancellation.
export function record(progress: (seconds: number) => void, done: (file?: File, error?: unknown) => void) {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let timer: number | undefined;
  let finished = false;
  let stopping = false;

  function closeInput() {
    clearTimeout(timer);
    if (stream) release(stream);
    stream = undefined;
    source?.disconnect();
    source = undefined;
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.onprocessorerror = null;
      node = undefined;
    }
    void context?.close();
    context = undefined;
  }
  function finish(file?: File, error?: unknown) {
    if (finished) return;
    finished = true;
    window.removeEventListener('pagehide', cancel);
    closeInput();
    done(file, error);
  }
  function cancel() {
    finish();
  }
  function failed() {
    finish(undefined, new Error('The audio input stopped. Check your device and try again.'));
  }
  function stop() {
    if (finished || stopping || !node) return;
    stopping = true;
    if (stream) release(stream);
    stream = undefined;
    clearTimeout(timer);
    timer = window.setTimeout(failed, 2000);
    node.port.postMessage('stop');
  }

  async function start() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Recording needs HTTPS or localhost and a browser with audio input support.');
    }
    const input = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (finished) return release(input);
    stream = input;
    for (const track of input.getTracks()) track.onended = failed;
    timer = window.setTimeout(failed, 10000);
    context = new AudioContext();
    const sampleRate = context.sampleRate;
    await Promise.all([context.resume(), context.audioWorklet.addModule('/mix-input.js')]);
    if (finished) return;
    node = new AudioWorkletNode(context, 'mix-input', {
      // Discrete mono takes input 1 unchanged, even if input 2 is silent or out of phase.
      numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'discrete',
    });
    node.onprocessorerror = failed;
    node.port.onmessage = async ({ data }) => {
      if (finished) return;
      if (typeof data === 'number') {
        progress(data);
        return;
      }
      closeInput();
      try { finish(await recording(data, sampleRate)); }
      catch (reason) { finish(undefined, reason); }
    };
    source = context.createMediaStreamSource(stream);
    source.connect(node);
    clearTimeout(timer);
    timer = window.setTimeout(stop, 31000);
    progress(0);
  }
  window.addEventListener('pagehide', cancel);
  void start().catch(reason => finish(undefined, reason));
  return { stop, cancel };
}
