/** Runs the strength solver off the main thread (about a second and a half on a laptop, longer on an iPad). */
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {initKernel} from '../../flatpack/region';
import {build, type Inputs, type Layout} from '../../stools2/engine';
import {strength, type StrengthResult} from '../../stools2/solver';

export interface StrengthRequest {id: number; inp: Inputs; lay: Layout; weightN: number; grainFree: boolean}
export type StrengthReply = {id: number; ok: true; result: StrengthResult} | {id: number; ok: false; error: string};

const ready = initKernel({locateFile: () => wasmUrl});

self.onmessage = async ({data}: MessageEvent<StrengthRequest>) => {
  try {
    await ready;
    const result = strength(build(data.inp, data.lay), {weightN: data.weightN, grainFree: data.grainFree});
    (self as unknown as Worker).postMessage({id: data.id, ok: true, result} satisfies StrengthReply);
  } catch (e) {
    (self as unknown as Worker).postMessage({id: data.id, ok: false, error: e instanceof Error ? e.message : String(e)} satisfies StrengthReply);
  }
};
