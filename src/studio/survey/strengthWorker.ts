/** Runs the strength solver off the main thread (about a second on a laptop, longer on an iPad), for the design's own
 * stock and with each part's grain as the cut files will lay it (the nest can turn parts to fit them). The survey
 * checks one case only: a person sitting still at the middle of the seat. */
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {initKernel} from '../../flatpack/region';
import {build, type Inputs, type Layout} from '../../stools2/engine';
import {nestParts} from '../../stools2/fab';
import {stockOf} from '../../stools2/materials';
import {strength, type StrengthResult} from '../../stools2/solver';

export interface StrengthRequest {id: number; inp: Inputs; lay: Layout; weightN: number; mesh?: {seat?: number; plane?: number}}
export type StrengthReply = {id: number; ok: true; result: StrengthResult} | {id: number; ok: false; error: string};

const ready = initKernel({locateFile: () => wasmUrl});

self.onmessage = async ({data}: MessageEvent<StrengthRequest>) => {
  try {
    await ready;
    const b = build(data.inp, data.lay);
    const result = strength(b, {weightN: data.weightN, stock: stockOf(data.inp), across: nestParts(b, data.inp).across, cases: ['sit'], mesh: data.mesh});
    (self as unknown as Worker).postMessage({id: data.id, ok: true, result} satisfies StrengthReply);
  } catch (e) {
    (self as unknown as Worker).postMessage({id: data.id, ok: false, error: e instanceof Error ? e.message : String(e)} satisfies StrengthReply);
  }
};
