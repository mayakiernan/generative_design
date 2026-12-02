/**
 * Design it: start one or more agents on the brief, each in its own lane with its status, turn, cost and latest
 * render, a stop button each and one for all, and the run's budget. With several agents, plan a direction for
 * each first. With the critic on, each finished design is judged against the checklist from renders alone, sent
 * back with feedback (twice at most), and the finished ones are ranked pairwise. The gates decide what passes; the
 * ranking only orders; you pick.
 */
import {useRef, useState} from 'react';
import type {Brief} from '../../../flatpack/brief';
import type {FrozenCriteria} from '../../../flatpack/criteria';
import type {Ranking} from '../../../flatpack/critic';
import type {Motif, Synthesis} from '../../../flatpack/motif-schema';
import type {Moodboard} from '../../../flatpack/moodboard';
import {makeReview, rankFinalists, type Reviewed} from '../../../flatpack/review';
import type {CandidateState} from '../../../flatpack/run';
import type {RunEvent} from '../../../flatpack/scheduler';
import type {Direction} from '../../../flatpack/tools';
import {MAX_BROWSER_CONCURRENCY, startRun, type Finished, type PageRun} from '../agent';
import {pageCalls, planDirections} from '../critic';
import {pageVision} from '../gpu';
import {regionSimilarity} from '../../../flatpack/visionService';
import type {BriefWords} from '../vision';

interface Lane {state: CandidateState; note: string; image: string | null; check: string | null; direction: Direction | null; critic: string | null}

const STATUS_LABEL: Record<CandidateState['status'], string> = {queued: 'Waiting', running: 'Designing', finalized: 'Finished', failed: 'Failed', stopped: 'Stopped', 'over-budget': 'Out of budget'};

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function AgentRun({brief, words, motifs, synthesis, criteria, moodboard, getCrops, onShow}: {brief: Brief; words: BriefWords; motifs: Motif[]; synthesis: Synthesis | null; criteria: FrozenCriteria | null; moodboard: Moodboard; getCrops: () => Promise<Record<string, string>>; onShow: (f: Finished) => void}) {
  const [agents, setAgents] = useState(1);
  const [budget, setBudget] = useState(10);
  const [useCritic, setUseCritic] = useState(true);
  const [directions, setDirections] = useState<(Direction & {why?: string})[]>([]);
  const [lanes, setLanes] = useState<Record<string, Lane>>({});
  const [finished, setFinished] = useState<Record<string, Finished>>({});
  const [ranking, setRanking] = useState<Ranking | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [similar, setSimilar] = useState<Record<string, number> | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [spent, setSpent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const run = useRef<PageRun | null>(null), extra = useRef(0);
  const critic = useCritic && !!criteria?.criteria.length;

  const onEvent = (e: RunEvent) => {
    setLanes(ls => {
      const l = ls[e.candidateId];
      if (!l) return ls;
      const next: Lane = {...l, state: run.current?.scheduler.states.get(e.candidateId) ?? l.state};
      if (e.type === 'note') next.note = e.text.split('\n')[0].slice(0, 200);
      if (e.type === 'tool') next.note = `Running ${e.name.replace('_', ' ')}…`;
      if (e.type === 'render') next.image = `data:${e.mediaType};base64,${e.image}`;
      if (e.type === 'validate') next.check = e.text.split('\n')[0];
      if (e.type === 'review') {
        const met = e.report.verdicts.filter(v => v.verdict === 'met').length;
        next.critic = `Critic, round ${e.round}: ${met} of ${e.report.verdicts.length} met${e.feedback ? '; sent back with feedback' : ''}. ${e.report.overall}`;
      }
      if (e.type === 'review-failed') next.critic = `Critic, round ${e.round}: could not review (${e.error}).`;
      if (e.type === 'status' && e.reason && e.status !== 'running') next.note = e.reason;
      return {...ls, [e.candidateId]: next};
    });
    if (e.type === 'turn' || e.type === 'status' || e.type === 'review' || e.type === 'review-failed') setSpent(run.current?.scheduler.ledger.spent() ?? 0);
  };

  async function plan() {
    setError(null); setRunning('Planning directions…');
    try {
      const d = await planDirections(words, motifs, synthesis, criteria?.criteria ?? null, agents);
      extra.current += d.cost; setSpent(s => s + d.cost);
      setDirections(d.directions);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setRunning(null); }
  }

  async function start() {
    setError(null); setFinished({}); setRanking(null); setPicked(null); setSimilar(null);
    // Planning directions was paid before the run: it starts the run's ledger, so the budget covers it.
    const preSpentUsd = extra.current;
    extra.current = 0;
    const reviewed: Record<string, Reviewed> = {};
    try {
      const crops = critic ? await getCrops() : {};
      const rv = critic ? makeReview(pageCalls, criteria!.criteria, crops, (id, x) => { reviewed[id] = x; }, id => reviewed[id]) : null;
      const r = await startRun({
        preSpentUsd, review: rv?.review, reviewBound: rv?.bound, onFinalized: rv?.refresh,
        brief, criteria, moodboard, candidates: agents, concurrency: Math.min(agents, 2), budget: {runUsd: budget, candidateUsd: budget},
        directions: directions.length ? directions.map(d => ({concept: d.concept, motifIds: d.motifIds})) : undefined, onEvent,
        onFinished: f => { setFinished(x => ({...x, [f.candidateId]: f})); onShow(f); },
      });
      run.current = r;
      setLanes(Object.fromEntries(r.manifest.candidates.map(c => [c.id, {state: r.scheduler.states.get(c.id)!, note: 'Waiting to start', image: null, check: null, direction: c.direction, critic: null}])));
      setRunning('Designing…');
      await r.done;
      const done = Object.fromEntries(Object.entries(reviewed).filter(([id]) => r.scheduler.states.get(id)?.status === 'finalized'));
      if (critic && Object.keys(done).length >= 2) {
        setRunning('Ranking the finished designs…');
        // With the vision service, how close each design's renders are to the moodboard breaks ties (never a gate).
        let similarity: Record<string, number> | undefined;
        if (Object.keys(crops).length && await pageVision.available()) {
          try {
            similarity = await regionSimilarity(pageVision, crops, Object.fromEntries(Object.entries(done).map(([id, rv]) => [id, rv.views.map(v => v.image)])));
            setSimilar(similarity);
          } catch { /* a diagnostic: the ranking goes on without it */ }
        }
        setRanking(await rankFinalists(pageCalls, criteria!.criteria, done, {similarity, onCost: () => setSpent(r.scheduler.ledger.spent()), spend: {reserve: usd => r.scheduler.ledger.reserve('ranking', usd), settle: (a, b) => r.scheduler.ledger.settle('ranking', a, b)}}));
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally {
      setRunning(null);
      if (run.current) setSpent(run.current.scheduler.ledger.spent());
    }
  }

  const ids = Object.keys(lanes), order = ranking ? [...ranking.order, ...ids.filter(i => !ranking.order.includes(i))] : ids;
  return (
    <div className="fp-status fp-agents">
      <h3 className="fp-label">Design it with Claude</h3>
      <div className="fp-agent-controls">
        <label><span>Agents</span>
          <select value={agents} disabled={!!running} onChange={e => { setAgents(Number(e.target.value)); setDirections([]); }}>
            {Array.from({length: MAX_BROWSER_CONCURRENCY}, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label><span>Budget</span>
          <select value={budget} disabled={!!running} onChange={e => setBudget(Number(e.target.value))}>
            {[2, 5, 10, 15, 25, 40].map(n => <option key={n} value={n}>${n}</option>)}
          </select>
        </label>
        <label><span>Critic</span>
          <select value={critic ? 'on' : 'off'} disabled={!!running || !criteria?.criteria.length} onChange={e => setUseCritic(e.target.value === 'on')}>
            <option value="on">Reviews and ranks</option>
            <option value="off">Off</option>
          </select>
        </label>
        {running && run.current && running !== 'Planning directions…'
          ? <button type="button" className="fp-btn-quiet" onClick={() => run.current?.scheduler.stopAll()}>Stop all</button>
          : <button type="button" className="fp-btn" disabled={!!running} onClick={() => void start()}>{ids.length ? 'Start again' : 'Start'}</button>}
      </div>
      {agents > 1 && (
        <details className="fp-more" open={directions.length > 0}>
          <summary>Directions{directions.length ? ` · ${directions.length}` : ''}</summary>
          {directions.length === 0 && <p className="fp-small fp-muted">Without directions every agent starts from the same brief. Plan one per agent so they try different structures and lead with different motifs.</p>}
          <ol className="fp-directions">
            {directions.map((d, i) => (
              <li key={i}>
                <textarea rows={2} value={d.concept} aria-label={`Direction ${i + 1}`} disabled={!!running} onChange={e => setDirections(ds => ds.map((x, j) => (j === i ? {...x, concept: e.target.value} : x)))} />
                <span className="fp-small fp-muted">{d.motifIds.length ? `Leads with ${d.motifIds.join(', ')}. ` : ''}{d.why}</span>
              </li>
            ))}
          </ol>
          <div className="fp-row-btns"><button type="button" className="fp-btn-quiet" disabled={!!running} onClick={() => void plan()}>{directions.length ? 'Plan again' : 'Plan directions'}</button></div>
        </details>
      )}
      {(ids.length > 0 || spent > 0) && <div className="fp-meter" title={`$${spent.toFixed(2)} of $${budget}`}><i style={{width: `${Math.min(100, (spent / budget) * 100)}%`}} /><span>${spent.toFixed(2)} of ${budget}</span></div>}
      {running && <p className="fp-muted fp-progress">{running}</p>}
      {!criteria && !ids.length && <p className="fp-muted fp-small">Tip: write the checklist from the moodboard first, so each agent knows what the critic will look for and the critic can rank the results.</p>}
      {error && <p className="fp-note">{error}</p>}
      {ranking && <p className="fp-small">Ranked by the critic ({ranking.method === 'elo' ? 'Elo from sampled pairs' : ranking.method === 'critic score' ? 'critic scores only' : 'every pair, both orders'}, {ranking.comparisons} comparisons{ranking.ties ? `, ${ranking.ties} ties` : ''}){ranking.note ? `: ${ranking.note}` : ''}. It only orders designs that pass the checks; pick the one you want.</p>}
      <ol className="fp-lanes">
        {order.map(id => {
          const l = lanes[id], f = finished[id], rank = ranking ? ranking.order.indexOf(id) + 1 : 0;
          return (
            <li key={id} className={`fp-lane is-${l.state.status}${picked === id ? ' is-picked' : ''}`}>
              <div className="fp-lane-head">
                {rank > 0 && <b className="fp-rank">#{rank}</b>}
                <b>{id.replace('cand-', 'Agent ')}</b>
                <span className="fp-tag">{picked === id ? 'Picked' : STATUS_LABEL[l.state.status]}</span>
                <span className="fp-muted fp-small">{l.state.turn ? `turn ${l.state.turn} · ` : ''}${l.state.costUsd.toFixed(2)}</span>
                {l.state.status === 'running' || l.state.status === 'queued' ? <button type="button" className="fp-x" aria-label={`Stop ${id}`} onClick={() => run.current?.scheduler.stop(id)}>■</button> : null}
              </div>
              {l.direction && <p className="fp-small fp-muted">{l.direction.concept}</p>}
              <div className="fp-lane-body">
                {(f?.result.preview || l.image) && <img src={f?.result.preview ? `data:image/jpeg;base64,${f.result.preview}` : l.image!} alt={`${id}'s latest render`} />}
                <div>
                  {l.check && <p className={'fp-small' + (l.check.startsWith('VALID') ? '' : ' fp-fail')}>{l.check}</p>}
                  <p className="fp-small">{f ? f.summary : l.note}</p>
                  {l.critic && <p className="fp-small fp-muted">{l.critic}</p>}
                  {similar?.[id] !== undefined && <p className="fp-small fp-muted">Likeness to the moodboard (image vectors): {similar[id].toFixed(2)}</p>}
                  {f && f.relaxed.length > 0 && <p className="fp-small fp-muted">Relaxed: {f.relaxed.join('; ')}</p>}
                  {f?.result.files && (
                    <div className="fp-row-btns">
                      <button type="button" className="fp-btn-quiet" onClick={() => onShow(f)}>Show</button>
                      <button type="button" className={picked === id ? 'fp-btn' : 'fp-btn-quiet'} onClick={() => setPicked(id)}>{picked === id ? 'Picked' : 'Pick'}</button>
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
