/**
 * Moodboard: add pictures, then mark the exact parts that inspire. One way to mark: drag a box on the picture.
 * Each box gets a note and three choices (what it is, like or avoid, trace or interpret).
 */
import {useEffect, useRef, useState} from 'react';
import {ASPECTS, ASPECT_LABEL, regionBox, type MoodRegion} from '../../../flatpack/moodboard';
import {pageVision} from '../gpu';
import {exportBundle, importBundle, ingestImage, newRegionId, type Stored} from '../store';

/** Object URLs for the pictures, made and revoked by the same effect (so a re-run never leaves revoked ones in use). */
export function useUrls(blobs: Record<string, Blob>) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    const made = Object.fromEntries(Object.entries(blobs).map(([k, b]) => [k, URL.createObjectURL(b)]));
    setUrls(made);
    return () => Object.values(made).forEach(u => URL.revokeObjectURL(u));
  }, [blobs]);
  return urls;
}

/** theme: the pictures are a style family's theme pictures (wording only; they are read the same way). */
export function Moodboard({value, onChange, theme = false}: {value: Stored; onChange: (s: Stored) => void; theme?: boolean}) {
  const [open, setOpen] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null), bundle = useRef<HTMLInputElement>(null);
  const urls = useUrls(value.blobs);
  const {images, regions} = value.moodboard;

  async function add(files: FileList | null) {
    if (!files?.length) return;
    let next = value;
    for (const f of Array.from(files)) {
      if (!f.type.startsWith('image/')) continue;
      try {
        const {image, blob} = await ingestImage(f);
        next = {moodboard: {...next.moodboard, images: [...next.moodboard.images, image]}, blobs: {...next.blobs, [image.id]: blob}};
      } catch { setNote(`${f.name} could not be read as a picture`); }
    }
    onChange(next);
  }

  const remove = (id: string) => {
    const blobs = {...value.blobs};
    delete blobs[id];
    // The checklist cites regions: any change to the board makes it stale, so it is dropped (write it again).
    onChange({...value, criteria: null, moodboard: {...value.moodboard, images: images.filter(i => i.id !== id), regions: regions.filter(r => r.imageId !== id), motifs: value.moodboard.motifs.filter(m => m.imageId !== id)}, blobs});
  };

  async function download() {
    const text = await exportBundle(value);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
    a.download = 'moodboard.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function upload(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    try { onChange(await importBundle(await f.text())); setNote(null); } catch { setNote('that file is not a moodboard bundle'); }
  }

  const current = images.find(i => i.id === open) ?? null;
  return (
    <div className="fp-mood">
      <div
        className={'fp-drop' + (drag ? ' is-over' : '')}
        onDragOver={e => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); void add(e.dataTransfer.files); }}
      >
        {images.length ? (
          <div className="fp-thumbs">
            {images.map(im => {
              const n = regions.filter(r => r.imageId === im.id).length;
              return (
                <button key={im.id} type="button" className="fp-thumb" onClick={() => setOpen(im.id)} title={`Mark parts of ${im.name}`}>
                  {urls[im.id] && <img src={urls[im.id]} alt={im.name} />}
                  <span className="fp-thumb-n">{n ? `${n} marked` : 'Mark parts'}</span>
                </button>
              );
            })}
            <button type="button" className="fp-thumb fp-thumb-add" onClick={() => file.current?.click()}>+ Add</button>
          </div>
        ) : (
          <button type="button" className="fp-drop-empty" onClick={() => file.current?.click()}>
            <strong>{theme ? 'Add theme pictures' : 'Add pictures'}</strong>
            <span>{theme ? 'Anything that inspires a detail: a building, a plant, a pattern. Then mark what inspires you' : 'Drop or choose several, then mark the parts that inspire you'}</span>
          </button>
        )}
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={e => { void add(e.target.files); e.target.value = ''; }} />
      </div>
      <details className="fp-more">
        <summary>Save or load a moodboard</summary>
        <div className="fp-row-btns">
          <button type="button" className="fp-btn-quiet" disabled={!images.length} onClick={() => void download()}>Save as file</button>
          <button type="button" className="fp-btn-quiet" onClick={() => bundle.current?.click()}>Load a file</button>
        </div>
        <input ref={bundle} type="file" accept="application/json,.json" hidden onChange={e => { void upload(e.target.files); e.target.value = ''; }} />
      </details>
      {note && <p className="fp-note">{note}</p>}
      {current && urls[current.id] && (
        <Annotator
          url={urls[current.id]} image={current}
          regions={regions.filter(r => r.imageId === current.id)}
          onChange={rs => {
            const next = [...regions.filter(r => r.imageId !== current.id), ...rs], ids = new Set(next.map(r => r.id));
            // A motif goes with its box; a changed box (polarity) keeps the motif but takes the new polarity.
            const motifs = value.moodboard.motifs.filter(m => ids.has(m.regionId)).map(m => ({...m, polarity: next.find(r => r.id === m.regionId)!.polarity}));
            // Notes, aspects and trace settings do not touch what the checklist cites; boxes, pictures and like/avoid do.
            const key = (rs: typeof regions) => JSON.stringify(rs.map(r => [r.id, r.imageId, r.polarity, r.shape]).sort());
            const structural = key(next) !== key(regions);
            onChange({...value, criteria: structural ? null : value.criteria, moodboard: {...value.moodboard, regions: next, motifs}});
          }}
          onRemove={() => { remove(current.id); setOpen(null); }}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function Annotator({url, image, regions, onChange, onRemove, onClose}: {url: string; image: {id: string; name: string; w: number; h: number}; regions: MoodRegion[]; onChange: (r: MoodRegion[]) => void; onRemove: () => void; onClose: () => void}) {
  const box = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<{x0: number; y0: number; x1: number; y1: number} | null>(null);
  const [sel, setSel] = useState<string | null>(regions[0]?.id ?? null);
  const [vision, setVision] = useState(false);
  const [refining, setRefining] = useState<Record<string, string>>({});
  useEffect(() => { void pageVision.available().then(setVision); }, []);

  /** Turn a drawn box into the part's exact outline (vision service). Polls, so a cold start does not block. */
  async function refine(r: MoodRegion) {
    setRefining(x => ({...x, [r.id]: 'Finding the outline… (a cold start can take a minute)'}));
    try {
      const blob = await (await fetch(url)).blob();
      const data = await new Promise<string>((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result)); f.onerror = () => rej(f.error); f.readAsDataURL(blob); });
      const b = regionBox(r), out = await pageVision.segment(data, [b.x, b.y, b.w, b.h]);
      if (!out.contours.length) throw new Error('no outline found in that box');
      const k = image.w / out.w;
      set(r.id, {shape: {kind: 'mask', contour: out.contours.map(c => c.map(([x, y]) => [x * k, y * k] as [number, number]))}});
      setRefining(x => { const y = {...x}; delete y[r.id]; return y; });
    } catch (e) { setRefining(x => ({...x, [r.id]: `Could not refine: ${e instanceof Error ? e.message : String(e)}`})); }
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const toImage = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return {x: Math.max(0, Math.min(image.w, ((e.clientX - r.left) / r.width) * image.w)), y: Math.max(0, Math.min(image.h, ((e.clientY - r.top) / r.height) * image.h))};
  };
  const down = (e: React.PointerEvent) => { if (e.button !== 0) return; (e.target as Element).setPointerCapture(e.pointerId); const p = toImage(e); setDraft({x0: p.x, y0: p.y, x1: p.x, y1: p.y}); };
  const move = (e: React.PointerEvent) => { if (!draft) return; const p = toImage(e); setDraft({...draft, x1: p.x, y1: p.y}); };
  const up = () => {
    if (!draft) return;
    const x = Math.min(draft.x0, draft.x1), y = Math.min(draft.y0, draft.y1), w = Math.abs(draft.x1 - draft.x0), h = Math.abs(draft.y1 - draft.y0);
    setDraft(null);
    if (w < 8 || h < 8) return;
    const r: MoodRegion = {id: newRegionId(), imageId: image.id, shape: {kind: 'rect', x, y, w, h}, note: '', aspect: 'silhouette', polarity: 'like', trace: false};
    onChange([...regions, r]);
    setSel(r.id);
  };
  /** The whole picture as one region: for a theme (a building, say) that inspires as a whole. */
  const whole = () => {
    const r: MoodRegion = {id: newRegionId(), imageId: image.id, shape: {kind: 'rect', x: 0, y: 0, w: image.w, h: image.h}, note: '', aspect: 'silhouette', polarity: 'like', trace: false};
    onChange([...regions, r]);
    setSel(r.id);
  };
  const set = (id: string, patch: Partial<MoodRegion>) => onChange(regions.map(r => (r.id === id ? {...r, ...patch} : r)));
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;

  return (
    <div className="fp-modal" role="dialog" aria-label={`Mark parts of ${image.name}`} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fp-annot">
        <header className="fp-annot-head">
          <h3>{image.name}</h3>
          <span className="fp-muted">Drag a box around each part that inspires you</span>
          <button type="button" className="fp-btn-quiet" onClick={whole}>Use the whole picture</button>
          <button type="button" className="fp-btn-quiet" onClick={onRemove}>Remove picture</button>
          <button type="button" className="fp-btn" onClick={onClose}>Done</button>
        </header>
        <div className="fp-annot-body">
          <div className="fp-annot-img" ref={box} style={{aspectRatio: `${image.w} / ${image.h}`}} onPointerDown={down} onPointerMove={move} onPointerUp={up}>
            <img src={url} alt={image.name} draggable={false} />
            {regions.map((r, i) => {
              const b = regionBox(r);
              return (
                <button key={r.id} type="button" className={'fp-box' + (r.polarity === 'avoid' ? ' is-avoid' : '') + (sel === r.id ? ' is-sel' : '')}
                  style={{left: pct(b.x, image.w), top: pct(b.y, image.h), width: pct(b.w, image.w), height: pct(b.h, image.h)}}
                  onPointerDown={e => e.stopPropagation()} onClick={() => setSel(r.id)}>
                  <span>{i + 1}</span>
                </button>
              );
            })}
            {regions.some(r => r.shape.kind === 'mask') && (
              <svg className="fp-masks" viewBox={`0 0 ${image.w} ${image.h}`} preserveAspectRatio="none" aria-hidden="true">
                {regions.map(r => r.shape.kind === 'mask' && <path key={r.id} className={r.polarity === 'avoid' ? 'is-avoid' : ''} d={r.shape.contour.map(l => `M${l.map(p => p.join(',')).join('L')}Z`).join('')} />)}
              </svg>
            )}
            {draft && <div className="fp-box is-draft" style={{left: pct(Math.min(draft.x0, draft.x1), image.w), top: pct(Math.min(draft.y0, draft.y1), image.h), width: pct(Math.abs(draft.x1 - draft.x0), image.w), height: pct(Math.abs(draft.y1 - draft.y0), image.h)}} />}
          </div>
          <ol className="fp-regions">
            {!regions.length && <li className="fp-muted">No parts marked yet.</li>}
            {regions.map((r, i) => (
              <li key={r.id} className={sel === r.id ? 'is-sel' : ''} onClick={() => setSel(r.id)}>
                <div className="fp-region-head"><b>{i + 1}</b>
                  <input value={r.note} placeholder="What about this part? e.g. the stepped top" onChange={e => set(r.id, {note: e.target.value})} />
                  <button type="button" className="fp-x" aria-label="Remove this box" onClick={() => onChange(regions.filter(x => x.id !== r.id))}>×</button>
                </div>
                <div className="fp-region-opts">
                  <select value={r.aspect} onChange={e => set(r.id, {aspect: e.target.value as MoodRegion['aspect']})} aria-label="What it is">
                    {ASPECTS.map(a => <option key={a} value={a}>{ASPECT_LABEL[a]}</option>)}
                  </select>
                  <select value={r.polarity} onChange={e => set(r.id, {polarity: e.target.value as MoodRegion['polarity']})} aria-label="Like or avoid">
                    <option value="like">Want this</option>
                    <option value="avoid">Avoid this</option>
                  </select>
                  <select value={r.trace ? 'trace' : 'interpret'} onChange={e => set(r.id, {trace: e.target.value === 'trace'})} aria-label="Trace or interpret">
                    <option value="interpret">Interpret it</option>
                    <option value="trace">Trace its outline</option>
                  </select>
                  {vision && (r.shape.kind === 'rect'
                    ? <button type="button" className="fp-btn-quiet" disabled={!!refining[r.id] && refining[r.id].startsWith('Finding')} onClick={() => void refine(r)}>Refine outline</button>
                    : <button type="button" className="fp-btn-quiet" onClick={() => { const b = regionBox(r); set(r.id, {shape: {kind: 'rect', x: b.x, y: b.y, w: b.w, h: b.h}}); }}>Back to the box</button>)}
                </div>
                {refining[r.id] && <p className="fp-small fp-muted">{refining[r.id]}</p>}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
