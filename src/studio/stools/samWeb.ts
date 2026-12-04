/**
 * The segmentation model in the page's photo worker: onnxruntime-web (WebGPU where the browser has it, else wasm) and
 * MobileSAM's int8 weights, as files the site serves (about 12 MB of weights and 4 MB of compressed wasm). The photo
 * worker imports this only when a photo needs the model, so a colour-only read never downloads any of it.
 */
import encoder from './sam/mobilesam-encoder.int8.onnx?url';
import decoder from './sam/mobilesam-decoder.int8.onnx?url';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import glue from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import {mobileSam} from './samOrt';

export async function loadSam() {
  const ort = await import('onnxruntime-web/webgpu');
  // The runtime's own files, by the URLs the build gave them (it cannot find them from a bundled chunk).
  ort.env.wasm.wasmPaths = {wasm, mjs: glue};
  return mobileSam(ort, encoder, decoder);
}
