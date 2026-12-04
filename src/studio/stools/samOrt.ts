/**
 * MobileSAM on onnxruntime-web, as a Segmenter. The runtime module is passed in, so the page can load it on demand
 * (onnxruntime-web/webgpu, in the photo worker) and the tests can use its Node build. WebGPU when the browser has it,
 * else wasm. The weights are int8 with float scales (scripts/flatpack/sam-weights.py), dequantised as they load.
 */
import type * as Ort from 'onnxruntime-web';
import type {Masks, Prompt, Segmenter} from './sheetModel';

/** The model's input edge: the photo is shrunk (or grown) so its long side is this. */
const EDGE = 1024;

/** RGBA resized to (nw, nh) as float RGB 0–255, row by row (HWC): an area average shrinking, bilinear growing. */
export function resizeRgb(rgba: ArrayLike<number>, w: number, h: number, nw: number, nh: number): Float32Array {
  const out = new Float32Array(nw * nh * 3), sx = w / nw, sy = h / nh;
  if (sx >= 1 && sy >= 1) {
    for (let y = 0; y < nh; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.min(h, Math.max(y0 + 1, Math.floor((y + 1) * sy)));
      for (let x = 0; x < nw; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.min(w, Math.max(x0 + 1, Math.floor((x + 1) * sx)));
        let r = 0, g = 0, b = 0;
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const k = (j * w + i) * 4; r += rgba[k]; g += rgba[k + 1]; b += rgba[k + 2]; }
        const n = (y1 - y0) * (x1 - x0), o = (y * nw + x) * 3;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
      }
    }
    return out;
  }
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const u = Math.max(0, Math.min(w - 1, (x + 0.5) * sx - 0.5)), v = Math.max(0, Math.min(h - 1, (y + 0.5) * sy - 0.5));
    const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = u - x0, fy = v - y0;
    for (let c = 0; c < 3; c++) {
      const a = rgba[(y0 * w + x0) * 4 + c] * (1 - fx) + rgba[(y0 * w + x1) * 4 + c] * fx, b = rgba[(y1 * w + x0) * 4 + c] * (1 - fx) + rgba[(y1 * w + x1) * 4 + c] * fx;
      out[(y * nw + x) * 3 + c] = a * (1 - fy) + b * fy;
    }
  }
  return out;
}

export interface SamOptions {
  /** Execution providers to try, in order, each on its own (default: webgpu where the browser has it, then wasm). */
  providers?: string[];
}

/**
 * A MobileSAM segmenter from its encoder and multi-mask decoder (URLs or the files' bytes). WebGPU can also fail when
 * the model first runs (a phone GPU's limits, a shader that will not compile), not only when it loads: then the
 * sessions are made again on wasm and the step is tried once more. `backend` says where it runs now.
 */
export async function mobileSam(ort: typeof Ort, encoder: string | Uint8Array, decoder: string | Uint8Array, opts: SamOptions = {}): Promise<Segmenter & {readonly backend: string}> {
  const hasGpu = typeof navigator !== 'undefined' && 'gpu' in navigator && !!(navigator as {gpu?: unknown}).gpu;
  const tries = opts.providers ?? (hasGpu ? ['webgpu', 'wasm'] : ['wasm']);
  const create = (src: string | Uint8Array, o: Ort.InferenceSession.SessionOptions) => (typeof src === 'string' ? ort.InferenceSession.create(src, o) : ort.InferenceSession.create(src, o));
  let enc: Ort.InferenceSession | null = null, dec: Ort.InferenceSession | null = null, backend = '';
  /** Sessions on the first of these providers that will start. */
  async function start(eps: string[]) {
    let lastErr: unknown = null;
    for (const ep of eps) {
      let E: Ort.InferenceSession | null = null;
      try {
        // Errors only: the WebGPU backend warns that it leaves shape ops on the CPU, which is as meant.
        const o: Ort.InferenceSession.SessionOptions = {executionProviders: [ep], graphOptimizationLevel: 'all', logSeverityLevel: 3};
        E = await create(encoder, o);
        const D = await create(decoder, o);
        await enc?.release().catch(() => {}); await dec?.release().catch(() => {});
        enc = E; dec = D; backend = ep;
        return;
      } catch (e) { lastErr = e; await E?.release().catch(() => {}); }
    }
    throw lastErr instanceof Error ? lastErr : new Error('the segmentation model could not start');
  }
  await start(tries);
  const fallback = () => tries.slice(tries.indexOf(backend) + 1);
  let emb: Ort.Tensor | null = null, last: [ArrayLike<number>, number, number] | null = null;

  async function encodeOnce(rgba: ArrayLike<number>, w: number, h: number) {
    const s = EDGE / Math.max(w, h), nw = Math.max(1, Math.round(w * s)), nh = Math.max(1, Math.round(h * s));
    // The encoder takes the picture as it is (height × width × RGB, 0–255) and normalises and pads it itself.
    emb = (await enc!.run({input_image: new ort.Tensor('float32', resizeRgb(rgba, w, h, nw, nh), [nh, nw, 3])})).image_embeddings;
  }
  async function decodeOnce(points: Prompt[], outW: number, outH: number, prior?: Float32Array | null): Promise<Masks> {
    if (!emb) throw new Error('encode a photo first');
    // Points go in the model's frame (long side EDGE); a point labelled -1 stands in for the box there is not.
    const k = EDGE / Math.max(outW, outH), n = points.length + 1, pc = new Float32Array(n * 2), pl = new Float32Array(n);
    points.forEach((p, i) => { pc[i * 2] = p.x * k; pc[i * 2 + 1] = p.y * k; pl[i] = p.label; });
    pl[n - 1] = -1;
    const r = await dec!.run({
      image_embeddings: emb,
      point_coords: new ort.Tensor('float32', pc, [1, n, 2]),
      point_labels: new ort.Tensor('float32', pl, [1, n]),
      mask_input: new ort.Tensor('float32', prior ?? new Float32Array(256 * 256), [1, 1, 256, 256]),
      has_mask_input: new ort.Tensor('float32', new Float32Array([prior ? 1 : 0]), [1]),
      orig_im_size: new ort.Tensor('float32', new Float32Array([outH, outW]), [2]),
    });
    const m = r.masks.data as Float32Array, lo = r.low_res_masks.data as Float32Array, count = r.masks.dims[1], size = outW * outH;
    return {
      masks: Array.from({length: count}, (_, j) => m.slice(j * size, (j + 1) * size)),
      low: Array.from({length: count}, (_, j) => lo.slice(j * 65536, (j + 1) * 65536)),
      scores: Array.from(r.iou_predictions.data as Float32Array),
    };
  }
  /** A step, and if it fails on a backend with another after it, the same step again there (the photo re-encoded). */
  async function withFallback<T>(step: () => Promise<T>, reencode: boolean): Promise<T> {
    try { return await step(); } catch (e) {
      const next = fallback();
      if (!next.length) throw e;
      await start(next);
      emb = null;
      if (reencode && last) await encodeOnce(...last);
      return step();
    }
  }
  return {
    get backend() { return backend; },
    async encode(rgba, w, h) {
      last = [rgba, w, h];
      await withFallback(() => encodeOnce(rgba, w, h), false);
    },
    decode: (points, outW, outH, prior) => withFallback(() => decodeOnce(points, outW, outH, prior), true),
  };
}
