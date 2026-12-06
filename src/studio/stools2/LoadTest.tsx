/**
 * The load-test stools (scripts/flatpack/stools2-load-test.ts): one button for all four as 1:4 models, nested on one
 * sheet of 1/4 in plywood measured at 5.2 mm. Cut from the stools as the experiment saved them, whatever has been
 * done to their copies in the list since.
 */
import {useState} from 'react';
import {modelSheets} from '../../stools2/modelSheet';
import {download} from './DesignStep';
import EXAMPLES from './examples.json';
import type {Design2} from './store';

const TITLES: Record<string, string> = {loadtest0: 'Original', loadtest150: '150 lb', loadtest240: '240 lb', loadtest350: '350 lb'};
const T_MM = 5.2, SHEET: [number, number] = [24, 12];

export function LoadTestDownload({designs}: {designs: Design2[]}) {
  const [notes, setNotes] = useState<string[] | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  if (!designs.some(d => d.id in TITLES)) return null;
  const get = (ext: 'svg' | 'dxf') => {
    try {
      const stools = (EXAMPLES as unknown as Design2[]).filter(d => d.id in TITLES && d.layout).map(d => ({title: TITLES[d.id], inputs: d.inputs, layout: d.layout!}));
      const r = modelSheets(stools, {k: 0.25, tMm: T_MM, sheetIn: SHEET});
      if (r.unplaced.length) { setFail(`${r.unplaced.join(', ')} did not fit on the ${SHEET[0]} × ${SHEET[1]} in sheet.`); return; }
      r.sheets.forEach((s, i) => download(`load-test-1to4-${T_MM}mm${r.sheets.length > 1 ? `-sheet${i + 1}` : ''}.${ext}`, ext === 'svg' ? s.svg : s.dxf, ext === 'svg' ? 'image/svg+xml' : 'application/dxf'));
      setNotes(r.notes); setFail(null);
    } catch (e) { setFail(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <section className="d2-card d2-loadtest">
      <h3>Load test at 1:4</h3>
      <p className="d2-muted d2-small">All four load-test stools (original, 150, 240 and 350 lb) as 1:4 models on one {SHEET[0]} × {SHEET[1]} in sheet of 1/4 in plywood, {T_MM} mm thick. Slots are {T_MM} mm wide; every part is engraved with its stool.</p>
      <div className="d2-file-btns">
        <button type="button" className="d2-btn d2-btn-go" onClick={() => get('svg')}>Download SVG</button>
        <button type="button" className="d2-btn" onClick={() => get('dxf')}>Download DXF</button>
      </div>
      {fail && <p className="d2-warn" role="alert">{fail}</p>}
      {notes && notes.length > 0 && <div className="d2-model-errs">
        <p className="d2-muted d2-small">At 1:4 these rules do not quite hold. Check these spots when you cut:</p>
        <ul>{notes.map((n, i) => <li key={i} className="d2-muted d2-small">{n}</li>)}</ul>
      </div>}
    </section>
  );
}
