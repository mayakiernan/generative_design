/**
 * Stools v2 designs, kept in this browser (localStorage: drawings are a few hundred points, so they fit). Every step
 * stays editable; seat edits refit the saved base while the other drawings keep the layout.
 */
import {surveyExamples} from './surveyExamples';
import type {SheetPhoto} from '../stools/photoScale';
import {useSyncExternalStore} from 'react';
import {arrangementOf, DEFAULT_FIT, DEFAULT_INPUTS, IN, rectangularSheet, migrateInputs, refitSeatLayout,  type Connector, type Inputs, type Layout, type Pt, type SeatShape} from '../../stools2/engine';

export type Step = 'material' | 'form' | 'seat' | 'legs' | 'crossbar' | 'placement' | 'design' | 'strength';
export const STEPS: {id: Step; label: string}[] = [
  {id: 'material', label: 'Material'},
  {id: 'form', label: 'Style'},
  {id: 'seat', label: 'Seat'},
  {id: 'legs', label: 'Legs'},
  {id: 'crossbar', label: 'Crossbar'},
  {id: 'placement', label: 'Leg placement'},
  {id: 'design', label: 'Assemble'},
  {id: 'strength', label: 'Strength'},
];

/** Aspects of the design the agent may not change when strengthening it. */
export type Lock = 'spacing' | 'stretcher' | 'keys' | 'seatSize' | 'seatShape' | 'legShape';
export const LOCK_LABEL: Record<Lock, string> = {spacing: 'Leg spacing', stretcher: 'Crossbar', keys: 'Keys', seatSize: 'Seat size', seatShape: 'Seat shape', legShape: 'Leg shape'};

export interface ChatLine {role: 'user' | 'agent'; text: string; cost?: number}
/** What strengthening changes: the inputs (additions) and the layout. */
export interface DesignSnap {inputs: Inputs; layout: Layout | null}
const snapKey = (x: DesignSnap) => JSON.stringify([x.inputs, x.layout]);
/** Which saved version the design shows now: 'before', 'after', or null once it has been changed some other way. */
export function strengthenedShowing(d: Pick<Design2, 'strengthened' | 'inputs' | 'layout'>): 'before' | 'after' | null {
  if (!d.strengthened) return null;
  const now = snapKey({inputs: d.inputs, layout: d.layout});
  return now === snapKey(d.strengthened.after) ? 'after' : now === snapKey(d.strengthened.before) ? 'before' : null;
}

export type AssemblyRepairNote = 'crossbar' | 'crossbarKeys' | 'crossbarThickened' | 'crossbarPlacement' | 'seatCnc' | 'legCnc' | 'legContact' | 'feet' | 'seatSize' | 'stance' | 'tabs' | 'placement';

export interface Design2 {
  id: string;
  name: string;
  created: number;
  updated: number;
  step: Step;
  completedSteps?: Step[];
  inputs: Inputs;
  /** Drawing options, kept so a redraw starts the same way. */
  seatSymmetric: boolean;
  /** The preset the seat came from, while it has not been drawn over. */
  materialPhotos?: SheetPhoto[];
  seatShape?: SeatShape | null;
  connectorShape?: SeatShape | null;
  /** Cut files: the full-size stool or its 1:4 model. */
  cutScale?: 'full' | 'model';
  /** Leg drawings as last verified (feet flat, top on the seat line); Design waits until they match. */
  legVerified?: string[];
  /** Strength step: the sitter's weight, what the agent may not change, and the strengthening conversation. */
  weightLb?: number;
  locks?: Lock[];
  fortifyChat?: ChatLine[];
  /** The design just before strengthening and as strengthened, to switch between them (Strength step). */
  strengthened?: {before: DesignSnap; after: DesignSnap};
  legSymmetric: boolean;
  seatDraft?: Pt[];
  /** The last closed seat while a replacement is being drawn. */
  seatBeforeRedraw?: Pt[];
  legDraft?: Pt[];
  uniqueLegDrafts?: Pt[][];
  uniqueLegSymmetry?: boolean[];
  connectorDraft?: Pt[];
  assemblyRepairKey?: string;
  assemblyRepairNotes?: AssemblyRepairNote[];
  assemblyUndo?: {
    before: DesignSnap & Pick<Design2, 'seatShape' | 'connectorShape'>;
    after: DesignSnap;
  };
  crossbarBeforeRepair?: {connector: Connector; shape?: SeatShape | null; repaired: string};
  layout: Layout | null;
  /** The layout the agent last proposed, to go back to after hand edits. */
  agentLayout: Layout | null;
  chat: ChatLine[];
  cost: number;
}

const KEY = 'stools-survey.designs.v1';
let cache: Design2[] | null = null;
const subs = new Set<() => void>();

function contestInputs(): Inputs {
  return {...DEFAULT_INPUTS, sheetW: 24, sheetH: 48, extraSheets: [{w: 24, h: 48}],
    sheets: [rectangularSheet(24, 48), rectangularSheet(24, 48)],
    fullSize: true, material: 'hardwood', species: 'sugar-maple', tMm: .75 * IN,
    seatSlotClearanceIn: 0, method: 'cnc', bitMm: .25 * IN, fitMm: DEFAULT_FIT.cnc};
}

function read(): Design2[] {
  if (cache) return cache;
  try {
    const saved = localStorage.getItem(KEY);
    const designs: Design2[] = saved === null ? [] : (JSON.parse(saved) as Design2[]).map(migrate);
    const legacy = /^surveyexample[1-3]$/;
    cache = designs.some(d => /^surveyexample(?:crossed|parallel|asymmetrical)/.test(d.id))
      ? designs : [...designs.filter(d => !legacy.test(d.id) || d.updated !== 0), ...surveyExamples(contestInputs())];
  } catch { cache = surveyExamples(contestInputs()); }
  return cache;
}
/** Older saves: a leg count instead of a structure, and no tusk switch. */
function migrate(d: Design2): Design2 {
  const previous = migrateInputs(d.inputs);
  const {sheetW, sheetH, extraSheets, sheets, material, species, tMm, method, bitMm, fitMm, seatSlotClearanceIn} = contestInputs();
  // Designs from before the full-size rules move to 3/4 in panels once; a thickness chosen since is kept.
  const inputs = {...previous, sheetW, sheetH, extraSheets, sheets, material, species, tMm, method, bitMm, fitMm, seatSlotClearanceIn, fullSize: true};
  const fix = (l: Layout | null): Layout | null => (l ? {...l, arrangement: arrangementOf(inputs.structure), tusk: l.tusk ?? inputs.structure === 'parallel'} : l);
  const step = (d.step as string) === 'sidebar' ? 'crossbar' : d.step;
  return {...d, step: step === 'crossbar' && inputs.structure !== 'parallel' ? 'legs' : step, inputs, layout: fix(d.layout), agentLayout: fix(d.agentLayout)};
}
function write(list: Design2[]) {
  cache = list;
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage blocked: keep in memory */ }
  for (const s of subs) s();
}
export const storageWorks = () => { try { localStorage.setItem('stools2.probe', '1'); localStorage.removeItem('stools2.probe'); return true; } catch { return false; } };

export function useDesigns(): Design2[] {
  return useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, read, read);
}
export const useDesign = (id: string) => useDesigns().find(d => d.id === id) ?? null;

export function createDesign(step: 'form' | 'material' = 'form'): Design2 {
  const d: Design2 = {id: Math.random().toString(36).slice(2, 10), name: '', created: Date.now(), updated: Date.now(), step, inputs: contestInputs(), seatSymmetric: true, legSymmetric: true, layout: null, agentLayout: null, chat: [], cost: 0};
  write([d, ...read()]);
  return d;
}

function firstChangedStep(d: Design2, next: Design2): Step | undefined {
  const a = d.inputs, b = next.inputs;
  if (a.sheets !== b.sheets || a.sheetW !== b.sheetW || a.sheetH !== b.sheetH || a.extraSheets !== b.extraSheets ||
      a.tMm !== b.tMm || a.material !== b.material || a.species !== b.species ||
      a.method !== b.method || a.kerfMm !== b.kerfMm || a.fitMm !== b.fitMm || a.bitMm !== b.bitMm) return 'material';
  if (a.structure !== b.structure || a.heightIn !== b.heightIn) return 'form';
  if (a.seat !== b.seat || a.seatHoles !== b.seatHoles || d.seatDraft !== next.seatDraft) return 'seat';
  if (a.leg !== b.leg || a.legHoles !== b.legHoles || d.legDraft !== next.legDraft ||
      d.uniqueLegDrafts !== next.uniqueLegDrafts || a.asymmetrical?.profiles !== b.asymmetrical?.profiles ||
      a.asymmetrical?.count !== b.asymmetrical?.count || a.asymmetrical?.identical !== b.asymmetrical?.identical) return 'legs';
  if (a.connector !== b.connector || d.connectorDraft !== next.connectorDraft) return 'crossbar';
  if (a.asymmetrical?.lines !== b.asymmetrical?.lines) return 'placement';
  if (d.layout !== next.layout || a.adds !== b.adds || d.cutScale !== next.cutScale) return 'design';
  if (d.weightLb !== next.weightLb) return 'strength';
}

export function update(id: string, f: (d: Design2) => Partial<Design2>) {
  write(read().map(d => {
    if (d.id !== id) return d;
    const patch = f(d);
    const inputs = patch.inputs;
    const next = {...d, ...patch, updated: Date.now()};
    if (d.completedSteps?.length && patch.completedSteps === undefined) {
      const changed = firstChangedStep(d, next);
      if (changed) {
        const cutoff = STEPS.findIndex(s => s.id === changed);
        next.completedSteps = d.completedSteps.filter(step => STEPS.findIndex(s => s.id === step) < cutoff);
      }
    }
    if (!inputs) return next;
    const openingsChanged = inputs.seatHoles !== d.inputs.seatHoles &&
      JSON.stringify(inputs.seatHoles ?? []) !== JSON.stringify(d.inputs.seatHoles ?? []);
    if (inputs.seat === d.inputs.seat && !openingsChanged) return next;
    const previousSeat = d.inputs.seat ?? d.seatBeforeRedraw;
    next.seatBeforeRedraw = inputs.seat ? undefined : previousSeat;
    if (inputs.seat && patch.layout === undefined) {
      if (d.layout) next.layout = refitSeatLayout(inputs, d.layout, previousSeat);
      if (d.agentLayout) next.agentLayout = refitSeatLayout(inputs, d.agentLayout, previousSeat);
    }
    return next;
  }));
}
export function completeStep(id: string, step: Step, to?: Step) {
  update(id, d => ({
    ...(to ? {step: to} : {}),
    completedSteps: [...new Set([...(d.completedSteps ?? []), step])],
  }));
  if (to) go(stepHash(id, to));
}

/** A new structure starts the layout over (the agent lays it out again on the Design step). */
export const setInputs = (id: string, patch: Partial<Inputs>) => update(id, d => ({inputs: {...d.inputs, ...patch}, ...(patch.structure && patch.structure !== d.inputs.structure ? {layout: null, agentLayout: null} : {})}));
export function setConnectorMode(id: string, mode: Connector['mode']) {
  update(id, d => {
    const old = d.inputs.connector;
    return {
      inputs: {...d.inputs, connector: {...old, mode, modeConfirmed: true}},
      ...(mode === 'automatic' && d.layout ? {layout: {...d.layout, stretcher: {...d.layout.stretcher, on: true}}} : {}),
    };
  });
}

export const removeDesign = (id: string) => write(read().filter(d => d.id !== id));

// ---------------------------------------------------------------- routes: #/  and  #/d/<id>/<step>
export type Route = {page: 'home'} | {page: 'design'; id: string; step: Step; cutFiles?: boolean; contest?: boolean; cncEdit?: boolean; projectInfo?: boolean};
function parse(): Route {
  const cutFiles = location.hash.endsWith('/design?view=cut-files');
  const contest = location.hash.endsWith('/design?view=contest');
  const cncEdit = /\/(seat|legs)\?edit=cnc$/.test(location.hash);
  const projectInfo = location.hash.endsWith('/material?view=project-info');
  const hash = cutFiles || contest || cncEdit || projectInfo ? location.hash.split('?')[0] : location.hash;
  const m = /^#\/d\/([a-z0-9]+)\/(material|form|seat|legs|crossbar|sidebar|placement|design|strength)$/.exec(hash);
  return m ? {page: 'design', id: m[1], step: m[2] === 'sidebar' ? 'crossbar' : m[2] as Step, cutFiles, contest, cncEdit, projectInfo} : {page: 'home'};
}
let route = parse();
const rsubs = new Set<() => void>();
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => { route = parse(); for (const s of rsubs) s(); });
export const useRoute = () => useSyncExternalStore(cb => { rsubs.add(cb); return () => rsubs.delete(cb); }, () => route, () => route);
export const stepHash = (id: string, step: Step, options?: {cncEdit?: boolean; projectInfo?: boolean}) =>
  `#/d/${id}/${step}${options?.projectInfo && step === 'material' ? '?view=project-info' : options?.cncEdit ? '?edit=cnc' : ''}`;
export function go(hash: string) { location.hash = hash; }
