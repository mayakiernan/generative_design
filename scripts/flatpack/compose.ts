// The CLI's side of reading a moodboard, the same pictures the page makes with a canvas: the whole picture with the
// region's box drawn in magenta, the boxed part on its own, and small thumbnails. Uses sharp when it is installed.
import {CROP_EDGE, READ_EDGE, THUMB_EDGE, regionBox, type MoodImage, type MoodRegion} from '../../src/flatpack/moodboard.js';

type Sharp = (typeof import('sharp'))['default'];
let lib: Sharp | null = null;
async function sharp(): Promise<Sharp> {
  if (lib) return lib;
  try { lib = (await import('sharp')).default; return lib; } catch { throw new Error('reading a moodboard from the command line needs the sharp package (npm i -D sharp)'); }
}

const dataUrl = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;

function padded(r: MoodRegion, im: MoodImage, pad = 0.06) {
  const b = regionBox(r), px = b.w * pad, py = b.h * pad;
  const x = Math.max(0, b.x - px), y = Math.max(0, b.y - py);
  return {x, y, w: Math.min(im.w, b.x + b.w + px) - x, h: Math.min(im.h, b.y + b.h + py) - y};
}

export async function composeRegionNode(buf: Buffer, im: MoodImage, r: MoodRegion, quality = 85, scale = 1): Promise<{full: string; crop: string}> {
  const S = await sharp(), meta = await S(buf).metadata(), W = meta.width!, H = meta.height!, sx = W / im.w;
  const k = Math.min(1, (READ_EDGE * scale) / Math.max(W, H)), fw = Math.round(W * k), fh = Math.round(H * k), b = regionBox(r), f = k * sx;
  const lw = Math.max(3, Math.round(Math.max(fw, fh) / 250));
  const box = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${fw}" height="${fh}"><rect x="${b.x * f}" y="${b.y * f}" width="${b.w * f}" height="${b.h * f}" fill="none" stroke="#ff00ff" stroke-width="${lw}"/></svg>`);
  const full = await S(buf).resize(fw, fh).composite([{input: box}]).jpeg({quality}).toBuffer();
  const c = padded(r, im), left = Math.round(c.x * sx), top = Math.round(c.y * sx), width = Math.max(1, Math.min(W - left, Math.round(c.w * sx))), height = Math.max(1, Math.min(H - top, Math.round(c.h * sx)));
  const kc = Math.min(1, (CROP_EDGE * scale) / Math.max(width, height));
  const crop = await S(buf).extract({left, top, width, height}).resize(Math.max(1, Math.round(width * kc)), Math.max(1, Math.round(height * kc))).jpeg({quality}).toBuffer();
  return {full: dataUrl(full), crop: dataUrl(crop)};
}

export async function regionThumbNode(buf: Buffer, im: MoodImage, r: MoodRegion, edge = THUMB_EDGE, quality = 80): Promise<string> {
  const S = await sharp(), meta = await S(buf).metadata(), W = meta.width!, H = meta.height!, sx = W / im.w, c = padded(r, im);
  const left = Math.round(c.x * sx), top = Math.round(c.y * sx), width = Math.max(1, Math.min(W - left, Math.round(c.w * sx))), height = Math.max(1, Math.min(H - top, Math.round(c.h * sx)));
  const k = Math.min(1, edge / Math.max(width, height));
  return dataUrl(await S(buf).extract({left, top, width, height}).resize(Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k))).jpeg({quality}).toBuffer());
}

/** A data URL's bytes. */
export const fromDataUrl = (u: string) => Buffer.from(u.slice(u.indexOf(',') + 1), 'base64');
