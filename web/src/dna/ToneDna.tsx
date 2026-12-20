import { memo, useEffect, useRef, useState } from 'react';
import { fetchModel } from 'neural-amp-modeler-wasm';
import { models } from 'neural-amp-modeler-wasm/library';
import logo from '../assets/t3k.svg';
import { keys, metrics, rate, type Metric } from './probes';
import { analyze, type Result } from './render';
import { rank } from './rank';

const limit = 16;
type Source = { name: string; read: () => Promise<string> };
const examples = models.map(({ name, url }) => ({ name, read: () => fetchModel(url) }));

// Draw the actual pair of plucks, on a common scale across all rows.
const Envelope = memo(function Envelope({ samples }: { samples: Float32Array }) {
  const bars = 48;
  const step = samples.length / bars;
  let path = '';
  for (let b = 0; b < bars; b++) {
    let peak = 0;
    for (let i = b * step; i < (b + 1) * step; i++) peak = Math.max(peak, Math.abs(samples[i]));
    const height = Math.max(0.5, Math.round(peak * 40));
    path += `M${b * 3 + 1},${16 - height}V${16 + height}`;
  }
  return <svg viewBox="0 0 144 32" width="144" height="32" aria-hidden="true">
    <path d={path} stroke="currentColor" strokeWidth="2" />
  </svg>;
});

function local(file: File): Source {
  return {
    name: file.name,
    read: async () => {
      if (!/\.nam$/i.test(file.name)) throw new Error('Choose a .nam file.');
      if (file.size > 4 * 1024 * 1024) throw new Error('The limit is 4 MiB per file.');
      return file.text();
    },
  };
}

function save(rows: Result[], calibrate: boolean) {
  const blob = new Blob([JSON.stringify({
    probe: 'tone-dna-v1', rate, calibrationDbu: calibrate ? 12 : null,
    captures: rows.map(({ name, id, scores }) => ({ name, sha256: id, dB: scores })),
  }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'tone-dna.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function ToneDna() {
  const [rows, setRows] = useState<Result[]>([]);
  const [progress, setProgress] = useState('');
  const [messages, setMessages] = useState<string[]>([]);
  const [calibrate, setCalibrate] = useState(false);
  const [query, setQuery] = useState('');
  const [key, setKey] = useState<Metric>('attack');
  const [more, setMore] = useState(true);
  const [pin, setPin] = useState<Result>();
  const [playing, setPlaying] = useState('');
  const audio = useRef<AudioContext | null>(null);
  const player = useRef<AudioBufferSourceNode | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const batch = useRef(0);
  const locked = !!progress || rows.length >= limit;
  const results = rank(rows, query, key, more, pin);

  useEffect(() => () => {
    batch.current++;
    void audio.current?.close();
  }, []);

  async function add(sources: Source[]) {
    if (locked || !sources.length) return;
    const run = ++batch.current;
    const seen = new Set(rows.map(r => r.id));
    const jobs = sources.slice(0, limit - seen.size);
    setMessages(jobs.length === sources.length ? [] : ['Only the first available slots will be filled.']);
    setQuery('');
    for (const [i, job] of jobs.entries()) {
      setProgress(`Measuring ${i + 1} of ${jobs.length} · ${job.name}`);
      try {
        const json = await job.read();
        if (run !== batch.current) return;
        const row = await analyze(json, job.name, calibrate, seen);
        if (run !== batch.current) return;
        seen.add(row.id);
        setRows(prev => [...prev, row]);
      } catch (e) {
        if (run !== batch.current) return;
        const reason = e instanceof SyntaxError ? 'Invalid NAM file.'
          : e instanceof Error ? e.message.slice(0, 160) : 'Measurement failed.';
        setMessages(prev => [...prev, `${job.name} · ${reason}`]);
      }
    }
    setProgress('');
  }

  function stop() {
    player.current?.stop();
    player.current = null;
    setPlaying('');
  }

  async function listen(row: Result) {
    stop();
    if (playing === row.id) return;
    try {
      const context = audio.current ??= new AudioContext();
      const source = context.createBufferSource();
      source.buffer = context.createBuffer(1, row.plucks.length, rate);
      source.buffer.getChannelData(0).set(row.plucks);
      source.connect(context.destination);
      source.onended = () => {
        source.disconnect();
        if (player.current === source) { player.current = null; setPlaying(''); }
      };
      player.current = source;
      setPlaying(row.id);
      source.start();
      await context.resume();
    } catch {
      stop();
      setMessages(['Could not play audio. Check browser playback permissions.']);
    }
  }

  function result(row: Result) {
    const active = playing === row.id;
    const reference = pin === row;
    return <article key={row.id} className={reference ? 'reference' : ''}>
      <div className="identity">
        <button className="play" aria-label={`${active ? 'Stop' : 'Play'} ${row.name}`}
          aria-pressed={active} onClick={() => listen(row)}>{active ? '■' : '▶'}</button>
        <div><h3>{row.name}</h3><span title={row.id}>{row.source} · {row.id.slice(0, 6)}</span></div>
        <Envelope samples={row.plucks} />
      </div>
      <dl>
        {keys.map(k => <div key={k} className={k === key ? 'selected' : ''}>
          <dt>{metrics[k].name}</dt>
          <dd>{row.scores[k].toFixed(1).replace(/^-0\.0$/, '0.0')} <small>dB</small></dd>
        </div>)}
      </dl>
      <div className="buttons">
        <button aria-pressed={reference} onClick={() => setPin(reference ? undefined : row)}>
          {reference ? 'Unpin' : 'Pin'}
        </button>
        <button aria-label={`Remove ${row.name}`} onClick={() => {
          if (reference) setPin(undefined);
          if (active) stop();
          setRows(prev => prev.filter(r => r.id !== row.id));
        }}>×</button>
      </div>
    </article>;
  }

  return <>
    <header><div><img src={logo} alt="TONE3000" /><a href="/">All examples ↗</a></div></header>
    <main>
      <section className="title">
        <div><h1>Tone DNA</h1><p>Compare the way each capture responds to the same soft and hard notes.</p></div>
        <div className="buttons">
          <button disabled={locked} onClick={() => add(examples)}>Try library amps</button>
          <button className="primary" disabled={locked} onClick={() => input.current?.click()}>+ Add .nam files</button>
          <input hidden ref={input} aria-label="Local captures" type="file" multiple accept=".nam" onChange={event => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            void add(files.map(local));
          }} />
        </div>
      </section>
      <section className="options">
        <span>48 kHz · A2 · {rows.length} / {limit} captures</span>
        <label><input type="checkbox" checked={calibrate} disabled={!!progress || !!rows.length}
          onChange={e => setCalibrate(e.target.checked)} /> Calibrate to +12 dBu</label>
        {progress && <button onClick={() => { batch.current++; setProgress(''); }}>Cancel</button>}
        {!progress && rows.length > 0 && <button onClick={() => {
          stop(); setRows([]); setPin(undefined); setMessages([]); setQuery('');
        }}>Clear all</button>}
      </section>
      <div role="status">{progress}</div>
      {messages.length > 0 && <div role="alert">{messages.join(' • ')}</div>}

      {!rows.length ? <section className="intro">
        <h2>Listen for the difference</h2>
        <p>Pick local A2 files or download the example amps. Your files stay in this browser.</p>
        <div>{keys.map(k => <section key={k}>
          <h3>{metrics[k].name}</h3><p>{metrics[k].detail}</p>
        </section>)}</div>
      </section> : <>
        <div className="controls">
          <input aria-label="Search captures" type="search" placeholder="Search captures" value={query}
            onChange={e => setQuery(e.target.value)} />
          <div className="buttons">
            <select aria-label="Direction" value={more ? 'more' : 'less'} onChange={e => setMore(e.target.value === 'more')}>
              <option value="more">More</option><option value="less">Less</option>
            </select>
            <select aria-label="Response" value={key} onChange={e => setKey(e.target.value as Metric)}>
              {keys.map(k => <option key={k} value={k}>{metrics[k].name}</option>)}
            </select>
          </div>
          <button disabled={(!results.length && !pin) || !!progress} onClick={() => save(pin ? [pin, ...results] : results, calibrate)}>
            Save results ↓
          </button>
        </div>
        <p className="description"><strong>{metrics[key].name}</strong> · {metrics[key].detail}</p>
        {pin && <><h2>Reference</h2>{result(pin)}</>}
        <h2>{pin ? 'Closest on the other three measures' : 'Captures'} · {results.length}</h2>
        {results.map(result)}
        {!results.length && <p>No matches. Change the direction, search or reference.</p>}
        <p>Play to hear both plucks. Pin a capture to find similar responses with more or less of one trait.</p>
      </>}

      <details>
        <summary>How to read these measurements</summary>
        <p>Start with the same gear type. A cab can change the results. The engine runs the largest available
          model with no added speaker, effects or level matching during measurement.</p>
        <p>By default all models get the same digital levels. To compare captures with known analog levels, clear the list
          and enable calibration. Files without input calibration will be skipped.</p>
        <p>The preview uses one trim per model. The same gain is applied to both notes. Saved JSON includes
          measurements, file names and identifiers only. No audio or weights are exported.</p>
      </details>
    </main>
  </>;
}
