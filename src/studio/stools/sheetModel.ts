/**
 * A second pass at the sheet's outline, with a promptable segmentation model (MobileSAM), for wood close in colour to
 * what it lies on: grey reclaimed plywood on concrete, or strongly grained plywood on a tan floor. Colour stays the
 * fast first pass; this one runs only when that find is missing or unsure, or when asked to try harder.
 *
 * The model is told where the sheet is with points: on the wood ring the colour pass samples round the printed page
 * (yes), and on the page and round the photo's border (no). Of the masks it offers, the one kept holds the wood ring
 * and the marker, leaves the border band, and agrees with the colour find when that find was sure. The page is then
 * treated as hidden, as the colour pass treats it, and the outline goes through the same simplify and sharpen steps.
 */
import {borderBand, component, erode, fillHoles, fillPolygon, finish, findByColour, hidePage, holds, median, prepare, settle, sound, unsure, woodRound, type Prep, type Region, type SheetFound} from './sheetEdge';
import type {Pt, Quad} from './photoScale';

/** A point prompt in the work image's pixels: 1 on the sheet, 0 off it. */
export interface Prompt {x: number; y: number; label: 0 | 1}

/** The masks a segmenter offers: logits (> 0 is inside) at the size asked for, its own IoU guess for each, and each at low resolution (to refine from). */
export interface Masks {masks: Float32Array[]; scores: number[]; low: Float32Array[]}

/** A promptable segmenter: encode a photo once, then ask for masks from points. */
export interface Segmenter {
  encode(rgba: ArrayLike<number>, w: number, h: number): Promise<void>;
  /** Masks at outW × outH; `prior`, one of an earlier answer's low-resolution masks, refines that answer. */
  decode(points: Prompt[], outW: number, outH: number, prior?: Float32Array | null): Promise<Masks>;
}

const SECTORS = 8;

/**
 * The points to prompt with. Yes: up to eight on the wood ring round the page, one per sector round it, each at the
 * ring's middle distance there. No: two inside the page, clear of its edge, and eight round the photo's border,
 * leaving out any that a sure colour find puts on the wood (a sheet running off the photo).
 */
export function prompts(P: Prep, colour: Uint8Array | null): Prompt[] {
  const {W, paper, seeds} = P, {sw, sh, N, minDim} = W, out: Prompt[] = [];
  const xy = (i: number): Pt => ({x: (i % sw) + 0.5, y: Math.floor(i / sw) + 0.5});
  let n = 0, cx = 0, cy = 0;
  for (let i = 0; i < N; i++) if (paper[i]) { n++; cx += (i % sw) + 0.5; cy += Math.floor(i / sw) + 0.5; }
  if (!n) for (const i of seeds) { n++; const p = xy(i); cx += p.x; cy += p.y; }
  cx /= Math.max(1, n); cy /= Math.max(1, n);
  const bins: {i: number; d: number}[][] = Array.from({length: SECTORS}, () => []);
  for (const i of seeds) {
    const p = xy(i), a = Math.atan2(p.y - cy, p.x - cx);
    bins[Math.min(SECTORS - 1, Math.floor(((a + Math.PI) / (2 * Math.PI)) * SECTORS))].push({i, d: Math.hypot(p.x - cx, p.y - cy)});
  }
  for (const b of bins) {
    if (b.length < Math.max(5, seeds.length * 0.02)) continue;
    b.sort((u, v) => u.d - v.d);
    out.push({...xy(b[b.length >> 1].i), label: 1});
  }
  // Inside the page, clear of its edge: the eroded page's pixel nearest its middle, and the one farthest from it.
  if (n && paper.some(v => v)) {
    const eroded = erode(paper, sw, sh, Math.max(2, Math.round(minDim * 0.01))), core: Uint8Array = eroded.some(v => v) ? eroded : paper;
    let near = -1, far = -1, dn = Infinity, df = -1;
    for (let i = 0; i < N; i++) if (core[i]) {
      const p = xy(i), d = Math.hypot(p.x - cx, p.y - cy);
      if (d < dn) { dn = d; near = i; }
      if (d > df) { df = d; far = i; }
    }
    for (const i of new Set([near, far])) if (i >= 0) out.push({...xy(i), label: 0});
  }
  const inset = Math.max(2, Math.round(minDim * 0.015));
  for (const [u, v] of [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]]) {
    const x = Math.round(inset + u * (sw - 1 - 2 * inset)), y = Math.round(inset + v * (sh - 1 - 2 * inset));
    if (colour?.[y * sw + x]) continue;
    out.push({x: x + 0.5, y: y + 0.5, label: 0});
  }
  return out;
}

/** A model mask made a sheet region: the pieces holding the yes points, the page hidden, settled like a colour find. */
export function regionOf(P: Prep, logits: Float32Array, yes: number[]): Region {
  const {W} = P, bin = new Uint8Array(W.N);
  for (let i = 0; i < W.N; i++) if (logits[i] > 0) bin[i] = 1;
  const m = component(bin, W.sw, W.sh, yes.filter(i => bin[i]));
  return settle(W, hidePage(W, m, P.paper), [...yes, ...P.seeds]);
}

export interface Pick {region: Region; score: number; at: number}

/**
 * The mask to keep: big enough, not spilled along the border, holding the marker; then the one holding most of the
 * wood ring and least of the border band, with the model's own guess as a tie-break, and agreement with the colour
 * find when that find was sure. Null when none will do.
 */
export function choose(P: Prep, out: Masks, yes: number[], colour: Uint8Array | null, colourSure: boolean): Pick | null {
  const {W, seeds} = P, band = borderBand(W).filter(i => !P.paper[i]);
  let best: Pick | null = null, bestKey = -Infinity;
  for (const [at, logits] of out.masks.entries()) {
    const region = regionOf(P, logits, yes);
    if (!sound(W, region) || !holds(P, region.m)) continue;
    const share = (idx: number[]) => idx.length ? idx.reduce((s, i) => s + region.m[i], 0) / idx.length : 0;
    const ring = share(seeds), border = share(band), guess = Math.max(0, Math.min(1, out.scores[at] ?? 0));
    let agree = 0;
    if (colour && colourSure) {
      let both = 0, either = 0;
      for (let i = 0; i < W.N; i++) { if (region.m[i] && colour[i]) both++; if (region.m[i] || colour[i]) either++; }
      agree = either ? both / either : 0;
    }
    const key = ring - 2 * border + 0.3 * guess + 0.5 * agree;
    if (key > bestKey) { bestKey = key; best = {region, at, score: Math.max(0, Math.min(1, guess * ring * (1 - border)))}; }
  }
  return best;
}

/**
 * Without a marker, the colour pass can miss the page on grey wood (paper in shade looks much like it), and its
 * middle-of-the-photo seeds then land on the page. The model finds the page instead: of its masks round the lightest
 * spot in the middle, the biggest that is paper or ink, holds ink (the marker's black) and is not too big. The wood
 * is then sampled round it, as with a marker. Unchanged when there is a marker, a page already, or no such mask.
 */
export async function pageByModel(seg: Segmenter, P: Prep): Promise<Prep> {
  const {W} = P, {lab, sw, sh, N} = W;
  if (P.toPlane || P.paper.some(v => v)) return P;
  const mid: number[] = [];
  for (let y = Math.floor(sh * 0.2); y < sh * 0.8; y += 2) for (let x = Math.floor(sw * 0.2); x < sw * 0.8; x += 2) mid.push(y * sw + x);
  mid.sort((a, b) => lab[b * 3] - lab[a * 3]);
  const top = mid.slice(0, Math.max(30, Math.round(mid.length * 0.015)));
  if (top.length < 30) return P;
  let cx = 0, cy = 0;
  for (const i of top) { cx += i % sw; cy += Math.floor(i / sw); }
  cx /= top.length; cy /= top.length;
  const at = top.reduce((b, i) => (Math.hypot((i % sw) - cx, Math.floor(i / sw) - cy) < Math.hypot((b % sw) - cx, Math.floor(b / sw) - cy) ? i : b), top[0]);
  const light = median(lab, top)[0], out = await seg.decode([{x: (at % sw) + 0.5, y: Math.floor(at / sw) + 0.5, label: 1}], sw, sh);
  let best: Uint8Array | null = null, bestArea = 0;
  for (const logits of out.masks) {
    const bin = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (logits[i] > 0) bin[i] = 1;
    const m = fillHoles(component(bin, sw, sh, [at]), sw, sh);
    let area = 0, ink = 0, pale = 0;
    for (let i = 0; i < N; i++) if (m[i]) { area++; const L = lab[i * 3]; if (L < 35) ink++; else if (L >= light - 20) pale++; }
    if (area > N * 0.002 && area < N * 0.25 && ink >= area * 0.04 && ink + pale >= area * 0.85 && area > bestArea) { best = m; bestArea = area; }
  }
  if (!best) return P;
  const page = best, pc = median(lab, [...page.keys()].filter(i => page[i] && lab[i * 3] >= light - 20));
  return {...P, paper: page, pc, seeds: woodRound(W, page, pc, P.bg), held: page, wanted: 0.5};
}

/** The colour find as a work-image mask, to agree with. */
function maskOf(P: Prep, s: SheetFound): Uint8Array {
  const m = new Uint8Array(P.W.N);
  fillPolygon(m, P.W.sw, P.W.sh, s.outline.map(p => ({x: p.x / P.W.f, y: p.y / P.W.f})));
  return m;
}

/**
 * Find the sheet with the model, from a photo already prepared for the colour pass (and that pass's find, if any).
 * One encode, one decode from the points, and one more seeded with the best mask so far, which firms up its edge.
 */
export async function findByModel(seg: Segmenter, prep: Prep, rgba: ArrayLike<number>, w: number, h: number, colour: SheetFound | null): Promise<SheetFound | null> {
  await seg.encode(rgba, w, h);
  const P = await pageByModel(seg, prep), {W} = P, colourSure = !!colour && !unsure(colour), cm = colour ? maskOf(P, colour) : null;
  const pts = prompts(P, colourSure ? cm : null), yes = pts.filter(p => p.label === 1).map(p => Math.floor(p.y) * W.sw + Math.floor(p.x));
  if (!yes.length) return null;
  const first = await seg.decode(pts, W.sw, W.sh);
  let pick = choose(P, first, yes, cm, colourSure);
  if (pick) {
    const again = await seg.decode(pts, W.sw, W.sh, first.low[pick.at]), better = choose(P, again, yes, cm, colourSure);
    if (better && better.score >= pick.score) pick = better;
  }
  if (!pick) return null;
  const found = finish(P, pick.region, rgba, w, h);
  return found && {...found, by: 'model', score: pick.score};
}

/** Both passes on one photo: colour first, then the model when colour finds nothing or is unsure (or always, when forced). */
export async function findSheetWithModel(seg: Segmenter, rgba: ArrayLike<number>, w: number, h: number, marker: Quad | null, markerIn = 6, force = false): Promise<{colour: SheetFound | null; model: SheetFound | null; sheet: SheetFound | null}> {
  const P = prepare(rgba, w, h, marker, markerIn), colour = findByColour(P, rgba, w, h);
  if (!force && colour && !unsure(colour)) return {colour, model: null, sheet: colour};
  const model = await findByModel(seg, P, rgba, w, h, colour);
  return {colour, model, sheet: model ?? colour};
}
