/**
 * The Stools Survey review page (/survey/review/): every contest entry, newest first, with its stool rebuilt in 3D
 * from the design it sent, its build problems, its answers and its cut files. The entries come from
 * /api/stools-survey-submission behind the reviewer login (user "reviewer"); the page itself holds no data.
 */
import {useCallback, useEffect, useMemo, useState} from 'react';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {initKernel} from '../../../flatpack/region';
import {build, defaultLayout, type Build, type Inputs, type Issue, type Layout} from '../../../stools2/engine';
import {plainIssue, TIPPING_ISSUE} from '../plainIssues';
import {View3D} from '../View3D';
import {zip} from './zip';

const API = '/api/stools-survey-submission';
/** The geometry kernel the stools are rebuilt with: it loads once, while the entries load. */
const kernel = initKernel({locateFile: () => wasmUrl});
type KernelState = 'loading' | 'ready' | 'error';

/** Short labels and prompts, including the retired ninth question for older entries. */
const QUESTIONS: [string, string][] = [
  ['Creative control', 'I had control over the creative decisions that shaped the final product.'],
  ['Intentional', 'I was intentional about the creative decisions I made.'],
  ['Effort', 'I put physical or mental effort into this work.'],
  ['Reflects me', 'The finished product reflects my values, personality, and identity.'],
  ['Worked independently', 'I worked independently during the creative process.'],
  ['Easy to try designs', 'The tool made it easy to try several different stool designs.'],
  ['Explored without repetition', 'I could explore multiple designs without a lot of repetitive work.'],
  ['Would make more', 'If manufacturing original pieces were easier, I would do it more often.'],
  ['Wanted more agent help to build', 'I wish the agent had been more helpful in making my stool buildable.'],
];

const STYLE: Record<string, string> = {crossed: 'Crossed', parallel: 'Parallel-leg', asymmetrical: 'Asymmetrical'};

interface Entry {
  id: string; submittedAt: string; participantName: string; answers: number[]; comments?: string;
  elapsedSeconds: number; issues?: Issue[]; sheetCount: number;
  design: {name: string; inputs: Inputs; layout?: Layout | null};
}
type Loop = [number, number][];
/** One cut sheet as the entry saved it (fab.ts Sheet): its files, and its parts for drawing it. */
interface SheetFiles {
  svg?: string; inside?: string; outside?: string; dxf?: string;
  w: number; h: number; outline?: Loop; keepOut?: Loop[];
  parts?: {id: number; outline: Loop[]; label?: {at: [number, number]; size: number; text: string}}[];
}
interface FullEntry {cut: {sheets: SheetFiles[]}; cncInstructions: string}

type Load = {kind: 'loading'} | {kind: 'signin'} | {kind: 'error'; text: string} | {kind: 'ready'; entries: Entry[]};

const duration = (s: number) => s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min`
  : `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min`;
const when = (iso: string, long = false) => new Date(iso).toLocaleString(undefined, long
  ? {dateStyle: 'medium', timeStyle: 'short'} : {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const styleOf = (e: Entry) => STYLE[e.design.inputs.structure] ?? e.design.inputs.structure;
const idFromHash = () => decodeURIComponent(location.hash.slice(1));

function modelOf(e: Entry): Build | null {
  try { return build(e.design.inputs, e.design.layout ?? defaultLayout(e.design.inputs)); } catch { return null; }
}

/** What the entry sent, as files: the whole entry, the CNC instructions and each sheet's cut files. */
function filesOf(full: FullEntry): {name: string; text: string}[] {
  const files = [{name: 'entry.json', text: JSON.stringify(full, null, 2)}];
  if (typeof full.cncInstructions === 'string') files.push({name: 'cnc-instructions.txt', text: full.cncInstructions});
  full.cut.sheets.forEach((sheet, i) => {
    for (const [file, text] of [['inside.svg', sheet.inside], ['outside.svg', sheet.outside], ['layout.dxf', sheet.dxf]] as const) {
      if (typeof text === 'string') files.push({name: `sheet-${i + 1}-${file}`, text});
    }
  });
  return files;
}

const pathOf = (loops: Loop[]) => loops.map(l => `M${l.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`).join('');

/** A cut sheet drawn the way the survey's Assemble step draws it (DesignStep CutSheet), without moving parts. */
function SheetPreview({sheet, label}: {sheet: SheetFiles & {parts: NonNullable<SheetFiles['parts']>}; label: string}) {
  return <svg viewBox={`0 0 ${sheet.w} ${sheet.h}`} role="img" aria-label={label}>
    <rect width={sheet.w} height={sheet.h} fill="#fff" stroke="#888" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    {sheet.outline && <path d={pathOf([sheet.outline])} fill="#edf3f5" stroke="#667982" />}
    {sheet.keepOut?.map((loop, i) => <path key={i} d={pathOf([loop])} fill="#f8ded9" stroke="#aa3327" />)}
    {sheet.parts.map(part => <g key={part.id} className="sr-sheet-part">
      <path d={pathOf(part.outline)} fillRule="evenodd" />
      {part.label && <text x={part.label.at[0]} y={part.label.at[1]} fontSize={part.label.size}
        textAnchor="middle" dominantBaseline="central">{part.label.text}</text>}
    </g>)}
  </svg>;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReviewApp() {
  const [load, setLoad] = useState<Load>({kind: 'loading'});
  const [selected, setSelected] = useState(idFromHash);
  const [exploded, setExploded] = useState(false);
  const [kernelState, setKernelState] = useState<KernelState>('loading');

  useEffect(() => { kernel.then(() => setKernelState('ready'), () => setKernelState('error')); }, []);
  useEffect(() => {
    fetch(`${API}?format=json`, {cache: 'no-store'}).then(async response => {
      if (response.status === 401) return setLoad({kind: 'signin'});
      if (!response.ok) {
        return setLoad({kind: 'error', text: response.status === 503
          ? 'Entry storage is unavailable right now. Try again in a minute.'
          : `The entries could not be loaded (error ${response.status}).`});
      }
      setLoad({kind: 'ready', entries: await response.json()});
    }).catch(() => setLoad({kind: 'error', text: 'The server could not be reached.'}));
  }, []);
  useEffect(() => {
    const onHash = () => setSelected(idFromHash());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  const entries = load.kind === 'ready' ? load.entries : [];
  const current = entries.find(e => e.id === selected) ?? entries[0];
  const pick = useCallback((id: string) => { history.replaceState(null, '', `#${id}`); setSelected(id); }, []);

  // Up and down arrows (or k and j) step through the entries.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, summary')) return;
      const step = event.key === 'ArrowDown' || event.key === 'j' ? 1 : event.key === 'ArrowUp' || event.key === 'k' ? -1 : 0;
      const next = step && current && entries[entries.indexOf(current) + step];
      if (!next) return;
      event.preventDefault();
      pick(next.id);
      document.getElementById(`sr-row-${next.id}`)?.scrollIntoView({block: 'nearest'});
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [entries, current, pick]);

  const averages = useMemo(() => QUESTIONS.map((_, i) => {
    const values = entries.map(e => e.answers[i]).filter(v => v > 0);
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  }), [entries]);

  return <div className="d2 sr">
    <header className="sr-head">
      <h1>Stools Survey entries</h1>
      {load.kind === 'ready' && <span className="sr-count">{entries.length} {entries.length === 1 ? 'entry' : 'entries'}</span>}
      <nav className="sr-head-links">
        {entries.length > 0 && <a href={`${API}?format=csv`}>Export answers for Excel</a>}
        <a href="/survey/">Open the survey</a>
      </nav>
    </header>
    {load.kind === 'loading' && <p className="sr-note">Loading entries…</p>}
    {load.kind === 'signin' && <div className="sr-note">
      <p>Sign in with the reviewer login to see the entries.</p>
      <a className="d2-btn sr-btn" href={API}>Sign in</a>
    </div>}
    {load.kind === 'error' && <p className="sr-note sr-bad" role="alert">{load.text}</p>}
    {load.kind === 'ready' && !entries.length && <p className="sr-note">No entries yet.</p>}
    {current && <div className="sr-body">
      <nav className="sr-list" aria-label="Entries, newest first">
        {entries.map(e => <button key={e.id} id={`sr-row-${e.id}`} className="sr-row" aria-current={e === current} onClick={() => pick(e.id)}>
          <strong>{e.design.name}</strong>
          <span>{e.participantName || 'No name given'}</span>
          <small>{styleOf(e)} · {when(e.submittedAt)}</small>
        </button>)}
        <p className="sr-keys">↑ ↓ steps through the entries</p>
      </nav>
      <EntryView e={current} kernelState={kernelState} averages={averages} exploded={exploded} setExploded={setExploded} />
    </div>}
  </div>;
}

function EntryView({e, kernelState, averages, exploded, setExploded}: {e: Entry; kernelState: KernelState; averages: (number | null)[]; exploded: boolean; setExploded: (on: boolean) => void}) {
  const model = useMemo(() => kernelState === 'ready' ? modelOf(e) : null, [e, kernelState]);
  const [full, setFull] = useState<FullEntry | 'loading' | 'error'>('loading');
  useEffect(() => {
    let live = true;
    setFull('loading');
    fetch(`${API}?id=${encodeURIComponent(e.id)}`, {cache: 'no-store'})
      .then(response => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
      .then(entry => { if (live) setFull(entry); }, () => { if (live) setFull('error'); });
    return () => { live = false; };
  }, [e.id]);

  const issues = [...new Map((model?.issues ?? e.issues ?? []).flatMap(issue =>
    TIPPING_ISSUE.test(issue.text) ? issue.level === 'error' ? [['Adjust the leg layout to continue.', issue.level] as const] : []
      : [[plainIssue(issue.text), issue.level] as const])).entries()]
    .sort((a, b) => (a[1] === 'error' ? 0 : 1) - (b[1] === 'error' ? 0 : 1));
  const files = typeof full === 'object' ? filesOf(full) : [];
  const zipName = [slug(e.design.name), slug(e.participantName)].filter(Boolean).join('-') || 'stool';

  return <main className="sr-detail">
    <section className="sr-main">
      <header className="sr-title">
        <h2>{e.design.name}</h2>
        <p>{e.participantName || 'No name given'} · sent {when(e.submittedAt, true)} · {duration(e.elapsedSeconds)} in the survey</p>
        <p className="sr-facts">{styleOf(e)} · {e.design.inputs.heightIn} in tall{model ? ` · ${model.parts.length} parts` : ''} · {e.sheetCount} {e.sheetCount === 1 ? 'sheet' : 'sheets'}</p>
      </header>
      <div className="sr-stage">
        {model ? <View3D b={model} exploded={exploded} />
          : <p className="sr-note">{kernelState === 'loading' ? 'Loading the 3D model…' : 'This stool could not be rebuilt in 3D.'}</p>}
        <div className="sr-seg" role="group" aria-label="3D view">
          <button aria-pressed={!exploded} onClick={() => setExploded(false)}>Assembled</button>
          <button aria-pressed={exploded} onClick={() => setExploded(true)}>Exploded</button>
        </div>
        <small className="sr-hint">Drag to turn · scroll to zoom</small>
      </div>
      <h3>Cut sheets</h3>
      {full === 'loading' && <p className="sr-quiet">Loading cut sheets…</p>}
      {full === 'error' && <p className="sr-bad">The cut sheets could not be loaded.</p>}
      {typeof full === 'object' && <div className="sr-sheets">
        {full.cut.sheets.map((sheet, i) => <figure key={i}>
          {sheet.parts ? <SheetPreview sheet={{...sheet, parts: sheet.parts}} label={`Cut sheet ${i + 1}`} />
            : sheet.svg && <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet.svg)}`} alt={`Cut sheet ${i + 1}`} />}
          <figcaption>Sheet {i + 1} · {(sheet.w / 25.4).toFixed(0)} × {(sheet.h / 25.4).toFixed(0)} in</figcaption>
        </figure>)}
      </div>}
    </section>

    <aside className="sr-side">
      <section>
        <h3>Buildable?</h3>
        {issues.length ? <ul className="sr-issues">{issues.map(([text, level]) => <li key={text} className={level}>{text}</li>)}</ul>
          : <p className="sr-ok">No build problems found.</p>}
      </section>
      <section>
        <h3>Answers</h3>
        <ol className="sr-answers">{QUESTIONS.slice(0, e.answers.length).map(([label, question], i) => {
          const value = e.answers[i];
          return <li key={label} title={question}>
            <span className="sr-q">{label}</span>
            <span className="sr-scale" role="img" aria-label={value ? `${value} of 7` : 'Not asked'}>
              {Array.from({length: 7}, (_, k) => <i key={k} className={k < (value ?? 0) ? 'on' : ''} />)}
            </span>
            <b>{value ?? '–'}</b>
            <small>{averages[i] === null ? '' : `avg ${averages[i]!.toFixed(1)}`}</small>
          </li>;
        })}</ol>
        <p className="sr-quiet">1 strongly disagree, 7 strongly agree. Hover a row for the full question.</p>
      </section>
      <section>
        <h3>Other thoughts</h3>
        <p className="sr-comments">{e.comments?.trim() || <span className="sr-quiet">None</span>}</p>
      </section>
      <section>
        <h3>Files</h3>
        <button className="d2-btn sr-btn" disabled={!files.length} onClick={() => save(zip(files), `${zipName}.zip`)}>Download all files (.zip)</button>
        {files.length > 0 && <details className="sr-files">
          <summary>One file at a time</summary>
          <ul>{files.map(file => <li key={file.name}>
            <button className="sr-link" onClick={() => save(new Blob([file.text]), file.name)}>{file.name}</button>
          </li>)}</ul>
        </details>}
      </section>
    </aside>
  </main>;
}
