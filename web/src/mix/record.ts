import { makeWav, rate } from './files.ts';
import { level } from './audio.ts';

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
}

function recording(samples: Float32Array) {
  if (samples.length < rate / 2) throw new Error('Record at least half a second.');
  const audio = new AudioBuffer({ numberOfChannels: 1, sampleRate: rate, length: samples.length });
  audio.getChannelData(0).set(samples);
  level(audio);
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

  function finish(file?: File, error?: unknown) {
    if (finished) return;
    finished = true;
    window.removeEventListener('pagehide', cancel);
    clearTimeout(timer);
    if (stream) release(stream);
    source?.disconnect();
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.onprocessorerror = null;
    }
    void context?.close();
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
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (finished) return release(input);
    stream = input;
    for (const track of input.getTracks()) track.onended = failed;
    timer = window.setTimeout(failed, 10000);
    context = new AudioContext({ sampleRate: rate });
    await Promise.all([context.resume(), context.audioWorklet.addModule('/mix-input.js')]);
    if (finished) return;
    node = new AudioWorkletNode(context, 'mix-input', {
      numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit',
    });
    node.onprocessorerror = failed;
    node.port.onmessage = ({ data }) => {
      if (finished) return;
      if (typeof data === 'number') {
        progress(data);
        return;
      }
      try { finish(recording(data)); }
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
