// Background work (4 Dec 2026): an export to Files made after the request returns (contracts/workspace/exportJob.contract.ts).
// The render service makes it, as the person who asked, keyed on the job, so a job picked up again makes one file. A plan
// that cannot run for them now fails the job with render's own words for why.

import { renderExport } from '../../contracts/render/render.contract.ts';
import type { ExportSource } from '../../contracts/files/file.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { AppError } from '../../utils/errors.util.ts';
import { enqueueJob, jobView, type JobHandler, type JobView } from '../jobs/jobs.service.ts';
import { member, type Context, type WorkspaceDeps } from './deps.service.ts';

export const EXPORT_JOB = 'export_render';

type ExportInput = { planId: string; format: string; name: string; source: ExportSource; folderId?: string | undefined };

export async function startExport(deps: WorkspaceDeps, ctx: Context, input: ExportInput): Promise<{ job: JobView }> {
  const me = member(ctx);
  const job = await inTransaction(deps.databases.pool('control'), me.request, (db) => enqueueJob(db, me.request, {
    kind: EXPORT_JOB, service: 'workspace',
    subject: { planId: input.planId, format: input.format, name: input.name, source: JSON.stringify(input.source), ...(input.folderId === undefined ? {} : { folderId: input.folderId }) },
  }));
  deps.wake?.();
  return { job: jobView(job) };
}

export function exportJob(deps: WorkspaceDeps): JobHandler {
  return {
    kind: EXPORT_JOB,
    async run(run) {
      const r = run.job.subject as Record<string, string>;
      const out = await deps.services.call(renderExport, {
        body: {
          planId: r['planId']!, format: r['format'] as never, name: r['name']!, source: JSON.parse(r['source']!) as ExportSource,
          ...(r['folderId'] === undefined ? {} : { folderId: r['folderId'] }),
        },
      }, { request: run.ctx.request, correlationId: run.ctx.correlationId, idempotencyKey: `export.${run.job.id}` });
      if (out.outcome === 'refused') throw new AppError('bounds', out.reason, { code: out.code });
      return { fileId: out.file.id, rows: out.rows };
    },
  };
}
