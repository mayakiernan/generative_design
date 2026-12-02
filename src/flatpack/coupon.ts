/**
 * Test cuts (calibration coupons): one small sheet cut on the real machine from the real plywood, so the numbers the
 * checks lean on can be measured instead of estimated. The specimens use the same joint code as every design:
 *
 *   thickness comb   slots from t − 0.3 to t + 0.3 mm in 0.05 mm steps: the slot a scrap of the sheet slides into
 *                    snugly gives the measured thickness
 *   fit pairs        a cross-lap and a tab joint at three fits (tighter, as set, looser) to pick the fit per joint
 *   L-racking        an upright tabbed into a base with a 200 mm lever arm: hang weight on the arm until the joint
 *                    gives; the moment at failure calibrates the tab joint's hinge capacity
 *   tusk end         three wedged tenons with the tusk 1t, 1.5t and 2t past the leg: pull until the end shears out
 *   seat capture     a seat on an upright's shoulders: press until the shoulders crush
 *   relief (router)  the tab pair cut with a dogbone and with a T-bone, to see which seats better
 *
 * The template lists every specimen with what the model predicts; filled in with what broke and where, it becomes
 * calibration factors (measured ÷ predicted per joint type and failure mode). Factors scale those capacities and
 * mark them 'coupon'; a design counts as calibrated only when every joint capacity it uses is.
 */
import {Calibration, fitSteps, L_ARM, mechanismOf, type Mechanism} from './calibration.js';
import type {JointTypeId, MachineProfile} from './machine.js';
import type {Joint} from './joints.js';
import {cutSheet} from './export.js';
import {nestDesign} from './feasibility.js';
import {buildDesign, type Design, type Kit} from './sdk.js';

export const COMB_STEPS = Array.from({length: 13}, (_, i) => Math.round((-0.3 + 0.05 * i) * 100) / 100);
export {Calibration, fitSteps, L_ARM};

/** One specimen the template asks about. */
export interface Specimen {
  id: string;
  kind: 'comb' | 'fit' | 'racking' | 'tusk' | 'capture' | 'relief';
  parts: string[];
  joint?: JointTypeId;
  /** The failure mode it measures, its mechanism, and the capacity the model predicts for it. */
  mode?: string;
  mechanism?: Mechanism;
  predicted?: number;
  units?: 'N' | 'N·m';
  fitDelta?: number;
  relief?: 'dogbone' | 'tbone';
  how: string;
}

export interface CouponSet {design: Design; specimens: Specimen[]}

/** Build every specimen as one design (spread out in x so nothing collides), with what each one tests. */
export function coupons(m: MachineProfile): CouponSet {
  const specimens: Specimen[] = [];
  let at = 0;
  const next = (w: number) => { const x = at + w / 2; at += w + 40; return x; };
  const capOf = (j: Joint | null, mode: string) => j?.capacity.find(c => c.mode === mode);
  const build = (fp: Kit) => {
    const {shape: s, t} = fp, tn = m.tNominal;

    // Thickness comb: notches from the top edge, nominal ± 0.3 mm. Lying flat, nothing joins it.
    const pitch = Math.max(tn + 10, 18), combW = COMB_STEPS.length * pitch + 20, cx = next(combW);
    const comb = fp.plate('comb', {plane: 'xy', at: 300 + t / 2, outline: s.rect(cx - combW / 2, 0, cx + combW / 2, 45), role: 'other', grain: 0});
    COMB_STEPS.forEach((d, i) => { const x = cx - combW / 2 + 10 + pitch * (i + 0.5), w = tn + d; fp.cutOut(comb, s.rect(x - w / 2, 25, x + w / 2, 60)); });
    specimens.push({id: 'comb', kind: 'comb', parts: ['comb'], how: `Notches left to right are ${COMB_STEPS.map(d => (tn + d).toFixed(2)).join(', ')} mm wide (nominal ${tn} mm ${COMB_STEPS.map(d => (d >= 0 ? '+' : '') + d.toFixed(2)).join(' ')}). Slide a scrap of this sheet into each; the narrowest it enters without forcing is the sheet's thickness. Record it as tMeasured.`});

    // Fit pairs: a cross-lap and a tab joint at three fits each.
    for (const [k, d] of fitSteps(m).entries()) {
      const x = next(120), tag = `${d >= 0 ? '+' : ''}${d.toFixed(2)}`;
      const a = fp.plate(`lap-a ${tag}`, {plane: 'xz', at: 0, outline: s.rect(x - 50, 0, x + 50, 60), role: 'other'});
      const b = fp.plate(`lap-b ${tag}`, {plane: 'yz', at: x, outline: s.rect(-50, 0, 50, 60), role: 'other'});
      fp.crossLap(a, b);
      for (const p of [a, b]) p.fitDelta = d;
      specimens.push({id: `fit-lap-${k}`, kind: 'fit', joint: 'cross-lap', parts: [a.name, b.name], fitDelta: d, how: `Cross-lap at the machine's fit ${tag} mm. Push together by hand: note tight (needs a mallet), snug (firm by hand) or loose.`});
      const x2 = next(120), host = fp.plate(`tab-host ${tag}`, {plane: 'xy', at: 200 + t / 2, outline: s.rect(x2 - 50, -40, x2 + 50, 40), role: 'other'});
      const guest = fp.plate(`tab-guest ${tag}`, {plane: 'xz', at: 0, outline: s.rect(x2 - 40, 140, x2 + 40, 200 + t), role: 'other'});
      fp.tab(guest, host, {tabs: 1, width: 40});
      for (const p of [host, guest]) p.fitDelta = d;
      specimens.push({id: `fit-tab-${k}`, kind: 'fit', joint: 'through-tab', parts: [host.name, guest.name], fitDelta: d, how: `Tab joint at the machine's fit ${tag} mm. Push together by hand: tight, snug or loose.`});
    }

    // L-racking: an upright tabbed into a base plate; the load hangs on the arm 200 mm above the joint.
    {
      // Sized with the sheet: a router's tabs and edge distances are twice a laser's.
      const aw = Math.max(70, 10 * t), bw = aw + 90, x = next(bw);
      const base = fp.plate('rack-base', {plane: 'xy', at: t / 2 - 400, outline: s.rect(x - bw / 2, -50, x + bw / 2, 50), role: 'base'});
      const arm = fp.plate('rack-arm', {plane: 'xz', at: 0, outline: s.rect(x - aw / 2, -400, x + aw / 2, -400 + L_ARM + 20), role: 'support'});
      const j = fp.tab(arm, base, {tabs: 2});
      const c = capOf(j, 'hinge moment');
      specimens.push({id: 'tab-racking', kind: 'racking', joint: 'through-tab', parts: ['rack-base', 'rack-arm'], mode: 'hinge moment', mechanism: 'tab hinge', predicted: c?.value, units: 'N·m', how: `Clamp the base flat. Hang weight from the top of the arm, ${L_ARM} mm above the base, sideways to the arm, adding until the joint gives. Record the load in N (kg × 9.81); the moment is load × ${L_ARM / 1000} m.`});
    }

    // Cross-lap racking: two uprights crossing near one end of a long arm; the load turns the arm about the crossing.
    {
      const h = Math.max(80, 8 * t), x = next(40 + L_ARM + 60);
      const arm = fp.plate('lap-rack-arm', {plane: 'xz', at: 0, outline: s.rect(x - (40 + L_ARM + 60) / 2, -1300, x + (40 + L_ARM + 60) / 2, -1300 + h), role: 'support'});
      const cross = fp.plate('lap-rack-cross', {plane: 'yz', at: x - (40 + L_ARM + 60) / 2 + 40, outline: s.rect(-70, -1300, 70, -1300 + h), role: 'support'});
      const j = fp.crossLap(arm, cross);
      const c = capOf(j, 'hinge moment');
      specimens.push({id: 'lap-racking', kind: 'racking', joint: 'cross-lap', parts: ['lap-rack-arm', 'lap-rack-cross'], mode: 'hinge moment', mechanism: 'lap hinge', predicted: c?.value, units: 'N·m', how: `Clamp the short cross plate upright. Push the arm sideways at the mark ${L_ARM} mm from the crossing, adding load until the crossing gives. Record the load in N; the moment is load × ${L_ARM / 1000} m.`});
    }

    // Tusk tenons with the tusk 1t, 1.5t and 2t past the leg.
    for (const [k, f] of [1, 1.5, 2].entries()) {
      const sw = Math.max(60, 8 * t), lw = sw + 40, x = next(Math.max(130, lw + 30)), e = f * t;
      const leg = fp.plate(`tusk-leg ${f}t`, {plane: 'yz', at: x, outline: s.rect(-lw / 2, -700, lw / 2, -700 + Math.max(100, 6 * t)), role: 'support'});
      const str = fp.plate(`tusk-tenon ${f}t`, {plane: 'xy', at: -700 + Math.max(100, 6 * t) / 2, outline: s.rect(x - 60, -sw / 2, x + t / 2, sw / 2), role: 'stretcher', grain: 0});
      const j = fp.tusk(str, leg, {tabs: 1, tusk: e});
      const c = capOf(j, 'tusk shear-out');
      specimens.push({id: `tusk-${k}`, kind: 'tusk', joint: 'tusk-tenon', parts: [leg.name, str.name, `${str.name}-wedge`], mode: 'tusk shear-out', mechanism: 'shear', predicted: c?.value, units: 'N', how: `Assemble with its wedge. Hold the leg and pull the tenon straight back out (along the stretcher) until the end past the wedge shears off. Record the pull in N.`});
    }

    // Seat capture: a small seat on an upright's shoulders.
    {
      const x = next(110), seat = fp.plate('capture-seat', {plane: 'xy', at: -900 + 80 - t / 2, outline: s.rect(x - 50, -50, x + 50, 50), role: 'seat'});
      const up = fp.plate('capture-upright', {plane: 'xz', at: 0, outline: s.rect(x - 45, -900, x + 45, -900 + 80), role: 'support'});
      const j = fp.tab(up, seat, {tabs: 1});
      const c = capOf(j, 'shoulder bearing');
      specimens.push({id: 'capture', kind: 'capture', joint: 'seat-capture', parts: ['capture-seat', 'capture-upright'], mode: 'shoulder bearing', mechanism: 'bearing', predicted: c?.value, units: 'N', how: 'Stand the upright on a flat surface with the seat on its shoulders. Press down on the seat (a vise or press with a load cell, or weights) until the shoulders crush. Record the load in N.'});
    }

    // Router only: the tab pair with each relief.
    if (m.process === 'cnc') for (const r of ['dogbone', 'tbone'] as const) {
      const x = next(120), host = fp.plate(`relief-host ${r}`, {plane: 'xy', at: 1100 + t / 2, outline: s.rect(x - 50, -40, x + 50, 40), role: 'other'});
      const guest = fp.plate(`relief-guest ${r}`, {plane: 'xz', at: 0, outline: s.rect(x - 40, 1040, x + 40, 1100 + t), role: 'other'});
      fp.tab(guest, host, {tabs: 1, width: 40});
      for (const p of [host, guest]) p.relief = r;
      specimens.push({id: `relief-${r}`, kind: 'relief', joint: 'through-tab', parts: [host.name, guest.name], relief: r, how: `Tab joint cut with ${r === 'tbone' ? 'T-bone' : 'dogbone'} relief. Which seats fully with the smaller visible gap?`});
    }
  };
  return {design: buildDesign(build, m), specimens};
}

/** The template to fill in after cutting and testing the coupons. */
export function calibrationTemplate(set: CouponSet, m: MachineProfile, date = new Date().toISOString().slice(0, 10)): Calibration {
  const steps = fitSteps(m);
  return Calibration.parse({
    version: 1, machine: m.id, date, tMeasured: null,
    fits: {'cross-lap': steps.map(d => ({fitDelta: d, feel: null})), 'through-tab': steps.map(d => ({fitDelta: d, feel: null}))},
    tests: set.specimens.filter(s => s.mode && s.joint).map(s => ({id: s.id, joint: s.joint!, mode: s.mode!, mechanism: s.mechanism ?? mechanismOf(s.joint!, s.mode!)!, predicted: s.predicted ?? null, units: s.units ?? 'N', measured: null})),
    relief: null,
    notes: 'Fill tMeasured from the comb; each fit step\'s feel (tight, snug, loose); each test\'s measured failure load in N (for the two racking tests, the load at the arm\'s mark). Leave null what was not tested. A design counts as calibrated only when all four mechanisms (bearing, shear, tab hinge, lap hinge) it relies on were tested and the sheet was measured.',
  });
}

/** How to cut and test the coupons, for the sheet's notes. */
export function couponNotes(set: CouponSet, m: MachineProfile): string[] {
  return [
    `Cut on the ${m.label} from the same sheet the stool will come from. Exported with the machine's fit and kerf, like a design.`,
    ...set.specimens.map(s => `${s.id} (${s.parts.join(', ')}): ${s.how}${s.predicted ? ` The model predicts ${s.predicted.toFixed(s.units === 'N·m' ? 1 : 0)} ${s.units}.` : ''}`),
    'Fill in calibration-template.json and load it with the brief; until then joint strengths are estimates.',
  ];
}

/** The sheet the coupons are laid out on: 2 × 2 ft for the laser, 2 × 3 ft for the router's bigger specimens. */
export const couponSheet = (m: MachineProfile) => (m.process === 'laser' ? {w: 610, h: 610} : {w: 914, h: 610});

/** Everything to cut and test: the cut sheet (SVG, DXF), its notes, and the calibration template to fill in. */
export function couponFiles(m: MachineProfile, sheet = couponSheet(m)): {svg: string; dxf: string; notes: string[]; template: Calibration; specimens: Specimen[]; fits: boolean} {
  const set = coupons(m), errors = set.design.issues.filter(i => i.level === 'error');
  if (errors.length) throw new Error(`the coupons do not build: ${errors.map(e => e.text).join('; ')}`);
  const n = nestDesign(set.design, {...sheet, grain: 'x'});
  const cs = cutSheet(set.design, n, `Test cuts · ${m.label}`);
  return {svg: cs.svg, dxf: cs.dxf, notes: [...couponNotes(set, m), ...cs.notes], template: calibrationTemplate(set, m), specimens: set.specimens, fits: n.fits};
}
