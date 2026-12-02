/**
 * Stools: a brief (sheet, machine, load, style and a moodboard), a feasibility check, and the reference stools built
 * for that sheet and machine with their cut sheet. The agent that designs new stools arrives in a later milestone;
 * this page is where its results will land.
 */
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {IN, LBF, parseBrief, type BriefInput} from '../../../flatpack/brief';
import {emptyMoodboard} from '../../../flatpack/moodboard';
import {StudioNav} from '../../ui/Nav';
import {StoolsClient} from '../client';
import {loadMoodboard, saveMoodboard, type Stored} from '../store';
import type {DesignResult, FeasibilitySummary} from '../worker';
import {Moodboard} from './Moodboard';
import {MotifCards} from './MotifCards';
import {Calibrate} from './Calibrate';
import {Calibration} from '../../../flatpack/calibration';
import {AgentRun} from './AgentRun';
import type {Finished} from '../agent';
import {regionThumb} from '../vision';
import {StoolView} from './StoolView';

const SHAPES: {id: string; label: string; feet: string}[] = [
  {id: 'tripodT', label: 'Tripod T', feet: '3 feet'},
  {id: 'trestleTusk', label: 'Trestle', feet: '2 runners'},
  {id: 'eggCrateStool', label: 'Egg-crate', feet: '4 feet'},
  {id: 'pedestalBase', label: 'Pedestal', feet: 'flat base'},
  {id: 'fiveFootAsym', label: 'Five feet', feet: '5 feet, uneven'},
];

const VERDICT: Record<FeasibilitySummary['verdict'], string> = {
  feasible: 'Feasible',
  doubtful: 'Doubtful',
  infeasible: 'Not possible',
};

/** The cut sheet for on-screen preview: fills the parts, and draws the engraving on top of them. */
function previewSvg(svg: string) {
  const engrave = /<g id="engrave">[\s\S]*?<\/g>/.exec(svg)?.[0] ?? '';
  return svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/width="[^"]*mm" height="[^"]*mm"/, 'width="100%"').replace(engrave, '').replace('</svg>', `${engrave}</svg>`);
}

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function StoolsPage() {
  const client = useMemo(() => new StoolsClient(), []);
  const [sheetIn, setSheetIn] = useState<[number, number]>([24, 24]);
  const [machine, setMachine] = useState<'laser-6.35' | 'cnc-12.7'>('laser-6.35');
  const [loadKind, setLoadKind] = useState<'object' | 'seated-adult'>('object');
  const [loadLb, setLoadLb] = useState(15);
  const [vibe, setVibe] = useState('art deco');
  const [mood, setMood] = useState<Stored>({moodboard: emptyMoodboard(), blobs: {}});
  const [feas, setFeas] = useState<FeasibilitySummary | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [shape, setShape] = useState('eggCrateStool');
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [design, setDesign] = useState<DesignResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [look, setLook] = useState<'wood' | 'stress'>('wood');
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef(false);

  useEffect(() => { void loadMoodboard().then(s => { setMood(s); loaded.current = true; }); }, []);
  const changeMood = (s: Stored) => { setMood(s); if (loaded.current) void saveMoodboard(s); };

  // A loaded calibration is a per-browser convenience; the page works the same without storage.
  const [calibration, setCalibrationState] = useState<Calibration | null>(() => {
    try { const v = localStorage.getItem('stools-calibration'); return v ? Calibration.parse(JSON.parse(v)) : null; } catch { return null; }
  });
  const setCalibration = (c: Calibration | null) => {
    setCalibrationState(c);
    try { if (c) localStorage.setItem('stools-calibration', JSON.stringify(c)); else localStorage.removeItem('stools-calibration'); } catch { /* not remembered */ }
  };

  const brief: BriefInput = useMemo(() => ({
    title: vibe ? `${vibe[0].toUpperCase()}${vibe.slice(1)} stool` : 'Stool', vibe,
    sheet: {w: sheetIn[0] * IN, h: sheetIn[1] * IN}, machine,
    load: loadKind === 'seated-adult' ? {kind: 'seated-adult', N: 110 * 9.81, label: 'seated adult (110 kg)'} : {kind: 'object', N: loadLb * LBF, label: `${loadLb} lb`},
    calibration: calibration && calibration.machine === machine ? calibration : null,
  }), [sheetIn, machine, loadKind, loadLb, vibe, calibration]);

  // The brief's words Claude may quote, and the brief a design run gets: with the approved motifs (likes and avoids).
  const words = useMemo(() => ({title: String(brief.title), vibe: String(brief.vibe ?? ''), load: {label: brief.load.label}}), [brief]);
  const runBrief = useMemo(() => parseBrief({...brief, motifs: mood.moodboard.motifs}), [brief, mood.moodboard.motifs]);
  const [shown, setShown] = useState<Finished | null>(null);
  // Region pictures for criteria that cite a region: what the critic compares the renders with.
  const getCrops = useCallback(async () => {
    const out: Record<string, string> = {}, {images, regions} = mood.moodboard;
    for (const r of regions) { const im = images.find(i => i.id === r.imageId); if (im && mood.blobs[r.imageId]) out[r.id] = await regionThumb(mood.blobs[r.imageId], im, r); }
    return out;
  }, [mood]);

  // Any change to the brief makes an earlier check stale.
  useEffect(() => { setFeas(null); }, [brief]);

  const check = useCallback(async () => {
    setError(null); setProgress('Starting…');
    try {
      const f = await client.feasibility(brief, (done, total, name) => setProgress(`Trying reference stools: ${done + 1} of ${total} (${SHAPES.find(s => s.id === name)?.label ?? name})`));
      setFeas(f);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setProgress(null); }
  }, [brief, client]);

  // Rebuild the shown stool when the shape, its params or the sheet and machine change.
  useEffect(() => {
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      client.design(brief, shape, overrides).then(r => { if (live) { setDesign(r); setError(null); } }).catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); }).finally(() => { if (live) setBusy(false); });
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [brief, shape, overrides, client]);

  const pick = (id: string) => { setShape(id); setOverrides({}); };
  const view = design?.view, sheet = design?.sheet, str = design?.strength ?? null, asm = design?.assembly ?? null;
  const errors = view?.issues.filter(i => i.level === 'error') ?? [], warns = view?.issues.filter(i => i.level === 'warn') ?? [];
  const shapeFeas = (id: string) => feas?.shapes.find(s => s.name === id);
  const marked = mood.moodboard.regions.length;

  return (
    <div className="st fp">
      <StudioNav current="forms" />
      <main className="fp-main">
        <header className="fp-head">
          <h1>Stools</h1>
          <p>One sheet of plywood, slots and wedges, no glue. Say what it is for and what it should feel like.</p>
        </header>
        <div className="fp-grid">
          <aside className="fp-brief" aria-label="Brief">
            <h2 className="fp-label">Brief</h2>
            <label className="fp-field"><span>Sheet</span>
              <span className="fp-inline">
                <input type="number" min={6} max={96} step={0.5} value={sheetIn[0]} onChange={e => setSheetIn([Number(e.target.value) || 1, sheetIn[1]])} aria-label="Sheet width in inches" />
                <span>×</span>
                <input type="number" min={6} max={96} step={0.5} value={sheetIn[1]} onChange={e => setSheetIn([sheetIn[0], Number(e.target.value) || 1])} aria-label="Sheet height in inches" />
                <span className="fp-muted">in ({Math.round(sheetIn[0] * IN)} × {Math.round(sheetIn[1] * IN)} mm)</span>
              </span>
            </label>
            <label className="fp-field"><span>Cut on</span>
              <select value={machine} onChange={e => setMachine(e.target.value as typeof machine)}>
                <option value="laser-6.35">Laser cutter, 1/4 in plywood</option>
                <option value="cnc-12.7">CNC router, 1/2 in plywood</option>
              </select>
            </label>
            <Calibrate machine={machine} value={calibration} onChange={setCalibration} client={client} />
            <label className="fp-field"><span>Has to hold</span>
              <span className="fp-inline">
                <select value={loadKind} onChange={e => setLoadKind(e.target.value as typeof loadKind)}>
                  <option value="object">An object</option>
                  <option value="seated-adult">A seated adult</option>
                </select>
                {loadKind === 'object' && <><input type="number" min={1} max={300} value={loadLb} onChange={e => setLoadLb(Number(e.target.value) || 1)} aria-label="Load in pounds" /><span className="fp-muted">lb</span></>}
              </span>
            </label>
            <label className="fp-field"><span>Style in words</span>
              <input type="text" value={vibe} placeholder="e.g. art deco" onChange={e => setVibe(e.target.value)} />
            </label>
            <div className="fp-field"><span>Moodboard {marked ? <em className="fp-muted">· {marked} part{marked === 1 ? '' : 's'} marked</em> : null}</span>
              <Moodboard value={mood} onChange={changeMood} />
              <MotifCards value={mood} onChange={changeMood} brief={words} client={client} />
            </div>
            <button type="button" className="fp-btn fp-btn-big" disabled={!!progress} onClick={() => void check()}>{progress ? 'Checking…' : 'Check the brief'}</button>
            {progress && <p className="fp-muted fp-progress">{progress}</p>}
          </aside>

          <section className="fp-work" aria-label="Stool">
            <AgentRun brief={runBrief} words={words} motifs={mood.moodboard.motifs} synthesis={mood.moodboard.synthesis} criteria={mood.criteria ?? null} moodboard={mood.moodboard} getCrops={getCrops} onShow={setShown} />
            {shown?.result.view && (
              <div className="fp-shown">
                <div className="fp-row-btns"><b>{shown.candidateId.replace('cand-', 'Agent ')}'s design</b><button type="button" className="fp-btn-quiet" onClick={() => setShown(null)}>Back to reference stools</button></div>
                <div className="fp-view"><StoolView parts={shown.result.view.parts} size={shown.result.view.size} /></div>
                <p className="fp-caption">{Math.round(shown.result.view.size.w)} × {Math.round(shown.result.view.size.d)} × {Math.round(shown.result.view.size.h)} mm · {shown.result.view.parts.length} parts · {shown.result.view.joints.length} joints · {shown.result.view.machine}</p>
                {shown.result.files && <div className="fp-sheet-svg" dangerouslySetInnerHTML={{__html: previewSvg(shown.result.files.svg)}} />}
              </div>
            )}
            {feas && (
              <div className={`fp-verdict is-${feas.verdict}`}>
                <div className="fp-verdict-line">
                  <strong>{VERDICT[feas.verdict]}</strong>
                  <span>{feas.verdict === 'feasible' && feas.hMax !== null
                    ? (feas.shapes.some(s => s.ok && s.atCap && s.hMax === feas.hMax)
                      ? `Reference stools reach at least ${Math.round(feas.hMax)} mm here; the sheet is not what limits height`
                      : `Reference stools stand up to ${Math.round(feas.hMax)} mm on this sheet`)
                    : feas.reasons.find(r => !r.passed)?.text ?? ''}</span>
                </div>
                <details className="fp-more">
                  <summary>Why</summary>
                  <ul className="fp-reasons">
                    {feas.reasons.map((r, i) => <li key={i} className={r.passed ? '' : 'is-fail'}><b>{r.passed ? '✓' : '✗'}</b> {r.text} <em>{r.source}{r.severity === 'hard' ? ', hard limit' : ''}</em></li>)}
                  </ul>
                  <table className="fp-table">
                    <thead><tr><th>Reference stool</th><th>Base</th><th>Tallest on this sheet</th><th>Own checks</th></tr></thead>
                    <tbody>{feas.shapes.map(s => (
                      <tr key={s.name}><td>{SHAPES.find(x => x.id === s.name)?.label ?? s.name}</td><td>{s.feet}</td><td>{s.hMax === null ? '—' : `${s.atCap ? 'at least ' : ''}${Math.round(s.hMax)} mm`}</td><td>{s.ok ? 'pass' : s.reasons.find(r => !r.passed)?.text ?? ''}</td></tr>
                    ))}</tbody>
                  </table>
                  <pre className="fp-loads">{feas.loads}</pre>
                </details>
              </div>
            )}

            <div className="fp-shapes" role="tablist" aria-label="Reference stools">
              {SHAPES.map(s => {
                const f = shapeFeas(s.id);
                return (
                  <button key={s.id} type="button" role="tab" aria-selected={shape === s.id} className={shape === s.id ? 'is-on' : ''} onClick={() => pick(s.id)}>
                    <b>{s.label}</b><span>{s.feet}{f ? ` · ${f.hMax === null ? 'does not fit' : `${f.atCap ? '≥' : '≤'} ${Math.round(f.hMax)} mm`}` : ''}</span>
                  </button>
                );
              })}
            </div>

            <div className="fp-stage">
              <div className="fp-view">
                {view && str && (
                  <div className="fp-viewbar" role="group" aria-label="Show">
                    <button type="button" className={look === 'wood' ? 'is-on' : ''} onClick={() => setLook('wood')}>Wood</button>
                    <button type="button" className={look === 'stress' ? 'is-on' : ''} onClick={() => setLook('stress')}>Stress</button>
                  </div>
                )}
                {view ? <StoolView parts={view.parts} size={view.size} util={look === 'stress' ? str?.util : undefined} /> : <div className="fp-view-empty">{busy ? 'Building…' : 'Nothing to show'}</div>}
                {view && look === 'stress' && str && <p className="fp-caption fp-legend"><i style={{background: '#f4f1ea'}} />unloaded <i style={{background: '#c9b6d6'}} />half its strength <i style={{background: '#7d4f86'}} />at its limit <i style={{background: '#6b1d2a'}} />over</p>}
                {view && <p className="fp-caption">{Math.round(view.size.w)} × {Math.round(view.size.d)} × {Math.round(view.size.h)} mm · {view.parts.length} parts · {view.joints.length} joints · {str ? `${str.feet.length} ${str.feet.length === 1 ? 'foot' : 'feet'} · ` : ''}{view.machine}</p>}
              </div>
              <div className="fp-side">
                <div className={'fp-status' + (errors.length ? ' is-fail' : '')}>
                  <h3 className="fp-label">Build</h3>
                  {error ? <p className="fp-fail">{error}</p> : !view ? <p className="fp-muted">…</p> : errors.length ? (
                    <ul>{errors.map((e, i) => <li key={i}>{e.text}</li>)}</ul>
                  ) : <p>Builds cleanly: every overlap is a joint, every part is one piece.</p>}
                  {warns.length > 0 && <details className="fp-more"><summary>{warns.length} note{warns.length === 1 ? '' : 's'}</summary><ul>{warns.map((w, i) => <li key={i}>{w.text}</li>)}</ul></details>}
                </div>

                {str && (
                  <div className={'fp-status' + (str.ok ? '' : ' is-fail')}>
                    <h3 className="fp-label">Strength · {loadKind === 'seated-adult' ? 'seated adult' : `${loadLb} lb`}</h3>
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

                {asm && (
                  <div className={'fp-status' + (asm.ok ? '' : ' is-fail')}>
                    <h3 className="fp-label">Assembly</h3>
                    {asm.gates.filter(g => !g.passed).length > 0 && <ul>{asm.gates.filter(g => !g.passed).map((g, i) => <li key={i} className="fp-fail"><b>{g.name}</b>: {g.detail}</li>)}</ul>}
                    <ol className="fp-steps">{asm.steps.map((t, i) => <li key={i}>{t}</li>)}</ol>
                    <details className="fp-more">
                      <summary>Locked and cuttable</summary>
                      <ul>{asm.gates.map((g, i) => <li key={i} className={g.passed ? '' : 'fp-fail'}><b>{g.passed ? '✓' : '✗'} {g.name}</b>: {g.detail}</li>)}</ul>
                    </details>
                    <div className="fp-row-btns"><button type="button" className="fp-btn-quiet" disabled={!asm.guide} onClick={() => asm.guide && download(`${shape}-assembly.html`, asm.guide, 'text/html')}>Download assembly guide</button></div>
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
                    <button type="button" className="fp-btn-quiet" onClick={() => setOverrides({})}>Reset sizes</button>
                  </details>
                )}

                <div className="fp-sheet">
                  <h3 className="fp-label">Cut sheet</h3>
                  {sheet?.svg ? (
                    <>
                      <div className="fp-sheet-svg" dangerouslySetInnerHTML={{__html: previewSvg(sheet.svg)}} />
                      <p className={sheet.fits ? '' : 'fp-fail'}>{sheet.fits ? `Fits: ${Math.round(sheet.utilization * 100)}% of the usable sheet` : `Does not fit: ${sheet.unplaced.join(', ')} left over`}</p>
                      <div className="fp-row-btns">
                        <button type="button" className="fp-btn" disabled={!sheet.fits} onClick={() => download(`${shape}.svg`, sheet.svg, 'image/svg+xml')}>Download SVG</button>
                        <button type="button" className="fp-btn-quiet" disabled={!sheet.fits} onClick={() => download(`${shape}.dxf`, sheet.dxf, 'application/dxf')}>DXF</button>
                      </div>
                      <details className="fp-more"><summary>Cutting notes</summary><ul>{sheet.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>
                    </>
                  ) : <p className="fp-muted">{errors.length ? 'Fix the checks above to get a cut sheet.' : 'Laying out…'}</p>}
                </div>
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
