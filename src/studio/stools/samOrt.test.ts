import {test} from 'node:test';
import assert from 'node:assert/strict';
import type * as Ort from 'onnxruntime-web';
import {mobileSam, resizeRgb} from './samOrt';

/** A stand-in runtime: sessions on each provider, whose runs fail on the providers in `broken` for the steps named. */
function fakeOrt(broken: Record<string, 'encode' | 'decode'>) {
  const made: string[] = [], ran: string[] = [];
  const ort = {
    Tensor: class { constructor(public type: string, public data: unknown, public dims: number[]) {} },
    InferenceSession: {
      create: async (_src: unknown, o: {executionProviders: string[]}) => {
        const ep = o.executionProviders[0];
        made.push(ep);
        return {
          release: async () => {},
          run: async (feeds: Record<string, {dims: number[]}>) => {
            const step = 'input_image' in feeds ? 'encode' : 'decode';
            ran.push(`${step}@${ep}`);
            if (broken[ep] === step) throw new Error(`${step} failed on ${ep}`);
            if (step === 'encode') return {image_embeddings: {dims: [1, 256, 64, 64]}};
            const [oh, ow] = [3, 4];
            return {masks: {data: new Float32Array(4 * oh * ow).fill(1), dims: [1, 4, oh, ow]}, low_res_masks: {data: new Float32Array(4 * 65536)}, iou_predictions: {data: new Float32Array([0.9, 0.5, 0.8, 0.7])}};
          },
        };
      },
    },
  };
  return {ort: ort as unknown as typeof Ort, made, ran};
}
const photo = new Uint8ClampedArray(8 * 6 * 4).fill(128);

test('WebGPU that fails on its first run falls back to wasm, and the step is done there', async () => {
  const f = fakeOrt({webgpu: 'encode'});
  const seg = await mobileSam(f.ort, new Uint8Array(1), new Uint8Array(1), {providers: ['webgpu', 'wasm']});
  assert.equal(seg.backend, 'webgpu');
  await seg.encode(photo, 8, 6);
  assert.equal(seg.backend, 'wasm');
  const out = await seg.decode([{x: 1, y: 1, label: 1}], 4, 3);
  assert.equal(out.masks.length, 4);
  assert.deepEqual(f.ran, ['encode@webgpu', 'encode@wasm', 'decode@wasm']);
});

test('a decode that fails on WebGPU encodes the photo again on wasm before decoding', async () => {
  const f = fakeOrt({webgpu: 'decode'});
  const seg = await mobileSam(f.ort, new Uint8Array(1), new Uint8Array(1), {providers: ['webgpu', 'wasm']});
  await seg.encode(photo, 8, 6);
  const out = await seg.decode([{x: 1, y: 1, label: 1}], 4, 3);
  assert.deepEqual(out.scores.map(v => Math.round(v * 10) / 10), [0.9, 0.5, 0.8, 0.7]);
  assert.equal(seg.backend, 'wasm');
  assert.deepEqual(f.ran, ['encode@webgpu', 'decode@webgpu', 'encode@wasm', 'decode@wasm']);
});

test('with nothing to fall back to, the failure is thrown', async () => {
  const f = fakeOrt({wasm: 'encode'});
  const seg = await mobileSam(f.ort, new Uint8Array(1), new Uint8Array(1), {providers: ['wasm']});
  await assert.rejects(seg.encode(photo, 8, 6), /encode failed on wasm/);
});

test('the photo is shrunk by area and grown smoothly for the model', () => {
  const rgba = new Uint8ClampedArray([0, 0, 0, 255, 200, 100, 50, 255, 0, 0, 0, 255, 200, 100, 50, 255]);
  assert.deepEqual([...resizeRgb(rgba, 2, 2, 1, 1)], [100, 50, 25]);
  const up = resizeRgb(rgba, 2, 2, 4, 4);
  assert.equal(up.length, 48);
  assert.ok(up[0] === 0 && up[3 * 3] === 200 && up[3] > 0 && up[3] < 200, 'ends kept, middle between');
});
