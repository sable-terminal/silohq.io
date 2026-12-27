// Background work (docs/siloBackgroundWork.doc.md; Tommy, 4 Dec 2026: "everything that takes time on a background job so
// long waiting times dont hold up a users day"). What takes time is recorded as a job and its request returns at once;
// the service that owns the kind runs it from here, as the person who asked.
//
// - A route enqueues in its own transaction (enqueueJob), beside the record the job fills (a turn, a build, a run), so
//   the record and its job exist together or not at all.
// - Each owning service runs a worker (jobWorker) that claims its queued jobs across organisations (identifiers only),
//   loads each under its organisation's context, and runs its handler with the asker's context as a request carries it:
//   a person's organisation, membership, user and session, or a service principal's (an AI FDE's Integration principal,
//   with no session, and nobody to tell). Every permission a handler checks is checked again now.
// - While it works the worker reports in. A job whose worker stops reporting is claimed again once; lost a second time
//   it is interrupted and the asker is told to ask again. Charges are keyed on the job, so a retry is charged once.
// - It stops if the session it was asked in ends (revoked or expired), or when the asker cancels: a handler stops at its
//   next safe point (its signal), and a handler that finishes anyway has finished.
// - Asked for from code (ENG-732, D-34), it runs in a work session auth opens for it (openJobSession), not in the 15-minute
//   access session it was asked in, so it outlives that token. It stops when its credential or sign-in can no longer be
//   used (revoked, ended, held back by the organisation's controls, its person suspended or no longer a Developer), or at
//   the organisation's longest job time, asked of auth as it reports in (checkJobSession). Each permission its work needs
//   is checked on the person's authority as it is then, and each charge counts against the budgets as it is made.
// - Its end is recorded once, by the worker that holds it, and the asker is told (job_finished), unless the handler says
//   not to.
// - A person's jobs count against their organisation's plan bound on work running at once (ENG-744); over it, the request
//   is refused and nothing is queued.
// - Developer Mode (ENG-725): a job asked for through a credential or a signed-in tool counts against its organisation's
//   bound on jobs still to finish, per credential or sign-in and per person; over it, the request is refused and nothing is
//   queued.

import { checkJobSession, openJobSession } from '../../contracts/auth/developerJob.contract.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import type { ServiceName } from '../../config/service.config.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases, type Queryable, type RequestContext } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { Worker } from '../../infra/service.infra.ts';
import type { BackgroundJob } from '../../models/platform/backgroundJob.model.ts';
import { membershipRepo } from '../../repos/iam/index.repo.ts';
import { backgroundJobRepo } from '../../repos/platform/backgroundJob.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

/** What a job names: references only (an id, a sequence), never a record's value. */
export type JobReferences = Record<string, string | number | boolean | null>;

/** A job as its asker sees it: references and states, never a value. */
export function jobView(j: BackgroundJob) {
  return {
    id: j.id, kind: j.kind, status: j.status, stage: j.stage, subject: j.subject as JobReferences,
    result: j.result as JobReferences | null, failureCode: j.failureCode, failureMessage: j.failureMessage,
    cancelRequested: j.cancelRequested, queuedAt: j.queuedAt, startedAt: j.startedAt, finishedAt: j.finishedAt,
  };
}
export type JobView = ReturnType<typeof jobView>;

/** A member who asks, from the request: their own jobs are theirs to list, read and cancel. */
function askerOf(request: RequestContext): { organisationId: string; membershipId: string; sessionId: string | null } {
  if (request.organisationId === undefined || request.membershipId === undefined) {
    throw new AppError('forbidden', 'background work is asked for by a member of an organisation', { code: 'jobs.member_required' });
  }
  return { organisationId: request.organisationId, membershipId: request.membershipId, sessionId: request.sessionId ?? null };
}

/**
 * Records a job in the caller's transaction, beside the record it fills. The subject names that record, by reference
 * only (a turn's id, a build's id); the handler reads what it needs from it.
 */
export async function enqueueJob(db: Queryable, request: RequestContext, job: { kind: string; service: ServiceName; subject: JobReferences; notBefore?: Date | undefined })
  : Promise<BackgroundJob> {
  // ENG-799: `notBefore`: claimed no sooner than then (work asked for later, as a retry after an outage).
  const base = { id: uuidv7(), kind: job.kind, service: job.service, subject: job.subject as never, ...(job.notBefore === undefined ? {} : { notBefore: job.notBefore.toISOString() }) };
  // A service principal (an AI FDE's Integration principal) asks as itself: no person, no session, nobody told.
  if (request.organisationId !== undefined && request.servicePrincipalId !== undefined && request.membershipId === undefined) {
    return backgroundJobRepo.insert(db, { ...base, organisationId: request.organisationId, servicePrincipalId: request.servicePrincipalId });
  }
  // The service itself, in an organisation (connector maintenance's weekly tests): it has checked what it may do, as it
  // does for its own work; the job runs in the organisation as the service, and nobody is told.
  if (request.organisationId !== undefined && request.membershipId === undefined && request.servicePrincipalId === undefined) {
    return backgroundJobRepo.insert(db, { ...base, organisationId: request.organisationId });
  }
  const asker = askerOf(request);
  // The person behind the membership, as the gateway names them; read from the membership where a caller did not.
  const userId = request.userId ?? (await membershipRepo.findById(db, asker.membershipId))?.userId;
  if (userId === undefined) throw new AppError('forbidden', 'background work is asked for by a member of an organisation', { code: 'jobs.member_required' });
  if (asker.sessionId !== null) await admitDeveloperJob(db, asker.sessionId);
  await admitPersonJob(db, asker.membershipId);
  return backgroundJobRepo.insert(db, {
    ...base, organisationId: asker.organisationId, requestedBy: asker.membershipId, userId, sessionId: asker.sessionId,
  });
}

/** Refused when the person already has as much running as their organisation's plan allows one person at once (ENG-744). */
async function admitPersonJob(db: Queryable, membershipId: string): Promise<void> {
  const admission = await backgroundJobRepo.personAdmission(db, membershipId);
  if (admission === undefined || admission.open < admission.limit) return;
  throw new AppError('rate_limited', `you have ${admission.open} things Silo is still working on, the most your plan runs for one person at once: `
    + 'wait for one to finish, or an admin can move to a plan that runs more', {
    code: 'jobs.plan_concurrency_limit', retryAfterSeconds: 5, details: { limit: admission.limit },
  });
}

/** Refused when a developer session's credential (or sign-in), or its person, already has as many jobs to finish as allowed. */
async function admitDeveloperJob(db: Queryable, sessionId: string): Promise<void> {
  const admission = await backgroundJobRepo.developerAdmission(db, sessionId);
  if (admission === undefined) return;
  const over = admission.credentialLimit !== null && admission.credentialOpen >= admission.credentialLimit
    ? { bound: 'credential', limit: admission.credentialLimit, who: 'this credential has' }
    : admission.personLimit !== null && admission.personOpen >= admission.personLimit
      ? { bound: 'person', limit: admission.personLimit, who: 'you have' } : undefined;
  if (over === undefined) return;
  throw new AppError('rate_limited', `${over.who} ${over.limit} background jobs still to finish, the most your organisation allows from code at once; wait for one to finish`, {
    code: 'developer.job_concurrency_limit', retryAfterSeconds: 5, details: { limit: over.limit, bound: over.bound },
  });
}

// ----------------------------------------------------------------------------- the asker's own jobs

type Reader = { databases: Databases };
type Ctx = { request: RequestContext };

/** Finished jobs stay in the asker's list for a day after they finish. */
const FINISHED_SHOWN_MS = 24 * 3_600_000;

/** The asker's jobs: those still to finish, and those finished in the last day, newest first. */
export async function listMyJobs(deps: Reader, ctx: Ctx, limit = 50): Promise<JobView[]> {
  const asker = askerOf(ctx.request);
  const since = new Date(Date.now() - FINISHED_SHOWN_MS).toISOString();
  const jobs = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => backgroundJobRepo.listForMember(db, asker.membershipId, since, limit), { readOnly: true });
  return jobs.map(jobView);
}

/** One of the asker's jobs. Another member's is not found, as if it were not there. */
export async function readMyJob(deps: Reader, ctx: Ctx, jobId: string): Promise<JobView> {
  const asker = askerOf(ctx.request);
  const job = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => backgroundJobRepo.findById(db, jobId), { readOnly: true });
  if (job === undefined || job.requestedBy !== asker.membershipId) throw new AppError('not_found', 'no such job of yours', { code: 'jobs.not_found' });
  return jobView(job);
}

/** Cancels one of the asker's jobs: at once if it has not started, at its next safe point if it has. */
export async function cancelMyJob(deps: Reader, ctx: Ctx, jobId: string): Promise<JobView> {
  const asker = askerOf(ctx.request);
  const job = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => backgroundJobRepo.requestCancel(db, jobId, asker.membershipId));
  if (job === undefined) throw new AppError('not_found', 'no such job of yours', { code: 'jobs.not_found' });
  return jobView(job);
}

// ----------------------------------------------------------------------------- running them

/** One job being run, as its handler sees it. */
export interface JobRun {
  readonly job: BackgroundJob;
  /** The asker's context, as their request carried it; the job's id is its correlation and retry key. */
  readonly ctx: { request: RequestContext; correlationId: string; idempotencyKey: string };
  /** Says how far it has got, as the page shows it (planning, reading...). */
  stage(stage: string): Promise<void>;
  /** Aborts when the asker cancels, the session ends, or the job is no longer this worker's: stop at the next safe point. */
  readonly signal: AbortSignal;
}

export type JobEnd = 'failed' | 'interrupted' | 'cancelled';

export interface JobHandler {
  readonly kind: string;
  /** Does the work; returns references to what it made, kept as the job's result. */
  run(run: JobRun): Promise<JobReferences>;
  /** After it failed, was interrupted or was cancelled: the record it fills says so (a turn that will not be answered). */
  ended?(job: BackgroundJob, end: JobEnd, ctx: { request: RequestContext; correlationId: string }): Promise<void>;
  /**
   * Whether its end tells the asker (default yes), or, for one job, as its subject says (a run started by hand); asked once
   * its end is recorded, so it may look at what else is still to finish (D428: several systems, told once, when the last of
   * their work ends).
   */
  readonly notify?: boolean | ((job: BackgroundJob) => boolean | Promise<boolean>);
}

export interface JobWorkerOptions {
  service: ServiceName;
  handlers: readonly JobHandler[];
  /** Jobs run at once by this worker; default 4. */
  concurrency?: number;
  /** How often it looks for work when not woken; default one second. */
  pollMs?: number;
  /** How often a running job reports in; default five seconds. */
  heartbeatMs?: number;
  /** A running job not heard from for this long is lost; default 45 seconds. */
  lostAfterMs?: number;
  /** On stopping, how long jobs in flight have to finish; default 20 seconds. */
  drainMs?: number;
}

export type JobWorker = Worker & {
  /** Look for work now, without waiting for the next poll: called after a route here enqueues. */
  wake(): void;
};

/** Why a running job was stopped by its worker. */
type Stopped = 'cancelled' | 'session_ended' | 'lost' | 'access_ended' | 'time_limit';

/** What the asker is told when work stops because of its session, or its credential or sign-in (ENG-732). */
const SESSION_FAILURES: Record<'session_ended' | 'access_ended' | 'time_limit', { failureCode: string; failureMessage: string }> = {
  session_ended: { failureCode: 'jobs.session_ended', failureMessage: 'The session it was asked in has ended, so it stopped.' },
  access_ended: {
    failureCode: 'jobs.developer_access_ended',
    failureMessage: 'The credential or sign-in it was asked through was revoked or has ended, or you no longer have Developer Mode, so it stopped.',
  },
  time_limit: {
    failureCode: 'jobs.time_limit',
    failureMessage: 'It ran for as long as your organisation lets work from code run, so it stopped. An admin sets this in Settings, Developer Mode.',
  },
};

/** What a failure says to the asker: Silo's own words for what they can act on, a plain sentence otherwise. */
function failureOf(error: unknown): { failureCode: string; failureMessage: string } {
  if (error instanceof AppError) {
    const plain = ['validation', 'forbidden', 'not_found', 'conflict', 'bounds', 'capacity', 'source_unreachable', 'rate_limited', 'unavailable', 'timeout']
      .includes(error.category);
    const code = /^[a-z][a-z0-9_.]{2,80}$/.test(error.code) ? error.code : `jobs.${error.category}`;
    return { failureCode: code, failureMessage: plain ? error.message.slice(0, 500) : 'Something went wrong while Silo worked on it.' };
  }
  return { failureCode: 'jobs.failed', failureMessage: 'Something went wrong while Silo worked on it.' };
}

export function jobWorker(deps: { databases: Databases; services: ServiceClient; logger: Logger }, options: JobWorkerOptions): JobWorker {
  const { service } = options;
  const concurrency = options.concurrency ?? 4;
  const pollMs = options.pollMs ?? 1_000;
  const heartbeatMs = options.heartbeatMs ?? 5_000;
  const lostAfterMs = options.lostAfterMs ?? 45_000;
  const drainMs = options.drainMs ?? 20_000;
  const handlers = new Map(options.handlers.map((h) => [h.kind, h]));
  const pool = deps.databases.pool('control');
  const workerId = `${service}:${uuidv7()}`;
  const inflight = new Map<string, Promise<void>>();
  let woken: (() => void) | undefined;

  /** The asker's context; a job from code runs in its work session (sessionId), not the session it was asked in. */
  const asker = (job: BackgroundJob, sessionId = job.workSessionId ?? job.sessionId): RequestContext => (job.servicePrincipalId !== null
    ? { organisationId: job.organisationId, servicePrincipalId: job.servicePrincipalId }
    : job.requestedBy === null ? { organisationId: job.organisationId }
      : { organisationId: job.organisationId, membershipId: job.requestedBy, userId: job.userId!, ...(sessionId === null ? {} : { sessionId }) });
  const own = (organisationId: string) => ({ organisationId });

  /** Tells the asker their job ended, unless its handler says not to; a notification that cannot be raised is logged, never fatal. */
  const tell = async (job: BackgroundJob, handler: JobHandler | undefined) => {
    if (job.requestedBy === null) return;
    let notify: boolean;
    try {
      notify = typeof handler?.notify === 'function' ? await handler.notify(job) : handler?.notify !== false;
    } catch (error) {
      deps.logger.failure('whether to tell the asker could not be worked out; they are told', error, { event: 'jobs.notify_unknown' });
      notify = true;
    }
    if (!notify) return;
    await deps.services.call(raiseNotification, { body: { recipientMembershipId: job.requestedBy, kind: 'job_finished', source: { backgroundJobId: job.id } } },
      { request: own(job.organisationId), correlationId: job.id })
      .catch((error: unknown) => deps.logger.failure('the asker could not be told a job ended', error, { event: 'jobs.notify_failed' }));
  };

  /** The handler's own ending (the record it fills says so), after the job's end is recorded; logged, never fatal. */
  const ended = async (job: BackgroundJob, handler: JobHandler | undefined, end: JobEnd, sessionId = job.workSessionId ?? job.sessionId) => {
    await handler?.ended?.(job, end, { request: asker(job, sessionId), correlationId: job.id })
      .catch((error: unknown) => deps.logger.failure('a job\'s record could not be closed', error, { event: 'jobs.end_failed' }));
  };

  async function runOne(organisationId: string, jobId: string): Promise<void> {
    const job = await inTransaction(pool, own(organisationId), (db) => backgroundJobRepo.findById(db, jobId), { readOnly: true });
    if (job === undefined) return;
    const handler = handlers.get(job.kind);
    const finish = (ending: Parameters<typeof backgroundJobRepo.finish>[3]) =>
      inTransaction(pool, own(organisationId), (db) => backgroundJobRepo.finish(db, job.id, workerId, ending));
    if (handler === undefined) {
      if (await finish({ status: 'failed', failureCode: 'jobs.no_handler', failureMessage: 'Silo cannot do this kind of work here.' })) await tell(job, handler);
      return;
    }
    const failed = async (why: keyof typeof SESSION_FAILURES) => {
      if (await finish({ status: 'failed', ...SESSION_FAILURES[why] })) {
        await ended(job, handler, 'failed', sessionId);
        await tell(job, handler);
      }
    };
    // Asked for from code: run in a work session of its own, which outlives the access token (ENG-732).
    let sessionId = job.sessionId;
    const fromCode = job.sessionId !== null
      && await inTransaction(pool, own(organisationId), (db) => backgroundJobRepo.askedFromCode(db, job.sessionId!), { readOnly: true });
    const work = { request: { organisationId, membershipId: job.requestedBy!, userId: job.userId! }, correlationId: job.id };
    /** Whether work from code may go on, asked of auth: undefined if it may, or why not. */
    const workStopped = async (): Promise<'access_ended' | 'time_limit' | undefined> => {
      const state = await deps.services.call(checkJobSession, { body: { sessionId: sessionId! } }, work);
      return state.live ? undefined : state.reason ?? 'access_ended';
    };
    if (fromCode) {
      try {
        sessionId = (await deps.services.call(openJobSession, { body: { jobId: job.id, askingSessionId: job.sessionId! } }, work)).sessionId;
      } catch (error) {
        if (isAppError(error) && (error.code === 'jobs.developer_access_ended' || error.code === 'jobs.not_developer_work')) {
          await failed('access_ended');
          return;
        }
        throw error;
      }
      await inTransaction(pool, own(organisationId), (db) => backgroundJobRepo.setWorkSession(db, job.id, workerId, sessionId!));
      const why = await workStopped();
      if (why !== undefined) {
        await failed(why);
        return;
      }
    } else if (job.sessionId !== null && !await inTransaction(pool, own(organisationId), (db) => backgroundJobRepo.sessionLive(db, job.sessionId!), { readOnly: true })) {
      await failed('session_ended');
      return;
    }
    if (job.cancelRequested) {
      if (await finish({ status: 'cancelled' })) await ended(job, handler, 'cancelled', sessionId);
      return;
    }

    // Reports in while it works; stops it when the asker cancels, the session ends or it is no longer this worker's.
    const stop = new AbortController();
    let stopped: Stopped | undefined;
    const halt = (why: Stopped) => {
      if (stopped === undefined) {
        stopped = why;
        const said: Record<Stopped, string> = {
          cancelled: 'cancelled', session_ended: 'the session ended', lost: 'no longer this worker\'s',
          access_ended: 'its credential or sign-in can no longer be used', time_limit: 'its time is up',
        };
        stop.abort(new AppError('conflict', said[why], { code: `jobs.${why}` }));
      }
    };
    let stage: string | undefined;
    const report = async () => {
      const beat = await inTransaction(pool, own(organisationId), (db) => backgroundJobRepo.heartbeat(db, job.id, workerId, stage));
      if (beat === undefined) halt('lost');
      else if (beat.cancelRequested) halt('cancelled');
      else if (fromCode) {
        const why = await workStopped();
        if (why !== undefined) halt(why);
      } else if (job.sessionId !== null && !await inTransaction(pool, own(organisationId), (db) => backgroundJobRepo.sessionLive(db, job.sessionId!), { readOnly: true })) {
        halt('session_ended');
      }
    };
    const beating = setInterval(() => {
      report().catch((error: unknown) => deps.logger.failure('a job could not report in', error, { event: 'jobs.heartbeat_failed' }));
    }, heartbeatMs);
    try {
      const result = await handler.run({
        job, signal: stop.signal,
        ctx: { request: asker(job, sessionId), correlationId: job.id, idempotencyKey: job.id },
        stage: async (next) => {
          stage = next;
          await report();
        },
      });
      clearInterval(beating);
      if (stopped === 'lost') return;
      if (await finish({ status: 'succeeded', result })) await tell(job, handler);
    } catch (error) {
      clearInterval(beating);
      if (stopped === 'lost') return;
      if (stopped === 'cancelled') {
        if (await finish({ status: 'cancelled' })) await ended(job, handler, 'cancelled', sessionId);
        return;
      }
      const failure = stopped === 'session_ended' || stopped === 'access_ended' || stopped === 'time_limit' ? SESSION_FAILURES[stopped] : failureOf(error);
      if (failure.failureCode === 'jobs.failed') deps.logger.failure('a job failed', error, { event: 'jobs.failed' });
      if (await finish({ status: 'failed', ...failure })) {
        await ended(job, handler, 'failed', sessionId);
        await tell(job, handler);
      }
    }
  }

  /** Jobs lost twice, interrupted by the claim's own function: each record says so, and each asker is told. */
  async function closeInterrupted(lostBefore: string): Promise<void> {
    const lost = await inTransaction(pool, {}, (db) => backgroundJobRepo.interruptLost(db, service, lostBefore, 20));
    for (const l of lost) {
      const job = await inTransaction(pool, own(l.organisationId), (db) => backgroundJobRepo.findById(db, l.id), { readOnly: true });
      if (job === undefined) continue;
      const handler = handlers.get(job.kind);
      await ended(job, handler, 'interrupted');
      await tell(job, handler);
    }
  }

  return {
    name: `${service}-jobs`,
    wake() {
      woken?.();
    },
    async run(signal) {
      while (!signal.aborted) {
        try {
          const lostBefore = new Date(Date.now() - lostAfterMs).toISOString();
          await closeInterrupted(lostBefore);
          const free = concurrency - inflight.size;
          if (free > 0) {
            const claimed = await inTransaction(pool, {}, (db) => backgroundJobRepo.claim(db, service, workerId, lostBefore, free));
            for (const c of claimed) {
              const running = runOne(c.organisationId, c.id)
                .catch((error: unknown) => deps.logger.failure('a job could not be run', error, { event: 'jobs.run_failed' }))
                .finally(() => {
                  inflight.delete(c.id);
                  woken?.();
                });
              inflight.set(c.id, running);
            }
          }
        } catch (error) {
          deps.logger.failure('the job queue could not be read', error, { event: 'jobs.poll_failed' });
        }
        // Until the next poll, a wake (a job enqueued here, a slot freed), or the stop.
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            woken = undefined;
            resolve();
          };
          const timer = setTimeout(done, pollMs);
          signal.addEventListener('abort', done, { once: true });
          woken = done;
        });
      }
      // Stopping: what is in flight has the drain time to finish; what does not is claimed again once this worker has gone quiet.
      await Promise.race([Promise.allSettled([...inflight.values()]), sleep(drainMs)]);
    },
  };
}
