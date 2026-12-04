// A member's background work (docs/siloBackgroundWork.doc.md; 4 Dec 2026): what is still working and what has finished,
// for the header's "Working on" and the pages that show a job's progress, and cancelling one. Each reaches only the
// member's own jobs: the workspace service scopes every read and change to the membership the gateway puts in the
// context, so no permission is asked.

import { cancelBackgroundJob as cancel, listMyBackgroundJobs as list, readBackgroundJob as readOne } from '../workspace/backgroundJob.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';

export const listMyBackgroundJobs = definePublicRoute({
  name: 'listMyBackgroundJobs', method: 'GET', path: '/background-jobs', session: 'complete', ownRecords: true,
  response: list.response,
  forwards: list,
  call: () => ({}),
  reply: (output) => output,
});

export const readBackgroundJob = definePublicRoute({
  name: 'readBackgroundJob', method: 'GET', path: '/background-jobs/:jobId', session: 'complete', ownRecords: true,
  params: readOne.params,
  response: readOne.response,
  forwards: readOne,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});

export const cancelBackgroundJob = definePublicRoute({
  name: 'cancelBackgroundJob', method: 'POST', path: '/background-jobs/:jobId/cancellation', session: 'complete', ownRecords: true,
  params: cancel.params,
  response: cancel.response,
  forwards: cancel,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});
