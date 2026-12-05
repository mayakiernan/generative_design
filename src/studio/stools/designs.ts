/**
 * Every stool you start is a design: its constraints, its moodboard and checklist, and the finished designs its runs
 * produced. They live in this browser (IndexedDB): records in one store, pictures in another keyed by design, so
 * typing a note never rewrites the photos. Components read a cache through hooks and change it with functional
 * updates, so a run saving a result and the page saving an edit never overwrite each other. If storage is blocked,
 * the cache still works for this visit and nothing is remembered.
 */
import {useSyncExternalStore} from 'react';
import {IN, LBF, parseBrief, type Brief, type BriefInput} from '../../flatpack/brief';
import type {Calibration} from '../../flatpack/calibration';
import {WOODS, type WoodId} from '../../flatpack/machine';
import {canonicalJSON, type FrozenCriteria} from '../../flatpack/criteria';
import {FAMILY_IDS, familyOf, type FamilyId} from '../../flatpack/families';
import {cleanRefs} from '../../flatpack/familyRefs';
import {Moodboard, emptyMoodboard} from '../../flatpack/moodboard';
import type {StoolRead} from '../../flatpack/stoolRead';
import type {Finished} from './agent';
import type {KeepOutIn, SheetPhoto} from './photoScale';
import type {BriefWords} from './vision';

export type Machine = 'laser-6.35' | 'cnc-12.7';
export type Step = 'constraints' | 'moodboard' | 'generate';
/**
 * How the style is set on the Moodboard step: 'board' (words and marked pictures), 'match' (built from one reference
 * picture) or 'family' (a style family leads; pictures are themes that lend details). One switch picks it.
 */
export type StyleMode = 'board' | 'match' | 'family';
export const STEPS: {id: Step; label: string}[] = [
  {id: 'constraints', label: 'Constraints'},
  {id: 'moodboard', label: 'Moodboard'},
  {id: 'generate', label: 'Generate'},
];

/**
 * sheetIn is the sheet's size, or for a sheet measured as a shape its bounds; sheetOutline is that shape (inches, y
 * up, at the bounds' corner) and sheetInsetIn how far parts keep clear of its edge for measuring error. sheetKeepOut
 * lists a reclaimed sheet's defects that parts keep clear of, in the same frame. scale 4 makes a 1:4 test model, cut
 * on the laser, of a full-size stool cut on the CNC router: the sheet is the model's, the load the full-size stool's.
 */
export interface Inputs {sheetIn: [number, number]; sheetOutline: [number, number][] | null; sheetInsetIn: number; sheetKeepOut: KeepOutIn[] | null; machine: Machine; scale: 1 | 4; fullWood: WoodId; loadKind: 'object' | 'seated-adult'; loadLb: number; vibe: string; styleMode: StyleMode; family: FamilyId | null; familyRefs: string[]}
export const DEFAULT_INPUTS: Inputs = {sheetIn: [24, 24], sheetOutline: null, sheetInsetIn: 0, sheetKeepOut: null, machine: 'laser-6.35', scale: 1, fullWood: 'white-oak', loadKind: 'object', loadLb: 15, vibe: '', styleMode: 'board', family: null, familyRefs: []};
/** A test model's sheet to start from: a 4 × 8 ft sheet at 1:4. */
export const MODEL_SHEET_IN: [number, number] = [12, 24];

/**
 * Match: the picture to replicate (stored apart, under its own keys) and what Claude traced from it. The trace is
 * kept until the picture changes; each replica built from it is a SavedResult with its own copy of the reference.
 */
export interface MatchState {pictureId: string; name: string; w: number; h: number; read: StoolRead | null; cost: number | null; at: number}
/** What a Match result keeps: a small copy of the picture it replicates, and what is as traced and what changed. */
export interface MatchNote {reference: string | null; matched: string[]; changed: string[]; sheet?: string[]; summary: string}

/** A finished design from a run, kept with the brief it was made for, so its files and checks stay its own. */
export interface SavedResult {
  id: string; runId: string; candidateId: string; at: number;
  summary: string; relaxed: string[]; source: string; overrides: Record<string, number>;
  direction: string | null;
  preview: string | null;
  files: {svg: string; dxf: string; guide: string; report: string} | null;
  size: {w: number; d: number; h: number} | null; parts: number;
  brief: Brief;
  rank: number | null;
  /** Set on a Match replica. */
  match?: MatchNote | null;
}

export interface StoolDesign {
  id: string;
  /** What you called it; without a name it is called after its style. */
  name: string | null;
  created: number; updated: number;
  step: Step;
  inputs: Inputs;
  moodboard: Moodboard;
  criteria: FrozenCriteria | null;
  results: SavedResult[];
  picked: string | null;
  /** Photos of the sheet with the scale marker on it, for measuring the sheet (pictures stored apart, see below). */
  photos: SheetPhoto[];
  /** Match mode's picture and trace. */
  match: MatchState | null;
}

/** The family a stool's style follows, when its style is set by family. */
/** The family's pictures put first (double-clicked on the Moodboard step), only those of the current family. */
export const refsIn = (i: Inputs): string[] => cleanRefs(familyIn(i), i.familyRefs);
export const familyIn = (i: Inputs): FamilyId | null => (i.styleMode === 'family' && i.family && (FAMILY_IDS as readonly string[]).includes(i.family) ? i.family : null);

/** The brief's own title, as the agent and the checklist quote it: the family's name when one leads, else the style words. */
export function briefTitle(i: Inputs) {
  const v = i.vibe.trim(), f = familyOf(familyIn(i));
  return f ? `${f.name} stool` : v ? `${v[0].toUpperCase()}${v.slice(1)} stool` : 'Stool';
}
export const nameOf = (d: StoolDesign) => d.name?.trim() || (d.inputs.vibe.trim() || familyIn(d.inputs) ? briefTitle(d.inputs) : 'Untitled stool');

export function briefInput(i: Inputs, calibration: Calibration | null): BriefInput {
  const keepOut = i.sheetKeepOut?.length ? i.sheetKeepOut.map(k => ({kind: k.kind, outline: k.outline.map(([x, y]) => [x * IN, y * IN] as [number, number]), clear: k.clearIn * IN})) : null;
  const b: BriefInput = {
    title: briefTitle(i), vibe: i.vibe.trim(), ...(familyIn(i) ? {family: familyIn(i)!} : {}), ...(refsIn(i).length ? {familyRefs: refsIn(i)} : {}),
    sheet: i.sheetOutline
      // A measured shape is laid out with its face grain along x.
      ? {w: i.sheetIn[0] * IN, h: i.sheetIn[1] * IN, grain: 'x' as const, outline: i.sheetOutline.map(([x, y]) => [x * IN, y * IN] as [number, number]), ...(i.sheetInsetIn > 0 ? {inset: i.sheetInsetIn * IN} : {})}
      : {w: i.sheetIn[0] * IN, h: i.sheetIn[1] * IN},
    machine: i.scale === 4 ? 'laser-6.35' : i.machine,
    ...(i.scale === 4 ? {scale: 4 as const, fullWood: i.fullWood} : {}),
    load: i.loadKind === 'seated-adult' ? {kind: 'seated-adult', N: 110 * 9.81, label: 'seated adult (110 kg)'} : {kind: 'object', N: i.loadLb * LBF, label: `${i.loadLb} lb`},
    calibration: calibration && calibration.machine === (i.scale === 4 ? 'laser-6.35' : i.machine) ? calibration : null,
  };
  return keepOut ? {...b, sheet: {...b.sheet, keepOut}} : b;
}
/** The brief a run gets: the constraints with the approved motifs (likes and avoids). */
export const runBrief = (d: StoolDesign, calibration: Calibration | null): Brief => parseBrief({...briefInput(d.inputs, calibration), motifs: d.moodboard.motifs});
/** The brief's words Claude may quote. */
export const wordsOf = (i: Inputs): BriefWords => ({title: briefTitle(i), vibe: i.vibe.trim(), family: familyIn(i), familyRefs: refsIn(i), load: {label: i.loadKind === 'seated-adult' ? 'seated adult (110 kg)' : `${i.loadLb} lb`}});
/** True when a result was made for a different brief than the current one (the constraints or motifs changed since). */
export const isEarlier = (r: SavedResult, now: Brief) => canonicalJSON(r.brief) !== canonicalJSON(now);

export const MACHINE_SHORT: Record<Machine, string> = {'laser-6.35': 'laser, 1/4 in', 'cnc-12.7': 'CNC, 1/2 in'};
const tenth = (v: number) => Math.round(v * 10) / 10;
export const sheetLine = (i: Inputs) => (i.sheetOutline ? `${tenth(i.sheetIn[0])} × ${tenth(i.sheetIn[1])} in piece` : `${i.sheetIn[0]} × ${i.sheetIn[1]} in`);
const defectsLine = (i: Inputs) => (i.sheetKeepOut?.length ? ` · ${i.sheetKeepOut.length} defect${i.sheetKeepOut.length === 1 ? '' : 's'} kept clear` : '');
export const constraintsLine = (i: Inputs) => `${sheetLine(i)}${defectsLine(i)} · ${i.scale === 4 ? `1:4 model of ${WOODS[i.fullWood].label}` : MACHINE_SHORT[i.machine]} · ${i.loadKind === 'seated-adult' ? 'seated adult' : `${i.loadLb} lb`}${i.scale === 4 ? ' at full size' : ''}`;

export function savedResult(f: Finished, runId: string, brief: Brief, direction: string | null): SavedResult {
  const v = f.result.view;
  return {
    id: `${runId}.${f.candidateId}`, runId, candidateId: f.candidateId, at: Date.now(),
    summary: f.summary, relaxed: f.relaxed, source: f.source, overrides: f.overrides, direction,
    preview: f.result.preview ?? null, files: f.result.files ?? null,
    size: v ? {w: v.size.w, d: v.size.d, h: v.size.h} : null, parts: v?.parts.length ?? 0,
    brief, rank: null,
  };
}

// ---- storage ----------------------------------------------------------------------------------------------------

const DB = 'flatpack-stools', VERSION = 2, DESIGNS = 'designs', IMAGES = 'images', OLD = 'moodboard';
const uid = () => Math.random().toString(36).slice(2, 10);
const imageKey = (designId: string, imageId: string) => `${designId}/${imageId}`;
const ofDesign = (designId: string) => IDBKeyRange.bound(`${designId}/`, `${designId}/￿`);
// Sheet photos share the pictures store under keys of their own, outside every moodboard's range, so keeping a
// moodboard's pictures in step never touches them.
const photoKey = (designId: string, photoId: string) => `photo:${designId}/${photoId}`;
const photosOf = (designId: string) => IDBKeyRange.bound(`photo:${designId}/`, `photo:${designId}/￿`);
// Match's picture: keys of its own as well.
const matchKey = (designId: string, pictureId: string) => `match:${designId}/${pictureId}`;
const matchOf = (designId: string) => IDBKeyRange.bound(`match:${designId}/`, `match:${designId}/￿`);

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(OLD)) d.createObjectStore(OLD);
      if (!d.objectStoreNames.contains(DESIGNS)) d.createObjectStore(DESIGNS, {keyPath: 'id'});
      if (!d.objectStoreNames.contains(IMAGES)) d.createObjectStore(IMAGES);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
const result = <T,>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/** A sheet photo read back; the first version kept four corners as `sheet`. */
function revivePhoto(v: unknown): SheetPhoto | null {
  const p = v as Partial<SheetPhoto> & {sheet?: SheetPhoto['outline']; sheetSet?: boolean};
  if (!p || typeof p.id !== 'string') return null;
  const outline = Array.isArray(p.outline) ? p.outline : Array.isArray(p.sheet) ? p.sheet : null;
  if (!outline || outline.length < 3) return null;
  return {id: p.id, name: p.name ?? 'Sheet', w: p.w ?? 1, h: p.h ?? 1, at: p.at ?? 0, marker: p.marker ?? null, markerIn: p.markerIn ?? 6, outline, outlineBy: p.outlineBy ?? (p.sheetSet ? 'hand' : 'guess'), grain: typeof p.grain === 'number' ? p.grain : null, defects: Array.isArray(p.defects) ? p.defects : []};
}

/** A record read back: older or hand-edited records are filled with defaults, broken ones are skipped. */
function revive(v: unknown): StoolDesign | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Partial<StoolDesign>;
  const mb = Moodboard.safeParse(r.moodboard ?? emptyMoodboard());
  if (typeof r.id !== 'string' || !mb.success) return null;
  return {
    id: r.id, name: r.name ?? null, created: r.created ?? Date.now(), updated: r.updated ?? r.created ?? Date.now(),
    step: r.step ?? 'constraints', inputs: {...DEFAULT_INPUTS, ...r.inputs}, moodboard: mb.data, criteria: r.criteria ?? null,
    results: Array.isArray(r.results) ? r.results : [], picked: r.picked ?? null,
    photos: Array.isArray(r.photos) ? r.photos.map(revivePhoto).filter((p): p is SheetPhoto => !!p) : [],
    match: r.match && typeof r.match.pictureId === 'string' ? r.match : null,
  };
}

/**
 * The single moodboard the first version of the page kept becomes a design of its own, with its pictures, so
 * nothing marked before is lost. Runs once: the old record goes in the same transaction.
 */
async function migrate(d: IDBDatabase): Promise<void> {
  const tx = d.transaction([OLD, DESIGNS, IMAGES], 'readwrite');
  const old = await result(tx.objectStore(OLD).get('current')) as {moodboard?: unknown; blobs?: Record<string, Blob>; criteria?: FrozenCriteria | null} | undefined;
  const mb = old ? Moodboard.safeParse(old.moodboard) : null;
  if (old && mb?.success && (mb.data.images.length || mb.data.motifs.length)) {
    const id = uid(), now = Date.now();
    const design: StoolDesign = {id, name: null, created: now, updated: now, step: 'moodboard', inputs: {...DEFAULT_INPUTS, vibe: 'art deco'}, moodboard: mb.data, criteria: old.criteria ?? null, results: [], picked: null, photos: [], match: null};
    tx.objectStore(DESIGNS).put(design);
    for (const [imageId, blob] of Object.entries(old.blobs ?? {})) tx.objectStore(IMAGES).put(blob, imageKey(id, imageId));
  }
  if (old) tx.objectStore(OLD).delete('current');
  await done(tx);
}

// ---- the cache ----------------------------------------------------------------------------------------------------

const cache = new Map<string, StoolDesign>();
const images = new Map<string, Record<string, Blob>>();
const photoBlobs = new Map<string, Record<string, Blob>>();
const listeners = new Set<() => void>();
let list: StoolDesign[] | null = null;
let loading: Promise<void> | null = null;
let remembered = true;

function changed() {
  list = [...cache.values()].sort((a, b) => b.updated - a.updated);
  for (const l of listeners) l();
}

function load(): Promise<void> {
  loading ??= (async () => {
    try {
      const d = await db();
      await migrate(d).catch(() => { /* the old moodboard stays where it was */ });
      const all = await result(d.transaction(DESIGNS, 'readonly').objectStore(DESIGNS).getAll());
      for (const v of all) { const r = revive(v); if (r && !cache.has(r.id)) cache.set(r.id, r); }
    } catch { remembered = false; }
    changed();
  })();
  return loading;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
function persist(id: string) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => { timers.delete(id); void write(id); }, 300));
}
async function write(id: string) {
  const d = cache.get(id);
  if (!d || !remembered) return;
  try { const tx = (await db()).transaction(DESIGNS, 'readwrite'); tx.objectStore(DESIGNS).put(d); await done(tx); } catch { /* not remembered this time */ }
}
/** Write anything still waiting (leaving the page). */
export function flush() { for (const [id, t] of timers) { clearTimeout(t); void write(id); } timers.clear(); }

function subscribe(l: () => void) { listeners.add(l); void load(); return () => { listeners.delete(l); }; }

/** Every design, newest first; null until storage has been read. */
export function useDesigns(): StoolDesign[] | null {
  return useSyncExternalStore(subscribe, () => list);
}
/** One design; null while loading, undefined when there is no such design. */
export function useDesign(id: string): StoolDesign | null | undefined {
  return useSyncExternalStore(subscribe, () => (list === null ? null : cache.get(id)));
}
export const storageWorks = () => remembered;

/**
 * Change a design. `touch: false` keeps its place on the home page (where you are in it is not an edit).
 */
export function updateDesign(id: string, fn: (d: StoolDesign) => StoolDesign, touch = true) {
  const d = cache.get(id);
  if (!d) return;
  const next = fn(d);
  if (next === d) return;
  cache.set(id, touch ? {...next, updated: Date.now()} : next);
  changed();
  persist(id);
}

export async function createDesign(): Promise<StoolDesign> {
  await load();
  const now = Date.now();
  const d: StoolDesign = {id: uid(), name: null, created: now, updated: now, step: 'constraints', inputs: {...DEFAULT_INPUTS}, moodboard: emptyMoodboard(), criteria: null, results: [], picked: null, photos: [], match: null};
  cache.set(d.id, d);
  images.set(d.id, {});
  changed();
  await write(d.id);
  return d;
}

export async function deleteDesign(id: string) {
  cache.delete(id); images.delete(id); photoBlobs.delete(id); clearTimeout(timers.get(id)); timers.delete(id);
  for (const k of [...matchBlobs.keys()]) if (k.startsWith(`match:${id}/`)) matchBlobs.delete(k);
  changed();
  try {
    const tx = (await db()).transaction([DESIGNS, IMAGES], 'readwrite');
    tx.objectStore(DESIGNS).delete(id);
    tx.objectStore(IMAGES).delete(ofDesign(id));
    tx.objectStore(IMAGES).delete(photosOf(id));
    tx.objectStore(IMAGES).delete(matchOf(id));
    await done(tx);
  } catch { /* nothing stored */ }
}

/** A design's pictures, read once and then kept in memory. */
export async function loadImages(designId: string): Promise<Record<string, Blob>> {
  const have = images.get(designId);
  if (have) return have;
  const out: Record<string, Blob> = {};
  try {
    const store = (await db()).transaction(IMAGES, 'readonly').objectStore(IMAGES);
    const [keys, blobs] = await Promise.all([result(store.getAllKeys(ofDesign(designId))), result(store.getAll(ofDesign(designId)))]);
    keys.forEach((k, i) => { out[String(k).slice(designId.length + 1)] = blobs[i] as Blob; });
  } catch { /* none remembered */ }
  images.set(designId, out);
  return out;
}

/** Keep a design's pictures in step with what the moodboard now holds: write new ones, drop removed ones. */
export async function setImages(designId: string, next: Record<string, Blob>) {
  const before = images.get(designId) ?? {};
  images.set(designId, next);
  if (!remembered) return;
  try {
    const tx = (await db()).transaction(IMAGES, 'readwrite'), store = tx.objectStore(IMAGES);
    for (const [k, b] of Object.entries(next)) if (before[k] !== b) store.put(b, imageKey(designId, k));
    for (const k of Object.keys(before)) if (!(k in next)) store.delete(imageKey(designId, k));
    await done(tx);
  } catch { /* kept for this visit only */ }
}

/** A design's sheet photos, read once and then kept in memory. */
export async function loadPhotos(designId: string): Promise<Record<string, Blob>> {
  const have = photoBlobs.get(designId);
  if (have) return have;
  const out: Record<string, Blob> = {}, prefix = `photo:${designId}/`;
  try {
    const store = (await db()).transaction(IMAGES, 'readonly').objectStore(IMAGES);
    const [keys, blobs] = await Promise.all([result(store.getAllKeys(photosOf(designId))), result(store.getAll(photosOf(designId)))]);
    keys.forEach((k, i) => { out[String(k).slice(prefix.length)] = blobs[i] as Blob; });
  } catch { /* none remembered */ }
  photoBlobs.set(designId, out);
  return out;
}

/** Keep one sheet photo's picture (a blob), or drop it (null). */
export async function setPhoto(designId: string, photoId: string, blob: Blob | null) {
  const next = {...(photoBlobs.get(designId) ?? {})};
  if (blob) next[photoId] = blob; else delete next[photoId];
  photoBlobs.set(designId, next);
  if (!remembered) return;
  try {
    const tx = (await db()).transaction(IMAGES, 'readwrite'), store = tx.objectStore(IMAGES);
    if (blob) store.put(blob, photoKey(designId, photoId)); else store.delete(photoKey(designId, photoId));
    await done(tx);
  } catch { /* kept for this visit only */ }
}

/** Match's picture for a design, read once and then kept in memory (null when there is none). */
const matchBlobs = new Map<string, Blob | null>();
export async function loadMatchPicture(designId: string, pictureId: string): Promise<Blob | null> {
  const key = matchKey(designId, pictureId);
  if (matchBlobs.has(key)) return matchBlobs.get(key) ?? null;
  let blob: Blob | null = null;
  try { blob = (await result((await db()).transaction(IMAGES, 'readonly').objectStore(IMAGES).get(key)) as Blob | undefined) ?? null; } catch { /* none remembered */ }
  matchBlobs.set(key, blob);
  return blob;
}

/** Keep Match's picture for a design, replacing (and dropping) any earlier one. */
export async function setMatchPicture(designId: string, pictureId: string, blob: Blob) {
  for (const k of [...matchBlobs.keys()]) if (k.startsWith(`match:${designId}/`)) matchBlobs.delete(k);
  matchBlobs.set(matchKey(designId, pictureId), blob);
  if (!remembered) return;
  try {
    const tx = (await db()).transaction(IMAGES, 'readwrite'), store = tx.objectStore(IMAGES);
    store.delete(matchOf(designId));
    store.put(blob, matchKey(designId, pictureId));
    await done(tx);
  } catch { /* kept for this visit only */ }
}
