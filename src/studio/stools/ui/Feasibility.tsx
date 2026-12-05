/**
 * What fits: the feasibility check on the constraints (run again whenever they change), and the reference stools built
 * for this sheet and machine, each on the same sheet as any other design.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {parseBrief, type BriefInput} from '../../../flatpack/brief';
import {fullBrief, isModel} from '../../../flatpack/scale';
import {StoolsClient} from '../client';
import type {FeasibilitySummary} from '../worker';
import {DesignSheet} from './DesignSheet';

export const SHAPES: {id: string; label: string; feet: string}[] = [
  {id: 'tripodT', label: 'Tripod T', feet: '3 feet'},
  {id: 'trestleTusk', label: 'Trestle', feet: '2 runners'},
  {id: 'eggCrateStool', label: 'Egg-crate', feet: '4 feet'},
  {id: 'pedestalBase', label: 'Pedestal', feet: 'flat base'},
  {id: 'fiveFootAsym', label: 'Five feet', feet: '5 feet, uneven'},
];

const VERDICT: Record<FeasibilitySummary['verdict'], string> = {feasible: 'Feasible', doubtful: 'Doubtful', infeasible: 'Not possible'};

/** The feasibility check, run in a worker of its own; a newer brief stops the older check. */
function useFeasibility(brief: BriefInput) {
  // Only the sheet, machine, load and calibration matter to feasibility (not the style words).
  const key = JSON.stringify([brief.sheet, brief.machine, brief.scale ?? 1, brief.load, brief.calibration ?? null]);
  const [feas, setFeas] = useState<{key: string; result: FeasibilitySummary} | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const client = useRef<StoolsClient | null>(null);
  const latest = useRef(brief);
  latest.current = brief;
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      client.current?.terminate();
      const c = client.current ??= new StoolsClient();
      setError(null); setProgress('Checking what fits…');
      c.feasibility(latest.current, (done, total, name) => { if (live) setProgress(`Trying reference stools: ${done + 1} of ${total} (${SHAPES.find(s => s.id === name)?.label ?? name})`); })
        .then(result => { if (live) setFeas({key, result}); })
        .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (live) setProgress(null); });
    }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [key]);
  useEffect(() => () => client.current?.terminate(), []);
  return {feas: feas?.key === key ? feas.result : null, progress, error};
}

export function Feasibility({brief, judge, loadLabel}: {brief: BriefInput; judge: StoolsClient; loadLabel: string}) {
  const {feas, progress, error} = useFeasibility(brief);
  const [open, setOpen] = useState(false);
  const [shape, setShape] = useState('eggCrateStool');
  const shapeFeas = (id: string) => feas?.shapes.find(s => s.name === id);
  // For a test model, feasibility and the reference stools are the full-size stool's: they are sized for it.
  const model = isModel(brief), shown = useMemo(() => (model ? fullBrief(parseBrief(brief)) : brief), [model, brief]);
  const sheetKey = useMemo(() => JSON.stringify([shape, shown]), [shape, shown]);
  const at = model ? `at full size on a ${Math.round(shown.sheet!.w / 25.4)} × ${Math.round(shown.sheet!.h / 25.4)} in sheet (as 1/2 in plywood)` : 'on this sheet';

  return (
    <div className="fp-work">
      {feas ? (
        <div className={`fp-verdict is-${feas.verdict}`}>
          <div className="fp-verdict-line">
            <strong>{VERDICT[feas.verdict]}</strong>
            <span>{feas.verdict === 'feasible' && feas.hMax !== null
              ? (feas.shapes.some(s => s.ok && s.atCap && s.hMax === feas.hMax)
                ? `Reference stools reach at least ${Math.round(feas.hMax)} mm ${model ? at : 'here'}; the sheet is not what limits height`
                : `Reference stools stand up to ${Math.round(feas.hMax)} mm ${at}`)
              : feas.reasons.find(r => !r.passed)?.text ?? ''}</span>
          </div>
          <details className="fp-more">
            <summary>Why</summary>
            <ul className="fp-reasons">
              {feas.reasons.map((r, i) => <li key={i} className={r.passed ? '' : 'is-fail'}><b>{r.passed ? '✓' : '✗'}</b> {r.text} <em>{r.source}{r.severity === 'hard' ? ', hard limit' : ''}</em></li>)}
            </ul>
            <table className="fp-table">
              <thead><tr><th>Reference stool</th><th>Base</th><th>Tallest {model ? 'at full size' : 'on this sheet'}</th><th>Own checks</th></tr></thead>
              <tbody>{feas.shapes.map(s => (
                <tr key={s.name}><td>{SHAPES.find(x => x.id === s.name)?.label ?? s.name}</td><td>{s.feet}</td><td>{s.hMax === null ? '—' : `${s.atCap ? 'at least ' : ''}${Math.round(s.hMax)} mm`}</td><td>{s.ok ? 'pass' : s.reasons.find(r => !r.passed)?.text ?? ''}</td></tr>
              ))}</tbody>
            </table>
            <pre className="fp-loads">{feas.loads}</pre>
          </details>
        </div>
      ) : (
        <div className="fp-verdict"><div className="fp-verdict-line"><strong>{error ? 'Could not check' : 'Checking'}</strong><span className="fp-muted">{error ?? progress ?? 'Checking what fits…'}</span></div></div>
      )}

      <details className="fp-more fp-refs" open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary>Reference stools {model ? 'at full size' : 'on this sheet'}</summary>
        {open && (
          <div className="fp-work">
            <div className="fp-shapes" role="tablist" aria-label="Reference stools">
              {SHAPES.map(s => {
                const f = shapeFeas(s.id);
                return (
                  <button key={s.id} type="button" role="tab" aria-selected={shape === s.id} className={shape === s.id ? 'is-on' : ''} onClick={() => setShape(s.id)}>
                    <b>{s.label}</b><span>{s.feet}{f ? ` · ${f.hMax === null ? 'does not fit' : `${f.atCap ? '≥' : '≤'} ${Math.round(f.hMax)} mm`}` : ''}</span>
                  </button>
                );
              })}
            </div>
            <DesignSheet load={o => judge.design(shown, {shape}, o)} loadKey={sheetKey} name={shape} loadLabel={loadLabel} />
          </div>
        )}
      </details>
    </div>
  );
}
