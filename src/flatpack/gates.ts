/** One pass/fail line of a report: what was measured, the limit, the margin, and whether its numbers are calibrated. */
export type Stage = 'build' | 'geometry' | 'nesting' | 'fabrication' | 'assembly' | 'stability' | 'strength' | 'tests';

export interface Gate {
  stage: Stage;
  name: string;
  passed: boolean;
  value?: number;
  limit?: number;
  units?: string;
  /** limit / value for capacities (≥ 1 passes). */
  margin?: number;
  /** Named parts or joints involved, at most 8. */
  offenders?: string[];
  detail: string | null;
  /** False when the limit rests on UNCALIBRATED numbers. */
  calibrated: boolean;
  /** 'warn' gates never fail a design; they are reported. */
  level?: 'error' | 'warn';
  /** Fails only when some joint type is assumed stiffer than estimated (the ×3 run), against unchanged capacity. */
  dependsOnStiffness?: boolean;
}

/** Report order: cheapest and most basic first. */
export const STAGES: Stage[] = ['build', 'geometry', 'nesting', 'fabrication', 'assembly', 'stability', 'strength', 'tests'];
