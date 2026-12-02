/**
 * Design it: start one or more agents on the brief, each in its own lane with its status, turn, cost and latest
 * render, a stop button each and one for all, and the run's budget. Finished designs show their preview, what the
 * agent said about them and what it relaxed, and their files.
 */
import {useRef, useState} from 'react';
import type {Brief} from '../../../flatpack/brief';
import type {FrozenCriteria} from '../../../flatpack/criteria';
import type {CandidateState} from '../../../flatpack/run';
import type {RunEvent} from '../../../flatpack/scheduler';
import type {Direction} from '../../../flatpack/tools';
import {MAX_BROWSER_CONCURRENCY, startRun, type Finished, type PageRun} from '../agent';

interface Lane {state: CandidateState; note: string; image: string | null; check: string | null; direction: Direction | null}

const STATUS_LABEL: Record<CandidateState['status'], string> = {queued: 'Waiting', running: 'Designing', finalized: 'Finished', failed: 'Failed', stopped: 'Stopped', 'over-budget': 'Out of budget'};

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function AgentRun({brief, criteria, directions, onShow}: {brief: Brief; criteria: FrozenCriteria | null; directions?: Direction[]; onShow: (f: Finished) => void}) {
  const [agents, setAgents] = useState(1);
  const [budget, setBudget] = useState(8);
  const [lanes, setLanes] = useState<Record<string, Lane>>({});
  const [finished, setFinished] = useState<Record<string, Finished>>({});
  const [running, setRunning] = useState(false);
  const [spent, setSpent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const run = useRef<PageRun | null>(null);

  const onEvent = (e: RunEvent) => {
    setLanes(ls => {
      const l = ls[e.candidateId];
      if (!l) return ls;
      const next: Lane = {...l, state: run.current?.scheduler.states.get(e.candidateId) ?? l.state};
      if (e.type === 'note') next.note = e.text.split('\n')[0].slice(0, 200);
      if (e.type === 'tool') next.note = `Running ${e.name.replace('_', ' ')}…`;
      if (e.type === 'render') next.image = `data:${e.mediaType};base64,${e.image}`;
      if (e.type === 'validate') next.check = e.text.split('\n')[0];
      if (e.type === 'status' && e.reason && e.status !== 'running') next.note = e.reason;
      return {...ls, [e.candidateId]: next};
    });
    if (e.type === 'turn' || e.type === 'status') setSpent(run.current?.scheduler.ledger.spent() ?? 0);
  };

  async function start() {
    setError(null); setFinished({}); setSpent(0);
    try {
      const r = await startRun({brief, criteria, candidates: agents, concurrency: Math.min(agents, 2), budget: {runUsd: budget, candidateUsd: Math.min(8, budget)}, directions, onEvent, onFinished: f => { setFinished(x => ({...x, [f.candidateId]: f})); onShow(f); }});
      run.current = r;
      setLanes(Object.fromEntries(r.manifest.candidates.map(c => [c.id, {state: r.scheduler.states.get(c.id)!, note: 'Waiting to start', image: null, check: null, direction: c.direction}])));
      setRunning(true);
      await r.done;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally {
      setRunning(false);
      if (run.current) setSpent(run.current.scheduler.ledger.spent());
    }
  }

  const ids = Object.keys(lanes);
  return (
    <div className="fp-status fp-agents">
      <h3 className="fp-label">Design it with Claude</h3>
      <div className="fp-agent-controls">
        <label><span>Agents</span>
          <select value={agents} disabled={running} onChange={e => setAgents(Number(e.target.value))}>
            {Array.from({length: MAX_BROWSER_CONCURRENCY}, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label><span>Budget</span>
          <select value={budget} disabled={running} onChange={e => setBudget(Number(e.target.value))}>
            {[2, 5, 8, 15, 25, 40].map(n => <option key={n} value={n}>${n}</option>)}
          </select>
        </label>
        {running
          ? <button type="button" className="fp-btn-quiet" onClick={() => run.current?.scheduler.stopAll()}>Stop all</button>
          : <button type="button" className="fp-btn" onClick={() => void start()}>{ids.length ? 'Start again' : 'Start'}</button>}
      </div>
      {ids.length > 0 && <div className="fp-meter" title={`$${spent.toFixed(2)} of $${budget}`}><i style={{width: `${Math.min(100, (spent / budget) * 100)}%`}} /><span>${spent.toFixed(2)} of ${budget}</span></div>}
      {!criteria && !ids.length && <p className="fp-muted fp-small">Tip: write the checklist from the moodboard first, so each agent knows what the critic will look for.</p>}
      {error && <p className="fp-note">{error}</p>}
      <ol className="fp-lanes">
        {ids.map(id => {
          const l = lanes[id], f = finished[id];
          return (
            <li key={id} className={`fp-lane is-${l.state.status}`}>
              <div className="fp-lane-head">
                <b>{id.replace('cand-', 'Agent ')}</b>
                <span className="fp-tag">{STATUS_LABEL[l.state.status]}</span>
                <span className="fp-muted fp-small">{l.state.turn ? `turn ${l.state.turn} · ` : ''}${l.state.costUsd.toFixed(2)}</span>
                {l.state.status === 'running' || l.state.status === 'queued' ? <button type="button" className="fp-x" aria-label={`Stop ${id}`} onClick={() => run.current?.scheduler.stop(id)}>■</button> : null}
              </div>
              {l.direction && <p className="fp-small fp-muted">{l.direction.concept}</p>}
              <div className="fp-lane-body">
                {(f?.result.preview || l.image) && <img src={f?.result.preview ? `data:image/jpeg;base64,${f.result.preview}` : l.image!} alt={`${id}'s latest render`} />}
                <div>
                  {l.check && <p className={'fp-small' + (l.check.startsWith('VALID') ? '' : ' fp-fail')}>{l.check}</p>}
                  <p className="fp-small">{f ? f.summary : l.note}</p>
                  {f && f.relaxed.length > 0 && <p className="fp-small fp-muted">Relaxed: {f.relaxed.join('; ')}</p>}
                  {f?.result.files && (
                    <div className="fp-row-btns">
                      <button type="button" className="fp-btn-quiet" onClick={() => onShow(f)}>Show</button>
                      <button type="button" className="fp-btn-quiet" onClick={() => download(`${id}.svg`, f.result.files!.svg, 'image/svg+xml')}>SVG</button>
                      <button type="button" className="fp-btn-quiet" onClick={() => download(`${id}.dxf`, f.result.files!.dxf, 'application/dxf')}>DXF</button>
                      <button type="button" className="fp-btn-quiet" onClick={() => download(`${id}-assembly.html`, f.result.files!.guide, 'text/html')}>Guide</button>
                      <button type="button" className="fp-btn-quiet" onClick={() => download(`${id}-report.md`, f.result.files!.report, 'text/markdown')}>Report</button>
                      <button type="button" className="fp-btn-quiet" onClick={() => download(`${id}-build.mjs`, f.source, 'text/javascript')}>build.mjs</button>
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
