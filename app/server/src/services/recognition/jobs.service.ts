// Background work (4 Dec 2026; docs/siloBackgroundWork.doc.md): the scan (D414) and the associations (38.6) take minutes,
// so a person asks and recognition does them after the request returns, as that person; the page follows the job, and
// what they find is listed as before. Each is checked when asked (the permissions it needs) and again as it runs. One
// already under way for the organisation is returned, not started twice.

import { inTransaction } from '../../infra/postgres.infra.ts';
import { backgroundJobRepo } from '../../repos/platform/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { enqueueJob, jobView, type JobHandler, type JobView } from '../jobs/jobs.service.ts';
import { computeAssociations } from './associations.service.ts';
import { demand, member, type Context, type RecognitionDeps } from './deps.service.ts';
import { runTheScan } from './scanSetup.service.ts';

export const RECOGNITION_JOBS = { scan: 'recognition_scan', associations: 'recognition_associations' } as const;

/** The organisation's job of this kind still to finish, or a new one, as the caller. */
async function jobFor(deps: RecognitionDeps, ctx: Context, kind: string): Promise<JobView> {
  const me = member(ctx);
  const job = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const running = (await backgroundJobRepo.listForMember(db, me.membershipId, new Date().toISOString(), 50))
      .find((j) => j.kind === kind && (j.status === 'queued' || j.status === 'running'));
    if (running !== undefined) return running;
    if (await backgroundJobRepo.activeFor(db, [kind], 'organisationId', me.organisationId)) {
      throw new AppError('conflict', 'someone in the organisation is already doing this: it is listed here once it is done', { code: 'recognition.job_running' });
    }
    return enqueueJob(db, me.request, { kind, service: 'recognition', subject: { organisationId: me.organisationId } });
  });
  deps.wake?.();
  return jobView(job);
}

export async function startScan(deps: RecognitionDeps, ctx: Context): Promise<{ job: JobView }> {
  await demand(deps, ctx, 'recognition.configure');
  await demand(deps, ctx, 'recognition.run');
  return { job: await jobFor(deps, ctx, RECOGNITION_JOBS.scan) };
}

export async function startAssociations(deps: RecognitionDeps, ctx: Context): Promise<{ job: JobView }> {
  await demand(deps, ctx, 'recognition.run');
  return { job: await jobFor(deps, ctx, RECOGNITION_JOBS.associations) };
}

/** The scan and the associations, run by recognition's worker as whoever asked. */
export function recognitionJobs(deps: RecognitionDeps): JobHandler[] {
  const asked = (run: Parameters<JobHandler['run']>[0]): Context => ({ request: run.ctx.request, correlationId: run.ctx.correlationId });
  return [
    {
      kind: RECOGNITION_JOBS.scan,
      async run(run) {
        const out = await runTheScan(deps, asked(run));
        return { configured: out.configured, runs: out.runs.length };
      },
    },
    {
      kind: RECOGNITION_JOBS.associations,
      async run(run) {
        const out = await computeAssociations(deps, asked(run));
        return { computationId: out.computation.id, associations: out.associations };
      },
    },
  ];
}
