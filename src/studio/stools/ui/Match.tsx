/**
 * Match: a like-for-like replica of one picture. On the Moodboard step you add the picture and Claude traces it (the
 * top's outline from above, each leg's silhouette and where it stands); on the Generate step the replica is fitted to
 * the sheet, the machine and the load, checked like any design, and saved with the designs, next to its picture and
 * a plain list of what is as traced and what had to change.
 *
 * The trace and the build keep going if you move to another step: their state lives here, outside the components.
 */
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {Brief} from '../../../flatpack/brief';
import {legWidths} from '../../../flatpack/match';
import type {StoolRead} from '../../../flatpack/stoolRead';
import {loadMatchPicture, nameOf, setMatchPicture, updateDesign, type MatchNote, type StoolDesign} from '../designs';
import {buildReplica, traceStool, type MatchOutcome} from '../match';
import {ingestImage} from '../store';
import {go, stepHash} from './nav';

// ---- work that outlives the step ---------------------------------------------------------------------------------

type Work = {tracing?: boolean; building?: string; error?: string; last?: MatchOutcome};
const work = new Map<string, Work>(), listeners = new Set<() => void>();
const setWork = (id: string, w: Work) => { work.set(id, w); for (const l of listeners) l(); };
const useWork = (id: string) => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, () => work.get(id) ?? EMPTY);
const EMPTY: Work = {};

/** Trace a picture; the answer is kept only if that picture is still the one to copy. */
async function trace(designId: string, pictureId: string, blob: Blob) {
  setWork(designId, {tracing: true});
  try {
    const {read, cost} = await traceStool(blob);
    updateDesign(designId, x => (x.match?.pictureId === pictureId ? {...x, match: {...x.match, read, cost, at: Date.now()}} : x));
    setWork(designId, {});
  } catch (e) { setWork(designId, {error: `Could not trace the picture: ${e instanceof Error ? e.message : String(e)}`}); }
}

function usePicture(d: StoolDesign): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const id = d.match?.pictureId;
  useEffect(() => {
    if (!id) { setUrl(null); return; }
    let live = true, made: string | null = null;
    void loadMatchPicture(d.id, id).then(b => { if (live && b) { made = URL.createObjectURL(b); setUrl(made); } });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [d.id, id]);
  return url;
}

// ---- Moodboard step: the picture -------------------------------------------------------------------------------

export function MatchPicture({d}: {d: StoolDesign}) {
  const w = useWork(d.id), url = usePicture(d), file = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  async function add(files: FileList | null) {
    const f = Array.from(files ?? []).find(x => x.type.startsWith('image/'));
    if (!f) return;
    try {
      const {image, blob} = await ingestImage(f);
      await setMatchPicture(d.id, image.id, blob);
      updateDesign(d.id, x => ({...x, match: {pictureId: image.id, name: image.name, w: image.w, h: image.h, read: null, cost: null, at: Date.now()}}));
      void trace(d.id, image.id, blob);
    } catch { setWork(d.id, {error: `${f.name} could not be read as a picture`}); }
  }
  const again = async () => { if (!d.match) return; const id = d.match.pictureId, b = await loadMatchPicture(d.id, id); if (b) void trace(d.id, id, b); };
  const m = d.match;
  return (
    <div className="fp-field"><span>The stool to copy</span>
      <div className={'fp-drop fp-match-drop' + (drag ? ' is-over' : '')} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); void add(e.dataTransfer.files); }}>
        {url ? (
          <button type="button" className="fp-match-pic" onClick={() => file.current?.click()} title="Use a different picture"><img src={url} alt={m?.name ?? ''} /></button>
        ) : (
          <button type="button" className="fp-drop-empty" onClick={() => file.current?.click()}><strong>Add a picture</strong><span>One photo of the stool, drop it here or choose a file</span></button>
        )}
        <input ref={file} type="file" accept="image/*" hidden onChange={e => { void add(e.target.files); e.target.value = ''; }} />
      </div>
      {w.tracing ? <p className="fp-small fp-progress">Tracing the picture… (about 40 s)</p>
        : w.error ? <p className="fp-note">{w.error}</p>
        : m?.read ? <p className="fp-small fp-muted">Traced: {m.read.legs.length} leg{m.read.legs.length === 1 ? '' : 's'}{m.cost !== null ? ` · $${m.cost.toFixed(2)}` : ''}. <button type="button" className="fp-link" onClick={() => void again()}>Trace again</button></p>
        : m ? <p className="fp-small fp-muted"><button type="button" className="fp-link" onClick={() => void again()}>Trace it</button></p>
        : <p className="fp-small fp-muted">Claude traces the top, each leg and where it stands; Generate builds the closest replica your sheet, machine and load allow, and says what had to change.</p>}
    </div>
  );
}

/** The trace, drawn: the top from above with each leg where it stands, and each leg's silhouette. */
function TraceDrawing({read}: {read: StoolRead}) {
  const top = read.top.outline, ys = top.map(q => q[1]), h = Math.max(...ys) - Math.min(...ys), pad = 0.06;
  const path = (l: [number, number][], fy: (y: number) => number) => `M${l.map(([x, y]) => `${x.toFixed(3)} ${fy(y).toFixed(3)}`).join('L')}Z`;
  return (
    <div className="fp-trace">
      <figure>
        <svg viewBox={`${-0.5 - pad} ${-h / 2 - pad} ${1 + 2 * pad} ${h + 2 * pad}`} aria-label="The top from above, with the legs">
          <path className="fp-trace-top" d={path(top, y => -y)} />
          {read.legs.map((l, i) => {
            const a = (l.angle * Math.PI) / 180, w = legWidths(l.outline).top / 2, dx = Math.cos(a) * w, dy = Math.sin(a) * w;
            return <g key={i}><line className="fp-trace-leg" x1={l.x - dx} y1={-(l.y - dy)} x2={l.x + dx} y2={-(l.y + dy)} /><text x={l.x} y={-l.y - 0.035} textAnchor="middle">{i + 1}</text></g>;
          })}
        </svg>
        <figcaption>From above</figcaption>
      </figure>
      {read.legs.map((l, i) => {
        const us = l.outline.map(q => q[0]), u0 = Math.min(...us), u1 = Math.max(...us), k = 1 / read.proportions.height;
        return (
          <figure key={i}>
            <svg viewBox={`${u0 - 0.05} ${-k - 0.05} ${u1 - u0 + 0.1} ${k + 0.1}`} aria-label={`Leg ${i + 1} seen face on`}>
              <path className="fp-trace-top" d={path(l.outline.map(([u, v]) => [u, v * k]), y => -y)} />
            </svg>
            <figcaption>Leg {i + 1}, {Math.round(l.angle)}°</figcaption>
          </figure>
        );
      })}
    </div>
  );
}

export function MatchTrace({d}: {d: StoolDesign}) {
  const url = usePicture(d), w = useWork(d.id), read = d.match?.read;
  if (!d.match) return <p className="fp-muted fp-small">Add a picture of the stool you want. Claude traces it here, so you can check the trace before building.</p>;
  return (
    <div className="fp-match">
      <div className="fp-match-ref">{url && <img src={url} alt={d.match.name} />}</div>
      {read ? (
        <>
          {!read.isStool && <p className="fp-note">This does not look like a stool or small table; the replica may not make sense.</p>}
          <TraceDrawing read={read} />
          <p className="fp-small">{read.summary}</p>
          <details className="fp-more">
            <summary>What Claude traced</summary>
            <ul>
              <li>Top: {read.top.note} About {Math.round(read.top.thickness * read.proportions.heightMm)} mm thick, edge {read.top.edge}.</li>
              {read.legs.map((l, i) => <li key={i}>Leg {i + 1}: {l.note}</li>)}
              <li>Height about {Math.round(read.proportions.heightMm)} mm, {read.proportions.height.toFixed(2)} × the top’s length.</li>
              {read.material.wood && <li>{read.material.wood}{read.material.finish ? `, ${read.material.finish}` : ''}.</li>}
              {read.features.map((f, i) => <li key={`f${i}`}>{f}</li>)}
            </ul>
          </details>
        </>
      ) : <p className="fp-muted fp-small">{w.tracing ? 'Tracing…' : w.error ?? 'Not traced yet.'}</p>}
    </div>
  );
}

// ---- Generate step: the replica ---------------------------------------------------------------------------------

export function MatchRun({d, brief}: {d: StoolDesign; brief: Brief}) {
  const w = useWork(d.id), read = d.match?.read;
  async function build() {
    if (!d.match?.read) return;
    const picture = await loadMatchPicture(d.id, d.match.pictureId);
    if (!picture) { setWork(d.id, {error: 'The picture is no longer in this browser; add it again on the Moodboard step.'}); return; }
    setWork(d.id, {building: 'Starting…'});
    try {
      const out = await buildReplica({brief, read: d.match.read, title: nameOf(d), picture, onProgress: (n, label) => setWork(d.id, {building: `Try ${n + 1}: ${label}`})});
      setWork(d.id, {last: out});
      if (out.result) {
        const r = out.result;
        updateDesign(d.id, x => ({...x, results: [...x.results, r]}));
        go(stepHash(d.id, 'generate', r.id));
      }
    } catch (e) { setWork(d.id, {error: `Could not build the replica: ${e instanceof Error ? e.message : String(e)}`}); }
  }
  const failed = w.last && !w.last.result ? w.last : null;
  return (
    <div className="fp-status">
      <h3 className="fp-label">Match</h3>
      {!read ? <p className="fp-small">Add the picture to copy on the <a href={stepHash(d.id, 'moodboard')}>Moodboard step</a> (Match), then build its replica here.</p> : (
        <>
          <p className="fp-small">The closest replica of the traced picture that your sheet, machine and load allow. It takes a few seconds and no Claude calls.</p>
          <div className="fp-row-btns"><button type="button" className="fp-btn fp-btn-big" disabled={!!w.building || !!w.tracing} onClick={() => void build()}>{w.building ? 'Building…' : 'Build the replica'}</button></div>
          {w.building && <p className="fp-small fp-progress">{w.building}</p>}
        </>
      )}
      {w.error && <p className="fp-note">{w.error}</p>}
      {failed && (
        <div className="fp-match-fail">
          <p className="fp-fail"><b>No replica passed every check.</b> The closest, {failed.fit.chosen.label}, still fails: {failed.fit.text.split('\n')[0].replace(/^NOT VALID: /, '')}.</p>
          <ul className="fp-small">{failed.notes.changed.slice(0, 6).map((c, i) => <li key={i}>{c}</li>)}</ul>
          <p className="fp-small fp-muted">A bigger sheet, the CNC router (1/2 in) or a lighter load gives it more room.</p>
        </div>
      )}
    </div>
  );
}

/** A Match replica's header on its design page: the picture next to the replica, and what changed. */
export function MatchCompare({preview, note}: {preview: string | null; note: MatchNote}) {
  return (
    <div className="fp-compare">
      <figure>{note.reference ? <img src={`data:image/jpeg;base64,${note.reference}`} alt="The picture" /> : <div className="fp-view-empty">No picture kept</div>}<figcaption>The picture</figcaption></figure>
      <figure>{preview ? <img src={`data:image/jpeg;base64,${preview}`} alt="The replica" /> : null}<figcaption>The replica</figcaption></figure>
      <div className="fp-compare-notes">
        <h3 className="fp-label">As traced</h3>
        <ul>{note.matched.map((m, i) => <li key={i}>{m}</li>)}</ul>
        <h3 className="fp-label">Changed to build it</h3>
        <ul>{note.changed.map((c, i) => <li key={i}>{c}</li>)}</ul>
      </div>
      {note.sheet?.length ? (
        <details className="fp-more fp-compare-sheet">
          <summary>What flat sheet changes on any replica · {note.sheet.length}</summary>
          <ul>{note.sheet.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </details>
      ) : null}
    </div>
  );
}
