/**
 * Leg step: the ground zone and seat zone drawn on the pad, and Verify, which makes every leg drawing stand and seat
 * properly with the smallest change (see verifyLeg). Design waits until the current drawings have been verified.
 */
import {useState} from 'react';
import {drawSig, IN, type Pt} from '../../stools2/engine';
import {GROUND_ZONE_IN, SEAT_ZONE_IN, verifyLeg, type VerifyResult} from '../../stools2/verify';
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

/** Translucent zones on the leg pad (pad inches; the pad flips y, so draw at −y). */
export function LegZones({x0, x1, under, last}: {x0: number; x1: number; under: number; last?: VerifyResult | null}) {
  const path = (r: [number, number][][]) => r.map(l => `M${l.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L')}Z`).join('');
  return (
    <g className="d2-zones" pointerEvents="none">
      <rect x={x0} y={-GROUND_ZONE_IN} width={x1 - x0} height={GROUND_ZONE_IN} className="d2-zone d2-zone-ground" />
      <text x={x0 + 0.3} y={-GROUND_ZONE_IN + 0.45} className="d2-zone-label">Ground zone: may be flattened</text>
      <rect x={x0} y={-under} width={x1 - x0} height={SEAT_ZONE_IN} className="d2-zone d2-zone-seat" />
      <text x={x0 + 0.3} y={-under + SEAT_ZONE_IN - 0.25} className="d2-zone-label">Seat zone: may be adjusted to fit the seat</text>
      {last && <><path d={path(last.added as [number, number][][])} className="d2-verify-added" /><path d={path(last.removed as [number, number][][])} className="d2-verify-removed" /></>}
    </g>
  );
}

/** onResult: each leg drawing's result, in legDrawings order (null for one Verify could not read), or null after Undo. */
export function LegVerify({d, under, onResult}: {d: Design2; under: number; onResult?: (v: (VerifyResult | null)[] | null) => void}) {
  const [report, setReport] = useState<{changes: string[]; warnings: string[]} | null>(null);
  const [undo, setUndo] = useState<Design2['inputs'] | null>(null);
  const verified = legsVerified(d);
  const drawn = legDrawings(d).every(x => x.outline && x.outline.length >= 3);

  const run = () => {
    const before = d.inputs;
    const legs = legDrawings(d), changes: string[] = [], warnings: string[] = [], sigs: string[] = [];
    let inputs = {...d.inputs};
    const results: (VerifyResult | null)[] = [];
    legs.forEach((x, n) => {
      const v = verifyLeg(x.outline, x.holes, under);
      results[n] = v;
      if (!v) return;
      const name = legs.length > 1 ? `Leg ${n + 1}: ` : '';
      changes.push(...v.changes.map(c => name + c));
      warnings.push(...v.warnings.map(w => name + w));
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
    update(d.id, () => ({inputs, legVerified: sigs}));
    setUndo(changes.length ? before : null);
    setReport({changes, warnings});
    onResult?.(results);
  };

  return (
    <div className={'d2-verify' + (verified ? ' is-ok' : '')}>
      <div>
        <b>{verified ? '✓ Verified: the legs stand on the floor and seat properly.' : 'Verify the legs before designing.'}</b>
        {!verified && <p className="d2-muted d2-small">Verify flattens the feet inside the ground zone ({GROUND_ZONE_IN} in) and sets the top on the seat line inside the seat zone ({SEAT_ZONE_IN} in), changing as little of your drawing as it can.</p>}
        {report && report.changes.length > 0 && <ul className="d2-small">{report.changes.map((c, k) => <li key={k}>{c}</li>)}</ul>}
        {report && !report.changes.length && <p className="d2-small d2-muted">Nothing needed changing.</p>}
        {report && report.warnings.map((w, k) => <p key={k} className="d2-warn d2-small">{w}</p>)}
      </div>
      <div className="d2-verify-btns">
        {undo && <button type="button" className="d2-btn" onClick={() => { update(d.id, () => ({inputs: undo, legVerified: []})); setUndo(null); setReport(null); onResult?.(null); }}>Undo</button>}
        <button type="button" className="d2-btn d2-btn-go" disabled={!drawn} onClick={run}>{verified ? 'Verify again' : 'Verify'}</button>
      </div>
    </div>
  );
}

export {IN};
