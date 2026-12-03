/**
 * Design it: start one or more agents on the brief, each in its own lane with its status, turn, cost and latest
 * render, a stop button each and one for all, and the run's budget. With several agents, plan a direction for
 * each first. With the critic on, each finished design is judged against the checklist from renders alone, sent
 * back with feedback (twice at most), and the finished ones are ranked pairwise. The gates decide what passes; the
 * ranking only orders; you pick. The run itself lives in runs.ts, so it carries on while you look at other steps.
 */
import type {CandidateState} from '../../../flatpack/run';
import {MAX_BROWSER_CONCURRENCY} from '../agent';
import {useRun, type StartInput} from '../runs';
import {stepHash} from './nav';

const STATUS_LABEL: Record<CandidateState['status'], string> = {queued: 'Waiting', running: 'Designing', finalized: 'Finished', failed: 'Failed', stopped: 'Stopped', 'over-budget': 'Out of budget'};

export function AgentRun({designId, input, stale, onShow}: {designId: string; input: StartInput; stale: string[]; onShow: (resultId: string) => void}) {
  const [s, run] = useRun(designId);
  const {running, lanes, ranking, similar, spent, budget, agents, directions, error} = s;
  const critic = run.critic(input.criteria);
  const ids = Object.keys(lanes), order = ranking ? [...ranking.order, ...ids.filter(i => !ranking.order.includes(i))] : ids;
  const designing = running && run.run && running !== 'Planning directions…';

  return (
    <div className="fp-status fp-agents">
      <div className="fp-agent-controls">
        <label><span>Agents</span>
          <select value={agents} disabled={!!running} onChange={e => run.set({agents: Number(e.target.value), directions: []})}>
            {Array.from({length: MAX_BROWSER_CONCURRENCY}, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label><span>Budget</span>
          <select value={budget} disabled={!!running} onChange={e => run.set({budget: Number(e.target.value)})}>
            {[2, 5, 10, 15, 25, 40].map(n => <option key={n} value={n}>${n}</option>)}
          </select>
        </label>
        <label><span>Critic</span>
          <select value={critic ? 'on' : 'off'} disabled={!!running || !input.criteria?.criteria.length} onChange={e => run.set({useCritic: e.target.value === 'on'})}>
            <option value="on">Reviews and ranks</option>
            <option value="off">Off</option>
          </select>
        </label>
        {designing
          ? <button type="button" className="fp-btn-quiet" onClick={() => run.stopAll()}>Stop all</button>
          : <button type="button" className="fp-btn fp-btn-big" disabled={!!running} onClick={() => void run.start(input)}>{ids.length ? 'Generate again' : 'Generate'}</button>}
      </div>
      {agents > 1 && (
        <details className="fp-more" open={directions.length > 0}>
          <summary>Directions{directions.length ? ` · ${directions.length}` : ''}</summary>
          {directions.length === 0 && <p className="fp-small fp-muted">Without directions every agent starts from the same brief. Plan one per agent so they try different structures and lead with different motifs.</p>}
          <ol className="fp-directions">
            {directions.map((d, i) => (
              <li key={i}>
                <textarea rows={2} value={d.concept} aria-label={`Direction ${i + 1}`} disabled={!!running} onChange={e => run.set(x => ({directions: x.directions.map((y, j) => (j === i ? {...y, concept: e.target.value} : y))}))} />
                <span className="fp-small fp-muted">{d.motifIds.length ? `Leads with ${d.motifIds.join(', ')}. ` : ''}{d.why}</span>
              </li>
            ))}
          </ol>
          <div className="fp-row-btns"><button type="button" className="fp-btn-quiet" disabled={!!running} onClick={() => void run.plan(input.words, input.motifs, input.synthesis, input.criteria)}>{directions.length ? 'Plan again' : 'Plan directions'}</button></div>
        </details>
      )}
      {(ids.length > 0 || spent > 0) && <div className="fp-meter" title={`$${spent.toFixed(2)} of $${budget}`}><i style={{width: `${Math.min(100, (spent / budget) * 100)}%`}} /><span>${spent.toFixed(2)} of ${budget}</span></div>}
      {stale.length > 0 && !running && <p className="fp-note">The critic's checklist no longer matches the brief ({stale.join('; ')}). <a href={stepHash(designId, 'moodboard')}>Rewrite it on the Moodboard step</a>, or generate without it.</p>}
      {running && <p className="fp-muted fp-progress">{running}</p>}
      {!input.criteria && !stale.length && !ids.length && input.motifs.length > 0 && <p className="fp-muted fp-small">Tip: write the checklist on the Moodboard step first, so each agent knows what the critic will look for and the critic can rank the results.</p>}
      {error && <p className="fp-note">{error}</p>}
      {ranking && <p className="fp-small">Ranked by the critic ({ranking.method === 'elo' ? 'Elo from sampled pairs' : ranking.method === 'critic score' ? 'critic scores only' : 'every pair, both orders'}, {ranking.comparisons} comparisons{ranking.ties ? `, ${ranking.ties} ties` : ''}){ranking.note ? `: ${ranking.note}` : ''}. It only orders designs that pass the checks; pick the one you want.</p>}
      {ids.length > 0 && (
        <ol className="fp-lanes">
          {order.map(id => {
            const l = lanes[id], rank = ranking ? ranking.order.indexOf(id) + 1 : 0;
            return (
              <li key={id} className={`fp-lane is-${l.state.status}`}>
                <div className="fp-lane-head">
                  {rank > 0 && <b className="fp-rank">#{rank}</b>}
                  <b>{id.replace('cand-', 'Agent ')}</b>
                  <span className="fp-tag">{STATUS_LABEL[l.state.status]}</span>
                  <span className="fp-muted fp-small">{l.state.turn ? `turn ${l.state.turn} · ` : ''}${l.state.costUsd.toFixed(2)}</span>
                  {l.state.status === 'running' || l.state.status === 'queued' ? <button type="button" className="fp-x" aria-label={`Stop ${id}`} onClick={() => run.stop(id)}>■</button> : null}
                </div>
                {l.direction && <p className="fp-small fp-muted">{l.direction.concept}</p>}
                <div className="fp-lane-body">
                  {l.image && <img src={l.image} alt={`${id}'s latest render`} />}
                  <div>
                    {l.check && l.state.status !== 'finalized' && <p className={'fp-small' + (l.check.startsWith('VALID') ? '' : ' fp-fail')}>{l.check}</p>}
                    <p className="fp-small">{l.note}</p>
                    {l.critic && <p className="fp-small fp-muted">{l.critic}</p>}
                    {similar?.[id] !== undefined && <p className="fp-small fp-muted">Likeness to the moodboard (image vectors): {similar[id].toFixed(2)}</p>}
                    {l.resultId && <div className="fp-row-btns"><button type="button" className="fp-btn-quiet" onClick={() => onShow(l.resultId!)}>Open the design</button></div>}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
