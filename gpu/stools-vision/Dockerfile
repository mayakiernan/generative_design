# Stools vision worker: SAM 2.1 (small), DINOv2 (small) and SigLIP (base) on a RunPod serverless endpoint.
# Weights are downloaded at build time so a cold start loads from the image, not the network.
FROM runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04

ENV PYTHONUNBUFFERED=1 HF_HOME=/models/hf
RUN pip install --no-cache-dir runpod==1.7.* transformers==4.46.* opencv-python-headless==4.10.* pillow numpy \
    && pip install --no-cache-dir "git+https://github.com/facebookresearch/sam2.git"

RUN python - <<'EOF'
from huggingface_hub import snapshot_download
for repo in ["facebook/sam2.1-hiera-small", "facebook/dinov2-small", "google/siglip-base-patch16-224"]:
    snapshot_download(repo)
EOF

COPY handler.py /handler.py
CMD ["python", "-u", "/handler.py"]
