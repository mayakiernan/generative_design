"""
Stools vision worker for a RunPod serverless endpoint (scale to zero). Vision only: geometry, strength and assembly
checks stay in TypeScript on the CPU.

Ops (job input {"op": ..., ...}):
  segment  {image: base64 JPEG/PNG, box: [x, y, w, h] in image pixels}
           -> {contours: [[[x, y], ...], ...] in image pixels, outer first, score: float, w: int, h: int}
           SAM 2.1 (hiera-small) turns the drawn box into the part's mask; the mask's contours are simplified
           (Douglas-Peucker, 0.4% of the box diagonal). The page turns them into a traced outline.
  embed    {images: [base64, ...], model: "dinov2" | "siglip"}
           -> {vectors: [[float, ...], ...], model: str, dim: int}   L2-normalised, so a dot product is the cosine.
  health   {} -> {ok: true, models: [...], device: str}

Errors come back as {"error": "..."} (RunPod marks the job FAILED).
"""
import base64
import io

import numpy as np
import runpod
import torch
from PIL import Image

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
_models = {}


def _image(b64: str) -> Image.Image:
    if "," in b64[:64]:
        b64 = b64.split(",", 1)[1]
    return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")


def _sam():
    if "sam" not in _models:
        from sam2.sam2_image_predictor import SAM2ImagePredictor
        _models["sam"] = SAM2ImagePredictor.from_pretrained("facebook/sam2.1-hiera-small", device=DEVICE)
    return _models["sam"]


def _embedder(name: str):
    if name not in _models:
        from transformers import AutoImageProcessor, AutoModel
        repo = {"dinov2": "facebook/dinov2-small", "siglip": "google/siglip-base-patch16-224"}[name]
        proc = AutoImageProcessor.from_pretrained(repo)
        model = AutoModel.from_pretrained(repo).to(DEVICE).eval()
        _models[name] = (proc, model)
    return _models[name]


def segment(inp: dict) -> dict:
    import cv2
    img = _image(inp["image"])
    x, y, w, h = [float(v) for v in inp["box"]]
    if w <= 1 or h <= 1:
        return {"error": "the box must be at least 2 pixels each way"}
    pred = _sam()
    with torch.inference_mode(), torch.autocast(DEVICE, dtype=torch.bfloat16, enabled=DEVICE == "cuda"):
        pred.set_image(np.array(img))
        masks, scores, _ = pred.predict(box=np.array([x, y, x + w, y + h]), multimask_output=True)
    best = int(np.argmax(scores))
    mask = (masks[best] > 0).astype(np.uint8)
    # Keep the mask inside the drawn box: the user marked that part, not its neighbours.
    clip = np.zeros_like(mask)
    clip[int(max(0, y)):int(y + h), int(max(0, x)):int(x + w)] = 1
    mask = mask * clip
    found, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    eps = 0.004 * float(np.hypot(w, h))
    contours = []
    for c in sorted(found, key=cv2.contourArea, reverse=True):
        if cv2.contourArea(c) < 0.002 * w * h:
            continue
        s = cv2.approxPolyDP(c, eps, True).reshape(-1, 2)
        if len(s) >= 3:
            contours.append([[int(p[0]), int(p[1])] for p in s])
    return {"contours": contours, "score": float(scores[best]), "w": img.width, "h": img.height}


def embed(inp: dict) -> dict:
    name = inp.get("model", "dinov2")
    if name not in ("dinov2", "siglip"):
        return {"error": f"unknown model {name}"}
    images = [_image(b) for b in inp["images"][:16]]
    proc, model = _embedder(name)
    with torch.inference_mode():
        batch = proc(images=images, return_tensors="pt").to(DEVICE)
        if name == "siglip":
            v = model.get_image_features(**batch)
        else:
            v = model(**batch).last_hidden_state[:, 0]
        v = torch.nn.functional.normalize(v.float(), dim=-1)
    return {"vectors": v.cpu().tolist(), "model": name, "dim": int(v.shape[-1])}


def handler(job):
    inp = job.get("input") or {}
    op = inp.get("op")
    try:
        if op == "segment":
            return segment(inp)
        if op == "embed":
            return embed(inp)
        if op == "health":
            return {"ok": True, "models": sorted(_models), "device": DEVICE}
        return {"error": f"unknown op {op!r}"}
    except Exception as e:  # report, do not crash the worker
        return {"error": f"{type(e).__name__}: {e}"}


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
