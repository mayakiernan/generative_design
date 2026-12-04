/**
 * A drawing pad in real inches, made for a finger or an Apple Pencil. Freehand: one stroke, closed for you. Points:
 * tap corners for straight edges. Symmetric: draw one half (either side) and it is mirrored about the centre line.
 * Once the Pencil has touched the pad, finger touches are ignored, so a resting palm does not draw.
 * The outline is kept as drawn: only pointer jitter (under about 1/2 mm) is smoothed away.
 */
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {selfCrosses, simplifyLine, type Pt} from '../../stools2/engine';

export interface Frame {x0: number; x1: number; y0: number; y1: number}
export interface Guide {y: number; label: string; kind: 'floor' | 'seat'}

interface Props {
  value: Pt[] | null;
  onChange: (pts: Pt[] | null) => void;
  frame: Frame;
  symmetric: boolean;
  onSymmetric: (s: boolean) => void;
  guides?: Guide[];
  /** A shaded band (the seat's thickness on the leg pad). */
  band?: {y0: number; y1: number; label: string};
  /** Something drawn under the stroke (for context). */
  under?: ReactNode;
  emptyHint: string;
}

type Mode = 'free' | 'points';

function closeHalf(half: Pt[]): Pt[] {
  if (half.length < 2) return half;
  const h: Pt[] = [[0, half[0][1]], ...half, [0, half[half.length - 1][1]]];
  const back = h.slice(1, -1).reverse().map(([x, y]) => [-x, y] as Pt);
  return [...h, ...back];
}

/** How hard freehand strokes are smoothed: 0 off, 3 very smooth. */
export type Smooth = 0 | 1 | 2 | 3;
const SMOOTH_LABEL = ['Off', 'Low', 'Medium', 'High'];
/** Live stroke: the line trails the pen (a lazy brush), so small wobbles never reach it. */
const FOLLOW = [1, 0.5, 0.3, 0.18];
/** Finished stroke: points every 0.08 in, then averaged over this many either side, twice. */
const WINDOW = [0, 2, 5, 9];

/** Even spacing along the stroke, so smoothing does not depend on how fast the pen moved. */
function resample(pts: Pt[], step: number): Pt[] {
  if (pts.length < 2) return pts;
  const out: Pt[] = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], L = Math.hypot(bx - ax, by - ay);
    let d = step - carry;
    while (d <= L) { out.push([ax + ((bx - ax) * d) / L, ay + ((by - ay) * d) / L]); d += step; }
    carry = L - (d - step);
  }
  const last = pts[pts.length - 1], end = out[out.length - 1];
  if (Math.hypot(last[0] - end[0], last[1] - end[1]) > step * 0.3) out.push(last);
  return out;
}

/** Moving average over w points either side; a closed loop wraps round, an open one keeps its ends. */
function average(pts: Pt[], w: number, closed: boolean): Pt[] {
  if (w < 1 || pts.length < 5) return pts;
  const n = pts.length;
  return pts.map((p, i) => {
    if (!closed && (i === 0 || i === n - 1)) return p;
    let x = 0, y = 0, c = 0;
    for (let k = -w; k <= w; k++) {
      const j = closed ? (i + k + n) % n : Math.min(n - 1, Math.max(0, i + k));
      const wt = w + 1 - Math.abs(k);
      x += pts[j][0] * wt; y += pts[j][1] * wt; c += wt;
    }
    return [x / c, y / c] as Pt;
  });
}

export function finishStroke(stroke: Pt[], symmetric: boolean, level: Smooth = 3): Pt[] {
  const w = WINDOW[level];
  let pts = resample(stroke, 0.08);
  if (symmetric) pts = pts.map(([x, y]) => [Math.abs(x), y] as Pt);
  for (let pass = 0; pass < 2; pass++) pts = average(pts, w, !symmetric);
  const s = simplifyLine(pts, level ? 0.008 : 0.02);
  if (!symmetric) return s;
  return closeHalf(s);
}

export function DrawPad({value, onChange, frame, symmetric, onSymmetric, guides = [], band, under, emptyHint}: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const [mode, setMode] = useState<Mode>('free');
  const [stroke, setStroke] = useState<Pt[] | null>(null);
  const [corners, setCorners] = useState<Pt[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState<Smooth>(() => { try { const v = Number(localStorage.getItem('stools2.smooth')); return (v >= 0 && v <= 3 && localStorage.getItem('stools2.smooth') !== null ? v : 3) as Smooth; } catch { return 3; } });
  const pickLevel = (v: Smooth) => { setLevel(v); try { localStorage.setItem('stools2.smooth', String(v)); } catch { /* not kept */ } };
  const penSeen = useRef(false);
  const active = useRef<number | null>(null);
  const strokeRef = useRef<Pt[] | null>(null);
  const lastPen = useRef<Pt | null>(null);
  const putStroke = (v: Pt[] | null) => { strokeRef.current = v; setStroke(v); };
  // One step back: the shape before the last stroke, Clear or closed shape.
  const prev = useRef<Pt[] | null | undefined>(undefined);
  const [canUndo, setCanUndo] = useState(false);
  const commit = (pts: Pt[] | null) => { prev.current = value; setCanUndo(true); onChange(pts); };

  useEffect(() => { setCorners([]); }, [mode, symmetric]);

  const toInches = (e: React.PointerEvent): Pt => {
    const s = svg.current!, m = s.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return [p.x, -p.y];
  };
  const accept = (pts: Pt[]) => {
    if (pts.length < 3) { setError('That is too small to be a shape. Try again.'); return; }
    if (selfCrosses(pts)) { setError('The outline crosses itself. Undo, or clear it and draw again.'); commit(pts); return; }
    setError(null);
    commit(pts);
  };
  const usable = (e: React.PointerEvent) => {
    if (e.pointerType === 'pen') penSeen.current = true;
    return !(penSeen.current && e.pointerType === 'touch');
  };

  const down = (e: React.PointerEvent) => {
    if (!usable(e) || active.current !== null) return;
    e.preventDefault();
    const q = toInches(e);
    if (mode === 'points') {
      const first = corners[0];
      if (!symmetric && first && corners.length >= 3 && Math.hypot(q[0] - first[0], q[1] - first[1]) < 0.5) { accept(corners); setCorners([]); return; }
      setCorners(c => [...c, symmetric ? [Math.abs(q[0]), q[1]] : q]);
      return;
    }
    active.current = e.pointerId;
    try { svg.current!.setPointerCapture(e.pointerId); } catch { /* not a live pointer */ }
    putStroke([q]);
  };
  const move = (e: React.PointerEvent) => {
    if (active.current !== e.pointerId || !strokeRef.current) return;
    const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
    const raw = (evs.length ? evs : [e.nativeEvent]).map(ev => toInches({clientX: ev.clientX, clientY: ev.clientY} as React.PointerEvent));
    // Lazy brush: each new point moves only part of the way from the last drawn point toward the pen.
    const f = FOLLOW[level], next = [...strokeRef.current];
    for (const q of raw) { const p = next[next.length - 1]; next.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]); }
    lastPen.current = raw[raw.length - 1];
    putStroke(next);
  };
  const up = (e: React.PointerEvent) => {
    if (active.current !== e.pointerId) return;
    active.current = null;
    // Catch the trailing line up to where the pen lifted.
    const s = [...(strokeRef.current ?? []), ...(lastPen.current ? [lastPen.current] : [])];
    lastPen.current = null;
    putStroke(null);
    // A tap or a brush of the palm (under an inch of travel) leaves the shape alone.
    let travel = 0;
    for (let i = 1; i < s.length; i++) travel += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
    if (s.length < 4 || travel < 1) return;
    accept(finishStroke(s, symmetric, level));
  };

  const clear = () => { commit(null); putStroke(null); setCorners([]); setError(null); };
  const undo = () => { if (prev.current === undefined) return; const back = prev.current; prev.current = undefined; setCanUndo(false); setError(null); onChange(back); };
  const finishPoints = () => {
    if (symmetric ? corners.length < 2 : corners.length < 3) return;
    accept(symmetric ? closeHalf(corners) : corners);
    setCorners([]);
  };

  const {x0, x1, y0, y1} = frame, W = x1 - x0, H = y1 - y0;
  const path = (pts: Pt[], close: boolean) => pts.length ? `M${pts.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L')}${close ? 'Z' : ''}` : '';
  const live: Pt[] | null = stroke ? (symmetric ? stroke.map(([x, y]) => [Math.abs(x), y] as Pt) : stroke) : null;
  const liveCorners = symmetric && corners.length ? [...corners, ...corners.slice().reverse().map(([x, y]) => [-x, y] as Pt)] : corners;
  const grid: ReactNode[] = [];
  for (let x = Math.ceil(x0); x <= x1; x++) grid.push(<line key={'x' + x} x1={x} x2={x} y1={-y1} y2={-y0} className={x % 6 === 0 ? 'd2-grid6' : 'd2-grid'} />);
  for (let y = Math.ceil(y0); y <= y1; y++) grid.push(<line key={'y' + y} y1={-y} y2={-y} x1={x0} x2={x1} className={y % 6 === 0 ? 'd2-grid6' : 'd2-grid'} />);
  const bad = !!error && !!value;

  return (
    <div className="d2-pad">
      <div className="d2-tools">
        <div className="d2-seg" role="group" aria-label="Drawing mode">
          <button type="button" aria-pressed={mode === 'free'} onClick={() => setMode('free')}>Freehand</button>
          <button type="button" aria-pressed={mode === 'points'} onClick={() => setMode('points')}>Straight lines</button>
        </div>
        <button type="button" className="d2-toggle" aria-pressed={symmetric} onClick={() => onSymmetric(!symmetric)}>
          <span aria-hidden="true">{symmetric ? '◧' : '▢'}</span> Symmetric
        </button>
        {mode === 'free' && (
          <label className="d2-smooth">
            <span>Smoothing</span>
            <select value={level} onChange={e => pickLevel(Number(e.target.value) as Smooth)}>
              {SMOOTH_LABEL.map((l, i) => <option key={l} value={i}>{l}</option>)}
            </select>
          </label>
        )}
        <span className="d2-spacer" />
        {mode === 'points' && corners.length > 0 && <>
          <button type="button" className="d2-btn" onClick={() => setCorners(c => c.slice(0, -1))}>Undo point</button>
          <button type="button" className="d2-btn d2-btn-go" disabled={symmetric ? corners.length < 2 : corners.length < 3} onClick={finishPoints}>Close shape</button>
        </>}
        <button type="button" className="d2-btn" onClick={undo} disabled={!canUndo}>Undo</button>
        <button type="button" className="d2-btn" onClick={clear} disabled={!value && !stroke && !corners.length}>Clear</button>
      </div>
      <div className="d2-canvas">
        <svg ref={svg} viewBox={`${x0} ${-y1} ${W} ${H}`} preserveAspectRatio="xMidYMid meet" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} role="img" aria-label="Drawing pad, one square is one inch">
          <rect x={x0} y={-y1} width={W} height={H} className="d2-paper" />
          {band && <><rect x={x0} y={-band.y1} width={W} height={band.y1 - band.y0} className="d2-band" /><text x={x0 + 0.3} y={-(band.y0 + band.y1) / 2} className="d2-guide-label" dominantBaseline="central">{band.label}</text></>}
          {grid}
          {symmetric && <line x1={0} x2={0} y1={-y1} y2={-y0} className="d2-axis" />}
          {guides.map(g => <g key={g.label}><line x1={x0} x2={x1} y1={-g.y} y2={-g.y} className={`d2-guide d2-guide-${g.kind}`} /><text x={x1 - 0.3} y={-g.y - 0.35} textAnchor="end" className="d2-guide-label">{g.label}</text></g>)}
          {under}
          {value && <path d={path(value, true)} className={(bad ? 'd2-shape is-bad' : 'd2-shape') + (live ? ' is-faded' : '')} />}
          {live && <path d={path(live, false)} className="d2-live" />}
          {live && symmetric && <path d={path(live.map(([x, y]) => [-x, y] as Pt), false)} className="d2-live d2-ghost" />}
          {liveCorners.length > 0 && <path d={path(liveCorners, false)} className="d2-live" />}
          {corners.map((c, i) => <circle key={i} cx={c[0]} cy={-c[1]} r={i === 0 ? 0.28 : 0.18} className={i === 0 ? 'd2-corner d2-first' : 'd2-corner'} />)}
          <text x={x0 + 0.4} y={-y0 - 0.4} className="d2-scale">1 square = 1 in</text>
        </svg>
        {!value && !stroke && !corners.length && <p className="d2-empty">{emptyHint}</p>}
      </div>
      {error && <p className="d2-error" role="alert">{error}</p>}
    </div>
  );
}
