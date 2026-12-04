// Background work (4 Dec 2026; docs/siloBackgroundWork.doc.md): an export to Files asked for from a page and made after the
// request returns, as the person who asked; the file appears in Files once its job is done, and the person is told.

import { z } from 'zod';
import { renderExport } from '../render/render.contract.ts';
import { defineContract } from '../endpoint.contract.ts';
import { backgroundJobView } from './backgroundJob.contract.ts';

export const startExport = defineContract({
  service: 'workspace', name: 'startExport', method: 'POST', path: '/v1/export-jobs', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: renderExport.body,
  response: z.object({ job: backgroundJobView }),
  status: 202, maxBodyBytes: 4096,
});
