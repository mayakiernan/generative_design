/** Draw and edit an outline on an inch grid with mouse, touch, or pen. */
import {useEffect, useId, useMemo, useRef, useState, type ReactNode} from 'react';
import {seatShapePoints, selfCrosses, simplifyLine, type Pt, type SeatShapeKind} from '../../stools2/engine';

import {connectOutlines, editableOutline, openingsInside, editingHandles, extendDraft, insertHandle, mirroredIndices, moveHandle, type DraftEnd} from '../../stools2/outline';

export interface Frame {x0: number; x1: number; y0: number; y1: number}
export interface Guide {y: number; label: string; kind: 'floor' | 'seat'}

interface Props {
  value: Pt[] | null;
  draft?: Pt[];
  holes?: Pt[][];
  onChange: (outline: Pt[] | null, draft: Pt[], holes: Pt[][]) => void;
  frame: Frame;
  symmetric: boolean;
  onSymmetric?: (s: boolean) => void;
  guides?: Guide[];
  /** Something drawn under the stroke (for context). */
  under?: ReactNode;
  over?: ReactNode;
  canvasAction?: ReactNode;
  canvasControls?: ReactNode;
  emptyHint: string;
  gridTitle?: string;
  recoverOutline?: boolean;
  sideLabels?: [left: string, right: string];
  canvasHeader?: ReactNode;
  helpBelow?: boolean;
  hideZoom?: boolean;
  onPendingCombination?: (pending: boolean) => void;
  shapeTools?: (stamp: SeatShapeKind | 'free' | null, setStamp: (kind: SeatShapeKind | 'free') => void) => ReactNode;
}

type Mode = 'free' | 'points' | 'edit' | 'combine';
const ZOOM_LEVELS = [1, 1.5, 2, 3];
const distance = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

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
  if (distance(last, end) > 1e-8) out.push(last);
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

function finishStroke(stroke: Pt[], level: Smooth): Pt[] {
  const w = WINDOW[level];
  let pts = resample(stroke, 0.08);
  for (let pass = 0; pass < 2; pass++) pts = average(pts, w, false);
  return simplifyLine(pts, level ? 0.008 : 0.02);
}

const NO_OPENINGS: Pt[][] = [];

export function DrawPad({value: savedOutline, draft: corners = [], holes = NO_OPENINGS, onChange, frame, symmetric, onSymmetric, guides = [], under, over, canvasAction, canvasControls, emptyHint, gridTitle, recoverOutline, sideLabels, canvasHeader, helpBelow, hideZoom, shapeTools, onPendingCombination}: Props) {
  const value = useMemo(() => recoverOutline && savedOutline ? editableOutline(savedOutline, holes) : savedOutline,
    [recoverOutline, savedOutline, holes]);
  const svg = useRef<SVGSVGElement>(null);
  const clipId = useId();
  const [mode, setMode] = useState<Mode>(() => value && !corners.length ? 'edit' : 'free');
  const [pieces, setPieces] = useState<Pt[][]>([]);
  const [includeOutline, setIncludeOutline] = useState(true);
  const [stamp, setStamp] = useState<SeatShapeKind | 'free'>('circle');
  const combining = mode === 'combine';
  const usingShapes = combining || mode === 'points';
  useEffect(() => { onPendingCombination?.(pieces.length > 0); }, [pieces.length, onPendingCombination]);
  const [stroke, setStroke] = useState<Pt[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState<Smooth>(() => { try { const v = Number(localStorage.getItem('stools2.smooth')); return (v >= 0 && v <= 3 && localStorage.getItem('stools2.smooth') !== null ? v : 3) as Smooth; } catch { return 3; } });
  const pickLevel = (v: Smooth) => { setLevel(v); try { localStorage.setItem('stools2.smooth', String(v)); } catch { /* not kept */ } };
  const active = useRef<number | null>(null);
  const strokeRef = useRef<Pt[] | null>(null);
  const [draftEnd, setDraftEnd] = useState<DraftEnd>('end');
  const strokeEnd = useRef<DraftEnd>('end');
  const putStroke = (v: Pt[] | null) => { strokeRef.current = v; setStroke(v); };
  const history = useRef<{outline: Pt[] | null; draft: Pt[]; holes: Pt[][]}[]>([]);
  const future = useRef<{outline: Pt[] | null; draft: Pt[]; holes: Pt[][]}[]>([]);
  const [selected, select] = useState<number | null>(null);
  const drag = useRef<{
    points: Pt[];
    index: number;
    handles: number[];
    pairing: number[] | null;
  } | null>(null);
  const pinned = useRef(new WeakSet<Pt>());
  const [zoomIndex, setZoomIndex] = useState(0);
  const [zoomCenter, setZoomCenter] = useState<Pt | null>(null);
  const [panning, setPanning] = useState(false);
  const pan = useRef<{pointer: Pt; center: Pt; pixelsPerInch: number} | null>(null);
  const {x0, x1, y0, y1} = frame, W = x1 - x0, H = y1 - y0;
  const zoom = ZOOM_LEVELS[zoomIndex];
  const w = W / zoom, h = H / zoom;
  const clampCenter = ([x, y]: Pt, factor: number): Pt => {
    const dx = W / (2 * factor), dy = H / (2 * factor);
    return [Math.max(x0 + dx, Math.min(x1 - dx, x)), Math.max(y0 + dy, Math.min(y1 - dy, y))];
  };
  const center = clampCenter(zoomCenter ?? [(x0 + x1) / 2, (y0 + y1) / 2], zoom);
  const left = center[0] - w / 2, top = center[1] + h / 2;
  const pairing = useMemo(() => symmetric && value ? mirroredIndices(value) : null, [symmetric, value]);
  const handles = mode === 'edit' && value ? editingHandles(value, pairing, pinned.current) : [];
  const pickMode = (next: Mode) => {
    if (active.current !== null) return;
    setMode(next);
    setPanning(false);
    select(null);
    setError(null);
  };
  const changeZoom = (next: number) => {
    if (active.current !== null) return;
    setZoomIndex(next);
    setZoomCenter(next > zoomIndex && selected !== null && value ? value[selected] : next ? center : null);
    if (!next) setPanning(false);
  };
  const [preview, setPreview] = useState<Pt[] | null>(null);
  const previewRef = useRef<Pt[] | null>(null);
  const showPreview = (pts: Pt[] | null) => { previewRef.current = pts; setPreview(pts); };
  const apply = (outline: Pt[] | null, draft: Pt[], nextHoles = outline ? holes : []) => {
    history.current.push({outline: value, draft: corners, holes});
    future.current = [];
    onChange(outline, draft, nextHoles);
    setError(null);
  };
  const restore = (from: typeof history, to: typeof history) => {
    if (active.current !== null) return;
    const state = from.current.pop();
    if (!state) return;
    to.current.push({outline: value, draft: corners, holes});
    onChange(state.outline, state.draft, state.holes);
    if (!state.outline && mode === 'edit') setMode('free');
    select(null);
    setError(null);
  };

  const toInches = (e: {clientX: number; clientY: number}): Pt => {
    const s = svg.current!, m = s.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return [p.x, -p.y];
  };
  const checkOutline = (pts: Pt[], nextHoles: Pt[][]) => {
    const clean = pts.filter((p, i) => distance(p, pts[(i + pts.length - 1) % pts.length]) > 0.0001);
    const twiceArea = clean.reduce((sum, [x, y], i) => {
      const [u, v] = clean[(i + 1) % clean.length];
      return sum + x * v - y * u;
    }, 0);
    if (clean.length < 3 || Math.abs(twiceArea) < 0.01 || selfCrosses(clean)) {
      return {error: 'Make one closed outline with area and no crossing edges.'} as const;
    }
    if (nextHoles.length && !openingsInside(clean, nextHoles)) {
      return {error: 'Keep the outside edge clear of the interior openings.'} as const;
    }
    return {clean} as const;
  };
  const accept = (pts: Pt[], draft: Pt[] = []) => {
    const nextHoles = mode === 'edit' ? holes : [];
    const checked = checkOutline(pts, nextHoles);
    if (!checked.clean) {
      setError(checked.error);
      return false;
    }
    apply(checked.clean, draft, nextHoles);
    return true;
  };
  const stampLoop = (a: Pt, b: Pt): Pt[] => {
    if (stamp === 'free') return [];
    const width = Math.abs(b[0] - a[0]), depth = Math.abs(b[1] - a[1]);
    const size = stamp === 'rectangle' ? width : Math.max(width, depth);
    if (size < 0.15 || (stamp === 'rectangle' && depth < 0.15)) return [];
    const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
    const shape = stamp === 'rectangle' ? {kind: stamp, size, depth, radius: 0} as const : {kind: stamp, size, radius: 0};
    return seatShapePoints(shape).map(([x, y]): Pt => [x + cx, y + cy]);
  };
  const connect = () => {
    const result = connectOutlines(pieces, symmetric, includeOutline && value ? [value, ...holes] : []);
    if (!result) {
      setError('Overlap the shapes so they connect into one piece.');
      return;
    }
    apply(result.outline, [], result.holes);
    setPieces([]);
    pickMode('edit');
  };
  const drawingPoint = ([x, y]: Pt): Pt => [symmetric ? Math.abs(x) : x, y];
  const capture = (e: React.PointerEvent) => {
    active.current = e.pointerId;
    try { e.currentTarget.setPointerCapture(e.pointerId); }
    catch { /* The pointer may have ended before capture was available. */ }
  };
  const finish = () => {
    if (active.current === null && accept(symmetric ? closeHalf(corners) : corners)) {
      setDraftEnd('end');
      pickMode('edit');
    }
  };

  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    if (active.current !== null || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    const q = toInches(e);
    if (panning) {
      pan.current = {pointer: [e.clientX, e.clientY], center, pixelsPerInch: svg.current!.getScreenCTM()!.a};
      capture(e);
      return;
    }
    if (q[0] < left || q[0] > left + w || q[1] > top || q[1] < top - h) return;
    if (mode === 'edit') {
      if (!value) return;
      const hitRadius = (e.pointerType === 'touch' ? 13 : 8) / svg.current!.getScreenCTM()!.a;
      let vertex = -1, nearest = hitRadius;
      handles.forEach(i => {
        const gap = distance(q, value[i]);
        if (gap < nearest) { vertex = i; nearest = gap; }
      });
      const beginDrag = (points: Pt[], index: number, pairs: number[] | null, currentHandles: number[]) => {
        select(index);
        drag.current = {points, index, pairing: pairs, handles: currentHandles};
        capture(e);
      };
      if (vertex >= 0) {
        beginDrag(value, vertex, pairing, handles);
        return;
      }
      select(null);
      let best: {edge: number; point: Pt; gap: number} | null = null;
      for (const [edge, [x, y]] of value.entries()) {
        const [nx, ny] = value[(edge + 1) % value.length];
        const dx = nx - x, dy = ny - y, len2 = dx * dx + dy * dy;
        if (!len2) continue;
        const t = ((q[0] - x) * dx + (q[1] - y) * dy) / len2;
        const fraction = Math.min(1, Math.max(0, t));
        const point: Pt = fraction === 0 ? value[edge] : fraction === 1 ? value[(edge + 1) % value.length] : [x + fraction * dx, y + fraction * dy];
        const gap = distance(q, point);
        if (gap < hitRadius && (!best || gap < best.gap)) best = {edge, point, gap};
      }
      if (best) {
        const existing = value.indexOf(best.point);
        if (existing >= 0) {
          pinned.current.add(best.point);
          beginDrag(value, existing, pairing, editingHandles(value, pairing, pinned.current));
          return;
        }
        const {outline, primary, reflected} = insertHandle(value, best.edge, best.point, pairing);
        pinned.current.add(primary);
        if (reflected) pinned.current.add(reflected);
        const pairs = pairing ? mirroredIndices(outline) : null;
        beginDrag(outline, outline.indexOf(primary), pairs, editingHandles(outline, pairs, pinned.current));
        showPreview(outline);
      }
      return;
    }
    if (combining) {
      capture(e);
      setError(null);
      putStroke([q]);
      return;
    }
    const start = drawingPoint(q);
    const first = corners[0], last = corners[corners.length - 1];
    const radius = (e.pointerType === 'touch' ? 16 : 12) / svg.current!.getScreenCTM()!.a;
    const firstGap = first ? distance(start, first) : Infinity;
    const lastGap = last ? distance(start, last) : Infinity;
    const nearEnd = Math.min(firstGap, lastGap) <= radius;
    const from = !first || lastGap < firstGap ? 'end' : firstGap < lastGap ? 'start' : draftEnd;
    if (mode === 'points') {
      if (nearEnd) {
        setDraftEnd(from);
        setError(null);
      } else {
        if (!first) setDraftEnd('end');
        const anchor = draftEnd === 'start' ? first : last;
        apply(value, extendDraft(corners, draftEnd, anchor ? [anchor, start] : [start]));
      }
      return;
    }
    if (corners.length && !nearEnd) {
      setError('Start the next stroke at either open endpoint.');
      return;
    }
    strokeEnd.current = from;
    setDraftEnd(from);
    setError(null);
    capture(e);
    putStroke([(from === 'start' ? first : last) ?? start]);
  };
  const move = (e: React.PointerEvent) => {
    if (active.current !== e.pointerId) return;
    const viewDrag = pan.current;
    if (viewDrag) {
      const {pointer: [x, y], center: [cx, cy], pixelsPerInch} = viewDrag;
      setZoomCenter(clampCenter([cx - (e.clientX - x) / pixelsPerInch, cy + (e.clientY - y) / pixelsPerInch], zoom));
      return;
    }
    const edit = drag.current;
    if (edit) {
      showPreview(moveHandle(edit.points, edit.handles, edit.index, toInches(e), edit.pairing));
      return;
    }
    if (!strokeRef.current) return;
    if (combining && stamp !== 'free') {
      putStroke([strokeRef.current[0], toInches(e)]);
      return;
    }
    const evs = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const raw = (evs.length ? evs : [e.nativeEvent]).map(toInches).map(q => combining ? q : drawingPoint(q));
    const f = FOLLOW[level], next = [...strokeRef.current];
    for (const q of raw) {
      const p = next[next.length - 1];
      next.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]);
    }
    putStroke(next);
  };
  const cancel = (e: React.PointerEvent) => {
    if (active.current !== e.pointerId) return;
    active.current = null;
    drag.current = null;
    pan.current = null;
    showPreview(null);
    putStroke(null);
  };
  const up = (e: React.PointerEvent) => {
    if (active.current !== e.pointerId) return;
    const edited = previewRef.current, s = strokeRef.current, edit = drag.current;
    const end = drawingPoint(toInches(e));
    const from = strokeEnd.current;
    const opposite = (from === 'start' ? corners[corners.length - 1] : corners[0]) ?? s?.[0];
    const endPoint = !symmetric && opposite && distance(opposite, end) < 0.4 / zoom ? opposite : end;
    cancel(e);
    if (combining && s) {
      const finish = toInches(e);
      const loop = stamp === 'free' ? finishStroke([...s, finish], level) : stampLoop(s[0], finish);
      const closed = loop.filter((p, i) => distance(p, loop[(i + loop.length - 1) % loop.length]) > 0.0001);
      if (closed.length >= 3 && !selfCrosses(closed)) setPieces(previous => [...previous, closed]);
      else setError('Draw a loop without crossing its own edge.');
      return;
    }
    if (edit) {
      let next = edited;
      if (recoverOutline && next && !checkOutline(next, holes).clean) {
        next = editableOutline(next, holes);
      }
      if (next && !checkOutline(next, holes).clean && checkOutline(edit.points, holes).clean) {
        // Keep as much of the requested movement as the boundary can accept.
        const [x, y] = edit.points[edit.index];
        const [tx, ty] = toInches(e);
        let lo = 0, hi = 1;
        for (let i = 0; i < 10; i++) {
          const t = (lo + hi) / 2;
          const candidate = moveHandle(edit.points, edit.handles, edit.index, [x + (tx - x) * t, y + (ty - y) * t], edit.pairing);
          if (checkOutline(candidate, holes).clean) {
            lo = t;
            next = candidate;
          } else hi = t;
        }
      }
      if (next && accept(next, corners)) {
        const handle = next[edit.index];
        if (handle && next.length === edit.points.length) pinned.current.add(handle);
        else select(null);
        const other = edit.pairing?.[edit.index];
        if (other !== undefined && next.length === edit.points.length) pinned.current.add(next[other]);
      } else if (edit.points !== value) {
        select(null);
      }
      return;
    }
    if (!s || s.length < 2) return;
    const segment = finishStroke([...s, endPoint], level).map(drawingPoint);
    if (segment.length < 2 || s.reduce((len, p, i) => i ? len + distance(s[i - 1], p) : len, 0) < 0.15) return;
    apply(value, extendDraft(corners, from, segment));
  };
  const removePoint = () => {
    if (active.current !== null || !value || selected === null) return;
    const other = pairing?.[selected];
    if (accept(value.filter((_, i) => i !== selected && i !== other), corners)) select(null);
  };

  const path = (pts: Pt[], close: boolean) => pts.length ? `M${pts.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L')}${close ? 'Z' : ''}` : '';
  const outline = preview ?? value;
  const composingShape = combining && stroke ? (stamp === 'free' ? stroke : stampLoop(stroke[0], stroke[stroke.length - 1])) : null;
  const live = stroke && !combining ? extendDraft(corners, strokeEnd.current, stroke) : corners;
  const ends: {point: Pt; at: DraftEnd}[] = corners.length ? [{point: corners[corners.length - 1], at: 'end'}] : [];
  if (corners.length > 1) ends.push({point: corners[0], at: 'start'});
  const mirrored = live.map(([x, y]) => [-x, y] as Pt);
  const grid: ReactNode[] = [];
  for (let x = Math.ceil(x0); x <= x1; x++) grid.push(<line key={'x' + x} x1={x} x2={x} y1={-y1} y2={-y0} className={x % 6 === 0 ? 'd2-grid6' : 'd2-grid'} />);
  for (let y = Math.ceil(y0); y <= y1; y++) grid.push(<line key={'y' + y} y1={-y} y2={-y} x1={x0} x2={x1} className={y % 6 === 0 ? 'd2-grid6' : 'd2-grid'} />);

  const controls = (
      <div className="d2-tools">
        <div className="d2-seg" role="group" aria-label="Drawing mode">
          <button type="button" data-seat-tip="freehand" aria-pressed={mode === 'free'} onClick={() => pickMode('free')}>Freehand</button>
          <button type="button" data-seat-tip="shapes" aria-pressed={usingShapes} onClick={() => {
            if (!usingShapes) pickMode(corners.length ? 'points' : 'combine');
          }}>Use shapes</button>
          <button type="button" aria-pressed={mode === 'edit'} disabled={!value} onClick={() => pickMode('edit')}>Edit outline</button>
        </div>
        {onSymmetric && <button type="button" data-seat-tip="symmetry" className="d2-toggle" disabled={!!corners.length || !!stroke || !!preview} aria-pressed={symmetric} onClick={() => onSymmetric(!symmetric)}>
          <span aria-hidden="true">{symmetric ? '◧' : '▢'}</span> Symmetric
        </button>}
        {mode === 'free' && (
          <label data-seat-tip="smoothing" className="d2-smooth">
            <span>Smoothing</span>
            <select value={level} onChange={e => pickLevel(Number(e.target.value) as Smooth)}>
              {SMOOTH_LABEL.map((l, i) => <option key={l} value={i}>{l}</option>)}
            </select>
          </label>
        )}
        {!hideZoom && <div className="d2-seg d2-zoom" role="group" aria-label="Canvas zoom">
          <button type="button" aria-label="Zoom out" disabled={!zoomIndex} onClick={() => changeZoom(zoomIndex - 1)}>−</button>
          <button type="button" aria-label="Reset zoom" disabled={!zoomIndex} onClick={() => changeZoom(0)}>{zoom * 100}%</button>
          <button type="button" aria-label="Zoom in" disabled={zoomIndex === ZOOM_LEVELS.length - 1} onClick={() => changeZoom(zoomIndex + 1)}>+</button>
        </div>}
        {!hideZoom && !!zoomIndex && <button type="button" className="d2-toggle" aria-pressed={panning} onClick={() => { if (active.current === null) setPanning(!panning); }}>Pan</button>}
        <span className="d2-spacer" />
        {combining && <>
          {value && <label className="d2-smooth"><input type="checkbox" checked={includeOutline}
            onChange={e => setIncludeOutline(e.target.checked)} /> Include current outline</label>}
          <button type="button" className="d2-btn d2-btn-go" disabled={!pieces.length || !!stroke} onClick={connect}>Connect</button>
          <button type="button" className="d2-btn" disabled={!pieces.length || !!stroke} onClick={() => {setPieces(pieces.slice(0, -1)); setError(null);}}>Remove last shape</button>
        </>}
        {mode !== 'edit' && !combining && (
          <button type="button" className="d2-btn d2-btn-go" disabled={!!stroke || corners.length < (symmetric ? 2 : 3)} data-seat-tip="close" onClick={finish}>Close outline</button>
        )}
        {mode === 'edit' && <button type="button" className="d2-btn" disabled={selected === null || !value || value.length <= 3} onClick={removePoint}>Remove point</button>}
        <button type="button" className="d2-btn" onClick={() => restore(history, future)} disabled={!history.current.length || !!stroke || !!preview}>Undo</button>
        <button type="button" className="d2-btn" onClick={() => restore(future, history)} disabled={!future.current.length || !!stroke || !!preview}>Redo</button>
        <button type="button" className="d2-btn" onClick={() => { if (active.current === null) { apply(null, []); setPieces([]); select(null); setMode('free'); } }} disabled={(!value && !corners.length && !pieces.length) || !!stroke || !!preview}>Clear</button>
      </div>
  );
  const help = (
    <p className="d2-sketch-help">{panning ? 'Drag the canvas to move around. Turn Pan off to edit.'
        : combining ? 'Draw overlapping loops or drag to place shapes. Choose Connect to keep the outer edge and any enclosed openings.'
        : mode === 'edit'
        ? pairing ? 'Drag a point or edge to reshape both sides. Tap an edge to add points.'
          : symmetric ? 'This outline does not match across the centre line. Draw with Symmetric on to edit both sides together.'
          : 'Drag a point or edge to reshape the outline. Tap an edge to add a point.'
        : corners.length ? mode === 'points' ? 'Tap either endpoint to choose where to continue. Choose Close outline when you’re done.'
          : 'Continue drawing from either endpoint. Choose Close outline when you’re done.'
        : emptyHint}</p>
  );
  return (
    <div className="d2-pad">
      {shapeTools?.(combining ? stamp : null, setStamp)}
      {controls}
      {!helpBelow && help}
      <div className="d2-pad-surface">
        {canvasHeader}
        <div className={`d2-canvas${panning ? ' is-panning' : ''}${canvasControls ? ' has-seat-controls' : ''}`}>
          {canvasControls}
          {usingShapes && <label className="d2-smooth d2-canvas-shape-picker">Shape
            <select value={combining ? shapeTools ? 'stamps' : stamp : 'points'} disabled={!!stroke} onChange={e => {
              const choice = e.currentTarget.value;
              if (choice === 'points') {
                pickMode('points');
              } else {
                if (choice !== 'stamps') setStamp(choice as typeof stamp);
                pickMode('combine');
              }
            }}>
              <option value="points" disabled={pieces.length > 0}>Straight lines</option>
              {shapeTools ? <option value="stamps" disabled={!!corners.length}>Combine shapes</option> : <>
                <option value="circle" disabled={!!corners.length}>Circle</option>
                <option value="square" disabled={!!corners.length}>Square</option>
                <option value="rectangle" disabled={!!corners.length}>Rectangle</option>
                <option value="triangle" disabled={!!corners.length}>Triangle</option>
              </>}
            </select>
          </label>}
          {gridTitle && <div className="d2-grid-heading"><h2>{gridTitle}</h2></div>}
          <svg ref={svg} viewBox={`${left} ${-top} ${w} ${h}`} preserveAspectRatio="xMidYMid meet" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel} role="img" aria-label={sideLabels ? `Drawing pad, ${sideLabels[0]} on the left and ${sideLabels[1]} on the right, one square is one inch` : "Drawing pad, one square is one inch"}>
            <defs><clipPath id={clipId}><rect x={left} y={-top} width={w} height={h} /></clipPath></defs>
            <g clipPath={`url(#${clipId})`}>
              <rect x={x0} y={-y1} width={W} height={H} className="d2-paper" />
              {grid}
              {symmetric && <line x1={0} x2={0} y1={-y1} y2={-y0} className="d2-axis" />}
              {guides.map(g => <g key={g.label}><line x1={x0} x2={x1} y1={-g.y} y2={-g.y} className={`d2-guide d2-guide-${g.kind}`} /><text x={left + w - 0.3 / zoom} y={-g.y - 0.35} textAnchor="end" className="d2-guide-label">{g.label}</text></g>)}
              {under}
              {outline && (!combining || includeOutline) && <path d={[path(outline, true), ...holes.map(hole => path(hole, true))].join(' ')} fillRule="evenodd" className={live.length && mode !== 'edit' ? 'd2-shape is-faded' : 'd2-shape'} />}
              {over}
              {combining && [...pieces, ...(composingShape ? [composingShape] : [])].map((loop, i) => (
                <g key={i}>
                  <path d={path(loop, loop !== composingShape || stamp !== 'free')} className="d2-live" />
                  {symmetric && <path d={path(loop.map(([x, y]): Pt => [-x, y]), loop !== composingShape || stamp !== 'free')} className="d2-live d2-ghost" />}
                </g>
              ))}
              {mode !== 'edit' && live.length > 0 && <path d={path(live, false)} className="d2-live" />}
              {mode !== 'edit' && symmetric && live.length > 0 && <path d={path(mirrored, false)} className="d2-live d2-ghost" />}
              {mode !== 'edit' && !stroke && ends.map(({point: [x, y], at}) => (
                <circle key={at} cx={x} cy={-y} r={(at === draftEnd ? 0.24 : 0.21) / zoom}
                  className={at === draftEnd ? 'd2-corner d2-handle d2-first' : 'd2-corner d2-handle'}>
                  <title>{at === draftEnd ? 'Active endpoint' : 'Other open endpoint'}</title>
                </circle>
              ))}
              {outline && (drag.current?.handles ?? handles).map(i => {
                const [x, y] = outline[i];
                const pairs = drag.current?.pairing ?? pairing;
                const highlighted = i === selected || (selected !== null && pairs?.[selected] === i);
                return <circle key={i} cx={x} cy={-y} r={(highlighted ? 0.24 : 0.17) / zoom} className={highlighted ? 'd2-corner d2-handle d2-first' : 'd2-corner d2-handle'} />;
              })}
              {sideLabels?.map((label, i) => (
                <text key={label} x={left + (i === 0 ? 0.45 / zoom : w - 0.45 / zoom)}
                  y={-top + 0.75 / zoom} textAnchor={i === 0 ? 'start' : 'end'}
                  className="d2-side-label" fontSize={0.5 / zoom} strokeWidth={0.1 / zoom}>{label}</text>
              ))}
              <text x={left + 0.4 / zoom} y={-top + h - 0.4 / zoom} className="d2-scale" fontSize={0.35 / zoom}>1 square = 1 in</text>
            </g>
          </svg>
          {!stroke && !preview && !pieces.length && canvasAction}
        </div>
      </div>
      {helpBelow && help}
      {error && <p className="d2-error" role="alert">{error}</p>}
    </div>
  );
}
