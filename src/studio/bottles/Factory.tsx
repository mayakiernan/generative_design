import {costOf, money, type Design, type Draft} from './flow';
import {profilePath} from './QAReport';

export interface FactoryRow { key: string; name: string; season: string; author: string; draft: Draft; design: Design | null }

const STEPS = ['Sent', 'Quote', 'Tooling', 'T1', 'T2'];

// Two placeholder rows from other seasons, so the later steps have something to show. Marked as examples.
const EXAMPLES: {name: string; season: string; at: number; latest: string}[] = [
  {name: 'Pebble', season: 'Spring 2029 · Japan', at: 3, latest: 'T1 measured · 2 issues'},
  {name: 'Column', season: 'Summer ’29 · India', at: 2, latest: 'Tooling under way'},
];

function Track({at}: {at: number}) {
  return (
    <span className="bf-track" role="img" aria-label={'Stage: ' + STEPS[at]}>
      {STEPS.map((s, i) => (
        <span key={s} className={i < at ? 'done' : i === at ? 'now' : ''}><i /><b>{s}</b></span>
      ))}
    </span>
  );
}

/**
 * Tech packs sent to the factory, across every season. After sending, the quote comes back (a
 * placeholder from the cost estimate) for the team to approve; approval moves it on to tooling.
 */
export function Factory({rows, onApprove, onOpen, logo}: {rows: FactoryRow[]; onApprove: (key: string) => void; onOpen: (key: string) => void; logo: React.ReactNode}) {
  return (
    <div className="bf">
      <header className="bp-header">{logo}</header>
      <div className="bp-hero"><h1>Factory</h1></div>
      <main className="bf-list">
        <div className="bf-row bf-labels" aria-hidden="true"><span /><span>Concept</span><span>Sent · Quote · Tooling · T1 · T2</span><span>Latest</span></div>
        {!rows.length && <p className="bf-empty">Nothing sent yet. A tech pack sent from team review shows up here.</p>}
        {rows.map(r => {
          const approved = !!r.draft.approved;
          const quote = r.design ? costOf(r.design.m, r.design.ev) : null;
          return (
            <div key={r.key} className="bf-row">
              <svg width="44" height="88" viewBox="0 0 100 200" aria-hidden="true">{r.design && <path d={profilePath(r.design.prof, 100, 200)} fill="#EDD1E5" stroke="#171417" strokeWidth="2" />}</svg>
              <span className="bf-name">
                <button type="button" onClick={() => onOpen(r.key)}>{r.name}</button>
                <small>{r.season} · By {r.author}</small>
              </span>
              <Track at={approved ? 2 : 1} />
              <span className="bf-latest">
                {approved ? 'Quote approved · tooling next' : quote ? `Quote in · ${money((quote.lo + quote.hi) / 2)} a unit` : 'Quote in'}
                {!approved && <button type="button" className="bf-approve" onClick={() => onApprove(r.key)}>Approve quote</button>}
              </span>
            </div>
          );
        })}
        {EXAMPLES.map(x => (
          <div key={x.name} className="bf-row bf-example">
            <span aria-hidden="true" />
            <span className="bf-name"><span>{x.name}</span><small>{x.season} · example</small></span>
            <Track at={x.at} />
            <span className="bf-latest">{x.latest}</span>
          </div>
        ))}
      </main>
    </div>
  );
}
