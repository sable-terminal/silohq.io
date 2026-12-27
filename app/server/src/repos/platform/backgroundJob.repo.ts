// Data access for platform.background_jobs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context, except the
// claim and the interruption, which reach across organisations through their own functions and
// return identifiers only (the worker loads each job under its organisation's context).

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  backgroundJobTable,
  type BackgroundJob,
  type BackgroundJobChanges,
  type NewBackgroundJob,
} from '../../models/platform/backgroundJob.model.ts';

/** How a job ended, as its worker records it. */
export type JobEnding =
  | { status: 'succeeded'; result: Record<string, string | number | boolean | null> }
  | { status: 'failed'; failureCode: string; failureMessage: string }
  | { status: 'cancelled' };

export const backgroundJobRepo = {
  insert(db: Queryable, row: NewBackgroundJob): Promise<BackgroundJob> {
    return insertRow(db, backgroundJobTable, row);
  },

  findById(db: Queryable, id: BackgroundJob['id']): Promise<BackgroundJob | undefined> {
    return findRow(db, backgroundJobTable, { id });
  },

  update(
    db: Queryable,
    id: BackgroundJob['id'],
    changes: BackgroundJobChanges,
  ): Promise<BackgroundJob | undefined> {
    return updateRow(db, backgroundJobTable, { id }, changes);
  },

  /** A service's worker claims what it may run now, across organisations: identifiers only. */
  async claim(db: Queryable, service: string, worker: string, lostBefore: string, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query(
      'select organisation_id as "organisationId", id from platform.claim_background_jobs($1, $2, $3, $4)', [service, worker, lostBefore, limit]);
    return rows as { organisationId: string; id: string }[];
  },

  /** A service's running jobs lost twice, or lost with a cancellation asked for, finished as interrupted: identifiers only. */
  async interruptLost(db: Queryable, service: string, lostBefore: string, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query(
      'select organisation_id as "organisationId", id from platform.interrupt_lost_background_jobs($1, $2, $3)', [service, lostBefore, limit]);
    return rows as { organisationId: string; id: string }[];
  },

  /**
   * The worker that holds a running job reports in, with the stage it has reached where it says one. Undefined once the
   * job is no longer this worker's to run (finished, or claimed again after it was thought lost); otherwise whether a
   * cancellation has been asked for.
   */
  async heartbeat(db: Queryable, id: string, worker: string, stage?: string): Promise<{ cancelRequested: boolean } | undefined> {
    const { rows } = await db.query(
      `update platform.background_jobs set heartbeat_at = now(), stage = coalesce($3, stage)
        where id = $1 and status = 'running' and claimed_by = $2
        returning cancel_requested as "cancelRequested"`, [id, worker, stage ?? null]);
    return rows[0] as { cancelRequested: boolean } | undefined;
  },

  /** Ends a running job once, by the worker that holds it. False where it was no longer this worker's. */
  async finish(db: Queryable, id: string, worker: string, ending: JobEnding): Promise<boolean> {
    const { rowCount } = await db.query(
      `update platform.background_jobs
          set status = $3, finished_at = now(), result = $4, failure_code = $5, failure_message = $6
        where id = $1 and status = 'running' and claimed_by = $2`,
      [id, worker, ending.status, ending.status === 'succeeded' ? JSON.stringify(ending.result) : null,
        ending.status === 'failed' ? ending.failureCode : null, ending.status === 'failed' ? ending.failureMessage : null]);
    return rowCount === 1;
  },

  /**
   * The asker cancels: a queued job ends cancelled at once; a running one is asked to stop, and its worker stops at its
   * next safe point; a finished one is left as it ended. Returns the job as it then is; undefined where it is not this
   * member's.
   */
  async requestCancel(db: Queryable, id: string, membershipId: string): Promise<BackgroundJob | undefined> {
    const { rows } = await db.query(
      `update platform.background_jobs
          set cancel_requested = cancel_requested or finished_at is null,
              status = case when status = 'queued' then 'cancelled' else status end,
              finished_at = case when status = 'queued' then now() else finished_at end
        where id = $1 and requested_by = $2
        returning ${backgroundJobTable.select}`, [id, membershipId]);
    return rows[0] as BackgroundJob | undefined;
  },

  /** A member's jobs, newest first: those still to finish, and those finished since a moment (the header's list). */
  async listForMember(db: Queryable, membershipId: string, finishedSince: string, limit: number): Promise<BackgroundJob[]> {
    const { rows } = await db.query(
      `select ${backgroundJobTable.select} from platform.background_jobs
        where requested_by = $1 and (finished_at is null or finished_at >= $2)
        order by queued_at desc, id desc limit $3`, [membershipId, finishedSince, limit]);
    return rows as BackgroundJob[];
  },

  /** Whether a job of these kinds is still to finish for a record its subject names (a connection's probe, say). */
  async activeFor(db: Queryable, kinds: readonly string[], key: string, value: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `select 1 from platform.background_jobs
        where kind = any($1) and subject ->> $2 = $3 and status in ('queued', 'running') limit 1`, [kinds, key, value]);
    return (rowCount ?? 0) > 0;
  },

  /** The latest job of a kind for each record its subject names, newest first (a Warehouse's sources still to keep). */
  async latestOfKind(db: Queryable, kind: string, key: string, limit: number): Promise<BackgroundJob[]> {
    const { rows } = await db.query(
      `select distinct on (subject ->> $2) ${backgroundJobTable.select} from platform.background_jobs
        where kind = $1 and subject ? $2 order by subject ->> $2, queued_at desc, id desc limit $3`, [kind, key, limit]);
    return rows as BackgroundJob[];
  },

  /** Whether the session a job was asked in is still live: not revoked, not past its expiry (iam.session_live). */
  /**
   * Developer Mode's bounds on jobs still to finish (ENG-725), for a job about to be queued in a developer session: the
   * organisation's limits and the counts for the session's credential (or grant) and its person, through
   * iam.developer_job_admission, which holds a lock on the person until the transaction ends. Undefined for any other
   * session, or when no bound is set.
   */
  async developerAdmission(db: Queryable, sessionId: string)
    : Promise<{ credentialLimit: number | null; personLimit: number | null; credentialOpen: number; personOpen: number } | undefined> {
    const { rows } = await db.query(
      `select credential_limit as "credentialLimit", person_limit as "personLimit", credential_open as "credentialOpen", person_open as "personOpen"
         from iam.developer_job_admission($1)`, [sessionId]);
    return rows[0] as { credentialLimit: number | null; personLimit: number | null; credentialOpen: number; personOpen: number } | undefined;
  },

  /** Whether a job was asked for in a developer session (a credential's or a signed-in tool's) in the caller's organisation. */
  async askedFromCode(db: Queryable, sessionId: string): Promise<boolean> {
    const { rows } = await db.query('select exists (select 1 from iam.developer_session_controls($1)) as yes', [sessionId]);
    return (rows[0] as { yes: boolean }).yes;
  },

  /** Records the work session a job from code runs in (ENG-732), by the worker that holds it. */
  async setWorkSession(db: Queryable, id: string, worker: string, workSessionId: string): Promise<void> {
    await db.query(
      `update platform.background_jobs set work_session_id = $3 where id = $1 and claimed_by = $2 and work_session_id is distinct from $3`,
      [id, worker, workSessionId]);
  },

  /**
   * A person's plan bound on work running at once (ENG-744, D-46) and how much of theirs is still to finish, in the
   * caller's organisation, holding a lock on the person until the transaction ends so two requests count one after the
   * other. Undefined where the organisation's entitlement sets no bound (a contract, or no plan).
   */
  async personAdmission(db: Queryable, membershipId: string): Promise<{ limit: number; open: number } | undefined> {
    const bound = await db.query('select concurrency_per_person as "limit" from billing.entitlements where effective_to is null and concurrency_per_person is not null limit 1');
    const limit = (bound.rows[0] as { limit: number } | undefined)?.limit;
    if (limit === undefined) return undefined;
    await db.query(`select pg_advisory_xact_lock(hashtextextended('person_jobs:' || $1::text, 0))`, [membershipId]);
    const { rows } = await db.query(
      // ENG-799: a job asked for later (not before a time still to come) is no one's running work yet.
      `select count(*)::int as open from platform.background_jobs where requested_by = $1 and status in ('queued', 'running')
         and (not_before is null or not_before <= now())`, [membershipId]);
    return { limit, open: (rows[0] as { open: number }).open };
  },

  /** ENG-799: whether a job of this kind, for this subject key, waits to be claimed in the organisation (RLS scopes it). */
  async queuedWith(db: Queryable, kind: string, service: string, key: string, value: string): Promise<boolean> {
    const { rows } = await db.query(
      `select 1 from platform.background_jobs where kind = $1 and service = $2 and status = 'queued' and subject->>$3 = $4 limit 1`, [kind, service, key, value]);
    return rows.length > 0;
  },

  async sessionLive(db: Queryable, sessionId: string): Promise<boolean> {
    const { rows } = await db.query('select iam.session_live($1) as live', [sessionId]);
    return (rows[0] as { live: boolean }).live;
  },
};
