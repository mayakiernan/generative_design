/**
 * Measure the sheet from a photo. Print the scale marker, lay it on the sheet, photograph the sheet: the page finds
 * the marker and makes a first pass at the sheet's outline from its colour (and, when that is unsure, a second with a
 * segmentation model in the browser); you fine-tune the outline (drag a node,
 * drag an edge's middle to add one, remove one), and it reads the sheet's size, draws a length key on the picture (a
 * grid ruled on the sheet, the main edges labelled), and sets the sheet: a rectangle to the size every part fits,
 * any other shape (a disc, a diamond, a broken or jagged piece) as its outline for the solver to nest inside.
 */
import {useEffect, useMemo, useRef, useState} from 'react';
import {IN} from '../../../flatpack/brief';
import {DEFECT_COUNT, DEFECT_KINDS, DEFECT_LABEL, STRUCTURAL, type DefectKind, type DefectsRead} from '../../../flatpack/defects';
import {loadPhotos, setPhoto, updateDesign, type Inputs, type StoolDesign} from '../designs';
import {markerPage} from '../marker';
import {MARKER_IN, centroid, inches, keptClear, keyShapes, measureSheet, planeOf, project, sheetUse, type Defect, type KeyShapes, type Pt, type Quad, type SheetMeasure, type SheetPhoto, type SheetUse} from '../photoScale';
import type {MapJob, MapRead, ModelUse, PhotoJob, PhotoProgress, PhotoRead} from '../photoWorker';
import type {SpotFound} from '../defectsCv';
import {unsure, type SheetFound} from '../sheetEdge';
import {post} from '../vision';
import {useUrls} from './Moodboard';

const PHOTO_EDGE = 2400;
/** One empty set while the photos load, so the picture URLs are not remade on every render. */
const NO_BLOBS: Record<string, Blob> = {};
const uid = () => Math.random().toString(36).slice(2, 10);

/** One job in a photo worker of its own; null when the worker cannot run. */
function inWorker<T>(job: PhotoJob | MapJob): Promise<T | null> {
  return new Promise(resolve => {
    let w: Worker;
    try { w = new Worker(new URL('../photoWorker.ts', import.meta.url), {type: 'module'}); } catch { resolve(null); return; }
    w.onmessage = e => { resolve(e.data as T); w.terminate(); };
    w.onerror = () => { resolve(null); w.terminate(); };
    w.postMessage(job, [job.rgba.buffer]);
  });
}

/** The worker that reads photos, kept between reads so the edge model, once loaded, stays loaded. */
let reader: Worker | null = null, nextRead = 1;
const reads = new Map<number, {done: (r: PhotoRead | null) => void; progress?: (text: string) => void}>();
function readerWorker(): Worker | null {
  if (reader) return reader;
  try { reader = new Worker(new URL('../photoWorker.ts', import.meta.url), {type: 'module'}); } catch { return null; }
  reader.onmessage = (e: MessageEvent<PhotoRead | PhotoProgress>) => {
    const r = reads.get(e.data.id ?? -1);
    if (!r) return;
    if ('progress' in e.data) { r.progress?.(e.data.progress); return; }
    reads.delete(e.data.id!);
    r.done(e.data);
  };
  reader.onerror = () => { for (const r of reads.values()) r.done(null); reads.clear(); reader?.terminate(); reader = null; };
  return reader;
}
/** Read a photo: the marker (unless given) and the sheet's outline, by colour and, as `model` says, by the model. */
function readPhoto(job: PhotoJob, progress?: (text: string) => void): Promise<PhotoRead | null> {
  return new Promise(resolve => {
    const w = readerWorker();
    if (!w) { resolve(null); return; }
    const id = nextRead++;
    reads.set(id, {done: resolve, progress});
    w.postMessage({...job, id} satisfies PhotoJob, [job.rgba.buffer]);
  });
}

/**
 * The map the vision model reads: the sheet from straight above, an inch grid (bold and numbered every 6 in, from
 * the sheet's top-left corner), and each spot the colour pass found boxed and numbered.
 */
async function mapPicture(r: MapRead): Promise<string> {
  const c = new OffscreenCanvas(r.mw, r.mh), g = c.getContext('2d')!, ppi = r.ppi;
  g.putImageData(new ImageData(new Uint8ClampedArray(r.map), r.mw, r.mh), 0, 0);
  for (let k = 1; k * ppi < Math.max(r.mw, r.mh); k++) {
    const bold = k % 6 === 0, v = k * ppi;
    g.strokeStyle = bold ? 'rgba(20,20,20,.55)' : 'rgba(20,20,20,.18)'; g.lineWidth = bold ? 1.5 : 1;
    g.beginPath(); g.moveTo(v, 0); g.lineTo(v, r.mh); g.moveTo(0, v); g.lineTo(r.mw, v); g.stroke();
    if (bold) {
      g.font = 'bold 13px Helvetica, Arial, sans-serif'; g.fillStyle = '#000'; g.strokeStyle = '#fff'; g.lineWidth = 3;
      g.strokeText(String(k), v + 3, 13); g.fillText(String(k), v + 3, 13);
      g.strokeText(String(k), 3, v - 3); g.fillText(String(k), 3, v - 3);
    }
  }
  g.lineWidth = 2.5;
  for (const sp of r.spots) {
    const x = sp.box.x * ppi - 3, y = sp.box.y * ppi - 3, w = sp.box.w * ppi + 6, h = sp.box.h * ppi + 6;
    g.strokeStyle = '#ffd400'; g.strokeRect(x, y, w, h);
    g.font = 'bold 14px Helvetica, Arial, sans-serif'; g.fillStyle = '#ffd400'; g.fillRect(x, y - 16, 10 + 8 * String(sp.id).length, 16);
    g.fillStyle = '#000'; g.fillText(String(sp.id), x + 4, y - 3);
  }
  const blob = await c.convertToBlob({type: 'image/jpeg', quality: 0.85});
  return new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result)); f.onerror = () => rej(f.error); f.readAsDataURL(blob); });
}

/** The defects a read gives: named spots in their traced shapes, and what the model added as rough boxes. */
function defectsFrom(spots: SpotFound[], read: DefectsRead | null, frame: number[]): {defects: Defect[]; dismissed: number} {
  const uid = () => 'x' + Math.random().toString(36).slice(2, 9), toImg = (q: Pt) => project(frame, q);
  let dismissed = 0;
  const named = spots.flatMap(sp => {
    const a = read?.candidates.find(c => c.id === sp.id);
    if (a && !a.defect) { dismissed++; return []; }
    const kind: DefectKind = a?.kind ?? 'other', structural = a ? a.structural || STRUCTURAL.has(kind) : sp.dark;
    const d: Defect = {id: uid(), kind, img: sp.poly.map(toImg), by: a ? 'vision' : 'colour', structural, keep: structural || kind === 'metal' || !a, note: a?.note ?? (sp.dark ? 'dark spot, not named' : 'spot, not named'), approx: false};
    return [d];
  });
  const added = (read?.missed ?? []).map(mm => {
    const structural = mm.structural || STRUCTURAL.has(mm.kind);
    const d: Defect = {
      id: uid(), kind: mm.kind, by: 'vision', structural, keep: structural,
      img: [{x: mm.x, y: mm.y}, {x: mm.x + mm.w, y: mm.y}, {x: mm.x + mm.w, y: mm.y + mm.h}, {x: mm.x, y: mm.y + mm.h}].map(toImg), note: mm.note, approx: true,
    };
    return d;
  });
  return {defects: [...named, ...added], dismissed};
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

/**
 * What the last edge find said about each photo: the page lying past the sheet's edge, an edge it was unsure of,
 * whether the model found it, and why the model could not help. Not saved.
 */
const findNotes = new Map<string, {pageOver: boolean; unsure: boolean; model: boolean; modelNote?: string; how?: string}>();
const noteFind = (id: string, read: PhotoRead | null) => {
  const sheet = read?.sheet;
  // Where the model ran and how long it took, loading included: the page's own record of its speed on this device.
  const how = read?.modelMs !== undefined ? `${read.backend === 'webgpu' ? 'WebGPU' : 'wasm'}, ${(read.modelMs / 1000).toFixed(1)} s` : undefined;
  if (sheet) findNotes.set(id, {pageOver: !!sheet.pageOverEdge, unsure: unsure(sheet), model: sheet.by === 'model', modelNote: read.modelNote, how});
  else findNotes.delete(id);
};

const guessOutline = (w: number, h: number): Pt[] => [{x: w * 0.1, y: h * 0.1}, {x: w * 0.9, y: h * 0.1}, {x: w * 0.9, y: h * 0.9}, {x: w * 0.1, y: h * 0.9}];

async function ingest(file: File, markerIn: number, progress: (text: string) => void): Promise<{photo: SheetPhoto; blob: Blob}> {
  const {rgba, w, h, blob} = await pixels(file, true);
  const read = await readPhoto({rgba, w, h, markerIn, model: 'auto'}, progress), id = uid();
  noteFind(id, read);
  return {blob: blob!, photo: {
    id, name: file.name.replace(/\.[^.]+$/, '') || 'Sheet', w, h, at: Date.now(),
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
  && JSON.stringify(u.sheetOutline) === JSON.stringify(i.sheetOutline) && Math.abs(u.sheetInsetIn - i.sheetInsetIn) < 1e-6
  && JSON.stringify(u.sheetKeepOut) === JSON.stringify(i.sheetKeepOut);

export function SheetPhotos({d, onUse}: {d: StoolDesign; onUse: (use: SheetUse) => void}) {
  const [blobs, setBlobs] = useState<Record<string, Blob> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [note, setNote] = useState<string | null>(null), [reading, setReading] = useState<string | null>(null);
  const [shown, setShown] = useState(d.photos.length > 0);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { let live = true; void loadPhotos(d.id).then(b => { if (live) setBlobs(b); }); return () => { live = false; }; }, [d.id]);
  const urls = useUrls(blobs ?? NO_BLOBS);
  const photos = d.photos;

  async function add(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) { setNote(`${f.name} is not a picture`); return; }
    setBusy(true); setNote(null); setReading(null);
    try {
      const {photo, blob} = await ingest(f, photos.at(-1)?.markerIn ?? MARKER_IN, setReading);
      await setPhoto(d.id, photo.id, blob);
      setBlobs(b => ({...(b ?? {}), [photo.id]: blob}));
      updateDesign(d.id, x => ({...x, photos: [...x.photos, photo]}));
      setOpen(photo.id);
    } catch { setNote(`${f.name} could not be read as a picture`); } finally { setBusy(false); setReading(null); }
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
          const m = measured(p), used = m && inUse(sheetUse(m, p.defects ?? []), d.inputs);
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
      {busy && reading && <p className="fp-small fp-muted">{reading}</p>}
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
  const [looking, setLooking] = useState<{busy: boolean; text: string; hiddenSqIn: number} | null>(null);
  const [marking, setMarking] = useState(false);
  const [boxDraft, setBoxDraft] = useState<[Pt, Pt] | null>(null);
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
  /** Marking by hand: drag a box round a defect on the picture. */
  const startBox = (e: React.PointerEvent) => {
    if (!marking || e.button !== 0) return;
    capture(e);
    const p = toImage(e);
    setBoxDraft([p, p]);
  };
  const move = (e: React.PointerEvent) => {
    if (boxDraft) { setBoxDraft([boxDraft[0], toImage(e)]); return; }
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
    if (boxDraft) {
      const [a, b] = boxDraft, x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
      setBoxDraft(null);
      if (x1 - x0 > 3 && y1 - y0 > 3) {
        const d: Defect = {id: 'h' + Math.random().toString(36).slice(2, 9), kind: 'hole', img: [{x: x0, y: y0}, {x: x1, y: y0}, {x: x1, y: y1}, {x: x0, y: y1}], by: 'hand', structural: true, keep: true, note: 'marked by hand', approx: false};
        onChange({defects: [...(draft.defects ?? []), d]});
        setMarking(false);
      }
      return;
    }
    if (!drag) return;
    // A tap on a node selects it; only a move changes anything (a marker found in the picture stays found).
    if (moved.current) onChange(drag.kind === 'node' ? {outline: draft.outline, outlineBy: 'hand'} : drag.kind === 'grain' ? {grain: draft.grain ?? null} : {marker: draft.marker && {corners: draft.marker.corners, auto: false}});
    // A marker set by hand: the edge is found again from it, unless the outline has been placed by hand.
    if (moved.current && drag.kind === 'marker' && draft.marker && draft.outlineBy !== 'hand') void findAgain(draft.marker.corners);
    else if (drag.kind === 'node') setSel(s => (s === drag.i ? null : drag.i));
    setDrag(null);
  };
  const placeMarker = () => {
    const s = Math.min(photo.w, photo.h) * 0.12, cx = photo.w / 2, cy = photo.h / 2;
    onChange({marker: {corners: [{x: cx - s, y: cy - s}, {x: cx + s, y: cy - s}, {x: cx + s, y: cy + s}, {x: cx - s, y: cy + s}], auto: false}});
  };
  /** Find the edge again: by colour, then the model if colour is unsure ('auto'), or with the model whatever colour says ('force'). */
  async function findAgain(corners: Quad | null = draft.marker?.corners ?? null, model: ModelUse = 'auto') {
    setFinding('Looking for the edge…');
    try {
      const {rgba, w, h} = await pixels(blob, false);
      const read = await readPhoto({rgba, w, h, marker: corners, markerIn: draft.markerIn, model}, setFinding);
      noteFind(photo.id, read);
      if (read?.sheet) { onChange({outline: read.sheet.outline, outlineBy: 'found'}); setSel(null); setFinding(null); }
      else setFinding((read?.modelNote ? read.modelNote + ' ' : '') + 'No clear edge in this photo: drag the outline onto the sheet by hand.');
    } catch { setFinding('This photo could not be read again.'); }
  }

  const dragged = drag ? (drag.kind === 'node' ? draft.outline[drag.i] : drag.kind === 'marker' ? draft.marker?.corners[drag.i] : null) : null;
  // A sheet cut off by the photo's edge measures too small.
  const offPhoto = draft.outlineBy !== 'guess' && draft.outline.some(q => q.x < photo.w * 0.01 || q.y < photo.h * 0.01 || q.x > photo.w * 0.99 || q.y > photo.h * 0.99);
  const defects = draft.defects ?? [];
  const use = m ? sheetUse(m, defects) : null, used = use && inUse(use, inputs);
  const setDefect = (id: string, patch: Partial<Defect>) => onChange({defects: defects.map(d => (d.id === id ? {...d, ...patch} : d))});
  async function findDefects() {
    if (!m) return;
    setLooking({busy: true, text: 'Drawing the sheet from above and looking for spots…', hiddenSqIn: 0});
    try {
      const {rgba, w, h} = await pixels(blob, false);
      const sheetW = Math.max(...m.poly.map(q => q.x)), sheetH = Math.max(...m.poly.map(q => q.y));
      const map = await inWorker<MapRead>({kind: 'map', rgba, w, h, frame: m.frame, sheetW, sheetH, poly: m.poly, marker: draft.marker?.corners ?? null, markerIn: draft.markerIn});
      if (!map) throw new Error('the photo could not be read');
      const n = map.spots.length;
      setLooking({busy: true, text: 'Asking the vision model about ' + n + (n === 1 ? ' spot…' : ' spots…'), hiddenSqIn: map.hiddenSqIn});
      let read: (DefectsRead & {cost: number}) | null = null, failed: string | null = null;
      try {
        const picture = await mapPicture(map);
        read = await post<DefectsRead & {cost: number}>({op: 'defects', map: picture, sheet: {w: sheetW, h: sheetH}, candidates: map.spots.map(sp => ({id: sp.id, x: sp.box.x, y: sp.box.y, w: sp.box.w, h: sp.box.h, dark: sp.dark}))});
      } catch (e) { failed = e instanceof Error ? e.message : String(e); }
      const {defects: found, dismissed} = defectsFrom(map.spots, read, m.frame);
      // Defects marked by hand stay; the last automatic read is replaced.
      onChange({defects: [...defects.filter(d => d.by === 'hand'), ...found]});
      const tally: Partial<Record<DefectKind, number>> = {};
      for (const d of found) tally[d.kind] = (tally[d.kind] ?? 0) + 1;
      const counts = (Object.entries(tally) as [DefectKind, number][]).map(([k, v]) => v + ' ' + DEFECT_COUNT[k][v === 1 ? 0 : 1]).join(', ');
      const text = read
        ? (found.length ? 'Found ' + counts + '.' : 'No defects found.') + (dismissed ? ' ' + dismissed + (dismissed === 1 ? ' spot was' : ' spots were') + ' grain or shadow.' : '') + ' ' + read.summary + ' (Vision read: $' + read.cost.toFixed(3) + '.)'
        : 'The vision model could not be reached (' + failed + '). These ' + found.length + ' spots were found by colour only: name each one, and remove any that are only grain.';
      setLooking({busy: false, hiddenSqIn: map.hiddenSqIn, text});
    } catch (e) { setLooking({busy: false, hiddenSqIn: 0, text: 'Could not look for defects: ' + (e instanceof Error ? e.message : String(e))}); }
  }

  const offSquare = m?.off && (m.off.side > 0.03 || m.off.angleDeg > 3);
  const markerNote = !draft.marker ? 'No marker found in this photo.' : draft.marker.auto ? 'Found the marker.' : 'Drag the white dots onto the marker’s corners.';
  const notes = findNotes.get(photo.id);
  const outlineNote = draft.outlineBy === 'found' ? `Found the edge ${notes?.model ? `with the segmentation model${notes.how ? ` (${notes.how})` : ''}` : 'by its colour'}. Drag the yellow dots to fine-tune it.` : draft.outlineBy === 'guess' ? 'Drag the yellow dots onto the sheet’s corners.' : 'Drag a dot to move it; drag an edge’s middle to add one.';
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
          <div className="fp-annot-img fp-measure-img" ref={box} style={{aspectRatio: `${photo.w} / ${photo.h}`, width: `min(calc(100% - 24px), calc((100svh - 150px) * ${(photo.w / photo.h).toFixed(4)}))`}} onPointerDown={startBox} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop} data-marking={marking || undefined}>
            <img src={url} alt={photo.name} draggable={false} />
            <KeySvg photo={draft} shapes={shapes} measured={!!m} px={px} sel={sel} grab={grab} split={split} onRemove={removeNode} boxDraft={boxDraft} />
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
                <button type="button" className="fp-btn-quiet" disabled={!!finding && finding.endsWith('…')} onClick={() => void findAgain()}>Find the edge again</button>
                <button type="button" className="fp-btn-quiet" disabled={!!finding && finding.endsWith('…')} onClick={() => void findAgain(undefined, 'force')} title="Find the edge with a segmentation model, for wood close in colour to what it lies on">Try harder</button>
                <button type="button" className="fp-btn-quiet" disabled={sel === null || n <= 3} onClick={() => removeNode(sel)}>Remove point</button>
              </div>
              {finding && <p className="fp-small fp-muted">{finding}</p>}
              {draft.outlineBy === 'found' && notes?.modelNote && <p className="fp-small fp-muted">{notes.modelNote}{notes.how ? ` (${notes.how})` : ''}</p>}
              {draft.outlineBy === 'found' && notes?.pageOver && <p className="fp-note">The printed page lies over the sheet’s edge, so that part of the edge is a guess. Move the page inward and photograph again, or drag the dots onto the edge.</p>}
              {draft.outlineBy === 'found' && notes?.unsure && <p className="fp-note">The edge was hard to tell from what the sheet lies on. Check the dots all the way round{notes.model || notes.modelNote ? '' : ', or Try harder'}.</p>}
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
                </>
              ) : draft.outlineBy !== 'guess' && <p className="fp-small fp-muted">{draft.marker ? 'This outline cannot be measured: check that its edges do not cross.' : 'Place the marker first: it sets the scale.'}</p>}
            </section>
            {m && (
              <section>
                <h4 className="fp-label">Defects</h4>
                <p className="fp-small fp-muted">For reclaimed wood: holes, cracks, nails, stains. The vision model names what the colour pass finds; parts keep off the ones you say.</p>
                <div className="fp-row-btns">
                  <button type="button" className="fp-btn-quiet" disabled={!!looking?.busy} onClick={() => void findDefects()}>{defects.some(d => d.by !== 'hand') ? 'Look again' : 'Find defects'}</button>
                  <button type="button" className={'fp-btn-quiet' + (marking ? ' is-on' : '')} onClick={() => setMarking(x => !x)}>{marking ? 'Drag a box on the photo…' : 'Mark one by hand'}</button>
                </div>
                {looking && <p className="fp-small">{looking.text}</p>}
                {looking && looking.hiddenSqIn > 4 && <p className="fp-note">The printed page hides about {Math.round(looking.hiddenSqIn)} sq in of the sheet. Move it and photograph again, or mark what is under it by hand.</p>}
                {defects.length > 0 && (
                  <ol className="fp-defects">
                    {defects.map((d, i) => {
                      const metal = d.kind === 'metal', kept = keptClear(d);
                      return (
                        <li key={d.id}>
                          <b className={kept ? 'is-keep' : ''}>{i + 1}</b>
                          <select value={d.kind} aria-label="What it is" onChange={e => { const kind = e.target.value as DefectKind; setDefect(d.id, {kind, structural: STRUCTURAL.has(kind), keep: STRUCTURAL.has(kind) || d.keep}); }}>
                            {DEFECT_KINDS.map(k => <option key={k} value={k}>{DEFECT_LABEL[k]}</option>)}
                          </select>
                          <select value={kept ? 'keep' : 'cover'} disabled={metal} aria-label="Keep parts off it, or not" onChange={e => setDefect(d.id, {keep: e.target.value === 'keep'})}>
                            <option value="keep">Keep parts off</option>
                            <option value="cover">Parts may cover</option>
                          </select>
                          <button type="button" className="fp-x" aria-label="Not a defect: remove it" onClick={() => onChange({defects: defects.filter(x => x.id !== d.id)})}>×</button>
                          <span className="fp-small fp-muted">{d.note}{d.approx ? ' · roughly boxed by the model: check it' : ''}{!kept && d.structural ? ' · the strength checks do not know parts may cover this' : ''}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {defects.some(keptClear) && <p className="fp-small fp-muted">Parts keep off these, though one may still land in waste or inside a part’s cut-out.</p>}
                {defects.some(d => d.kind === 'metal') && <p className="fp-note">Pull nails, screws and staples if you can: a laser cannot cut them and a router bit can hit them. They are always kept clear.</p>}
                {defects.some(d => d.kind === 'paint') && <p className="fp-note">Some paints and finishes give off toxic fumes when laser-cut. Find out what it is before cutting.</p>}
              </section>
            )}
            {m && use && (
              <section>
                <button type="button" className="fp-btn fp-btn-big" disabled={!!used || use.sheetIn[0] < 2 || use.sheetIn[1] < 2} onClick={() => onUse(use)}>
                  {used ? 'This is the sheet' : (m.kind === 'rect' ? 'Use ' + inches(use.sheetIn[0], 3) + ' × ' + inches(use.sheetIn[1], 3) + ' in' : 'Use this shape') + (use.sheetKeepOut ? ', ' + use.sheetKeepOut.length + (use.sheetKeepOut.length === 1 ? ' defect' : ' defects') + ' kept clear' : '')}
                </button>
                <p className="fp-small fp-muted">{m.kind === 'rect' ? 'Its size less its ±, rounded down to 1/8 in, so every part fits.' : 'The designs nest inside this outline, not just its bounds.'}</p>
              </section>
            )}
            <button type="button" className="fp-btn-quiet" disabled={!m} onClick={() => void download(photo, url, shapes, defects)}>Download with the key</button>

            <details className="fp-more">
              <summary>For a good measurement</summary>
              <ul>
                <li>Keep the marker flat on the sheet: the scale is right only on the sheet’s surface.</li>
                <li>Shoot from above with the whole sheet in view, on a floor that differs from the wood. Where it does not, the page tries a segmentation model (about 16 MB to download the first time).</li>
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
function KeySvg({photo, shapes, measured: ok, px, sel, grab, split, onRemove, boxDraft}: {
  photo: SheetPhoto; shapes: KeyShapes; measured: boolean; px: number; sel: number | null; boxDraft: [Pt, Pt] | null;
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
      {(photo.defects ?? []).map((d, i) => {
        const c = centroid(d.img);
        return (
          <g key={d.id} className={'fp-key-defect' + (keptClear(d) ? ' is-keep' : '')}>
            <path d={loopPath(d.img)} />
            <text x={c.x} y={c.y - Math.max(...d.img.map(q => Math.abs(q.y - c.y))) - font * 0.4} fontSize={font * 0.95} strokeWidth={font / 3.5} textAnchor="middle">{i + 1}</text>
          </g>
        );
      })}
      {boxDraft && <path className="fp-key-boxdraft" d={loopPath([boxDraft[0], {x: boxDraft[1].x, y: boxDraft[0].y}, boxDraft[1], {x: boxDraft[0].x, y: boxDraft[1].y}])} />}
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
async function download(photo: SheetPhoto, url: string, shapes: KeyShapes, defects: Defect[]) {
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
  defects.forEach(d => { loop(d.img, 4 * u, '#fff'); loop(d.img, 2.2 * u, keptClear(d) ? '#c0392b' : '#2d6cdf'); });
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
