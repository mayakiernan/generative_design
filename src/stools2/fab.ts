/**
 * Cut files for a v2 stool: kerf compensated for the chosen stock. Every receiving cut (mortise, cross-lap slot) is
 * drawn at the measured thickness plus the fit (0 by default: a press fit once kerf is compensated). Outlines grow
 * by half the kerf so parts come out as drawn. Parts are nested on the user's sheet with v1's nester (grain upright
 * for legs and stretchers when it fits, free when it doesn't), spilling onto more sheets only if they must, and
 * written with the lab's conventions (red 0.072 pt cuts, blue engraving) as SVG and DXF.
 */
import type {V2} from '../slots/math.js';
import {sheetDXF, sheetSVG, type SheetLabel} from '../slots/svg.js';
import {labelSpot} from '../flatpack/export.js';
import {MACHINES, type MachineProfile} from '../flatpack/machine.js';
import {nest, placeRegion, type NestItem, type Placement} from '../flatpack/nest.js';
import {difference, offset, rectRegion, union, type Region} from '../flatpack/region.js';
import {IN, material, materialSheets, type Build, type Inputs, type Part} from './engine.js';

export function machineFor(inp: Inputs): MachineProfile {
  const m = MACHINES['laser-6.35'];
  const f = inp.fitMm;
  return {...m, tMeasured: inp.tMm, kerf: inp.kerfMm, fit: {'cross-lap': f, 'through-tab': f, 'seat-capture': f, 'tusk-tenon': f, wedge: f}, calibration: {file: null, date: null}};
}

/** A part as it is cut: receiving cuts widened by the fit, the whole grown by half the kerf. */
export function fabRegion(p: Part, inp: Inputs): Region {
  const r = material(p, inp.fitMm);
  return inp.kerfMm > 0 ? offset(r, inp.kerfMm / 2, 'Miter') : r;
}

export interface Sheet {index: number; w: number; h: number; outline: V2[] | null; keepOut: V2[][]; placements: Placement[]; svg: string; dxf: string; loops: V2[][]; labels: SheetLabel[]}
export interface Cut {sheets: Sheet[]; unplaced: string[]; grainFree: boolean; notes: string[]; w: number; h: number}

/** model: a scale label such as '1:4' when these are a scale model's parts. */
export function cutFiles(b: Build, inp: Inputs, title = 'Stool', model?: string): Cut {
  const m = machineFor(inp), w = inp.sheetW * IN, h = inp.sheetH * IN;
  const inMm = (points: V2[]): V2[] => points.map(([x, y]) => [x * IN, y * IN]);
  const stock = materialSheets(inp).map(sheet => ({
    w: sheet.sheetIn[0] * IN, h: sheet.sheetIn[1] * IN,
    outline: sheet.sheetOutline ? inMm(sheet.sheetOutline) : undefined,
    inset: sheet.sheetInsetIn * IN,
    keepOut: sheet.sheetKeepOut?.map(defect => ({kind: defect.kind, outline: inMm(defect.outline), clear: defect.clearIn * IN})),
  }));
  const byId = new Map(b.parts.map(p => [p.id, p]));
  const items = (grainFree: boolean): NestItem[] => b.parts.map(p => ({id: p.id, name: p.name, region: material(p), grain: grainFree ? 'any' : p.grain}));
  const run = (grainFree: boolean) => {
    const out: {index: number; sheet: typeof stock[number]; placements: Placement[]}[] = [];
    let left = items(grainFree);
    const available = inp.sheets?.length ? stock : Array(6).fill(stock[0]) as typeof stock;
    for (const [index, sheet] of available.entries()) {
      if (!left.length) break;
      const n = nest(left, sheet, m, 2);
      if (!n.placements.length) continue;
      out.push({index, sheet, placements: n.placements});
      const done = new Set(n.placements.map(p => p.id));
      left = left.filter(it => !done.has(it.id));
    }
    return {out, left};
  };
  let grainFree = false, r = run(false);
  if (r.out.length > 1 || r.left.length) {
    const free = run(true);
    if (free.left.length < r.left.length || (free.left.length === r.left.length && free.out.length < r.out.length)) { r = free; grainFree = true; }
  }
  const notes = [
    model ? `${model} scale model: sheet measured at ${inp.tMm.toFixed(2)} mm (the full-size stool is 1/4 in plywood).` : `Laser, 1/4 in plywood measured at ${inp.tMm.toFixed(2)} mm.`,
    `Slots are drawn ${(inp.tMm + inp.fitMm).toFixed(2)} mm wide (thickness ${inp.fitMm >= 0 ? '+' : '−'} ${Math.abs(inp.fitMm).toFixed(2)} mm fit): a tight fit.`,
    `Outlines are grown by half the ${inp.kerfMm} mm kerf; do not compensate again in the laser software.`,
    grainFree ? 'The parts only fit with some legs turned across the grain.' : 'Legs and stretchers run with the face grain upright.',
  ];
  const sheets: Sheet[] = r.out.map(({index, sheet, placements: pl}) => {
    const {w, h} = sheet;
    const flip = (l: V2[]): V2[] => l.map(([x, y]) => [x, h - y] as V2);
    const loops: V2[][] = [], labels: SheetLabel[] = [];
    for (const p of pl) {
      const part = byId.get(p.id)!;
      loops.push(...placeRegion(fabRegion(part, inp), p).map(flip));
      const spot = labelSpot(placeRegion(material(part), p));
      const size = Math.max(model ? 1.5 : 4, Math.min(10, spot.room * 0.5));
      labels.push({at: [spot.at[0], h - spot.at[1]], text: `${p.id + 1} ${part.name}`.length * size * 0.6 < spot.room * 2 ? `${p.id + 1} ${part.name}` : `${p.id + 1}`, size});
    }
    const comment = `${title}, sheet ${index + 1} of ${r.out.length}. ${notes.join(' ')}`;
    return {index, w, h, outline: sheet.outline ? flip(sheet.outline) : null, keepOut: sheet.keepOut?.map(item => flip(item.outline)) ?? [], placements: pl, svg: sheetSVG(loops, labels, w, h, comment), dxf: sheetDXF(loops, labels, w, h), loops, labels};
  });
  return {sheets, unplaced: r.left.map(it => it.name), grainFree, notes, w, h};
}

/**
 * A fit test: a comb with five slots from 0.10 mm under to 0.10 mm over the measured thickness. Cut it first, push
 * an offcut of the same sheet into each slot, and set the fit to the one that grips without splitting.
 */
export const FIT_STEPS = [-0.1, -0.05, 0, 0.05, 0.1];
export function fitStrip(inp: Inputs): string {
  const t = inp.tMm, pitch = 22, w = pitch * FIT_STEPS.length + 10, hh = 40, depth = 18;
  const slots = FIT_STEPS.map((f, i) => rectRegion(10 + i * pitch - (t + f) / 2 + 6, hh - depth, 10 + i * pitch + (t + f) / 2 + 6, hh + 1));
  let comb = difference(rectRegion(0, 0, w, hh), ...slots);
  const tab = rectRegion(w + 6, 0, w + 6 + 30, 40);
  comb = union(comb, tab);
  const r = inp.kerfMm > 0 ? offset(comb, inp.kerfMm / 2, 'Miter') : comb;
  const W = w + 46, H = hh + 10;
  const loops = r.map(l => l.map(([x, y]) => [x + 5, H - (y + 5)] as V2));
  const labels: SheetLabel[] = FIT_STEPS.map((f, i) => ({at: [5 + 10 + i * pitch + 6, H - 14] as V2, text: f === 0 ? '0' : f.toFixed(2).replace('0.', '.'), size: 4}));
  labels.push({at: [5 + w + 21, H - 25], text: `${t.toFixed(2)}`, size: 4});
  return sheetSVG(loops, labels, W, H, `Fit test for ${t.toFixed(2)} mm plywood: slot widths are thickness ${FIT_STEPS.map(f => (f >= 0 ? '+' : '') + f.toFixed(2)).join(', ')} mm. Push the small square's edge into each slot; use the tightest that goes in by hand without splitting.`);
}
