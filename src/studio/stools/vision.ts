/**
 * The page's side of reading the moodboard. For each marked region it draws the box on the picture, cuts out the
 * boxed part, and asks /api/stools for a motif; then it asks for a synthesis, and on request for the critic's
 * criteria. Pictures are re-encoded small enough that every request stays under the function's body limit.
 */
import type {FrozenCriteria, Rejected} from '../../flatpack/criteria';
import {CROP_EDGE, MAX_REQUEST_BYTES, READ_EDGE, THUMB_EDGE, regionBox, type MoodImage, type MoodRegion} from '../../flatpack/moodboard';
import type {Motif, Synthesis} from '../../flatpack/motif-schema';
import {traceOutline} from '../../flatpack/trace';
import type {Stored} from './store';

export interface BriefWords {title: string; vibe: string; load: {label: string}}

const toDataUrl = (b: Blob) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(b); });

async function encode(c: OffscreenCanvas, quality: number) { return toDataUrl(await c.convertToBlob({type: 'image/jpeg', quality})); }

/** A region's box in picture pixels, padded a little so the crop shows its surroundings. */
function padded(r: MoodRegion, im: MoodImage, pad = 0.06) {
  const b = regionBox(r), px = b.w * pad, py = b.h * pad;
  const x = Math.max(0, b.x - px), y = Math.max(0, b.y - py);
  return {x, y, w: Math.min(im.w, b.x + b.w + px) - x, h: Math.min(im.h, b.y + b.h + py) - y};
}

/** The whole picture with the box drawn in magenta, and the boxed part on its own. */
export async function composeRegion(blob: Blob, im: MoodImage, r: MoodRegion, quality = 0.85, scale = 1): Promise<{full: string; crop: string}> {
  const bmp = await createImageBitmap(blob);
  try {
    const k = Math.min(1, (READ_EDGE * scale) / Math.max(bmp.width, bmp.height)), sx = bmp.width / im.w;
    const full = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k)), g = full.getContext('2d')!;
    g.drawImage(bmp, 0, 0, full.width, full.height);
    const b = regionBox(r), f = k * sx;
    g.lineWidth = Math.max(3, Math.round(Math.max(full.width, full.height) / 250));
    g.strokeStyle = '#ff00ff';
    g.strokeRect(b.x * f, b.y * f, b.w * f, b.h * f);
    const c = padded(r, im), kc = Math.min(1, (CROP_EDGE * scale) / Math.max(c.w * sx, c.h * sx));
    const crop = new OffscreenCanvas(Math.max(1, Math.round(c.w * sx * kc)), Math.max(1, Math.round(c.h * sx * kc)));
    crop.getContext('2d')!.drawImage(bmp, c.x * sx, c.y * sx, c.w * sx, c.h * sx, 0, 0, crop.width, crop.height);
    return {full: await encode(full, quality), crop: await encode(crop, quality)};
  } finally { bmp.close(); }
}

/** A small crop of the region, for the criteria call and the motif cards. */
export async function regionThumb(blob: Blob, im: MoodImage, r: MoodRegion, edge = THUMB_EDGE, quality = 0.8): Promise<string> {
  const bmp = await createImageBitmap(blob);
  try {
    const sx = bmp.width / im.w, c = padded(r, im), k = Math.min(1, edge / Math.max(c.w * sx, c.h * sx));
    const cv = new OffscreenCanvas(Math.max(1, Math.round(c.w * sx * k)), Math.max(1, Math.round(c.h * sx * k)));
    cv.getContext('2d')!.drawImage(bmp, c.x * sx, c.y * sx, c.w * sx, c.h * sx, 0, 0, cv.width, cv.height);
    return encode(cv, quality);
  } finally { bmp.close(); }
}

export class ApiError extends Error {
  /** refused: the API turned the request away, so nothing was billed. */
  constructor(message: string, readonly refused = false) { super(message); }
}

export async function post<T>(body: object, signal?: AbortSignal): Promise<T> {
  const text = JSON.stringify(body);
  if (text.length > MAX_REQUEST_BYTES) throw new ApiError(`request too large (${(text.length / 1e6).toFixed(1)} MB)`);
  const res = await fetch('/api/stools', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: text, signal});
  const out = await res.json().catch(() => ({error: `the server answered ${res.status}`}));
  if (!res.ok) throw new ApiError(out.error ?? `the server answered ${res.status}`, out.refused === true);
  return out as T;
}

interface Priced {model: string; cost: number}

/** Read every region into a motif (two at a time), keeping motifs the user has edited, then sum them up. */
export async function readMoodboard(s: Stored, brief: BriefWords, o: {force?: boolean; signal?: AbortSignal; onProgress?: (done: number, total: number) => void} = {}): Promise<{motifs: Motif[]; synthesis: Synthesis | null; notes: string[]; cost: number}> {
  const {images, regions, motifs: old} = s.moodboard, byImage = new Map(images.map(i => [i.id, i]));
  const keep = new Map(old.filter(m => m.userEdited && !o.force).map(m => [m.regionId, m]));
  const todo = regions.filter(r => !keep.has(r.id) && byImage.has(r.imageId) && s.blobs[r.imageId]);
  const got = new Map<string, Motif>(), notes: string[] = [];
  let cost = 0, done = 0, next = 0;
  o.onProgress?.(0, todo.length);
  const worker = async () => {
    while (next < todo.length) {
      const r = todo[next++], im = byImage.get(r.imageId)!;
      let pics = await composeRegion(s.blobs[r.imageId], im, r);
      // Detailed photos can encode large; shrink once rather than fail.
      if (pics.full.length + pics.crop.length > MAX_REQUEST_BYTES * 0.8) pics = await composeRegion(s.blobs[r.imageId], im, r, 0.7, 0.7);
      // A refined outline on a region marked "trace" becomes the motif's traced outline.
      const tracedOutline = r.trace && r.shape.kind === 'mask' ? traceOutline(r.shape.contour).outline : null;
      const out = await post<{motif: Motif; notes: string[]} & Priced>({op: 'motif', brief, region: r, imageName: im.name, ...pics, tracedOutline: tracedOutline?.length ? tracedOutline : null}, o.signal);
      got.set(r.id, out.motif);
      notes.push(...out.notes.map(n => `region ${regions.indexOf(r) + 1}: ${n}`));
      cost += out.cost;
      o.onProgress?.(++done, todo.length);
    }
  };
  await Promise.all([worker(), worker()]);
  const motifs = regions.map(r => keep.get(r.id) ?? got.get(r.id)).filter((m): m is Motif => !!m);
  let synthesis: Synthesis | null = null;
  if (motifs.length >= 2) {
    const out = await post<{synthesis: Synthesis} & Priced>({op: 'synthesis', brief, moodboard: s.moodboard, motifs}, o.signal);
    synthesis = out.synthesis;
    cost += out.cost;
  }
  return {motifs, synthesis, notes, cost};
}

/** Write and freeze the critic's criteria from the brief, the regions and their motifs. */
export async function makeCriteria(s: Stored, brief: BriefWords, signal?: AbortSignal): Promise<{frozen: FrozenCriteria; rejected: Rejected[]; notes: string[]; cost: number}> {
  const {images, regions} = s.moodboard, byImage = new Map(images.map(i => [i.id, i]));
  const thumbs: Record<string, string> = {};
  for (const r of regions) { const im = byImage.get(r.imageId); if (im && s.blobs[r.imageId]) thumbs[r.id] = await regionThumb(s.blobs[r.imageId], im, r); }
  const out = await post<{frozen: FrozenCriteria; rejected: Rejected[]; notes: string[]} & Priced>({op: 'criteria', brief, moodboard: s.moodboard, motifs: s.moodboard.motifs, thumbs}, signal);
  return {frozen: out.frozen, rejected: out.rejected, notes: out.notes, cost: out.cost};
}
