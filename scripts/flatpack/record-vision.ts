// Run the moodboard calls once, live, on the synthetic fixture and save Claude's answers as test fixtures:
//   node --import tsx scripts/flatpack/record-vision.ts
// Costs well under a dollar. Tests replay the saved answers; npm test never calls the API.
import {writeFileSync} from 'node:fs';
import type {Motif} from '../../src/flatpack/motif-schema.js';
import {composeRegionNode, regionThumbNode} from './compose.js';
import {stoolsEnv} from './env.js';
import {FIXTURE_BRIEF, fixtureMoodboard} from './moodboard-fixture.js';
import {claudeAsk, costOf, readRegion, synthesize, writeCriteria, type Ask, type Usage} from './vision.js';

const key = stoolsEnv().ANTHROPIC_API_KEY;
if (!key) throw new Error('no LOCAL_KEY or ANTHROPIC_API_KEY in the shell or .env.local');
const real = claudeAsk(key), calls: {system: string; parsed: unknown; model: string; usage: Usage}[] = [];
const ask: Ask = async o => { const r = await real(o); calls.push({system: o.system.slice(0, 40), parsed: r.parsed, model: r.model, usage: r.usage}); return r; };

const {moodboard: mb, buffers} = fixtureMoodboard();
const motifs: Motif[] = [];
for (const r of mb.regions) {
  const im = mb.images.find(i => i.id === r.imageId)!;
  const pics = await composeRegionNode(buffers[r.imageId], im, r);
  const out = await readRegion(ask, FIXTURE_BRIEF, {region: r, imageName: im.name, ...pics});
  console.log(r.id, out.motif.helper, JSON.stringify(out.motif.params), out.notes.join('; '));
  motifs.push(out.motif);
}
const s = await synthesize(ask, FIXTURE_BRIEF, mb, motifs);
console.log('synthesis:', s.synthesis.summary);
const thumbs: Record<string, string> = {};
for (const r of mb.regions) thumbs[r.id] = await regionThumbNode(buffers[r.imageId], mb.images.find(i => i.id === r.imageId)!, r);
const c = await writeCriteria(ask, FIXTURE_BRIEF, mb, motifs, thumbs);
console.log('criteria:\n  ' + c.frozen.criteria.map(x => `${x.id} ${x.polarity}/${x.weight} ${x.text}`).join('\n  '));
console.log('rejected:', JSON.stringify(c.rejected), 'notes:', JSON.stringify(c.notes));
const total = calls.reduce((t, x) => t + costOf(x.usage, x.model), 0);
console.log(`${calls.length} calls, ${total.toFixed(3)} USD`);
writeFileSync('scripts/flatpack/fixtures/recorded-vision.json', JSON.stringify({recorded: new Date().toISOString(), brief: FIXTURE_BRIEF, calls}, null, 1));
