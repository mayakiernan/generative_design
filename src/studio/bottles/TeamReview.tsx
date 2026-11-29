import {useEffect, useMemo, useRef, useState} from 'react';
import type {Rulebook} from './vendor/model.mjs';
import {Viewer} from './Viewer';
import {fmt, plain, unitCostOf, FAMILY} from './data';
import {changeOf, money, qaSummary, type Design, type Draft} from './flow';

export interface ReviewItem { key: string; name: string; author: string; draft: Draft; design: Design | null }

/**
 * The designs saved for review this season, side by side so the team sees each one whole, with what
 * is known about it and a vote; the design with the most votes is marked the team pick. Opening a
 * design shows the 3D render alongside size, unit cost, tooling, and the factory handoff.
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
  const previewPress = useRef<{x: number; y: number; dragged: boolean} | null>(null);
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
                  <h2>{d ? <button className="br-card-title" type="button" onClick={() => setOpen(it.key)}>{it.name}</button> : it.name}</h2>
                  <span>By {it.author}{d ? ' · ' + fmt(Math.round(Number(d.m.capacity_ml)), 'mL') + ' · double wall' : ''}</span>
                </div>
                {it === pick && votes(it) > 0 && <span className="br-chip br-good">Team pick</span>}
              </div>
              {d ? (
                <div className="br-view" role="button" tabIndex={0} aria-label={'Open ' + it.name}
                  onPointerDownCapture={event => { previewPress.current = {x: event.clientX, y: event.clientY, dragged: false}; }}
                  onPointerMoveCapture={event => {
                    const press = previewPress.current;
                    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) press.dragged = true;
                  }}
                  onPointerCancel={() => { previewPress.current = null; }}
                  onClick={() => {
                    const dragged = previewPress.current?.dragged;
                    previewPress.current = null;
                    if (!dragged) setOpen(it.key);
                  }}
                  onKeyDown={event => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    setOpen(it.key);
                  }}>
                  <Viewer prof={d.prof} cfg={d.p} section={false} cap thread="outer" />
                </div>
              ) : <div className="br-view"><p>Loading</p></div>}
              {d && (
                <div className="br-checks">
                  <span className={'br-chip ' + (d.ev.canMake ? 'br-good' : 'br-bad')}>{d.ev.canMake ? 'Can be made' : 'Can’t be made'}</span>
                  <span className={'br-chip ' + (qa.allPassed ? 'br-good' : qa.failed ? 'br-bad' : 'br-wait')}>{qa.label}</span>
                  {change && <span className="br-chip br-change" title="Changed after the QA heat test">Changed in QA</span>}
                </div>
              )}
              <div className="br-foot">
                <TeamVotes name={it.name} count={votes(it)} voted={!!it.draft.voted} onVote={() => onVote(it.key)} />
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

function TeamVotes({name, count, voted, onVote}: {name: string; count: number; voted: boolean; onVote: () => void}) {
  return (
    <button type="button" className="br-votes" aria-pressed={voted}
      aria-label={`Team votes for ${name}, ${count} ${count === 1 ? 'vote' : 'votes'}`}
      title={voted ? 'Remove your vote' : 'Cast your vote'} onClick={onVote}>
      <span className="br-vote-dots" aria-hidden="true">
        {Array.from({length: Math.max(1, count)}, (_, index) => (
          <i key={index} className={count ? 'filled' : undefined} />
        ))}
      </span>
      Team votes
    </button>
  );
}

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
        </div>

        <div className="bs-fit-details br-sheet-side">
          <div className="br-sheet-title">
            <h2>{item.name}</h2>
            <span>By {item.author}</span>
            <TeamVotes name={item.name} count={votes} voted={!!item.draft.voted} onVote={onVote} />
            <div className="br-checks">
              <span className={'br-chip ' + (ev.canMake ? 'br-good' : 'br-bad')}>{ev.canMake ? 'Can be made' : 'Can’t be made'}</span>
              <span className={'br-chip ' + (qa.allPassed ? 'br-good' : qa.failed ? 'br-bad' : 'br-wait')}>{qa.label}</span>
              {change && <span className="br-chip br-change">Changed in QA · {change.toLowerCase()}</span>}
            </div>
          </div>

          <details className="br-sheet-block">
            <summary>Dimensions <span aria-hidden="true">↓</span></summary>
            <dl className="br-sheet-facts">
              <dt>Capacity</dt><dd>{fmt(Math.round(Number(m.capacity_ml)), 'mL')}</dd>
              <dt>Height</dt><dd>{fmt(Math.round(Number(m.height_mm)), 'mm')}</dd>
              <dt>Diameter</dt><dd>{fmt(Math.round(Number(m.max_d_mm)), 'mm')}</dd>
              <dt>Mouth</dt><dd>{fmt(Math.round(Number(m.mouth_id_mm)), 'mm')} · {FAMILY[m.mouth_family] ?? m.mouth_family}</dd>
              <dt>Walls</dt><dd>{p.wall === 'double' ? `Double · ${Number(p.gap_mm).toFixed(1)} mm vacuum gap` : 'Single'}</dd>
            </dl>
          </details>

          <section className="br-sheet-block">
            <h3>Estimated cost per unit</h3>
            {cost ? <>
              <p className="br-sheet-big">{money(cost.lo)}–{money(cost.hi).slice(1)}</p>
              <p className="br-sheet-note">From the 6 closest bottles on the market. Rough estimate.</p>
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
            <button type="button" onClick={onSend}>{item.draft.sentAt ? 'Sent · see tech pack' : 'Send to factory'} <span aria-hidden="true">↗</span></button>
          </div>
        </div>
      </div>
    </div>
  );
}
