/**
 * Measure the sheet from a photo. Print the scale marker, lay it on the sheet, photograph the sheet: the page finds
 * the marker, you drag four corners onto the sheet's corners, and it reads the sheet's size, draws a length key on the
 * picture (a grid ruled on the sheet, each edge labelled), and sets the sheet to the size every part will fit.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {IN} from '../../../flatpack/brief';
import {loadPhotos, setPhoto, updateDesign, type StoolDesign} from '../designs';
import {grayOf, markerPage, type Gray} from '../marker';
import {MARKER_IN, inches, keyShapes, measureSheet, usable, type KeyShapes, type Pt, type Quad, type SheetPhoto, type SheetSize} from '../photoScale';
import {useUrls} from './Moodboard';

const PHOTO_EDGE = 2400;
/** One empty set while the photos load, so the picture URLs are not remade on every render. */
const NO_BLOBS: Record<string, Blob> = {};
const uid = () => Math.random().toString(36).slice(2, 10);

/** Find the marker in a worker; null when it is not there or the worker cannot run. */
function findMarker(g: Gray): Promise<Quad | null> {
  return new Promise(resolve => {
    let w: Worker;
    try { w = new Worker(new URL('../markerWorker.ts', import.meta.url), {type: 'module'}); } catch { resolve(null); return; }
    w.onmessage = e => { resolve(e.data as Quad | null); w.terminate(); };
    w.onerror = () => { resolve(null); w.terminate(); };
    w.postMessage(g, [g.d.buffer]);
  });
}

/** Read a photo in (turned upright), keep it at most PHOTO_EDGE on its long side, and look for the marker in it. */
async function ingest(file: File, markerIn: number): Promise<{photo: SheetPhoto; blob: Blob}> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, PHOTO_EDGE / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const blob = await c.convertToBlob({type: 'image/jpeg', quality: 0.9});
  const found = await findMarker(grayOf(g.getImageData(0, 0, w, h).data, w, h));
  const inset = (fx: number, fy: number): Pt => ({x: w * fx, y: h * fy});
  return {blob, photo: {
    id: uid(), name: file.name.replace(/\.[^.]+$/, '') || 'Sheet', w, h, at: Date.now(),
    marker: found ? {corners: found, auto: true} : null, markerIn,
    sheet: [inset(0.1, 0.1), inset(0.9, 0.1), inset(0.9, 0.9), inset(0.1, 0.9)], sheetSet: false,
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

const fit = (p: SheetPhoto) => (p.sheetSet ? measureSheet(p) : null);
const sizeLine = (s: SheetSize) => `${inches(s.w)} × ${inches(s.h)} in`;
const toUse = (s: SheetSize): [number, number] => [usable(s.w, s.spread), usable(s.h, s.spread)];
const same = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

export function SheetPhotos({d, onUse}: {d: StoolDesign; onUse: (wh: [number, number]) => void}) {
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

  return (
    <details className="fp-more fp-sheetphotos" open={shown} onToggle={e => setShown((e.target as HTMLDetailsElement).open)}>
      <summary>Measure the sheet from a photo</summary>
      <ol className="fp-steps">
        <li><button type="button" className="fp-link" onClick={openMarkerPage}>Print the scale marker</button> <span className="fp-muted">({MARKER_IN} in square, at 100%)</span></li>
        <li>Lay it flat on the sheet and photograph the whole sheet from above.</li>
        <li>Drag the corners onto the sheet's corners.</li>
      </ol>
      <div className="fp-thumbs fp-sheet-thumbs">
        {photos.map(p => {
          const s = fit(p), inUse = s && same(toUse(s), d.inputs.sheetIn);
          return (
            <button key={p.id} type="button" className={'fp-thumb' + (inUse ? ' is-used' : '')} onClick={() => setOpen(p.id)} title={inUse ? `The sheet is set from ${p.name}` : `Measure ${p.name}`}>
              {urls[p.id] && <img src={urls[p.id]} alt={p.name} />}
              <span className="fp-thumb-n">{s ? sizeLine(s) : p.marker ? 'Set corners' : 'No marker'}</span>
            </button>
          );
        })}
        <button type="button" className="fp-thumb fp-thumb-add" disabled={busy} onClick={() => file.current?.click()}>{busy ? 'Finding marker…' : '+ Photo'}</button>
      </div>
      <input ref={file} type="file" accept="image/*" hidden onChange={e => { void add(e.target.files); e.target.value = ''; }} />
      {note && <p className="fp-note">{note}</p>}
      {current && urls[current.id] && (
        <SheetMeasure key={current.id} photo={current} url={urls[current.id]} sheetIn={d.inputs.sheetIn}
          onChange={patch => change(current.id, patch)} onUse={onUse} onRemove={() => remove(current.id)} onClose={() => setOpen(null)} />
      )}
    </details>
  );
}

type Drag = {kind: 'sheet' | 'marker'; i: number} | null;

function SheetMeasure({photo, url, sheetIn, onChange, onUse, onRemove, onClose}: {
  photo: SheetPhoto; url: string; sheetIn: [number, number];
  onChange: (patch: Partial<SheetPhoto>) => void; onUse: (wh: [number, number]) => void; onRemove: () => void; onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // While a corner is dragged it moves here; it is saved when it is let go.
  const [draft, setDraft] = useState<SheetPhoto>(photo);
  const [drag, setDrag] = useState<Drag>(null);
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
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const size = useMemo(() => fit(draft), [draft]);
  const shapes = useMemo(() => keyShapes(draft, size), [draft, size]);
  const px = boxW ? photo.w / boxW : 1; // picture pixels per screen pixel

  const toImage = (e: React.PointerEvent): Pt => {
    const r = box.current!.getBoundingClientRect();
    return {x: Math.max(0, Math.min(photo.w, ((e.clientX - r.left) / r.width) * photo.w)), y: Math.max(0, Math.min(photo.h, ((e.clientY - r.top) / r.height) * photo.h))};
  };
  const grab = (kind: 'sheet' | 'marker', i: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    try { box.current!.setPointerCapture(e.pointerId); } catch { /* the drag still works while the pointer stays on the picture */ }
    moved.current = false;
    setDrag({kind, i});
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const p = toImage(e);
    moved.current = true;
    setDraft(x => drag.kind === 'sheet'
      ? {...x, sheet: x.sheet.map((c, k) => (k === drag.i ? p : c)) as Quad}
      : {...x, marker: x.marker && {...x.marker, corners: x.marker.corners.map((c, k) => (k === drag.i ? p : c)) as Quad}});
  };
  const drop = () => {
    if (!drag) return;
    // A tap on a corner is not a move: a marker found in the picture stays found.
    if (moved.current) onChange(drag.kind === 'sheet' ? {sheet: draft.sheet, sheetSet: true} : {marker: draft.marker && {corners: draft.marker.corners, auto: false}});
    setDrag(null);
  };
  const placeMarker = () => {
    const s = Math.min(photo.w, photo.h) * 0.12, cx = photo.w / 2, cy = photo.h / 2;
    onChange({marker: {corners: [{x: cx - s, y: cy - s}, {x: cx + s, y: cy - s}, {x: cx + s, y: cy + s}, {x: cx - s, y: cy + s}], auto: false}});
  };

  const dragged = drag ? (drag.kind === 'sheet' ? draft.sheet[drag.i] : draft.marker?.corners[drag.i]) : null;
  const use = size ? toUse(size) : null, inUse = use && same(use, sheetIn);
  const offSquare = size && (size.off.side > 0.03 || size.off.angleDeg > 3);
  const markerNote = !draft.marker ? 'No marker found in this photo.' : draft.marker.auto ? 'Found the marker.' : 'Drag the white dots onto the marker’s corners.';
  const hint = !draft.marker ? 'Place the marker, then the sheet’s corners' : 'Drag the yellow dots onto the sheet’s corners';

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
            <KeySvg photo={draft} shapes={shapes} size={size} px={px} grab={grab} />
            {size && <span className="fp-key-legend">{shapes.legend}</span>}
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
              {!draft.sheetSet || !size ? (
                <p className="fp-small fp-muted">{!draft.marker ? 'Place the marker first: it sets the scale.' : !draft.sheetSet ? 'Drag the four yellow dots onto the sheet’s corners.' : 'These corners cannot be measured. Check the marker’s and the sheet’s corners.'}</p>
              ) : (
                <>
                  <p className="fp-measure-size">{sizeLine(size)}</p>
                  <p className="fp-small fp-muted">{Math.round(size.w * IN)} × {Math.round(size.h * IN)} mm · ± {inches(Math.max(size.spread, 0.05), 2)} in</p>
                  {offSquare && <p className="fp-note">The marker does not come out square. Check the sheet’s corners and the marker’s.</p>}
                  <button type="button" className="fp-btn fp-btn-big" disabled={!!inUse || !use || use[0] < 6 || use[1] < 6} onClick={() => use && onUse(use)}>
                    {inUse ? `Sheet set to ${inches(use![0], 3)} × ${inches(use![1], 3)} in` : `Use ${inches(use![0], 3)} × ${inches(use![1], 3)} in`}
                  </button>
                  <p className="fp-small fp-muted">The size less its ±, rounded down to 1/8 in, so every part fits.</p>
                </>
              )}
            </section>
            <button type="button" className="fp-btn-quiet" disabled={!size} onClick={() => void download(photo, url, shapes)}>Download with the key</button>
            <details className="fp-more">
              <summary>For a good measurement</summary>
              <ul>
                <li>Keep the marker flat on the sheet: the scale is right only on the sheet’s surface.</li>
                <li>Shoot from above with the whole sheet in view; the marker should not be tiny in the picture.</li>
                <li>Measure your print with a ruler and enter it above if it is not exactly {MARKER_IN} in.</li>
                <li>The sheet is taken to be a rectangle.</li>
              </ul>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
}

const linePath = (ls: [Pt, Pt][]) => ls.map(([a, b]) => `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`).join('');
const quadPath = (q: Pt[]) => `M${q.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z`;

/** The length key over the picture, with the corners to drag. Sizes are in screen pixels (px picture pixels each). */
function KeySvg({photo, shapes, size, px, grab}: {photo: SheetPhoto; shapes: KeyShapes; size: SheetSize | null; px: number; grab: (kind: 'sheet' | 'marker', i: number) => (e: React.PointerEvent) => void}) {
  const font = 13 * px;
  return (
    <svg className="fp-key" viewBox={`0 0 ${photo.w} ${photo.h}`} preserveAspectRatio="none">
      {photo.sheetSet && size && <>
        <path className="fp-key-minor" d={linePath(shapes.minor)} />
        <path className="fp-key-major" d={linePath(shapes.major)} />
      </>}
      {shapes.sheet && <path className={'fp-key-sheet' + (photo.sheetSet ? '' : ' is-unset')} d={quadPath(shapes.sheet)} />}
      {shapes.marker && <path className="fp-key-marker" d={quadPath(shapes.marker)} />}
      {photo.sheetSet && size && shapes.labels.map((l, i) => (
        <text key={i} className="fp-key-label" x={l.at.x} y={l.at.y} fontSize={font} strokeWidth={font / 3.5} textAnchor="middle" dominantBaseline="middle">{l.text}</text>
      ))}
      {shapes.marker?.map((c, i) => (
        <g key={`m${i}`} className="fp-key-handle is-marker" onPointerDown={grab('marker', i)}>
          <circle cx={c.x} cy={c.y} r={14 * px} className="fp-key-hit" />
          <circle cx={c.x} cy={c.y} r={4.5 * px} />
        </g>
      ))}
      {photo.sheet.map((c, i) => (
        <g key={`s${i}`} className="fp-key-handle" onPointerDown={grab('sheet', i)}>
          <circle cx={c.x} cy={c.y} r={18 * px} className="fp-key-hit" />
          <circle cx={c.x} cy={c.y} r={7 * px} />
        </g>
      ))}
    </svg>
  );
}

/** A magnified view round the corner being dragged, so a finger does not hide the spot. */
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
  const quad = (q: Pt[] | null, width: number, color: string) => { if (!q) return; g.beginPath(); q.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); g.lineWidth = width; g.strokeStyle = color; g.stroke(); };
  lines(shapes.minor, 1 * u, 'rgba(255,233,77,.55)');
  lines(shapes.major, 2.2 * u, 'rgba(255,233,77,.95)');
  quad(shapes.sheet, 4.5 * u, '#2b2b2b'); quad(shapes.sheet, 2.5 * u, '#ffe94d');
  quad(shapes.marker, 4 * u, '#fff'); quad(shapes.marker, 2 * u, '#2b2b2b');
  const label = (text: string, x: number, y: number, size: number, align: CanvasTextAlign) => {
    g.font = `700 ${size}px Helvetica, Arial, sans-serif`; g.textAlign = align; g.textBaseline = 'middle';
    g.lineWidth = size / 4; g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.strokeText(text, x, y); g.fillStyle = '#111'; g.fillText(text, x, y);
  };
  for (const l of shapes.labels) label(l.text, l.at.x, l.at.y, 16 * u, 'center');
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
