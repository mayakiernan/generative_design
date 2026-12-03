/**
 * Reads a sheet photo off the page's thread (a big photo takes a moment on a phone). A read finds the scale marker,
 * unless the page already has it, then a first pass at the sheet's outline from its colour. A map redraws the sheet
 * from straight above and finds the spots that might be defects.
 */
import {defectSpots, rectify, type SpotFound} from './defectsCv';
import {detectMarker, grayOf} from './marker';
import {invert, project, type H, type Pt, type Quad} from './photoScale';
import {findSheet, type SheetFound} from './sheetEdge';

export interface PhotoJob {kind?: 'read'; rgba: Uint8ClampedArray; w: number; h: number; marker?: Quad | null; markerIn: number}
export interface PhotoRead {marker: Quad | null; found: boolean; sheet: SheetFound | null}
/** frame: sheet inches (y down) → photo pixels; poly: the outline in sheet inches; marker: its corners in photo pixels. */
export interface MapJob {kind: 'map'; rgba: Uint8ClampedArray; w: number; h: number; frame: H; sheetW: number; sheetH: number; poly: Pt[]; marker: Quad | null; markerIn: number}
export interface MapRead {map: Uint8ClampedArray; mw: number; mh: number; ppi: number; spots: SpotFound[]; hiddenSqIn: number}

self.onmessage = (e: MessageEvent<PhotoJob | MapJob>) => {
  const job = e.data;
  if (job.kind === 'map') {
    const map = rectify(job.rgba, job.w, job.h, job.frame, job.sheetW, job.sheetH, job.poly);
    let spots: SpotFound[] = [], hiddenSqIn = 0;
    try {
      const toSheet = invert(job.frame), marker = job.marker ? job.marker.map(p => project(toSheet, p)) as Quad : null;
      ({spots, hiddenSqIn} = defectSpots(map, job.poly, marker, job.markerIn));
    } catch { /* mark them by hand */ }
    (self as unknown as Worker).postMessage({map: map.rgba, mw: map.w, mh: map.h, ppi: map.ppi, spots, hiddenSqIn} satisfies MapRead, [map.rgba.buffer]);
    return;
  }
  const {rgba, w, h, markerIn} = job;
  let marker: Quad | null = job.marker ?? null, found = false, sheet: SheetFound | null = null;
  if (job.marker === undefined) { try { marker = detectMarker(grayOf(rgba, w, h)); found = !!marker; } catch { /* not found */ } }
  try { sheet = findSheet(rgba, w, h, marker, markerIn); } catch { /* place it by hand */ }
  (self as unknown as Worker).postMessage({marker, found, sheet} satisfies PhotoRead);
};
