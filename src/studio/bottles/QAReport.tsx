import {useState} from 'react';
import type {Profile} from './vendor/model.mjs';
import {qaOf, qaPassed, type Design, type QaTest} from './flow';

/** The outline of a profile, mirrored about its axis, scaled into a w×h box (base at the bottom). */
export function profilePath(prof: Profile, w: number, h: number, pad = 6): string {
  const H = prof.z[prof.z.length - 1] || 1, R = Math.max(...prof.r) || 1;
  const s = Math.min((w - 2 * pad) / (2 * R), (h - 2 * pad) / H), cx = w / 2, base = h - pad;
  const right = prof.z.map((z, i) => `${(cx + prof.r[i] * s).toFixed(1)},${(base - z * s).toFixed(1)}`);
  const left = prof.z.slice().reverse().map((z, i) => `${(cx - prof.r[prof.r.length - 1 - i] * s).toFixed(1)},${(base - z * s).toFixed(1)}`);
  return 'M' + left.join('L') + 'L' + right.join('L') + 'Z';
}

const DROP = [['0', '#2238D8'], ['.2', '#2E8BEA'], ['.32', '#2440DA'], ['.7', '#1F34C8'], ['1', '#2E6FE6']];
const HOT = [['0', '#C81E1E'], ['.08', '#E5481F'], ['.18', '#F0C419'], ['.32', '#2EC4D8'], ['.5', '#2440DA'], ['1', '#1F34C8']];
const COOL = [['0', '#4CC35A'], ['.08', '#2EC4D8'], ['.18', '#2E8BEA'], ['.32', '#2EC4D8'], ['.5', '#2440DA'], ['1', '#1F34C8']];
const SCALE = 'linear-gradient(#C81E1E, #F0C419 30%, #4CC35A 50%, #2EC4D8 65%, #2238D8)';

function ColourMap({prof, stops, label, id}: {prof: Profile; stops: string[][]; label: string; id: string}) {
  return (
    <svg className="bq-map" viewBox="0 0 200 420" role="img" aria-label={label}>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">{stops.map(([o, c]) => <stop key={o} offset={o} stopColor={c} />)}</linearGradient>
        <linearGradient id={id + '-shade'} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity=".35" /><stop offset=".4" stopColor="#fff" stopOpacity=".28" /><stop offset=".6" stopColor="#fff" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity=".35" />
        </linearGradient>
      </defs>
      <path d={profilePath(prof, 200, 420)} fill={`url(#${id})`} />
      <path d={profilePath(prof, 200, 420)} fill={`url(#${id}-shade)`} />
    </svg>
  );
}

function Scale({title, ticks}: {title: string; ticks: string[]}) {
  return (
    <div className="bq-scale">
      <span>{title}</span>
      <div><i style={{background: SCALE}} aria-hidden="true" /><ol>{ticks.map(t => <li key={t}>{t}</li>)}</ol></div>
      <span className="bq-fine">Illustrative</span>
    </div>
  );
}

function Chip({t}: {t: QaTest}) {
  return <span className={'bq-chip bq-' + t.status}>{t.status === 'pass' ? 'Pass' : t.status === 'fail' ? 'Fail' : 'Not run'}</span>;
}

/**
 * QA for one design: drop and heat, each with its colour map, a result and, when it fails, the
 * failure point and a change to try. Applying the change re-runs the tests.
 */
export function QAReport({design, fixed, title, onClose, onSpace, onFix, onSave, saved}: {
  design: Design | null;
  fixed: boolean;
  title: string;
  onClose: () => void;
  onSpace: () => void;
  onFix: () => void;
  onSave: () => void;
  saved: boolean;
}) {
  const [testId, setTestId] = useState<QaTest['id']>('drop');
  const [showFix, setShowFix] = useState(false);
  if (!design) return <main className="bq"><p className="bq-empty">Loading the design</p></main>;
  const tests = qaOf(design.m, design.ev, fixed);
  const test = tests.find(t => t.id === testId) ?? tests[0];
  const heat = tests.find(t => t.id === 'heat');
  const next = test.id === 'drop' && heat && heat.status !== 'not-run' ? heat : null;
  const passedAll = qaPassed(tests);
  const passText = next ? 'Passed. Next: heat test' : (test.id === 'heat' ? test.result.replace(/; target.*/, '') + '. ' : 'Passed. ') + (!passedAll ? 'Fix the failing test first' : saved ? 'Saved for review' : 'Next: save for review');
  const passGo = () => (next ? setTestId(next.id) : passedAll ? onSave() : setTestId(tests.find(t => t.status === 'fail')?.id ?? test.id));
  const failing = tests.find(t => t.status === 'fail');

  return (
    <div className="bq">
      <aside className="bq-tests" aria-label="Tests">
        <button type="button" className="bq-close" aria-label="Close QA" onClick={onClose}>×</button>
        {tests.map(t => (
          t.status === 'not-run'
            ? <div key={t.id} className="bq-test bq-off"><span>{t.name}</span><Chip t={t} /></div>
            : <button key={t.id} type="button" className="bq-test" aria-pressed={t.id === test.id && !showFix} onClick={() => { setTestId(t.id); setShowFix(false); }}>
                <span>{t.name}</span><Chip t={t} />
              </button>
        ))}
      </aside>

      <main className="bq-main">
        <div className="bq-top">
          <h1>QA · {title}</h1>
          <button type="button" onClick={onSpace}>Design space <span aria-hidden="true">↗</span></button>
        </div>

        {!showFix && <>
          <div className="bq-setup">{test.setup.map(s => <span key={s}>{s}</span>)}</div>
          <div className="bq-stage">
            {test.id === 'drop'
              ? <ColourMap id="bq-drop" prof={design.prof} stops={DROP} label="Drop test: displacement across the bottle, highest at the shoulder" />
              : <ColourMap id="bq-heat" prof={design.prof} stops={test.status === 'fail' ? HOT : COOL} label={test.status === 'fail' ? 'Heat test: the neck runs hot, the body stays cool' : 'Heat test: the neck stays cool'} />}
            {test.id === 'drop' ? <Scale title="Dent depth, mm" ticks={['0.8', '0.6', '0.4', '0.2', '0']} /> : <Scale title="Outside surface, °C" ticks={['60', '50', '40', '30', '20']} />}
          </div>
          {test.status === 'pass' ? (
            <button type="button" className="bq-result bq-result-pass" onClick={passGo}>
              <span><b>Success</b><small>{passText}</small></span>
              <i aria-hidden="true">↗</i>
            </button>
          ) : (
            <div className="bq-result bq-result-fail">
              <span><b>Failed</b><small>{test.result}</small></span>
              <button type="button" onClick={() => setShowFix(true)}>Modify design <span aria-hidden="true">↗</span></button>
            </div>
          )}
        </>}

        {showFix && failing && (
          <div className="bq-fix">
            <ColourMap id="bq-fix-map" prof={design.prof} stops={failing.id === 'heat' ? HOT : DROP} label="The failing design" />
            <section aria-label="Failure point">
              <h2>Failure point: {failing.id === 'heat' ? 'heat leaks at the neck' : 'the wall dents'}</h2>
              <dl>
                <dt>Recommended change</dt>
                <dd>{failing.id === 'heat' ? 'Carry the vacuum gap 8 mm higher into the neck' : 'Outer wall to 0.5 mm'}</dd>
                <dt>Cost change</dt>
                <dd>$—, priced with the quote</dd>
              </dl>
              <button type="button" className="bq-primary" onClick={() => { onFix(); setShowFix(false); }}>Apply and resimulate <span aria-hidden="true">↗</span></button>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
