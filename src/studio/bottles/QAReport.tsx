import {useEffect, useMemo, useRef, useState} from 'react';
import type {Profile} from './vendor/model.mjs';
import {Viewer, type Paint} from './Viewer';
import {qaOf, neckTempC, vacuumTopOf, NECK_LIMIT_C, NECK_VACUUM_MAX_MM, QA_ORDER, type Design, type Outcome, type QaTest, type TestId} from './flow';

/** The outline of a profile, mirrored about its axis, scaled into a w×h box (base at the bottom). */
export function profilePath(prof: Profile, w: number, h: number, pad = 6): string {
  const H = prof.z[prof.z.length - 1] || 1, R = Math.max(...prof.r) || 1;
  const s = Math.min((w - 2 * pad) / (2 * R), (h - 2 * pad) / H), cx = w / 2, base = h - pad;
  const right = prof.z.map((z, i) => `${(cx + prof.r[i] * s).toFixed(1)},${(base - z * s).toFixed(1)}`);
  const left = prof.z.slice().reverse().map((z, i) => `${(cx - prof.r[prof.r.length - 1 - i] * s).toFixed(1)},${(base - z * s).toFixed(1)}`);
  return 'M' + left.join('L') + 'L' + right.join('L') + 'Z';
}

type RGB = [number, number, number];
const DURATION: Record<TestId, number> = {drop: 2400, heat: 2800, leak: 2400, lid: 2000};
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const bump = (x: number, w: number) => Math.exp(-(x * x) / (2 * w * w));

// The site's sequence for heat and stress: paper, lavender, plum, burgundy, laid over brushed steel.
const STEEL: RGB = [0.7, 0.71, 0.74];
const TONE: [number, RGB][] = [[0, [0.95, 0.93, 0.95]], [0.35, [0.86, 0.8, 0.86]], [0.6, [0.72, 0.57, 0.71]], [0.8, [0.56, 0.33, 0.5]], [1, [0.35, 0.1, 0.14]]];
function tone(v: number): RGB {
  const t = clamp01(v);
  for (let i = 1; i < TONE.length; i++) {
    const [t1, c1] = TONE[i], [t0, c0] = TONE[i - 1];
    if (t <= t1) { const k = (t - t0) / (t1 - t0); return c0.map((c, j) => c + (c1[j] - c) * k) as RGB; }
  }
  return TONE[TONE.length - 1][1];
}
const over = (v: number): RGB => { const c = tone(v), a = clamp01(v * 2.4); return STEEL.map((s, j) => s + (c[j] - s) * a) as RGB; };

// ---------- each test's run: the steps of its log, and the map it leaves on the bottle ----------
interface Step { at: number; text: string; meta?: string; warn?: boolean; result?: boolean }
interface Script { steps: Step[]; paint: (p: number) => Paint; legend: [string, string, string] }

function scriptOf(test: QaTest, prof: Profile, neckC: number, waterC: number, mm: number): Script {
  const H = prof.z[prof.z.length - 1] || 1, R = Math.max(...prof.r) || 1;
  const radiusAt = (h: number) => {
    const z = h * H;
    let i = 1;
    while (i < prof.z.length - 1 && prof.z[i] < z) i++;
    const z0 = prof.z[i - 1], z1 = prof.z[i], k = z1 > z0 ? (z - z0) / (z1 - z0) : 0;
    return (prof.r[i - 1] + (prof.r[i] - prof.r[i - 1]) * k) / R;
  };
  const pass = test.outcome === 'pass';

  if (test.id === 'drop') {
    const wide = prof.z[prof.r.indexOf(R)] / H;
    const dents = pass ? [0.06, 0.11, 0.14] : [0.18, 0.42, 0.6];
    const hits = [{at: 0.16, h: 0.03, w: 0.05}, {at: 0.49, h: wide, w: 0.12}, {at: 0.82, h: 0.8, w: 0.05}];
    return {
      legend: ['Dent', 'none', '0.2 mm'],
      steps: [
        {at: 0, text: 'Drop 1 of 3 · upright onto the base', meta: '1.5 m'},
        {at: 0.16, text: 'Impact at the base edge', meta: dents[0].toFixed(2) + ' mm'},
        {at: 0.33, text: 'Drop 2 of 3 · on its side', meta: '1.5 m'},
        {at: 0.49, text: 'Impact along the body', meta: dents[1].toFixed(2) + ' mm', warn: dents[1] > 0.2},
        {at: 0.66, text: 'Drop 3 of 3 · onto the shoulder', meta: '1.5 m'},
        {at: 0.82, text: 'Impact at the shoulder', meta: dents[2].toFixed(2) + ' mm', warn: dents[2] > 0.2},
        {at: 1, text: pass ? 'Largest dent under the 0.2 mm limit' : 'Dents over the 0.2 mm limit', meta: pass ? 'Pass' : 'Fail', result: true, warn: !pass},
      ],
      // each impact flares, then settles to the dent it leaves
      paint: p => h => over(Math.max(0, ...hits.map((hit, i) => {
        if (p < hit.at) return 0;
        const rest = Math.min(1, dents[i] / 0.2) * 0.75;
        return (rest + (1 - rest) * Math.exp(-(p - hit.at) * 14)) * bump(h - hit.h, hit.w);
      }))),
    };
  }

  if (test.id === 'heat') {
    const water = (t: number) => 95 - (95 - waterC) * (1 - Math.exp(-t / 2.4)) / (1 - Math.exp(-6 / 2.4));
    const neck = (t: number) => 22 + (neckC - 22) * (1 - Math.exp(-t / 1.3)) / (1 - Math.exp(-6 / 1.3));
    // heat comes through where the vacuum stops and spreads down the shoulder
    const h0 = vacuumTopOf(mm) - 0.3;
    return {
      legend: ['Outside', '22 °C', '62 °C'],
      steps: [
        {at: 0, text: 'Filled at 95 °C, capped · room 22 °C', meta: '0 h'},
        ...[1, 2, 3, 4, 5, 6].map(t => ({at: (t / 6) * 0.97, text: `Water ${Math.round(water(t))} °C · neck ${Math.round(neck(t))} °C`, meta: t + ' h', warn: neck(t) > NECK_LIMIT_C})),
        {at: 1, text: pass ? `Neck stays under the ${NECK_LIMIT_C} °C limit` : test.headline, meta: pass ? 'Pass' : 'Fail', result: true, warn: !pass},
      ],
      // the outside warms over the 6 h, most at the neck above the vacuum
      paint: p => {
        const t = 6 * clamp01(p), k = neck(t) - 22;
        return h => over((5 * h * (t / 6) + k * Math.pow(smooth((h - h0) / (1 - h0)), 1.6)) / 40);
      },
    };
  }

  if (test.id === 'leak') {
    const P = (p: number) => 0.35 * smooth((p - 0.1) / 0.38);
    return {
      legend: ['Stress', 'low', 'high'],
      steps: [
        {at: 0, text: 'Filled and capped to 1.5 N·m'},
        {at: 0.08, text: 'Turned upside down'},
        {at: 0.2, text: 'Pressure rising', meta: '0.10 bar'},
        {at: 0.3, text: 'Pressure rising', meta: '0.20 bar'},
        {at: 0.4, text: 'Pressure rising', meta: '0.30 bar'},
        {at: 0.48, text: 'Holding', meta: '0.35 bar'},
        {at: 0.62, text: 'No drops at the seal', meta: '2 min'},
        {at: 0.78, text: 'No drops at the seal', meta: '5 min'},
        {at: 0.94, text: 'No drops at the seal', meta: '10 min'},
        {at: 1, text: 'Seal holds at 0.35 bar', meta: 'Pass', result: true},
      ],
      // stress grows with the pressure and the radius; the seal at the mouth carries the most
      paint: p => { const k = P(p) / 0.35; return h => over(k * (0.2 + 0.3 * radiusAt(h) + 0.55 * bump(h - 0.98, 0.03))); },
    };
  }

  const T = (p: number) => 2 * smooth(p / 0.68);
  return {
    legend: ['Stress', 'low', 'high'],
    steps: [
      {at: 0, text: 'Cap seated on the thread'},
      {at: 0.2, text: 'Tightening', meta: '0.5 N·m'},
      {at: 0.36, text: 'Tightening', meta: '1.0 N·m'},
      {at: 0.52, text: 'Tightening', meta: '1.5 N·m'},
      {at: 0.68, text: 'Holding', meta: '2.0 N·m'},
      {at: 0.86, text: 'Released · thread intact', meta: '1 min'},
      {at: 1, text: 'Thread holds 2.0 N·m', meta: 'Pass', result: true},
    ],
    // the torque loads the thread at the neck
    paint: p => { const k = T(p) / 2; return h => over(k * (0.85 * bump(h - 0.95, 0.035) + 0.12 * bump(h - 0.85, 0.06))); },
  };
}

type ChipStatus = Outcome | 'running' | 'needed' | 'unsaved' | undefined;
const CHIP: Record<string, string> = {pass: 'Pass', fail: 'Fail', needed: 'Change needed', unsaved: 'Unsaved change'};
function Chip({status, next, p}: {status: ChipStatus; next: boolean; p: number}) {
  if (status === 'running') return <span className="bq-chip bq-running">Running<i style={{width: p * 100 + '%'}} /></span>;
  if (status) return <span className={'bq-chip bq-' + status}>{CHIP[status]}</span>;
  return next ? <span className="bq-chip bq-next">Next</span> : <span className="bq-chip bq-not-run">Not run</span>;
}

/**
 * QA for one design, laid out like the design sheet: the bottle in 3D on the left, where the test
 * shows as a heat or stress map, and on the right the result, the run's log as it works through each
 * step, details in dropdowns and the actions.
 *
 * A failed heat test means the design has to change: the panel says so, the bottle is cut away to
 * show where the vacuum stops, and one button moves the vacuum up into the neck by the least that
 * passes, re-running the test. The change stays unsaved while it is tried; once it passes, "Save
 * design change" writes it to the design.
 */
export function QAReport({design, runs, neckMm, title, onRun, onSaveChange, onClose}: {
  design: Design | null;
  runs: Partial<Record<TestId, Outcome>>;
  /** The saved design's vacuum carried into the neck, in mm. */
  neckMm: number;
  title: string;
  onRun: (id: TestId, outcome: Outcome) => void;
  /** Saves the tried change to the design (its heat test passed). */
  onSaveChange: (mm: number) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<TestId>(() => QA_ORDER.find(id => !runs[id]) ?? QA_ORDER.find(id => runs[id] === 'fail') ?? 'drop');
  const [run, setRun] = useState<{id: TestId; p: number} | null>(null);
  // a design change being tried: its vacuum depth, and the heat result for it (not saved until asked)
  const [tryMm, setTryMm] = useState<number | null>(null);
  const [tryRun, setTryRun] = useState<Outcome | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const raf = useRef(0), timer = useRef(0);
  useEffect(() => () => { cancelAnimationFrame(raf.current); clearTimeout(timer.current); }, []);

  const trying = tryMm !== null;
  const mm = tryMm ?? neckMm;
  const tests = useMemo(() => (design ? qaOf(design.m, design.ev, mm) : []), [design, mm]);
  const byId = Object.fromEntries(tests.map(t => [t.id, t])) as Record<TestId, QaTest>;
  const neckC = design ? neckTempC(design.m, mm) : NECK_LIMIT_C;
  const savedNeckC = design ? neckTempC(design.m, neckMm) : NECK_LIMIT_C;
  const waterC = design ? Number(design.m.heat_6h_c ?? 75) + 0.5 * mm : 75;
  const script = useMemo(() => (design && byId[selected] ? scriptOf(byId[selected], design.prof, neckC, waterC, mm) : null), [design, selected, tests, neckC, waterC, mm]); // eslint-disable-line react-hooks/exhaustive-deps

  const running = run?.id === selected;
  const onHeat = selected === 'heat';
  // the heat result shown is the tried change's while one is being tried, else the saved design's
  const result = onHeat && trying ? tryRun ?? undefined : runs[selected];
  const needsChange = runs.heat === 'fail';
  const editing = onHeat && (needsChange || trying);
  const p = running ? run!.p : 1;
  const showMap = running || !!result || editing;
  const paint = useMemo(() => (script && showMap ? script.paint(p) : null), [script, showMap, p]);

  // the fix for a hot neck: the least extra vacuum depth that passes the heat test (else as far as it goes)
  const fixMm = useMemo(() => {
    if (!design) return null;
    for (let v = neckMm + 1; v <= NECK_VACUUM_MAX_MM; v++) if (qaOf(design.m, design.ev, v).find(t => t.id === 'heat')?.outcome === 'pass') return v;
    return NECK_VACUUM_MAX_MM > neckMm ? NECK_VACUUM_MAX_MM : null;
  }, [design, neckMm]);

  if (!design || !script) return <main className="bq"><p className="bq-empty">Loading the design</p></main>;
  const test = byId[selected];
  const dbl = design.p.wall === 'double';

  // the next test: the next one not yet run after this one, else a failed one to go back to
  const unrunAfter = (from: TestId) => {
    const i = QA_ORDER.indexOf(from);
    for (let k = 1; k < QA_ORDER.length; k++) { const id = QA_ORDER[(i + k) % QA_ORDER.length]; if (!runs[id]) return id; }
    return null;
  };
  const failedOther = QA_ORDER.find(id => runs[id] === 'fail' && id !== selected) ?? null;
  const next = unrunAfter(selected) ?? failedOther;
  const recommended = QA_ORDER.find(id => !runs[id]) ?? QA_ORDER.find(id => runs[id] === 'fail') ?? null;
  const passedCount = QA_ORDER.filter(id => runs[id] === 'pass').length;
  const nextLabel = (id: TestId) => (runs[id] === 'fail' ? 'Back to ' : 'Next: ') + byId[id].name.toLowerCase();
  const chipOf = (id: TestId): ChipStatus => {
    if (run?.id === id) return 'running';
    if (id === 'heat' && trying && tryRun === 'pass') return 'unsaved';
    if (id === 'heat' && runs.heat === 'fail') return 'needed';
    return runs[id];
  };

  // Frames draw the run; a timer makes sure it finishes even when the tab stops painting (in the background).
  // withMm runs the heat test on a change being tried (its outcome worked out for that depth)
  const start = (id: TestId, withMm?: number) => {
    cancelAnimationFrame(raf.current); clearTimeout(timer.current);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const dur = reduce ? 300 : DURATION[id], t0 = performance.now();
    const outcome = withMm === undefined ? byId[id].outcome : qaOf(design.m, design.ev, withMm).find(t => t.id === id)!.outcome;
    const tried = id === 'heat' && (trying || withMm !== undefined);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf.current); clearTimeout(timer.current);
      setRun(null);
      if (tried) setTryRun(outcome); else onRun(id, outcome);
    };
    const step = (now: number) => {
      const q = Math.min(1, (now - t0) / dur);
      if (q >= 1) return finish();
      setRun({id, p: q});
      raf.current = requestAnimationFrame(step);
    };
    setJustSaved(false);
    setRun({id, p: 0});
    raf.current = requestAnimationFrame(step);
    timer.current = window.setTimeout(finish, dur + 80);
  };
  const go = (id: TestId) => { if (!run) setSelected(id); };
  const move = fixMm === null ? 0 : fixMm - neckMm;
  const testFix = () => { if (fixMm === null) return; setTryMm(fixMm); setTryRun(null); start('heat', fixMm); };
  const discard = () => { setTryMm(null); setTryRun(null); };
  const save = () => { if (tryMm === null) return; onSaveChange(tryMm); setTryMm(null); setTryRun(null); setJustSaved(true); };
  const steps = script.steps.filter(s => !s.result || result);
  const reached = running ? steps.filter(s => s.at <= p).length - 1 : -1;

  // what the change panel says, by where the change has got to
  const change = !editing || running ? null
    : !trying ? {tone: 'need', title: 'Design change needed', text: `The neck reaches ${Math.round(savedNeckC)} °C; the limit is ${NECK_LIMIT_C} °C. Heat escapes where the vacuum stops, below the neck.`,
        fix: fixMm === null ? null : `Fix: move the vacuum ${move} mm up into the neck · neck ≈ ${Math.round(neckTempC(design.m, fixMm))} °C`}
    : tryRun === 'pass' ? {tone: 'ok', title: 'Fix passes · not saved yet', text: `Vacuum moved ${move} mm up into the neck. Neck ${Math.round(neckC)} °C, was ${Math.round(savedNeckC)} °C. Save it to update the design.`, fix: null}
    : tryRun === 'fail' ? {tone: 'need', title: 'Still too hot', text: `Neck ${Math.round(neckC)} °C even with the vacuum ${move} mm up. This shape needs a wider neck or a different lid.`, fix: null}
    : {tone: 'try', title: 'Testing the fix', text: `Vacuum ${move} mm up into the neck.`, fix: null};

  return (
    <div className="bq">
      <aside className="bq-tests" aria-label="Tests">
        <button type="button" className="bq-close" aria-label="Close QA" onClick={onClose}>×</button>
        {QA_ORDER.map(id => (
          <button key={id} type="button" className="bq-test" aria-pressed={id === selected} disabled={!!run && run.id !== id} onClick={() => go(id)}>
            <span>{byId[id].name}</span>
            <Chip status={chipOf(id)} next={id === recommended && !runs[id]} p={run?.id === id ? run.p : 0} />
          </button>
        ))}
        <div className="bq-progress" aria-label={`${passedCount} of ${QA_ORDER.length} passed`}>
          <span>{passedCount} of {QA_ORDER.length} passed</span>
          <i><b style={{width: (100 * passedCount) / QA_ORDER.length + '%'}} /></i>
        </div>
      </aside>

      <main className="bq-main">
        <h1 className="bq-title">QA · {title}</h1>
        <div className="bq-body">
          <div className="bq-view">
            {/* the heat test shows the neck uncapped so its heat is visible; while the design changes it is cut away to show the vacuum */}
            <Viewer prof={design.prof} cfg={design.p} section={editing && dbl} cap={!onHeat} thread="outer" paint={paint}
              vacuumTop={editing && dbl ? vacuumTopOf(mm) : undefined} />
            {editing && dbl && <p className="bq-view-note">Cut away · the vacuum gap stops where the walls join</p>}
            {showMap && (
              <div className="bq-legend" aria-hidden="true">
                <span>{script.legend[0]}{editing && !result && !running ? ' · estimate' : ''}</span>
                <i />
                <span><b>{script.legend[1]}</b><b>{script.legend[2]}</b></span>
              </div>
            )}
          </div>

          <div className="bs-fit-details bq-panel">
            <div className="bq-status" aria-live="polite">
              <h2 className="bq-test-name">{test.name}</h2>
              {running ? <p className="bq-line bq-quiet">Running{onHeat && trying ? ' with the change' : ''}</p>
                : result ? <p className="bq-line"><span className={'bq-chip bq-' + result}>{result === 'pass' ? 'Pass' : 'Fail'}</span>{test.headline}</p>
                : <p className="bq-line bq-quiet">{trying ? 'Design changed · not run yet' : 'Not run yet'}</p>}
              {onHeat && !trying && !running && neckMm > 0 && runs.heat === 'pass' && (
                <p className="bq-saved"><span className="bq-chip bq-pass">{justSaved ? 'Saved' : 'Changed'}</span>Vacuum carried {neckMm} mm into the neck · on the design page too</p>
              )}
            </div>

            {change && (
              <section className={'bq-change bq-change-' + change.tone} aria-label="Design change">
                <p className="bq-change-title">{change.title}</p>
                <p className="bq-change-text">{change.text}</p>
                {change.fix && <p className="bq-fix">{change.fix}</p>}
              </section>
            )}

            <ol className="bq-log" aria-label="Test log">
              {steps.map((s, i) => {
                const state = running ? (i < reached ? 'done' : i === reached ? 'now' : 'todo') : result ? 'done' : 'todo';
                return (
                  <li key={i} className={'bq-step bq-' + state + (s.warn && state !== 'todo' ? ' bq-warn' : '') + (s.result ? ' bq-final' : '')}>
                    <i aria-hidden="true" /><span>{s.text}</span>{s.meta && <small>{s.meta}</small>}
                  </li>
                );
              })}
            </ol>

            <details>
              <summary>Test setup <span aria-hidden="true">↓</span></summary>
              <ul>{test.setup.map(s => <li key={s}>{s}</li>)}</ul>
            </details>
            {result && (
              <details>
                <summary>Details <span aria-hidden="true">↓</span></summary>
                <ul>{test.details.map(s => <li key={s}>{s}</li>)}</ul>
              </details>
            )}
            <details>
              <summary>How this is estimated <span aria-hidden="true">↓</span></summary>
              <p className="bq-how">{test.how} The map on the bottle is illustrative.</p>
            </details>

            <div className="bs-fit-actions bq-actions">
              {running ? null
                : onHeat && trying ? <>
                    <button type="button" onClick={discard}>Discard change <span aria-hidden="true">×</span></button>
                    {tryRun === 'pass' && <button type="button" className="bq-save" onClick={save}>Save design change <span aria-hidden="true">✓</span></button>}
                  </>
                : onHeat && needsChange ? <>
                    {next && <button type="button" onClick={() => go(next)}>Skip to {byId[next].name.toLowerCase()} <span aria-hidden="true">→</span></button>}
                    {fixMm !== null
                      ? <button type="button" onClick={testFix}>Move vacuum up {move} mm <span aria-hidden="true">↑</span></button>
                      : <button type="button" onClick={onClose}>Back to the design <span aria-hidden="true">←</span></button>}
                  </>
                : !result ? <button type="button" onClick={() => start(selected)}>Run {test.name.toLowerCase()} <span aria-hidden="true">→</span></button>
                : result === 'fail' ? <>
                    {next && <button type="button" onClick={() => go(next)}>Skip to {byId[next].name.toLowerCase()} <span aria-hidden="true">→</span></button>}
                    <button type="button" onClick={onClose}>Back to the design <span aria-hidden="true">←</span></button>
                  </>
                : <>
                    <button type="button" onClick={() => start(selected)}>Run again <span aria-hidden="true">↻</span></button>
                    {next
                      ? <button type="button" onClick={() => go(next)}>{nextLabel(next)} <span aria-hidden="true">→</span></button>
                      : <button type="button" onClick={onClose}>Back to the design <span aria-hidden="true">←</span></button>}
                  </>}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
