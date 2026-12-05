/**
 * Testing a 1:4 model: which weight on the plywood model stands for the full-size load on the hardwood stool. There
 * is no one ratio (scale.ts), so the constraints step explains how it is found, and each design's sheet gives its own.
 */
import type {TestPlan} from '../../../flatpack/scale';

const lb = (x: number) => (x >= 20 ? Math.round(x) : Math.round(x * 2) / 2);
const pct = (u: number) => `${Math.round(u * 100)}%`;

/** How the test weight is worked out, for the constraints step. */
export function ModelWeights({wood, fullLb}: {wood: string; fullLb: number}) {
  return (
    <details className="fp-more">
      <summary>How the model's test weight is found</summary>
      <p className="fp-small">There is no single ratio. The model's plates are twice as thick as a true 1:4 model's, so each way of breaking scales differently, and solid {wood} is strong along its grain and weak across it where plywood is much the same both ways. So for each design the full-size stool is built in {wood} next to the model, both are loaded at the seat centre, and the test weight is what brings the model as close to breaking as the full-size stool is at {lb(fullLb)} lb.</p>
    </details>
  );
}

/** A design's test plan: the weight and what it tests, what the model cannot test and why, and every check. */
export function ModelTestPlan({test, holds}: {test: TestPlan; holds: boolean}) {
  const w = test.weakest, g = test.governs, same = !!w && !!g && w.key === g.key;
  return (
    <div className="fp-status">
      <h3 className="fp-label">Testing the 1:4 model</h3>
      {w && !same && (
        <p>A plywood model cannot test this stool's weak point, <b>{w.label}</b>: {w.modelLb === null ? 'the model does not load that way' : <>the model would need about {lb(w.modelLb)} lb, {w.modelLb >= test.fullLb ? 'more than' : 'a large share of'} the {lb(test.fullLb)} lb the full-size stool carries</>}, because 1/4 in plywood is far stronger than {test.wood} across the grain. Check that part in {test.wood} itself.</p>
      )}
      {g && test.testLb !== null
        ? <p>{same ? <>Put <b>{lb(test.testLb)} lb</b> on the seat centre</> : <>To test {g.label}, put <b>{lb(test.testLb)} lb</b> on the seat centre</>}, through a {Math.round(test.padMm)} mm ({(test.padMm / 25.4).toFixed(1)} in) pad. At that weight the model {same ? `uses as much of its strength at its weakest point (${g.label})` : 'uses as much of its strength that way'} as the full-size {test.wood} stool does at {lb(test.fullLb)} lb.</p>
        : !w && <p className="fp-muted">The model and the full-size stool could not be compared for this design.</p>}
      {!holds && <p className="fp-small fp-muted">The full-size stool does not hold its load yet, so a model test would only confirm that.</p>}
      <details className="fp-more">
        <summary>Every check</summary>
        {(test.modelBreaks || test.fullBreaks) && <p className="fp-small">Expected to break at the seat centre: {test.fullBreaks ? `the full-size stool at about ${lb(test.fullBreaks.lb)} lb (${test.fullBreaks.how})` : ''}{test.fullBreaks && test.modelBreaks ? ', ' : ''}{test.modelBreaks ? `the model at about ${lb(test.modelBreaks.lb)} lb (${test.modelBreaks.how})` : ''}.</p>}
        <table className="fp-table">
          <thead><tr><th>Check</th><th>Full size at {lb(test.fullLb)} lb</th><th>Model weight</th></tr></thead>
          <tbody>{test.checks.slice(0, 12).map(c => <tr key={c.key} className={c.testable ? '' : 'is-warn'}><td>{c.label}</td><td>{pct(c.fullUtil)}</td><td>{c.modelLb === null ? '—' : `${lb(c.modelLb)} lb`}{c.testable ? '' : ' (cannot test)'}</td></tr>)}</tbody>
        </table>
        <p className="fp-small fp-muted">Percentages are shares of expected strength (mean values: clear {test.wood} from the USDA Wood Handbook; birch plywood with an assumed 12% spread). A model weight is fair when it makes the model use the same share of its strength in the same way. Past half the full load it is not a scale test, so it is marked “cannot test”. Across the load sweeps the response stays within {Math.max(1, Math.round(test.nonlinearity * 100))}% of straight proportion. Not modelled: slack in the joints, crushing past the first give, and size (big solid parts split at lower stress than small samples).</p>
      </details>
    </div>
  );
}
