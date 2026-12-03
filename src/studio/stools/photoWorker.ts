/**
 * Reads a sheet photo off the page's thread (a big photo takes a moment on a phone). A read finds the scale marker,
 * unless the page already has it, then a first pass at the sheet's outline from its colour, and, when that find is
 * missing or unsure (or when asked to try harder), a second pass with a segmentation model. The page keeps one
 * worker for reads, so the model, once loaded, stays loaded. A map redraws the sheet from straight above and finds
 * the spots that might be defects.
 */
import {defectSpots, rectify, type SpotFound} from './defectsCv';
import {detectMarker, grayOf} from './marker';
import {invert, project, type H, type Pt, type Quad} from './photoScale';
import {findByColour, prepare, unsure, type SheetFound} from './sheetEdge';
import {findByModel, type Segmenter} from './sheetModel';

/** When to ask the segmentation model: never, when the colour find is missing or unsure, or always. */
export type ModelUse = 'off' | 'auto' | 'force';
export interface PhotoJob {kind?: 'read'; id?: number; rgba: Uint8ClampedArray; w: number; h: number; marker?: Quad | null; markerIn: number; model?: ModelUse}
export interface PhotoRead {
  id?: number; marker: Quad | null; found: boolean; sheet: SheetFound | null;
  /** Why the model did not give the outline, when it was asked. */
  modelNote?: string;
  /** How long the model took (loading included), and where it ran. */
  modelMs?: number; backend?: string;
}
/** A note while a read is under way. */
export interface PhotoProgress {id: number; progress: string}
/** frame: sheet inches (y down) → photo pixels; poly: the outline in sheet inches; marker: its corners in photo pixels. */
export interface MapJob {kind: 'map'; rgba: Uint8ClampedArray; w: number; h: number; frame: H; sheetW: number; sheetH: number; poly: Pt[]; marker: Quad | null; markerIn: number}
export interface MapRead {map: Uint8ClampedArray; mw: number; mh: number; ppi: number; spots: SpotFound[]; hiddenSqIn: number}

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

let sam: Promise<Segmenter & {backend: string}> | null = null;
/** The model, loaded once; a failed load is tried again next time. */
const segmenter = () => (sam ??= import('./samWeb').then(m => m.loadSam()).catch(e => { sam = null; throw e; }));

async function read(job: PhotoJob): Promise<PhotoRead> {
  const {rgba, w, h, markerIn, id = 0} = job, use = job.model ?? 'off';
  let marker: Quad | null = job.marker ?? null, found = false, sheet: SheetFound | null = null;
  if (job.marker === undefined) { try { marker = detectMarker(grayOf(rgba, w, h)); found = !!marker; } catch { /* not found */ } }
  let P: ReturnType<typeof prepare> | null = null, colour: SheetFound | null = null;
  try { P = prepare(rgba, w, h, marker, markerIn); sheet = colour = findByColour(P, rgba, w, h); } catch { /* place it by hand */ }
  if (!P || !(use === 'force' || (use === 'auto' && (!colour || unsure(colour))))) return {id, marker, found, sheet};
  const t = performance.now();
  try {
    const first = !sam;
    post({id, progress: first ? 'Loading the edge model (about 16 MB the first time)…' : 'Looking for the edge with the model…'} satisfies PhotoProgress);
    const seg = await segmenter();
    if (first) post({id, progress: 'Looking for the edge with the model…'} satisfies PhotoProgress);
    const model = await findByModel(seg, P, rgba, w, h, colour);
    const out: PhotoRead = {id, marker, found, sheet: model ?? colour, modelMs: Math.round(performance.now() - t), backend: seg.backend};
    if (!model) out.modelNote = 'The edge model found no clear edge either.';
    return out;
  } catch (e) {
    return {id, marker, found, sheet, modelNote: 'The edge model could not run in this browser (' + (e instanceof Error ? e.message : String(e)) + ').'};
  }
}

// One read at a time: the model holds one photo's encoding.
let queue: Promise<unknown> = Promise.resolve();

self.onmessage = (e: MessageEvent<PhotoJob | MapJob>) => {
  const job = e.data;
  if (job.kind === 'map') {
    const map = rectify(job.rgba, job.w, job.h, job.frame, job.sheetW, job.sheetH, job.poly);
    let spots: SpotFound[] = [], hiddenSqIn = 0;
    try {
      const toSheet = invert(job.frame), marker = job.marker ? job.marker.map(p => project(toSheet, p)) as Quad : null;
      ({spots, hiddenSqIn} = defectSpots(map, job.poly, marker, job.markerIn));
    } catch { /* mark them by hand */ }
    post({map: map.rgba, mw: map.w, mh: map.h, ppi: map.ppi, spots, hiddenSqIn} satisfies MapRead, [map.rgba.buffer]);
    return;
  }
  queue = queue.then(() => read(job)).then(r => post(r satisfies PhotoRead), () => post({id: job.id, marker: null, found: false, sheet: null} satisfies PhotoRead));
};
