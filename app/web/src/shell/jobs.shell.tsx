'use client';

// Background work (docs/siloBackgroundWork.doc.md; Tommy, 4 Dec 2026: "so long waiting times dont hold up a users day"):
// what Silo is working on for the person, in the header of every page. It shows only while something is waiting or
// working, or has just finished: each job in words, how far it has got, where its result appears, and a way to cancel
// it. When one finishes while the person is in Silo, a toast says so and opens it; otherwise the bell does
// (job_finished), and the notification opens where the result is.

import { jobOutcome } from './jobOutcome.shell.ts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import type { Output } from '../api/client.api.ts';
import { Button } from '../components/button.component.tsx';
import { Icon } from '../components/icon.component.tsx';
import { Popover } from '../components/popover.component.tsx';
import { Spinner } from '../components/spinner.component.tsx';
import { ErrorMessage } from '../components/states.component.tsx';
import { Time } from '../components/time.component.tsx';
import { useToast } from '../components/toast.component.tsx';
import { useMutation, useQuery } from '../data/query.data.ts';
import { appEditorHref, scenarioHref, threadHref } from '../navigation/links.navigation.ts';
import { hrefWith } from '../utils/href.util.ts';
import styles from './jobs.shell.module.css';

export type Job = Output<'listMyBackgroundJobs'>['jobs'][number];

/**
 * Each kind of job: what it is, in words, and where its result appears. A kind joins as its operation moves onto
 * background work.
 */
const KINDS: Record<string, { what: string; place?: (j: Job) => string | undefined }> = {
  // Ask (4 Dec 2026): a question answered after its request returned; it opens in its thread.
  ask_turn: { what: 'An answer to your question', place: (j) => (typeof j.subject['threadId'] === 'string' ? threadHref(j.subject['threadId']) : undefined) },
  // Connections (4 Dec 2026): each opens on its connection, where its steps are.
  connector_draft: { what: 'A connector Silo is writing', place: (j) => connectionPlace(j.result?.['connectionId']) ?? '/connect/connections/' },
  connector_probe: { what: 'Reading and testing a new connection', place: (j) => connectionPlace(j.subject['connectionId']) },
  connector_rebuild: { what: 'Reading a connection again', place: (j) => connectionPlace(j.subject['connectionId']) },
  connector_carry_on: { what: 'Finishing a connection whose tests passed', place: (j) => connectionPlace(j.subject['connectionId']) },
  // D431: a sign-in the system refused for the connector's fault, corrected from its documentation.
  connector_sign_in_repair: { what: 'Correcting how a connection signs in', place: (j) => connectionPlace(j.subject['connectionId']) },
  // D428: several systems at once: each opens on the list, where every system says what it needs.
  connector_batch: { what: 'Finding and connecting the systems you listed', place: (j) => batchPlace(j.subject['batchId']) },
  connector_batch_item: { what: 'Finding and connecting a system on your list', place: (j) => batchPlace(j.subject['batchId']) },
  connector_batch_test: { what: 'Testing a system on your list', place: (j) => batchPlace(j.subject['batchId']) },
  // ENG-657: a connection's object types, made where many systems are connected and it takes a while.
  ontology_types: { what: 'Making a system\u2019s object types', place: (j) => connectionPlace(j.subject['connectionId']) },
  text_findings: { what: 'Reading what a system\u2019s text holds', place: (j) => connectionPlace(j.subject['connectionId']) },
  text_finding_keep: { what: 'Keeping a table found in a system\u2019s text', place: (j) => connectionPlace(j.subject['connectionId']) },
  // ENG-686: a system just connected, offered to the organisation's Warehouse.
  warehouse_keep_connection: { what: 'Adding a system you connected to the Warehouse', place: () => '/siloes/warehouse/' },
  data_silo_statement: { what: 'Running SQL in the Data Silo', place: () => '/siloes/data-silo/' },
  data_silo_load: { what: 'Loading a file into the Data Silo', place: () => '/siloes/data-silo/' },
  // ENG-708 (D-27): an Iceberg table's deleted rows removed from storage at once, for an erasure request.
  data_silo_remove_deleted_rows: {
    what: 'Removing deleted rows from storage', place: (j) => (typeof j.subject['table'] === 'string' ? '/siloes/data-silo/' : undefined),
  },
  schema_inference: { what: 'Working out what a test connection holds', place: (j) => connectionPlace(j.subject['connectionId']) },
  conformance_run: { what: 'Testing a connection', place: (j) => (typeof j.subject['connectionId'] === 'string'
    ? hrefWith('/connect/connections/', { connection: j.subject['connectionId'], tab: 'tests', run: typeof j.subject['runId'] === 'string' ? j.subject['runId'] : undefined }) : undefined) },
  ask_checks: { what: 'Checking your kept answers', place: () => '/ask/threads/' },
  connector_recheck: { what: 'Re-checking a connection', place: (j) => (typeof j.subject['connectionId'] === 'string'
    ? hrefWith('/connect/connections/', { connection: j.subject['connectionId'], tab: 'health' }) : undefined) },
  connector_heal_apply: { what: 'Testing and applying a repair', place: (j) => (typeof j.subject['connectionId'] === 'string'
    ? hrefWith('/connect/connections/', { connection: j.subject['connectionId'], tab: 'health' }) : undefined) },
  // Building (4 Dec 2026).
  ml_training: { what: 'Training a model', place: () => '/studio/models/' },
  function_eval_run: { what: 'Checking an AI function', place: () => '/ontology/model/' },
  media_sync_run: { what: 'Running a media sync', place: () => '/files/media/' },
  spatial_plan_register: { what: 'Preparing a site plan', place: () => '/clones/spatial/' },
  asset_model_register: { what: 'Preparing a 3D model', place: () => '/clones/spatial/' },
  export_render: { what: 'An export to Files', place: () => '/files/all/' },
  // Apps drafted by Silo's AI (8 Dec 2026): it opens in the app's editor.
  app_draft: { what: 'An app Silo is drafting', place: (j) => (typeof j.subject['appId'] === 'string' ? appEditorHref(j.subject['appId']) : undefined) },
  // Work (8 Dec 2026): a skill Silo is writing, and a piece of work being done.
  skill_draft: { what: 'A skill Silo is writing or changing', place: (j) => (typeof j.subject['skillId'] === 'string' ? hrefWith('/work/skills/', { skill: j.subject['skillId'] }) : undefined) },
  work_run: { what: 'Work Silo is doing', place: (j) => (typeof j.subject['runId'] === 'string' ? hrefWith('/work/runs/', { run: j.subject['runId'] }) : undefined) },
  // Analysis (4 Dec 2026).
  simulation_run: { what: 'A scenario run', place: (j) => (typeof j.subject['scenarioId'] === 'string' ? scenarioHref(j.subject['scenarioId']) : undefined) },
  recognition_scan: { what: 'Silo\u2019s scan for what is going wrong', place: () => '/explorer/findings/' },
  recognition_associations: { what: 'Working out which findings occur together', place: () => hrefWith('/explorer/findings/', { tab: 'associations' }) },
};

/** A list of systems connected at once (D428), where a job names one. */
function batchPlace(id: unknown): string | undefined {
  return typeof id === 'string' ? hrefWith('/connect/connections/', { batch: id }) : undefined;
}

/** A connection's own page, where a job names one. */
function connectionPlace(id: unknown): string | undefined {
  return typeof id === 'string' ? hrefWith('/connect/connections/', { connection: id }) : undefined;
}

/** What a job is, in words. */
export const jobWhat = (j: Job): string => KINDS[j.kind]?.what ?? 'Work you asked for';
/** Where a job's result appears, where its kind says. */
export const jobPlace = (j: Job): string | undefined => KINDS[j.kind]?.place?.(j);

/** How far a job has got, as its stages say it. */
const STAGES: Record<string, string> = {
  context: 'Reading the conversation', planning: 'Working out how to answer', reading: 'Reading your systems', web: 'Searching the web',
  finding: 'Finding each system and writing its connector', testing: 'Testing it',
  documents: 'Reading your documents', recording: 'Writing it up',
  reading_model: 'Reading your organisation model', drafting: 'Drafting the app', checking: 'Checking the draft', correcting: 'Correcting the draft',
  saving: 'Saving the draft',
  reading_inputs: 'Reading what you gave it', finding_records: 'Finding each record in your systems', keeping_evidence: 'Keeping the evidence',
};

/** A stage, in words, where its job's kind names it. */
export const stageWords = (stage: string | null): string | undefined => (stage === null ? undefined : STAGES[stage]);

export const isActive = (j: Job): boolean => j.status === 'queued' || j.status === 'running';

/** A job's state, in words. */
export { jobOutcome };

export function jobState(j: Job): string {
  switch (j.status) {
    case 'queued': return j.cancelRequested ? 'Cancelled' : 'Waiting to start';
    case 'running': return j.cancelRequested ? 'Stopping' : (j.stage !== null ? STAGES[j.stage] : undefined) ?? 'Working';
    case 'succeeded': return jobOutcome(j)?.said ?? 'Finished';
    case 'failed': return j.failureMessage ?? 'It could not be finished';
    case 'cancelled': return 'Cancelled';
    case 'interrupted': return j.failureMessage ?? 'Interrupted: ask for it again';
  }
}

/**
 * The person's latest job of a kind for one record (by a reference its subject names), for the record's page to show
 * while it works and how it ended; read often while it works. Shares the header's list.
 */
export function useJobFor(kind: string, key?: string, value?: string): Job | undefined {
  const jobs = useQuery('listMyBackgroundJobs', {}, { refreshMs: 30_000, staleMs: 5_000 });
  const latest = key !== undefined && value === undefined ? undefined
    : (jobs.data?.jobs ?? []).find((j) => j.kind === kind && (key === undefined || j.subject[key] === value));
  useQuery('listMyBackgroundJobs', latest !== undefined && isActive(latest) ? {} : null, { refreshMs: 1_500 });
  return latest;
}

/**
 * Calls back once when a job has ended while this page was open, whether it was seen working or ended before the list was
 * read again (a quick one): to read again what it changed.
 */
export function useWhenDone(job: Job | undefined, then: (job: Job) => void): void {
  const opened = useRef(Date.now());
  const told = useRef(new Set<string>());
  useEffect(() => {
    if (job === undefined || isActive(job) || told.current.has(job.id)) return;
    if (job.finishedAt === null || Date.parse(job.finishedAt) < opened.current) return;
    told.current.add(job.id);
    then(job);
  }, [job, then]);
}

/** Finished jobs stay in the header for a few minutes; the bell keeps them after. */
const RECENT_MS = 10 * 60_000;

/** The person's jobs, read often while one is working and rarely otherwise; a toast when one finishes while they are here. */
function useMyJobs() {
  const say = useToast();
  const router = useRouter();
  const first = useQuery('listMyBackgroundJobs', {}, { refreshMs: 30_000, staleMs: 10_000 });
  const active = (first.data?.jobs ?? []).some(isActive);
  const fast = useQuery('listMyBackgroundJobs', active ? {} : null, { refreshMs: 2_000 });
  const jobs = (active ? fast.data : undefined)?.jobs ?? first.data?.jobs ?? [];
  // Jobs seen working in this page's life: when one of them finishes, the person is told here.
  const working = useRef(new Set<string>());
  useEffect(() => {
    for (const j of jobs) {
      if (isActive(j)) working.current.add(j.id);
      else if (working.current.delete(j.id) && (j.status === 'succeeded' || j.status === 'failed' || j.status === 'interrupted')) {
        const place = jobPlace(j);
        const ok = jobOutcome(j)?.outcome === 'ok';
        say(ok ? `${jobWhat(j)}: finished` : `${jobWhat(j)}: ${jobState(j)}`, {
          tone: ok ? 'ok' : 'danger',
          ...(place === undefined ? {} : { action: { label: 'Open', onSelect: () => router.push(place as never) } }),
        });
      }
    }
  }, [jobs, say, router]);
  return jobs;
}

function JobRow({ job }: { job: Job }) {
  const say = useToast();
  const cancel = useMutation('cancelBackgroundJob', { invalidates: ['listMyBackgroundJobs', 'readBackgroundJob'] });
  const place = jobPlace(job);
  const active = isActive(job);
  return (
    <li className={styles.row} data-status={job.status}>
      <span className={styles.icon} aria-hidden="true">
        {active ? <Spinner size={14} /> : <Icon name={job.status === 'cancelled' ? 'close' : jobOutcome(job)?.outcome === 'ok' ? 'success' : 'warning'} size={14} />}
      </span>
      <span className={styles.text}>
        {place !== undefined ? <Link href={place as never} className={styles.what}>{jobWhat(job)}</Link> : <span className={styles.what}>{jobWhat(job)}</span>}
        <span className={styles.state}>{jobState(job)} · <Time value={job.finishedAt ?? job.queuedAt} /></span>
        {cancel.error !== undefined ? <ErrorMessage error={cancel.error} /> : null}
      </span>
      {active && !job.cancelRequested ? (
        <Button size="sm" variant="ghost" pending={cancel.pending} blocked={cancel.blocked}
          onClick={() => void cancel.run({ params: { jobId: job.id } }).then((r) => {
            if (r.ok) say(r.data.status === 'cancelled' ? 'Cancelled' : 'Stopping: it stops at its next safe point');
          })}>Cancel</Button>
      ) : null}
    </li>
  );
}

/** "Working on" in the header: shown while something is waiting or working, or has just finished. */
export function WorkingOn() {
  const jobs = useMyJobs();
  const now = Date.now();
  const shown = jobs.filter((j) => isActive(j) || (j.finishedAt !== null && now - Date.parse(j.finishedAt) < RECENT_MS));
  const active = shown.filter(isActive).length;
  // ENG-767: what finished but needs the person, or did not pass, is said as that, never as done.
  const attention = shown.filter((j) => { const o = jobOutcome(j)?.outcome; return o === 'needs_you' || o === 'failed'; }).length;
  if (shown.length === 0) return null;
  const label = active > 0 ? `Working on ${active === 1 ? 'one thing' : `${active} things`} for you`
    : attention > 0 ? `${attention === 1 ? 'One thing Silo worked on needs' : `${attention} things Silo worked on need`} you` : 'What Silo just finished for you';
  return (
    <Popover label={label} side="bottom" align="end" className={styles.panel}
      renderTrigger={(props) => (
        <button type="button" {...props} className={styles.trigger} data-active={active > 0 ? '' : undefined} aria-label={label} title={label}>
          {active > 0 ? <Spinner size={14} /> : <Icon name={attention > 0 ? 'warning' : 'success'} size={15} />}
          <span className={styles.triggerText}>{active > 0 ? `Working on ${active}` : attention > 0 ? 'Needs you' : 'Done'}</span>
        </button>
      )}>
      <div className={styles.body}>
        <p className={styles.heading}>{active > 0 ? 'Silo is working on these: you can carry on, and you will be told when each is done.'
          : attention > 0 ? 'Ended in the last few minutes. Those marked need you: open one to see what.' : 'Finished in the last few minutes.'}</p>
        <ul className={styles.list} aria-label="What Silo is working on for you">
          {shown.map((j) => <JobRow key={j.id} job={j} />)}
        </ul>
      </div>
    </Popover>
  );
}

/** A finished job's notification, opened: where its result is, or what became of it. */
export function JobOpening({ jobId }: { jobId: string }) {
  const router = useRouter();
  const job = useQuery('readBackgroundJob', { params: { jobId } });
  const place = job.data === undefined ? undefined : jobPlace(job.data);
  useEffect(() => {
    if (place !== undefined) router.replace(place as never);
  }, [place, router]);
  if (job.error !== undefined) return <ErrorMessage error={job.error} onRetry={job.refetch} />;
  if (job.data === undefined || place !== undefined) return null;
  return (
    <div className={styles.opening}>
      <p className={styles.what}>{jobWhat(job.data)}</p>
      <p className={styles.state}>{jobState(job.data)} · <Time value={job.data.finishedAt ?? job.data.queuedAt} /></p>
    </div>
  );
}

