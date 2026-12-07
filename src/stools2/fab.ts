/**
 * Cut files for a v2 stool. Every receiving cut (mortise, cross-lap slot, key slot) is drawn at the measured
 * thickness plus the fit. Parts are nested across the designer's sheets with v1's nester (grain upright for legs
 * and stretchers when it fits).
 *   laser  outlines grow by half the kerf so parts come out as drawn; red cut lines at 0.1 pt (Illustrator), blue
 *          engraved part numbers; SVG and DXF.
 *   CNC    drawn at part size (the CAM software offsets by the bit), every joint corner dogboned for the bit, parts
 *          spaced for the bit. For Carbide Create each sheet comes as two SVGs of the same size: inside cuts
 *          (slots and holes, cut first) and outside cuts (part outlines, with tabs), plus a DXF of both and a sheet
 *          of instructions. No engraving: text would be cut.
 */
import type {V2} from '../slots/math.js';
import {sheetDXF, sheetSVG, type SheetLabel} from '../slots/svg.js';
import {labelSpot} from '../flatpack/export.js';
import {MACHINES, type MachineProfile} from '../flatpack/machine.js';
import {nest, placeRegion, usableShape, type NestExtent, type NestItem, type Placement} from '../flatpack/nest.js';
import {area, bounds, components, difference, intersect, offset, rectRegion, union, type Region} from '../flatpack/region.js';
import {bitOf, IN, material, materialOf, methodOf, materialSheets, stockWords, type Build, type Inputs, type Part} from './engine.js';
import {dogbones} from './cnc.js';

/** Illustrator's 0.1 pt in millimetres (1 SVG unit = 1 mm). */
export const LASER_STROKE_MM = (0.1 * 25.4) / 72;

const SHAPEOKO_BED_IN = 48;
const SHAPEOKO_BED_MM = SHAPEOKO_BED_IN * IN;

export function machineFor(inp: Inputs): MachineProfile {
  const f = inp.fitMm, fit = {'cross-lap': f, 'through-tab': f, 'seat-capture': f, 'tusk-tenon': f, wedge: f};
  if (methodOf(inp) === 'cnc') {
    // Nesting grows each part by (kerf + gap) / 2: the bit's width plus 3 mm keeps the bit between parts, with room for tabs.
    const m = MACHINES['cnc-12.7'];
    return {...m, label: 'Shapeoko 5 Pro (4 × 4 ft)', bed: {w: SHAPEOKO_BED_MM, h: SHAPEOKO_BED_MM},
      tMeasured: inp.tMm, kerf: bitOf(inp), bitDiameter: bitOf(inp), partGap: 3, edgeMargin: 12, fit, calibration: {file: null, date: null}};
  }
  const m = MACHINES['laser-6.35'];
  return {...m, tMeasured: inp.tMm, kerf: inp.kerfMm, fit, calibration: {file: null, date: null}};
}

/** A part as it is cut: receiving cuts widened by the fit; laser: grown by half the kerf; CNC: dogboned, part size. */
export function fabRegion(p: Part, inp: Inputs): Region {
  const r = material(p, inp.fitMm);
  if (methodOf(inp) === 'cnc') return dogbones(r, p.cuts.flatMap(c => offset(c, inp.fitMm / 2, 'Miter')), bitOf(inp)).region;
  return inp.kerfMm > 0 ? offset(r, inp.kerfMm / 2, 'Miter') : r;
}

const signedArea = (l: V2[]) => l.reduce((s2, a, i) => { const b = l[(i + 1) % l.length]; return s2 + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

/** One cut sheet: which of the designer's sheets it is (its index in sheetsOf) and its size in mm. */
export interface Sheet {outline?: V2[]; keepOut?: V2[][]; offcutArea: number; index: number; source: number; w: number; h: number; placements: Placement[]; svg: string; dxf: string; loops: V2[][]; labels: SheetLabel[];
  /** Box the parts (with their spacing) take up, mm from the lower left. */
  extent?: {x0: number; y0: number; x1: number; y1: number};
  /** CNC only: the inside cuts and the outside cuts as two SVGs of the same size, for Carbide Create. */
  inside?: string; outside?: string;
  /** Each part's place on the sheet (mm from the lower left) and size, for the CNC instructions. */
  parts: {id: number; name: string; x: number; y: number; w: number; h: number; outline: Region; label?: SheetLabel}[]}
/** w, h: the first sheet's size (mm), kept for callers that only show one. */
export interface Cut {sheets: Sheet[]; unplaced: string[]; fitFailure?: string; grainFree: boolean; notes: string[]; w: number; h: number}

/** Largest continuous piece outside the parts' cutting envelope after a straight separating cut. */
function cleanOffcut(usable: Region, extent?: NestExtent): number {
  if (!usable.length) return 0;
  const largest = (shape: Region) => Math.max(0, ...components(shape).map(area));
  if (!extent) return largest(usable);
  const {lo, hi} = bounds(usable);
  const {x0, x1, y0, y1} = extent;
  const strips = [
    [lo[0], lo[1], x0, hi[1]], [x1, lo[1], hi[0], hi[1]],
    [lo[0], lo[1], hi[0], y0], [lo[0], y1, hi[0], hi[1]],
  ];
  return Math.max(0, ...strips.map(([a, b, c, d]) => c - a > 0.001 && d - b > 0.001
    ? largest(intersect(usable, rectRegion(a, b, c, d))) : 0));
}

/** Search all stock entries, keeping the most promising partial layouts at each step. */
export function nestParts(b: Build, inp: Inputs, opts: {compact?: boolean} = {}) {
  const m = machineFor(inp);
  const inMm = (points: V2[]): V2[] => points.map(([x, y]) => [x * IN, y * IN]);
  const stock = materialSheets(inp).map(sheet => ({
    w: sheet.sheetIn[0] * IN, h: sheet.sheetIn[1] * IN,
    outline: sheet.sheetOutline ? inMm(sheet.sheetOutline) : undefined,
    inset: sheet.sheetInsetIn * IN,
    keepOut: sheet.sheetKeepOut?.map(defect => ({kind: defect.kind, outline: inMm(defect.outline), clear: defect.clearIn * IN})),
  }));
  const items = (grainFree: boolean): NestItem[] => b.parts.map(p => ({id: p.id, name: p.name, region: material(p, inp.fitMm), grain: grainFree ? 'any' : p.grain}));
  const usable = stock.map(sheet => {
    const shape = usableShape(sheet, m);
    if (shape) return shape;
    const x = Math.min(sheet.w, m.bed?.w ?? sheet.w) - m.edgeMargin;
    const y = Math.min(sheet.h, m.bed?.h ?? sheet.h) - m.edgeMargin;
    return x > m.edgeMargin && y > m.edgeMargin ? rectRegion(m.edgeMargin, m.edgeMargin, x, y) : [];
  });
  const untouched = usable.map(shape => cleanOffcut(shape) ** 2);
  type SheetPlacement = {source: number; pl: Placement[]; grain: 'x' | 'y'; extent?: NestExtent; offcutArea: number};
  type Layout = {out: SheetPlacement[]; left: NestItem[]; offcutScore: number};
  // Squaring each offcut's area favours fewer, larger pieces over the same area in scraps.
  const compare = (a: Layout, b: Layout) => a.left.length - b.left.length ||
    b.offcutScore - a.offcutScore || a.out.length - b.out.length;
  const run = (grainFree: boolean) => {
    const cache = stock.map(() => new Map<string, SheetPlacement>());
    let best: Layout = {out: [], left: items(grainFree), offcutScore: untouched.reduce((sum, score) => sum + score, 0)};
    let frontier = [best];
    while (frontier.length) {
      const next: Layout[] = [], seen = new Set<string>();
      for (const state of frontier) {
        const ids = state.left.map(part => part.id).join(',');
        for (const [source, sheet] of stock.entries()) {
          if (!usable[source].length || state.out.some(entry => entry.source === source)) continue;
          let placed = cache[source].get(ids);
          if (!placed) {
            const score = (extent: NestExtent) => cleanOffcut(usable[source], extent);
            const n = nest(state.left, sheet, m, 2, {...opts, offcutArea: score});
            placed = {source, pl: n.placements, grain: n.grain ?? (sheet.w >= sheet.h ? 'x' : 'y'),
              extent: n.extent, offcutArea: n.extent ? score(n.extent) : 0};
            cache[source].set(ids, placed);
          }
          if (!placed.pl.length) continue;
          const done = new Set(placed.pl.map(p => p.id));
          const trial = {out: [...state.out, placed], left: state.left.filter(part => !done.has(part.id)),
            offcutScore: state.offcutScore + placed.offcutArea ** 2 - untouched[source]};
          if (compare(trial, best) < 0) best = trial;
          if (trial.left.length) next.push(trial);
        }
      }
      frontier = next.sort(compare).filter(state => {
        const key = state.out.map(s => s.source).sort((a, b) => a - b).join(',') + ':' + state.left.map(p => p.id).join(',');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 8);
    }
    return best;
  };
  let grainFree = false, r = run(false);
  if (r.left.length || r.out.length > 1) {
    const free = run(true);
    if (free.left.length < r.left.length ||
      (free.left.length === r.left.length && free.out.length < r.out.length)) {
      r = free;
      grainFree = true;
    }
  }

  // Prove a failure only from necessary conditions for the supported quarter-turn rotations.
  let fitFailure: string | undefined;
  if (r.left.length) {
    const sizes = usable.map(shape => {
      if (!shape.length) return {w: 0, h: 0, area: 0};
      const {lo, hi} = bounds(shape);
      return {w: hi[0] - lo[0], h: hi[1] - lo[1], area: area(shape)};
    });
    const shapes = items(true);
    const tooLarge = shapes.filter(part => {
      const {lo, hi} = bounds(part.region);
      const w = hi[0] - lo[0], h = hi[1] - lo[1];
      return !sizes.some(s => (w <= s.w + 0.001 && h <= s.h + 0.001) ||
        (h <= s.w + 0.001 && w <= s.h + 0.001));
    }).map(part => part.name);
    if (tooLarge.length) fitFailure = `The usable sheets are too small for ${tooLarge.join(', ')} at the supported quarter-turn rotations.`;
    if (fitFailure && m.bed) fitFailure += ` CNC placement is limited to the Shapeoko’s ${SHAPEOKO_BED_IN} × ${SHAPEOKO_BED_IN} in bed.`;
    if (!fitFailure && shapes.reduce((sum, part) => sum + area(part.region), 0) >
      sizes.reduce((sum, size) => sum + size.area, 0) + 0.01) {
      fitFailure = 'The parts require more material area than your sheets have available.';
    }
  }
  const byId = new Map(b.parts.map(p => [p.id, p]));
  const across: number[] = [];
  for (const sheet of r.out) for (const p of sheet.pl) {
    const g = byId.get(p.id)?.grain;
    if (g === undefined || g === 'any') continue;
    const withGrain = (g === 0) === (sheet.grain === 'x') ? p.rot % 180 === 0 : p.rot % 180 !== 0;
    if (!withGrain) across.push(p.id);
  }
  return {r: {...r, out: [...r.out].sort((a, b) => a.source - b.source)}, grainFree, across, stock, usable, fitFailure};
}

/** Translate a nested part on its own sheet, with the same stock and part clearances as automatic nesting. */
export function moveCutPart(nesting: ReturnType<typeof nestParts>, b: Build, inp: Inputs, source: number, id: number, dx: number, dy: number) {
  const sheet = nesting.r.out.find(entry => entry.source === source);
  const current = sheet?.pl.find(part => part.id === id);
  if (!sheet || !current || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return nesting;
  const moved = {...current, dx: current.dx + dx, dy: current.dy + dy};
  const machine = machineFor(inp);
  const radius = (machine.kerf + machine.partGap) / 2;
  const byId = new Map(b.parts.map(part => [part.id, part]));
  const envelope = (p: Placement) => {
    const part = byId.get(p.id)!;
    const shape = methodOf(inp) === 'cnc' ? fabRegion(part, inp) : material(part, inp.fitMm);
    return placeRegion(offset(shape, radius, 'Round', 24), p);
  };
  const usable = nesting.usable[source], shape = envelope(moved);
  if (area(difference(shape, usable)) > 0.001) return nesting;
  const others = sheet.pl.filter(p => p.id !== id).map(envelope);
  if (others.some(other => area(intersect(shape, other)) > 0.001)) return nesting;

  const boxes = [shape, ...others].map(box => bounds(box));
  const extent = {x0: Math.min(...boxes.map(box => box.lo[0])), y0: Math.min(...boxes.map(box => box.lo[1])),
    x1: Math.max(...boxes.map(box => box.hi[0])), y1: Math.max(...boxes.map(box => box.hi[1]))};
  const changed = {...sheet, pl: sheet.pl.map(p => p.id === id ? moved : p), extent, offcutArea: cleanOffcut(usable, extent)};
  return {...nesting, r: {...nesting.r, out: nesting.r.out.map(entry => entry === sheet ? changed : entry)}};
}

/** model: a scale label such as '1:4' when these are a scale model's parts. */
export function cutFiles(b: Build, inp: Inputs, title = 'Stool', model?: string, nesting = nestParts(b, inp, {compact: true})): Cut {
  const cnc = methodOf(inp) === 'cnc';
  const {r, grainFree, stock, fitFailure} = nesting;
  const w = stock[0].w, h = stock[0].h;
  const byId = new Map(b.parts.map(p => [p.id, p]));
  const notes = [
    `${model ? `${model} scale model. ` : ''}${stockWords(inp)}, measured at ${inp.tMm.toFixed(2)} mm.`,
    `Slots are drawn ${(inp.tMm + inp.fitMm).toFixed(2)} mm wide (thickness ${inp.fitMm >= 0 ? '+' : '−'} ${Math.abs(inp.fitMm).toFixed(2)} mm fit).`,
    cnc ? `Drawn at part size: let the CAM software offset by the bit. Joint corners have dogbones for a ${bitOf(inp).toFixed(2)} mm bit.` : `Outlines are grown by half the ${inp.kerfMm} mm kerf; do not compensate again in the laser software.`,
    grainFree ? 'The parts only fit with some legs turned across the grain.' : 'Legs and stretchers run with the face grain upright.',
    ...(stock.length > 1 ? [`Uses ${r.out.length} of ${stock.length} available sheets.`] : []),
  ];
  const sheets: Sheet[] = r.out.map(({source, pl, extent, offcutArea}, index) => {
    const {w, h, outline, keepOut} = stock[source];
    const flip = (l: V2[]): V2[] => l.map(([x, y]) => [x, h - y] as V2);
    const shape = {outline: outline && flip(outline), keepOut: keepOut?.map(item => flip(item.outline))};
    const loops: V2[][] = [], labels: SheetLabel[] = [], inner: V2[][] = [], outer: V2[][] = [];
    const placedParts: Sheet['parts'] = [];
    for (const p of pl) {
      const part = byId.get(p.id)!;
      const placed = placeRegion(fabRegion(part, inp), p);
      for (const l of placed) (signedArea(l) > 0 ? outer : inner).push(flip(l));
      loops.push(...placed.map(flip));
      const xs = placed.flat().map(q => q[0]), ys = placed.flat().map(q => q[1]);
      const spot = labelSpot(placeRegion(material(part), p));
      const size = Math.max(model ? 1.5 : 4, Math.min(10, spot.room * 0.5));
      const label: SheetLabel = {at: [spot.at[0], h - spot.at[1]], text: `${p.id + 1} ${part.name}`.length * size * 0.6 < spot.room * 2 ? `${p.id + 1} ${part.name}` : `${p.id + 1}`, size};
      placedParts.push({id: p.id, name: part.name, x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs),
        h: Math.max(...ys) - Math.min(...ys), outline: placed.map(flip), label: cnc ? undefined : label});
      if (!cnc) labels.push(label);
    }
    const comment = `${title}, sheet ${index + 1} of ${r.out.length} (${(w / IN).toFixed(1)} × ${(h / IN).toFixed(1)} in). ${notes.join(' ')}`;
    if (cnc) {
      // Router files carry no engraving (text would be cut): part numbers are in the instructions instead.
      // Export in bed coordinates, leaving the cut-sheet preview in stock coordinates.
      const toBed = (contours: V2[][]): V2[][] => contours.map(loop => loop.map(([x, y]) => [x, y + (SHAPEOKO_BED_MM - h)]));
      const blue = '#0000ff', red = '#ff0000', s = 0.1;
      return {...shape, index, source, w, h, placements: pl, extent, offcutArea, loops, labels: [], parts: placedParts,
        svg: sheetSVG(loops, [], w, h, comment, s, '#000000'), dxf: sheetDXF(toBed(loops), [], SHAPEOKO_BED_MM, SHAPEOKO_BED_MM),
        inside: sheetSVG(toBed(inner), [], SHAPEOKO_BED_MM, SHAPEOKO_BED_MM, `${title}, sheet ${index + 1}: INSIDE cuts (slots and holes). Cut these first, inside the line.`, s, blue),
        outside: sheetSVG(toBed(outer), [], SHAPEOKO_BED_MM, SHAPEOKO_BED_MM, `${title}, sheet ${index + 1}: OUTSIDE cuts (part outlines). Cut these last, outside the line, with tabs.`, s, red)};
    }
    return {...shape, index, source, w, h, placements: pl, extent, offcutArea, svg: sheetSVG(loops, labels, w, h, comment, LASER_STROKE_MM), dxf: sheetDXF(loops, labels, w, h), loops, labels, parts: placedParts};
  });
  return {sheets, unplaced: r.left.map(it => it.name), fitFailure, grainFree, notes, w, h};
}

/**
 * A fit test: a comb with five slots from 0.10 mm under to 0.10 mm over the measured thickness. Cut it first, push
 * an offcut of the same sheet into each slot, and set the fit to the one that grips without splitting.
 */
export const FIT_STEPS = [-0.1, -0.05, 0, 0.05, 0.1];
/** CNC fit steps: router slots usually want a little room. */
export const CNC_FIT_STEPS = [0, 0.1, 0.2, 0.3, 0.4];
export function fitStrip(inp: Inputs): string {
  const cnc = methodOf(inp) === 'cnc', steps = cnc ? CNC_FIT_STEPS : FIT_STEPS;
  const t = inp.tMm, pitch = Math.max(22, t * 2 + 10), w = pitch * steps.length + 10, hh = Math.max(40, t * 3), depth = Math.max(18, t * 1.5);
  const slots = steps.map((f, i) => rectRegion(10 + i * pitch - (t + f) / 2 + 6, hh - depth, 10 + i * pitch + (t + f) / 2 + 6, hh + 1));
  let comb = difference(rectRegion(0, 0, w, hh), ...slots);
  const tab = rectRegion(w + 6, 0, w + 6 + Math.max(30, t * 2.5), hh);
  comb = union(comb, tab);
  const r = cnc ? dogbones(comb, slots.flat(), bitOf(inp)).region : inp.kerfMm > 0 ? offset(comb, inp.kerfMm / 2, 'Miter') : comb;
  const W = w + 16 + Math.max(30, t * 2.5), H = hh + 10;
  const loops = r.map(l => l.map(([x, y]) => [x + 5, H - (y + 5)] as V2));
  const labels: SheetLabel[] = cnc ? [] : steps.map((f, i) => ({at: [5 + 10 + i * pitch + 6, H - 14] as V2, text: f === 0 ? '0' : f.toFixed(2).replace('0.', '.'), size: 4}));
  if (!cnc) labels.push({at: [5 + w + 21, H - 25], text: `${t.toFixed(2)}`, size: 4});
  const what = `Fit test for ${t.toFixed(2)} mm ${materialOf(inp)}: slot widths from left to right are thickness ${steps.map(f => (f >= 0 ? '+' : '') + f.toFixed(2)).join(', ')} mm. Push the square's edge into each slot; use the tightest that goes in by hand without splitting.`;
  return cnc ? sheetSVG(loops, [], W, H, `${what} Drawn at part size with dogbones; cut the slots inside the line and the outline outside it.`, 0.1, '#000000') : sheetSVG(loops, labels, W, H, what, LASER_STROKE_MM);
}

const inch = (mm: number) => (mm / IN).toFixed(2);

/**
 * Step-by-step for cutting these files in Carbide Create. Menu names change between versions, so steps name what to
 * set and why; feeds and speeds are starting points to adjust for the machine and material.
 */
export function cncInstructions(cut: Cut, inp: Inputs, title: string, slug: string): string {
  const bit = bitOf(inp), depth = inp.tMm / IN + 0.03, small = bit < 4;
  const hard = materialOf(inp) === 'hardwood';
  const doc = hard ? (small ? 0.025 : 0.05) : small ? 0.04 : 0.07;
  const feed = hard ? (small ? 30 : 50) : small ? 40 : 60;
  const L: string[] = [];
  L.push(`${title}: CNC cutting in Carbide Create`, '='.repeat(40), '');
  L.push(`Stock: ${stockWords(inp)}. Measured thickness ${inp.tMm.toFixed(2)} mm (${inch(inp.tMm)} in): measure your board and change it on the Material step if it differs, then download again.`);
  L.push(`Bit: ${(bit / IN).toFixed(3).replace(/0+$/, '')} in flat end mill (${bit.toFixed(2)} mm). The files are drawn for this bit: every joint corner already has a dogbone, so do not add corner relief.`);
  L.push(`Slots are ${(inp.tMm + inp.fitMm).toFixed(2)} mm wide (thickness + ${inp.fitMm.toFixed(2)} mm). Cut the fit test strip first if you have not tuned the fit for this board.`, '');
  L.push('Files for each sheet', '--------------------');
  for (const s of cut.sheets) {
    const n = s.index + 1, base = `${slug}-sheet${n}`;
    L.push(`Sheet ${n}: ${inch(s.w)} × ${inch(s.h)} in (${s.w.toFixed(0)} × ${s.h.toFixed(0)} mm)`);
    L.push(`  ${base}-inside.svg   slots and holes (blue)`, `  ${base}-outside.svg  part outlines (red)`, `  ${base}.dxf          both together, if you prefer DXF`);
    L.push('  Parts on this sheet (position of the lower left corner from the sheet\'s lower left, and size):');
    for (const p of s.parts) L.push(`    ${p.id + 1}. ${p.name}: at ${inch(p.x)}, ${inch(p.y)} in, ${inch(p.w)} × ${inch(p.h)} in`);
    L.push('');
  }
  L.push('In Carbide Create, for each sheet', '---------------------------------');
  L.push(`1. Job setup: select Shapeoko 5 Pro and inches. Set width and height to ${SHAPEOKO_BED_IN} in each and stock thickness to ${(inp.tMm / IN).toFixed(3)} in. Set XY zero to Lower Left and Z zero to Stock Top. Align the physical stock lower left with the job origin.`);
  L.push('2. Import the inside SVG, then the outside SVG. Both SVGs use the 48 × 48 in bed canvas. Import at actual size (mm) without separately centering or fitting either set. If your version moves the vectors on import, use the combined DXF to keep both sets aligned. Verify the position of an outside contour against the lower-left coordinates above before making toolpaths. If anything arrives grouped, ungroup it.');
  L.push(`3. Check the scale: select one part and compare its size with the list above (for example part ${cut.sheets[0]?.parts[0] ? `${cut.sheets[0].parts[0].id + 1}, ${inch(cut.sheets[0].parts[0].w)} × ${inch(cut.sheets[0].parts[0].h)} in` : '1'}). If it is off, undo and import again with the units set to mm.`);
  L.push(`4. Toolpath A, inside cuts: select every blue shape. Add a Contour toolpath that cuts INSIDE the line (older versions: "Inside / Left"; newer: tick "Flip Inside/Outside" until the preview is inside). Start depth 0, max depth ${depth.toFixed(3)} in (the thickness plus 0.03 in, into the spoilboard). No tabs.`);
  L.push(`5. Toolpath B, outside cuts: select every red shape. Add a Contour toolpath that cuts OUTSIDE the line (older: "Outside / Right"). Same depth, ${depth.toFixed(3)} in. Add tabs: 3 or 4 per part, about 0.25 in wide and 0.08 in tall, kept off slots and joint faces.`);
  L.push('6. Order: inside cuts first, then outside cuts, so parts are still held while their slots are cut.');
  L.push(`7. Starting feeds and speeds (adjust for your machine): depth per pass about ${doc} in, feed about ${feed} in/min, plunge about ${Math.round(feed / 4)} in/min, router speed setting for about 18,000 rpm. ${hard ? 'Hardwood: go slower and shallower if the bit chatters or burns.' : 'Plywood: an upcut bit can fray the top veneer; a downcut or compression bit gives cleaner faces.'}`);
  L.push('8. Preview the toolpaths in 3D, check every part is cut through and held by tabs, then save the .c2d and send it to the machine.');
  L.push('', 'After cutting: break the parts free, sand the tab stubs flush, and dry-fit before any glue. If a joint is too tight, raise the fit on the Material step by 0.05 to 0.1 mm and recut that part.');
  return L.join('\n') + '\n';
}
