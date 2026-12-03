"""
The MobileSAM weights the Stools page's edge finder loads (src/studio/stools/sam/), made smaller for a phone.

Every large float weight becomes int8 with a scale per output channel, and a DequantizeLinear node turns it back into
float when the model loads. The model still computes in float32, so it runs the same on onnxruntime-web's wasm and
WebGPU backends (dynamic-quantisation ops such as MatMulInteger have no WebGPU kernels). The download is about a
quarter of the float file.

Sources (Apache-2.0, see src/studio/stools/sam/NOTICE.md):
  https://huggingface.co/Acly/MobileSAM/resolve/main/mobile_sam_image_encoder.onnx  (28.2 MB)
  https://huggingface.co/Acly/MobileSAM/resolve/main/sam_mask_decoder_multi.onnx    (16.5 MB)

Usage: python3 scripts/flatpack/sam-weights.py <encoder.onnx> <decoder_multi.onnx> <out dir>
Needs the `onnx` and `numpy` packages.
"""
import sys

import numpy as np
import onnx
from onnx import helper, numpy_helper

MIN_ELEMS = 4096  # smaller tensors (biases, norms) stay float


def quantize(arr: np.ndarray, axis: int | None):
    """Symmetric int8: per slice along `axis`, or one scale for the whole tensor."""
    if axis is None:
        peak = np.abs(arr).max(keepdims=False)
        scale = np.array(max(float(peak), 1e-12) / 127, dtype=np.float32)
        q = np.clip(np.round(arr / scale), -127, 127).astype(np.int8)
        return q, scale, np.array(0, dtype=np.int8)
    other = tuple(i for i in range(arr.ndim) if i != axis)
    peak = np.abs(arr).max(axis=other)
    scale = (np.maximum(peak, 1e-12) / 127).astype(np.float32)
    shape = [1] * arr.ndim
    shape[axis] = -1
    q = np.clip(np.round(arr / scale.reshape(shape)), -127, 127).astype(np.int8)
    return q, scale, np.zeros_like(scale, dtype=np.int8)


def shrink(path_in: str, path_out: str):
    m = onnx.load(path_in)
    g = m.graph
    inits = {t.name: t for t in g.initializer}
    users: dict[str, list[tuple[onnx.NodeProto, int]]] = {}
    for n in g.node:
        for k, x in enumerate(n.input):
            users.setdefault(x, []).append((n, k))

    def axis_for(name: str, arr: np.ndarray):
        """The output-channel axis for a weight, when every user agrees on one; else per tensor."""
        axes = set()
        for n, k in users.get(name, []):
            if n.op_type == 'Conv' and k == 1:
                axes.add(0)
            elif n.op_type == 'ConvTranspose' and k == 1:
                axes.add(1)
            elif n.op_type == 'MatMul' and k == 1 and arr.ndim == 2:
                axes.add(1)
            elif n.op_type == 'Gemm' and k == 1 and arr.ndim == 2:
                trans_b = next((a.i for a in n.attribute if a.name == 'transB'), 0)
                axes.add(0 if trans_b else 1)
            else:
                axes.add(None)
        return axes.pop() if len(axes) == 1 else None

    new_nodes, before, after = [], 0, 0
    # Large constants (TinyViT's expanded attention biases) become initializers first, so they shrink too.
    for n in list(g.node):
        if n.op_type == 'Constant' and len(n.output) == 1:
            t = next((a.t for a in n.attribute if a.name == 'value' and a.t.dims), None)
            if t is not None and t.data_type == onnx.TensorProto.FLOAT and np.prod(t.dims) >= MIN_ELEMS:
                arr = numpy_helper.to_array(t)
                g.node.remove(n)
                init = numpy_helper.from_array(arr, n.output[0])
                g.initializer.append(init)
                inits[init.name] = init
    for name, t in list(inits.items()):
        arr = numpy_helper.to_array(t)
        before += arr.nbytes
        if t.data_type != onnx.TensorProto.FLOAT or arr.size < MIN_ELEMS:
            after += arr.nbytes
            continue
        # Attention biases are per head (axis 0); weights per output channel.
        axis = axis_for(name, arr) if name in users and any(u[0].op_type in ('Conv', 'ConvTranspose', 'MatMul', 'Gemm') for u in users[name]) else (0 if arr.ndim == 3 else None)
        q, scale, zero = quantize(arr, axis)
        g.initializer.remove(t)
        g.initializer.extend([numpy_helper.from_array(q, name + '_q'), numpy_helper.from_array(scale, name + '_scale'), numpy_helper.from_array(zero, name + '_zero')])
        attrs = {} if axis is None else {'axis': axis}
        new_nodes.append(helper.make_node('DequantizeLinear', [name + '_q', name + '_scale', name + '_zero'], [name], name=name + '_dq', **attrs))
        after += q.nbytes + scale.nbytes + zero.nbytes
    # Dequantize first, so every consumer finds its weight ready (the graph stays topologically sorted).
    for k, n in enumerate(new_nodes):
        g.node.insert(k, n)
    onnx.checker.check_model(m)
    onnx.save(m, path_out)
    print(f'{path_out}: weights {before / 1e6:.1f} MB -> {after / 1e6:.1f} MB')


if __name__ == '__main__':
    enc, dec, out = sys.argv[1:4]
    shrink(enc, f'{out}/mobilesam-encoder.int8.onnx')
    shrink(dec, f'{out}/mobilesam-decoder.int8.onnx')
