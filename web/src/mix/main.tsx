import { memo, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import logo from '../assets/t3k.svg';
import { compare, player, type Comparison } from './audio';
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

function Setup({ start }: { start: (session: Comparison) => void }) {
  const [dry, setDry] = useState<File>();
  const [mix, setMix] = useState<File>();
  const [rigs, setRigs] = useState<Partial<Rig>[]>([{}, {}]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const ready = dry && mix && rigs.every(rig => rig.first);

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
  async function run() {
    if (!dry || !mix || !ready || busy) return;
    setError('');
    setBusy('Reading recordings…');
    try {
      start(await compare(dry, mix, rigs as Rig[], setBusy));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy('');
    }
  }

  return (
    <section>
      <p className="lead">Compare up to four rigs on the same take. The player shuffles the rigs and matches their output levels.</p>
      <fieldset disabled={!!busy}>
        <h2>Recordings</h2>
        <p>Use WAV clips from the same start point, up to 30 seconds. The shorter clip sets the loop.</p>
        <div className="tracks">
          <Picker label="Dry guitar or bass" accept=".wav" value={dry} onChange={file => { setError(''); setDry(file); }} />
          <Picker label="Backing without your part" accept=".wav" value={mix} onChange={file => { setError(''); setMix(file); }} />
        </div>
        <h2>Signal chains</h2>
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
        <div className="actions">
          {rigs.length < 4 && <button onClick={() => setRigs([...rigs, {}])}>+ Add rig</button>}
          <button className="primary" onClick={run} disabled={!ready} aria-live="polite">
            {busy || 'Start blind comparison →'}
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

function Listen({ session, edit }: { session: Comparison; edit: () => void }) {
  const [active, setActive] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [level, setLevel] = useState(70);
  const [solo, setSolo] = useState(false);
  const [error, setError] = useState('');
  const transport = useRef<ReturnType<typeof player> | null>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const letter = 'ABCD'[active];
  const winner = session.choices[active];
  const mix = solo ? 0 : level / 100;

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
      <p className="lead">Switch rigs without restarting the loop. Reveal the names when you have a favorite.</p>
      <div className="transport">
        <div className="bar">
          <button className="play" ref={playButton} onClick={toggle}>{playing ? 'Ⅱ  Pause' : '▶  Play'}</button>
          <span>{session.dry.duration.toFixed(2)} s loop</span>
          <div className="segments">
            <button aria-pressed={!solo} onClick={() => setSolo(false)}>In mix</button>
            <button aria-pressed={solo} onClick={() => setSolo(true)}>Solo</button>
          </div>
        </div>
        <div className="wave"><Waveform clip={session.dry} /><div className="cursor" ref={cursor} /></div>
        <label className="slider">Backing level
          <input type="range" min="0" max="100" disabled={solo} value={level}
            onChange={event => setLevel(Number(event.target.value))} />
          <span>{solo ? 'Muted' : level + '%'}</span>
        </label>
      </div>
      <div className="heading">
        <h2>{revealed ? 'Choose a rig' : 'Blind comparison'}</h2><span>RMS matched</span>
      </div>
      <div className="choices">
        {session.choices.map(({ rig }, i) => (
          <button key={i} aria-pressed={i === active} onClick={() => setActive(i)}>
            <b>{'ABCD'[i]}</b>
            <span>{revealed ? files(rig).map(f => f.name).join(' → ') : 'Rig ' + 'ABCD'[i]}</span>
          </button>
        ))}
      </div>
      <div className="actions">
        <button onClick={edit}>← Edit rigs</button>
        {revealed ? <>
          <button onClick={() => download(makeWav(winner.audio, winner.gain), 'Rig-' + letter + '.wav')}>Save solo WAV</button>
          <button className="primary" onClick={async () => {
            try { download(await saveRig(winner.rig, winner.gain), 'Rig-' + letter + '.mix.json'); }
            catch (reason) { setError(errorMessage(reason)); }
          }}>Save rig {letter}</button>
        </> : <button className="primary" onClick={() => setRevealed(true)}>Reveal rigs</button>}
      </div>
      {revealed && <p>Saved rigs include copies of the model and IR files. Keep them private unless you have permission to share.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export default function App() {
  const [session, setSession] = useState<Comparison>();
  return (
    <>
      <header><a href="/"><img src={logo} alt="TONE3000 API examples" /></a><span>Local audio only</span></header>
      <main>
        <h1>Find my tone in the mix</h1>
        <div hidden={!!session}><Setup start={setSession} /></div>
        {session && <Listen session={session} edit={() => setSession(undefined)} />}
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
