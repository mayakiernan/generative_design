import {useEffect, useMemo, useRef, useState} from 'react';
import type {Rulebook} from './vendor/model.mjs';
import {Viewer} from './Viewer';
import {fmt, plain, unitCostOf, FAMILY} from './data';
import {changeOf, money, qaSummary, type Design, type Draft} from './flow';

export interface ReviewItem { key: string; name: string; author: string; draft: Draft; design: Design | null }

/**
 * The designs saved for review this season, side by side so the team sees each one whole, with what
 * is known about it and a vote; the design with the most votes is marked the team pick. Opening a
 * design shows it simply: the render and the render in a room, and beside them its size, cost per
 * unit and tooling, with the way to the factory.
 */
export function TeamReview({season, items, book, onVote, onSend, onEdit}: {
  season: string;
  items: ReviewItem[];
  book: Rulebook | null;
  onVote: (key: string) => void;
  onSend: (key: string) => void;
  onEdit: (key: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const votes = (it: ReviewItem) => (it.draft.votes ?? 0) + (it.draft.voted ? 1 : 0);
  const pick = items.length ? items.reduce((a, b) => (votes(b) > votes(a) ? b : a)) : null;
  const shown = items.find(it => it.key === open && it.design);
  return (
    <main className="br">
      <div className="br-head">
        <h1>Team review · {season}</h1>
      </div>
      {!items.length && <p className="br-empty">Nothing is saved for review yet. Save a design from its manufacturability page.</p>}
      <div className="br-grid">
        {items.map(it => {
          const d = it.design;
          const qa = qaSummary(it.draft);
          const change = changeOf(it.draft);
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
                  <span className={'br-chip ' + (qa.allPassed ? 'br-good' : qa.failed ? 'br-bad' : 'br-wait')}>{qa.label}</span>
                  {change && <span className="br-chip br-change" title="Changed after the QA heat test">Changed in QA</span>}
                </div>
              )}
              <div className="br-foot">
                <span>{votes(it)} {votes(it) === 1 ? 'vote' : 'votes'}</span>
                <span>
                  <button type="button" onClick={() => setOpen(it.key)} disabled={!d}>Open</button>
                  <button type="button" aria-pressed={!!it.draft.voted} className={it.draft.voted ? 'on' : ''} onClick={() => onVote(it.key)}>{it.draft.voted ? 'Voted' : 'Vote'}</button>
                </span>
              </div>
            </article>
          );
        })}
      </div>
      {shown && <ReviewSheet item={shown} book={book} votes={votes(shown)} onClose={() => setOpen(null)}
        onVote={() => onVote(shown.key)} onSend={() => onSend(shown.key)} onEdit={() => onEdit(shown.key)} />}
    </main>
  );
}

/** One design, simply: on the left the render and the render in a room; on the right size, cost, tooling and the factory. */
function ReviewSheet({item, book, votes, onClose, onVote, onSend, onEdit}: {
  item: ReviewItem; book: Rulebook | null; votes: number;
  onClose: () => void; onVote: () => void; onSend: () => void; onEdit: () => void;
}) {
  const d = item.design!;
  const {p, m, ev} = d;
  const cost = useMemo(() => (book ? unitCostOf(d, book) : null), [d, book]);
  const qa = qaSummary(item.draft);
  const change = changeOf(item.draft);
  const toolingFails = ev.rules.filter(r => r.rule.tier === 'tooling' && !r.ok);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    box.current?.focus();
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);

  return (
    <div className="pd br-sheet" role="dialog" aria-modal="true" aria-label={item.name} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pd-card" ref={box} tabIndex={-1}>
        <button type="button" className="pd-close" aria-label="Close" onClick={onClose}>×</button>
        <div className="br-sheet-views">
          <figure>
            <Viewer prof={d.prof} cfg={p} section={false} cap thread="outer" />
            <figcaption>3D</figcaption>
          </figure>
          <figure>
            <Viewer prof={d.prof} cfg={p} section={false} cap thread="outer" setting="scene" />
            <figcaption>In a room</figcaption>
          </figure>
        </div>

        <div className="bs-fit-details br-sheet-side">
          <div className="br-sheet-title">
            <h2>{item.name}</h2>
            <span>By {item.author} · {votes} {votes === 1 ? 'vote' : 'votes'}</span>
            <div className="br-checks">
              <span className={'br-chip ' + (ev.canMake ? 'br-good' : 'br-bad')}>{ev.canMake ? 'Can be made' : 'Can’t be made'}</span>
              <span className={'br-chip ' + (qa.allPassed ? 'br-good' : qa.failed ? 'br-bad' : 'br-wait')}>{qa.label}</span>
              {change && <span className="br-chip br-change">Changed in QA · {change.toLowerCase()}</span>}
            </div>
          </div>

          <section className="br-sheet-block">
            <h3>Dimensions</h3>
            <dl className="br-sheet-facts">
              <dt>Capacity</dt><dd>{fmt(Math.round(Number(m.capacity_ml)), 'mL')}</dd>
              <dt>Height</dt><dd>{fmt(Math.round(Number(m.height_mm)), 'mm')}</dd>
              <dt>Diameter</dt><dd>{fmt(Math.round(Number(m.max_d_mm)), 'mm')}</dd>
              <dt>Mouth</dt><dd>{fmt(Math.round(Number(m.mouth_id_mm)), 'mm')} · {FAMILY[m.mouth_family] ?? m.mouth_family}</dd>
              <dt>Walls</dt><dd>{p.wall === 'double' ? `Double · ${Number(p.gap_mm).toFixed(1)} mm vacuum gap` : 'Single'}</dd>
            </dl>
          </section>

          <section className="br-sheet-block">
            <h3>Estimated cost per unit</h3>
            {cost ? <>
              <p className="br-sheet-big">{money(cost.lo)}–{money(cost.hi).slice(1)}</p>
              <p className="br-sheet-note">From the {cost.comps.length} closest bottles on the market. Rough estimate, not a quote.</p>
            </> : <p className="br-sheet-note">Loading the market</p>}
          </section>

          <section className="br-sheet-block">
            <h3>Tooling needs</h3>
            <ul className="br-sheet-list">
              <li><b>Body die</b><span>New, for this shape</span></li>
              <li><b>Lid</b><span>{ev.fails.tooling.length ? 'New lid needed' : 'Existing lid fits'}</span></li>
              {toolingFails.map(({rule, value}) => <li key={rule.id} className="bad"><b>{rule.name}</b><span>{plain(rule, value)}</span></li>)}
            </ul>
          </section>

          <div className="bs-fit-actions br-sheet-actions">
            <button type="button" onClick={onEdit}>Edit design <span aria-hidden="true">←</span></button>
            <button type="button" aria-pressed={!!item.draft.voted} onClick={onVote}>{item.draft.voted ? 'Voted' : 'Vote'} <span aria-hidden="true">{item.draft.voted ? '✓' : '+'}</span></button>
            <button type="button" onClick={onSend}>{item.draft.sentAt ? 'Sent · see tech pack' : 'Send to factory'} <span aria-hidden="true">↗</span></button>
          </div>
        </div>
      </div>
    </div>
  );
}
