/**
 * One stool, in three steps: constraints (the sheet, the machine, the load), the moodboard (the style, in words and
 * pictures), and generate (agents design it; the finished designs collect below). The step bar reaches every step
 * at any time, so anything can be changed after designs exist; those designs keep the brief they were made for and
 * say so when it has changed since.
 */
import {useCallback, useEffect, useMemo, useState} from 'react';
import {IN, LBF} from '../../../flatpack/brief';
import {WOODS, type WoodId} from '../../../flatpack/machine';
import {MODEL_SCALE} from '../../../flatpack/scale';
import {Calibration} from '../../../flatpack/calibration';
import {criteriaIssues} from '../../../flatpack/criteria';
import {MODEL_SHEET_IN, STEPS, briefInput, constraintsLine, loadImages, nameOf, runBrief, setImages, updateDesign, useDesign, wordsOf, type Inputs, type Step, type StoolDesign} from '../designs';
import {useRun} from '../runs';
import type {Stored} from '../store';
import {regionThumb} from '../vision';
import {Calibrate} from './Calibrate';
import {Feasibility} from './Feasibility';
import {Moodboard} from './Moodboard';
import {ModelWeights} from './ModelTest';
import {MotifCards} from './MotifCards';
import {AgentRun} from './AgentRun';
import {Results} from './Results';
import {SheetPhotos} from './SheetPhotos';
import {go, judge, stepHash} from './nav';

/** A measured sheet's outline, small, as it will be cut from (y up). */
function ShapeThumb({outline, w, h}: {outline: [number, number][]; w: number; h: number}) {
  const pad = Math.max(w, h) * 0.04;
  return (
    <svg className="fp-shape-thumb" viewBox={`${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}`} aria-hidden="true">
      <path d={`M${outline.map(([x, y]) => `${x.toFixed(2)} ${(h - y).toFixed(2)}`).join('L')}Z`} />
    </svg>
  );
}

/** A loaded calibration describes your machine, not one stool: it is kept for this browser and used by every stool. */
function useCalibration(): [Calibration | null, (c: Calibration | null) => void] {
  const [c, setC] = useState<Calibration | null>(() => {
    try { const v = localStorage.getItem('stools-calibration'); return v ? Calibration.parse(JSON.parse(v)) : null; } catch { return null; }
  });
  const set = (next: Calibration | null) => {
    setC(next);
    try { if (next) localStorage.setItem('stools-calibration', JSON.stringify(next)); else localStorage.removeItem('stools-calibration'); } catch { /* not remembered */ }
  };
  return [c, set];
}

export function Editor({id, step, result}: {id: string; step: Step | null; result: string | null}) {
  const d = useDesign(id);
  if (d === null) return <p className="fp-muted">Loading…</p>;
  if (d === undefined) return <div className="fp-head"><h1>Not found</h1><p>This stool is not saved in this browser. <a href="#/">See all stools</a></p></div>;
  return <EditorFor d={d} step={step ?? d.step} result={result} />;
}

function EditorFor({d, step, result}: {d: StoolDesign; step: Step; result: string | null}) {
  const id = d.id;
  const [calibration, setCalibration] = useCalibration();
  const [blobs, setBlobs] = useState<Record<string, Blob> | null>(null);
  const [run] = useRun(id);

  // Where you are in a stool is remembered (opening it again lands there), without moving it up the home page.
  useEffect(() => { updateDesign(id, x => (x.step === step ? x : {...x, step}), false); }, [id, step]);
  useEffect(() => { let live = true; void loadImages(id).then(b => { if (live) setBlobs(b); }); return () => { live = false; }; }, [id]);

  const setInputs = (patch: Partial<Inputs>) => updateDesign(id, x => ({...x, inputs: {...x.inputs, ...patch}}));
  const mood: Stored = useMemo(() => ({moodboard: d.moodboard, blobs: blobs ?? {}, criteria: d.criteria}), [d.moodboard, d.criteria, blobs]);
  const changeMood = (s: Stored) => {
    updateDesign(id, x => ({...x, moodboard: s.moodboard, criteria: s.criteria ?? null}));
    if (s.blobs !== mood.blobs) { setBlobs(s.blobs); void setImages(id, s.blobs); }
  };

  const brief = useMemo(() => briefInput(d.inputs, calibration), [d.inputs, calibration]);
  const words = useMemo(() => wordsOf(d.inputs), [d.inputs]);
  const current = useMemo(() => runBrief(d, calibration), [d, calibration]);
  const model = d.inputs.scale === MODEL_SCALE;
  const loadLabel = `${d.inputs.loadKind === 'seated-adult' ? 'seated adult' : `${d.inputs.loadLb} lb`}${model ? ' at full size' : ''}`;
  // A test model stands for a stool four times larger, cut from a sheet four times larger.
  const fullSheet = d.inputs.sheetIn.map(x => Math.round(x * MODEL_SCALE * 10) / 10) as [number, number];
  const fullSheetFits = Math.min(...fullSheet) <= 48 && Math.max(...fullSheet) <= 96;
  // Region pictures for criteria that cite a region: what the critic compares the renders with.
  const getCrops = useCallback(async () => {
    const out: Record<string, string> = {}, {images, regions} = mood.moodboard;
    for (const r of regions) { const im = images.find(i => i.id === r.imageId); if (im && mood.blobs[r.imageId]) out[r.id] = await regionThumb(mood.blobs[r.imageId], im, r); }
    return out;
  }, [mood]);

  // A checklist quotes the brief's words and cites the board; once either changes it is stale, and a run refuses it.
  const stale = useMemo(() => (d.criteria ? criteriaIssues(d.criteria.criteria, words, d.moodboard) : []), [d.criteria, words, d.moodboard]);
  const {images, regions} = d.moodboard;
  const status: Record<Step, string> = {
    constraints: constraintsLine(d.inputs),
    moodboard: [d.inputs.vibe.trim() ? `“${d.inputs.vibe.trim()}”` : '', images.length ? `${images.length} picture${images.length === 1 ? '' : 's'}${regions.length ? `, ${regions.length} part${regions.length === 1 ? '' : 's'} marked` : ''}` : '', stale.length ? 'checklist out of date' : ''].filter(Boolean).join(' · ') || 'Not set yet',
    generate: run.running ? 'Designing…' : d.results.length ? `${d.results.length} design${d.results.length === 1 ? '' : 's'}` : 'No designs yet',
  };
  const at = STEPS.findIndex(s => s.id === step), next = STEPS[at + 1];

  return (
    <>
      <header className="fp-ed-head">
        <a className="fp-back" href="#/">← All stools</a>
        <input className="fp-name" value={d.name ?? ''} placeholder={nameOf({...d, name: null})} aria-label="Name of this stool" onChange={e => updateDesign(id, x => ({...x, name: e.target.value || null}))} />
      </header>
      <nav className="fp-stepbar" aria-label="Steps">
        {STEPS.map((s, i) => (
          <a key={s.id} href={stepHash(id, s.id)} className={s.id === step ? 'is-on' : ''} aria-current={s.id === step ? 'step' : undefined}>
            <b>{i + 1}</b><span><strong>{s.label}</strong><em>{status[s.id]}</em></span>
          </a>
        ))}
      </nav>

      {step === 'constraints' && (
        <div className="fp-grid">
          <aside className="fp-brief" aria-label="Constraints">
            <div className="fp-field"><span>Sheet</span>
              {d.inputs.sheetOutline ? (
                <div className="fp-shape">
                  <ShapeThumb outline={d.inputs.sheetOutline} w={d.inputs.sheetIn[0]} h={d.inputs.sheetIn[1]} />
                  <span>
                    A piece {Math.round(d.inputs.sheetIn[0] * 10) / 10} × {Math.round(d.inputs.sheetIn[1] * 10) / 10} in across, measured from a photo{d.inputs.sheetInsetIn > 0 ? `; parts keep ${d.inputs.sheetInsetIn} in clear of its edge` : ''}.
                    <button type="button" className="fp-link" onClick={() => setInputs({sheetOutline: null, sheetInsetIn: 0})}>Back to a rectangle</button>
                  </span>
                </div>
              ) : (
                <span className="fp-inline">
                  <input type="number" min={6} max={96} step={0.5} value={d.inputs.sheetIn[0]} onChange={e => setInputs({sheetIn: [Number(e.target.value) || 1, d.inputs.sheetIn[1]]})} aria-label="Sheet width in inches" />
                  <span>×</span>
                  <input type="number" min={6} max={96} step={0.5} value={d.inputs.sheetIn[1]} onChange={e => setInputs({sheetIn: [d.inputs.sheetIn[0], Number(e.target.value) || 1]})} aria-label="Sheet height in inches" />
                  <span className="fp-muted">in ({Math.round(d.inputs.sheetIn[0] * IN)} × {Math.round(d.inputs.sheetIn[1] * IN)} mm)</span>
                </span>
              )}
              {model && <span className={`fp-small ${fullSheetFits ? 'fp-muted' : 'fp-fail'}`}>Full size: {fullSheet[0]} × {fullSheet[1]} in of 1/2 in {WOODS[d.inputs.fullWood].label}{fullSheetFits ? '' : ', more than a 4 × 8 ft sheet'}.</span>}
            </div>
            {d.inputs.sheetKeepOut?.length ? (
              <p className="fp-small fp-muted fp-keepline">{d.inputs.sheetKeepOut.length} defect{d.inputs.sheetKeepOut.length === 1 ? '' : 's'} from a photo kept clear of every part. <button type="button" className="fp-link" onClick={() => setInputs({sheetKeepOut: null})}>Clear them</button></p>
            ) : null}
            <SheetPhotos d={d} onUse={use => setInputs(use)} />
            <label className="fp-field"><span>Cut on</span>
              <select value={model ? 'model' : d.inputs.machine} onChange={e => {
                const v = e.target.value;
                if (v === 'model') setInputs({scale: MODEL_SCALE, machine: 'laser-6.35', ...(d.inputs.sheetOutline || model ? {} : {sheetIn: MODEL_SHEET_IN})});
                else setInputs({scale: 1, machine: v as Inputs['machine']});
              }}>
                <option value="laser-6.35">Laser cutter, 1/4 in plywood</option>
                <option value="cnc-12.7">CNC router, 1/2 in plywood</option>
                <option value="model">1:4 test model, laser 1/4 in</option>
              </select>
            </label>
            {model && (
              <label className="fp-field"><span>Full size in</span>
                <select value={d.inputs.fullWood} onChange={e => setInputs({fullWood: e.target.value as WoodId})}>
                  {(Object.keys(WOODS) as WoodId[]).map(w => <option key={w} value={w}>1/2 in solid {WOODS[w].label}</option>)}
                </select>
              </label>
            )}
            <Calibrate machine={model ? 'laser-6.35' : d.inputs.machine} value={calibration} onChange={setCalibration} client={judge} />
            <label className="fp-field"><span>{model ? 'Full size has to hold' : 'Has to hold'}</span>
              <span className="fp-inline">
                <select value={d.inputs.loadKind} onChange={e => setInputs({loadKind: e.target.value as Inputs['loadKind']})}>
                  <option value="object">An object</option>
                  <option value="seated-adult">A seated adult</option>
                </select>
                {d.inputs.loadKind === 'object' && <><input type="number" min={1} max={300} value={d.inputs.loadLb} onChange={e => setInputs({loadLb: Number(e.target.value) || 1})} aria-label="Load in pounds" /><span className="fp-muted">lb</span></>}
              </span>
            </label>
            {model && <ModelWeights wood={WOODS[d.inputs.fullWood].label} fullLb={current.load.N / LBF} />}
            <button type="button" className="fp-btn fp-btn-big" onClick={() => go(stepHash(id, 'moodboard'))}>Next: Moodboard</button>
          </aside>
          <Feasibility brief={brief} judge={judge} loadLabel={loadLabel} />
        </div>
      )}

      {step === 'moodboard' && (
        <div className="fp-grid">
          <aside className="fp-brief" aria-label="Style">
            <label className="fp-field"><span>Style in words</span>
              <input type="text" value={d.inputs.vibe} placeholder="e.g. art deco" onChange={e => setInputs({vibe: e.target.value})} />
            </label>
            <div className="fp-field"><span>Pictures {regions.length ? <em className="fp-muted">· {regions.length} part{regions.length === 1 ? '' : 's'} marked</em> : null}</span>
              {blobs ? <Moodboard value={mood} onChange={changeMood} /> : <p className="fp-muted fp-small">Loading pictures…</p>}
            </div>
            <p className="fp-muted fp-small">Both are optional: words alone, pictures alone, or neither for a plain stool.</p>
            {next && <button type="button" className="fp-btn fp-btn-big" onClick={() => go(stepHash(id, next.id))}>Next: {next.label}</button>}
          </aside>
          <section className="fp-work" aria-label="What Claude reads">
            <div className="fp-status">
              <h3 className="fp-label">What Claude reads from the pictures</h3>
              {regions.length && blobs
                ? <MotifCards value={mood} onChange={changeMood} brief={words} client={judge} />
                : <p className="fp-muted fp-small">Add pictures, then drag a box round each part that inspires you (or that you want to avoid). Claude reads each part into a motif the designer can use, and writes the checklist the critic judges designs by. You can edit both before generating.</p>}
            </div>
          </section>
        </div>
      )}

      {step === 'generate' && (
        result
          ? <Results d={d} current={current} open={result} />
          : (
            <div className="fp-work">
              <AgentRun designId={id} stale={stale} input={{brief: current, words, criteria: stale.length ? null : d.criteria, moodboard: d.moodboard, motifs: d.moodboard.motifs, synthesis: d.moodboard.synthesis, getCrops}} onShow={rid => go(stepHash(id, 'generate', rid))} />
              <Results d={d} current={current} open={null} />
            </div>
          )
      )}
    </>
  );
}
