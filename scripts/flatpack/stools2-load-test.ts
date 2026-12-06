/// <reference types="vite/client" />
// (fortify.ts names the page's strength worker, which imports the kernel's wasm by URL, as Vite does.)
/**
 * Experiment: one Stools v2 stool strengthened for three sitter weights (150, 240 and 350 lb, the Strength slider's
 * low, default and high end) by the page's own strengthen run with the real agent. Writes the original and the three
 * results to src/studio/stools2/examples.json, which the page adds to the stool list once.
 *
 *   node --env-file=.env.local --import tsx scripts/flatpack/stools2-load-test.ts
 *
 * Each run asks the agent three times (a few cents each). The stool: 1/2 in plywood, a 13 in round seat, crossed leg
 * panes with an arch between the feet and a 2.5 in neck, so the neck is the weak spot and how much it needs grows
 * with the weight.
 */
import {writeFileSync} from 'node:fs';
import {initKernel} from '../../src/flatpack/region.js';
import {build, DEFAULT_INPUTS, defaultLayout, drawSig, IN, migrateInputs, seatShapePoints, type Inputs, type Layout, type Pt} from '../../src/stools2/engine.js';
import {verifyLeg} from '../../src/stools2/verify.js';
import {strength, type StrengthResult} from '../../src/stools2/solver.js';
import {stockOf} from '../../src/stools2/materials.js';
import {nestParts} from '../../src/stools2/fab.js';
import {pct, type Design} from '../../src/stools2/strengthen.js';
import {COARSE_MESH, LB, strengthenRun, type FortifyAnswer, type FortifyBody} from '../../src/studio/stools2/fortify.js';
import type {Design2} from '../../src/studio/stools2/store.js';
import {askV2Fortify, V2FortifyRequest} from './v2fortify.js';
import {claudeAsk, costOf} from './vision.js';

const WEIGHTS = [150, 240, 350];
const OUT = new URL('../../src/studio/stools2/examples.json', import.meta.url);

/** Two feet joined by an arch, then the sides narrow to a neck above it and widen again under the seat. */
function neckLeg(w: number, h: number, neckW: number, archH: number): Pt[] {
  const z0 = archH + 1.5, side = (z: number) => (z <= z0 ? w / 2 : w / 2 - (w / 2 - neckW / 2) * Math.pow(Math.sin((Math.PI * (z - z0)) / (h - z0)), 1.2));
  const pts: Pt[] = [[-w / 2, 0], [-w / 2 + 1.5, 0]];
  for (let k = 1; k < 16; k++) { const a = Math.PI - (Math.PI * k) / 16; pts.push([((w - 3) / 2) * Math.cos(a), archH * Math.sin(a)]); }
  pts.push([w / 2 - 1.5, 0], [w / 2, 0]);
  for (let k = 1; k <= 24; k++) { const z = z0 + ((h - z0) * k) / 24; pts.push([side(z), z]); }
  for (let k = 24; k >= 1; k--) { const z = z0 + ((h - z0) * k) / 24; pts.push([-side(z), z]); }
  return pts.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
}

await initKernel();
const key = process.env.LOCAL_KEY ?? process.env.ANTHROPIC_API_KEY;
if (!key) throw new Error('Set ANTHROPIC_API_KEY (or LOCAL_KEY), e.g. with --env-file=.env.local.');
const ask = claudeAsk(key, {retries: 1});

// The stool as the page would hold it: the leg as Verify leaves it, inputs as the store migrates them.
const seatShape = {kind: 'circle', size: 13, radius: 0} as const;
let inputs: Inputs = migrateInputs({...DEFAULT_INPUTS, sheetW: 48, sheetH: 96, tMm: 11.9, structure: 'crossed', material: 'plywood', seat: seatShapePoints(seatShape), leg: neckLeg(13, 16.5, 2.5, 7)});
const v = verifyLeg(inputs.leg, [], inputs.heightIn - inputs.tMm / IN);
if (!v) throw new Error('Verify could not read the leg.');
if (v.changes.length) inputs = {...inputs, leg: v.outline, legHoles: v.holes};
if (v.warnings.length) console.warn('Verify:', v.warnings.join(' '));
const layout: Layout = defaultLayout(inputs);
const same = (x: Inputs) => JSON.stringify(migrateInputs(x)) === JSON.stringify(x);
if (!same(inputs)) throw new Error('The store would rewrite these inputs, so the Original/Strengthened switch would not match.');

const now = Date.now();
const base: Omit<Design2, 'id' | 'name'> = {
  created: now, updated: now, step: 'strength', inputs, seatSymmetric: true, legSymmetric: true, seatShape,
  legVerified: [`${drawSig(inputs.leg)}|${(inputs.legHoles ?? []).map(h => drawSig(h)).join(',')}`],
  layout, agentLayout: layout, locks: [], fortifyChat: [], chat: [], cost: 0,
};

const out: Design2[] = [{...base, id: 'loadtest0', name: 'Load test: original'}];
const rows: string[] = [];
for (const lb of WEIGHTS) {
  const weightN = lb * LB;
  const solve = async (d: Design, coarse: boolean): Promise<StrengthResult> => {
    const b = build(d.inputs, d.layout);
    return strength(b, {weightN, stock: stockOf(d.inputs), across: nestParts(b, d.inputs).across, ...(coarse ? {mesh: COARSE_MESH} : {})});
  };
  const askDirect = async (body: FortifyBody) => {
    const r = V2FortifyRequest.parse(JSON.parse(JSON.stringify(body)));
    const a = await askV2Fortify(ask, r);
    // The page takes an addition's point as {x, y} from the server, as here.
    return {...a.answer, cost: costOf(a.usage, a.model)} as unknown as FortifyAnswer;
  };
  const b = build(inputs, layout), res = await solve({inputs, layout}, false);
  const d: Design2 = {...base, id: `loadtest${lb}`, name: `Load test: ${lb} lb`, weightLb: lb};
  const t0 = performance.now();
  const r = await strengthenRun(d, b, res, [], '', {solve, ask: askDirect});
  const s = ((performance.now() - t0) / 1000).toFixed(0);
  if (!same(r.inputs)) throw new Error(`${lb} lb: the store would rewrite the strengthened inputs.`);
  const chat = [{role: 'agent' as const, text: r.reply, cost: r.cost}];
  out.push(r.applied
    ? {...d, inputs: r.inputs, layout: r.layout, strengthened: {before: {inputs, layout}, after: {inputs: r.inputs, layout: r.layout}}, fortifyChat: chat, cost: r.cost}
    : {...d, fortifyChat: chat, cost: r.cost});
  rows.push(`${lb} lb: ${pct(res.worst)} → ${r.applied ? pct(r.after.worst) : 'not applied'} | plan ${r.planIds.join(' + ') || '-'} | chosen ${r.chosen.join(' + ') || '-'} | ${s} s, $${r.cost.toFixed(3)}\n  ${r.reply}`);
  console.log(rows.at(-1));
}
writeFileSync(OUT, JSON.stringify(out) + '\n');
console.log(`Wrote ${out.length} stools to ${OUT.pathname}`);
