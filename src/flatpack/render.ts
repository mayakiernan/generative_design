/**
 * A CPU renderer for flat-pack stools, for the agent to look at its own work and for the critic to judge form.
 *
 * Each part is extruded from its convex pieces (faces) and its loops (cut edges) and drawn with a z-buffer, a
 * perspective (or orthographic) camera, 2× supersampling and dark outlines where one part or face meets another.
 *   clay      neutral grey, lit from above-front-left: form only, as LMBuild's judges see it
 *   plywood   wood faces with darker cut edges, as cut
 *   parts     a distinct colour and number per part, so the picture can be matched to the part list
 *   normals   surface normals as colour, a second channel for form judging (GPTEval3D)
 * `explode` pushes parts apart from the stool's centre. Pure TypeScript; returns RGB pixels (Node or a worker).
 */
import {cross, dot, norm, sub, type V3} from '../slots/math.js';
import type {PartView} from './view.js';

export type RGB = [number, number, number];
export interface Image {width: number; height: number; rgb: Uint8Array}
export type Shade = 'clay' | 'plywood' | 'parts' | 'normals';
export interface Camera {azimuth: number; elevation: number}
/** shifts: per-part offsets by part id (an exploded view that follows the assembly plan); parts without one, and
 * every part when there are none, move out from the centre by `explode`. */
export interface RenderOpts {size?: number; shade?: Shade; perspective?: boolean; explode?: number; shifts?: Record<number, V3>; labels?: boolean}

/** azimuth 0 looks from −y (the front), 90 from +x; elevation 90 looks straight down. */
export function viewDir(c: Camera): V3 {
  const az = (c.azimuth * Math.PI) / 180, el = (c.elevation * Math.PI) / 180;
  return norm([-Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), -Math.sin(el)]);
}

export const VIEWS: {name: string; camera: Camera}[] = [
  {name: 'iso', camera: {azimuth: 35, elevation: 25}},
  {name: 'front', camera: {azimuth: 0, elevation: 4}},
  {name: 'side', camera: {azimuth: 90, elevation: 4}},
  {name: 'top', camera: {azimuth: 0, elevation: 89}},
  {name: 'back-iso', camera: {azimuth: 215, elevation: 25}},
  {name: 'low', camera: {azimuth: 20, elevation: -8}},
];

const WOOD: RGB[] = [[232, 214, 180], [224, 201, 160], [229, 208, 170], [219, 195, 152], [236, 220, 190]];
const EDGE: RGB = [186, 150, 100];
export function partColor(i: number): RGB {
  const h = (i * 137.508) % 360, s = 0.5, l = 0.66;
  const f = (n: number) => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}

interface Tri {p: [V3, V3, V3]; n: V3; part: number; surface: number; edge: boolean}

function triangles(parts: PartView[], explode: number, shifts?: Record<number, V3>): Tri[] {
  const out: Tri[] = [];
  let cx = 0, cy = 0, cz = 0, k = 0;
  for (const p of parts) { cx += p.frame.o[0]; cy += p.frame.o[1]; cz += p.frame.o[2]; k++; }
  const center: V3 = [cx / k, cy / k, cz / k];
  parts.forEach((part, pi) => {
    const {o, u, v, n} = part.frame, h = part.t / 2;
    // Exploded: each part moves out from the centre along the line from it to the part's own material centre.
    let shift: V3 = shifts?.[part.id] ?? [0, 0, 0];
    if (explode && !shifts?.[part.id]) {
      const pts = part.pieces.flat(), m = pts.length ? [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length] : [0, 0];
      const c: V3 = [o[0] + u[0] * m[0] + v[0] * m[1], o[1] + u[1] * m[0] + v[1] * m[1], o[2] + u[2] * m[0] + v[2] * m[1]];
      const d = sub(c, center), l = Math.hypot(...d) || 1;
      shift = [(d[0] / l) * explode, (d[1] / l) * explode, (d[2] / l) * explode];
    }
    const at = (q: [number, number], s: number): V3 => [o[0] + u[0] * q[0] + v[0] * q[1] + n[0] * s + shift[0], o[1] + u[1] * q[0] + v[1] * q[1] + n[1] * s + shift[1], o[2] + u[2] * q[0] + v[2] * q[1] + n[2] * s + shift[2]];
    const nNeg: V3 = [-n[0], -n[1], -n[2]];
    for (const pc of part.pieces) for (let i = 1; i + 1 < pc.length; i++) {
      out.push({p: [at(pc[0], h), at(pc[i], h), at(pc[i + 1], h)], n, part: pi, surface: pi * 4, edge: false});
      out.push({p: [at(pc[0], -h), at(pc[i + 1], -h), at(pc[i], -h)], n: nNeg, part: pi, surface: pi * 4 + 1, edge: false});
    }
    for (const loop of part.loops) for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const nn: V3 = [(u[0] * dy - v[0] * dx) / l, (u[1] * dy - v[1] * dx) / l, (u[2] * dy - v[2] * dx) / l];
      const a0 = at(a, -h), b0 = at(b, -h), a1 = at(a, h), b1 = at(b, h);
      out.push({p: [a0, b0, b1], n: nn, part: pi, surface: pi * 4 + 2, edge: true}, {p: [a0, b1, a1], n: nn, part: pi, surface: pi * 4 + 2, edge: true});
    }
  });
  return out;
}

const DIGITS: Record<string, string> = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111', '4': '101101111001001',
  '5': '111100111001111', '6': '111100111101111', '7': '111001010010010', '8': '111101111101111', '9': '111101111001111',
};

/** One view of the parts (world mm, z up, floor at z = 0). */
export function render(parts: PartView[], camera: Camera, o: RenderOpts = {}): Image {
  const size = o.size ?? 512, ss = 2, W = size * ss, H = size * ss, shade = o.shade ?? 'clay';
  const tris = triangles(parts, o.explode ?? 0, o.shifts);
  const f = viewDir(camera), worldUp: V3 = Math.abs(f[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
  const right = norm(cross(f, worldUp)), up = cross(right, f);
  // Fit: the bounding sphere of every vertex, seen whole.
  const all = tris.flatMap(t => t.p);
  const lo = [0, 1, 2].map(k => Math.min(...all.map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...all.map(p => p[k])));
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const R = Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
  const fov = (28 * Math.PI) / 180, persp = o.perspective !== false, dist = R / Math.sin(fov / 2) * 1.08;
  const eye: V3 = [c[0] - f[0] * dist, c[1] - f[1] * dist, c[2] - f[2] * dist];
  const focal = (W / 2) / Math.tan(fov / 2), ortho = (W / 2) / (R * 1.08);
  const proj = (p: V3): [number, number, number] => {
    const d = sub(p, eye), x = dot(d, right), y = dot(d, up), z = dot(d, f);
    return persp ? [W / 2 + (x / z) * focal, H / 2 - (y / z) * focal, z] : [W / 2 + (x - dot(sub(c, eye), right)) * ortho, H / 2 - (y - dot(sub(c, eye), up)) * ortho, z];
  };
  const col = new Uint8Array(W * H * 3), zb = new Float32Array(W * H).fill(Infinity), sid = new Int32Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const g = 247 - Math.round((y / H) * 14);
    col.set([g, g - 1, g - 4], 3 * (y * W + x));
  }
  const L = norm([-0.45, -0.6, 0.75]), fill = norm([0.7, 0.35, 0.3]);
  const surfaceColor = (t: Tri): RGB => {
    const lam = Math.min(1.05, 0.36 + 0.6 * Math.max(0, dot(t.n, L)) + 0.22 * Math.max(0, dot(t.n, fill)) + 0.08 * Math.max(0, -dot(t.n, f)));
    const base: RGB = shade === 'clay' ? [205, 204, 200] : shade === 'parts' ? partColor(t.part) : t.edge ? EDGE : WOOD[t.part % WOOD.length];
    if (shade === 'normals') {
      const nx = dot(t.n, right), ny = dot(t.n, up), nz = -dot(t.n, f);
      return [Math.round((nx * 0.5 + 0.5) * 255), Math.round((ny * 0.5 + 0.5) * 255), Math.round((nz * 0.5 + 0.5) * 255)];
    }
    return base.map(v => Math.min(255, Math.round(v * lam))) as RGB;
  };
  // The floor: a disc under the stool, drawn first and hidden by anything nearer.
  const floor: Tri[] = [];
  const fr = R * 1.6, segs = 48;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
    floor.push({p: [[c[0], c[1], -0.5], [c[0] + fr * Math.cos(a0), c[1] + fr * Math.sin(a0), -0.5], [c[0] + fr * Math.cos(a1), c[1] + fr * Math.sin(a1), -0.5]], n: [0, 0, 1], part: -1, surface: -2, edge: false});
  }
  const draw = (t: Tri, color: RGB) => {
    const [a, b, d] = t.p.map(proj);
    if (a[2] <= 1 || b[2] <= 1 || d[2] <= 1) return;
    const area = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    if (Math.abs(area) < 1e-9) return;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], d[0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], d[0])));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], d[1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], d[1])));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = ((b[0] - px) * (d[1] - py) - (b[1] - py) * (d[0] - px)) / area, w1 = ((d[0] - px) * (a[1] - py) - (d[1] - py) * (a[0] - px)) / area, w2 = 1 - w0 - w1;
      if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
      const z = w0 * a[2] + w1 * b[2] + w2 * d[2], k = y * W + x;
      if (z >= zb[k]) continue;
      zb[k] = z; sid[k] = t.surface; col.set(color, 3 * k);
    }
  };
  for (const t of floor) draw(t, shade === 'normals' ? [128, 128, 255] : [228, 226, 220]);
  for (const t of tris) draw(t, surfaceColor(t));
  // Outlines where the visible surface changes (part to part, face to edge) or depth jumps.
  const outline: RGB = shade === 'normals' ? [0, 0, 0] : [70, 62, 52];
  const out = Uint8Array.from(col);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const k = y * W + x, s0 = sid[k];
    if (s0 < 0) continue;
    for (const kk of [k + 1, k + W]) {
      const s1 = sid[kk];
      if (s1 === s0) continue;
      if (s1 === -2 || s1 === -1 || Math.floor(s0 / 4) !== Math.floor(s1 / 4) || Math.abs(zb[k] - zb[kk]) > R * 0.004 || s0 % 4 !== s1 % 4) { out.set(outline, 3 * k); break; }
    }
  }
  // Labels: part numbers at their projected centres (parts view).
  if (o.labels) parts.forEach((p, pi) => {
    const pts = p.pieces.flat();
    if (!pts.length) return;
    const m = [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
    const {o: oo, u, v, n} = p.frame, h = p.t / 2 + 0.5;
    const w: V3 = [oo[0] + u[0] * m[0] + v[0] * m[1] + n[0] * h, oo[1] + u[1] * m[0] + v[1] * m[1] + n[1] * h, oo[2] + u[2] * m[0] + v[2] * m[1] + n[2] * h];
    const [sx, sy] = proj(w), text = String(pi + 1), sc = 4 * ss, x0 = Math.round(sx - ((text.length * 4 - 1) * sc) / 2), y0 = Math.round(sy - 2.5 * sc);
    for (let pass = 0; pass < 2; pass++) [...text].forEach((ch, ci) => {
      const g = DIGITS[ch];
      for (let r = 0; r < 5; r++) for (let q = 0; q < 3; q++) if (g[r * 3 + q] === '1') for (let i = -(pass ? 0 : sc / 2); i < sc + (pass ? 0 : sc / 2); i++) for (let j = -(pass ? 0 : sc / 2); j < sc + (pass ? 0 : sc / 2); j++) {
        const X = x0 + (ci * 4 + q) * sc + i, Y = y0 + r * sc + j;
        if (X >= 0 && Y >= 0 && X < W && Y < H) out.set(pass ? [30, 30, 30] : [255, 255, 255], 3 * (Y * W + X));
      }
    });
  });
  // Downsample 2×2.
  const rgb = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let ch = 0; ch < 3; ch++) {
    let s = 0;
    for (let dy = 0; dy < ss; dy++) for (let dx = 0; dx < ss; dx++) s += out[3 * ((y * ss + dy) * W + x * ss + dx) + ch];
    rgb[3 * (y * size + x) + ch] = Math.round(s / (ss * ss));
  }
  return {width: size, height: size, rgb};
}

/** Several views side by side in a grid (columns × rows), with a thin gap. */
export function contact(images: Image[], cols: number): Image {
  const w = images[0].width, h = images[0].height, rows = Math.ceil(images.length / cols), gap = 4;
  const W = cols * w + (cols - 1) * gap, H = rows * h + (rows - 1) * gap, rgb = new Uint8Array(W * H * 3).fill(255);
  images.forEach((im, i) => {
    const ox = (i % cols) * (w + gap), oy = Math.floor(i / cols) * (h + gap);
    for (let y = 0; y < h; y++) rgb.set(im.rgb.subarray(y * w * 3, (y + 1) * w * 3), ((oy + y) * W + ox) * 3);
  });
  return {width: W, height: H, rgb};
}

/** The standard sheet: iso, front, side and top, in one shade. */
export const viewSheet = (parts: PartView[], shade: Shade, size = 384, explode = 0, shifts?: Record<number, V3>) =>
  contact(VIEWS.slice(0, 4).map(v => render(parts, v.camera, {size, shade, explode, shifts, labels: shade === 'parts'})), 2);

/** Triangles of every part as an OBJ mesh (mm). */
export function toOBJ(parts: PartView[], names: string[]): string {
  const lines = ['# flat-pack stool, millimetres, z up'];
  let base = 1;
  parts.forEach((p, i) => {
    lines.push(`o ${names[i] ?? `part${i + 1}`}`);
    const tris = triangles([p], 0);
    for (const t of tris) for (const q of t.p) lines.push(`v ${q[0].toFixed(3)} ${q[1].toFixed(3)} ${q[2].toFixed(3)}`);
    for (let k = 0; k < tris.length; k++) lines.push(`f ${base + 3 * k} ${base + 3 * k + 1} ${base + 3 * k + 2}`);
    base += tris.length * 3;
  });
  return lines.join('\n') + '\n';
}
