// Password resets (spec 55.3).
//
// - A request answers the same whether or not the address has an account, and is rate
//   limited per address and per client.
// - The link is single use and expires after 30 minutes by default. Only its hash is
//   stored; the token goes to the delivery (the notify service, once built) and nowhere
//   else.
// - Consuming it sets the new password and revokes every session of the person in one
//   statement, then removes the sessions' hot copies.
// - A new password is at least PASSWORD_MIN_LENGTH characters and not on the breach list,
//   checked when it is set, never at login.

import { inTransaction } from '../../infra/postgres.infra.ts';
import { membershipRepo, organisationRepo, passwordResetRepo, sessionRepo, userRepo } from '../../repos/iam/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { hashToken, issueToken } from '../../utils/token.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import { organisationsOf } from './login.service.ts';
import type { AuthDeps } from './deps.service.ts';

/** Refuses a password that is too short or known to be breached. */
export async function checkNewPassword(deps: AuthDeps, password: string): Promise<void> {
  const length = [...password.normalize('NFC')].length;
  if (length < deps.config.security.passwordMinLength) {
    throw new AppError('validation', `a password has at least ${deps.config.security.passwordMinLength} characters`, {
      code: 'password.too_short', details: { minimum: deps.config.security.passwordMinLength },
    });
  }
  if (!deps.breachList.configured) {
    deps.logger.warn('no breach list is configured; a new password was not checked', { event: 'password.breach_list_missing' });
  } else if (await deps.breachList.contains(password)) {
    throw new AppError('validation', 'this password appears in known breaches; choose another', { code: 'password.breached' });
  }
}

export async function requestPasswordReset(
  deps: AuthDeps, input: { organisationSlug?: string | undefined; email: string; client?: { address?: string | undefined } | undefined }, correlationId: string,
): Promise<void> {
  const { security } = deps.config;
  const ipHash = deps.guard.addressHash(input.client?.address);
  if (ipHash) await deps.guard.limit('login_address', ipHash, security.rateLimits.loginAttemptsPerAddress, security.rateLimits.windowSeconds);
  await deps.guard.limit('reset_email', deps.guard.emailHash(input.email), security.rateLimits.resetRequestsPerEmail, 3600);

  const control = deps.databases.pool('control');
  const user = await inTransaction(control, {}, (db) => userRepo.findForLogin(db, input.email));
  if (!user || user.status !== 'active' || user.ssoOnly) return;
  // The organisations the reset is recorded in: the one named, where the person is its active member; or, by address alone
  // (ENG-761), each they belong to. None: nothing is sent, and the answer is the same.
  const theirs = (await organisationsOf(control, user.id)).filter((o) => input.organisationSlug === undefined || o.slug === input.organisationSlug);
  if (theirs.length === 0) return;

  const { token, hash } = issueToken('password_reset');
  const expiresAt = new Date(Date.now() + security.passwordResetMinutes * 60_000).toISOString();
  await inTransaction(control, { userId: user.id }, (db) =>
    passwordResetRepo.insert(db, { id: uuidv7(), userId: user.id, tokenHash: hash, requestedFromIpHash: ipHash ?? null, expiresAt }));
  for (const o of theirs) {
    await inTransaction(control, { organisationId: o.organisation.id, userId: user.id }, async (db) => {
      const membership = await membershipRepo.findByUserId(db, { userId: user.id, organisationId: o.organisation.id });
      await recordAuthEvent(db, {
        organisationId: o.organisation.id, correlationId, event: 'password_reset_requested', userId: user.id, membershipId: membership?.id ?? null,
        ipHash, detail: {},
      });
    });
  }
  await deps.resetDelivery.deliver({ organisationId: theirs[0]!.organisation.id, userId: user.id, email: input.email, token, expiresAt, correlationId });
}

export async function resetPassword(
  deps: AuthDeps, input: { organisationSlug?: string | undefined; token: string; newPassword: string }, correlationId: string,
): Promise<void> {
  await checkNewPassword(deps, input.newPassword);
  const control = deps.databases.pool('control');
  const invalid = new AppError('unauthenticated', 'this reset link is not valid; ask for a new one', { code: 'auth.reset_invalid' });
  if (input.organisationSlug !== undefined) {
    const organisation = await inTransaction(control, {}, (db) => organisationRepo.findForLogin(db, input.organisationSlug!));
    if (!organisation || organisation.status !== 'active') throw invalid;
  }

  const passwordHash = await deps.hasher.hash(input.newPassword);
  const consumed = await inTransaction(control, {}, (db) => passwordResetRepo.consume(db, hashToken(input.token), passwordHash));
  if (!consumed) throw invalid;

  const revoked = await inTransaction(control, { userId: consumed.userId }, (db) => sessionRepo.organisationsOf(db, consumed.revokedSessionIds));
  await deps.sessions.forget(revoked, consumed.userId);
  // Recorded in each organisation the person belongs to: their one password changed for all of them.
  for (const o of await organisationsOf(control, consumed.userId)) {
    await inTransaction(control, { organisationId: o.organisation.id, userId: consumed.userId }, async (db) => {
      const membership = await membershipRepo.findByUserId(db, { userId: consumed.userId, organisationId: o.organisation.id });
      await recordAuthEvent(db, {
        organisationId: o.organisation.id, correlationId, event: 'password_reset_consumed', userId: consumed.userId,
        membershipId: membership?.id ?? null, detail: { sessions_revoked: consumed.revokedSessionIds.length },
      });
    });
  }
}
