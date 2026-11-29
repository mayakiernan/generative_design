import {Viewer} from './Viewer';
import {fmt} from './data';
import {qaOf, qaPassed, type Design, type Draft} from './flow';

export interface ReviewItem { key: string; name: string; author: string; draft: Draft; design: Design | null }

/**
 * The designs saved for review this season, side by side so the team sees each one whole, with what
 * is known about it and a vote. The design with the most votes is the team pick and goes to the factory.
 */
export function TeamReview({season, items, onVote, onSend, onOpen}: {
  season: string;
  items: ReviewItem[];
  onVote: (key: string) => void;
  onSend: (key: string) => void;
  onOpen: (key: string) => void;
}) {
  const votes = (it: ReviewItem) => (it.draft.votes ?? 0) + (it.draft.voted ? 1 : 0);
  const pick = items.length ? items.reduce((a, b) => (votes(b) > votes(a) ? b : a)) : null;
  return (
    <main className="br">
      <div className="br-head">
        <h1>Team review · {season}</h1>
        <span>Vote for the ones to take forward</span>
      </div>
      {!items.length && <p className="br-empty">Nothing is saved for review yet. Save a design from its manufacturability page.</p>}
      <div className="br-grid">
        {items.map(it => {
          const d = it.design;
          const tests = d ? qaOf(d.m, d.ev, !!it.draft.qaFixed) : [];
          const qaRun = it.draft.qaDone ? qaPassed(tests) : tests.some(t => t.status === 'fail') ? false : null;
          return (
            <article key={it.key} className={'br-card' + (it === pick && votes(it) > 0 ? ' br-pick' : '')}>
              <div className="br-card-head">
                <div>
                  <h2>{it.name}</h2>
                  <span>By {it.author}{d ? ' · ' + fmt(Math.round(Number(d.m.capacity_ml)), 'mL') + ' · double wall' : ''}</span>
                </div>
                {it === pick && votes(it) > 0 && <span className="br-chip br-good">Team pick</span>}
              </div>
              <div className="br-view">{d ? <Viewer prof={d.prof} cfg={d.p} section={false} cap thread="outer" /> : <p>Loading</p>}</div>
              {d && (
                <div className="br-checks">
                  <span className={'br-chip ' + (d.ev.canMake ? 'br-good' : 'br-bad')}>{d.ev.canMake ? 'Can be made' : 'Can’t be made'}</span>
                  <span className={'br-chip ' + (qaRun === null ? 'br-wait' : qaRun ? 'br-good' : 'br-bad')}>{qaRun === null ? 'QA not checked' : qaRun ? 'QA passed' + (it.draft.qaFixed ? ' · 1 fix' : '') : 'QA failing'}</span>
                </div>
              )}
              <div className="br-foot">
                <span>{votes(it)} {votes(it) === 1 ? 'vote' : 'votes'}</span>
                <span>
                  <button type="button" onClick={() => onOpen(it.key)}>Open</button>
                  <button type="button" aria-pressed={!!it.draft.voted} className={it.draft.voted ? 'on' : ''} onClick={() => onVote(it.key)}>{it.draft.voted ? 'Voted' : 'Vote'}</button>
                </span>
              </div>
            </article>
          );
        })}
      </div>
      {pick && (
        <button type="button" className="br-send" onClick={() => onSend(pick.key)}>
          Send {pick.name} to factory <span aria-hidden="true">↗</span>
        </button>
      )}
    </main>
  );
}
