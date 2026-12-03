/**
 * Reads a sheet photo off the page's thread (a big photo takes a moment on a phone): finds the scale marker, unless
 * the page already has it, then a first pass at the sheet's outline from its colour.
 */
import {detectMarker, grayOf} from './marker';
import type {Quad} from './photoScale';
import {findSheet, type SheetFound} from './sheetEdge';

export interface PhotoJob {rgba: Uint8ClampedArray; w: number; h: number; marker?: Quad | null; markerIn: number}
export interface PhotoRead {marker: Quad | null; found: boolean; sheet: SheetFound | null}

self.onmessage = (e: MessageEvent<PhotoJob>) => {
  const {rgba, w, h, markerIn} = e.data;
  let marker: Quad | null = e.data.marker ?? null, found = false, sheet: SheetFound | null = null;
  if (e.data.marker === undefined) { try { marker = detectMarker(grayOf(rgba, w, h)); found = !!marker; } catch { /* not found */ } }
  try { sheet = findSheet(rgba, w, h, marker, markerIn); } catch { /* place it by hand */ }
  (self as unknown as Worker).postMessage({marker, found, sheet} satisfies PhotoRead);
};
