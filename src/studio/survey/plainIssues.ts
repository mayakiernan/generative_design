/**
 * The survey's Assemble notes in everyday words: what is wrong with the stool, and what to change.
 * The engine (shared with Stools v2) keeps its own exact wording; only the survey shows these.
 * A message with no rule here is shown as the engine wrote it.
 */
const RULES: [RegExp, string | ((...m: string[]) => string)][] = [
  // Standing up
  [/^The seat overhangs the feet by .* and tips if you sit on that edge\.$/,
    'The seat sticks out well past the legs, so sitting near that edge could tip the stool. Spread the legs further out or make the seat smaller.'],
  [/^The feet extend only .* from the seat center in one direction, so it tips easily\.$/,
    'The legs are too close together on one side, so the stool tips easily. Spread the legs further apart.'],
  [/^The seat's middle is outside the feet: it would tip over\.$/,
    'The legs are not under the middle of the seat, so the stool would fall over. Move the legs under the seat.'],
  [/^All the feet are in a line: it would fall over\.$/,
    'All the legs stand in one line, so the stool would fall over. Place them so they make a wider base.'],
  [/^(.+) has a foot with less than .* of flat contact at the floor\.$/,
    (_, name) => `Not enough of ${name} touches the ground. Make the bottom of its feet flat and a little wider.`],
  [/^The leg outline has no usable floor edge\.$/,
    'The leg has no flat bottom to stand on. Flatten the bottom of its feet.'],
  // Joining the seat
  [/^(.+) does not reach the seat\.$/, (_, name) => `${name} does not reach the seat. Make it taller or move it under the seat.`],
  [/^(.+) has no usable seat tab position\. A [\d.]+ in tab needs room clear of the cross slot/,
    (_, name) => `The top of ${name} is too narrow for its tab into the seat beside the cross slot. Widen the top of the leg, or ask the agent to.`],
  [/^(.+) has no usable seat tab position\./,
    (_, name) => `${name} has no room to join the seat. Move it so more of its top sits under the seat.`],
  [/^(.+) has ([\d.]+) in of seat contact \(([\d.]+) in minimum\)\.$/,
    (_, name, have, need) => `Only ${parseFloat(have)} in of the top of ${name} touches the seat; it needs ${parseFloat(need)} in. Widen the top of the leg, or ask the agent to.`],
  [/^(.+) is not under the seat: there is no room for a tab/,
    (_, name) => `${name} is not under the seat. Move it so its top sits under the seat.`],
  [/^\d+ of (.+)'s tabs would be too near the seat's edge, so they were left off\.$/,
    (_, name) => `Some of ${name}'s joints were too close to the edge of the seat, so they were left out.`],
  // Too thin to cut or to hold
  [/^(.+) narrows to .* after cutting\. Minimum wood width is .*$/,
    (_, name) => `${name} gets too thin in one spot and could snap. Make it wider there.`],
  [/^(.+) has [\d.]+ in of wood .*\. It needs .*$/,
    (_, name) => `${name} is too thin next to a slot and could crack. Leave more wood around the slot.`],
  [/^(.+) must remain one piece after cutting\.$/,
    (_, name) => `${name} would come apart into pieces when it is cut. Join the pieces into one shape.`],
  [/^\d+ slots? (?:is|are) .* narrower than the .* bit/,
    'Some slots are narrower than the cutting bit, so they cannot be cut. Pick a smaller bit or thicker wood on the Material step.'],
  // Legs and crossbars meeting
  [/^(.+) and (.+) overlap\. .*$/, (_, a, b) => `${a} and ${b} run into each other. Move them apart in Leg placement.`],
  [/^(.+) and (.+) occupy the same place\.$/, (_, a, b) => `${a} and ${b} are in the same spot. Move one of them.`],
  [/^(.+) and (.+) overlap only .* where they cross, so the cross is loose\.$/,
    (_, a, b) => `${a} and ${b} barely overlap where they cross, so the joint would be loose. Make them overlap more.`],
  [/^The two pieces are too close together\.$/, 'The two leg pieces are too close together. Move them further apart.'],
  [/^Without a crossbar the two pieces can rock sideways/,
    'Without a crossbar the legs can wobble from side to side. Add a crossbar for a steadier stool.'],
  [/^(.+) has too little material round the mortise for .*$/,
    (_, name) => `${name} is too thin where the crossbar goes through. Move the crossbar to a solid part of the leg.`],
  [/^(.+) has too little solid wood at the marked crossbar position\.$/,
    (_, name) => `${name} is too thin where the crossbar goes through. Move the crossbar to a solid part of the leg.`],
  [/^The crossbar is too short for keyed tenons/, 'The crossbar is too short for wedge keys. Make it taller or turn the keys off.'],
  [/^The crossbar end at (.+) is too narrow for a key\./,
    (_, name) => `The crossbar end at ${name} is too narrow for a wedge key. Widen that end or turn the keys off.`],
  [/^The crossbar passes through an opening\./, 'The crossbar runs through a hole in the legs. Move it to solid wood.'],
  [/^The crossbar is less than 3\/4 in tall\.$/, 'The crossbar is too thin. Make it at least 3/4 in tall.'],
  [/^The crossbar.s curved ends were trimmed/, 'The crossbar ends were squared off so they sit flat against the legs.'],
];

export function plainIssue(text: string): string {
  for (const [pattern, say] of RULES) {
    const m = pattern.exec(text);
    if (m) return (typeof say === 'string' ? say : say(...m)).replace(/^Seat /, 'The seat ');
  }
  return text;
}

/**
 * Leg Verify's notes, said as what Verify already did to the drawing and what is left to the designer.
 * changes: that leg's own change list, to tell whether the top or feet were actually cut.
 */
export function plainVerifyNote(text: string, changes: string[], scale: number): string {
  const cut = (part: string) => changes.some(c => c.startsWith(`Cut the ${part} flat`));
  let m = /^The top meets the seat along only ([\d.]+) in \(([\d.]+) in is the target/.exec(text);
  if (m) return `${cut('top') ? 'The top was flattened, but it' : 'The top'} still touches the seat along only ${m[1]} in (${m[2]} in is best). For a firmer joint, draw a wider top and verify again, or let the agent on Assemble widen it.`;
  m = /^The feet only bear ([\d.]+) in on the floor.*\(([\d.]+) in is the target\)/.exec(text);
  if (m) return `${cut('feet') ? 'The feet were flattened, but they' : 'The feet'} still touch the floor along only ${m[1]} in (${m[2]} in is best). For a steadier stool, draw wider feet and verify again.`;
  m = /^Its height changed (\d+)%: .*\(([\d.]+) in to the seat line\)/.exec(text);
  if (m) return `Your leg was ${scale > 1 ? 'stretched' : 'shortened'} ${m[1]}% to reach the seat, so it looks ${scale > 1 ? 'taller and thinner' : 'shorter and wider'} than you drew it. To keep your proportions, draw it about ${parseFloat(m[2])} in tall and verify again.`;
  return text;
}
