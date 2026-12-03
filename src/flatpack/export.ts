/**
 * Cut files. The model is nominal; this is where the machine comes in:
 *   fit    every cut that receives another part (slit, hole, wedge hole) is widened by the machine's fit for that
 *          joint, half each side. Shoulders that shape a part's own tabs are left alone, so clearance is exactly fit.
 *   relief on a router, every inside corner a joint needs sharp gets a dogbone (or a T-bone, by machine setting): a circle of the bit's size whose
 *          edge passes through the corner. Other inside corners are left for the bit to round.
 *   kerf   on a laser, outlines grow by half the kerf (holes shrink by it), so the cut part comes out as drawn.
 *          A router's CAM offsets by the bit radius itself, so router files are drawn at part size.
 * Then parts are placed where the nester put them, flipped to y-down for SVG, and written with the existing laser
 * conventions (red 0.072 pt cuts, blue engraving) as SVG and DXF R2000.
 */
import type {V2} from '../slots/math.js';
import {sheetDXF, sheetSVG, type SheetLabel} from '../slots/svg.js';
import type {Joint} from './joints.js';
import type {MachineProfile} from './machine.js';
import {placeRegion, type NestResult} from './nest.js';
import type {FlatPart} from './part.js';
import {bounds, contains, difference, offset, union, type Region} from './region.js';
import {circle} from './ornament.js';
import type {Design} from './sdk.js';

/** A part's outline as it should be cut, in its own drawing coordinates. */
export function fabRegion(p: FlatPart, joints: Joint[], m: MachineProfile): Region {
  const byId = new Map(joints.map(j => [j.id, j]));
  const cuts = p.jointCuts.map(c => {
    if (c.kind === 'shoulder') return c.region;
    const f = (c.kind === 'wedge-hole' ? m.fit.wedge : m.fit[byId.get(c.joint)!.type]) + (p.fitDelta ?? 0);
    return f ? offset(c.region, f / 2, 'Miter') : c.region;
  });
  let r = difference(union(p.outline, ...p.added), ...p.ornament, ...cuts);
  if (m.process === 'cnc' && m.bitDiameter) {
    const rr = (m.bitDiameter + 0.2) / 2;
    // Dogbone: a circle on the corner's diagonal, through the corner. T-bone: on one wall, along the cut's length.
    const tbone = (p.relief ?? m.relief) === 'tbone';
    const bones = joints.flatMap(j => j.fitCorners.filter(c => c.part === p.id)).map(c => {
      const d = tbone && c.along ? c.along : c.into;
      return circle(rr, c.at[0] + d[0] * rr, c.at[1] + d[1] * rr, 24);
    });
    if (bones.length) r = difference(r, ...bones);
  }
  if (m.process === 'laser' && m.kerf > 0) r = offset(r, m.kerf / 2, 'Miter');
  return r;
}

/** A point well inside a region, for an engraved label, and how much room it has. */
export function labelSpot(r: Region): {at: V2; room: number} {
  const b = bounds(r), step = Math.max(2, Math.min(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]) / 24);
  const edges = r.flatMap(l => l.map((a, i) => [a, l[(i + 1) % l.length]] as [V2, V2]));
  const dist = (q: V2) => Math.min(...edges.map(([a, c]) => {
    const ex = c[0] - a[0], ey = c[1] - a[1], L = ex * ex + ey * ey || 1, s = Math.max(0, Math.min(1, ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey) / L));
    return Math.hypot(q[0] - a[0] - s * ex, q[1] - a[1] - s * ey);
  }));
  let best = {at: [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2] as V2, room: 0};
  for (let x = b.lo[0] + step / 2; x < b.hi[0]; x += step) for (let y = b.lo[1] + step / 2; y < b.hi[1]; y += step) {
    const q: V2 = [x, y];
    if (!contains(r, q)) continue;
    const d = dist(q);
    if (d > best.room) best = {at: q, room: d};
  }
  return best;
}

export interface CutSheet {
  svg: string;
  dxf: string;
  /** Cut loops on the sheet, mm, y down (as written). */
  loops: V2[][];
  labels: SheetLabel[];
  width: number;
  height: number;
  parts: {id: number; name: string; loops: V2[][]}[];
  notes: string[];
}

export function cutSheet(d: Design, n: NestResult, title = 'Stool'): CutSheet {
  const m = d.machine, H = n.sheet.h, byId = new Map(d.parts.map(p => [p.id, p]));
  const flip = (l: V2[]): V2[] => l.map(([x, y]) => [x, H - y] as V2);
  const parts: CutSheet['parts'] = [], labels: SheetLabel[] = [];
  for (const pl of n.placements) {
    const p = byId.get(pl.id)!, fab = placeRegion(fabRegion(p, d.joints, m), pl);
    const loops = fab.map(flip);
    parts.push({id: p.id, name: p.name, loops});
    const spot = labelSpot(placeRegion(difference(union(p.outline, ...p.added), ...p.ornament, ...p.jointCuts.map(c => c.region)), pl));
    const size = Math.max(3, Math.min(9, spot.room * 0.6));
    // Small parts (wedges) get just their number; the name would run off them.
    const text = spot.room * 2 < size * 0.6 * (p.name.length + 3) ? `${p.id + 1}` : `${p.id + 1} ${p.name}`;
    labels.push({at: [spot.at[0], H - spot.at[1]], text, size});
  }
  const grainNote = `Face grain runs along the sheet's ${(n.grain ?? (n.sheet.w >= n.sheet.h ? 'x' : 'y')) === 'x' ? 'width (x)' : 'height (y)'}${n.outline ? ', the direction of the grain arrow on the photo' : ''}.`;
  const shapeNote: string[] = n.keepOut?.length ? [`The sheet has ${n.keepOut.length} defect${n.keepOut.length === 1 ? '' : 's'} kept clear of every part; they are shown on the page, not in this file.`] : [];
  if (n.outline) shapeNote.push(...['The sheet is an irregular piece measured from a photo. Its outline is shown on the page but is not in this file, so it is not cut: line the file up on the piece using the page’s preview, from the lower-left corner of the piece’s bounding box.']);
  const notes = [
    `${m.label}: ${m.tMeasured ?? m.tNominal} mm sheet${m.tMeasured ? ' (measured)' : ' (nominal, UNCALIBRATED: measure it)'}.`,
    `Fit added to receiving cuts: ${Object.entries(m.fit).map(([k, v]) => `${k} ${v >= 0 ? '+' : ''}${v} mm`).join(', ')} (UNCALIBRATED until coupons).`,
    m.process === 'laser' ? `Outlines grown by half the ${m.kerf} mm kerf; do not compensate again in the laser software.` : `Drawn at part size with ${m.relief} relief for a ${m.bitDiameter} mm bit; let the CAM offset by the bit radius. Hold-down tabs are not drawn.`,
    grainNote,
    ...shapeNote,
  ];
  const loops = parts.flatMap(p => p.loops);
  const comment = `${title}: ${parts.length} parts. ${notes.join(' ')}`;
  return {svg: sheetSVG(loops, labels, n.sheet.w, n.sheet.h, comment), dxf: sheetDXF(loops, labels, n.sheet.w, n.sheet.h), loops, labels, width: n.sheet.w, height: H, parts, notes};
}

/** Read back the cut loops of an SVG written by sheetSVG (mm, y down). */
export function parseSVGLoops(svg: string): V2[][] {
  const g = /<g id="cut">([\s\S]*?)<\/g>/.exec(svg)?.[1] ?? '';
  return [...g.matchAll(/d="([^"]+)"/g)].flatMap(m => m[1].split('Z').filter(s => s.trim()).map(s => s.replace(/^M/, '').split('L').map(pt => pt.trim().split(/\s+/).map(Number) as V2)));
}

/** Read back the LWPOLYLINE loops of a DXF written by sheetDXF, flipped to y down like the SVG. */
export function parseDXFLoops(dxf: string, height: number): V2[][] {
  const lines = dxf.split('\n'), out: V2[][] = [];
  for (let i = 0; i < lines.length - 1; i += 2) {
    if (lines[i].trim() !== '0' || lines[i + 1].trim() !== 'LWPOLYLINE') continue;
    const loop: V2[] = [];
    let j = i + 2, x: number | null = null;
    while (j < lines.length - 1 && lines[j].trim() !== '0') {
      const code = lines[j].trim(), v = lines[j + 1].trim();
      if (code === '10') x = Number(v);
      if (code === '20' && x !== null) { loop.push([x, height - Number(v)]); x = null; }
      j += 2;
    }
    out.push(loop);
    i = j - 2;
  }
  return out;
}

const esc = (s: string) => s.replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]!);

/** A printable assembly guide: parts, the cut sheet, numbered steps and the cutting notes. */
export function assemblyGuide(o: {
  title: string;
  design: Design;
  sheet: CutSheet;
  steps: {text: string; parts: number[]}[];
  verdict: string;
  notes?: string[];
}): string {
  const {design: d, sheet} = o;
  const svg = sheet.svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/width="[^"]*mm" height="[^"]*mm"/, 'width="100%"');
  const engrave = /<g id="engrave">[\s\S]*?<\/g>/.exec(svg)?.[0] ?? '';
  const sheetSvg = svg.replace(engrave, '').replace('</svg>', `${engrave}</svg>`);
  const parts = d.parts.map(p => { const b = bounds(p.outline.concat(...p.added)); return `<tr><td>${p.id + 1}</td><td>${esc(p.name)}</td><td>${Math.round(b.hi[0] - b.lo[0])} × ${Math.round(b.hi[1] - b.lo[1])} mm</td></tr>`; }).join('');
  const steps = o.steps.map(s => `<li>${esc(s.text)}${s.parts.length > 1 ? ' <span class="muted">(put these together first, off to one side, then move them in as one)</span>' : ''}</li>`).join('');
  const notes = [...sheet.notes, ...(o.notes ?? [])].map(n => `<li>${esc(n)}</li>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)} · assembly</title>
<style>body{font:14px/1.5 Helvetica,Arial,sans-serif;color:#222;max-width:820px;margin:32px auto;padding:0 16px}h1{font-weight:400;font-size:26px;margin:0 0 4px}.muted{color:#777}h2{font-size:15px;margin:28px 0 8px}ol{padding-left:22px}li{margin:6px 0}table{border-collapse:collapse}td{padding:3px 14px 3px 0}.sheet{border:1px solid #ddd;margin-top:8px}.sheet path{fill:#efe9dc;stroke-width:1px;vector-effect:non-scaling-stroke}.sheet text{fill:#7a6a8a}@media print{.sheet{break-inside:avoid}}</style></head><body>
<h1>${esc(o.title)}</h1>
<p class="muted">${d.parts.length} parts · ${d.machine.label} · ${esc(o.verdict)}</p>
<h2>Parts</h2><table>${parts}</table>
<h2>Cut sheet</h2><p class="muted">Each part is engraved with its number.</p><div class="sheet">${sheetSvg}</div>
<h2>Build</h2><ol>${steps}</ol>
<h2>Notes</h2><ul>${notes}</ul>
</body></html>
`;
}
