/**
 * Several stools' scale models nested together on one laser sheet, to cut a set at once. Each stool is scaled as the
 * Design step's 1:4 model is (scaleModel: outlines shrink, slots stay as wide as the stock given), then every part
 * of every stool goes into one nest, engraved with its stool's name so the set can be sorted after cutting.
 */
import {build, errors, rectangularSheet, scaleModel, type Build, type Inputs, type Layout, type Part} from './engine.js';
import {sheetDXF, sheetSVG} from '../slots/svg.js';
import {cutFiles, LASER_STROKE_MM, type Sheet} from './fab.js';

export interface ModelStool {title: string; inputs: Inputs; layout: Layout}
export interface ModelSheets {
  /** One cut sheet per sheet used (one, unless the parts outgrow the sheet). */
  sheets: Sheet[];
  /** Parts that did not fit. */
  unplaced: string[];
  /** Rules a model does not quite meet at this size, and joints changed for it, per stool. */
  notes: string[];
}

/** k: scale (0.25 for 1:4); tMm: the stock's measured thickness; sheetIn: the sheet, inches [w, h]. */
export function modelSheets(stools: ModelStool[], o: {k: number; tMm: number; sheetIn: [number, number]}): ModelSheets {
  const parts: Part[] = [], owner: string[] = [], notes: string[] = [];
  let first: {b: Build; inp: Inputs} | null = null;
  for (const s of stools) {
    const m = scaleModel(s.inputs, s.layout, o.k, o.tMm);
    const inp: Inputs = {...m.inp, sheets: [rectangularSheet(o.sheetIn[0], o.sheetIn[1])], extraSheets: undefined};
    const checks = {k: o.k, fullSizePassed: errors(build(s.inputs, s.layout)).length === 0};
    let b = build(inp, m.lay, checks);
    if (errors(b).length && m.lay.tusk) {
      const flush = build(inp, {...m.lay, tusk: false}, checks);
      if (errors(flush).length < errors(b).length) { b = flush; notes.push(`${s.title}: the stretcher is too short for key slots at this size, so it uses flush tenons.`); }
    }
    for (const i of b.issues) if (i.level === 'error') notes.push(`${s.title}: ${i.text}`);
    first ??= {b, inp};
    for (const p of b.parts) { parts.push({...p, id: parts.length}); owner.push(s.title); }
  }
  if (!first) return {sheets: [], unplaced: [], notes};
  const cut = cutFiles({...first.b, parts}, first.inp, stools.map(s => s.title).join(', '), `1:${Math.round(1 / o.k)}`);
  // Engrave each part with its stool, sized to the room the part number had, and write the files again with them.
  const sheets = cut.sheets.map(sh => {
    const labels = sh.labels.map((l, i) => {
      const id = sh.placements[i].id, text = `${owner[id]} ${parts[id].name}`;
      return {...l, text, size: Math.max(1.5, Math.min(l.size, (4 * l.size) / (0.6 * text.length)))};
    });
    const comment = (/<!-- (.*) Red = cut, blue = engrave\. -->/.exec(sh.svg)?.[1] ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    return {...sh, labels, svg: sheetSVG(sh.loops, labels, sh.w, sh.h, comment, LASER_STROKE_MM), dxf: sheetDXF(sh.loops, labels, sh.w, sh.h)};
  });
  return {sheets, unplaced: cut.unplaced, notes};
}
