/**
 * Leg step: Verify, which makes every leg drawing stand on the floor and meet the seat line (see verifyLeg: a flat top,
 * flat feet, and the height scaled to fit). Verify applies the changes and records the verified drawings in one step.
 */
import {useState} from 'react';
import {drawSig, IN, type Pt} from '../../stools2/engine';
import {verifyLeg, type VerifyResult} from '../../stools2/verify';
import {plainVerifyNote} from './plainIssues';
import {update, type Design2} from './store';

/** The leg drawings, first (shared) leg first, then an asymmetrical stool's own legs when they differ. */
export function legDrawings(d: Design2): {outline: Pt[] | null; holes: Pt[][]}[] {
  const i = d.inputs, out = [{outline: i.leg, holes: i.legHoles ?? []}];
  if (i.structure === 'asymmetrical' && i.asymmetrical?.identical === false) {
    const count = Math.max(2, Math.min(4, Math.round(i.asymmetrical.count ?? 3)));
    for (let n = 1; n < count; n++) { const p = i.asymmetrical.profiles[n - 1]; out.push({outline: p?.outline ?? null, holes: p?.holes ?? []}); }
  }
  return out;
}
const sigOf = (x: {outline: Pt[] | null; holes: Pt[][]}) => `${drawSig(x.outline)}|${x.holes.map(h => drawSig(h)).join(',')}`;
export const legsVerified = (d: Design2) => {
  const done = new Set(d.legVerified ?? []);
  return legDrawings(d).every(x => !x.outline || done.has(sigOf(x)));
};

/** What the last Verify changed, marked on the leg pad (pad inches; the pad flips y, so draw at −y). */
export function VerifyMarks({last}: {last?: VerifyResult | null}) {
  if (!last) return null;
  const path = (r: [number, number][][]) => r.map(l => `M${l.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L')}Z`).join('');
  return (
    <g pointerEvents="none">
      <path d={path(last.added as [number, number][][])} className="d2-verify-added" />
      <path d={path(last.removed as [number, number][][])} className="d2-verify-removed" />
    </g>
  );
}

/** onResult: each leg drawing's result, in legDrawings order (null for one Verify could not read), or null after Undo. */
export function LegVerify({d, under, onResult}: {d: Design2; under: number; onResult?: (v: (VerifyResult | null)[] | null) => void}) {
  // confirm: the verified signatures waiting on the user's Confirm, when Verify changed the legs.
  const [report, setReport] = useState<{warnings: string[]; signature: string; undo: Design2['inputs'] | null; confirm: string[] | null} | null>(null);
  const drawings = legDrawings(d);
  const drawn = drawings.every(x => x.outline && x.outline.length >= 3);
  const verified = drawn && legsVerified(d);
  const currentReport = report?.signature === JSON.stringify(drawings.map(sigOf)) ? report : null;
  const pending = !verified && !!currentReport?.confirm;

  const run = () => {
    const before = d.inputs;
    const legs = legDrawings(d), changes: string[] = [], warnings: string[] = [], sigs: string[] = [];
    let inputs = {...d.inputs};
    const results: (VerifyResult | null)[] = [];
    legs.forEach((x, n) => {
      const v = verifyLeg(x.outline, x.holes, under);
      results[n] = v;
      if (!v) {
        warnings.push(`Leg ${n + 1} could not be verified. Check the outline and try again.`);
        return;
      }
      const name = legs.length > 1 ? `Leg ${n + 1}: ` : '';
      changes.push(...v.changes.map(c => name + c));
      warnings.push(...v.warnings.map(w => name + plainVerifyNote(w, v.changes, v.scale)));
      if (!v.changes.length) { sigs.push(sigOf(x)); return; }
      if (n === 0) {
        const old = drawSig(inputs.leg), now = drawSig(v.outline);
        inputs = {...inputs, leg: v.outline, legHoles: v.holes,
          // A small, deliberate change: keep strengthening additions and protected areas on the new drawing.
          adds: inputs.adds?.map(a => (a.target === 'leg' && a.sig === old ? {...a, sig: now} : a)),
          protect: inputs.protect?.map(p => (p.target === 'leg' && p.sig === old ? {...p, sig: now} : p))};
      } else if (inputs.asymmetrical) {
        const profiles = [...inputs.asymmetrical.profiles];
        profiles[n - 1] = {...profiles[n - 1], outline: v.outline, holes: v.holes};
        inputs = {...inputs, asymmetrical: {...inputs.asymmetrical, profiles}};
      }
      sigs.push(sigOf({outline: v.outline, holes: v.holes}));
    });
    const updated = legDrawings({...d, inputs});
    // Scaled or flattened legs count as verified only once the user confirms the change.
    update(d.id, () => ({inputs, legVerified: changes.length ? [] : sigs}));
    setReport({warnings, signature: JSON.stringify(updated.map(sigOf)), undo: changes.length ? before : null, confirm: changes.length ? sigs : null});
    onResult?.(results);
  };

  return (
    <div className={'d2-verify' + (verified ? ' is-ok' : '')}>
      <div>
        <b>{verified ? 'Legs scaled/flattened & Ready for Assembly' : pending ? 'Legs scaled/flattened' : 'Stability and scale.'}</b>
        {pending && <p className="d2-muted d2-small">Confirm if you are okay with the new scale, or Undo to go back to your drawing.</p>}
        {!verified && !pending && <p className="d2-muted d2-small">Flattens the top for the seat, flattens the feet, and scales the height.</p>}
        {currentReport?.warnings.map((warning, k) => <p key={k} className="d2-warn d2-small">{warning}</p>)}
      </div>
      <div className="d2-verify-btns">
        {currentReport?.undo && <button type="button" className="d2-btn" onClick={() => {
          const undo = currentReport.undo;
          if (!undo) return;
          update(d.id, current => ({inputs: {...current.inputs, leg: undo.leg, legHoles: undo.legHoles,
            asymmetrical: undo.asymmetrical, adds: undo.adds, protect: undo.protect}, legVerified: []}));
          setReport(null);
          onResult?.(null);
        }}>Undo</button>}
        {pending && <button type="button" className="d2-btn d2-btn-go" onClick={() => {
          const sigs = currentReport?.confirm;
          if (!sigs) return;
          update(d.id, () => ({legVerified: sigs}));
          setReport({...currentReport, confirm: null});
        }}>Confirm</button>}
        {!verified && !pending && <button type="button" className="d2-btn d2-btn-go" disabled={!drawn} onClick={run}>
          {d.legVerified?.length ? 'Verify again' : 'Verify'}
        </button>}
      </div>
    </div>
  );
}

export {IN};
