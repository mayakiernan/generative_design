/** Strength check, heat map, and the action for its current result. */
import {useEffect, useId, useMemo, useRef, useState} from 'react';
import {build, defaultLayout, errors, type Inputs, type Layout} from '../../stools2/engine';
import {nestParts} from '../../stools2/fab';
import type {StrengthResult} from '../../stools2/solver';
import {scoreOf, searchPlan} from '../../stools2/strengthen';
import {COARSE_MESH, DEFAULT_WEIGHT_LB, LB, PLAN_TARGET, runStrength} from './fortify';
import {applyAsymAnswer, askAsymFortify} from './asymAgent';
import {BAND_TEXT, heatColor} from './heat';
import {partCncIssues} from './partPreparation';
import {completeStep, stepHash, strengthenedShowing, update, type Design2} from './store';
import {View3D} from './View3D';

/** Keep the most recent result for this geometry visible while a new weight is checked. */
function useStrength(inp: Inputs, lay: Layout, weightN: number) {
  const [result, setResult] = useState<{inp: Inputs; lay: Layout; weightN: number; value: StrengthResult} | null>(null);
  const [failure, setFailure] = useState<{inp: Inputs; lay: Layout; weightN: number; message: string} | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      await inFlight.current;
      if (!live) return;
      const check = Promise.resolve().then(() => runStrength(inp, lay, weightN)).then(value => {
        if (live) { setResult({inp, lay, weightN, value}); setFailure(null); }
      }, error => {
        if (live) setFailure({inp, lay, weightN, message: String(error.message ?? error)});
      });
      inFlight.current = check;
      await check;
      if (inFlight.current === check) inFlight.current = null;
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [inp, lay, weightN]);
  const current = result?.inp === inp && result.lay === lay ? result : null;
  const err = failure?.inp === inp && failure.lay === lay && failure.weightN === weightN ? failure.message : null;
  return {res: current?.value ?? null, busy: !err && current?.weightN !== weightN, err};
}

export function StrengthAction({passes, contestHref, strengthening, onStrengthen}: {
  passes: boolean; contestHref?: string; strengthening: boolean; onStrengthen: () => void;
}) {
  const arrow = <span className="d2-strength-action-arrow" aria-hidden="true">↗</span>;
  if (passes) return contestHref && !strengthening ? (
    <a className="d2-strength-action is-pass" href={contestHref}>
      <span><small>Holds weight</small>Submit to contest</span>{arrow}
    </a>
  ) : null;
  return (
    <button type="button" className="d2-strength-action is-weak" disabled={strengthening} onClick={onStrengthen}>
      <span>Strengthen weak spots</span>{arrow}
    </button>
  );
}

export function StrengthStep({d, contestHref}: {d: Design2; contestHref?: string}) {
  const inp = d.inputs;
  const lay = useMemo(() => d.layout ?? defaultLayout(inp), [d.layout, inp]);
  const [weightLb, setWeightLb] = useState(d.weightLb ?? DEFAULT_WEIGHT_LB);
  const pendingWeight = useRef<number | null>(null);
  useEffect(() => {
    const save = () => {
      if (pendingWeight.current === null) return;
      const weightLb = pendingWeight.current;
      pendingWeight.current = null;
      update(d.id, () => ({weightLb}));
    };
    const timer = setTimeout(save, 250);
    return () => clearTimeout(timer);
  }, [d.id, weightLb]);
  useEffect(() => () => {
    const weightLb = pendingWeight.current;
    if (weightLb !== null) update(d.id, () => ({weightLb}));
  }, [d.id]);
  const weightN = weightLb * LB;
  const b = useMemo(() => build(inp, lay), [inp, lay]);
  const hasCncIssues = useMemo(() => partCncIssues({inputs: inp}).length > 0, [inp]);
  const {res, busy, err} = useStrength(inp, lay, weightN);
  const [strengthening, setStrengthening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const unbuildable = errors(b).length > 0 || hasCncIssues;
  const result = unbuildable || res?.blocked ? null : res?.cases[0];
  const ready = !!result && !busy && !err;
  const holdsWeight = !!res && res.worst <= 1 && res.cases.every(c => !c.tips);
  const passes = ready && holdsWeight;
  const showWeightTip = !!result && !holdsWeight && !err;
  const weightTipId = useId();
  const strengthComplete = d.completedSteps?.includes('strength');
  useEffect(() => {
    if (passes && !strengthComplete && (d.weightLb ?? DEFAULT_WEIGHT_LB) === weightLb) completeStep(d.id, 'strength');
  }, [d.id, d.weightLb, passes, strengthComplete, weightLb]);

  async function strengthen() {
    if (!ready || passes || !res || active.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    active.current = controller;
    setStrengthening(true);
    setNotice(null);
    const before = strengthenedShowing(d) === 'after' && d.strengthened
      ? d.strengthened.before : {inputs: inp, layout: d.layout};
    const solve = (candidate: {inputs: Inputs; layout: Layout}, coarse = false) =>
      runStrength(candidate.inputs, candidate.layout, weightN, coarse ? COARSE_MESH : undefined, signal);
    const buildCandidate = (candidate: {inputs: Inputs; layout: Layout}) => {
      const model = build(candidate.inputs, candidate.layout);
      return {...model, issues: [...model.issues, ...partCncIssues(candidate)]};
    };
    try {
      let candidate = {inputs: inp, layout: lay};
      let after = res;
      let cost = 0;
      if (inp.structure === 'asymmetrical') {
        const current = {...d, layout: lay};
        const answer = await askAsymFortify(current, b, res, [], '', [], signal);
        candidate = applyAsymAnswer(current, answer);
        cost = answer.cost;
        if (!errors(buildCandidate(candidate)).length) after = await solve(candidate);
      } else {
        const {plan} = await searchPlan({d: candidate, b, res, locks: d.locks ?? [],
          build: buildCandidate, solve, signal, target: PLAN_TARGET});
        candidate = plan.d;
        after = plan.res;
      }
      if (signal.aborted) return;
      if (scoreOf(after) >= scoreOf(res) || nestParts(buildCandidate(candidate), candidate.inputs, {compact: true}).r.left.length) {
        if (cost) update(d.id, x => ({cost: x.cost + cost}));
        setNotice('No stronger version was found. You can change the weight or edit the stool.');
        return;
      }
      update(d.id, x => x.inputs === inp && x.layout === d.layout ? {
        inputs: candidate.inputs, layout: candidate.layout, strengthened: {before, after: candidate}, cost: x.cost + cost,
      } : {});
    } catch (e) {
      if (!signal.aborted) setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      active.current = null;
      if (!signal.aborted) setStrengthening(false);
    }
  }

  return (
    <section className="d2-step d2-design d2-strength">
      <header className="d2-strength-heading"><h1 className="d2-page-title">Strength</h1></header>
      <div className="d2-stage">
        <div className="d2-load">
          <label className="d2-slider"><span>Seat should hold: <b>{weightLb} lb</b> <small className="d2-muted">({Math.round(weightLb * 0.4536)} kg)</small></span>
            <input type="range" min={40} max={350} step={5} value={weightLb} disabled={strengthening}
              aria-describedby={showWeightTip ? weightTipId : undefined} onChange={e => {
              const lb = e.currentTarget.valueAsNumber;
              pendingWeight.current = lb;
              setNotice(null);
              setWeightLb(lb);
            }} /></label>
          {showWeightTip && <p className="d2-strength-weight-tip" id={weightTipId}>or adjust how much weight it needs to hold</p>}
        </div>
        <div className="d2-view">
          <View3D b={b} heats={result?.heats} />
          {busy && !unbuildable && <div className="d2-busy" role="status">Checking {weightLb} lb…</div>}
        </div>
        <div className="d2-legend-heat">
          {(['low', 'moderate', 'high', 'over'] as const).map((k, i) => <span key={k}><i style={{background: heatColor([0.25, 0.65, 0.9, 1.3][i])}} />{BAND_TEXT[k]}</span>)}
          <span className="d2-muted">share of the material's strength used</span>
        </div>
        {unbuildable ? <p className="d2-err">
          <a href={stepHash(d.id, 'design')} onClick={() => update(d.id, () => ({step: 'design'}))}>Resolve buildability issues in Assemble</a> before checking strength.
        </p> : (err || res?.blocked || notice) && <p className="d2-err" role="status">{err || res?.blocked || notice}</p>}
        {strengthening && <p className="d2-muted" role="status">Strengthening and rechecking your stool…</p>}
      </div>
      <div className="d2-strength-action-panel">
        {ready && <StrengthAction passes={passes} contestHref={contestHref} strengthening={strengthening} onStrengthen={() => void strengthen()} />}
      </div>
    </section>
  );
}
