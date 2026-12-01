// An organisation's sign-in rules (the UI walkthrough, 2026-12-01): whether everyone must use a
// second factor, whether everyone must sign in through the organisation's identity provider, and
// how long a session lasts idle and at most. The columns were there (spec 55.4, 55.5, 60.2) with
// nothing to set them; org.sso.manage sets them now.
//
// Guarded so an admin cannot lock the organisation out: single sign-on is required only with a
// provider turned on and the admin signed in through it before; a second factor only once the
// admin has one of their own. The organisation's time-outs only shorten the cell's (sessions
// take the shorter), so a value above the cell's changes nothing and is refused as misleading.
// Each change is an auth event, sign_in_rules_changed, with what changed from and to.

import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import { identityProviderRepo, membershipRepo, mfaFactorRepo, organisationRepo, userIdentityRepo } from '../../repos/iam/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import type { AuthDeps } from './deps.service.ts';

export interface SignInRules {
  mfaRequired: boolean;
  ssoRequired: boolean;
  /** The organisation's own time-outs, null where the cell's apply. */
  sessionIdleMinutes: number | null;
  sessionAbsoluteMinutes: number | null;
  /** The cell's, the longest a session may last here. */
  cellIdleMinutes: number;
  cellAbsoluteMinutes: number;
  /** Identity providers turned on: single sign-on can be required only with one. */
  activeProviders: number;
  /** Whether the caller has a second factor, and has signed in through a provider turned on: what the guards ask. */
  callerHasFactor: boolean;
  callerHasProviderIdentity: boolean;
  version: number;
}

async function demand(deps: AuthDeps, ctx: HandlerContext): Promise<string> {
  const decision = await deps.services.call(authorise, { body: { permission: 'org.sso.manage' } }, { request: ctx.request, correlationId: ctx.correlationId });
  if (decision.decision !== 'allow' || ctx.request.membershipId === undefined) {
    throw new AppError('forbidden', 'only a super admin sets how people sign in', { code: 'auth.not_permitted' });
  }
  return ctx.request.membershipId;
}

const cellOf = (deps: AuthDeps) => ({ idle: deps.config.security.sessionIdleMinutes, absolute: deps.config.security.sessionAbsoluteHours * 60 });

export async function readSignInRules(deps: AuthDeps, ctx: HandlerContext): Promise<SignInRules> {
  const me = await demand(deps, ctx);
  const organisationId = ctx.request.organisationId!;
  const cell = cellOf(deps);
  const control = deps.databases.pool('control');
  const membership = await inTransaction(control, { organisationId, membershipId: me }, (db) => membershipRepo.findById(db, me), { readOnly: true });
  // A person's factors are theirs alone (row security by user), so they are counted as that person.
  return inTransaction(control, { organisationId, membershipId: me, ...(membership === undefined ? {} : { userId: membership.userId }) }, async (db) => {
    const organisation = await organisationRepo.findById(db, organisationId);
    if (!organisation) throw new AppError('not_found', 'no such organisation', { code: 'organisation.not_found' });
    const providers = (await identityProviderRepo.listPublic(db, organisationId)).filter((p) => p.active);
    const identities = membership === undefined ? [] : await userIdentityRepo.listLiveForUser(db, membership.userId);
    return {
      mfaRequired: organisation.mfaRequired, ssoRequired: organisation.ssoRequired,
      sessionIdleMinutes: organisation.sessionIdleMinutes, sessionAbsoluteMinutes: organisation.sessionAbsoluteMinutes,
      cellIdleMinutes: cell.idle, cellAbsoluteMinutes: cell.absolute, activeProviders: providers.length,
      callerHasFactor: membership === undefined ? false : await mfaFactorRepo.countConfirmed(db, membership.userId) > 0,
      callerHasProviderIdentity: identities.some((i) => providers.some((p) => p.id === i.identityProviderId)),
      version: organisation.version,
    };
  }, { readOnly: true });
}

export interface SignInRulesInput {
  mfaRequired: boolean;
  ssoRequired: boolean;
  sessionIdleMinutes: number | null;
  sessionAbsoluteMinutes: number | null;
  version: number;
}

export async function setSignInRules(deps: AuthDeps, ctx: HandlerContext, input: SignInRulesInput): Promise<SignInRules> {
  const me = await demand(deps, ctx);
  const organisationId = ctx.request.organisationId!;
  const cell = cellOf(deps);
  const refuse = (message: string, code: string) => new AppError('validation', message, { code });
  if (input.sessionIdleMinutes !== null && input.sessionIdleMinutes > cell.idle) {
    throw refuse(`sessions here already end after ${cell.idle} minutes idle at most; choose a shorter time, or leave it to Silo`, 'sign_in_rules.idle_too_long');
  }
  if (input.sessionAbsoluteMinutes !== null && input.sessionAbsoluteMinutes > cell.absolute) {
    throw refuse(`sessions here already end after ${cell.absolute / 60} hours at most; choose a shorter time, or leave it to Silo`, 'sign_in_rules.absolute_too_long');
  }
  const idle = input.sessionIdleMinutes ?? cell.idle;
  const absolute = input.sessionAbsoluteMinutes ?? cell.absolute;
  if (idle > absolute) throw refuse('a session cannot be idle for longer than it may last at all', 'sign_in_rules.idle_over_absolute');

  const before = await readSignInRules(deps, ctx);
  if (input.mfaRequired && !before.mfaRequired && !before.callerHasFactor) {
    throw refuse('set up a second factor of your own first (your account, Security), so you are not locked out', 'sign_in_rules.own_factor_first');
  }
  if (input.ssoRequired && !before.ssoRequired) {
    if (before.activeProviders === 0) throw refuse('turn on an identity provider first: people need a way to sign in', 'sign_in_rules.no_provider');
    if (!before.callerHasProviderIdentity) {
      throw refuse('sign in through your identity provider once yourself first, so you know it works before everyone must use it', 'sign_in_rules.own_sign_in_first');
    }
  }
  return inTransaction(deps.databases.pool('control'), { organisationId, membershipId: me }, async (db) => {
    const updated = await organisationRepo.updateAtVersion(db, organisationId, input.version, {
      mfaRequired: input.mfaRequired, ssoRequired: input.ssoRequired,
      sessionIdleMinutes: input.sessionIdleMinutes, sessionAbsoluteMinutes: input.sessionAbsoluteMinutes,
    });
    if (!updated) throw new AppError('conflict', 'someone changed the sign-in rules meanwhile; look again and repeat your change', { code: 'sign_in_rules.stale' });
    await recordAuthEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'sign_in_rules_changed', membershipId: me,
      // Flat, as auth events are: what each rule is now, and was (a time-out of 0 means the cell's own).
      detail: {
        mfa_required: input.mfaRequired, mfa_required_was: before.mfaRequired, sso_required: input.ssoRequired, sso_required_was: before.ssoRequired,
        idle_minutes: input.sessionIdleMinutes ?? 0, idle_minutes_was: before.sessionIdleMinutes ?? 0,
        absolute_minutes: input.sessionAbsoluteMinutes ?? 0, absolute_minutes_was: before.sessionAbsoluteMinutes ?? 0,
      },
    });
    return { ...before, mfaRequired: updated.mfaRequired, ssoRequired: updated.ssoRequired, sessionIdleMinutes: updated.sessionIdleMinutes,
      sessionAbsoluteMinutes: updated.sessionAbsoluteMinutes, version: updated.version };
  });
}
