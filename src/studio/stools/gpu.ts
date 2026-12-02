/**
 * The optional vision service from the page: jobs go through /api/stools (which holds the RunPod key) and are polled,
 * so a cold start never blocks the page. When the service is not set up, available() is false and nothing calls it.
 */
import {pollingVision, type JobStatus} from '../../flatpack/visionService';
import {post} from './vision';

let known: Promise<boolean> | null = null;

export const pageVision = pollingVision({
  available: () => (known ??= post<{available: boolean}>({op: 'vision-health'}).then(r => r.available).catch(() => false)),
  submit: async job => (await post<{id: string}>({op: 'vision-submit', job})).id,
  status: id => post<JobStatus>({op: 'vision-status', id}),
});
