import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import logo from '../assets/t3k.svg';
import { checkArena, compare, player, type Comparison } from './audio';
import { advance, checkEntries, draw, heatLabel, maxEntries, pedal, type Round } from './arena';
import { record } from './record';
import { checkStage, files, makeWav, readRig, saveRig, type Rig } from './files';
import './style.css';

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Check the files and try again.';
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

type PickerProps = {
  label: string;
  accept: string;
  value?: File;
  optional?: boolean;
  onChange: (file?: File) => void;
};

function Picker({ label, accept, value, optional, onChange }: PickerProps) {
  const prompt = accept === '.nam,.mix.json' ? 'NAM or saved rig' : accept.slice(1).toUpperCase();
  return (
    <div className="picker">
      <label>
        <span>{label}{optional && ' · optional'}</span>
        <strong title={value?.name}>{value?.name ?? '+ Choose ' + prompt}</strong>
        <input type="file" accept={accept} aria-label={label} onChange={event => {
          const file = event.target.files?.[0];
          if (file) onChange(file);
          event.target.value = '';
        }} />
      </label>
      {value && optional && <button aria-label={'Clear ' + label} onClick={() => onChange()}>×</button>}
    </div>
  );
}

function Setup() {
  const [dry, setDry] = useState<File>();
  const [mix, setMix] = useState<File>();
  const [recorder, setRecorder] = useState<ReturnType<typeof record>>();
  const [seconds, setSeconds] = useState<number>();
  const [rigs, setRigs] = useState<Partial<Rig>[]>([{}, {}]);
  const [arena, setArena] = useState(false);
  const [entries, setEntries] = useState<File[]>([]);
  const [round, setRound] = useState<Round>();
  const [session, setSession] = useState<Comparison>();
  const [midi, setMidi] = useState<MIDIAccess>();
  const [rendering, setRendering] = useState<AbortController>();
  const [level, setLevel] = useState(70);
  const [solo, setSolo] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const ready = dry && !recorder && (arena ? entries.length >= 2 : rigs.every(rig => rig.first));

  useEffect(() => () => rendering?.abort(), [rendering]);
  useEffect(() => () => recorder?.cancel(), [recorder]);

  function startRecording() {
    setSeconds(undefined);
    setError('');
    setRecorder(record(setSeconds, (file, reason) => {
      setRecorder(undefined);
      if (reason) setError(errorMessage(reason));
      if (file) setDry(file);
    }));
  }

  function edit() {
    setSession(undefined);
    setRound(undefined);
    setMidi(undefined);
    setLevel(70);
    setSolo(false);
  }

  function chooseEntries(files: File[]) {
    try {
      checkEntries(files);
      setEntries(files);
      setError('');
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  function change(index: number, patch: Partial<Rig>, replace = false) {
    setError('');
    setRigs(all => all.map((rig, i) => i === index ? (replace ? patch : { ...rig, ...patch }) : rig));
  }
  async function pick(index: number, key: keyof Rig, file?: File) {
    try {
      if (key === 'first' && file?.name.toLowerCase().endsWith('.mix.json')) {
        setBusy('Reading rig…');
        change(index, await readRig(file), true);
      } else {
        if (file) checkStage(file, key === 'cab' ? 'ir' : 'nam');
        change(index, { [key]: file });
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy('');
    }
  }
  async function run(next?: Round) {
    if (!dry || !ready || busy) return;
    const controller = new AbortController();
    setRendering(controller);
    setSession(undefined);
    setRound(next);
    setError('');
    setBusy(arena && !next ? 'Checking rigs…' : 'Reading recordings…');
    try {
      if (arena && !next) {
        await checkArena(entries, setBusy, controller.signal);
        controller.signal.throwIfAborted();
        next = draw(entries);
        setRound(next);
        setBusy('Reading recordings…');
      }
      const heat = next ? next.heats[next.winners.length] : rigs as Rig[];
      const result = await compare(dry, mix, heat, setBusy, controller.signal);
      if (!controller.signal.aborted) setSession(result);
    } catch (reason) {
      edit();
      if (!controller.signal.aborted) setError(errorMessage(reason));
    } finally {
      setRendering(undefined);
      setBusy('');
    }
  }

  if (session) return <Listen session={session} edit={edit} level={level} solo={solo} setLevel={setLevel} setSolo={setSolo}
    round={round} next={run} midi={midi} setMidi={setMidi} />;

  if (rendering) return (
    <section>
      <h2>{round ? heatLabel(round) : arena ? 'Tone Arena' : 'Blind comparison'}</h2>
      <p role="status">{busy}</p>
      <button onClick={() => rendering.abort()}>Cancel</button>
    </section>
  );

  return (
    <section>
      <p className="lead">Compare rigs on the same take. The player shuffles the rigs and matches their output levels.</p>
      <h2>Recordings</h2>
      <p>Record a riff or choose a dry WAV. For a backing track, use the same start point. The shorter clip sets the loop.</p>
      <div className="recorder">
        {recorder ? <>
          <span role="status">{seconds === undefined ? 'Waiting for input…' : 'Recording · ' + seconds.toFixed(1) + ' s'}</span>
          <button disabled={seconds === undefined} onClick={recorder.stop}>Stop and use</button>
          <button onClick={recorder.cancel}>Cancel</button>
        </> : <>
          <button disabled={!!busy} onClick={startRecording}>Record DI</button>
          <span>Default device, input 1 · 30 s max · No monitoring</span>
        </>}
      </div>
      <fieldset disabled={!!busy || !!recorder}>
        <div className="tracks">
          <Picker label="Dry guitar or bass" accept=".wav" value={dry} onChange={file => { setError(''); setDry(file); }} />
          <Picker label="Backing without your part" optional accept=".wav" value={mix} onChange={file => { setError(''); setMix(file); }} />
        </div>
        <div className="modes" role="group" aria-label="Comparison mode">
          <button aria-pressed={!arena} onClick={() => { setArena(false); setError(''); }}>Signal chains</button>
          <button aria-pressed={arena} onClick={() => { setArena(true); setError(''); }}>Tone Arena</button>
        </div>
        {arena ? <>
          <p>Pick one favorite per group of up to four. Winners meet in the next round. Only the final winner is revealed.</p>
          <div className="picker">
            <label>
              <span>Choose 2 to {maxEntries} files together · 48 kHz NAM or .mix.json</span>
              <strong>{entries.length ? entries.length + ' rigs selected · Replace files' : '+ Choose rigs'}</strong>
              <input aria-label="Arena rigs" type="file" multiple accept=".nam,.mix.json" onChange={event => {
                if (event.target.files?.length) chooseEntries(Array.from(event.target.files));
                event.target.value = '';
              }} />
            </label>
          </div>
        </> : <>
          <p>Start with a 48 kHz NAM capture or reopen a .mix.json rig. Add a second capture or a cabinet if needed.</p>
          {rigs.map((rig, index) => (
            <fieldset className="rig" key={index} aria-label={'Rig ' + (index + 1)}>
              <span className="num">{index + 1}</span>
              <Picker label="First capture" accept=".nam,.mix.json" value={rig.first}
                onChange={file => pick(index, 'first', file)} />
              <Picker label="Second capture" accept=".nam" optional value={rig.second}
                onChange={file => pick(index, 'second', file)} />
              <Picker label="Cabinet IR" accept=".wav" optional value={rig.cab}
                onChange={file => pick(index, 'cab', file)} />
              {rigs.length > 2 && <button className="remove" aria-label={'Remove rig ' + (index + 1)}
                onClick={() => setRigs(rigs.filter((_, i) => i !== index))}>×</button>}
            </fieldset>
          ))}
        </>}
        <div className="actions">
          {!arena && rigs.length < 4 && <button onClick={() => setRigs([...rigs, {}])}>+ Add rig</button>}
          <button className="primary" onClick={() => run()} disabled={!ready} aria-live="polite">
            {busy || (arena ? 'Start Tone Arena →' : 'Start blind comparison →')}
          </button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

const Waveform = memo(function Waveform({ clip }: { clip: AudioBuffer }) {
  const input = clip.getChannelData(0);
  const peaks = Array.from({ length: 180 }, (_, i) => {
    let peak = 0;
    for (let j = Math.floor(input.length * i / 180); j < input.length * (i + 1) / 180; j++) {
      peak = Math.max(peak, Math.abs(input[j]));
    }
    return peak;
  });
  const max = Math.max(...peaks, 0.00001);
  return (
    <svg viewBox="0 0 720 100" preserveAspectRatio="none" aria-hidden="true">
      {peaks.map((peak, i) => {
        const height = Math.max(2, 94 * Math.sqrt(peak / max));
        return <rect key={i} x={i * 4} y={50 - height / 2} width="2.5" height={height} rx="1.25" />;
      })}
    </svg>
  );
});

type MidiProps = { midi?: MIDIAccess; setMidi: (access?: MIDIAccess) => void };

function Switches({ move, midi, setMidi }: MidiProps & { move: (step: number) => void }) {
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
          event.target instanceof HTMLInputElement) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      move(event.key === 'ArrowLeft' ? -1 : 1);
    }
    window.addEventListener('keydown', key);
    return () => {
      mounted.current = false;
      window.removeEventListener('keydown', key);
    };
  }, [move]);

  useEffect(() => {
    if (!midi) return;
    const listeners = new Map<MIDIInput, (event: MIDIMessageEvent) => void>();
    function detach(input: MIDIInput) {
      input.removeEventListener('midimessage', listeners.get(input)!);
      listeners.delete(input);
      void input.close();
    }
    function sync() {
      for (const input of listeners.keys()) {
        if (input.state === 'disconnected') detach(input);
      }
      midi?.inputs.forEach(input => {
        if (listeners.has(input) || input.state !== 'connected') return;
        const step = pedal();
        const receive = (event: MIDIMessageEvent) => {
          if (!event.data) return;
          const direction = step(event.data);
          if (direction && !document.hidden) move(direction);
        };
        listeners.set(input, receive);
        input.addEventListener('midimessage', receive);
      });
      setMessage(listeners.size ? 'Previous / next · CC 80 / 81, notes 60 / 62 or programs 0 / 1' : 'Waiting for a MIDI input…');
    }
    midi.addEventListener('statechange', sync);
    sync();
    return () => {
      midi.removeEventListener('statechange', sync);
      listeners.forEach((_, input) => detach(input));
    };
  }, [midi, move]);

  async function toggleMidi() {
    setMessage('');
    if (midi) return setMidi();
    setPending(true);
    try {
      const access = await navigator.requestMIDIAccess();
      if (mounted.current) setMidi(access);
    } catch {
      setMessage('MIDI unavailable. Use the arrow keys or buttons.');
    } finally {
      setPending(false);
    }
  }
  return <>
    <div className="switches">
      <button onClick={() => move(-1)} title="Left arrow">← Previous</button>
      <button onClick={() => move(1)} title="Right arrow">Next →</button>
      {'requestMIDIAccess' in navigator && <button aria-pressed={!!midi} disabled={pending} onClick={toggleMidi}>
        {midi ? 'Disable MIDI' : 'Enable MIDI'}
      </button>}
    </div>
    {message && <p role="status">{message}</p>}
  </>;
}

type ListenProps = MidiProps & {
  session: Comparison;
  level: number;
  solo: boolean;
  setLevel: (level: number) => void;
  setSolo: (solo: boolean) => void;
  edit: () => void;
  round?: Round;
  next: (round: Round) => void;
};

function Listen({ session, edit, round, next, midi, setMidi, level, solo, setLevel, setSolo }: ListenProps) {
  const [active, setActive] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const transport = useRef<ReturnType<typeof player> | null>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const letter = 'ABCD'[active];
  const winner = session.choices[active];
  const mix = solo ? 0 : level / 100;
  const count = session.choices.length;
  const move = useCallback((step: number) => setActive(i => (i + step + count) % count), [count]);
  const final = round?.heats.length === 1;
  const won = final && revealed;

  useEffect(() => {
    playButton.current?.focus();
    const hide = () => { void transport.current?.context.suspend(); };
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      const current = transport.current;
      if (current) {
        current.context.onstatechange = null;
        void current.context.close();
      }
    };
  }, []);
  useEffect(() => {
    transport.current?.select(active, mix);
  }, [active, mix]);
  useEffect(() => {
    if (!playing) return;
    let id: number;
    function frame() {
      if (cursor.current && transport.current) cursor.current.style.left = transport.current.progress() * 100 + '%';
      id = requestAnimationFrame(frame);
    }
    frame();
    return () => cancelAnimationFrame(id);
  }, [playing]);

  async function toggle() {
    try {
      setError('');
      transport.current ??= player(session, active, mix);
      const { context } = transport.current;
      context.onstatechange = () => setPlaying(context.state === 'running');
      if (playing) await context.suspend();
      else await context.resume();
      setPlaying(context.state === 'running');
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  return (
    <section>
      <p className="lead">{won ? 'Your Tone Arena winner' :
        'Use the arrow keys or buttons to switch rigs without restarting the loop.'}</p>
      <div className="transport">
        <div className="bar">
          <button className="play" ref={playButton} onClick={toggle}>{playing ? 'Ⅱ  Pause' : '▶  Play'}</button>
          <span>{session.dry.duration.toFixed(2)} s loop</span>
          {session.backing && <div className="segments">
            <button aria-pressed={!solo} onClick={() => setSolo(false)}>In mix</button>
            <button aria-pressed={solo} onClick={() => setSolo(true)}>Solo</button>
          </div>}
        </div>
        <div className="wave"><Waveform clip={session.dry} /><div className="cursor" ref={cursor} /></div>
        {session.backing && <label className="slider">Backing level
          <input type="range" min="0" max="100" disabled={solo} value={level}
            onChange={event => setLevel(Number(event.target.value))} />
          <span>{solo ? 'Muted' : level + '%'}</span>
        </label>}
      </div>
      <div className="heading">
        <h2>{round ? (won ? 'Winner · Rig ' + letter : heatLabel(round)) :
          revealed ? 'Choose a rig' : 'Blind comparison'}</h2><span>RMS matched</span>
      </div>
      <div className="choices">
        {session.choices.map(({ rig }, i) => won && i !== active ? null : (
          <button key={i} aria-pressed={i === active} onClick={() => setActive(i)}>
            <b>{'ABCD'[i]}</b>
            <span>{revealed ? files(rig).map(f => f.name).join(' → ') : 'Rig ' + 'ABCD'[i]}</span>
          </button>
        ))}
      </div>
      {!won && <Switches move={move} midi={midi} setMidi={setMidi} />}
      <div className="actions">
        <button onClick={edit}>← Edit rigs</button>
        {revealed ? <>
          <button onClick={() => download(makeWav(winner.audio, winner.gain), 'Rig-' + letter + '.wav')}>Save solo WAV</button>
          <button className="primary" onClick={async () => {
            try { download(await saveRig(winner.rig, winner.gain), 'Rig-' + letter + '.mix.json'); }
            catch (reason) { setError(errorMessage(reason)); }
          }}>Save rig {letter}</button>
        </> : round && !final ?
          <button className="primary" onClick={() => next(advance(round, winner.index))}>
            Advance rig {letter} →
          </button> :
          <button className="primary" onClick={() => setRevealed(true)}>
            {final ? 'Pick rig ' + letter + ' and reveal' : 'Reveal rigs'}
          </button>}
      </div>
      {revealed && <p>Saved rigs include copies of the model and IR files. Keep them private unless you have permission to share.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export default function App() {
  return (
    <>
      <header><a href="/"><img src={logo} alt="TONE3000 API examples" /></a><span>Local audio only</span></header>
      <main>
        <h1>Find my tone in the mix</h1>
        <Setup />
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
