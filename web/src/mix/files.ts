export const rate = 48000;
const MB = 1024 * 1024;
export type Rig = { first: File; second?: File; cab?: File };

export function files(rig: Rig) {
  return [rig.first, rig.second, rig.cab].filter((f): f is File => !!f);
}

export function checkStage(file: File, type: 'nam' | 'ir') {
  if (!file.size || file.size > 4 * MB || !validName(file.name) ||
      !(type === 'nam' ? /\.nam$/i : /\.wav$/i).test(file.name)) {
    throw new Error('Choose a ' + (type === 'nam' ? 'NAM' : 'WAV') + ' file up to 4 MiB with a short filename.');
  }
}

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 128 && !/[/\\]/.test(name);
}

// Keep the original file bytes. A rig contains no DI recording or backing track.
async function stage(file: File, type: 'nam' | 'ir') {
  checkStage(file, type);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return { type, name: file.name, data: btoa(raw) };
}

export async function saveRig(rig: Rig, gain: number) {
  const stages = [await stage(rig.first, 'nam')];
  if (rig.second) stages.push(await stage(rig.second, 'nam'));
  if (rig.cab) stages.push(await stage(rig.cab, 'ir'));
  const name = rig.first.name.slice(0, -4) || 'Rig';
  const outputGainDb = 20 * Math.log10(gain);
  if (!(Math.abs(outputGainDb) <= 120)) throw new Error('The playback gain is out of range.');
  const json = JSON.stringify({ format: 't3k-mix', version: 1, name, sampleRate: rate, outputGainDb, stages });
  return new Blob([json], { type: 'application/json' });
}

export async function readRig(file: File): Promise<Rig> {
  const bad = new Error('Choose a valid .mix.json rig saved by this demo.');
  if (file.size > 18 * MB) throw bad;
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== 't3k-mix' || data.version !== 1 || !validName(data.name) || data.sampleRate !== rate ||
        typeof data.outputGainDb !== 'number' || !(Math.abs(data.outputGainDb) <= 120) ||
        !Array.isArray(data.stages) || !data.stages.length || data.stages.length > 3) throw bad;
    const rig: Partial<Rig> = {};
    for (const { type, name, data: raw } of data.stages) {
      if (!validName(name) || typeof raw !== 'string' || raw.length > 4 * Math.ceil(4 * MB / 3) || rig.cab) throw bad;
      const decoded = atob(raw);
      if (btoa(decoded) !== raw) throw bad;
      const bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
      const f = new File([bytes], name);
      checkStage(f, type);
      if (type === 'nam' && !rig.first) rig.first = f;
      else if (type === 'nam' && !rig.second) rig.second = f;
      else if (type === 'ir' && rig.first) rig.cab = f;
      else throw bad;
    }
    if (!rig.first) throw bad;
    return { ...rig, first: rig.first };
  } catch {
    throw bad;
  }
}

// Browser resampling can add edge transients and ripple to a perfectly constant
// source. Check repeated PCM frames before decodeAudioData changes the rate.
export function constantPcm(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  let stride = 0;
  for (let p = 12; p + 8 <= bytes.byteLength;) {
    const tag = view.getUint32(p);
    const size = view.getUint32(p + 4, true);
    p += 8;
    if (p + size > bytes.byteLength) return false;
    if (tag === 0x666d7420 && size >= 16) { // fmt
      if (![1, 3, 0xfffe].includes(view.getUint16(p, true))) return false;
      stride = view.getUint16(p + 12, true);
    }
    if (tag === 0x64617461 && stride && size >= stride) { // data
      const data = new Uint8Array(bytes, p, size);
      for (let i = stride; i < size; i++) if (data[i] !== data[i - stride]) return false;
      return true;
    }
    p += size + size % 2;
  }
  return false;
}

// Standard little-endian 24-bit PCM. Playback trim is applied once at the output.
export function makeWav(buffer: AudioBuffer, gain: number) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const size = buffer.length * channels.length * 3;
  // RIFF chunks end on a word boundary. The pad is outside the data chunk.
  const bytes = new ArrayBuffer(44 + size + size % 2);
  const view = new DataView(bytes);
  const text = (offset: number, tag: string) => new Uint8Array(bytes, offset).set(new TextEncoder().encode(tag));
  text(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels.length * 3, true);
  view.setUint16(32, channels.length * 3, true);
  view.setUint16(34, 24, true);
  text(36, 'data');
  view.setUint32(40, size, true);
  let p = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (const channel of channels) {
      const sample = Math.round(Math.max(-1, Math.min(1, channel[i] * gain)) * 0x7fffff);
      view.setInt16(p, sample, true);
      view.setUint8(p + 2, sample >> 16);
      p += 3;
    }
  }
  return new Blob([bytes], { type: 'audio/wav' });
}
