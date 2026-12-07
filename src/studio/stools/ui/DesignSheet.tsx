/**
 * One sheet for every stool, a reference stool or one an agent designed: the stool in 3D on the left (wood or
 * stress), and on the right whether it builds, whether it holds its load, how it goes together, its sizes, and its
 * cut sheet with the files to cut it.
 */
import {useEffect, useRef, useState} from 'react';
import type {DesignResult} from '../worker';
import {ModelTestPlan} from './ModelTest';
import {StoolView} from './StoolView';
import {download, previewSvg} from './util';

export function DesignSheet({load, loadKey, initial, name, loadLabel}: {
  /** Build the design with these size overrides. */
  load: (overrides: Record<string, number>) => Promise<DesignResult>;
  /** Changes when it is a different design (sizes go back to its own). */
  loadKey: string;
  initial?: Record<string, number>;
  /** For file names. */
  name: string;
  loadLabel: string;
}) {
  const [overrides, setOverrides] = useState<Record<string, number>>(initial ?? {});
  const [design, setDesign] = useState<DesignResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [look, setLook] = useState<'wood' | 'stress'>('wood');
  const [error, setError] = useState<string | null>(null);
  const loader = useRef(load);
  loader.current = load;
  const key = useRef(loadKey), last = useRef('');

  useEffect(() => {
    let ov = overrides;
    if (key.current !== loadKey) { key.current = loadKey; ov = initial ?? {}; setOverrides(ov); setDesign(null); }
    // Resetting the sizes above runs this again with the same request: build once.
    const req = `${loadKey}|${JSON.stringify(ov)}`;
    if (req === last.current) return;
    last.current = req;
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      loader.current(ov).then(r => { if (live) { setDesign(r); setError(null); } }).catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); }).finally(() => { if (live) setBusy(false); });
    }, 150);
    return () => { live = false; clearTimeout(t); last.current = ''; };
    // `initial` belongs to the design named by loadKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, overrides]);

  const view = design?.view, sheet = design?.sheet, str = design?.strength ?? null, asm = design?.assembly ?? null, full = str?.fullSize ?? null;
  const errors = view?.issues.filter(i => i.level === 'error') ?? [], warns = view?.issues.filter(i => i.level === 'warn') ?? [];

  return (
    <div className="fp-stage">
      <div className="fp-view">
        {view && str && (
          <div className="fp-viewbar" role="group" aria-label="Show">
            <button type="button" className={look === 'wood' ? 'is-on' : ''} onClick={() => setLook('wood')}>Wood</button>
            <button type="button" className={look === 'stress' ? 'is-on' : ''} onClick={() => setLook('stress')}>Stress</button>
          </div>
        )}
        {view ? <StoolView parts={view.parts} size={view.size} util={look === 'stress' ? str?.util : undefined} /> : <div className="fp-view-empty">{busy ? 'Building…' : error ? 'Could not build' : 'Nothing to show'}</div>}
        {view && look === 'stress' && str && <p className="fp-caption fp-legend"><i style={{background: '#f4f1ea'}} />unloaded <i style={{background: '#c9b6d6'}} />half its strength <i style={{background: '#7d4f86'}} />at its limit <i style={{background: '#6b1d2a'}} />over</p>}
        {view && <p className="fp-caption">{Math.round(view.size.w)} × {Math.round(view.size.d)} × {Math.round(view.size.h)} mm · {view.parts.length} parts · {view.joints.length} joints · {str ? `${str.feet.length} ${str.feet.length === 1 ? 'foot' : 'feet'} · ` : ''}{view.machine}{full ? ` · 1:4 of a ${Math.round(full.size.w)} × ${Math.round(full.size.d)} × ${Math.round(full.size.h)} mm stool` : ''}</p>}
      </div>
      <div className="fp-side">
        <div className={'fp-status' + (errors.length || error ? ' is-fail' : '')}>
          <h3 className="fp-label">Build</h3>
          {error ? <p className="fp-fail">{error}</p> : !view ? <p className="fp-muted">…</p> : errors.length ? (
            <ul>{errors.map((e, i) => <li key={i}>{e.text}</li>)}</ul>
          ) : <p>Builds cleanly: every overlap is a joint, every part is one piece.</p>}
          {warns.length > 0 && <details className="fp-more"><summary>{warns.length} note{warns.length === 1 ? '' : 's'}</summary><ul>{warns.map((w, i) => <li key={i}>{w.text}</li>)}</ul></details>}
        </div>

        {str && (
          <div className={'fp-status' + (str.ok ? '' : ' is-fail')}>
            <h3 className="fp-label">Strength{full ? ' at full size' : ''} · {loadLabel}</h3>
            {str.ok
              ? <p><b>Holds its loads</b>{str.estimated ? ' (estimated: joint strengths are not calibrated yet)' : ''}.</p>
              : <p><b>Does not hold:</b> {str.failing.length} problem{str.failing.length === 1 ? '' : 's'}{str.estimated ? '; joint numbers are estimates' : ''}.</p>}
            {!str.ok && <ul>{str.failing.slice(0, 5).map((g, i) => <li key={i}><b>{g.name}</b>: {g.detail}</li>)}</ul>}
            {str.guess.length > 0 && (
              <details className="fp-more fp-guess">
                <summary>{str.guess.length} more fail{str.guess.length === 1 ? 's' : ''} only if joints are stiffer than estimated</summary>
                <ul>{str.guess.map((g, i) => <li key={i}><b>{g.name}</b>: {g.detail}</li>)}</ul>
              </details>
            )}
            <details className="fp-more">
              <summary>Every check</summary>
              <table className="fp-table">
                <thead><tr><th>Check</th><th>Margin</th><th></th></tr></thead>
                <tbody>{str.gates.map((g, i) => (
                  <tr key={i} className={g.passed ? '' : g.level === 'warn' ? 'is-warn' : 'is-fail'} title={g.detail}>
                    <td>{g.name}{g.calibrated ? '' : ' *'}</td><td>{g.margin === null ? '' : `${g.margin.toFixed(2)}×`}</td><td>{g.passed ? 'pass' : g.guess ? 'if stiffer' : g.level === 'warn' ? 'note' : 'fail'}</td>
                  </tr>
                ))}</tbody>
              </table>
              <p className="fp-muted fp-small">* rests on joint strengths not yet calibrated with test cuts. “If stiffer”: fails only when that joint type is assumed 3× stiffer than estimated while its strength stays at the estimate; a stiffer joint is usually stronger too.</p>
            </details>
            <details className="fp-more">
              <summary>Loads and feet</summary>
              <ul>{str.cases.map((c, i) => <li key={i}><b>{c.id}</b>: {c.detail}</li>)}</ul>
              <p className="fp-small">Stands on {str.feet.length} {str.feet.length === 1 ? 'foot' : 'feet'}: {str.feet.map(f => f.kind).join(', ')}.</p>
              {str.notes.length > 0 && <ul>{str.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            </details>
          </div>
        )}

        {full?.test && <ModelTestPlan test={full.test} holds={!!str?.ok} />}

        {asm && (
          <div className={'fp-status' + (asm.ok ? '' : ' is-fail')}>
            <h3 className="fp-label">Assembly</h3>
            {asm.gates.filter(g => !g.passed).length > 0 && <ul>{asm.gates.filter(g => !g.passed).map((g, i) => <li key={i} className="fp-fail"><b>{g.name}</b>: {g.detail}</li>)}</ul>}
            <ol className="fp-steps">{asm.steps.map((t, i) => <li key={i}>{t}</li>)}</ol>
            <details className="fp-more">
              <summary>Locked and cuttable</summary>
              <ul>{asm.gates.map((g, i) => <li key={i} className={g.passed ? '' : 'fp-fail'}><b>{g.passed ? '✓' : '✗'} {g.name}</b>: {g.detail}</li>)}</ul>
            </details>
            <div className="fp-row-btns"><button type="button" className="fp-btn-quiet" disabled={!asm.guide} onClick={() => asm.guide && download(`${name}-assembly.html`, asm.guide, 'text/html')}>Download assembly guide</button></div>
          </div>
        )}

        {view && view.params.length > 0 && (
          <details className="fp-more fp-params">
            <summary>Sizes</summary>
            {view.params.map(p => (
              <label key={p.name} className="fp-slider">
                <span>{p.name}</span>
                <input type="range" min={p.min} max={p.max} step={1} value={overrides[p.name] ?? p.value} onChange={e => setOverrides({...overrides, [p.name]: Number(e.target.value)})} />
                <output>{Math.round(overrides[p.name] ?? p.value)}</output>
              </label>
            ))}
            <button type="button" className="fp-btn-quiet" onClick={() => setOverrides(initial ?? {})}>Reset sizes</button>
          </details>
        )}

        <div className="fp-sheet">
          <h3 className="fp-label">Cut sheet</h3>
          {sheet?.svg ? (
            <>
              <div className="fp-sheet-svg" dangerouslySetInnerHTML={{__html: previewSvg(sheet.svg, sheet.outline, sheet.keepOut)}} />
              <p className={sheet.fits ? '' : 'fp-fail'}>{sheet.fits ? `Fits: ${Math.round(sheet.utilization * 100)}% of the usable sheet` : `Does not fit: ${sheet.unplaced.join(', ')} left over`}</p>
              <div className="fp-row-btns">
                <button type="button" className="fp-btn" disabled={!sheet.fits} onClick={() => download(`${name}.svg`, sheet.svg, 'image/svg+xml')}>Download SVG</button>
                <button type="button" className="fp-btn-quiet" disabled={!sheet.fits} onClick={() => download(`${name}.dxf`, sheet.dxf, 'application/dxf')}>DXF</button>
              </div>
              <details className="fp-more"><summary>Cutting notes</summary><ul>{sheet.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>
            </>
          ) : <p className="fp-muted">{errors.length || error ? 'Fix the checks above to get a cut sheet.' : 'Laying out…'}</p>}
        </div>
      </div>
    </div>
  );
}
