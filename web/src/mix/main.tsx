import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import logo from '../assets/t3k.svg';
import { checkArena, compare, player, type Comparison } from './audio';
import { advance, checkEntries, draw, heatLabel, maxEntries, pedal, type Round } from './arena';
import { record } from './record';
import { checkStage, files, makeWav, readRig, saveRig, type Rig } from './files';
import { ErrorBanner } from '../components/ErrorBanner';
import { Spinner } from '../components/Spinner';
import { Icon } from './Icon';
import amp from './amp.svg';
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

function Intro({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="intro">
      <h1>{title}</h1>
      <p>{hint}</p>
      <img src={amp} alt="" width="270" height="104" />
    </div>
  );
}

function Notice({ message, dismiss }: { message: string; dismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [message]);
  return <div ref={ref}><ErrorBanner message={message} onDismiss={dismiss} /></div>;
}

const stages = [
  { key: 'first', label: 'First capture', accept: '.nam,.mix.json' },
  { key: 'second', label: 'Second capture', accept: '.nam' },
  { key: 'cab', label: 'Cabinet IR', accept: '.wav' },
] as const;

type PickerProps = {
  label: string;
  accept: string;
  value?: File;
  optional?: boolean;
  icon?: 'wave' | 'tracks';
  onChange: (file?: File) => void;
};

function Picker({ label, accept, value, optional, icon, onChange }: PickerProps) {
  const id = useId();
  const prompt = accept === '.nam,.mix.json' ? 'NAM or rig' : accept.slice(1).toUpperCase();
  const action = (optional && !icon ? 'Add ' : 'Choose ') + prompt;
  return (
    <div className="picker">
      <label className={optional && !value ? 'optional' : undefined}>
        {icon && <Icon name={icon} />}
        <span className="field-name">{label}{optional && <small>Optional</small>}</span>
        <strong id={id}>{value ? value.name : <>
          {!icon && <Icon name={optional ? 'plus' : 'upload'} />}
          {action}
        </>}</strong>
        <input type="file" accept={accept} title={value ? 'Replace ' + value.name : action}
          aria-label={optional ? label + ' (optional)' : label} aria-describedby={id} onChange={event => {
          const file = event.target.files?.[0];
          if (file) onChange(file);
          event.target.value = '';
        }} />
      </label>
      {value && optional && <button aria-label={'Clear ' + label} onClick={() => onChange()}><Icon name="close" /></button>}
    </div>
  );
}

function ArenaPicker({ entries, choose }: { entries: File[]; choose: (files: File[]) => void }) {
  const action = entries.length ? 'Replace files' : 'Choose files';
  return (
    <label className="arena-picker">
      <Icon name={entries.length ? 'check' : 'upload'} />
      <span id="arena-count">
        <strong>{entries.length ? entries.length + ' rigs selected' : 'Choose 2 to ' + maxEntries + ' rigs together'}</strong>
        {entries.length
          ? entries.slice(0, 4).map(file => file.name).join(', ') + (entries.length > 4 ? ' and ' + (entries.length - 4) + ' more' : '')
          : '48 kHz NAM captures or saved .mix.json rigs'}
      </span>
      <b>{action}</b>
      <input aria-label={action + ' for Arena rigs'} title={action} aria-describedby="arena-count"
        type="file" multiple accept=".nam,.mix.json" onChange={event => {
        if (event.target.files?.length) choose(Array.from(event.target.files));
        event.target.value = '';
      }} />
    </label>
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
    <section className="loading">
      <Spinner />
      <h1>{round ? heatLabel(round) : arena ? 'Tone Arena' : 'Blind comparison'}</h1>
      <p role="status">{busy}</p>
      <button onClick={() => rendering.abort()}>Cancel</button>
    </section>
  );

  const disabled = !!busy || !!recorder;
  return (
    <>
      <Intro title="Find my tone in the mix" hint="Compare rigs on one riff. We shuffle the order and match the levels." />
      <section className="recordings">
        <div className="recorder">
          <h2>Recordings</h2>
          {recorder ? <>
            <span className="recording" role="status">
              {seconds === undefined ? 'Waiting for input…' : <>Recording · <span role="timer">{seconds.toFixed(1)} s</span></>}
            </span>
            <button disabled={seconds === undefined} onClick={recorder.stop}>Stop and use</button>
            <button onClick={recorder.cancel}>Cancel</button>
          </> : <>
            <span>Default device, input 1 · 30 s max · No monitoring</span>
            <button className="record" disabled={!!busy} onClick={startRecording}>Record DI</button>
          </>}
        </div>
        <fieldset className="tracks" disabled={disabled}>
          <Picker label="Dry guitar or bass" icon="wave" accept=".wav" value={dry} onChange={file => { setError(''); setDry(file); }} />
          <Picker label="Backing without your part" icon="tracks" optional accept=".wav" value={mix} onChange={file => { setError(''); setMix(file); }} />
        </fieldset>
        <p>Align the WAVs. The shorter clip sets the loop.</p>
      </section>
      <fieldset className="rigs" aria-label="Rigs" disabled={disabled}>
        <div className="modes" role="group" aria-label="Comparison mode">
          <button aria-pressed={!arena} onClick={() => { setArena(false); setError(''); }}>
            <Icon name="chain" /> Signal chains
          </button>
          <button aria-pressed={arena} onClick={() => { setArena(true); setError(''); }}>
            <Icon name="trophy" /> Tone Arena
          </button>
        </div>
        {arena ? <>
          <p>Pick a favorite from each group of up to four. Only the final winner is revealed.</p>
          <ArenaPicker entries={entries} choose={chooseEntries} />
        </> : <>
          <p>Start with a 48 kHz NAM capture or a saved .mix.json rig.</p>
          <div className="column-names" aria-hidden="true">
            <span>Rig</span>
            {stages.map(({ key, label }) => <span key={key}>{label}{key !== 'first' && <small>Optional</small>}</span>)}
          </div>
          {rigs.map((rig, index) => (
            <fieldset className="rig" key={index} aria-label={'Rig ' + (index + 1)}>
              <b className="num"><span>Rig </span>{index + 1}</b>
              {stages.map(({ key, label, accept }) => (
                <Picker key={key} label={label} accept={accept} optional={key !== 'first'}
                  value={rig[key]} onChange={file => pick(index, key, file)} />
              ))}
              {rigs.length > 2 && <button className="remove" aria-label={'Remove rig ' + (index + 1)}
                onClick={() => setRigs(rigs.filter((_, i) => i !== index))}><Icon name="close" /></button>}
            </fieldset>
          ))}
        </>}
        <div className="actions">
          {!arena && rigs.length < 4 && <button onClick={() => setRigs([...rigs, {}])}><Icon name="plus" /> Add rig</button>}
          <button className="primary" onClick={() => run()} disabled={!ready} aria-live="polite">
            {busy || (arena ? 'Start Tone Arena' : 'Start blind comparison')} <Icon name="right" />
          </button>
        </div>
      </fieldset>
      {error && <Notice message={error} dismiss={() => setError('')} />}
    </>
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
      <g id="peaks">{peaks.map((peak, i) => {
        const height = Math.max(2, 94 * Math.sqrt(peak / max));
        return <rect key={i} x={i * 4} y={50 - height / 2} width="2.5" height={height} rx="1.25" />;
      })}</g>
      <use href="#peaks" />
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
      <button onClick={() => move(-1)} title="Left arrow" aria-keyshortcuts="ArrowLeft"><Icon name="left" /> Previous</button>
      <button onClick={() => move(1)} title="Right arrow" aria-keyshortcuts="ArrowRight">Next <Icon name="right" /></button>
      {'requestMIDIAccess' in navigator && <button aria-pressed={!!midi} disabled={pending} onClick={toggleMidi}>
        <Icon name="midi" /> {midi ? 'Disable MIDI' : 'Enable MIDI'}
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
  const wave = useRef<HTMLDivElement>(null);
  const time = useRef<HTMLSpanElement>(null);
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
      if (wave.current && transport.current) {
        const progress = transport.current.progress();
        wave.current.style.setProperty('--progress', progress * 100 + '%');
        const elapsed = (progress * session.dry.duration).toFixed(2);
        if (time.current && time.current.textContent !== elapsed) time.current.textContent = elapsed;
      }
      id = requestAnimationFrame(frame);
    }
    frame();
    return () => cancelAnimationFrame(id);
  }, [playing, session]);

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
    <>
      <Intro title={round ? (won ? 'Your Tone Arena winner' : 'Tone Arena') : revealed ? 'Choose your rig' : 'Blind comparison'}
        hint={won ? 'Play your winning sound and save it for later.' :
          revealed ? 'Select a rig to save its chain or export the solo WAV.' :
            'Switch rigs with the buttons or arrow keys. The loop keeps playing.'} />
      <section className="transport" aria-label="Loop player">
        <div className="bar">
          <button className="play" aria-label={playing ? 'Pause' : 'Play'} ref={playButton} onClick={toggle}>
            <Icon name={playing ? 'pause' : 'play'} />
          </button>
          <div className="time"><span ref={time}>0.00</span> / {session.dry.duration.toFixed(2)} s</div>
          {session.backing && <div className="segments" role="group" aria-label="Playback mode">
            <button aria-pressed={!solo} onClick={() => setSolo(false)}>In mix</button>
            <button aria-pressed={solo} onClick={() => setSolo(true)}>Solo</button>
          </div>}
        </div>
        <div className="wave" ref={wave}><Waveform clip={session.dry} /><div className="cursor" /></div>
        {session.backing && <label className="slider">
          <Icon name="tracks" /> Backing level
          <input type="range" min="0" max="100" disabled={solo} value={level}
            aria-label="Backing level" aria-valuetext={level + '%'} onChange={event => setLevel(Number(event.target.value))} />
          <span>{solo ? 'Muted' : level + '%'}</span>
        </label>}
      </section>
      <section className="listen">
        <div className="heading">
          <h2>{round ? (won ? <><Icon name="trophy" /> Winner · Rig {letter}</> : heatLabel(round)) :
            revealed ? 'Signal chains' : 'Compare rigs'}</h2>
          <span><Icon name="mix" /> RMS matched</span>
        </div>
        <div role="group" aria-label="Rigs" className={'choices' + (revealed ? ' revealed' : '') + (playing ? ' playing' : '')}>
          {session.choices.map(({ rig }, i) => won && i !== active ? null : (
            <button key={i} aria-pressed={i === active}
              aria-label={revealed ? undefined : 'Rig ' + 'ABCD'[i]} onClick={() => setActive(i)}>
              <b>{'ABCD'[i]}</b>
              {revealed ? <span>{files(rig).map(f => f.name).join(' → ')}</span> :
                <i className="signal" aria-hidden="true"><i /><i /><i /><i /><i /></i>}
            </button>
          ))}
        </div>
        <div className="sr-only" role="status">Rig {letter}{revealed && ' · ' + files(winner.rig).map(f => f.name).join(', ')}</div>
        {!won && <Switches move={move} midi={midi} setMidi={setMidi} />}
        <div className="actions">
          <button onClick={edit}><Icon name="left" /> Edit rigs</button>
          {revealed ? <>
            <button onClick={() => download(makeWav(winner.audio, winner.gain), 'Rig-' + letter + '.wav')}>
              <Icon name="download" /> Save solo WAV
            </button>
            <button className="primary" onClick={async () => {
              try { download(await saveRig(winner.rig, winner.gain), 'Rig-' + letter + '.mix.json'); }
              catch (reason) { setError(errorMessage(reason)); }
            }}><Icon name="download" /> Save rig {letter}</button>
          </> : round && !final ?
            <button className="primary" onClick={() => next(advance(round, winner.index))}>
              Advance rig {letter} <Icon name="right" />
            </button> :
            <button className="primary" onClick={() => setRevealed(true)}>
              {final && <Icon name="trophy" />}
              {final ? 'Pick rig ' + letter + ' and reveal' : 'Reveal rigs'}
            </button>}
        </div>
        {revealed && <p>Saved rigs include copies of the models and IRs. Keep them private unless you have permission to share.</p>}
        {error && <Notice message={error} dismiss={() => setError('')} />}
      </section>
    </>
  );
}

export default function App() {
  return (
    <>
      <header>
        <div>
          <a href="/"><img src={logo} alt="TONE3000 API examples" /></a>
          <span><Icon name="lock" /> Files stay on this device</span>
        </div>
      </header>
      <main><Setup /></main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
