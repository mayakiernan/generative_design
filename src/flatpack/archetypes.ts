/**
 * Reference stools: test fixtures and starting points, written exactly as a design file would be. They span the
 * ways a stool meets the floor (three point feet, two runners, a cross of edges, a flat base, five irregular feet),
 * so nothing downstream gets to assume four legs. None of them is a template the agent must follow.
 *
 * All sizes in mm; every number a harness may resize goes through fp.param.
 */
import type {BuildFn, Kit} from './sdk.js';

/** Two crossed uprights (egg-crate) under a seat; arches lift each upright's middle, leaving four feet. */
export const eggCrateStool: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const H = fp.param('height', 300, {min: 180, max: 470});
  const D = fp.param('spread', 270, {min: 180, max: 420, role: 'sizing'});
  const S = fp.param('seat', 290, {min: 220, max: 420});
  const top = Math.min(D / 2 - 40, S / 2 - 30);
  const upright = s.stepped([[D / 2, H * 0.4], [D / 2 - 25, H * 0.3], [top, H * 0.3]]);
  const feet = s.arch(0, D / 2 - 45, H * 0.22);
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: upright, role: 'support', grain: 1});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: upright, role: 'support', grain: 1});
  fp.cutOut(a, feet); fp.cutOut(b, feet);
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(S, S, 50), role: 'seat'});
  fp.crossLap(a, b);
  fp.tab(a, seat, {tabs: 2});
  fp.tab(b, seat, {tabs: 2});
};

/** A T of two uprights: one long plate with a foot at each end, one short plate with a foot at its far end. */
export const tripodT: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const H = fp.param('height', 300, {min: 180, max: 470});
  const W = fp.param('span', 170, {min: 120, max: 260, role: 'sizing'});
  const R = fp.param('reach', 170, {min: 120, max: 260, role: 'sizing'});
  const Y = 60; // the long plate sits this far behind the seat centre, so the centre of mass lies inside the feet
  const lift = 60;
  const long = fp.plate('long', {plane: 'xz', at: Y, outline: s.profile([[W, 0], [W - 25, H * 0.5], [W - 55, H]]), role: 'support', grain: 1});
  fp.cutOut(long, s.arch(0, W - 30, lift));
  // The short plate runs from its foot (y = −R) to the long plate's far face; its underside rises toward the T.
  const short = fp.plate('short', {plane: 'yz', at: 0, outline: s.poly([[-R, 0], [-R + 30, 0], [-R + 70, lift], [Y + t / 2, lift], [Y + t / 2, H], [-R + 40, H]]), role: 'support', grain: 1});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.circle(Math.max(W, R) - 15, 0, 0, 72), role: 'seat'});
  fp.tab(short, long, {tabs: 2});
  fp.tab(long, seat, {tabs: 2});
  fp.tab(short, seat, {tabs: 1});
};

/**
 * Trestle on two runners. A flat stretcher's tusk tenons pass through both uprights and are locked by wedges
 * that drop in from above (the tenon plate lies flat, so gravity drives them home). Every joint in that frame hinges
 * about y, so an upright web under the seat, in the x–z plane, stops the frame racking sideways.
 */
export const trestleTusk: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const H = fp.param('height', 300, {min: 200, max: 470});
  const X = fp.param('half-width', 115, {min: 80, max: 200, role: 'sizing'});
  const Ry = fp.param('runner', 140, {min: 100, max: 220, role: 'sizing'});
  const Zs = fp.param('stretcher-height', 70, {min: 40, max: 160});
  const leg = s.profile([[Ry, 0], [Ry, 16], [Ry - 70, 50], [Ry - 80, H]]);
  const legA = fp.plate('upright-left', {plane: 'yz', at: -X, outline: leg, role: 'support', grain: 1});
  const legB = fp.plate('upright-right', {plane: 'yz', at: X, outline: leg, role: 'support', grain: 1});
  const stretcher = fp.plate('stretcher', {plane: 'xy', at: Zs, outline: s.rect(-X - t / 2, -35, X + t / 2, 35), role: 'stretcher', grain: 0});
  const web = fp.plate('web', {plane: 'xz', at: 0, outline: s.rect(-X - t / 2, Math.max(H - 130, Zs + 2 * t + 30), X + t / 2, H), role: 'support', grain: 0});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(2 * X + 90, 2 * (Ry - 80) + 60, 40), role: 'seat'});
  fp.tusk(stretcher, legA);
  fp.tusk(stretcher, legB);
  fp.tab(web, legA);
  fp.tab(web, legB);
  fp.tab(legA, seat, {tabs: 2});
  fp.tab(legB, seat, {tabs: 2});
  fp.tab(web, seat, {tabs: 2});
};

/** Two crossed uprights standing in a flat base plate that lies on the floor (area contact), under a seat. */
export const pedestalBase: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const H = fp.param('height', 300, {min: 180, max: 470});
  const B = fp.param('base', 300, {min: 220, max: 420, role: 'sizing'});
  const S = fp.param('seat', 290, {min: 220, max: 420});
  const upright = s.stepped([[B / 2 - 20, H * 0.25], [B / 2 - 60, H * 0.5], [B / 2 - 40, H * 0.25]]);
  const base = fp.plate('base', {plane: 'xy', at: t / 2, outline: s.roundedBox(B, B, 60), role: 'base'});
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: upright, role: 'support', grain: 1});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: upright, role: 'support', grain: 1});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(S, S, 70), role: 'seat'});
  // A ring of rays outside the uprights' tops (and so outside the seat's tab holes), with a three-sheet bridge.
  fp.cutOut(seat, s.sunburst({r0: B / 2 - 40 + 3 * t, r1: S / 2 - 2 * t, rays: 16, fill: 0.45}));
  fp.crossLap(a, b);
  fp.tab(a, base, {tabs: 2});
  fp.tab(b, base, {tabs: 2});
  fp.tab(a, seat, {tabs: 2});
  fp.tab(b, seat, {tabs: 2});
};

/** Five irregular feet: a long upright with three, a crossing upright with two, off-centre, under an offset seat. */
export const fiveFootAsym: BuildFn = (fp: Kit) => {
  const {shape: s, t} = fp;
  const H = fp.param('height', 300, {min: 180, max: 470});
  const a = fp.plate('upright-long', {plane: 'xz', at: 20, outline: s.poly([[-180, 0], [170, 0], [120, H], [-130, H]]), role: 'support', grain: 1});
  fp.cutOut(a, s.arch(-85, 65, 60));
  fp.cutOut(a, s.arch(85, 55, 50));
  const b = fp.plate('upright-cross', {plane: 'yz', at: 40, outline: s.poly([[-150, 0], [140, 0], [100, H], [-110, H]]), role: 'support', grain: 1});
  fp.cutOut(b, s.arch(0, 100, 70));
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(310, 270, 45, -5, -5), role: 'seat'});
  fp.crossLap(a, b);
  fp.tab(a, seat, {at: [-80, 100]});
  fp.tab(b, seat, {at: [-60, 80]});
};

export const ARCHETYPES: Record<string, {build: BuildFn; feet: string; note: string}> = {
  tripodT: {build: tripodT, feet: '3 point feet', note: 'a T of two uprights'},
  trestleTusk: {build: trestleTusk, feet: '2 runners', note: 'flat stretcher with gravity tusk wedges, an upright web against racking'},
  eggCrateStool: {build: eggCrateStool, feet: '4 feet on a cross', note: 'two crossed uprights'},
  pedestalBase: {build: pedestalBase, feet: 'flat base plate', note: 'crossed uprights in a base plate on the floor'},
  fiveFootAsym: {build: fiveFootAsym, feet: '5 irregular feet', note: 'asymmetric crossed uprights'},
};
