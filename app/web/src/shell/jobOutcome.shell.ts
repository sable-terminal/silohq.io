// ENG-767: how a finished background job turned out, never only that it ended. Kept apart from the shell's components so
// it is plain TypeScript, read by the header's list, its toast and the notifications alike.

import type { Output } from '../api/client.api.ts';

type Job = Output<'listMyBackgroundJobs'>['jobs'][number];

/**
 * ENG-767: how a finished job turned out, never only that it ended. A job can run to its end and its work still not be
 * done: tests that did not pass, systems in a list that need the person. Those are said as such, not as success.
 */
export function jobOutcome(j: Pick<Job, 'status' | 'result'>): { outcome: 'ok' | 'needs_you' | 'failed'; said?: string } | undefined {
  if (j.status === 'failed' || j.status === 'interrupted') return { outcome: 'failed' };
  if (j.status !== 'succeeded') return undefined;
  const r = j.result ?? {};
  if (r['answered'] === false) {
    return { outcome: 'failed', said: r['refusal'] === 'model_unavailable' ? 'Not answered: Silo\'s AI model could not be reached' : 'Not answered: the thread says why' };
  }
  if (r['passed'] === false) {
    const failed = typeof r['failed'] === 'number' ? r['failed'] : 0;
    return { outcome: 'failed', said: failed > 0 ? `Did not pass: ${failed === 1 ? 'one check' : `${failed} checks`} failed` : 'Did not pass' };
  }
  if (typeof r['needs_you'] === 'number' && r['needs_you'] > 0) {
    const n = r['needs_you'];
    const connected = typeof r['connected'] === 'number' ? r['connected'] : 0;
    return { outcome: 'needs_you', said: `${n === 1 ? 'One needs' : `${n} need`} you${connected > 0 ? `, ${connected} connected` : ''}` };
  }
  return { outcome: 'ok' };
}

