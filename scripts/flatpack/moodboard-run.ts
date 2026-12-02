// The CLI's moodboard step: read a bundle saved from the Stools page into a run. Each region becomes a motif
// (motifs the user edited on the page are kept), then a synthesis and the frozen criteria. Writes moodboard.json
// and criteria.json into the run and puts the motifs on its brief, so fp.motif(id) works in its design file.
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {MoodBundle} from '../../src/flatpack/moodboard.js';
import {motifIssues} from '../../src/flatpack/motif.js';
import type {Motif} from '../../src/flatpack/motif-schema.js';
import {composeRegionNode, fromDataUrl, regionThumbNode} from './compose.js';
import type {FlatRecord} from './record.js';
import {costOf, readRegion, synthesize, writeCriteria, type Ask} from './vision.js';

export async function readBundleIntoRun(rec: FlatRecord, bundleText: string, ask: Ask, log: (s: string) => void = () => {}): Promise<{motifs: Motif[]; criteria: number; cost: number}> {
  const b = MoodBundle.parse(JSON.parse(bundleText)), mb = b.moodboard, brief = rec.brief();
  const words = {title: brief.title, vibe: brief.vibe, load: {label: brief.load.label}};
  const buf = (id: string) => { const u = b.images[id]; if (!u) throw new Error(`the bundle has no picture for ${id}`); return fromDataUrl(u); };
  let cost = 0;
  const motifs: Motif[] = [];
  for (const r of mb.regions) {
    const kept = mb.motifs.find(m => m.regionId === r.id && m.userEdited);
    if (kept) { motifs.push(kept); log(`${r.id}: kept the edited motif (${kept.helper})`); continue; }
    const im = mb.images.find(i => i.id === r.imageId);
    if (!im) throw new Error(`region ${r.id} points at a missing picture`);
    const out = await readRegion(ask, words, {region: r, imageName: im.name, ...(await composeRegionNode(buf(r.imageId), im, r))});
    cost += costOf(out.usage, out.model);
    motifs.push(out.motif);
    log(`${r.id}: ${out.motif.helper}, ${out.motif.description}${out.notes.length ? ` (${out.notes.join('; ')})` : ''}`);
  }
  const issues = motifIssues(motifs, mb);
  if (issues.length) throw new Error(issues.join('; '));
  const syn = motifs.length >= 2 ? await synthesize(ask, words, mb, motifs) : null;
  if (syn) { cost += costOf(syn.usage, syn.model); log(`together: ${syn.synthesis.summary}`); }
  const thumbs: Record<string, string> = {};
  for (const r of mb.regions) thumbs[r.id] = await regionThumbNode(buf(r.imageId), mb.images.find(i => i.id === r.imageId)!, r);
  const c = await writeCriteria(ask, words, mb, motifs, thumbs);
  cost += costOf(c.usage, c.model);
  for (const x of c.rejected) log(`dropped a criterion: ${x.text} (${x.reason})`);
  writeFileSync(join(rec.dir, 'moodboard.json'), JSON.stringify({...mb, motifs, synthesis: syn?.synthesis ?? null}, null, 2) + '\n');
  writeFileSync(join(rec.dir, 'criteria.json'), JSON.stringify(c.frozen, null, 2) + '\n');
  writeFileSync(join(rec.dir, 'brief.json'), JSON.stringify({...brief, motifs}, null, 2) + '\n');
  return {motifs, criteria: c.frozen.criteria.length, cost};
}

/** Region thumbnails from a saved bundle, by region id: what the critic sees for criteria that cite a region. */
export async function cropsFromBundle(bundleText: string): Promise<Record<string, string>> {
  const b = MoodBundle.parse(JSON.parse(bundleText)), out: Record<string, string> = {};
  for (const r of b.moodboard.regions) {
    const im = b.moodboard.images.find(i => i.id === r.imageId), u = b.images[r.imageId];
    if (im && u) out[r.id] = await regionThumbNode(fromDataUrl(u), im, r);
  }
  return out;
}
