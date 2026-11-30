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

const toolLabels: Record<string, string[]> = {
  brief: ['Slack, email or Zoom', 'Pinterest', 'Sales data / Excel', 'Trend reports'],
  sketch: ['Illustrator', 'Paper and pen'],
  pick: ['Zoom / Teams', 'Slides', 'Figma'],
  cad: ['Slicer + 3D printer', 'Rhino', 'Fusion'],
  select: ['Review slides', 'CAD viewer'],
  check: ['CAD measurements', 'Quality checklist'],
  update: ['CAD markups', 'Fusion or SolidWorks'],
  quote: ['Email or supplier portal', 'STEP files + drawings'],
  cost: ['Cost spreadsheet', 'Business tools'],
  dfm: ['Email or video call', 'STEP files', 'Annotated review slides'],
  look: ['Reference images', 'Fusion, SolidWorks or Rhino'],
  t1test: ['Test documentation', 'Leak + drop test rigs'],
  retest: ['Photo markups', 'Retest checklist'],
  signoff: ['Courier tracking', 'Quality checklist'],
  finish: ['Finish samples', 'Pantone swatches', 'Illustrator or Photoshop'],
  pitch: ['Email or video call', 'Color and finish samples', 'Pitch deck'],
  estimate: ['Excel or Google Sheets', 'CAD viewer', 'Quoting software'],
  flag: ['CAD viewer', 'DFM review software', 'PowerPoint markups'],
  challenges: ['Moldflow', 'AutoForm', 'CAD markup software'],
  molds: ['Tool design CAD', 'CAM software', 'Mold-flow simulation'],
  t1: ['CAD / CAM software'],
  repeat: ['Issue tracking software', 'Sample version tracker'],
  reference: ['Quality software (QMS)', 'Digital sample register'],
  production: ['Production planning (ERP)', 'Shop-floor tracking (MES)', 'Quality software (QMS)', 'Shipping software'],
};

const outlinedTools = new Set([
  'Slicer + 3D printer', 'Rhino', 'Fusion', 'CAD viewer', 'CAD measurements',
  'CAD markups', 'Fusion or SolidWorks', 'Fusion, SolidWorks or Rhino',
  'DFM review software', 'Moldflow', 'AutoForm', 'CAD markup software',
  'Tool design CAD', 'CAM software', 'Mold-flow simulation', 'CAD / CAM software',
]);

function layoutToolBranches(factory: boolean) {
  const steps = STEPS.filter(step => (step.role === 'factory') === factory && toolLabels[step.id])
    .sort((a, b) => a.x - b.x);
  const direction = factory ? 1 : -1;
  const edge = factory ? Math.max(...steps.map(step => step.y + 2 * R)) : Math.min(...steps.map(step => step.y));
  return steps.map((step, index) => {
    // The check sits beneath another circle, so attach its stem near the right edge.
    const offsetX = step.id === 'check' ? R - 5 : 0;
    const circleEdge = Math.sqrt(R * R - offsetX * offsetX);
    return {
      step, x: step.x + R + offsetX, direction,
      anchorY: step.y + R + direction * circleEdge,
      firstDot: step.id === 'check' ? -145 : edge + direction * (58 + (index % 2) * 12),
    };
  });
}

const toolBranches = [...layoutToolBranches(false), ...layoutToolBranches(true)];
const TOOL_DOT_SPACING = 56;

function frameOf(w: number, h: number, cam?: Camera, showBranches = false) {
  const y0 = showBranches ? FRAME.y0 - 250 : FRAME.y0;
  const y1 = showBranches ? FRAME.y1 + 250 : FRAME.y1;
  const fw = FRAME.x1 - FRAME.x0 + (showBranches ? 195 : 0), fh = y1 - y0;
  const s = Math.min(cam ? w / cam.span : w / fw, h / fh);
  let tx = cam ? w * (cam.align ?? 0.5) - s * cam.cx : 0;
  if (s * fw <= w) tx = (w - s * fw) / 2 - s * FRAME.x0;
  else tx = Math.min(-s * FRAME.x0 + 8, Math.max(w - s * FRAME.x1 - 8, tx));
  const ty = (h - s * fh) / 2 - s * y0;
  return {s, tx, ty};
}

export function Timeline({mode, shown, active, partial, rest = 'dim', coverage, camera, label, className, toolingProgress = 0}: {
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
  toolingProgress?: number;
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
  const start = frameOf(w || 1, h || 1, camera);
  const end = frameOf(w || 1, h || 1, undefined, true);
  const blend = (a: number, b: number) => a + (b - a) * toolingProgress;
  const {s, tx, ty} = {s: blend(start.s, end.s), tx: blend(start.tx, end.tx), ty: blend(start.ty, end.ty)};
  const toolAmount = (x: number) => {
    const position = (FRAME.x1 - x) / (FRAME.x1 - FRAME.x0);
    return Math.max(0, Math.min(1, (toolingProgress - position * 0.8) * 5));
  };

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
          <g className={"ob-tl-camera" + (toolingProgress > 0 ? " ob-tl-scroll-camera" : "")} style={{transform: `translate(${tx}px, ${ty}px) scale(${s})`}}>
            <line className="ob-tl-rule" x1={43} x2={FRAME.x1 - 10} y1={FRAME.lane} y2={FRAME.lane} />
            {mode === 'full' && toolingProgress < 1 && <text opacity={1 - toolingProgress} className="ob-tl-note" x={43} y={FRAME.lane + 18}>TIMELINE · 9 MONTHS TO 2 YEARS</text>}
            {JOINS.map(([a, b]) => {
              const A = BY_ID[a], B = BY_ID[b];
              const quiet = look(A).quiet || look(B).quiet;
              return <path key={a + b} className="ob-tl-join" d={joinPath(A, B)} style={{fill: quiet ? '#DDD9D2' : '#2B2B2B', opacity: isShown(a) && isShown(b) ? 1 : 0}} />;
            })}
            {toolingProgress > 0 && toolBranches.map(({step, anchorY, x, direction, firstDot}) => {
              const labels = direction === 1 ? toolLabels[step.id] : toolLabels[step.id].slice().reverse();
              return (
                <g key={step.id} fill="#171417" opacity={toolAmount(step.x + R)}>
                  {labels.map((label, dot) => {
                    const y = firstDot + direction * dot * TOOL_DOT_SPACING;
                    const radius = dot === 0 ? 11 : 7;
                    const previousEdge = dot === 0 ? anchorY : y - direction * (TOOL_DOT_SPACING - (dot === 1 ? 11 : 7));
                    const outlined = outlinedTools.has(label);
                    const lines = wrap(label, step.id === 'select' ? 10 : 15);
                    return (
                      <g key={label}>
                        <line x1={x} x2={x} y1={previousEdge} y2={y - direction * radius} stroke="#171417" strokeWidth={2} />
                        <circle cx={x} cy={y} r={radius} fill={outlined ? 'none' : undefined}
                          stroke={outlined ? '#171417' : undefined} strokeWidth={outlined ? 2.5 : undefined} />
                        <text className="ob-tl-tool-label" dominantBaseline="middle">
                          {lines.map((line, row) => (
                            <tspan key={row} x={x + 16} y={y + (row - (lines.length - 1) / 2) * 17}>{line}</tspan>
                          ))}
                        </text>
                      </g>
                    );
                  })}
                </g>
              );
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
                  {text && toolingProgress < 1 && <g opacity={1 - toolAmount(cx)}>{text}</g>}
                </g>
              );
            })}
          </g>
        </svg>
      )}
    </div>
  );
}
