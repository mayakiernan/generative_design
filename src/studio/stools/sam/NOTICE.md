# MobileSAM weights for the Stools edge finder

`mobilesam-encoder.int8.onnx` and `mobilesam-decoder.int8.onnx` are the MobileSAM image encoder and the Segment
Anything multi-mask decoder. The large float weights are stored as int8, with a float scale per output channel and
DequantizeLinear nodes, so the model still computes in float32 (made by `scripts/flatpack/sam-weights.py`).

- MobileSAM, by Chaoning Zhang et al.: https://github.com/ChaoningZhang/MobileSAM (Apache License 2.0).
- Segment Anything (the mask decoder and its ONNX export), by Meta AI: https://github.com/facebookresearch/segment-anything
  (Apache License 2.0).
- ONNX export these were converted from: https://huggingface.co/Acly/MobileSAM (`mobile_sam_image_encoder.onnx`,
  `sam_mask_decoder_multi.onnx`), published under the MIT licence.

Changes made here: weights quantised to int8 as described above; nothing else. The Apache License 2.0 text is at
https://www.apache.org/licenses/LICENSE-2.0.
