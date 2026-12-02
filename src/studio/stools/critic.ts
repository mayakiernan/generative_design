/**
 * The critic's calls from the page: each one a POST to /api/stools, which picks the prompt and schema.
 */
import type {Criterion} from '../../flatpack/criteria';
import type {Motif, Synthesis} from '../../flatpack/motif-schema';
import type {CriticCalls} from '../../flatpack/review';
import type {Direction} from '../../flatpack/tools';
import {post, type BriefWords} from './vision';

export const pageCalls: CriticCalls = {
  critic: (criteria, views, crops, previous) => post({op: 'critic', criteria, views, crops, previous}),
  pairwise: (criteria, a, b) => post({op: 'pairwise', criteria, a, b}),
};

/** One direction per agent, each leading with different motifs and a different structure. */
export async function planDirections(brief: BriefWords, motifs: Motif[], synthesis: Synthesis | null, criteria: Criterion[] | null, n: number): Promise<{directions: (Direction & {why: string})[]; notes: string[]; cost: number}> {
  return post({op: 'directions', brief, motifs, synthesis, criteria, n});
}
