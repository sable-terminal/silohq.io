// Background work asked for from code (ENG-732, D-34; contracts/auth/developerJob.contract.ts): the work session a job
// runs in, so that it outlives the 15-minute access token it was asked with, and whether it may go on.
//
// A work session is the asking session's credential or grant and scopes, in a new session whose token is never given
// out. It lasts the organisation's longest job time (DeveloperRules.lifetime.maxJobMinutes), never past the credential's
// or grant's own expiry, and is revoked with them (sessionRepo.revokeForDeveloperCredential, revokeForOauthGrants) and with
// the person's sessions. Whether the work may go on is decided as an access token's request is (resolveBearer): the
// credential or grant still live, its person active, the organisation's controls met, and developer.use still held.

import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { Session } from '../../models/iam/session.model.ts';
import { developerCredentialRepo, oauthGrantRepo, organisationRepo, sessionRepo } from '../../repos/iam/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import type { AuthDeps } from './deps.service.ts';
import { holds } from './developerCredentials.service.ts';
import { kindOfGrant, requireCredentialCurrent, requireGrantCurrent, requireKind, rulesIn, type DeveloperRules } from './developerPolicy.service.ts';

const accessEnded = () => new AppError('forbidden',
  'the credential or sign-in this work was asked through can no longer be used, so it was not started', { code: 'jobs.developer_access_ended' });

type Work = Pick<Session, 'organisationId' | 'activeMembershipId' | 'developerCredentialId' | 'oauthGrantId'>;

/**
 * The credential's or grant's own expiry, if it may still be used: live, its person active, and the organisation's
 * controls met. Undefined if not.
 */
async function usableUntil(db: Queryable, work: Work, rules: DeveloperRules, at = Date.now()): Promise<number | undefined> {
  const organisation = await organisationRepo.findById(db, work.organisationId!);
  if (organisation?.status !== 'active' || !await developerCredentialRepo.ownerActive(db, work.activeMembershipId!)) return undefined;
  try {
    if (work.developerCredentialId !== null) {
      const credential = await developerCredentialRepo.findById(db, work.developerCredentialId);
      if (credential === undefined || credential.revokedAt !== null || Date.parse(credential.expiresAt) <= at) return undefined;
      requireKind(rules, 'credential');
      requireCredentialCurrent(rules, credential, at);
      return Date.parse(credential.expiresAt);
    }
    if (work.oauthGrantId === null || !await oauthGrantRepo.live(db, work.oauthGrantId)) return undefined;
    const grant = await oauthGrantRepo.findById(db, work.oauthGrantId);
    if (grant === undefined) return undefined;
    requireKind(rules, kindOfGrant(grant));
    requireGrantCurrent(rules, grant, at);
    return Date.parse(grant.expiresAt);
  } catch (error) {
    // A control holding it back (a kind turned off, a lifetime passed, a rotation overdue): the work stops, as a request would.
    if (isAppError(error)) return undefined;
    throw error;
  }
}

/** The person still holds developer.use, decided by the policy service in the work session itself. */
const stillDeveloper = (deps: AuthDeps, ctx: HandlerContext, session: Session) => holds(deps, {
  ...ctx, request: { organisationId: session.organisationId!, membershipId: session.activeMembershipId!, userId: session.userId!, sessionId: session.id },
}, 'developer.use');

export async function openJobSession(deps: AuthDeps, ctx: HandlerContext, input: { jobId: string; askingSessionId: string })
  : Promise<{ sessionId: string; expiresAt: string }> {
  const organisationId = ctx.request.organisationId!;
  const membershipId = ctx.request.membershipId;
  if (membershipId === undefined) throw new AppError('forbidden', 'work from code is asked for by a member', { code: 'jobs.member_required' });
  const control = deps.databases.pool('control');
  const opened = await inTransaction(control, { organisationId }, async (db) => {
    // Claimed again: the same work session, so its time limit runs from when the job first started.
    const existing = await sessionRepo.findForJob(db, organisationId, input.jobId);
    if (existing !== undefined) {
      if (existing.activeMembershipId !== membershipId) throw accessEnded();
      return { session: existing, issued: undefined };
    }
    const asking = await sessionRepo.findById(db, input.askingSessionId);
    if (asking === undefined || asking.organisationId !== organisationId || asking.authMethod !== 'developer' || asking.activeMembershipId !== membershipId) {
      throw new AppError('forbidden', 'this work was not asked for from code', { code: 'jobs.not_developer_work' });
    }
    const rules = await rulesIn(db, organisationId);
    const until = await usableUntil(db, asking, rules);
    if (until === undefined) throw accessEnded();
    const expiresAt = new Date(Math.min(Date.now() + rules.lifetime.maxJobMinutes * 60_000, until)).toISOString();
    const issued = await deps.sessions.issueDeveloper(db, {
      organisationId, userId: asking.userId!, membershipId, credentialId: asking.developerCredentialId ?? undefined, grantId: asking.oauthGrantId ?? undefined,
      scopes: asking.scopes ?? [], expiresAt, ipHash: undefined, userAgentHash: undefined, backgroundJobId: input.jobId,
    });
    await recordAuthEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'session_issued', membershipId,
      detail: {
        kind: 'developer_job', job_id: input.jobId,
        ...(asking.developerCredentialId !== null ? { credential_id: asking.developerCredentialId } : { grant_id: asking.oauthGrantId! }),
      },
    });
    return { session: (await sessionRepo.findById(db, issued.sessionId))!, issued };
  });
  await opened.issued?.cache();
  return { sessionId: opened.session.id, expiresAt: opened.session.expiresAt };
}

export async function checkJobSession(deps: AuthDeps, ctx: HandlerContext, input: { sessionId: string })
  : Promise<{ live: boolean; reason: 'access_ended' | 'time_limit' | null }> {
  const organisationId = ctx.request.organisationId!;
  const state = await inTransaction(deps.databases.pool('control'), { organisationId }, async (db) => {
    const session = await sessionRepo.findById(db, input.sessionId);
    if (session === undefined || session.organisationId !== organisationId || session.backgroundJobId === null || session.revokedAt !== null) {
      return { reason: 'access_ended' as const };
    }
    if (await usableUntil(db, session, await rulesIn(db, organisationId)) === undefined) return { reason: 'access_ended' as const };
    // Still usable, so its end was the time limit.
    if (Date.parse(session.expiresAt) <= Date.now()) return { reason: 'time_limit' as const };
    return { session };
  }, { readOnly: true });
  if (!('session' in state)) return { live: false, reason: state.reason };
  if (!await stillDeveloper(deps, ctx, state.session)) return { live: false, reason: 'access_ended' };
  return { live: true, reason: null };
}
