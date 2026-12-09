/** Stools v2: every stool on the home page; each stool goes Material → Form → Seat → Legs → Design, every step editable. */
import {useEffect, useMemo, useState} from 'react';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {asymmetricalLegs, build, connectorModeOf, type Pt} from '../../stools2/engine';
import {initKernel, offset, union, type Region} from '../../flatpack/region';
import {legMmToPad, seatMmToPad} from '../../stools2/strengthen';
import {Mark} from '../ui/Shapes';
import {DesignStep} from './DesignStep';
import {StrengthStep} from './StrengthStep';
import {CrossbarStep} from './CrossbarStep';
import {LegPlacementStep} from './LegPlacementStep';
import {FormStep, LegStep, MaterialStep, SeatStep} from './Steps';
import {createDesign, go, removeDesign, stepHash, storageWorks, STEPS, update, useDesign, useDesigns, useRoute, type Design2, type Step} from './store';

const ready = initKernel({locateFile: () => wasmUrl});

function Home() {
  const designs = useDesigns();
  return (
    <>
      <header className="d2-head">
        <h1>Stools</h1>
        <button type="button" className="d2-btn d2-btn-big" onClick={() => { const d = createDesign(); go(stepHash(d.id, 'material')); }}>New stool</button>
      </header>
      {!storageWorks() && <p className="d2-warn d2-project-notice" role="status">This browser is not keeping stools between visits, so they last only until the page closes.</p>}
      {designs.length > 0 && <ul className="d2-home">
        {designs.map(d => (
          <li key={d.id} className="d2-tile">
            <a href={stepHash(d.id, d.step)}>
              <Thumb d={d} />
              <b>{d.name}</b>
            </a>
            <button type="button" className="d2-del" aria-label={`Delete ${d.name}`} onClick={() => { if (confirm(`Delete ${d.name}? This cannot be undone.`)) removeDesign(d.id); }}>×</button>
          </li>
        ))}
      </ul>}
    </>
  );
}

/** The seat and leg drawings as the stool is now: with any strengthening material added (pad inches). */
function thumbShapes(d: Design2): {seat: Region; leg: Region} {
  const own = (pts: Pt[] | null | undefined): Region => (pts?.length ? [pts.map(([x, y]) => [x, y] as [number, number])] : []);
  const seat = own(d.inputs.seat), leg = own(d.inputs.leg);
  if (!d.inputs.adds?.length || !d.layout) return {seat, leg};
  try {
    const b = build(d.inputs, d.layout), lay = d.layout;
    // Grown a hair so it overlaps the drawing it was cut against, leaving no seam.
    const join = (drawn: Region, added: Region, toPad: (q: [number, number]) => Pt) => (added.length ? union(drawn, offset(added.map(l => l.map(q => toPad(q))), 0.01, 'Round', 8)) : drawn);
    return {seat: join(seat, b.added.seat, q => seatMmToPad(lay, q)), leg: b.legTf ? join(leg, b.added.leg, q => legMmToPad(b, q)) : leg};
  } catch { return {seat, leg}; }
}

function Thumb({d}: {d: Design2}) {
  const {seat, leg} = useMemo(() => thumbShapes(d), [d.inputs, d.layout]); // eslint-disable-line react-hooks/exhaustive-deps
  const path = (r: Region) => r.map(l => `M${l.map(([x, y]) => `${x.toFixed(2)} ${(-y).toFixed(2)}`).join('L')}Z`).join('');
  return (
    <svg viewBox="-13 -19 26 20" className="d2-thumb" aria-hidden="true">
      {seat.length > 0 && <path d={path(seat)} fillRule="evenodd" transform="translate(-6.5 -12) scale(0.45)" />}
      {leg.length > 0 && <path d={path(leg)} fillRule="evenodd" transform="translate(6.5 0) scale(0.95)" />}
    </svg>
  );
}

function Rail({children}: {children?: React.ReactNode}) {
  return (
    <div className="d2-rail">
      {children}
      <a href="../" className="d2-mark-link" aria-label="Probable Pieces home"><Mark /></a>
    </div>
  );
}

function Stepper({d, step}: {d: Design2; step: Step}) {
  return (
    <nav className="d2-stepper" aria-label="Design steps" id="stool-workflow">
      <div className="d2-project-header">
        <a href="#/" className="d2-back"><span aria-hidden="true">↖</span>All stools</a>
        <input className="d2-name" value={d.name} title={d.name} aria-label="Stool name" onChange={e => update(d.id, () => ({name: e.target.value}))} />
      </div>
      <ol>
        {STEPS.filter(s => s.id === 'crossbar' ? d.inputs.structure === 'parallel' : s.id === 'placement' ? d.inputs.structure === 'asymmetrical' : true).map(s => (
          <li key={s.id}>
            <a href={stepHash(d.id, s.id)} aria-current={s.id === step ? 'step' : undefined} onClick={() => update(d.id, () => ({step: s.id}))}>
              {s.label}
              {d.completedSteps?.includes(s.id) && <span className="d2-step-complete" role="img" aria-label="Completed" />}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Editor({id, step, cutFiles}: {id: string; step: Step; cutFiles?: boolean}) {
  const d = useDesign(id);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => { if (step === 'strength') window.scrollTo(0, 0); }, [step]);
  if (!d) return <div className="d2-home-shell"><Rail /><main className="d2-main"><p className="d2-warn">That stool is not in this browser. <a href="#/">See all stools</a>.</p></main></div>;
  const blocked = (step === 'design' || step === 'strength') && (!d.inputs.seat || !d.inputs.leg ||
    d.inputs.structure === 'asymmetrical' && asymmetricalLegs(d.inputs).some(leg => !leg.profile.outline || !leg.line));
  return (
    <div className={collapsed ? 'd2-workspace is-collapsed' : 'd2-workspace'}>
      <Rail>
        <button type="button" className="d2-rail-toggle" aria-label={collapsed ? 'Show design steps' : 'Hide design steps'} aria-controls="stool-workflow" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          <span aria-hidden="true">{collapsed ? '›' : '‹'}</span>
        </button>
      </Rail>
      <aside className="d2-sidebar" hidden={collapsed}><Stepper d={d} step={step} /></aside>
      <main className="d2-main" aria-label={STEPS.find(s => s.id === step)?.label}>
        {step === 'strength' && <header className="d2-strength-heading">
          <h1 className="d2-page-title">Strength</h1>
          {!blocked && (d.layout || d.inputs.structure === 'asymmetrical') &&
            <a className="d2-next-button" href={`${stepHash(d.id, 'design')}?view=cut-files`}
              onClick={() => update(d.id, () => ({step: 'design'}))}><span aria-hidden="true">↖</span> Cut Files</a>}
        </header>}
        {step !== 'strength' && step !== 'seat' && step !== 'legs' && step !== 'design' && step !== 'material' && <h1 className="d2-page-title">{STEPS.find(s => s.id === step)?.label}</h1>}
        {step === 'material' && <MaterialStep d={d} />}
        {step === 'form' && <FormStep d={d} />}
        {step === 'seat' && <SeatStep d={d} />}
        {step === 'legs' && <LegStep d={d} />}
        {step === 'crossbar' && (d.inputs.structure === 'parallel' && d.inputs.leg
          ? <CrossbarStep d={d} />
          : <p className="d2-warn">Draw a parallel leg panel to use this step.</p>)}
        {step === 'placement' && d.inputs.structure === 'asymmetrical' && <LegPlacementStep d={d} />}
        {step === 'design' && (blocked ? <p className="d2-warn">Finish the seat, legs, and any required placement lines first.</p> : <DesignStep key={d.id} d={d} openCutFiles={cutFiles} />)}
        {step === 'strength' && (blocked || (!d.layout && d.inputs.structure !== 'asymmetrical') ? <p className="d2-warn">Design the stool first.</p> : <StrengthStep key={d.id} d={d} />)}
      </main>
    </div>
  );
}

export function Stools2App() {
  const route = useRoute();
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { ready.then(() => setOk(true), e => setErr(String(e))); }, []);
  return (
    <div className="st d2">
      {ok && route.page !== 'home' ? <Editor key={route.id} id={route.id} step={route.step} cutFiles={route.cutFiles} /> : (
        <div className="d2-home-shell">
          <Rail />
          <main className="d2-overview">
            {err ? <p className="d2-warn d2-project-notice" role="alert">The geometry engine did not load: {err}</p> : !ok ? <p className="d2-muted d2-project-notice" role="status">Loading…</p> : <Home />}
          </main>
        </div>
      )}
    </div>
  );
}
