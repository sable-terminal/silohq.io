// ENG-628: a browser run's test identities (contracts/auth/testMembers.contract.ts). Each is a user no one can sign in
// as and a membership of the organisation for the run, holding the roles under test, with a session minted for the
// cell's browser alone. The database refuses one any role that authorises (iam.reject_authorising_for_test_members),
// keeps it out of the organisation's people, and keeps a proposal it makes at its preview; this service makes them,
// says plainly when a role cannot be tested, and ends them: with the run, or (a run cut short) once past their expiry,
// the next time a run starts in the organisation.

import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { membershipRepo, organisationRepo, testMemberRepo, userRepo } from '../../repos/iam/index.repo.ts';
import { AppError, fromDatabaseError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import type { AuthDeps } from './deps.service.ts';

export interface StartInput {
  runId: string;
  startedBy: string;
  app?: { appId: string; version: number } | undefined;
  minutes: number;
  identities: readonly { label: string; roleIds: readonly string[] }[];
}

const orgOf = (ctx: HandlerContext): string => {
  const id = ctx.request.organisationId;
  if (id === undefined) throw new AppError('validation', 'test identities belong to an organisation', { code: 'auth.organisation_required' });
  return id;
};

/** Ends one identity: its roles and membership in the database, then its sessions and their hot copies. */
async function endOne(deps: AuthDeps, organisationId: string, membershipId: string): Promise<boolean> {
  const { ended, sessions } = await inTransaction(deps.databases.pool('control'), { organisationId }, async (db) => ({
    ended: await testMemberRepo.end(db, organisationId, membershipId),
    sessions: await membershipRepo.revokeSessions(db, organisationId, membershipId),
  }));
  if (sessions.length > 0) await deps.sessions.dropCopies(organisationId, sessions);
  return ended;
}

/** Identities of runs cut short, past their expiry: ended now. */
async function sweep(deps: AuthDeps, organisationId: string, correlationId: string): Promise<void> {
  const expired = await inTransaction(deps.databases.pool('control'), { organisationId }, (db) => testMemberRepo.expired(db, 50), { readOnly: true });
  let ended = 0;
  for (const member of expired) if (await endOne(deps, organisationId, member.membershipId)) ended++;
  if (ended > 0) {
    await inTransaction(deps.databases.pool('control'), { organisationId }, (db) => recordAuthEvent(db, {
      organisationId, correlationId, event: 'test_identities_ended', detail: { ended, expired: true },
    }));
  }
}

export async function startTestMembers(deps: AuthDeps, ctx: HandlerContext, input: StartInput) {
  const organisationId = orgOf(ctx);
  const control = deps.databases.pool('control');
  const labels = new Set(input.identities.map((i) => i.label));
  if (labels.size !== input.identities.length) throw new AppError('validation', 'each test identity has its own label', { code: 'auth.test_label_repeated' });
  await sweep(deps, organisationId, ctx.correlationId);

  const checked = await inTransaction(control, { organisationId }, async (db) => {
    const organisation = await organisationRepo.findById(db, organisationId);
    const starter = await membershipRepo.findById(db, input.startedBy);
    const refused = await testMemberRepo.authorisingRoles(db, [...new Set(input.identities.flatMap((i) => i.roleIds))]);
    return { organisation, starter, refused };
  }, { readOnly: true });
  if (checked.organisation === undefined || checked.organisation.status !== 'active') {
    throw new AppError('not_found', 'the organisation is not active', { code: 'auth.organisation_inactive' });
  }
  if (checked.starter === undefined || checked.starter.status !== 'active') {
    throw new AppError('validation', 'the member a run is for must be an active member', { code: 'auth.test_starter_inactive' });
  }
  if (checked.refused.length > 0) {
    throw new AppError('forbidden', `a test identity never holds a role that authorises, and ${checked.refused.join(', ')} ${checked.refused.length === 1 ? 'does' : 'do'}: `
      + 'an app is tested with the roles of the people who use it, never one that approves', { code: 'auth.test_role_authorises', details: { roles: checked.refused.join(', ') } });
  }

  const now = Date.now();
  const expiresAt = new Date(now + input.minutes * 60_000).toISOString();
  const run8 = input.runId.replace(/-/g, '').slice(0, 12);
  const made: { label: string; membershipId: string; sessionToken: string; expiresAt: string }[] = [];
  try {
    for (const identity of input.identities) {
      const userId = uuidv7();
      const membershipId = uuidv7();
      try {
        await inTransaction(control, { organisationId, userId }, async (db) => {
          await userRepo.insert(db, {
            id: userId, firstName: 'Test', lastName: identity.label.replace(/_/g, ' '),
            email: `test-${run8}-${identity.label.replace(/_/g, '-')}@${deps.config.cell.id}.silo.invalid`, passwordHash: null,
            emailVerifiedAt: new Date(now).toISOString(),
            // No password and no provider: no one can sign in as it.
            ssoOnly: true,
          });
          await membershipRepo.insert(db, { id: membershipId, userId, organisationId, status: 'active', joinedAt: new Date(now).toISOString() });
          await testMemberRepo.insert(db, {
            id: uuidv7(), organisationId, membershipId, userId, runId: input.runId, label: identity.label,
            appId: input.app?.appId ?? null, appVersion: input.app?.version ?? null, startedBy: input.startedBy, expiresAt,
          });
          if (identity.roleIds.length > 0) await testMemberRepo.grantRoles(db, organisationId, membershipId, identity.roleIds);
        });
      } catch (error) {
        const mapped = fromDatabaseError(error);
        if (mapped.category === 'forbidden') {
          throw new AppError('forbidden', 'a test identity never holds a role that authorises', { code: 'auth.test_role_authorises' });
        }
        throw mapped;
      }
      const issued = await inTransaction(control, { organisationId }, async (db) => {
        const session = await deps.sessions.issue(db, {
          // Its life is the run's, whatever the organisation's time-outs.
          organisation: { id: organisationId, mfaRequired: false, sessionIdleMinutes: input.minutes, sessionAbsoluteMinutes: input.minutes },
          userId, membershipId, mfa: 'satisfied', authMethod: 'test', ipHash: undefined, userAgentHash: undefined,
        });
        await recordAuthEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'session_issued', membershipId, detail: { kind: 'test', run_id: input.runId },
        });
        return session;
      });
      await issued.cache();
      made.push({ label: identity.label, membershipId, sessionToken: issued.token, expiresAt: issued.view.absoluteExpiresAt });
    }
    await inTransaction(control, { organisationId }, (db) => recordAuthEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'test_identities_started', membershipId: input.startedBy,
      detail: {
        run_id: input.runId, identities: made.length, minutes: input.minutes,
        labels: input.identities.map((i) => i.label).join(','), roles: input.identities.reduce((n, i) => n + i.roleIds.length, 0),
        ...(input.app === undefined ? {} : { app_id: input.app.appId, app_version: input.app.version }),
      },
    }));
  } catch (error) {
    // Those already made are ended: nothing of a run that did not start is left behind.
    await endTestMembers(deps, ctx, input.runId).catch(() => undefined);
    throw error;
  }
  return { identities: made };
}

export async function endTestMembers(deps: AuthDeps, ctx: HandlerContext, runId: string): Promise<{ ended: number }> {
  const organisationId = orgOf(ctx);
  const members = await inTransaction(deps.databases.pool('control'), { organisationId }, (db) => testMemberRepo.listForRun(db, runId), { readOnly: true });
  let ended = 0;
  for (const member of members) if (await endOne(deps, organisationId, member.membershipId)) ended++;
  if (ended > 0) {
    await inTransaction(deps.databases.pool('control'), { organisationId }, (db) => recordAuthEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'test_identities_ended', detail: { run_id: runId, ended },
    }));
  }
  return { ended };
}
