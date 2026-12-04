/**
 * Style family mode on the Moodboard step: pick the family the stool must belong to, and see the checklist it brings.
 * Theme pictures are the ordinary moodboard, read the same way; the family leads and the theme lends details.
 */
import {FAMILIES, FAMILY_IDS, familyCriteria, type FamilyId} from '../../../flatpack/families';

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
export function FamilyChecklist({id}: {id: FamilyId}) {
  const f = FAMILIES[id], cs = familyCriteria(f);
  return (
    <div className="fp-family-check">
      <ol className="fp-criteria">
        {cs.map(c => (
          <li key={c.id} className={c.polarity === 'avoid' ? 'is-avoid' : ''}>
            <span>{c.polarity === 'avoid' ? `Not: ${c.text[0].toLowerCase()}${c.text.slice(1)}` : c.text}</span>
            <em className="fp-muted">{c.weight} · {f.name}</em>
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
