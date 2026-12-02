// A synthetic moodboard for tests and recorded runs, drawn here so no photo sits in the repository: a stepped
// ziggurat silhouette, a panel with a fan of rays cut out, and plain square legs marked "avoid".
import {encodePNG} from '../slotwright/png.js';
import type {Moodboard} from '../../src/flatpack/moodboard.js';

type Px = (x: number, y: number) => boolean;
function draw(w: number, h: number, ink: Px, bg: [number, number, number] = [238, 232, 220], fg: [number, number, number] = [40, 36, 32]): Buffer {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = ink(x, y) ? fg : bg, i = (y * w + x) * 3; rgb[i] = c[0]; rgb[i + 1] = c[1]; rgb[i + 2] = c[2]; }
  return encodePNG({width: w, height: h, rgb});
}

const W = 800, H = 600;

/** Three set-back tiers, an arch through the bottom. */
const ziggurat: Px = (x, y) => {
  const yy = H - y, cx = W / 2, tiers: [number, number, number][] = [[260, 60, 230], [200, 230, 380], [140, 380, 520]];
  const inTier = tiers.some(([hw, y0, y1]) => yy >= y0 && yy < y1 && Math.abs(x - cx) <= hw);
  const inArch = ((x - cx) / 150) ** 2 + ((yy - 60) / 120) ** 2 < 1 && yy >= 60;
  return inTier && !inArch;
};

/** A dark panel with nine rays fanning out from the middle of its bottom edge. */
const fan: Px = (x, y) => {
  if (x < 100 || x > 700 || y < 80 || y > 520) return false;
  const dx = x - 400, dy = 520 - y, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
  if (r < 70 || r > 400 || a < 0.05 || a > Math.PI - 0.05) return true;
  const slot = Math.PI / 9, k = (a % slot) / slot;
  return !(k > 0.3 && k < 0.7);
};

/** A plain box stool on four square legs. */
const legs: Px = (x, y) => (y > 150 && y < 190 && x > 180 && x < 620) || (y >= 190 && y < 520 && ((x > 200 && x < 250) || (x > 550 && x < 600)));

export function fixtureMoodboard(): {moodboard: Moodboard; buffers: Record<string, Buffer>} {
  const buffers = {zig: draw(W, H, ziggurat), fan: draw(W, H, fan), legs: draw(W, H, legs)};
  const moodboard: Moodboard = {
    images: [{id: 'zig', name: 'ziggurat', w: W, h: H}, {id: 'fan', name: 'fan panel', w: W, h: H}, {id: 'legs', name: 'box stool', w: W, h: H}],
    regions: [
      {id: 'r1', imageId: 'zig', shape: {kind: 'rect', x: 120, y: 60, w: 560, h: 500}, note: 'the stepped set-backs', aspect: 'silhouette', polarity: 'like', trace: false},
      {id: 'r2', imageId: 'fan', shape: {kind: 'rect', x: 90, y: 70, w: 620, h: 460}, note: 'the fan of rays rising from the bottom edge', aspect: 'cutout', polarity: 'like', trace: false},
      {id: 'r3', imageId: 'legs', shape: {kind: 'rect', x: 170, y: 140, w: 460, h: 390}, note: 'plain square legs', aspect: 'proportion', polarity: 'avoid', trace: false},
    ],
    motifs: [], synthesis: null,
  };
  return {moodboard, buffers};
}

export const FIXTURE_BRIEF = {title: 'Art deco plant stool', vibe: 'art deco, stepped and sunrise', load: {label: '15 lb'}};
