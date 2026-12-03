/**
 * Every stool you have started, newest first, with a card to start a new one. A card shows the picked design (or
 * the best ranked, or the latest), or the first moodboard picture before there are designs.
 */
import {useEffect, useState} from 'react';
import {constraintsLine, createDesign, deleteDesign, loadImages, nameOf, storageWorks, useDesigns, type StoolDesign} from '../designs';
import {dropRun, useRunning} from '../runs';
import {go, stepHash} from './nav';
import {when} from './util';

function cover(d: StoolDesign) {
  const r = d.results.find(x => x.id === d.picked) ?? [...d.results].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || b.at - a.at)[0];
  return r?.preview ? `data:image/jpeg;base64,${r.preview}` : null;
}

function Card({d, running}: {d: StoolDesign; running: boolean}) {
  const designed = cover(d), first = d.moodboard.images[0]?.id;
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => {
    if (designed || !first) { setPicture(null); return; }
    let url: string | null = null, live = true;
    void loadImages(d.id).then(b => { if (live && b[first]) { url = URL.createObjectURL(b[first]); setPicture(url); } });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [d.id, designed, first]);
  const img = designed ?? picture;
  const n = d.results.length;
  const remove = () => {
    if (!confirm(`Delete ${nameOf(d)}${n ? ` and its ${n} design${n === 1 ? '' : 's'}` : ''}? This cannot be undone.`)) return;
    dropRun(d.id);
    void deleteDesign(d.id);
  };
  return (
    <div className="fp-card">
      <a className="fp-card-link" href={stepHash(d.id, d.step)}>
        <div className={'fp-card-img' + (designed ? '' : ' is-mood')}>{img ? <img src={img} alt="" /> : <span>No pictures yet</span>}</div>
        <div className="fp-card-body">
          <b>{nameOf(d)}</b>
          <span className="fp-small fp-muted">{constraintsLine(d.inputs)}</span>
          <span className="fp-card-foot fp-small">
            <span>{running ? 'Designing…' : n ? `${n} design${n === 1 ? '' : 's'}${d.picked ? ' · picked' : ''}` : 'No designs yet'}</span>
            <span className="fp-muted">{when(d.updated)}</span>
          </span>
        </div>
      </a>
      <button type="button" className="fp-card-del" aria-label={`Delete ${nameOf(d)}`} onClick={remove}>×</button>
    </div>
  );
}

export function Home() {
  const designs = useDesigns(), running = useRunning();
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true);
    try { const d = await createDesign(); go(stepHash(d.id, 'constraints')); } finally { setBusy(false); }
  }
  return (
    <>
      <header className="fp-head">
        <h1>Stools</h1>
        <p>One sheet of plywood, slots and wedges, no glue. Set the constraints, add a moodboard, and generate designs you can cut.</p>
      </header>
      {designs && !storageWorks() && <p className="fp-note">This browser is not keeping stools between visits (its storage is blocked), so they last only until the page closes.</p>}
      <ul className="fp-home">
        <li>
          <button type="button" className="fp-card fp-card-new" disabled={busy || !designs} onClick={() => void add()}>
            <span className="fp-plus" aria-hidden="true">+</span>
            <b>New stool</b>
          </button>
        </li>
        {designs?.map(d => <li key={d.id}><Card d={d} running={running.has(d.id)} /></li>)}
      </ul>
    </>
  );
}
