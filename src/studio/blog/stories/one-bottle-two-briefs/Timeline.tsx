import {useLayoutEffect, useRef, useState} from 'react';
import {BY_ID, FRAME, JOINS, R, ROLE, STEPS, type Step} from './process';

/** full: role and text in each bubble; short: a few words; dots: bubbles only. */
export type Mode = 'full' | 'short' | 'dots';
/** What to frame: a point on the timeline (Figma units), how much of it across, and where across the box it sits (0–1). */
export interface Camera { cx: number; span: number; align?: number }

const INK = '#171417', MUTED = '#E9E6E0', MUTED_INK = '#9B978F', OUT_LINE = '#CFCBC2';

/** A hex colour mixed toward white: k of the colour, the rest white. */
function tint(hex: string, k: number): string {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return '#' + c.map(v => Math.round(255 - (255 - v) * k).toString(16).padStart(2, '0')).join('');
}

/** Splits text into lines of at most n characters, on spaces. */
function wrap(text: string, n: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (last + ' ' + word).length <= n) lines[lines.length - 1] = last + ' ' + word;
    else lines.push(word);
  }
  return lines;
}

/** The black bridge between two diagonal bubbles: the box between their centres, less a quarter disc at each empty corner. */
function joinPath(a: Step, b: Step): string {
  const ax = a.x + R, ay = a.y + R, bx = b.x + R, by = b.y + R;
  const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by);
  const empty = (x: number, y: number) => (x === ax && y === by) || (x === bx && y === ay);
  const r = Math.min(R, x1 - x0, y1 - y0);
  // walk the box clockwise; an empty corner is cut by a concave arc
  const corners: [number, number, [number, number], [number, number]][] = [
    [x1, y0, [-1, 0], [0, 1]], [x1, y1, [0, -1], [-1, 0]], [x0, y1, [1, 0], [0, -1]], [x0, y0, [0, 1], [1, 0]],
  ];
  let d = `M${(x0 + x1) / 2} ${y0}`;
  for (const [x, y, back, on] of corners) {
    if (!empty(x, y)) { d += `L${x} ${y}`; continue; }
    d += `L${x + back[0] * r} ${y + back[1] * r}A${r} ${r} 0 0 0 ${x + on[0] * r} ${y + on[1] * r}`;
  }
  return d + 'Z';
}

function frameOf(w: number, h: number, cam?: Camera) {
  const fw = FRAME.x1 - FRAME.x0, fh = FRAME.y1 - FRAME.y0;
  const s = Math.min(cam ? w / cam.span : w / fw, h / fh);
  let tx = cam ? w * (cam.align ?? 0.5) - s * cam.cx : 0;
  if (s * fw <= w) tx = (w - s * fw) / 2 - s * FRAME.x0;
  else tx = Math.min(-s * FRAME.x0 + 8, Math.max(w - s * FRAME.x1 - 8, tx));
  const ty = (h - s * fh) / 2 - s * FRAME.y0;
  return {s, tx, ty};
}

export function Timeline({mode, shown, active, partial, rest = 'dim', coverage, camera, label, className}: {
  mode: Mode;
  /** Bubbles drawn; the rest are hidden. All when left out. */
  shown?: ReadonlySet<string> | null;
  /** Bubbles in focus; the others are dimmed (rest: dim) or greyed (rest: grey). None when left out. */
  active?: ReadonlySet<string> | null;
  /** Bubbles in focus that the tool only partly takes on: drawn pale with a dashed ring. */
  partial?: ReadonlySet<string> | null;
  rest?: 'dim' | 'grey';
  /** Colour each bubble by how much of it the tool takes on. */
  coverage?: boolean;
  camera?: Camera;
  label: string;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize([el.clientWidth, el.clientHeight]);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [w, h] = size;
  const {s, tx, ty} = frameOf(w || 1, h || 1, camera);

  const isShown = (id: string) => !shown || shown.has(id);
  // Every state is an opaque fill, so bubbles and bridges never show through one another.
  // quiet: in the background (its bridges go pale too).
  interface Look { fill: string; ink: string; stroke?: string; dash?: string; quiet?: boolean }
  const PART = (fill: string): Look => ({fill: tint(fill, 0.5), ink: INK, stroke: INK, dash: '4 3'});
  const look = (st: Step): Look => {
    const role = ROLE[st.role];
    if (coverage) {
      return st.coverage === 'in' ? {fill: role.fill, ink: role.ink}
        : st.coverage === 'part' ? PART(role.fill)
        : {fill: '#FFFFFF', ink: MUTED_INK, stroke: OUT_LINE, quiet: true};
    }
    if (active && !active.has(st.id)) {
      return rest === 'grey' ? {fill: MUTED, ink: MUTED_INK, quiet: true} : {fill: tint(role.fill, 0.3), ink: '#A7A29A', quiet: true};
    }
    if (partial?.has(st.id)) return PART(role.fill);
    return {fill: role.fill, ink: role.ink};
  };

  return (
    <div ref={box} className={'ob-tl ob-tl-' + mode + (className ? ' ' + className : '')}>
      {w > 0 && (
        <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={label}>
          <g className="ob-tl-camera" style={{transform: `translate(${tx}px, ${ty}px) scale(${s})`}}>
            <line className="ob-tl-rule" x1={43} x2={FRAME.x1 - 10} y1={FRAME.lane} y2={FRAME.lane} />
            {mode === 'full' && <text className="ob-tl-note" x={43} y={FRAME.lane + 18}>TIMELINE · 9 MONTHS TO 2 YEARS</text>}
            {JOINS.map(([a, b]) => {
              const A = BY_ID[a], B = BY_ID[b];
              const quiet = look(A).quiet || look(B).quiet;
              return <path key={a + b} className="ob-tl-join" d={joinPath(A, B)} style={{fill: quiet ? '#DDD9D2' : '#2B2B2B', opacity: isShown(a) && isShown(b) ? 1 : 0}} />;
            })}
            {STEPS.map(st => {
              const l = look(st), on = isShown(st.id);
              const cx = st.x + R, cy = st.y + R;
              const head = (st.label ?? ROLE[st.role].name).toUpperCase();
              let text = null;
              if (mode === 'full') {
                const lines = wrap(st.text, 17), headLines = wrap(head, 14);
                const blockH = headLines.length * 14 + 4 + lines.length * 12.6;
                const top = cy - blockH / 2 + 10;
                text = (
                  <text className="ob-tl-text" style={{fill: l.ink}}>
                    {headLines.map((t, i) => <tspan key={'h' + i} className="ob-tl-head" x={st.x + 27} y={top + i * 14}>{t}</tspan>)}
                    {lines.map((t, i) => <tspan key={i} x={st.x + 27} y={top + headLines.length * 14 + 4 + i * 12.6}>{t}</tspan>)}
                  </text>
                );
              } else if (mode === 'short') {
                const lines = wrap(st.short, 10);
                text = (
                  <text className="ob-tl-short" textAnchor="middle" style={{fill: l.ink}}>
                    {lines.map((t, i) => <tspan key={i} x={cx} y={cy + 9 + (i - (lines.length - 1) / 2) * 27}>{t}</tspan>)}
                  </text>
                );
              }
              return (
                <g key={st.id} className="ob-tl-step" style={{opacity: on ? 1 : 0}}>
                  {/* rings keep their width on screen at any zoom */}
                  <circle cx={cx} cy={cy} r={R - (l.stroke ? 1 : 0)} vectorEffect="non-scaling-stroke"
                    style={{fill: l.fill, stroke: l.stroke ?? 'none', strokeWidth: l.stroke ? 1.4 : 0, strokeDasharray: l.dash}} />
                  {text}
                </g>
              );
            })}
          </g>
        </svg>
      )}
    </div>
  );
}
