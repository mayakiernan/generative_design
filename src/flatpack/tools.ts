/**
 * The stool agent's tools, run against a host that holds build.mjs and can validate, render, size and finalize it:
 * the command line's run folder (child processes) or the Stools page (a Web Worker per candidate). Same arguments,
 * same replies, so the model sees the same thing in both. No Node or DOM APIs here.
 */
import {familyOf, familyText, THEME_NOTE} from './families.js';
import {z} from 'zod';
import {machineFor, type Brief} from './brief.js';
import {WOODS, thickness} from './machine.js';
import type {Criterion} from './criteria.js';
import type {Motif} from './motif-schema.js';

export const ReadArgs = z.object({from: z.number().int().min(1).optional(), to: z.number().int().min(1).optional()});
/** A design file's size limit: read back with line numbers it still fits one tool result. */
export const BUILD_MAX = 100_000;
export const WriteArgs = z.object({content: z.string().min(1).max(BUILD_MAX)});
export const EditArgs = z.object({old_str: z.string().min(1), new_str: z.string(), replace_all: z.boolean().optional()});
export const ValidateArgs = z.object({});
export const RENDER_VIEWS = ['sheet', 'iso', 'front', 'side', 'top', 'back-iso', 'low'] as const;
export const RenderArgs = z.object({
  view: z.enum(RENDER_VIEWS).optional().describe('one view, or "sheet" (default): front, side, top, iso, back and low on one image'),
  shade: z.enum(['parts', 'clay', 'plywood', 'normals']).optional().describe('parts (default): each part its own colour with its name; clay; plywood; normals'),
  explode: z.number().min(0).max(300).optional().describe('pull parts apart by this many mm to see joints'),
});
export const SizeArgs = z.object({});
export const SuggestArgs = z.object({});
export const FinalizeArgs = z.object({
  summary: z.string().min(1).max(800).describe('one to three sentences for the user on the design'),
  relaxed: z.array(z.string().max(300)).max(10).describe('anything from the brief or moodboard you gave up or weakened, and why; empty if nothing'),
});
export type RenderOpts = z.infer<typeof RenderArgs>;

/** signature: the design's coarse silhouettes (signature.ts), for the near-copy check between candidates. */
export interface ValidateReply {ok: boolean; text: string; sha: string; score: number; signature?: string; stats?: {parts: number; ornamentArea: number}}
export interface StoolHost {
  read(): string;
  write(source: string): void;
  validate(): Promise<ValidateReply>;
  /** An image as base64 (PNG or JPEG) and a sentence on what it shows, or why it failed. */
  render(o: RenderOpts): Promise<{ok: boolean; image?: string; mediaType?: ImageType; text?: string; error?: string}>;
  /** Set the sizing numbers to the least material that passes; report what changed. */
  size(): Promise<{text: string}>;
  /** Changes to declared numbers that verify, for a failing design. */
  suggest(): Promise<{text: string}>;
  /** Finish, if the current source and numbers validated ok and nest; `text` says what was written. */
  finalize(summary: string, relaxed: string[]): Promise<{ok: boolean; text?: string; error?: string}>;
}

export type ImageType = 'image/png' | 'image/jpeg';
export type ToolContent = string | ({type: 'text'; text: string} | {type: 'image'; source: {type: 'base64'; media_type: ImageType; data: string}})[];
export interface ToolReply {content: ToolContent; isError?: boolean; validate?: ValidateReply; image?: {data: string; mediaType: ImageType}; done?: boolean}

export const numbered = (src: string, from = 1, to = Infinity) =>
  src.split('\n').map((l, i) => [i + 1, l] as const).filter(([n]) => n >= from && n <= to).map(([n, l]) => `${String(n).padStart(4)}  ${l}`).join('\n');

export const TOOL_SPECS: {name: string; description: string; schema: z.ZodType}[] = [
  {name: 'read_build', description: 'Show build.mjs with line numbers (optionally lines from..to).', schema: ReadArgs},
  {name: 'write_build', description: 'Replace build.mjs with new content. Use for a first draft or a rewrite; prefer edit_build for changes.', schema: WriteArgs},
  {name: 'edit_build', description: 'Replace old_str with new_str in build.mjs. old_str must occur exactly once unless replace_all is true. Returns the edited region.', schema: EditArgs},
  {name: 'validate', description: 'Run build.mjs with the current sizing numbers and check it, stage by stage: build, geometry, nesting, fabrication, assembly, stability, strength, your own tests. Returns VALID or the first failing stage in full (the parts and numbers involved) and a line for each other stage.', schema: ValidateArgs},
  {name: 'render', description: 'Render the current build and see the image. Default: a sheet of six views, each part its own colour with its name. view picks one larger view; shade clay or plywood shows it as it would look; explode pulls parts apart.', schema: RenderArgs},
  {name: 'size', description: 'Set every role "sizing" number to the least material that still passes and nests, then validate. Returns what changed and the new report.', schema: SizeArgs},
  {name: 'suggest', description: 'For a failing design: try the declared numbers and report up to a few changes, each re-validated, with the margins they reach.', schema: SuggestArgs},
  {name: 'finalize', description: 'Finish: only after validate returns VALID for the current file and numbers, and the renders read clearly as the brief. Writes the renders, cut sheet and assembly guide and ends the run.', schema: FinalizeArgs},
];

export async function runTool(name: string, input: unknown, host: StoolHost): Promise<ToolReply> {
  const bad = (e: z.ZodError): ToolReply => ({content: `Invalid input: ${e.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`, isError: true});
  const args = input ?? {};
  switch (name) {
    case 'read_build': {
      const a = ReadArgs.safeParse(args); if (!a.success) return bad(a.error);
      const text = numbered(host.read(), a.data.from, a.data.to);
      // Always fits one tool result; a longer read says how to get the rest.
      return {content: text.length > 140_000 ? `${text.slice(0, 140_000)}\n…[cut at 140,000 characters: read the rest with from/to]` : text};
    }
    case 'write_build': {
      const a = WriteArgs.safeParse(args); if (!a.success) return bad(a.error);
      host.write(a.data.content);
      return {content: `ok: build.mjs written (${a.data.content.split('\n').length} lines)`};
    }
    case 'edit_build': {
      const a = EditArgs.safeParse(args); if (!a.success) return bad(a.error);
      const src = host.read(), n = src.split(a.data.old_str).length - 1;
      if (!n) return {content: 'edit failed: old_str does not occur in build.mjs (read_build to see the current text)', isError: true};
      if (n > 1 && !a.data.replace_all) return {content: `edit failed: old_str occurs ${n} times; add context to make it unique, or set replace_all`, isError: true};
      const at = src.indexOf(a.data.old_str), next = a.data.replace_all ? src.split(a.data.old_str).join(a.data.new_str) : src.replace(a.data.old_str, () => a.data.new_str);
      host.write(next);
      const line = src.slice(0, at).split('\n').length, span = a.data.new_str.split('\n').length;
      return {content: `ok: edited${a.data.replace_all ? ` ${n} places` : ''}. Region now:\n${numbered(next, Math.max(1, line - 2), line + span + 2)}`};
    }
    case 'validate': {
      const r = await host.validate();
      return {content: r.text, validate: r};
    }
    case 'render': {
      const a = RenderArgs.safeParse(args); if (!a.success) return bad(a.error);
      const r = await host.render(a.data);
      if (!r.ok || !r.image) return {content: `render failed:\n${r.error}`, isError: true};
      const mediaType = r.mediaType ?? 'image/png';
      return {content: [{type: 'text', text: r.text ?? 'Rendered.'}, {type: 'image', source: {type: 'base64', media_type: mediaType, data: r.image}}], image: {data: r.image, mediaType}};
    }
    case 'size': return {content: (await host.size()).text};
    case 'suggest': return {content: (await host.suggest()).text};
    case 'finalize': {
      const a = FinalizeArgs.safeParse(args); if (!a.success) return bad(a.error);
      const r = await host.finalize(a.data.summary, a.data.relaxed);
      if (!r.ok) return {content: `finalize refused: ${r.error}`, isError: true};
      return {content: `Finalized. ${r.text ?? ''}`.trim(), done: true};
    }
    default:
      return {content: `Unknown tool ${name}.`, isError: true};
  }
}

/** What one candidate is asked to lead with: a concept and the motifs it builds on. */
export interface Direction {concept: string; motifIds: string[]}

/** The starting design file: a minimal stool that runs, for the agent to replace (at a test model's size for one). */
export function template(brief: Pick<Brief, 'title' | 'scale'>): string {
  const model = brief.scale === 4;
  return `// ${brief.title.replace(/\s+/g, ' ')}
// A placeholder that runs: two crossed uprights under a seat${model ? ', at 1:4' : ''}. Replace it with the design.
export function build(fp) {
  const {shape: s, t} = fp;
${model ? `  const H = fp.param('height', 75, {min: 50, max: 115});
  const B = fp.param('base', 70, {min: 50, max: 100, role: 'sizing'});
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: s.rect(-B / 2, 0, B / 2, H), role: 'support'});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: s.rect(-B / 2, 0, B / 2, H), role: 'support'});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(75, 75, 10), role: 'seat'});
  fp.crossLap(a, b);
  fp.tab(a, seat, {tabs: 2, width: 14});
  fp.tab(b, seat, {tabs: 2, width: 14});` : `  const H = fp.param('height', 300, {min: 200, max: 460});
  const B = fp.param('base', 280, {min: 200, max: 400, role: 'sizing'});
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: s.rect(-B / 2, 0, B / 2, H), role: 'support'});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: s.rect(-B / 2, 0, B / 2, H), role: 'support'});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(300, 300, 40), role: 'seat'});
  fp.crossLap(a, b);
  fp.tab(a, seat, {tabs: 2});
  fp.tab(b, seat, {tabs: 2});`}
}
`;
}

const fmtMm = (mm: number) => `${Math.round(mm)} mm (${(mm / 25.4).toFixed(1)} in)`;

/** The first user message: the brief, the moodboard's motifs, the criteria a critic will judge by, the direction. */
export function firstMessage(o: {brief: Brief; source: string; direction?: Direction | null; criteria?: Criterion[] | null; motifs?: Motif[]}): string {
  const {brief: b} = o, motifs = o.motifs ?? b.motifs, L: string[] = [];
  const family = familyOf(b.family);
  // A family leads: its text comes before the brief's own words, which become theme words like the pictures.
  if (family) L.push(`Brief: ${b.title}.`, '', familyText(family, b.familyRefs ?? []), THEME_NOTE, ...(b.vibe ? [`Theme words: ${b.vibe}.`] : []), '');
  else L.push(`Brief: ${b.title}.${b.vibe ? ` Style: ${b.vibe}.` : ''}`);
  const kind = b.sheet.outline ? `irregular piece of plywood about ${fmtMm(b.sheet.w)} × ${fmtMm(b.sheet.h)} across, measured from a photo` : `${fmtMm(b.sheet.w)} × ${fmtMm(b.sheet.h)} sheet`;
  L.push(`Sheet: one ${kind}, ${b.machine === 'laser-6.35' ? 'laser cutter, 1/4 in (6.35 mm) plywood' : 'CNC router, 1/2 in (12.7 mm) plywood'}${b.tMeasured ? `, measured ${b.tMeasured} mm` : ''}.`);
  if (b.sheet.outline) {
    const o = b.sheet.outline, step = Math.max(1, Math.ceil(o.length / 40));
    L.push(`Its outline (mm, y up, ${o.length} points${step > 1 ? `, every ${step}th shown` : ''}): ${o.filter((_, i) => i % step === 0).map(([x, y]) => `(${Math.round(x)}, ${Math.round(y)})`).join(' ')}. Every part must nest inside it, ${b.sheet.inset ? `${Math.round(b.sheet.inset)} mm clear of its edge for measuring error plus ` : ''}the machine's edge margin; the judge nests them, so plan parts that fit its shape, not just its bounds.`);
  }
  if (b.sheet.keepOut?.length) {
    const ks = b.sheet.keepOut, shown = ks.slice(0, 20).map(k => {
      const xs = k.outline.map(p => p[0]), ys = k.outline.map(p => p[1]), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      return `${k.kind} at (${Math.round(cx)}, ${Math.round(cy)}) about ${Math.round(Math.max(...xs) - Math.min(...xs))} × ${Math.round(Math.max(...ys) - Math.min(...ys))} mm`;
    });
    L.push(`The sheet is reclaimed: ${ks.length} defect${ks.length === 1 ? '' : 's'} (mm, y up, from the sheet's corner) must not be covered by any part's material: ${shown.join('; ')}${ks.length > 20 ? `; and ${ks.length - 20} more` : ''}. A part's cut-out may sit round one. The judge nests the parts, so leave room for the nester to place them clear of these.`);
  }
  if (b.scale === 4) L.push(`Scale: a 1:4 test model. Draw it at the size it is cut, in mm (fp.t is ${thickness(machineFor(b))} mm). It stands for a full-size stool four times larger in every direction but cut from 1/2 in (12.7 mm) solid ${WOODS[b.fullWood ?? 'white-oak'].label} on a CNC router: the judge rebuilds that stool from your design (tabs ×4, plates ×4 about their mid-planes, horizontal plates keeping their top faces) and checks its strength and stability under the full load. The sheet, cutting and assembly checks are the model's own. A seat ${Math.round(450 / 4)} mm up is a 450 mm seat at full size. Solid wood is strong along its grain and splits across it: give every plate a grain (grain: 0 or 1, never 'any') that runs the way it bends, and expect a seat loaded at its centre, which bends both ways, to be the weak point unless something supports it across the grain. Do not stack plates face to face or butt them flush: at full size the wood is only twice as thick, so they come apart.`);
  L.push(`Load: ${b.load.label}${b.scale === 4 ? ' on the full-size stool' : ''} (${b.load.kind === 'seated-adult' ? 'a seated adult: EN 16139 seat and edge pushes' : 'an object on the seat, with a project safety factor'}).`);
  if (b.seat.minWidth) L.push(`Seat at least ${Math.round(b.seat.minWidth)} mm across.`);
  if (b.seat.heightBand) L.push(`Seat height between ${Math.round(b.seat.heightBand[0])} and ${Math.round(b.seat.heightBand[1])} mm.`);
  else L.push('No height is set: as tall as the sheet and the load allow, and the style wants.');
  if (b.base) L.push(`Base: ${b.base.kind ?? 'any'}${b.base.contacts ? `, ${Array.isArray(b.base.contacts) ? `${b.base.contacts[0]}–${b.base.contacts[1]}` : b.base.contacts} floor contacts` : ''}.`);
  if (motifs.length) {
    L.push('', family ? 'Theme motifs, secondary to the family (fp.motif(id)):' : 'Moodboard motifs (fp.motif(id)):');
    for (const m of motifs) L.push(`- ${m.id} [${m.polarity}${m.polarity === 'like' ? `, ${m.helper}, ${m.appliesTo}` : ''}]: ${m.description}${m.use ? ` Use: ${m.use}` : ''}`);
  } else L.push('', family ? 'No theme pictures: the style comes from the family alone (fp.motifs() is empty, and that is nothing to relax).' : 'No moodboard: the style comes from the brief\'s words alone (fp.motifs() is empty, and that is nothing to relax).');
  if (o.criteria?.length) {
    L.push('', 'A critic will judge your renders against these, citing evidence:');
    for (const c of o.criteria) L.push(`- ${c.polarity === 'avoid' ? 'Must not: ' : ''}${c.text} (${c.weight})`);
  }
  if (o.direction) {
    L.push('', `Your direction: ${o.direction.concept}`);
    if (o.direction.motifIds.length) L.push(`Lead with: ${o.direction.motifIds.join(', ')}.`);
  }
  L.push('', `build.mjs now holds a placeholder that runs:\n\n${numbered(o.source)}`);
  return L.join('\n');
}
