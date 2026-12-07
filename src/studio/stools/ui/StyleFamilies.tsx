/**
 * Style family mode on the Moodboard step: pick the family the stool must belong to, and see the checklist it brings.
 * Theme pictures are the ordinary moodboard, read the same way; the family leads and the theme lends details.
 */
import {useState} from 'react';
import {FAMILIES, FAMILY_IDS, familyCriteria, type FamilyId} from '../../../flatpack/families';
import {MAX_REFS, refById, refsOf} from '../../../flatpack/familyRefs';

/** The family pictures from the Figma moodboard, by reference id (src/studio/stools/families/<id>.jpg). */
const PICS = Object.fromEntries(Object.entries(import.meta.glob('../families/*.jpg', {eager: true, query: '?url', import: 'default'}) as Record<string, string>).map(([path, url]) => [path.split('/').pop()!.replace(/\.jpg$/, ''), url]));
export const refPicture = (id: string): string | null => PICS[id] ?? null;

/** A family picture as a data URL, for the critic to compare renders with. */
export async function refDataUrl(id: string): Promise<string | null> {
  const url = PICS[id];
  if (!url) return null;
  const blob = await (await fetch(url)).blob();
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
}

/**
 * The family's pictures. Click one to see it large with what it shows; double-click (or "Make it a priority") to make it a
 * priority: the designer styles after it first and the critic checks designs against it. Up to MAX_REFS, numbered.
 */
export function FamilyRefs({family, picks, onChange}: {family: FamilyId; picks: string[]; onChange: (ids: string[]) => void}) {
  const refs = refsOf(family);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const shown = open && refById(open)?.family === family ? refById(open) : null;
  const toggle = (id: string) => {
    if (picks.includes(id)) { onChange(picks.filter(x => x !== id)); setNote(null); return; }
    if (picks.length >= MAX_REFS) { setNote(`Up to ${MAX_REFS} priorities. Double-click one to take it off first.`); return; }
    onChange([...picks, id]); setNote(null);
  };
  return (
    <div className="fp-refs">
      <p className="fp-small fp-muted">Click a picture to see it. Double-click to make it a priority: designs style after it first, and the critic checks them against it.</p>
      <div className="fp-ref-grid" role="list" aria-label={`Pictures of ${FAMILIES[family].name}`}>
        {refs.map(r => {
          const n = picks.indexOf(r.id) + 1;
          return (
            <button key={r.id} type="button" role="listitem" className={(n ? 'is-pick' : '') + (shown?.id === r.id ? ' is-open' : '')} title={r.text}
              aria-label={`${r.text}${n ? ` (priority ${n})` : ''}`} onClick={() => setOpen(r.id)} onDoubleClick={() => toggle(r.id)}>
              {PICS[r.id] && <img src={PICS[r.id]} alt="" draggable={false} />}
              {n > 0 && <b>{n}</b>}
            </button>
          );
        })}
      </div>
      {shown && (
        <figure className="fp-ref-big">
          <img src={PICS[shown.id]} alt="" />
          <figcaption>
            <span className="fp-small">{shown.text[0].toUpperCase() + shown.text.slice(1)}.</span>
            <button type="button" className={picks.includes(shown.id) ? 'fp-btn-quiet' : 'fp-btn'} onClick={() => toggle(shown.id)}>{picks.includes(shown.id) ? 'Not a priority' : 'Make it a priority'}</button>
          </figcaption>
        </figure>
      )}
      {note && <p className="fp-note">{note}</p>}
    </div>
  );
}

/** A small line drawing of each family, seen from the front (our own, not from the reference photos). */
const GLYPH: Record<FamilyId, string> = {
  // A seat held from one side: the support runs down, along the floor, and back under the seat.
  float: 'M8 16H42M8 20H42M42 16Q50 16 48 24L42 48Q41 52 37 52H10M10 52V49',
  // A simple top on a wavy slab.
  legs: 'M8 14H52M8 18H52M16 18C12 26 20 30 16 38S20 46 16 52H44C40 46 48 42 44 38S40 26 44 18',
  // A round top on a slab with a half circle taken out of its side and an arch out of its foot.
  geometry: 'M8 14H52M8 18H52M16 18V52H24A6 6 0 0 1 36 52H44V40A8 8 0 0 1 44 24V18',
  // A pebble top on two slabs of different widths, off-centre.
  irregular: 'M12 18C6 12 22 9 34 11S56 12 52 18C48 22 20 22 12 18ZM16 21L18 52H24L23 21M36 21L40 52H50L46 21',
  // A round top over a support that sweeps to one side, a crescent cut from its foot.
  balance: 'M10 14H50M10 18H50M22 18L14 52H26A14 14 0 0 1 46 44L38 18',
};

export function FamilyGlyph({id}: {id: FamilyId}) {
  return (
    <svg className="fp-family-glyph" viewBox="0 0 60 60" aria-hidden="true">
      <path d={GLYPH[id]} />
    </svg>
  );
}

export function FamilyPicker({value, onChange}: {value: FamilyId | null; onChange: (id: FamilyId) => void}) {
  return (
    <div className="fp-families" role="radiogroup" aria-label="Style family">
      {FAMILY_IDS.map(id => {
        const f = FAMILIES[id], on = value === id;
        return (
          <button key={id} type="button" role="radio" aria-checked={on} className={on ? 'is-on' : ''} onClick={() => onChange(id)}>
            <FamilyGlyph id={id} />
            <span><b>{f.name}</b><span>{f.summary}</span></span>
          </button>
        );
      })}
    </div>
  );
}

/** What the family asks of every design: the critic's fixed checklist for it, and how it carries onto plates. */
export function FamilyChecklist({id, picks = []}: {id: FamilyId; picks?: string[]}) {
  const f = FAMILIES[id], cs = familyCriteria(f, picks);
  return (
    <div className="fp-family-check">
      <ol className="fp-criteria">
        {cs.map(c => (
          <li key={c.id} className={c.polarity === 'avoid' ? 'is-avoid' : ''}>
            <span>{c.polarity === 'avoid' ? `Not: ${c.text[0].toLowerCase()}${c.text.slice(1)}` : c.text}</span>
            <em className="fp-muted">{c.weight} · {c.id.startsWith('p') ? `priority picture ${c.id.slice(1)}` : f.name}</em>
          </li>
        ))}
      </ol>
      <details className="fp-more">
        <summary>How {f.name} carries onto flat plates</summary>
        <p className="fp-small">{f.build}</p>
      </details>
    </div>
  );
}
