/**
 * The designs a stool's runs have finished: a grid of cards, and one design opened on the same sheet as any other
 * stool (3D, checks, assembly, cut sheet), rebuilt from its own file against the brief it was made for.
 */
import type {Brief} from '../../../flatpack/brief';
import {StoolsClient} from '../client';
import {isEarlier, nameOf, updateDesign, type SavedResult, type StoolDesign} from '../designs';
import {DesignSheet} from './DesignSheet';
import {MatchCompare} from './Match';
import {go, judge, stepHash} from './nav';
import {download, slug, when} from './util';

const agentName = (r: SavedResult) => (r.match ? 'Match' : r.candidateId.replace('cand-', 'Agent '));

/** Rebuild a saved design: its file runs in a fresh builder worker (to record its calls), and the judge replays them. */
async function rebuild(r: SavedResult, overrides: Record<string, number>) {
  const builder = new StoolsClient();
  try {
    const log = await builder.record(r.brief, r.source, overrides);
    return await judge.design(r.brief, {log}, overrides);
  } finally { builder.terminate(); }
}

/** What differs between the brief a design was made for and the current one, in a few words. */
function changes(was: Brief, now: Brief): string {
  const out: string[] = [];
  if (was.sheet.w !== now.sheet.w || was.sheet.h !== now.sheet.h || JSON.stringify(was.sheet.outline ?? null) !== JSON.stringify(now.sheet.outline ?? null) || (was.sheet.inset ?? 0) !== (now.sheet.inset ?? 0) || JSON.stringify(was.sheet.keepOut ?? null) !== JSON.stringify(now.sheet.keepOut ?? null)) out.push('the sheet');
  if (was.machine !== now.machine || (was.scale ?? 1) !== (now.scale ?? 1)) out.push('the machine');
  if (was.load.N !== now.load.N || was.load.kind !== now.load.kind) out.push('the load');
  if ((was.vibe ?? '') !== (now.vibe ?? '')) out.push('the style words');
  if (JSON.stringify(was.motifs) !== JSON.stringify(now.motifs)) out.push('the moodboard');
  return out.length ? out.join(', ') : 'the calibration';
}

export function Results({d, current, open}: {d: StoolDesign; current: Brief; open: string | null}) {
  const r = open ? d.results.find(x => x.id === open) : null;
  if (open && !r) return <p className="fp-muted">That design is no longer here. <a href={stepHash(d.id, 'generate')}>See the designs</a></p>;
  if (r) return <Detail d={d} r={r} current={current} />;
  if (!d.results.length) return null;
  // The picked one first, then the newest run, each run in its ranked order.
  const order = [...d.results].sort((a, b) => (b.id === d.picked ? 1 : 0) - (a.id === d.picked ? 1 : 0) || b.runId.localeCompare(a.runId) || (a.rank ?? 99) - (b.rank ?? 99) || a.at - b.at);
  return (
    <section aria-label="Designs">
      <h2 className="fp-label">Designs · {d.results.length}</h2>
      <ul className="fp-results">
        {order.map(x => (
          <li key={x.id}>
            <a className={'fp-result' + (d.picked === x.id ? ' is-picked' : '')} href={stepHash(d.id, 'generate', x.id)}>
              <div className="fp-result-img">{x.preview ? <img src={`data:image/jpeg;base64,${x.preview}`} alt="" /> : null}</div>
              <div className="fp-result-body">
                <div className="fp-result-head">
                  {x.rank ? <b className="fp-rank">#{x.rank}</b> : null}
                  <b>{agentName(x)}</b>
                  <span className="fp-muted fp-small">{when(x.at)}</span>
                  {d.picked === x.id && <span className="fp-tag">Picked</span>}
                </div>
                <p className="fp-small fp-clamp">{x.summary}</p>
                <p className="fp-small fp-muted fp-result-foot">
                  {x.size ? `${Math.round(x.size.w)} × ${Math.round(x.size.d)} × ${Math.round(x.size.h)} mm · ${x.parts} parts` : `${x.parts} parts`}
                  {isEarlier(x, current) ? ' · earlier brief' : ''}
                </p>
              </div>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Detail({d, r, current}: {d: StoolDesign; r: SavedResult; current: Brief}) {
  const earlier = isEarlier(r, current), picked = d.picked === r.id, name = `${slug(nameOf(d))}-${r.match ? 'match' : r.candidateId.replace('cand-', 'agent-')}`;
  const remove = () => {
    if (!confirm(`Remove ${agentName(r)}'s design from ${nameOf(d)}? This cannot be undone.`)) return;
    updateDesign(d.id, x => ({...x, results: x.results.filter(y => y.id !== r.id), picked: x.picked === r.id ? null : x.picked}));
    go(stepHash(d.id, 'generate'));
  };
  return (
    <div className="fp-work">
      <div className="fp-detail-head">
        <a className="fp-back" href={stepHash(d.id, 'generate')}>← Designs</a>
        <h2>{agentName(r)} <span className="fp-muted">· {when(r.at)}</span></h2>
        {r.rank ? <b className="fp-rank">#{r.rank}</b> : null}
        <button type="button" className={picked ? 'fp-btn' : 'fp-btn-quiet'} onClick={() => updateDesign(d.id, x => ({...x, picked: picked ? null : r.id}))}>{picked ? 'Picked' : 'Pick this one'}</button>
      </div>
      {earlier && <p className="fp-note">Made before {changes(r.brief, current)} changed. Its checks and files below are for the brief it was made for; generate again for the current one.</p>}
      {r.match ? <MatchCompare preview={r.preview} note={r.match} /> : <p className="fp-small">{r.summary}</p>}
      {r.direction && <p className="fp-small fp-muted">Direction: {r.direction}</p>}
      {r.relaxed.length > 0 && !r.match && <p className="fp-small fp-muted">Relaxed: {r.relaxed.join('; ')}</p>}
      <DesignSheet load={o => rebuild(r, o)} loadKey={r.id} initial={r.overrides} name={name} loadLabel={r.brief.load.label} />
      <details className="fp-more">
        <summary>More files</summary>
        <div className="fp-row-btns">
          {r.files && <button type="button" className="fp-btn-quiet" onClick={() => download(`${name}-report.md`, r.files!.report, 'text/markdown')}>Report</button>}
          <button type="button" className="fp-btn-quiet" onClick={() => download(`${name}-build.mjs`, r.source, 'text/javascript')}>build.mjs</button>
          <button type="button" className="fp-btn-quiet" onClick={remove}>Remove this design</button>
        </div>
      </details>
    </div>
  );
}
