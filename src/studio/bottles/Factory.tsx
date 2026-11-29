import type {Rulebook} from './vendor/model.mjs';
import {money, type Design, type Draft} from './flow';
import {unitCostOf} from './data';
import {profilePath} from './QAReport';

export interface FactoryRow { key: string; name: string; season: string; author: string; draft: Draft; design: Design | null }

const STEPS = ['Sent', 'Quote', 'Tooling', 'T1', 'T2'];

// Two placeholder rows from other seasons, so the later steps have something to show. Marked as examples.
const EXAMPLES: {name: string; season: string; at: number; latest: string; path: string}[] = [
  {name: 'Pebble', season: 'Spring 2029 · Japan', at: 3, latest: 'T1 measured · 2 issues',
    path: 'M40 40 h20 v14 q22 10 22 44 v84 q0 8 -8 8 h-48 q-8 0 -8 -8 v-84 q0 -34 22 -44 z'},
  {name: 'Column', season: 'Summer ’29 · India', at: 2, latest: 'Tooling under way',
    path: 'M41 12 h18 v16 q12 6 12 20 v134 q0 6 -6 6 h-30 q-6 0 -6 -6 v-134 q0 -14 12 -20 z'},
];

/** Where a concept is between sending and second samples: one dot per step, all on one line. */
function Track({at}: {at: number}) {
  return (
    <ol className="bf-track" aria-label={'Stage: ' + STEPS[at]}>
      {STEPS.map((s, i) => (
        <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}><i aria-hidden="true" /><b>{s}</b></li>
      ))}
    </ol>
  );
}

/**
 * Tech packs sent to the factory, across every season. After sending, the quote comes back (the
 * same estimated cost per unit as the design space and team review) for the team to approve;
 * approval moves it on to tooling.
 */
export function Factory({rows, book, back, onBack, onApprove, onOpen, logo}: {
  rows: FactoryRow[];
  book: Rulebook | null;
  /** Where the back button returns to, in words. */
  back: string;
  onBack: () => void;
  onApprove: (key: string) => void;
  onOpen: (key: string) => void;
  logo: React.ReactNode;
}) {
  return (
    <div className="bf">
      <header className="bp-header bf-top">
        {logo}
        <button type="button" className="bp-season-back" onClick={onBack}><span aria-hidden="true">↖</span>{back}</button>
      </header>
      <div className="bp-hero"><h1>Factory</h1></div>
      <main className="bf-list">
        <div className="bf-row bf-labels" aria-hidden="true"><span /><span>Concept</span><span>Stage</span><span>Latest</span></div>
        {!rows.length && <p className="bf-empty">Nothing sent yet. Send a design from team review to see it here.</p>}
        {rows.map(r => {
          const approved = !!r.draft.approved;
          const quote = r.design && book ? unitCostOf(r.design, book) : null;
          return (
            <div key={r.key} className="bf-row">
              <svg className="bf-shape" viewBox="0 0 100 200" aria-hidden="true">{r.design && <path d={profilePath(r.design.prof, 100, 200)} />}</svg>
              <span className="bf-name">
                <button type="button" onClick={() => onOpen(r.key)}>{r.name}</button>
                <small>{r.season} · By {r.author}</small>
              </span>
              <Track at={approved ? 2 : 1} />
              <span className="bf-latest">
                {approved ? <span>Quote approved · tooling next</span> : <>
                  <span>Quote in{quote ? <> · <b>{money(quote.lo)}–{money(quote.hi).slice(1)}</b> a unit</> : ''}</span>
                  <button type="button" className="bf-approve" onClick={() => onApprove(r.key)}>Approve quote <span aria-hidden="true">↗</span></button>
                </>}
              </span>
            </div>
          );
        })}
        {EXAMPLES.map(x => (
          <div key={x.name} className="bf-row bf-example">
            <svg className="bf-shape" viewBox="0 0 100 200" aria-hidden="true"><path d={x.path} /></svg>
            <span className="bf-name"><span>{x.name}</span><small>{x.season} <em>Example</em></small></span>
            <Track at={x.at} />
            <span className="bf-latest"><span>{x.latest}</span></span>
          </div>
        ))}
      </main>
    </div>
  );
}
