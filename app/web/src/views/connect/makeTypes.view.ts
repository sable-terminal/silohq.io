// ENG-657: a connection's object types made in the background (4 Dec 2026), as making them takes tens of seconds once
// many systems are connected: the button starts the job, shows it working, and says how it ended when it does. Used on
// the connection's page and on its build page.

import { useCallback } from 'react';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation } from '../../data/query.data.ts';
import { isActive, useJobFor, useWhenDone, type Job } from '../../shell/jobs.shell.tsx';

/** The job's kind, as the ontology service names it. */
export const TYPES_JOB = 'ontology_types';

/** What the reads it changes are called: the model, its words, its drafts and the build's steps. */
const CHANGED = new Set(['readOntology', 'readVocabulary', 'listOntologyProposals', 'getBuild']);

/** How a job that made a connection's object types ended, in words. */
export function typesOutcome(j: Job, name: string): string {
  if (j.status === 'failed' || j.status === 'interrupted') return `${name}'s object types could not be made: ${j.failureMessage ?? 'something went wrong'}`;
  if (j.status === 'cancelled') return `Making ${name}'s object types was cancelled`;
  const r = j.result ?? {};
  if (r['outcome'] === 'applied') return `${name}'s objects are object types now: people can find and ask about them`;
  if (r['outcome'] === 'nothing_new') return `Everything ${name} reads is an object type already`;
  if (r['reason'] === 'second_reviewer') return 'Drafted: a second person reviews them, as this connection asks';
  if (r['reason'] === 'not_permitted') return 'Drafted: someone who may change the model applies them';
  return 'Drafted: someone who may manage the model applies them, as they change what exists';
}

/** A draft left for someone, from the latest job: its proposal, to open. */
export function waitingDraft(j: Job | undefined): string | undefined {
  const id = j !== undefined && !isActive(j) && j.result?.['outcome'] === 'awaiting_review' ? j.result['proposalId'] : undefined;
  return typeof id === 'string' ? id : undefined;
}

export function useMakeTypes(connectionId: string, name: string) {
  const say = useToast();
  const { cache } = useData();
  const start = useMutation('startDeriveAndApplyOntology', { invalidates: ['listMyBackgroundJobs'] });
  const job = useJobFor(TYPES_JOB, 'connectionId', connectionId);
  useWhenDone(job, useCallback((j: Job) => {
    cache.invalidate((read) => CHANGED.has(read));
    const failed = j.status !== 'succeeded';
    say(typesOutcome(j, name), failed ? { tone: 'danger' } : undefined);
  }, [cache, say, name]));
  const run = async () => {
    const r = await start.run({ body: { connectionId } });
    if (r.ok) say(`Making ${name}'s object types: Silo says here when they are ready`);
  };
  return { run, job, pending: start.pending || (job !== undefined && isActive(job)), blocked: start.blocked, error: start.error, waiting: waitingDraft(job) };
}
