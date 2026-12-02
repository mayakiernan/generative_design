/**
 * Can the machine cut each part as drawn?
 *
 *   router  A round bit of radius r cannot cut an inside corner sharper than r, nor any opening narrower than 2r.
 *           What it leaves behind is the morphological closing of the part (grow by r, shrink by r). Joint corners
 *           already carry dogbones, so the closing leaves them alone; every other inside corner just rounds, which
 *           is fine. What is not fine is a whole feature the bit cannot get into: a ray, slot or gap narrower than
 *           the bit. Those show up as pieces of the closing bigger than a corner fillet.
 *   laser   The beam cuts anything, but webs of material thinner than the machine's minimum feature char, warp or
 *           snap. Those are what an opening (shrink, then grow, by half the minimum feature) removes.
 */
import type {Gate} from './gates.js';
import {fabRegion} from './export.js';
import {area, bounds, closing, components, difference, opening} from './region.js';
import type {Design} from './sdk.js';

export interface Offender {part: string; kind: 'too narrow for the bit' | 'web too thin'; area: number; at: [number, number]; detail: string}

export function machinability(d: Design): {offenders: Offender[]; gates: Gate[]} {
  const m = d.machine, offenders: Offender[] = [];
  for (const p of d.parts) {
    const fab = fabRegion(p, d.joints, m);
    if (m.process === 'cnc' && m.bitDiameter) {
      const r = m.bitDiameter / 2, fillet = (1 - Math.PI / 4) * r * r;
      for (const piece of components(difference(closing(fab, r), fab))) {
        const a = area(piece);
        if (a <= 4 * fillet + 0.5) continue; // an inside corner rounded by the bit
        const b = bounds(piece);
        offenders.push({part: p.name, kind: 'too narrow for the bit', area: a, at: [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2], detail: `${a.toFixed(0)} mm² near (${((b.lo[0] + b.hi[0]) / 2).toFixed(0)}, ${((b.lo[1] + b.hi[1]) / 2).toFixed(0)}) is narrower than the ${m.bitDiameter} mm bit`});
      }
    } else {
      const h = m.minFeature / 2;
      for (const piece of components(difference(fab, opening(fab, h)))) {
        const a = area(piece);
        if (a <= 0.5) continue;
        const b = bounds(piece);
        offenders.push({part: p.name, kind: 'web too thin', area: a, at: [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2], detail: `a web thinner than ${m.minFeature} mm near (${((b.lo[0] + b.hi[0]) / 2).toFixed(0)}, ${((b.lo[1] + b.hi[1]) / 2).toFixed(0)})`});
      }
    }
  }
  const parts = [...new Set(offenders.map(o => o.part))];
  const gates: Gate[] = [offenders.length
    ? {stage: 'fabrication', name: 'machinable', passed: false, value: offenders.length, offenders: parts.slice(0, 8), detail: `${offenders.length} feature(s) the ${m.label} cannot cut as drawn: ${offenders.slice(0, 3).map(o => `${o.part}: ${o.detail}`).join('; ')}${offenders.length > 3 ? '…' : ''}. Widen them or drop them`, calibrated: true}
    : {stage: 'fabrication', name: 'machinable', passed: true, detail: m.process === 'cnc' ? `every opening clears the ${m.bitDiameter} mm bit; joint corners have ${m.relief} relief` : `no web thinner than ${m.minFeature} mm`, calibrated: true}];
  return {offenders, gates};
}
