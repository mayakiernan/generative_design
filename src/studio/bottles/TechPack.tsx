import {useMemo} from 'react';
import {fmt} from './data';
import {changeOf, drawingOf, qaOf, qaState, qaSummary, specsOf, stlOf, zipOf, download, slug, type Design, type Draft} from './flow';

/**
 * What goes to the factory for a quote: a dimensioned drawing, the specs and QA summary, and the
 * 3D file. Sending marks the concept "Sent for quote" and puts it on the Factory page.
 */
export function TechPack({title, design, draft, onBack, onSend, onFactory, logo}: {
  title: string;
  design: Design | null;
  draft: Draft | undefined;
  onBack: () => void;
  onSend: () => void;
  onFactory: () => void;
  logo: React.ReactNode;
}) {
  const wall = design && design.p.wall === 'double' ? `Double · ${Number(design.p.gap_mm).toFixed(1)} mm gap` : 'Single';
  const svg = useMemo(() => (design ? drawingOf(design.prof, design.m, title, wall) : ''), [design, title, wall]);
  const qaNow = qaState(draft);
  const tests = design ? qaOf(design.m, design.ev, qaNow.neckMm) : [];
  const change = changeOf(draft);
  const qa = qaSummary(draft).label.replace(/^QA /, '').replace(/^passed/, 'Passed').replace(/^failing/, 'Failing').replace(/^not run/, 'Not run');
  const base = slug(title);
  const files = design ? [
    {name: base + '.stl', kind: '3D', text: stlOf(design.prof, base)},
    {name: base + '_drawing.svg', kind: 'Drawing', text: svg},
    {name: 'specs-and-qa.txt', kind: 'Specs', text: specsOf(title, design, tests, qaNow.runs, qaNow.neckMm)},
  ] : [];

  return (
    <div className="bt">
      <div className="bt-top">
        {logo}
        <button type="button" className="bp-season-back" onClick={onBack}><span aria-hidden="true">↖</span>Team review</button>
      </div>
      <h1 className="bt-title">Tech pack files · {title}</h1>
      {!design ? <p className="bt-empty">Loading the design</p> : (
        <div className="bt-body">
          <figure className="bt-drawing">
            <img src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)} alt={`Dimensioned drawing: height ${Math.round(Number(design.m.height_mm))} mm, body diameter ${Math.round(Number(design.m.max_d_mm))} mm, mouth ${Math.round(Number(design.m.mouth_id_mm))} mm, and a top view`} />
          </figure>
          <div className="bt-side">
            <details className="bt-more">
              <summary>Specs · {fmt(Math.round(Number(design.m.capacity_ml)), 'mL')} · QA {qa.toLowerCase()}{change ? ' · 1 change' : ''}<span aria-hidden="true">↓</span></summary>
              <dl className="bt-specs">
                <dt>Capacity</dt><dd>{fmt(Math.round(Number(design.m.capacity_ml)), 'mL')}</dd>
                <dt>Material</dt><dd>304 stainless</dd>
                <dt>Walls</dt><dd>{wall}</dd>
                <dt>Mouth</dt><dd>{fmt(Math.round(Number(design.m.mouth_id_mm)), 'mm')}{design.ev.fails.tooling.length ? '' : ' · standard lid'}</dd>
                <dt>QA</dt><dd>{qa}</dd>
                {change && <><dt>Changed in QA</dt><dd>{change}</dd></>}
              </dl>
            </details>
            <details className="bt-more">
              <summary>Files · {files.length}<span aria-hidden="true">↓</span></summary>
              <ul className="bt-files">{files.map(f => <li key={f.name}><span>{f.name}</span><small>{f.kind}</small></li>)}</ul>
            </details>
            {draft?.sentAt ? (
              <button type="button" className="bt-sent" onClick={onFactory}>
                <span>Sent for quote · see Factory</span><i aria-hidden="true">↗</i>
              </button>
            ) : (
              <button type="button" className="bt-primary" onClick={onSend}>Send for quote <span aria-hidden="true">↗</span></button>
            )}
            <button type="button" className="bt-secondary" onClick={() => download(base + '-tech-pack.zip', zipOf(files))}>Download tech pack <span aria-hidden="true">↓</span></button>
          </div>
        </div>
      )}
    </div>
  );
}
