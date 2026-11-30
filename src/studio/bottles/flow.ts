// The concept flow after the sketch: which design a concept stands for, where it is in the process,
// and the dummy QA, cost and tech-pack files built from it. QA and cost are placeholders built on the
// model's own measures; only the heat figure comes from the model (a rough estimate).
import * as S from './vendor/model.mjs';
import * as F from './vendor/fit.mjs';
import type {Point} from './vendor/fit.mjs';
import type {Evaluation, Measures, Params, Profile, Rulebook} from './vendor/model.mjs';

export function capacityInOunces(ml: number): string | undefined {
  return Math.round(ml) === 887 ? '30 oz' : undefined;
}

export interface Draft {
  name?: string;
  strokes: Point[][];
  trends: Record<number, string>;
  reviewed: boolean;
  marketReviewedKey?: string;
  capacity?: number;
  /** A closest-buildable design used in place of the sketch, and its card label (#1 · 538 mL). */
  chosen?: Params;
  chosenLabel?: string;
  /**
   * QA for each design this concept has had, keyed by designKeyOf: each test's outcome once run, and
   * how far the vacuum gap is carried into the neck (a design change QA can ask for). Kept per design,
   * so editing the sketch never loses results, and going back to a design brings its results back.
   */
  qa?: Record<string, QaRecord>;
  /** Older drafts kept one design's QA here; migrateDraft moves it into qa. */
  qaRuns?: Partial<Record<TestId, Outcome>>;
  neckVacuumMm?: number;
  votes?: number;
  voted?: boolean;
  sentAt?: string;
  /** The factory quote was approved. */
  approved?: boolean;
}

export interface QaRecord { runs: Partial<Record<TestId, Outcome>>; neckMm?: number }

// a short stable hash, so a design's key stays small however long its sketch
function hashOf(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
/** Which design a draft is: the closest-buildable design in use, else its sketch at its capacity. */
export function designKeyOf(d: Draft | undefined): string {
  if (!d) return '';
  return d.chosen ? 'p:' + hashOf(JSON.stringify(d.chosen)) : 's:' + hashOf(JSON.stringify([d.strokes, d.capacity ?? DEFAULT_CAPACITY]));
}
/** The QA of the design a draft is now. */
export function qaState(d: Draft | undefined): {runs: Partial<Record<TestId, Outcome>>; neckMm: number} {
  const r = d?.qa?.[designKeyOf(d)];
  return {runs: r?.runs ?? {}, neckMm: r?.neckMm ?? 0};
}
/** A draft with its current design's QA changed. */
export function withQa(d: Draft, f: (q: QaRecord) => QaRecord): Draft {
  return {...d, qa: {...d.qa, [designKeyOf(d)]: f(qaState(d))}};
}
/** Moves an older draft's single QA record under its design's key. */
export function migrateDraft(d: Draft): Draft {
  if (!d || (!d.qaRuns && !d.neckVacuumMm)) return d;
  const {qaRuns, neckVacuumMm, ...rest} = d;
  return {...rest, qa: {...rest.qa, [designKeyOf(rest)]: {runs: qaRuns ?? {}, neckMm: neckVacuumMm ?? 0}}};
}

export interface Design { p: Params; prof: Profile; m: Measures; ev: Evaluation; chosen: boolean; sig: number[] }

export const DEFAULT_CAPACITY = 500;
const US = {__market: 'US'};

/** The design a concept stands for: the closest-buildable design it uses, else its sketch as double wall. */
export function designOf(draft: Draft | undefined, book: Rulebook): Design | null {
  if (!draft) return null;
  if (draft.chosen) {
    const p = draft.chosen, prof = S.buildProfile(p), m = S.measure(prof, p, F.procOf(book));
    return {p, prof, m, ev: S.evaluate(m, S.ctxOf(p), book, US), chosen: true, sig: F.signature(prof)};
  }
  const read = F.silhouette(draft.strokes ?? []);
  if (!read) return null;
  const j = F.judgeSketch(read.r, {capacity: draft.capacity ?? DEFAULT_CAPACITY, book, state: US}).double;
  return {p: j.cfg, prof: j.prof, m: j.m, ev: j.ev, chosen: false, sig: read.r};
}

export type Stage = 'Brief' | 'Sketching' | 'Saved for review' | 'Sent for quote';
export function stageOf(draft: Draft | undefined): Stage {
  if (draft?.sentAt) return 'Sent for quote';
  if (draft?.reviewed) return 'Saved for review';
  if (draft?.strokes?.length) return 'Sketching';
  return 'Brief';
}

const num = (v: number | string | null | undefined) => Number(v ?? 0) || 0;

/** A rough unit-cost range and what tooling it needs. Placeholder figures, not a quote. */
export function costOf(m: Measures, ev: Evaluation): {lo: number; hi: number; tooling: string} {
  const mid = 2.2 + num(m.steel_g) * 0.011 + 1.1 + num(m.spin_passes) * 0.15 + (ev.fails.tooling.length ? 0.6 : 0);
  return {lo: mid * 0.9, hi: mid * 1.12, tooling: ev.fails.tooling.length ? 'Body die and a new lid' : 'Body die · lid reused'};
}
export const money = (v: number) => '$' + v.toFixed(2);

// a steady ±12% per product, standing in for what each one actually costs to make
const spread = (s: string) => { let h = 7; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return ((h >>> 0) % 1000) / 1000 * 0.24 - 0.12; };
const rawCost = (m: Measures) => 3.3 + num(m.steel_g) * 0.011 + num(m.spin_passes) * 0.15;

/**
 * The estimated cost per unit, from the closest bottles on the market: each one's unit cost, scaled
 * by steel and forming to this design, plus a new lid if its mouth needs one. The range is what
 * those bottles give. Placeholder figures, not a quote.
 */
export function marketCostOf(m: Measures, ev: Evaluation, comps: {id: string; name: string; m: Measures}[]): {lo: number; hi: number; tooling: string; comps: {name: string; unit: number}[]} | null {
  if (!comps.length) return null;
  const ours = rawCost(m), lid = ev.fails.tooling.length ? 0.6 : 0;
  const rows = comps.map(c => { const unit = rawCost(c.m) * (1 + spread(c.id)); return {name: c.name, unit, scaled: unit * (ours / rawCost(c.m)) + lid}; });
  const sc = rows.map(r => r.scaled);
  return {lo: Math.min(...sc), hi: Math.max(...sc), tooling: ev.fails.tooling.length ? 'New body die and a new lid' : 'New body die · existing lid fits', comps: rows.map(({name, unit}) => ({name, unit}))};
}

/** Where the vacuum stops, as a fraction of the body's height: below the shoulder, higher when carried into the neck. */
export const vacuumTopOf = (mm: number) => 0.74 + 0.016 * mm;
/** The design change saved from QA, in words, or null when there is none. */
export function changeOf(draft: Draft | undefined): string | null {
  const mm = qaState(draft).neckMm;
  return mm > 0 ? `Vacuum carried ${mm} mm into the neck` : null;
}

export type TestId = 'drop' | 'heat' | 'leak' | 'lid';
export type Outcome = 'pass' | 'fail';
export const QA_ORDER: TestId[] = ['drop', 'heat', 'leak', 'lid'];
export interface QaTest {
  id: TestId; name: string;
  /** What running it gives for this design. */
  outcome: Outcome;
  headline: string;
  setup: string[];
  details: string[];
  how: string;
}

/** Touch-safe limit for the outside of the neck, and the most the vacuum gap can be carried into it. */
export const NECK_LIMIT_C = 48;
export const NECK_VACUUM_MAX_MM = 12;

/**
 * Outside temperature of the neck 6 h after a 95 °C fill. A placeholder: with no vacuum in the neck
 * it runs near 58 °C, wider mouths run hotter, and each mm of vacuum carried up cools it about 2.2 °C.
 */
export function neckTempC(m: Measures, neckVacuumMm: number): number {
  const mouth = num(m.mouth_id_mm) || 40;
  return Math.max(30, 58 + (mouth - 40) * 0.2 - 2.2 * neckVacuumMm);
}

/**
 * The QA tests for a design. Drop uses the wall rules (finished wall and outer gauge). Heat needs both
 * the model's 6 h water temperature (a rough estimate) at or above the capacity's requirement, and the
 * neck touch-safe (placeholder model above). Leak and lid torque are not modelled and pass.
 */
export function qaOf(m: Measures, ev: Evaluation, neckVacuumMm = 0): QaTest[] {
  const wallOk = ev.rules.filter(x => x.rule.id === 'M2' || x.rule.id === 'M8').every(x => x.ok);
  const neck = neckTempC(m, neckVacuumMm);
  const t6 = m.heat_6h_c === null ? null : num(m.heat_6h_c) + 0.5 * neckVacuumMm;
  const need = num(m.heat_required_c);
  const neckOk = neck <= NECK_LIMIT_C, waterOk = t6 === null || t6 >= need;
  const heatOk = neckOk && waterOk;
  return [
    {id: 'drop', name: 'Drop test', outcome: wallOk ? 'pass' : 'fail',
      headline: wallOk ? 'Dents stay under 0.2 mm' : 'Dents 0.6 mm at the shoulder: walls too thin',
      setup: ['Drop from 1.5 m onto steel', 'Upright, full of water'],
      details: [wallOk ? 'Finished wall and outer gauge are within the rules.' : 'Finished wall or outer gauge is below its rule.'],
      how: 'Pass or fail follows the wall rules; the colour map is illustrative.'},
    {id: 'heat', name: 'Heat test', outcome: heatOk ? 'pass' : 'fail',
      headline: !neckOk ? `Neck reaches ${Math.round(neck)} °C; the limit is ${NECK_LIMIT_C} °C` : !waterOk ? `Water falls to ${Math.round(t6!)} °C; the target is ${Math.round(need)} °C` : `Neck ${Math.round(neck)} °C, water ${Math.round(t6 ?? 0)} °C after 6 h`,
      setup: ['Fill with water at 95 °C', 'Stand 6 h at 22 °C, cap on'],
      details: [`Neck outside: ${Math.round(neck)} °C (limit ${NECK_LIMIT_C} °C)`, t6 === null ? 'Water: not estimated' : `Water after 6 h: ${Math.round(t6)} °C (target ${Math.round(need)} °C)`, `Vacuum into the neck: ${neckVacuumMm} mm`],
      how: 'Water temperature is the model’s rough 6 h estimate. The neck temperature and the effect of carrying the vacuum into the neck are placeholders.'},
    {id: 'leak', name: 'Leak test', outcome: 'pass', headline: 'No leak at 0.35 bar upside down',
      setup: ['Fill, cap to 1.5 N·m', 'Invert and pressurise to 0.35 bar for 10 min'], details: ['No drops at the thread or the seal.'],
      how: 'Not modelled yet: a placeholder pass.'},
    {id: 'lid', name: 'Lid torque', outcome: 'pass', headline: 'Thread holds 2.0 N·m',
      setup: ['Close the cap to 2.0 N·m', 'Hold 1 min, then open'], details: ['No slip or stripping at the thread.'],
      how: 'Not modelled yet: a placeholder pass.'},
  ];
}

export interface QaSummary { run: number; passed: number; failed: number; total: number; allPassed: boolean; changed: boolean; label: string }
export function qaSummary(draft: Draft | undefined): QaSummary {
  const {runs, neckMm} = qaState(draft);
  const run = QA_ORDER.filter(id => runs[id]).length, passed = QA_ORDER.filter(id => runs[id] === 'pass').length;
  const failed = run - passed, total = QA_ORDER.length, allPassed = passed === total, changed = neckMm > 0;
  const label = allPassed ? 'QA passed' : failed ? 'QA failing' : run ? `QA ${passed} of ${total}` : 'QA not run';
  return {run, passed, failed, total, allPassed, changed, label};
}

/** The body as a closed solid of revolution, binary STL in millimetres, for a printed display model. */
export function stlOf(prof: Profile, name = 'bottle', segments = 64): Uint8Array {
  const step = Math.max(1, Math.ceil(prof.z.length / 160));
  const pts: [number, number][] = [];
  for (let i = 0; i < prof.z.length; i += step) pts.push([Math.max(prof.r[i], 0), prof.z[i]]);
  const last = prof.z.length - 1;
  if (pts[pts.length - 1][1] !== prof.z[last]) pts.push([Math.max(prof.r[last], 0), prof.z[last]]);
  const rings = pts.map(([r, z]) => Array.from({length: segments}, (_, k) => {
    const a = (2 * Math.PI * k) / segments;
    return [r * Math.cos(a), r * Math.sin(a), z];
  }));
  const tris: number[][][] = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < segments; k++) {
      const k2 = (k + 1) % segments;
      tris.push([rings[i][k], rings[i][k2], rings[i + 1][k2]], [rings[i][k], rings[i + 1][k2], rings[i + 1][k]]);
    }
  }
  const disc = (rg: number[][], z: number, up: boolean) => {
    for (let k = 0; k < segments; k++) {
      const a = rg[k], b = rg[(k + 1) % segments];
      tris.push(up ? [[0, 0, z], a, b] : [[0, 0, z], b, a]);
    }
  };
  disc(rings[0], pts[0][1], false);
  disc(rings[rings.length - 1], pts[pts.length - 1][1], true);
  const out = new Uint8Array(84 + 50 * tris.length), dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode(('binary stl ' + name).slice(0, 80)));
  dv.setUint32(80, tris.length, true);
  tris.forEach(([a, b, c], t) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    let o = 84 + 50 * t;
    for (const x of [n[0] / l, n[1] / l, n[2] / l, ...a, ...b, ...c]) { dv.setFloat32(o, x, true); o += 4; }
  });
  return out;
}

const fmt0 = (v: number) => String(Math.round(v));

/** A dimensioned drawing (front elevation, top view, title block) as an SVG string, in mm at 1:2. */
export function drawingOf(prof: Profile, m: Measures, title: string, wall: string): string {
  const H = prof.z[prof.z.length - 1], R = Math.max(...prof.r);
  const s = Math.min(420 / H, 150 / R) , cx = 190, top = 110, base = top + H * s;
  const xr = (r: number) => cx + r * s, xl = (r: number) => cx - r * s, y = (z: number) => base - z * s;
  const right = prof.z.map((z, i) => `${xr(prof.r[i]).toFixed(1)},${y(z).toFixed(1)}`);
  const left = prof.z.slice().reverse().map((z, i) => `${xl(prof.r[prof.r.length - 1 - i]).toFixed(1)},${y(z).toFixed(1)}`);
  const body = 'M' + left.join('L') + 'L' + right.join('L') + 'Z';
  const mouthR = num(m.mouth_id_mm) / 2, maxR = R;
  // the waist: the narrowest radius between the widest point and the shoulder
  let wi = 0;
  const iMax = prof.r.indexOf(R);
  for (let i = iMax; i < prof.r.length * 0.8; i++) if (prof.r[i] < prof.r[wi] || wi < iMax) wi = i;
  const waistR = prof.r[wi], waistY = y(prof.z[wi]);
  const W = 600, Hh = Math.max(720, base + 110);
  const arrow = 'marker-start="url(#a)" marker-end="url(#a)"';
  const t = (x: number, yy: number, txt: string, extra = '') => `<text x="${x}" y="${yy}" font-size="14" text-anchor="middle" ${extra}>${txt}</text>`;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${Hh}" width="${W}" height="${Hh}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif">`,
    '<defs><marker id="a" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1L10 5L0 9Z" fill="#171417"/></marker></defs>',
    `<rect x="6" y="6" width="${W - 12}" height="${Hh - 12}" fill="#fff" stroke="#171417"/>`,
    `<line x1="${cx}" y1="${top - 40}" x2="${cx}" y2="${base + 50}" stroke="#171417" stroke-width=".6" stroke-dasharray="14 4 2 4"/>`,
    `<path d="${body}" fill="none" stroke="#171417" stroke-width="1.2" stroke-linejoin="round"/>`,
    // height
    `<line x1="${xr(mouthR) + 4}" y1="${top}" x2="${xr(maxR) + 70}" y2="${top}" stroke="#171417" stroke-width=".6"/>`,
    `<line x1="${xr(prof.r[0]) + 4}" y1="${base}" x2="${xr(maxR) + 70}" y2="${base}" stroke="#171417" stroke-width=".6"/>`,
    `<line x1="${xr(maxR) + 62}" y1="${top + 2}" x2="${xr(maxR) + 62}" y2="${base - 2}" stroke="#171417" stroke-width=".8" ${arrow}/>`,
    t(xr(maxR) + 80, (top + base) / 2, fmt0(H), `transform="rotate(-90 ${xr(maxR) + 80} ${(top + base) / 2})"`),
    // mouth
    `<line x1="${xl(mouthR)}" y1="${top - 4}" x2="${xl(mouthR)}" y2="${top - 34}" stroke="#171417" stroke-width=".6"/>`,
    `<line x1="${xr(mouthR)}" y1="${top - 4}" x2="${xr(mouthR)}" y2="${top - 34}" stroke="#171417" stroke-width=".6"/>`,
    `<line x1="${xl(mouthR) + 2}" y1="${top - 28}" x2="${xr(mouthR) - 2}" y2="${top - 28}" stroke="#171417" stroke-width=".8" ${arrow}/>`,
    t(cx, top - 38, 'Ø' + fmt0(2 * mouthR)),
    // body diameter
    `<line x1="${xl(maxR)}" y1="${base + 6}" x2="${xl(maxR)}" y2="${base + 44}" stroke="#171417" stroke-width=".6"/>`,
    `<line x1="${xr(maxR)}" y1="${base + 6}" x2="${xr(maxR)}" y2="${base + 44}" stroke="#171417" stroke-width=".6"/>`,
    `<line x1="${xl(maxR) + 2}" y1="${base + 38}" x2="${xr(maxR) - 2}" y2="${base + 38}" stroke="#171417" stroke-width=".8" ${arrow}/>`,
    t(cx, base + 30, 'Ø' + fmt0(2 * maxR)),
    // waist leader
    waistR < maxR * 0.97 ? `<line x1="${xl(waistR) - 2}" y1="${waistY}" x2="40" y2="${waistY}" stroke="#171417" stroke-width=".6" marker-start="url(#a)"/>${t(26, waistY - 6, 'Ø' + fmt0(2 * waistR))}` : '',
    // top view
    `<text x="470" y="62" font-size="12" letter-spacing="1" text-anchor="middle">TOP</text>`,
    `<circle cx="470" cy="150" r="70" fill="none" stroke="#171417"/><circle cx="470" cy="150" r="${(70 * mouthR / maxR).toFixed(1)}" fill="none" stroke="#171417"/>`,
    '<line x1="390" y1="150" x2="550" y2="150" stroke="#171417" stroke-width=".5" stroke-dasharray="10 3 2 3"/><line x1="470" y1="70" x2="470" y2="230" stroke="#171417" stroke-width=".5" stroke-dasharray="10 3 2 3"/>',
    // title block
    `<g font-size="12"><rect x="360" y="${Hh - 170}" width="226" height="156" fill="none" stroke="#171417"/>`,
    ...[[title, ''], ['Capacity', capacityInOunces(num(m.capacity_ml)) ?? fmt0(num(m.capacity_ml)) + ' mL'], ['Walls', wall], ['Mouth', fmt0(num(m.mouth_id_mm)) + ' mm'], ['Material', '304 stainless'], ['Units', 'mm, drawn to fit']]
      .map(([k, v], i) => `<text x="370" y="${Hh - 148 + i * 24}">${k}</text><text x="576" y="${Hh - 148 + i * 24}" text-anchor="end">${v}</text>`),
    '</g></svg>',
  ];
  return parts.join('');
}

// ---------- a store-only zip, enough for a handful of text files ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zipOf(files: {name: string; text: string | Uint8Array}[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = typeof f.text === 'string' ? enc.encode(f.text) : f.text, crc = crc32(data);
    const local = new Uint8Array(30 + name.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true); local.set(name, 30);
    const cen = new Uint8Array(46 + name.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); cen.set(name, 46);
    chunks.push(local, data); central.push(cen);
    offset += local.length + data.length;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, size, true); ev.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, end] as BlobPart[], {type: 'application/zip'});
}

export function download(name: string, data: Blob | string | Uint8Array, type = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], {type});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'design';

/** The specs and QA summary that go in the tech pack. */
export function specsOf(title: string, d: Design, tests: QaTest[], runs: Partial<Record<TestId, Outcome>> = {}, neckMm = 0): string {
  const m = d.m, p = d.p;
  const lines = [
    title, '',
    `Capacity      ${capacityInOunces(num(m.capacity_ml)) ?? fmt0(num(m.capacity_ml)) + ' mL'}`,
    `Height        ${fmt0(num(m.height_mm))} mm (body, cap not included)`,
    `Diameter      ${fmt0(num(m.max_d_mm))} mm`,
    `Mouth         ${fmt0(num(m.mouth_id_mm))} mm (${m.mouth_family})`,
    `Walls         ${p.wall === 'double' ? `${num(p.t_outer_mm).toFixed(2)} mm outer, ${num(p.t_inner_mm).toFixed(2)} mm inner, ${num(p.gap_mm).toFixed(1)} mm gap` : `${num(p.t_mm).toFixed(2)} mm`}`,
    `Steel + lid   ${fmt0(num(m.mass_g))} g`,
    ...(neckMm > 0 ? [`Vacuum        carried ${neckMm} mm into the neck (changed after the QA heat test)`] : []),
    '', 'QA (placeholder tests; water temperature is a rough model estimate)',
    ...tests.map(t => `${t.name.padEnd(13)} ${runs[t.id] ?? 'not run'}  ${runs[t.id] ? t.headline : ''}`),
  ];
  return lines.join('\n') + '\n';
}
