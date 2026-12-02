# Stools vision worker (RunPod serverless)

Optional. The Stools page works without it: regions stay as the boxes you draw, and the ranking uses the critic
alone. With it:

- **segment**: a drawn box becomes the exact outline of the part (SAM 2.1). On a region marked "trace", the outline
  becomes the motif's traced outline (approximate: photo perspective).
- **embed**: image vectors (DINOv2 for form, SigLIP for style). These measure how close each candidate's render is to
  the moodboard region it cites. They are a diagnostic and a tie-break in the ranking, never a gate.

## Not deployed

Nothing billable has been created. To deploy, after agreeing the price:

1. Build and push the image (`docker build -t <registry>/stools-vision:1 gpu/stools-vision && docker push ...`), or
   point a RunPod template at this folder in a GitHub repo.
2. Create a serverless endpoint from it:
   - min workers 0 (scale to zero) and max workers 1
   - idle timeout 5 s and execution timeout 120 s
   - GPU pool AMPERE_16 (RTX 2000 Ada or RTX 4000 Ada), with AMPERE_24 (L4) as a fallback
   - CUDA floor 12.8
3. Put `RUNPOD_API_KEY` and `STOOLS_VISION_ENDPOINT` (the endpoint id) in `.env.local` and, for the deployed site,
   in the Vercel project's environment. The browser never sees them: `/api/stools` (ops `vision-submit` and
   `vision-status`) forwards the jobs.

## Price (RunPod catalog, read 2026-12-02)

Serverless workers bill per second only while running, including the cold start; at zero workers nothing bills.

| GPU (pool) | VRAM | $/hr while a worker runs | Stock at the time of reading |
|---|---|---|---|
| RTX 2000 Ada (AMPERE_16) | 16 GB | 0.58 | low (EU-RO-1) |
| RTX 4000 Ada (AMPERE_16) | 20 GB | 0.58 | low (EU-RO-1) |
| L4 (AMPERE_24) | 24 GB | 0.75 | low (EU-RO-1, EUR-IS-2) |
| RTX 4090 (ADA_24) | 24 GB | 1.34 | high (8 data centres) |

The three models are well under 1 B parameters together, about 2 GB of weights, so the 16 GB tier is enough.

Rough costs:

- At $0.58/hr a worker costs about $0.00016 a second.
- A cold start of about a minute costs around $0.01.
- A warm segment or embed call of a second or two costs well under a cent.
- A session that reads 10 regions and embeds 4 candidates should cost a few cents.

Not included: any container-registry or network-volume charges. This design uses neither; the weights live in the
image.
