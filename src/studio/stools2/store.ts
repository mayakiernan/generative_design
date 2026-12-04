/**
 * Stools v2 designs, kept in this browser (localStorage: drawings are a few hundred points, so they fit). Every step
 * stays editable; a change to the material or a drawing keeps the layout but rebuilds the stool from it.
 */
import {useSyncExternalStore} from 'react';
import {DEFAULT_INPUTS, type Inputs, type Layout} from '../../stools2/engine';

export type Step = 'material' | 'seat' | 'legs' | 'design';
export const STEPS: {id: Step; label: string}[] = [
  {id: 'material', label: 'Material'},
  {id: 'seat', label: 'Seat'},
  {id: 'legs', label: 'Legs'},
  {id: 'design', label: 'Design'},
];

export interface ChatLine {role: 'user' | 'agent'; text: string; cost?: number}
export interface Design2 {
  id: string;
  name: string;
  created: number;
  updated: number;
  step: Step;
  inputs: Inputs;
  /** Drawing options, kept so a redraw starts the same way. */
  seatSymmetric: boolean;
  legSymmetric: boolean;
  layout: Layout | null;
  /** The layout the agent last proposed, to go back to after hand edits. */
  agentLayout: Layout | null;
  chat: ChatLine[];
  cost: number;
}

const KEY = 'stools2.designs.v1';
let cache: Design2[] | null = null;
const subs = new Set<() => void>();

function read(): Design2[] {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Design2[]; } catch { cache = []; }
  return cache;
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

export function createDesign(): Design2 {
  const n = read().length + 1;
  const d: Design2 = {id: Math.random().toString(36).slice(2, 10), name: `Stool ${n}`, created: Date.now(), updated: Date.now(), step: 'material', inputs: {...DEFAULT_INPUTS}, seatSymmetric: true, legSymmetric: true, layout: null, agentLayout: null, chat: [], cost: 0};
  write([d, ...read()]);
  return d;
}

export function update(id: string, f: (d: Design2) => Partial<Design2>) {
  write(read().map(d => (d.id === id ? {...d, ...f(d), updated: Date.now()} : d)));
}
export const setInputs = (id: string, patch: Partial<Inputs>) => update(id, d => ({inputs: {...d.inputs, ...patch}}));
export const removeDesign = (id: string) => write(read().filter(d => d.id !== id));

// ---------------------------------------------------------------- routes: #/  and  #/d/<id>/<step>
export type Route = {page: 'home'} | {page: 'design'; id: string; step: Step};
function parse(): Route {
  const m = /^#\/d\/([a-z0-9]+)\/(material|seat|legs|design)$/.exec(location.hash);
  return m ? {page: 'design', id: m[1], step: m[2] as Step} : {page: 'home'};
}
let route = parse();
const rsubs = new Set<() => void>();
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => { route = parse(); for (const s of rsubs) s(); });
export const useRoute = () => useSyncExternalStore(cb => { rsubs.add(cb); return () => rsubs.delete(cb); }, () => route, () => route);
export const stepHash = (id: string, step: Step) => `#/d/${id}/${step}`;
export function go(hash: string) { location.hash = hash; }
