/**
 * Test cuts and calibration: download the coupon sheet for the chosen machine, cut and test it, fill in the
 * template, and load it back. Until then every joint strength is an estimate. The loaded calibration is kept in
 * this browser and goes into the brief, so the checks use the measured thickness, fits and joint strengths.
 */
import {useState} from 'react';
import {Calibration} from '../../../flatpack/calibration';
import type {StoolsClient} from '../client';

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function Calibrate({machine, value, onChange, client}: {machine: 'laser-6.35' | 'cnc-12.7'; value: Calibration | null; onChange: (c: Calibration | null) => void; client: StoolsClient}) {
  const [busy, setBusy] = useState(false), [note, setNote] = useState<string | null>(null);
  const mine = value && value.machine === machine ? value : null;
  async function get(kind: 'svg' | 'dxf' | 'template' | 'notes') {
    setBusy(true); setNote(null);
    try {
      const f = await client.coupons(machine);
      if (kind === 'svg') download(`test-cuts-${machine}.svg`, f.svg, 'image/svg+xml');
      if (kind === 'dxf') download(`test-cuts-${machine}.dxf`, f.dxf, 'application/dxf');
      if (kind === 'template') download(`calibration-${machine}.json`, JSON.stringify(f.template, null, 2), 'application/json');
      if (kind === 'notes') download(`test-cuts-${machine}.md`, `# Test cuts\n\n${f.notes.map(n => `- ${n}`).join('\n')}\n`, 'text/markdown');
    } catch (e) { setNote(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }
  async function load(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    try {
      const c = Calibration.parse(JSON.parse(await f.text()));
      if (c.machine !== machine) { setNote(`that calibration is for ${c.machine}; switch the machine first`); return; }
      onChange(c); setNote(null);
    } catch { setNote('that file is not a filled calibration'); }
  }
  const tested = mine ? mine.tests.filter(t => t.measured !== null).length : 0;
  return (
    <details className="fp-more">
      <summary>Test cuts and calibration</summary>
      <p className="fp-small">{mine ? `Calibrated ${mine.date}: sheet ${mine.tMeasured ?? '?'} mm, ${tested} of ${mine.tests.length} strength tests filled in.` : 'Not calibrated: sheet thickness, fits and joint strengths are estimates. Cut the test sheet, try each piece, fill in the template and load it here.'}</p>
      <div className="fp-row-btns">
        <button type="button" className="fp-btn-quiet" disabled={busy} onClick={() => void get('svg')}>Test cuts SVG</button>
        <button type="button" className="fp-btn-quiet" disabled={busy} onClick={() => void get('dxf')}>DXF</button>
        <button type="button" className="fp-btn-quiet" disabled={busy} onClick={() => void get('notes')}>How to test</button>
        <button type="button" className="fp-btn-quiet" disabled={busy} onClick={() => void get('template')}>Template</button>
        <label className="fp-btn-quiet fp-file">Load filled<input type="file" accept="application/json,.json" hidden onChange={e => { void load(e.target.files); e.target.value = ''; }} /></label>
        {mine && <button type="button" className="fp-btn-quiet" onClick={() => onChange(null)}>Forget</button>}
      </div>
      {note && <p className="fp-note">{note}</p>}
    </details>
  );
}
