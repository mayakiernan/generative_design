/**
 * Motif cards: what Claude read from each marked part of the moodboard. This is the creative-control point before a
 * run: edit what a card says, pick another shape helper or change its numbers, or delete it. Edited cards are kept
 * when the moodboard is read again. Below them, the checklist the critic will judge renders against.
 */
import {useEffect, useMemo, useState} from 'react';
import {criteriaIssues, type FrozenCriteria, type Rejected} from '../../../flatpack/criteria';
import {HELPER_IDS, type Motif} from '../../../flatpack/motif-schema';
import type {StoolsClient} from '../client';
import type {Stored} from '../store';
import {makeCriteria, readMoodboard, regionThumb, type BriefWords} from '../vision';
import type {MotifPreview} from '../worker';

const HELPER_LABEL: Record<(typeof HELPER_IDS)[number], string> = {
  stepped: 'Stepped outline', profile: 'Free outline', proportion: 'Proportion', traced: 'Traced outline',
  sunburst: 'Sunburst / fan', chevrons: 'Chevrons', arches: 'Arches', 'holes-grid': 'Grid of holes', 'holes-ring': 'Ring of holes', flutes: 'Flutes',
};

function Preview({p}: {p: MotifPreview | undefined}) {
  if (!p) return <div className="fp-motif-svg" />;
  if ('error' in p) return <div className="fp-motif-svg fp-fail" title={p.error}>!</div>;
  const d = p.loops.map(l => `M${l.map(([x, y]) => `${x.toFixed(1)},${(p.h - y).toFixed(1)}`).join('L')}Z`).join('');
  return <svg className="fp-motif-svg" viewBox={`-4 -4 ${p.w + 8} ${p.h + 8}`} aria-hidden="true"><path d={d} fillRule="evenodd" /></svg>;
}

/** With a style family (brief.family), the checklist here is the theme's: each item counts as "should", after the family's. */
export function MotifCards({value, onChange, brief, client}: {value: Stored; onChange: (s: Stored) => void; brief: BriefWords; client: StoolsClient}) {
  const theme = !!brief.family;
  const {regions, images, motifs, synthesis} = value.moodboard;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [rejected, setRejected] = useState<Rejected[]>([]);
  const [spent, setSpent] = useState(0);
  const [previews, setPreviews] = useState<Record<string, MotifPreview>>({});
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const criteria: FrozenCriteria | null = value.criteria ?? null;
  const stale = useMemo(() => (criteria ? criteriaIssues(criteria.criteria, brief, value.moodboard) : []), [criteria, brief, value.moodboard]);

  useEffect(() => {
    let live = true;
    if (motifs.length) void client.motifs(motifs).then(p => { if (live) setPreviews(p); }).catch(() => {});
    return () => { live = false; };
  }, [motifs, client]);

  const regionKey = useMemo(() => regions.map(r => r.id).join(','), [regions]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const out: Record<string, string> = {};
      for (const r of regions) {
        const im = images.find(i => i.id === r.imageId);
        if (im && value.blobs[r.imageId]) try { out[r.id] = await regionThumb(value.blobs[r.imageId], im, r, 160, 0.75); } catch { /* no thumbnail */ }
      }
      if (live) setThumbs(out);
    })();
    return () => { live = false; };
    // Thumbnails depend on the boxes, not on motif edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionKey, value.blobs]);

  const setMotif = (id: string, patch: Partial<Motif>) => onChange({...value, criteria: null, moodboard: {...value.moodboard, motifs: motifs.map(m => (m.id === id ? {...m, ...patch, userEdited: true} : m))}});
  const drop = (id: string) => onChange({...value, criteria: null, moodboard: {...value.moodboard, motifs: motifs.filter(m => m.id !== id)}});

  async function read() {
    setError(null); setBusy('Reading…'); setNotes([]);
    try {
      const out = await readMoodboard(value, brief, {onProgress: (d, t) => setBusy(t ? `Reading part ${Math.min(d + 1, t)} of ${t}…` : 'Summing up…')});
      setSpent(x => x + out.cost); setNotes(out.notes);
      onChange({...value, criteria: null, moodboard: {...value.moodboard, motifs: out.motifs, synthesis: out.synthesis}});
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }

  async function check() {
    setError(null); setBusy('Writing the checklist…');
    try {
      const out = await makeCriteria(value, brief);
      setSpent(x => x + out.cost); setRejected(out.rejected); setNotes(out.notes);
      onChange({...value, criteria: out.frozen});
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }

  if (!regions.length) return null;
  const unread = regions.filter(r => !motifs.some(m => m.regionId === r.id)).length;
  const number = (regionId: string) => regions.findIndex(r => r.id === regionId) + 1;
  const regionLabel = (id: string) => { const n = number(id); return n ? `part ${n}` : 'a removed part'; };

  return (
    <div className="fp-motifs">
      <div className="fp-row-btns">
        <button type="button" className={motifs.length ? 'fp-btn-quiet' : 'fp-btn'} disabled={!!busy} onClick={() => void read()}>
          {motifs.length ? (unread ? `Read ${unread} new part${unread === 1 ? '' : 's'}` : 'Read again') : 'Read the moodboard'}
        </button>
        {motifs.length > 0 && <button type="button" className="fp-btn-quiet" disabled={!!busy} onClick={() => void check()}>{criteria ? 'Rewrite the checklist' : 'Write the checklist'}</button>}
        {spent > 0 && <span className="fp-muted fp-small">Claude: ${spent.toFixed(2)} so far</span>}
      </div>
      {busy && <p className="fp-muted fp-progress">{busy}</p>}
      {error && <p className="fp-note">{error}</p>}

      {synthesis && (
        <details className="fp-more">
          <summary>What they add up to</summary>
          <p className="fp-small">{synthesis.summary}</p>
          {synthesis.shared.length > 0 && <ul className="fp-small">{synthesis.shared.map((t, i) => <li key={i}>{t}</li>)}</ul>}
          {synthesis.conflicts.map((c, i) => <p key={i} className="fp-small fp-fail">{c.regionIds.map(regionLabel).join(' and ')}: {c.text}</p>)}
        </details>
      )}

      <ol className="fp-motif-list">
        {motifs.map(m => (
          <li key={m.id} className={'fp-motif' + (m.polarity === 'avoid' ? ' is-avoid' : '')}>
            <div className="fp-motif-pics">
              {thumbs[m.regionId] ? <img src={thumbs[m.regionId]} alt="" /> : <div />}
              <Preview p={previews[m.id]} />
            </div>
            <div className="fp-motif-body">
              <div className="fp-motif-head">
                <b>{number(m.regionId)}</b>
                <span className="fp-tag">{m.polarity === 'avoid' ? 'Avoid' : 'Want'}</span>
                <select value={m.helper} aria-label="Shape" onChange={e => setMotif(m.id, {helper: e.target.value as Motif['helper'], params: {}})}>
                  {HELPER_IDS.filter(h => h !== 'traced' || m.tracedOutline).map(h => <option key={h} value={h}>{HELPER_LABEL[h]}</option>)}
                </select>
                {m.userEdited && <span className="fp-muted fp-small">edited</span>}
                <button type="button" className="fp-x" aria-label="Delete this motif" onClick={() => drop(m.id)}>×</button>
              </div>
              <textarea rows={2} value={m.description} aria-label="What it shows" onChange={e => setMotif(m.id, {description: e.target.value})} />
              <input type="text" value={m.use} aria-label={m.polarity === 'avoid' ? 'What to stay away from' : 'How to use it'} onChange={e => setMotif(m.id, {use: e.target.value})} />
              {Object.keys(m.params).length > 0 && (
                <details className="fp-more">
                  <summary>Numbers</summary>
                  <div className="fp-motif-params">
                    {Object.entries(m.params).map(([k, v]) => (
                      <label key={k}><span>{k}</span><input type="number" step="any" value={v} onChange={e => setMotif(m.id, {params: {...m.params, [k]: Number(e.target.value)}})} /></label>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </li>
        ))}
      </ol>
      {notes.length > 0 && <details className="fp-more"><summary>{notes.length} adjustment{notes.length === 1 ? '' : 's'}</summary><ul className="fp-small">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>}

      {criteria && stale.length > 0 && <p className="fp-note">The checklist no longer matches the brief or the board ({stale.join('; ')}). Write it again before a run.</p>}
      {criteria && (
        <details className="fp-more" open>
          <summary>{theme ? `Theme checklist · ${criteria.criteria.length} · each counts as should, after the family's` : `Checklist for the critic · ${criteria.criteria.length}`}</summary>
          <ol className="fp-criteria">
            {criteria.criteria.map(c => (
              <li key={c.id} className={c.polarity === 'avoid' ? 'is-avoid' : ''}>
                <span>{c.text}</span>
                <em className="fp-muted">{theme ? 'should' : c.weight} · {c.source.kind === 'text' ? `“${c.source.quote}”` : regionLabel(c.source.regionId)}</em>
              </li>
            ))}
          </ol>
          {rejected.length > 0 && <p className="fp-small fp-muted">Dropped {rejected.length}: {rejected.map(r => r.reason).join('; ')}.</p>}
        </details>
      )}
    </div>
  );
}
