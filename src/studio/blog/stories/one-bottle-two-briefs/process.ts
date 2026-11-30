// The bottle development timeline from the team's Figma file ("Water bottle development · Full bubble
// timeline"), with each bubble at its Figma position (154 units across), and how much of each step the
// Bottles tool takes on today.

export type Role = 'lead' | 'designer' | 'team' | 'engineer' | 'finish' | 'factory';
/** In the tool, partly in the tool, or not touched by it. */
export type Coverage = 'in' | 'part' | 'out';

export interface Step {
  id: string;
  role: Role;
  /** The bubble's heading, when it is more than the role (FACTORY · T1). */
  label?: string;
  text: string;
  /** A few words for the zoomed-out map. */
  short: string;
  /** Top-left corner of the bubble in the Figma frame. */
  x: number;
  y: number;
  coverage: Coverage;
  /** How the tool takes it on (or why it doesn't), for the coverage lists. */
  how: string;
}

export const D = 154;
export const R = D / 2;

export const ROLE: Record<Role, {name: string; fill: string; ink: string}> = {
  lead: {name: 'Category leads', fill: '#B891B6', ink: '#171417'},
  designer: {name: 'Designer', fill: '#8E5480', ink: '#FFFFFF'},
  team: {name: 'Team', fill: '#B891B6', ink: '#171417'},
  engineer: {name: 'Engineer', fill: '#EDD1E5', ink: '#171417'},
  finish: {name: 'Finish designer', fill: '#8E5480', ink: '#FFFFFF'},
  factory: {name: 'Factory', fill: '#81A4BA', ink: '#171417'},
};

export const STEPS: Step[] = [
  // ---------- designer × retail ----------
  {id: 'brief', role: 'lead', text: 'Look at trend reports and write design brief.', short: 'Brief', x: 43, y: 253,
    coverage: 'part', how: 'Trend images go with each concept. The written brief and the sales data are still kept elsewhere.'},
  {id: 'sketch', role: 'designer', text: 'Mock up initial sketch ideas for the brief.', short: 'Sketch ideas', x: 197, y: 253,
    coverage: 'in', how: 'Draw the outline, or upload a drawing for the tool to trace.'},
  {id: 'pick', role: 'team', text: 'Decide which ideas to develop. Engineer flags initial concerns.', short: 'Pick ideas', x: 351, y: 99,
    coverage: 'in', how: 'The forming rules flag each sketch straight away, and the team votes in review.'},
  {id: 'cad', role: 'designer', text: 'Mocks up 1-2 selected designs in CAD. Might 3D print some.', short: 'CAD + print', x: 505, y: 253,
    coverage: 'in', how: 'Every sketch becomes a 3D double-wall bottle, and any design downloads as a file for a 3D printer.'},
  {id: 'select', role: 'team', text: 'Reviews potential designs and selects which to proceed with.', short: 'Select', x: 649, y: 99,
    coverage: 'in', how: 'Team review shows saved designs side by side, with votes and a team pick.'},
  {id: 'check', role: 'engineer', text: 'Checks if the design is likely to pass quality tests.', short: 'Likely to pass?', x: 674, y: 253,
    coverage: 'part', how: 'Rules run on every design and QA runs four tests, though most of the tests are placeholders for now.'},
  {id: 'update', role: 'designer', text: 'If needed makes updates to the design.', short: 'Update', x: 813, y: 99,
    coverage: 'in', how: 'The tool lists the closest designs that can be made, and the sketch stays dashed over the one you use.'},
  {id: 'quote', role: 'engineer', text: 'Sends finalized CAD design to factory for quote.', short: 'Send for quote', x: 967, y: 253,
    coverage: 'in', how: 'A tech pack with a drawing, the specs and a 3D file, sent from the tool. The files are SVG and STL, and factories usually want STEP.'},
  {id: 'cost', role: 'team', text: 'Given the cost they decide whether to move forward.', short: 'Go or not', x: 1121, y: 99,
    coverage: 'part', how: "The team decides on the tool's own estimate. The factory's quote doesn't come back into the tool yet."},
  {id: 'dfm', role: 'engineer', text: 'Works with factory to assess tooling needed and design changes needed.', short: 'Tooling review', x: 1275, y: 253,
    coverage: 'part', how: 'Each design lists the tooling it needs: a body die, and whether it needs a new lid.'},
  {id: 'look', role: 'designer', text: 'If a change affects the look, works with the engineer on changes.', short: 'Changes to the look', x: 1429, y: 99,
    coverage: 'part', how: 'A change QA asks for shows up in a section view and stays with the design.'},
  {id: 't1test', role: 'engineer', text: 'Measures and tests T1. Reviews it with the team.', short: 'Test T1', x: 1586, y: 253,
    coverage: 'out', how: 'Physical samples are tested outside the tool.'},
  {id: 'retest', role: 'engineer', text: 'Retests T2 and any remaining ones, and sends any issues back to the factory.', short: 'Retest', x: 1740, y: 99,
    coverage: 'out', how: 'Outside the tool.'},
  {id: 'signoff', role: 'engineer', label: 'Engineer · TF', text: 'Checks sample. If it passes, signs a sample and ships it back to the factory.', short: 'Sign off', x: 2169, y: 253,
    coverage: 'out', how: "The engineer's, and it should stay that way."},
  {id: 'finish', role: 'finish', text: 'Develops colors, finishes and graphics.', short: 'Finishes', x: 2323, y: 99,
    coverage: 'out', how: 'Outside the tool.'},
  {id: 'pitch', role: 'lead', text: 'Pitch finished options to buyers.', short: 'Pitch', x: 2477, y: 253,
    coverage: 'out', how: 'Outside the tool.'},
  // ---------- factory ----------
  {id: 'estimate', role: 'factory', text: 'Estimates the cost of new tooling and final production.', short: 'Estimate cost', x: 961, y: 420,
    coverage: 'part', how: 'A rough cost per unit from the closest bottles on sale, worked out before anything is sent.'},
  {id: 'flag', role: 'factory', text: 'Might flag initial tooling concerns.', short: 'Tooling concerns', x: 1115, y: 574,
    coverage: 'part', how: 'Tooling rules check whether the mouth fits a lid that already exists and whether the wall is thick enough to roll a thread.'},
  {id: 'challenges', role: 'factory', text: 'Flags manufacturing challenges, assesses what new tooling is needed.', short: "What's hard to make", x: 1278, y: 420,
    coverage: 'part', how: 'The forming rules cover bulge, wall thinning, necking passes, draw stages and the vacuum gap.'},
  {id: 'molds', role: 'factory', text: 'Builds the new molds, usually takes 1-2 months.', short: 'Build molds', x: 1432, y: 574,
    coverage: 'out', how: 'The factory page shows the stage, nothing more.'},
  {id: 't1', role: 'factory', label: 'Factory · T1', text: 'Makes the first samples with the new molds and ships them to the engineer.', short: 'T1 samples', x: 1586, y: 420,
    coverage: 'out', how: 'A stage on the factory page, nothing more yet.'},
  {id: 't2', role: 'factory', label: 'Factory · T2', text: 'Makes the agreed fixes and ships revised T2 samples.', short: 'T2 samples', x: 1740, y: 574,
    coverage: 'out', how: 'A stage on the factory page, nothing more yet.'},
  {id: 't3', role: 'factory', label: 'Factory · T3', text: 'Makes the remaining changes and ships a third set of samples.', short: 'T3 samples', x: 1897, y: 430,
    coverage: 'out', how: 'Outside the tool.'},
  {id: 'repeat', role: 'factory', label: 'Process repeats', text: 'Can go to as many as 6 or 7 samples.', short: '6 or 7 rounds', x: 2033, y: 578,
    coverage: 'out', how: 'Outside the tool.'},
  {id: 'reference', role: 'factory', label: 'Final sample', text: 'Keeps final sample as future quality reference check.', short: 'Reference sample', x: 2169, y: 429,
    coverage: 'out', how: 'Outside the tool.'},
  {id: 'production', role: 'factory', text: 'Makes bottles to match the approved samples and color, material finishing.', short: 'Production', x: 2477, y: 429,
    coverage: 'out', how: 'Outside the tool.'},
];

export const BY_ID: Record<string, Step> = Object.fromEntries(STEPS.map(s => [s.id, s]));

/** Bubbles joined by a black bridge in the Figma timeline. */
export const JOINS: [string, string][] = [
  ['sketch', 'pick'], ['pick', 'cad'], ['cad', 'select'], ['check', 'update'], ['update', 'quote'], ['quote', 'cost'],
  ['cost', 'dfm'], ['dfm', 'look'], ['t1test', 'retest'], ['signoff', 'finish'], ['finish', 'pitch'],
  ['estimate', 'flag'], ['challenges', 'molds'], ['t1', 't2'], ['t2', 't3'], ['t3', 'repeat'],
];

/** The frame's extent, its lane line and labels. */
export const FRAME = {x0: 20, x1: 2660, y0: 24, y1: 760, lane: 409};

export const COVERAGE_LABEL: Record<Coverage, string> = {in: 'In the tool', part: 'Partly', out: 'Not yet'};

