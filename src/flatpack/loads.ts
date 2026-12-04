/**
 * Load cases, printed verbatim in every report.
 *
 * Seated adult: EN 16139 / EN 1728 at severity L2 (extreme use), from an accredited test report and the 2022 draft:
 * seat static load 2000 N; forward and sideways pushes at the seat edge of 620 N and 760 N with 1800 N on the seat,
 * each reduced to the force that just tips the stool but never below 200 N.
 *
 * Anything lighter (a plant, a display piece) has no standard. The project applies its own factor to the stated load
 * and a modest push, and says so.
 */
import type {Brief} from './brief.js';

export interface LoadCase {
  id: 'seat-center' | 'seat-edge' | 'push-fwd' | 'push-side' | 'push-any';
  basis: 'EN16139-L2' | 'project';
  /** Vertical load on the seat top, N, at its centre or at the worst point inset from the seat edge; pad: its radius, mm, when not the case's own (a sitter's 100, an object's 50). */
  vertical: {N: number; at: 'center' | 'worst-edge'; inset: number; pad?: number};
  /** Horizontal push at the seat top edge: N, tried in 8 directions (or 2 for named cases), reduced to the tipping force, never below floorN. */
  push?: {N: number; dirs: 'forward' | 'sideways' | 'all'; capAtTip: true; floorN: number};
  /** Factor already included in N (reported, not applied again). */
  factor: number;
  note: string;
}

export const PROJECT_FACTOR = 3;

export function loadCases(b: Brief): LoadCase[] {
  if (b.load.kind === 'seated-adult') {
    return [
      {id: 'seat-center', basis: 'EN16139-L2', vertical: {N: 2000, at: 'center', inset: 0}, factor: 1, note: 'EN 16139 L2 seat static load, 2000 N (about 1.85× a 110 kg sitter)'},
      {id: 'push-fwd', basis: 'EN16139-L2', vertical: {N: 1800, at: 'center', inset: 0}, push: {N: 620, dirs: 'forward', capAtTip: true, floorN: 200}, factor: 1, note: 'EN 1728 6.15: 620 N at the seat edge with 1800 N on the seat; reduced to the tipping force, not below 200 N'},
      {id: 'push-side', basis: 'EN16139-L2', vertical: {N: 1800, at: 'center', inset: 0}, push: {N: 760, dirs: 'sideways', capAtTip: true, floorN: 200}, factor: 1, note: 'EN 1728 6.16: 760 N at the seat edge with 1800 N on the seat; reduced to the tipping force, not below 200 N'},
    ];
  }
  const W = b.load.N * PROJECT_FACTOR;
  return [
    {id: 'seat-center', basis: 'project', vertical: {N: W, at: 'center', inset: 0}, factor: PROJECT_FACTOR, note: `${b.load.label} × ${PROJECT_FACTOR} (project factor; no standard covers light loads) at the seat centre`},
    {id: 'seat-edge', basis: 'project', vertical: {N: W, at: 'worst-edge', inset: 30}, factor: PROJECT_FACTOR, note: `${b.load.label} × ${PROJECT_FACTOR} at the worst point 30 mm in from the seat edge`},
    {id: 'push-any', basis: 'project', vertical: {N: W, at: 'center', inset: 0}, push: {N: 0.25 * W, dirs: 'all', capAtTip: true, floorN: 0}, factor: PROJECT_FACTOR, note: `a push of a quarter of the factored load at the seat edge, any direction, reduced to the tipping force`},
  ];
}

/** The load table as plain text, for reports. */
export const loadTable = (cases: LoadCase[]) =>
  cases.map(c => `${c.id}: ${c.vertical.N.toFixed(0)} N ${c.vertical.at === 'center' ? 'at the seat centre' : `at the worst edge point (${c.vertical.inset} mm in)`}${c.push ? ` + ${c.push.N.toFixed(0)} N push (${c.push.dirs}, capped at tipping${c.push.floorN ? `, not below ${c.push.floorN} N` : ''})` : ''} [${c.basis}]: ${c.note}`).join('\n');
