/**
 * A moodboard's pictures and data as the page holds them: pictures as downscaled JPEG blobs, regions as data. Each
 * design keeps its own (see designs.ts); this file reads pictures in and saves or loads a moodboard as one file.
 */
import type {FrozenCriteria} from '../../flatpack/criteria';
import {MAX_EDGE, MoodBundle, type Moodboard, type MoodImage} from '../../flatpack/moodboard';

/** A moodboard, its pictures, and the critic's checklist last written for it (if any). */
interface Stored {moodboard: Moodboard; blobs: Record<string, Blob>; criteria?: FrozenCriteria | null}

const uid = () => Math.random().toString(36).slice(2, 10);

/** Read a picture file, downscale it to MAX_EDGE on its long side, and return it as a JPEG blob. */
export async function ingestImage(file: File): Promise<{image: MoodImage; blob: Blob}> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const blob = await canvas.convertToBlob({type: 'image/jpeg', quality: 0.86});
  return {image: {id: uid(), name: file.name.replace(/\.[^.]+$/, ''), w, h}, blob};
}

export const newRegionId = () => `r${uid()}`;

const toDataUrl = (b: Blob) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(b); });

export async function exportBundle(s: Stored): Promise<string> {
  const images: Record<string, string> = {};
  for (const im of s.moodboard.images) if (s.blobs[im.id]) images[im.id] = await toDataUrl(s.blobs[im.id]);
  const bundle: MoodBundle = {version: 1, moodboard: s.moodboard, images};
  return JSON.stringify(bundle);
}

export async function importBundle(text: string): Promise<Stored> {
  const b = MoodBundle.parse(JSON.parse(text));
  const blobs: Record<string, Blob> = {};
  for (const [id, url] of Object.entries(b.images)) blobs[id] = await (await fetch(url)).blob();
  return {moodboard: b.moodboard, blobs};
}

export type {Stored};
