/** Stools v2: every stool on the home page; each stool goes Material → Seat → Legs → Design, every step editable. */
import {useEffect, useState} from 'react';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {initKernel} from '../../flatpack/region';
import {StudioNav} from '../ui/Nav';
import {DesignStep} from './DesignStep';
import {StrengthStep} from './StrengthStep';
import {LegStep, MaterialStep, SeatStep} from './Steps';
import {createDesign, go, removeDesign, stepHash, storageWorks, STEPS, update, useDesign, useDesigns, useRoute, type Design2, type Step} from './store';

const ready = initKernel({locateFile: () => wasmUrl});

function Home() {
  const designs = useDesigns();
  return (
    <>
      <header className="d2-head">
        <h1>Stools <span className="d2-badge">v2</span></h1>
        <p>Set the sheet, pick parallel or crossed, draw the seat and one leg pane. The agent builds a flat-pack stool around your drawings, cut as drawn, with slots and tabs and no glue.</p>
      </header>
      {!storageWorks() && <p className="d2-warn">This browser is not keeping stools between visits, so they last only until the page closes.</p>}
      <ul className="d2-home">
        <li><button type="button" className="d2-tile d2-tile-new" onClick={() => { const d = createDesign(); go(stepHash(d.id, 'material')); }}><span aria-hidden="true">+</span><b>New stool</b></button></li>
        {designs.map(d => (
          <li key={d.id} className="d2-tile">
            <a href={stepHash(d.id, d.step)}>
              <Thumb d={d} />
              <b>{d.name}</b>
              <small>{d.inputs.heightIn} in · {d.inputs.structure} · {STEPS.find(s => s.id === d.step)?.label}</small>
            </a>
            <button type="button" className="d2-del" aria-label={`Delete ${d.name}`} onClick={() => { if (confirm(`Delete ${d.name}? This cannot be undone.`)) removeDesign(d.id); }}>×</button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Thumb({d}: {d: Design2}) {
  const path = (pts: [number, number][] | null) => pts ? `M${pts.map(([x, y]) => `${x.toFixed(2)} ${(-y).toFixed(2)}`).join('L')}Z` : '';
  return (
    <svg viewBox="-13 -19 26 20" className="d2-thumb" aria-hidden="true">
      {d.inputs.seat && <path d={path(d.inputs.seat)} transform="translate(-6.5 -12) scale(0.45)" />}
      {d.inputs.leg && <path d={path(d.inputs.leg)} transform="translate(6.5 0) scale(0.95)" />}
    </svg>
  );
}

function Stepper({d, step}: {d: Design2; step: Step}) {
  const done = (s: Step) => s === 'material' || (s === 'seat' && !!d.inputs.seat) || (s === 'legs' && !!d.inputs.leg) || (s === 'design' && !!d.layout) || (s === 'strength' && (d.fortifyChat?.length ?? 0) > 0);
  return (
    <nav className="d2-stepper" aria-label="Steps">
      <a href="#/" className="d2-back">← All stools</a>
      <input className="d2-name" value={d.name} aria-label="Stool name" onChange={e => update(d.id, () => ({name: e.target.value}))} />
      <ol>
        {STEPS.map((s, i) => (
          <li key={s.id}>
            <a href={stepHash(d.id, s.id)} aria-current={s.id === step ? 'step' : undefined} className={done(s.id) ? 'is-done' : ''} onClick={() => update(d.id, () => ({step: s.id}))}>
              <span>{i + 1}</span>{s.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Editor({id, step}: {id: string; step: Step}) {
  const d = useDesign(id);
  if (!d) return <p className="d2-warn">That stool is not in this browser. <a href="#/">See all stools</a>.</p>;
  const blocked = step === 'design' && (!d.inputs.seat || !d.inputs.leg);
  return (
    <>
      <Stepper d={d} step={step} />
      {step === 'material' && <MaterialStep d={d} />}
      {step === 'seat' && <SeatStep d={d} />}
      {step === 'legs' && <LegStep d={d} />}
      {step === 'design' && (blocked ? <p className="d2-warn">Draw the seat and a leg first.</p> : <DesignStep key={d.id} d={d} />)}
      {step === 'strength' && (!d.layout || !d.inputs.seat || !d.inputs.leg ? <p className="d2-warn">Design the stool first.</p> : <StrengthStep key={d.id} d={d} />)}
    </>
  );
}

export function Stools2App() {
  const route = useRoute();
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { ready.then(() => setOk(true), e => setErr(String(e))); }, []);
  return (
    <div className="st d2">
      <StudioNav current="forms" />
      <main className="d2-main">
        {err ? <p className="d2-warn">The geometry engine did not load: {err}</p> : !ok ? <p className="d2-muted">Loading…</p> : route.page === 'home' ? <Home /> : <Editor key={route.id} id={route.id} step={route.step} />}
      </main>
    </div>
  );
}
