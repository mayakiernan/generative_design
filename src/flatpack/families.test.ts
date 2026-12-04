import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GOLDEN, parseBrief} from './brief.js';
import {briefText, canonicalJSON, Criterion, criteriaIssues, familyChecklist, isVerbatim, type BriefWords} from './criteria.js';
import {FAMILIES, FAMILY_IDS, familyCriteria} from './families.js';
import {emptyMoodboard, type Moodboard} from './moodboard.js';
import {firstMessage} from './tools.js';

const words = (family: BriefWords['family']): BriefWords => ({title: 'Stool', vibe: 'skyscraper setbacks', load: {label: '15 lb'}, family});
const board: Moodboard = {...emptyMoodboard(), images: [{id: 'im1', name: 'empire.jpg', w: 800, h: 1200}], regions: [{id: 'r1', imageId: 'im1', shape: {kind: 'rect', x: 0, y: 0, w: 800, h: 1200}, note: '', aspect: 'silhouette', polarity: 'like', trace: false}]};

test('every family criterion quotes the brief verbatim once that family is set, and only then', () => {
  for (const id of FAMILY_IDS) {
    const cs = familyCriteria(FAMILIES[id]);
    assert.ok(cs.some(c => c.weight === 'must' && c.polarity === 'want'), `${id} has a must`);
    assert.deepEqual(criteriaIssues(cs, words(id), null), [], id);
    for (const c of cs) assert.ok(c.source.kind === 'text' && !isVerbatim(c.source.quote, briefText(words(null))), `${id}: ${c.text} is not quotable without the family`);
  }
});

test('a family checklist leads with the family and caps theme criteria at should', async () => {
  const theme = [
    Criterion.parse({id: 'c1', text: 'The top steps back in tiers like a skyscraper', polarity: 'want', weight: 'must', source: {kind: 'region', imageId: 'im1', regionId: 'r1'}}),
    Criterion.parse({id: 'c2', text: 'Reads as skyscraper setbacks', polarity: 'want', weight: 'must', source: {kind: 'text', quote: 'skyscraper setbacks'}}),
    // Repeats a family line: left out, the family's own copy stays.
    Criterion.parse({id: 'c3', text: 'Organic top', polarity: 'want', weight: 'must', source: {kind: 'text', quote: FAMILIES.irregular.traits[0].text}}),
    // Quotes another family: no longer checks out, left out rather than blocking the run.
    Criterion.parse({id: 'c4', text: 'Shaped legs', polarity: 'want', weight: 'must', source: {kind: 'text', quote: FAMILIES.legs.traits[0].text}}),
    // Cites a region no longer on the board.
    Criterion.parse({id: 'c5', text: 'Arches', polarity: 'want', weight: 'should', source: {kind: 'region', imageId: 'im1', regionId: 'gone'}}),
  ];
  const frozen = (await familyChecklist(words('irregular'), board, theme))!;
  const fam = familyCriteria(FAMILIES.irregular);
  assert.deepEqual(frozen.criteria.slice(0, fam.length).map(c => c.id), fam.map(c => c.id));
  const rest = frozen.criteria.slice(fam.length);
  assert.deepEqual(rest.map(c => [c.id, c.weight, c.text]), [['t1', 'should', theme[0].text], ['t2', 'should', theme[1].text]]);
  assert.equal(await familyChecklist(words(null), board, theme), null);
  // With no theme checklist the family's stands alone.
  assert.equal((await familyChecklist(words('float'), emptyMoodboard(), null))!.criteria.length, familyCriteria(FAMILIES.float).length);
});

test('a brief without a family hashes as before, and a family changes it', () => {
  const plain = parseBrief({...GOLDEN.artDecoLaser});
  assert.equal(canonicalJSON(plain).includes('family'), false);
  const fam = parseBrief({...GOLDEN.artDecoLaser, family: 'balance'});
  assert.notEqual(canonicalJSON(fam), canonicalJSON(plain));
  assert.throws(() => parseBrief({...GOLDEN.artDecoLaser, family: 'baroque' as never}));
});

test('the agent reads the family first and the moodboard as theme', () => {
  const msg = firstMessage({brief: parseBrief({...GOLDEN.artDecoLaser, family: 'geometry'}), source: ''});
  assert.ok(msg.indexOf('Style family: Geometry') > 0 && msg.indexOf('Style family: Geometry') < msg.indexOf('No theme pictures'));
  assert.ok(!firstMessage({brief: GOLDEN.artDecoLaser, source: ''}).includes('Style family'));
});

test('on the page, theme words never outrank the family', async () => {
  const {DEFAULT_INPUTS, briefInput, wordsOf} = await import('../studio/stools/designs.js');
  const inputs = {...DEFAULT_INPUTS, vibe: 'skyscraper setbacks', styleMode: 'family' as const, family: 'irregular' as const};
  const w = wordsOf(inputs), b = parseBrief(briefInput(inputs, null));
  assert.equal(w.title, 'Irregular stool');
  assert.equal(b.title, 'Irregular stool');
  assert.equal(b.family, 'irregular');
  const msg = firstMessage({brief: b, source: ''});
  assert.ok(msg.indexOf('Style family: Irregular') < msg.indexOf('Theme words: skyscraper setbacks'));
  assert.ok(!msg.includes('Style: skyscraper'));
  // The same inputs with the family switched off are an ordinary brief; an unknown family is ignored, not a crash.
  assert.equal(parseBrief(briefInput({...inputs, styleMode: 'board'}, null)).family, undefined);
  assert.equal(wordsOf({...inputs, styleMode: 'board'}).title, 'Skyscraper setbacks stool');
  assert.equal(parseBrief(briefInput({...inputs, family: 'baroque' as never}, null)).family, undefined);
});

test('priority pictures: a must each, quotable only when picked, and only from the brief\'s family', async () => {
  const {FAMILY_REFS, cleanRefs, MAX_REFS} = await import('./familyRefs.js');
  // Every family has pictures, each with a picture file the page can show.
  const {existsSync} = await import('node:fs');
  for (const id of FAMILY_IDS) assert.ok(FAMILY_REFS.some(r => r.family === id), id);
  for (const r of FAMILY_REFS) assert.ok(existsSync(new URL(`../studio/stools/families/${r.id}.jpg`, import.meta.url)), `${r.id}.jpg`);
  const picks = ['irregular-03', 'irregular-07'];
  const cs = familyCriteria(FAMILIES.irregular, picks);
  assert.deepEqual(cs.filter(c => c.id.startsWith('p')).map(c => [c.id, c.weight]), [['p1', 'must'], ['p2', 'must']]);
  const w = {...words('irregular'), familyRefs: picks};
  assert.deepEqual(criteriaIssues(cs, w, null), []);
  assert.ok(criteriaIssues(cs, words('irregular'), null).length > 0, 'unpicked pictures are not quotable');
  assert.deepEqual(cleanRefs('irregular', ['legs-01', 'irregular-03', 'irregular-03', 'nope']), ['irregular-03']);
  assert.equal(cleanRefs('legs', FAMILY_REFS.filter(r => r.family === 'legs').map(r => r.id)).length, MAX_REFS);
  assert.throws(() => parseBrief({...GOLDEN.artDecoLaser, family: 'irregular', familyRefs: ['legs-01']}));
  assert.throws(() => parseBrief({...GOLDEN.artDecoLaser, familyRefs: ['irregular-03']}));
  const b = parseBrief({...GOLDEN.artDecoLaser, family: 'irregular', familyRefs: picks});
  assert.ok(firstMessage({brief: b, source: ''}).includes(FAMILY_REFS.find(r => r.id === 'irregular-07')!.text));
  const frozen = (await familyChecklist(w, emptyMoodboard(), null))!;
  assert.deepEqual(frozen.criteria.map(c => c.id), ['f1', 'f2', 'f3', 'p1', 'p2', 'f4', 'f5']);
});
