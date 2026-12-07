import {useRef, useState, type PointerEvent, type ReactNode} from 'react';
import type {Pt} from '../../stools2/engine';

const length = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function PlacementPad({outline, holes = [], line, onChange, label, children}: {
  outline: Pt[]; holes?: Pt[][]; line?: [Pt, Pt]; onChange: (line?: [Pt, Pt]) => void; label: string; children?: ReactNode;
}) {
  const anchor = useRef<{point: Pt; pointer: number} | null>(null);
  const [first, setFirst] = useState<Pt | null>(null);
  const [live, setLive] = useState<[Pt, Pt] | null>(null);
  const xs = outline.map(([x]) => x), ys = outline.map(([, y]) => y);
  const minX = Math.min(...xs) - 0.6, maxX = Math.max(...xs) + 0.6;
  const minY = Math.min(...ys) - 0.6, maxY = Math.max(...ys) + 0.6;
  const toPoint = (event: PointerEvent<SVGSVGElement>): Pt => {
    const inverse = event.currentTarget.getScreenCTM()?.inverse();
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
    return [Math.max(minX, Math.min(maxX, p.x)), Math.max(minY, Math.min(maxY, -p.y))];
  };
  const shown = live ?? line;
  return (
    <>
      <svg viewBox={`${minX} ${-maxY} ${maxX - minX} ${maxY - minY}`} aria-label={label}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          const next = toPoint(e);
          if (first) {
            if (length(first, next) >= 0.25) { onChange([first, next]); setFirst(null); }
            return;
          }
          anchor.current = {point: next, pointer: e.pointerId};
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => { if (anchor.current?.pointer === e.pointerId) setLive([anchor.current.point, toPoint(e)]); }}
        onPointerUp={e => {
          if (anchor.current?.pointer !== e.pointerId) return;
          const start = anchor.current.point, finish = toPoint(e);
          if (length(start, finish) >= 0.25) onChange([start, finish]); else setFirst(start);
          anchor.current = null;
          setLive(null);
        }}
        onPointerCancel={() => { anchor.current = null; setLive(null); }}>
        <path className="d2-connector-leg" fillRule="evenodd" d={[outline, ...holes].map(loop => `M${loop.map(([x, y]) => `${x} ${-y}`).join('L')}Z`).join(' ')} />
        {children}
        {shown && <line className="d2-connector-mark" x1={shown[0][0]} y1={-shown[0][1]} x2={shown[1][0]} y2={-shown[1][1]} />}
        {first && <circle className="d2-connector-point" cx={first[0]} cy={-first[1]} r={0.18} />}
      </svg>
      <button type="button" className="d2-link" disabled={!line && !first} onClick={() => { onChange(undefined); setFirst(null); }}>Clear placement line</button>
    </>
  );
}
