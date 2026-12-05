/**
 * 1:4 test models of the reference stools' kinds, drawn at model size as an agent in test mode would (448 mm seats at
 * full size). For tests and the scale analysis (scripts/flatpack/scale-analysis.ts); they span the same bases as the
 * reference stools: four feet on a cross, a flat base, two runners with tusk wedges, three feet, five uneven feet.
 */
import type {BuildFn, Kit} from './sdk.js';

const H = 112;

/** Two crossed uprights, arched into four feet, under a seat. */
export const eggCrateModel: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: s.rect(-45, 0, 45, H), role: 'support', grain: 1});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: s.rect(-45, 0, 45, H), role: 'support', grain: 1});
  fp.cutOut(a, s.arch(0, 30, 25)); fp.cutOut(b, s.arch(0, 30, 25));
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(100, 100, 12), role: 'seat'});
  fp.crossLap(a, b);
  fp.tab(a, seat, {tabs: 2, width: 14});
  fp.tab(b, seat, {tabs: 2, width: 14});
};

/** Crossed uprights in a base plate lying on the floor. */
export const pedestalModel: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const up = s.rect(-49, 0, 49, H);
  const base = fp.plate('base', {plane: 'xy', at: t / 2, outline: s.roundedBox(110, 110, 12), role: 'base'});
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: up, role: 'support', grain: 1});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: up, role: 'support', grain: 1});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(110, 110, 14), role: 'seat'});
  fp.crossLap(a, b);
  for (const p of [a, b]) for (const h of [base, seat]) fp.tab(p, h, {tabs: 2, width: 16});
};

/** Two runners joined by a flat stretcher, its tusk tenons wedged; an upright web under the seat stops racking. */
export const trestleModel: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const X = 30, leg = s.profile([[36, 0], [36, 4], [20, 12], [18, H]]);
  const legA = fp.plate('upright-left', {plane: 'yz', at: -X, outline: leg, role: 'support', grain: 1});
  const legB = fp.plate('upright-right', {plane: 'yz', at: X, outline: leg, role: 'support', grain: 1});
  const stretcher = fp.plate('stretcher', {plane: 'xy', at: 20, outline: s.rect(-X - t / 2, -17, X + t / 2, 17), role: 'stretcher', grain: 0});
  const web = fp.plate('web', {plane: 'xz', at: 0, outline: s.rect(-X - t / 2, H - 40, X + t / 2, H), role: 'support', grain: 0});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(90, 60, 10), role: 'seat'});
  fp.tusk(stretcher, legA); fp.tusk(stretcher, legB);
  fp.tab(web, legA, {width: 14}); fp.tab(web, legB, {width: 14});
  fp.tab(legA, seat, {tabs: 1, width: 14}); fp.tab(legB, seat, {tabs: 1, width: 14});
  fp.tab(web, seat, {tabs: 2, width: 14});
};

/** A T of two uprights on three feet. */
export const tripodModel: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const W = 44, R = 44, Y = 14, lift = 15;
  const long = fp.plate('long', {plane: 'xz', at: Y, outline: s.profile([[W, 0], [W - 6, H * 0.5], [W - 14, H]]), role: 'support', grain: 1});
  fp.cutOut(long, s.arch(0, W - 8, lift));
  const short = fp.plate('short', {plane: 'yz', at: 0, outline: s.poly([[-R, 0], [-R + 8, 0], [-R + 18, lift], [Y + t / 2, lift], [Y + t / 2, H], [-R + 10, H]]), role: 'support', grain: 1});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.circle(Math.max(W, R) - 2, 0, 0, 72), role: 'seat'});
  fp.tab(short, long, {tabs: 2, width: 14});
  fp.tab(long, seat, {tabs: 2, width: 14});
  fp.tab(short, seat, {tabs: 1, width: 14});
};

/** Five uneven feet: two crossed uprights off-centre, arched, under an offset seat. */
export const fiveFootModel: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const a = fp.plate('upright-long', {plane: 'xz', at: 5, outline: s.poly([[-45, 0], [42, 0], [36, H], [-32, H]]), role: 'support', grain: 1});
  fp.cutOut(a, s.arch(-21, 16, 15));
  fp.cutOut(a, s.arch(21, 14, 12));
  const b = fp.plate('upright-cross', {plane: 'yz', at: 10, outline: s.poly([[-37, 0], [35, 0], [30, H], [-27, H]]), role: 'support', grain: 1});
  fp.cutOut(b, s.arch(0, 25, 17));
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(80, 70, 11, -1, -1), role: 'seat'});
  fp.crossLap(a, b);
  fp.tab(a, seat, {at: [-17, 22], width: 14});
  fp.tab(b, seat, {at: [-13, 15.5], width: 14});
};

export const MODELS: Record<string, BuildFn> = {eggCrate: eggCrateModel, pedestal: pedestalModel, trestle: trestleModel, tripod: tripodModel, fiveFoot: fiveFootModel};
