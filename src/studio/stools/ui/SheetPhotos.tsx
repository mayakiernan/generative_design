/**
 * Measure the sheet from a photo. Print the scale marker, lay it on the sheet, photograph the sheet: the page finds
 * the marker and makes a first pass at the sheet's outline from its colour; you fine-tune the outline (drag a node,
 * drag an edge's middle to add one, remove one), and it reads the sheet's size, draws a length key on the picture (a
 * grid ruled on the sheet, the main edges labelled), and sets the sheet: a rectangle to the size every part fits,
 * any other shape (a disc, a diamond, a broken or jagged piece) as its outline for the solver to nest inside.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {IN} from '../../../flatpack/brief';
import {loadPhotos, setPhoto, updateDesign, type Inputs, type StoolDesign} from '../designs';
import {markerPage} from '../marker';
import {MARKER_IN, centroid, inches, keyShapes, measureSheet, planeOf, project, sheetUse, type KeyShapes, type Pt, type Quad, type SheetMeasure, type SheetPhoto, type SheetUse} from '../photoScale';
import type {PhotoJob, PhotoRead} from '../photoWorker';
import {useUrls} from './Moodboard';

const PHOTO_EDGE = 2400;
/** One empty set while the photos load, so the picture URLs are not remade on every render. */
const NO_BLOBS: Record<string, Blob> = {};
const uid = () => Math.random().toString(36).slice(2, 10);

/** Read a photo in a worker: the marker (unless given) and a first pass at the sheet's outline. */
function readPhoto(job: PhotoJob): Promise<PhotoRead | null> {
  return new Promise(resolve => {
    let w: Worker;
    try { w = new Worker(new URL('../photoWorker.ts', import.meta.url), {type: 'module'}); } catch { resolve(null); return; }
    w.onmessage = e => { resolve(e.data as PhotoRead); w.terminate(); };
    w.onerror = () => { resolve(null); w.terminate(); };
    w.postMessage(job, [job.rgba.buffer]);
  });
}

/** A picture's pixels, at most PHOTO_EDGE on its long side (turned upright), with the JPEG to keep. */
async function pixels(src: Blob, encode: boolean): Promise<{rgba: Uint8ClampedArray; w: number; h: number; blob: Blob | null}> {
  const bmp = await createImageBitmap(src);
  const k = Math.min(1, PHOTO_EDGE / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return {rgba: g.getImageData(0, 0, w, h).data, w, h, blob: encode ? await c.convertToBlob({type: 'image/jpeg', quality: 0.9}) : null};
}

const guessOutline = (w: number, h: number): Pt[] => [{x: w * 0.1, y: h * 0.1}, {x: w * 0.9, y: h * 0.1}, {x: w * 0.9, y: h * 0.9}, {x: w * 0.1, y: h * 0.9}];

async function ingest(file: File, markerIn: number): Promise<{photo: SheetPhoto; blob: Blob}> {
  const {rgba, w, h, blob} = await pixels(file, true);
  const read = await readPhoto({rgba, w, h, markerIn});
  return {blob: blob!, photo: {
    id: uid(), name: file.name.replace(/\.[^.]+$/, '') || 'Sheet', w, h, at: Date.now(),
    marker: read?.marker ? {corners: read.marker, auto: true} : null, markerIn,
    outline: read?.sheet?.outline ?? guessOutline(w, h), outlineBy: read?.sheet ? 'found' : 'guess',
  }};
}

/** The marker's print page in a new tab; if pop-ups are blocked, the page as a file to open and print. */
function openMarkerPage() {
  const html = markerPage(), w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(html); w.document.close(); w.opener = null; return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], {type: 'text/html'}));
  a.download = `scale-marker-${MARKER_IN}in.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const measured = (p: SheetPhoto) => (p.outlineBy === 'guess' ? null : measureSheet(p));
const sizeLine = (m: SheetMeasure) => `${inches(m.w)} × ${inches(m.h)} in`;
const inUse = (u: SheetUse, i: Inputs) => Math.abs(u.sheetIn[0] - i.sheetIn[0]) < 1e-6 && Math.abs(u.sheetIn[1] - i.sheetIn[1]) < 1e-6
  && JSON.stringify(u.sheetOutline) === JSON.stringify(i.sheetOutline) && Math.abs(u.sheetInsetIn - i.sheetInsetIn) < 1e-6;

export function SheetPhotos({d, onUse}: {d: StoolDesign; onUse: (use: SheetUse) => void}) {
  const [blobs, setBlobs] = useState<Record<string, Blob> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [note, setNote] = useState<string | null>(null);
  const [shown, setShown] = useState(d.photos.length > 0);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { let live = true; void loadPhotos(d.id).then(b => { if (live) setBlobs(b); }); return () => { live = false; }; }, [d.id]);
  const urls = useUrls(blobs ?? NO_BLOBS);
  const photos = d.photos;

  async function add(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) { setNote(`${f.name} is not a picture`); return; }
    setBusy(true); setNote(null);
    try {
      const {photo, blob} = await ingest(f, photos.at(-1)?.markerIn ?? MARKER_IN);
      await setPhoto(d.id, photo.id, blob);
      setBlobs(b => ({...(b ?? {}), [photo.id]: blob}));
      updateDesign(d.id, x => ({...x, photos: [...x.photos, photo]}));
      setOpen(photo.id);
    } catch { setNote(`${f.name} could not be read as a picture`); } finally { setBusy(false); }
  }
  const change = (id: string, patch: Partial<SheetPhoto>) => updateDesign(d.id, x => ({...x, photos: x.photos.map(p => (p.id === id ? {...p, ...patch} : p))}));
  const remove = (id: string) => {
    updateDesign(d.id, x => ({...x, photos: x.photos.filter(p => p.id !== id)}));
    setBlobs(b => { const n = {...(b ?? {})}; delete n[id]; return n; });
    void setPhoto(d.id, id, null);
    setOpen(null);
  };
  const current = photos.find(p => p.id === open) ?? null;

  return (<>
    <details className="fp-more fp-sheetphotos" open={shown} onToggle={e => setShown((e.target as HTMLDetailsElement).open)}>
      <summary>Measure the sheet from a photo</summary>
      <ol className="fp-steps">
        <li><button type="button" className="fp-link" onClick={openMarkerPage}>Print the scale marker</button> <span className="fp-muted">({MARKER_IN} in square, at 100%)</span></li>
        <li>Lay it flat on the sheet and photograph the whole sheet from above. Any shape works.</li>
        <li>Check the outline the page finds, and fine-tune it.</li>
      </ol>
      <div className="fp-thumbs fp-sheet-thumbs">
        {photos.map(p => {
          const m = measured(p), used = m && inUse(sheetUse(m), d.inputs);
          return (
            <button key={p.id} type="button" className={'fp-thumb' + (used ? ' is-used' : '')} onClick={() => setOpen(p.id)} title={used ? `The sheet is set from ${p.name}` : `Measure ${p.name}`}>
              {urls[p.id] && <img src={urls[p.id]} alt={p.name} />}
              <span className="fp-thumb-n">{m ? `${sizeLine(m)}${m.kind === 'shape' ? ' shape' : ''}` : p.marker ? 'Set the outline' : 'No marker'}</span>
            </button>
          );
        })}
        <button type="button" className="fp-thumb fp-thumb-add" disabled={busy} onClick={() => file.current?.click()}>{busy ? 'Reading…' : '+ Photo'}</button>
      </div>
      <input ref={file} type="file" accept="image/*" hidden onChange={e => { void add(e.target.files); e.target.value = ''; }} />
      {note && <p className="fp-note">{note}</p>}
    </details>
    {/* Outside the dropdown, so closing it never hides an open photo. */}
    {current && urls[current.id] && blobs?.[current.id] && (
      <SheetMeasureView key={current.id} photo={current} url={urls[current.id]} blob={blobs[current.id]} inputs={d.inputs}
        onChange={patch => change(current.id, patch)} onUse={onUse} onRemove={() => remove(current.id)} onClose={() => setOpen(null)} />
    )}
  </>);
}

type Drag = {kind: 'node' | 'marker' | 'grain'; i: number} | null;

function SheetMeasureView({photo, url, blob, inputs, onChange, onUse, onRemove, onClose}: {
  photo: SheetPhoto; url: string; blob: Blob; inputs: Inputs;
  onChange: (patch: Partial<SheetPhoto>) => void; onUse: (use: SheetUse) => void; onRemove: () => void; onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // While a node is dragged it moves here; it is saved when it is let go.
  const [draft, setDraft] = useState<SheetPhoto>(photo);
  const [drag, setDrag] = useState<Drag>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [finding, setFinding] = useState<string | null>(null);
  const moved = useRef(false);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => { if (!drag) setDraft(photo); }, [photo, drag]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.getBoundingClientRect().width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = draft.outline.length;
  const removeNode = (i: number | null) => {
    if (i === null || n <= 3) return;
    onChange({outline: draft.outline.filter((_, k) => k !== i), outlineBy: 'hand'});
    setSel(null);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel !== null && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); removeNode(sel); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const m = useMemo(() => measured(draft), [draft]);
  const shapes = useMemo(() => keyShapes(draft, m), [draft, m]);
  const px = boxW ? photo.w / boxW : 1; // picture pixels per screen pixel

  const toImage = (e: React.PointerEvent): Pt => {
    const r = box.current!.getBoundingClientRect();
    return {x: Math.max(0, Math.min(photo.w, ((e.clientX - r.left) / r.width) * photo.w)), y: Math.max(0, Math.min(photo.h, ((e.clientY - r.top) / r.height) * photo.h))};
  };
  const capture = (e: React.PointerEvent) => { try { box.current!.setPointerCapture(e.pointerId); } catch { /* the drag still works while the pointer stays on the picture */ } };
  const grab = (kind: 'node' | 'marker' | 'grain', i: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation(); capture(e);
    moved.current = false;
    setDrag({kind, i});
  };
  /** Dragging an edge's middle adds a node there and drags it. */
  const split = (i: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation(); capture(e);
    const a = draft.outline[i], b = draft.outline[(i + 1) % n];
    setDraft(x => ({...x, outline: [...x.outline.slice(0, i + 1), {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}, ...x.outline.slice(i + 1)]}));
    moved.current = true;
    setSel(i + 1);
    setDrag({kind: 'node', i: i + 1});
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const p = toImage(e);
    moved.current = true;
    if (drag.kind === 'grain') {
      // The grain turns about the middle of the sheet, on its surface.
      const pl = draft.marker && planeOf(draft.marker.corners, draft.markerIn);
      if (!pl) return;
      const c = centroid(draft.outline.map(q => project(pl.toPlane, q))), q = project(pl.toPlane, p);
      setDraft(x => ({...x, grain: Math.atan2(q.y - c.y, q.x - c.x)}));
      return;
    }
    setDraft(x => drag.kind === 'node'
      ? {...x, outline: x.outline.map((c, k) => (k === drag.i ? p : c))}
      : {...x, marker: x.marker && {...x.marker, corners: x.marker.corners.map((c, k) => (k === drag.i ? p : c)) as Quad}});
  };
  const drop = () => {
    if (!drag) return;
    // A tap on a node selects it; only a move changes anything (a marker found in the picture stays found).
    if (moved.current) onChange(drag.kind === 'node' ? {outline: draft.outline, outlineBy: 'hand'} : drag.kind === 'grain' ? {grain: draft.grain ?? null} : {marker: draft.marker && {corners: draft.marker.corners, auto: false}});
    else if (drag.kind === 'node') setSel(s => (s === drag.i ? null : drag.i));
    setDrag(null);
  };
  const placeMarker = () => {
    const s = Math.min(photo.w, photo.h) * 0.12, cx = photo.w / 2, cy = photo.h / 2;
    onChange({marker: {corners: [{x: cx - s, y: cy - s}, {x: cx + s, y: cy - s}, {x: cx + s, y: cy + s}, {x: cx - s, y: cy + s}], auto: false}});
  };
  async function findAgain() {
    setFinding('Looking for the edge…');
    try {
      const {rgba, w, h} = await pixels(blob, false);
      const read = await readPhoto({rgba, w, h, marker: draft.marker?.corners ?? null, markerIn: draft.markerIn});
      if (read?.sheet) { onChange({outline: read.sheet.outline, outlineBy: 'found'}); setSel(null); setFinding(null); }
      else setFinding('No clear edge in this photo: drag the outline onto the sheet by hand.');
    } catch { setFinding('This photo could not be read again.'); }
  }

  const dragged = drag ? (drag.kind === 'node' ? draft.outline[drag.i] : drag.kind === 'marker' ? draft.marker?.corners[drag.i] : null) : null;
  // A sheet cut off by the photo's edge measures too small.
  const offPhoto = draft.outlineBy !== 'guess' && draft.outline.some(q => q.x < photo.w * 0.01 || q.y < photo.h * 0.01 || q.x > photo.w * 0.99 || q.y > photo.h * 0.99);
  const use = m ? sheetUse(m) : null, used = use && inUse(use, inputs);
  const offSquare = m?.off && (m.off.side > 0.03 || m.off.angleDeg > 3);
  const markerNote = !draft.marker ? 'No marker found in this photo.' : draft.marker.auto ? 'Found the marker.' : 'Drag the white dots onto the marker’s corners.';
  const outlineNote = draft.outlineBy === 'found' ? 'Found the edge by its colour. Drag the yellow dots to fine-tune it.' : draft.outlineBy === 'guess' ? 'Drag the yellow dots onto the sheet’s corners.' : 'Drag a dot to move it; drag an edge’s middle to add one.';
  const hint = !draft.marker ? 'Place the marker, then the sheet’s outline' : 'Drag a dot to move it, an edge’s middle to add one; tap a dot to remove it';

  return (
    <div className="fp-modal" role="dialog" aria-label={`Measure the sheet in ${photo.name}`} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fp-annot fp-measure">
        <header className="fp-annot-head">
          <h3>{photo.name}</h3>
          <span className="fp-muted">{hint}</span>
          <button type="button" className="fp-btn-quiet" onClick={onRemove}>Remove photo</button>
          <button type="button" className="fp-btn" onClick={onClose}>Done</button>
        </header>
        <div className="fp-annot-body">
          <div className="fp-annot-img fp-measure-img" ref={box} style={{aspectRatio: `${photo.w} / ${photo.h}`, width: `min(calc(100% - 24px), calc((100svh - 150px) * ${(photo.w / photo.h).toFixed(4)}))`}} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
            <img src={url} alt={photo.name} draggable={false} />
            <KeySvg photo={draft} shapes={shapes} measured={!!m} px={px} sel={sel} grab={grab} split={split} onRemove={removeNode} />
            {m && <span className="fp-key-legend">{shapes.legend}</span>}
            {dragged && boxW > 0 && <Loupe url={url} at={dragged} photo={photo} boxW={boxW} />}
          </div>
          <div className="fp-measure-side">
            <section>
              <h4 className="fp-label">Marker</h4>
              <p className="fp-small">{markerNote}</p>
              {!draft.marker && <button type="button" className="fp-btn-quiet" onClick={placeMarker}>Place it by hand</button>}
              <label className="fp-inline fp-small">Your print measures
                <input type="number" min={1} max={20} step={0.05} value={draft.markerIn} aria-label="Printed marker side in inches" onChange={e => { const v = Number(e.target.value); if (v > 0) onChange({markerIn: v}); }} />in
              </label>
            </section>
            <section>
              <h4 className="fp-label">Sheet</h4>
              <p className="fp-small fp-muted">{outlineNote}</p>
              <div className="fp-row-btns">
                <button type="button" className="fp-btn-quiet" disabled={!!finding && finding.startsWith('Looking')} onClick={() => void findAgain()}>Find the edge again</button>
                <button type="button" className="fp-btn-quiet" disabled={sel === null || n <= 3} onClick={() => removeNode(sel)}>Remove point</button>
              </div>
              {finding && <p className="fp-small fp-muted">{finding}</p>}
              {m ? (
                <>
                  <p className="fp-measure-size">{sizeLine(m)}</p>
                  <p className="fp-small fp-muted">
                    {m.kind === 'rect'
                      ? `Rectangle, ${Math.round(m.w * IN)} × ${Math.round(m.h * IN)} mm · ± ${inches(Math.max(m.spread, 0.05), 2)} in`
                      : `${n}-point shape, ${inches(m.area / 144, 2)} sq ft · parts keep ${inches(use!.sheetInsetIn, 2)} in clear of its edge for the ±`}
                  </p>
                  {offSquare && <p className="fp-note">The marker does not come out square. Check the sheet’s corners and the marker’s.</p>}
                  {offPhoto && <p className="fp-note">The sheet may run off the photo, which makes it measure too small: get the whole sheet in view.</p>}
                  {m.kind === 'shape' && <p className="fp-small">Face grain runs along the arrow{draft.grain == null ? ' (the longest way, as a guess)' : ''}. Drag its end to match the wood.</p>}
                  {m.kind === 'shape' && m.spread > 0.5 && <p className="fp-note">That margin is large: take the photo closer, with the marker nearer the middle of the piece.</p>}
                  <button type="button" className="fp-btn fp-btn-big" disabled={!!used || !use || use.sheetIn[0] < 2 || use.sheetIn[1] < 2} onClick={() => use && onUse(use)}>
                    {used ? 'This is the sheet' : m.kind === 'rect' ? `Use ${inches(use!.sheetIn[0], 3)} × ${inches(use!.sheetIn[1], 3)} in` : 'Use this shape'}
                  </button>
                  <p className="fp-small fp-muted">{m.kind === 'rect' ? 'Its size less its ±, rounded down to 1/8 in, so every part fits.' : 'The designs nest inside this outline, not just its bounds.'}</p>
                </>
              ) : draft.outlineBy !== 'guess' && <p className="fp-small fp-muted">{draft.marker ? 'This outline cannot be measured: check that its edges do not cross.' : 'Place the marker first: it sets the scale.'}</p>}
            </section>
            <button type="button" className="fp-btn-quiet" disabled={!m} onClick={() => void download(photo, url, shapes)}>Download with the key</button>
            <details className="fp-more">
              <summary>For a good measurement</summary>
              <ul>
                <li>Keep the marker flat on the sheet: the scale is right only on the sheet’s surface.</li>
                <li>Shoot from above with the whole sheet in view, on a floor that differs from the wood.</li>
                <li>Measure your print with a ruler and enter it above if it is not exactly {MARKER_IN} in.</li>
                <li>A rectangle is measured from its corners and is the most precise. Other shapes are measured through the marker, so they are less precise far from it.</li>
              </ul>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Labels on a side edge hang off it by their near end, so they never cover the edge's dot. */
const anchor = (out: Pt): 'start' | 'end' | 'middle' => (out.x > 0.5 ? 'start' : out.x < -0.5 ? 'end' : 'middle');
const linePath = (ls: [Pt, Pt][]) => ls.map(([a, b]) => `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`).join('');
const loopPath = (q: Pt[]) => `M${q.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z`;

/** The length key over the picture, with the nodes to drag. Sizes are in screen pixels (px picture pixels each). */
function KeySvg({photo, shapes, measured: ok, px, sel, grab, split, onRemove}: {
  photo: SheetPhoto; shapes: KeyShapes; measured: boolean; px: number; sel: number | null;
  grab: (kind: 'node' | 'marker' | 'grain', i: number) => (e: React.PointerEvent) => void; split: (i: number) => (e: React.PointerEvent) => void; onRemove: (i: number) => void;
}) {
  const font = 13 * px, o = photo.outline, many = o.length > 16, N = o.length;
  // Touch areas never reach past the middle of an edge, so the dot there (add a point) stays reachable.
  const edge = (i: number) => Math.hypot(o[(i + 1) % N].x - o[i].x, o[(i + 1) % N].y - o[i].y) / px;
  const nodeHit = (i: number) => Math.max(6, Math.min(many ? 14 : 18, 0.3 * Math.min(edge(i), edge((i + N - 1) % N)))) * px;
  const midHit = (i: number) => Math.max(5, Math.min(11, 0.2 * edge(i))) * px;
  return (
    <svg className="fp-key" viewBox={`0 0 ${photo.w} ${photo.h}`} preserveAspectRatio="none">
      {ok && <>
        <path className="fp-key-minor" d={linePath(shapes.minor)} />
        <path className="fp-key-major" d={linePath(shapes.major)} />
      </>}
      <path className={'fp-key-sheet' + (photo.outlineBy === 'guess' ? ' is-unset' : '')} d={loopPath(o)} />
      {shapes.marker && <path className="fp-key-marker" d={loopPath(shapes.marker)} />}
      {ok && shapes.labels.map((l, i) => (
        <text key={i} className="fp-key-label" x={l.at.x + l.out.x * font * 0.9} y={l.at.y + l.out.y * font * 1.1} fontSize={font} strokeWidth={font / 3.5} textAnchor={anchor(l.out)} dominantBaseline="middle">{l.text}</text>
      ))}
      {o.map((a, i) => {
        const b = o[(i + 1) % o.length];
        return (
          <g key={`e${i}`} className="fp-key-handle is-mid" onPointerDown={split(i)}>
            <circle cx={(a.x + b.x) / 2} cy={(a.y + b.y) / 2} r={midHit(i)} className="fp-key-hit" />
            <circle cx={(a.x + b.x) / 2} cy={(a.y + b.y) / 2} r={3.5 * px} />
          </g>
        );
      })}
      {shapes.marker?.map((c, i) => (
        <g key={`m${i}`} className="fp-key-handle is-marker" onPointerDown={grab('marker', i)}>
          <circle cx={c.x} cy={c.y} r={14 * px} className="fp-key-hit" />
          <circle cx={c.x} cy={c.y} r={4.5 * px} />
        </g>
      ))}
      {ok && shapes.grain && <>
        <defs><marker id="fp-grain-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" /></marker></defs>
        <path className="fp-key-grain" d={linePath([shapes.grain])} markerStart="url(#fp-grain-head)" markerEnd="url(#fp-grain-head)" />
        <text className="fp-key-label" x={(shapes.grain[0].x + shapes.grain[1].x) / 2} y={(shapes.grain[0].y + shapes.grain[1].y) / 2 - font * 0.9} fontSize={font * 0.9} strokeWidth={font / 3.5} textAnchor="middle">grain</text>
      </>}
      {o.map((c, i) => (
        <g key={`n${i}`} className={'fp-key-handle' + (sel === i ? ' is-sel' : '')} onPointerDown={grab('node', i)} onDoubleClick={() => onRemove(i)}>
          <circle cx={c.x} cy={c.y} r={nodeHit(i)} className="fp-key-hit" />
          <circle cx={c.x} cy={c.y} r={(sel === i ? 8 : many ? 5 : 7) * px} />
        </g>
      ))}
      {ok && shapes.grain && (
        <g className="fp-key-handle is-grain" onPointerDown={grab('grain', 0)}>
          <circle cx={shapes.grain[1].x} cy={shapes.grain[1].y} r={16 * px} className="fp-key-hit" />
          <circle cx={shapes.grain[1].x} cy={shapes.grain[1].y} r={6 * px} />
        </g>
      )}
    </svg>
  );
}

/** A magnified view round the node being dragged, so a finger does not hide the spot. */
function Loupe({url, at, photo, boxW}: {url: string; at: Pt; photo: SheetPhoto; boxW: number}) {
  const Z = 4, R = 64, k = boxW / photo.w, x = at.x * k, y = at.y * k, boxH = photo.h * k;
  const right = x < boxW * 0.45 && y < boxH * 0.45;
  return (
    <div className={'fp-loupe' + (right ? ' is-right' : '')} aria-hidden="true"
      style={{backgroundImage: `url(${url})`, backgroundSize: `${boxW * Z}px ${boxH * Z}px`, backgroundPosition: `${R - x * Z}px ${R - y * Z}px`}} />
  );
}

/** The picture with its length key drawn in, as a JPEG to keep or share. */
async function download(photo: SheetPhoto, url: string, shapes: KeyShapes) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = photo.w; c.height = photo.h;
  const g = c.getContext('2d')!, u = Math.max(photo.w, photo.h) / 900;
  g.drawImage(img, 0, 0, photo.w, photo.h);
  const lines = (ls: [Pt, Pt][], width: number, color: string) => { g.beginPath(); for (const [a, b] of ls) { g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); } g.lineWidth = width; g.strokeStyle = color; g.stroke(); };
  const loop = (q: Pt[] | null, width: number, color: string) => { if (!q) return; g.beginPath(); q.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); g.lineWidth = width; g.strokeStyle = color; g.lineJoin = 'round'; g.stroke(); };
  lines(shapes.minor, 1 * u, 'rgba(255,233,77,.55)');
  lines(shapes.major, 2.2 * u, 'rgba(255,233,77,.95)');
  loop(shapes.outline, 4.5 * u, '#2b2b2b'); loop(shapes.outline, 2.5 * u, '#ffe94d');
  loop(shapes.marker, 4 * u, '#fff'); loop(shapes.marker, 2 * u, '#2b2b2b');
  if (shapes.grain) { lines([shapes.grain], 5 * u, '#fff'); lines([shapes.grain], 2.5 * u, '#2f6b3a'); }
  const label = (text: string, x: number, y: number, size: number, align: CanvasTextAlign) => {
    g.font = `700 ${size}px Helvetica, Arial, sans-serif`; g.textAlign = align; g.textBaseline = 'middle';
    g.lineWidth = size / 4; g.strokeStyle = '#fff'; g.strokeText(text, x, y); g.fillStyle = '#111'; g.fillText(text, x, y);
  };
  for (const l of shapes.labels) label(l.text, l.at.x + l.out.x * 14 * u, l.at.y + l.out.y * 18 * u, 16 * u, anchor(l.out) === 'middle' ? 'center' : anchor(l.out) === 'start' ? 'left' : 'right');
  // The key itself, bottom left on a paper band.
  const fs = 13 * u, pad = 8 * u;
  g.font = `700 ${fs}px Helvetica, Arial, sans-serif`;
  const tw = g.measureText(shapes.legend).width;
  g.fillStyle = 'rgba(255,255,255,.92)'; g.fillRect(pad, photo.h - pad - fs * 2, tw + pad * 2, fs * 2);
  g.fillStyle = '#111'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(shapes.legend, pad * 2, photo.h - pad - fs);
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.9));
  if (!blob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${photo.name}-measured.jpg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
