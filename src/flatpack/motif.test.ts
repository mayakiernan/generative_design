import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {ARCHETYPES} from './archetypes.js';
import {GOLDEN, parseBrief} from './brief.js';
import {CriteriaProposal, criteriaFromProposal, criteriaIssues, freezeCriteria, frozenIntact, isVerbatim} from './criteria.js';
import {Moodboard} from './moodboard.js';
import {buildMotif, cleanParams, HELPERS, HELPER_IDS, motifFromProposal, motifIssues, MotifProposal, type Motif} from './motif.js';
import {area, bounds, initKernel} from './region.js';
import type {Kit} from './sdk.js';
import {validate} from './validate.js';

before(async () => { await initKernel(); });

const BOARD = Moodboard.parse({
  images: [{id: 'zig', name: 'ziggurat', w: 800, h: 600}, {id: 'fan', name: 'fan', w: 800, h: 600}, {id: 'legs', name: 'box stool', w: 800, h: 600}],
  regions: [
    {id: 'r1', imageId: 'zig', shape: {kind: 'rect', x: 120, y: 60, w: 560, h: 500}, note: 'the stepped set-backs', aspect: 'silhouette', polarity: 'like'},
    {id: 'r2', imageId: 'fan', shape: {kind: 'rect', x: 90, y: 70, w: 620, h: 460}, note: 'the fan of rays', aspect: 'cutout', polarity: 'like'},
    {id: 'r3', imageId: 'legs', shape: {kind: 'rect', x: 170, y: 140, w: 460, h: 390}, note: 'plain square legs', aspect: 'proportion', polarity: 'avoid'},
  ],
});
const region = (id: string) => BOARD.regions.find(r => r.id === id)!;
const proposal = (o: Partial<MotifProposal> & Pick<MotifProposal, 'helper'>): MotifProposal => ({description: 'x', use: 'y', geometry: 'other', appliesTo: 'support', params: [], stations: [], ...o});

test('every helper builds a non-empty shape inside (or, for cutouts, near) its box with default numbers', () => {
  const box = {x0: -100, y0: 0, x1: 100, y1: 300};
  for (const h of HELPER_IDS) {
    if (h === 'traced') continue;
    const {motif} = motifFromProposal(proposal({helper: h, stations: [{halfWidth: 0.4, height: 0}, {halfWidth: 0.2, height: 0.5}, {halfWidth: 0.45, height: 1}]}), region('r1'));
    const r = buildMotif(motif, box), b = bounds(r), kind = HELPERS[h].kind;
    assert.ok(area(r) > 1, `${h} is empty`);
    const pad = kind === 'outline' ? 1e-6 : 60 + 1e-6;
    assert.ok(b.lo[0] >= box.x0 - pad && b.hi[0] <= box.x1 + pad && b.lo[1] >= box.y0 - pad && b.hi[1] <= box.y1 + pad, `${h} leaves its box: ${JSON.stringify(b)}`);
  }
});

test('the catalog clamps numbers, drops unknown names and fills defaults, and says so', () => {
  const {params, notes} = cleanParams('sunburst', {rays: 400, fill: -2, wobble: 3});
  assert.equal(params.rays, HELPERS.sunburst.params.rays.max);
  assert.equal(params.fill, HELPERS.sunburst.params.fill.min);
  assert.equal(params.taper, HELPERS.sunburst.params.taper.init);
  assert.ok(!('wobble' in params));
  assert.ok(notes.some(n => n.includes('wobble')) && notes.some(n => n.startsWith('rays')));
  assert.equal(cleanParams('stepped', {tiers: 3.6}).params.tiers, 4, 'whole numbers are rounded');
  const traced = motifFromProposal(proposal({helper: 'traced'}), region('r1'));
  assert.equal(traced.motif.helper, 'proportion', 'no traced outline yet: falls back');
});

test('motifs must point at regions on the moodboard, with the polarity of their region', () => {
  const ok = motifFromProposal(proposal({helper: 'stepped'}), region('r1')).motif;
  assert.deepEqual(motifIssues([ok], BOARD), []);
  const ghost: Motif = {...ok, id: 'm-r9', regionId: 'r9'};
  assert.match(motifIssues([ghost], BOARD).join(), /r9.*not on the moodboard/);
  assert.match(motifIssues([{...ok, polarity: 'avoid'}], BOARD).join(), /marked avoid/);
  assert.match(motifIssues([ok, ok], BOARD).join(), /twice/);
});

test('a motif from the moodboard builds valid ornament on a reference stool, and an avoid motif cannot be placed', () => {
  const stepped = motifFromProposal(proposal({helper: 'stepped', params: [{name: 'tiers', value: 3}, {name: 'topRatio', value: 0.55}]}), region('r1')).motif;
  const arches = motifFromProposal(proposal({helper: 'arches', params: [{name: 'count', value: 1}, {name: 'heightRatio', value: 0.6}, {name: 'widthRatio', value: 0.7}]}), region('r2')).motif;
  const fan = motifFromProposal(proposal({helper: 'sunburst', params: [{name: 'rays', value: 7}, {name: 'span', value: 0.5}, {name: 'innerRatio', value: 0.3}, {name: 'fill', value: 0.4}]}), region('r2')).motif;
  const avoid = motifFromProposal(proposal({helper: 'proportion'}), region('r3')).motif;
  const brief = parseBrief({...GOLDEN.artDecoLaser, motifs: [stepped, {...arches, id: 'm-arch'}, {...fan, id: 'm-fan'}, avoid]});
  const build = (fp: Kit) => {
    const {t} = fp, H = 300, D = 270;
    const upright = fp.motif('m-r1').place([-D / 2, 0, D / 2, H]);
    const feet = fp.motif('m-arch').place([-D / 2 + 30, 0, D / 2 - 30, H * 0.3]);
    // Fans either side of the crossing line (a cut across it would split the cross-lap).
    const rays = fp.shape.union(fp.motif('m-fan').place([25, H * 0.36, 95, H * 0.58]), fp.motif('m-fan').place([-95, H * 0.36, -25, H * 0.58]));
    const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: upright, role: 'support', grain: 1});
    const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: upright, role: 'support', grain: 1});
    for (const p of [a, b]) { fp.cutOut(p, feet); fp.cutOut(p, rays); }
    const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: fp.shape.roundedBox(290, 290, 50), role: 'seat'});
    fp.crossLap(a, b);
    fp.tab(a, seat, {tabs: 2});
    fp.tab(b, seat, {tabs: 2});
    assert.throws(() => fp.motif('m-r3').place([0, 0, 100, 100]), /avoid/);
    assert.throws(() => fp.motif('nope'), /no motif "nope"/);
  };
  const r = validate(build, brief, {quick: true}).report;
  const geo = r.gates.filter(g => g.stage === 'build' || g.stage === 'geometry');
  assert.ok(geo.length && geo.every(g => g.passed || g.level === 'warn'), geo.filter(g => !g.passed).map(g => g.detail).join('\n'));
});

test('arch cutouts open through the bottom edge rather than leaving a sliver', () => {
  const arches = motifFromProposal(proposal({helper: 'arches', params: [{name: 'count', value: 2}]}), region('r2')).motif;
  const cut = buildMotif(arches, {x0: -100, y0: 0, x1: 100, y1: 100});
  assert.ok(bounds(cut).lo[1] < -10, 'the cut reaches below the box, so the opening is open');
  const r = validate((fp: Kit) => {
    const a = fp.plate('a', {plane: 'xz', at: 0, outline: fp.shape.rect(-120, 0, 120, 200), role: 'support'});
    fp.cutOut(a, fp.shape.difference(cut, fp.shape.rect(-200, 200, 200, 400)));
  }, GOLDEN.artDecoLaser, {quick: true}).report;
  assert.ok(!r.gates.some(g => !g.passed && /split|web/.test(g.detail ?? '')), r.gates.filter(g => !g.passed).map(g => g.detail).join('\n'));
});

test('criteria keep only real sources: verbatim brief words or regions on the board; avoids stay avoids', async () => {
  const brief = {title: 'Art deco plant stool', vibe: 'art deco, stepped and sunrise', load: {label: '15 lb'}};
  assert.ok(isVerbatim('Art  Deco', brief.vibe) && !isVerbatim('sunrises', brief.vibe));
  const p = CriteriaProposal.parse({criteria: [
    {text: 'steps in', polarity: 'want', weight: 'must', sourceKind: 'region', quote: '', regionId: 'r1', views: ['front']},
    {text: 'deco', polarity: 'want', weight: 'must', sourceKind: 'text', quote: 'art deco', regionId: '', views: []},
    {text: 'made-up', polarity: 'want', weight: 'should', sourceKind: 'text', quote: 'bauhaus', regionId: '', views: []},
    {text: 'ghost region', polarity: 'want', weight: 'should', sourceKind: 'region', quote: '', regionId: 'r9', views: []},
    {text: 'square legs', polarity: 'want', weight: 'must', sourceKind: 'region', quote: '', regionId: 'r3', views: []},
  ]});
  const {criteria, rejected, notes} = criteriaFromProposal(p, brief, BOARD);
  assert.equal(rejected.length, 2);
  assert.ok(criteria.find(c => c.text === 'square legs')!.polarity === 'avoid', 'an avoid region gives an avoid criterion');
  assert.ok(criteria.some(c => c.source.kind === 'region' && c.source.regionId === 'r2'), 'an uncited region gets a criterion');
  assert.ok(notes.some(n => n.includes('r2')));
  assert.deepEqual(criteria.map(c => c.id), criteria.map((_, i) => `c${i + 1}`));
  const frozen = await freezeCriteria(criteria, brief, BOARD);
  assert.ok(await frozenIntact(frozen));
  assert.ok(!(await frozenIntact({...frozen, criteria: [{...frozen.criteria[0], text: 'edited later'}, ...frozen.criteria.slice(1)]})), 'an edit after freezing is caught');
  await assert.rejects(freezeCriteria([{...criteria[0], source: {kind: 'region', imageId: 'zig', regionId: 'r9'}}], brief, BOARD), /not on the moodboard/);
  assert.match(criteriaIssues([{...criteria[0], source: {kind: 'text', quote: 'not here'}}], brief, BOARD).join(), /not in the brief/);
});

test('the reference stools still validate with motifs on the brief (they never call fp.motif)', () => {
  const brief = parseBrief({...GOLDEN.artDecoLaser, motifs: []});
  assert.equal(validate(ARCHETYPES.pedestalBase.build, brief, {quick: true, overrides: {base: 240}}).report.firstFailing === 'build', false);
});
