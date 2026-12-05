/**
 * On a drawing step, when the stool is cut on a CNC router: says whether the bit can cut the drawing, marks the
 * spots it cannot, and offers one tap to make it cuttable with the smallest change (widening narrow notches and
 * small holes, filling only what is tiny). Protected areas are left alone, the number of holes and feet is kept,
 * a symmetric drawing stays symmetric, and strengthening additions follow the redrawn shape.
 */
import {useMemo, useState} from 'react';
import {intersect, mirror, region, stripIntervals, type Region} from '../../flatpack/region';
import {checkCnc, fixCnc, IN_MM, rectMm, toPad} from '../../stools2/cnc';
import {bitOf, drawSig, methodOf, type Pt} from '../../stools2/engine';
import {update, type Design2} from './store';

export type CncTarget = 'seat' | 'leg' | 'crossbar';

/** legIndex: an asymmetrical stool's own leg drawings (0 is the first leg, which is also the shared one). */
function drawingOf(d: Design2, t: CncTarget, legIndex = 0): {outline: Pt[] | null; holes: Pt[][]} {
  const i = d.inputs;
  if (t === 'seat') return {outline: i.seat, holes: i.seatHoles ?? []};
  if (t === 'leg' && legIndex > 0) { const p = i.asymmetrical?.profiles[legIndex - 1]; return {outline: p?.outline ?? null, holes: p?.holes ?? []}; }
  if (t === 'leg') return {outline: i.leg, holes: i.legHoles ?? []};
  return {outline: i.connector?.outline ?? null, holes: i.connector?.holes ?? []};
}
const toRegion = (o: Pt[], holes: Pt[][]): Region => region([o, ...holes].map(l => l.map(([x, y]) => [x * IN_MM, y * IN_MM] as [number, number])));
const floorFeet = (r: Region) => stripIntervals(r, 0, 0, 1).length;

/** Whether the drawing on this step can be cut, for gating Next. */
export function useCnc(d: Design2, t: CncTarget, legIndex = 0) {
  const cnc = methodOf(d.inputs) === 'cnc', bit = bitOf(d.inputs);
  const {outline, holes} = drawingOf(d, t, legIndex);
  return useMemo(() => {
    if (!cnc || !outline || outline.length < 3) return null;
    return checkCnc(toRegion(outline, holes), bit);
  }, [cnc, bit, outline, holes]);
}

/** Whether every leg drawing can be cut (an asymmetrical stool with legs that differ has one per leg). */
export function useLegsCnc(d: Design2): boolean {
  const cnc = methodOf(d.inputs) === 'cnc', bit = bitOf(d.inputs), i = d.inputs;
  return useMemo(() => {
    if (!cnc) return true;
    const many = i.structure === 'asymmetrical' && i.asymmetrical?.identical === false;
    const count = many ? Math.max(2, Math.min(4, Math.round(i.asymmetrical?.count ?? 3))) : 1;
    for (let n = 0; n < count; n++) { const {outline, holes} = drawingOf(d, 'leg', n); if (outline && outline.length >= 3 && !checkCnc(toRegion(outline, holes), bit).ok) return false; }
    return true;
  }, [cnc, bit, i.leg, i.legHoles, i.asymmetrical, i.structure]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Red rings on the pad where the bit cannot cut (pad inches; the pad flips y itself, so draw at −y). */
export function CncSpots({d, t, legIndex = 0}: {d: Design2; t: CncTarget; legIndex?: number}) {
  const check = useCnc(d, t, legIndex);
  if (!check || check.ok) return null;
  const r = bitOf(d.inputs) / IN_MM;
  return <g className="d2-cnc-spots">{check.spots.map((s, k) => <circle key={k} cx={s.at[0] / IN_MM} cy={-s.at[1] / IN_MM} r={Math.max(0.35, r * 1.5)} />)}</g>;
}

export function CncGate({d, t, symmetric, legIndex = 0}: {d: Design2; t: CncTarget; symmetric: boolean; legIndex?: number}) {
  const check = useCnc(d, t, legIndex);
  const [undo, setUndo] = useState<{outline: Pt[]; holes: Pt[][]} | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const bit = bitOf(d.inputs), bitIn = (bit / IN_MM).toFixed(3).replace(/0+$/, '');
  if (!check) return null;
  const {outline, holes} = drawingOf(d, t, legIndex);

  const write = (o: Pt[], h: Pt[][]) => update(d.id, x => {
    const inputs = {...x.inputs};
    if (t === 'crossbar') inputs.connector = {...(inputs.connector ?? {mode: 'custom'}), outline: o, holes: h};
    else if (t === 'leg' && legIndex > 0 && inputs.asymmetrical) {
      const profiles = [...inputs.asymmetrical.profiles];
      profiles[legIndex - 1] = {...profiles[legIndex - 1], outline: o, holes: h};
      inputs.asymmetrical = {...inputs.asymmetrical, profiles};
    } else {
      const old = drawSig(t === 'seat' ? inputs.seat : inputs.leg), now = drawSig(o);
      if (t === 'seat') { inputs.seat = o; inputs.seatHoles = h; } else { inputs.leg = o; inputs.legHoles = h; }
      // The change is small and deliberate: keep strengthening additions and protected areas on the new drawing.
      inputs.adds = inputs.adds?.map(a => (a.target === t && a.sig === old ? {...a, sig: now} : a));
      inputs.protect = inputs.protect?.map(p => (p.target === t && p.sig === old ? {...p, sig: now} : p));
    }
    return {inputs, ...(t === 'seat' ? {seatShape: null} : {})};
  });

  const fix = () => {
    if (!outline) return;
    setFail(null);
    const before = toRegion(outline, holes);
    const sig = drawSig(outline);
    const boxes = t === 'crossbar' || legIndex > 0 ? [] : (d.inputs.protect ?? []).filter(p => p.target === t && p.sig === sig).map(p => rectMm(p.box));
    let out = fixCnc(before, bit, boxes);
    if (out && symmetric) {
      // Keep it symmetric: keep only what both halves agree on (the fix mostly removes material).
      const sym = intersect(out.region, mirror(out.region, 'x', 0));
      if (checkCnc(sym, bit).ok) out = {region: sym, changed: out.changed};
    }
    if (!out) { setFail('No small change makes this cuttable without changing its holes or a protected area. Redraw the marked spots wider, or choose the 1/8 in bit.'); return; }
    if (t === 'leg' && floorFeet(out.region) !== floorFeet(before)) { setFail('Making it cuttable would change how many feet the leg has. Redraw the marked gaps wider, or choose the 1/8 in bit.'); return; }
    const pad = toPad(out.region);
    if (!pad) { setFail('That fix left no outline.'); return; }
    setUndo({outline, holes});
    write(pad.outline, pad.holes);
  };

  if (check.ok) return (
    <div className="d2-cnc d2-cnc-ok">
      <span>✓ The {bitIn} in bit can cut this {t === 'leg' ? 'leg pane' : t}.</span>
      {undo && <button type="button" className="d2-link" onClick={() => { write(undo.outline, undo.holes); setUndo(null); }}>Undo the CNC fix</button>}
    </div>
  );
  return (
    <div className="d2-cnc d2-cnc-bad" role="alert">
      <div>
        <b>Not CNC-able yet.</b> {check.spots.length} spot{check.spots.length === 1 ? '' : 's'} (circled) {check.spots.length === 1 ? 'is' : 'are'} narrower than the {bitIn} in bit: {[...new Set(check.spots.map(s => s.kind === 'hole' ? 'a small hole' : s.kind === 'gap' ? 'a narrow gap' : 'a tight notch'))].join(', ')}.
        {fail && <p className="d2-err">{fail}</p>}
      </div>
      <button type="button" className="d2-btn d2-btn-go" onClick={fix}>Make CNC-able</button>
    </div>
  );
}
