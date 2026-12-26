// Password login (spec 55.2, 55.3, 60.1), per organisation, or by address alone (ENG-761).
//
// Every failure answers the same, so a caller cannot tell an unknown organisation, an
// unknown address, a wrong password, a locked account or a missing membership apart;
// where no stored hash is checked, a decoy hash is, so timing does not tell either. The
// one exception is an organisation that requires SSO, which is no secret.
//
// A wrong password counts towards lockout (10 by default, then 15 minutes locked); a
// locked account's password is not checked at all, so lockout is not an oracle. A correct
// password clears the counter and, when the hashing parameters changed, rehashes.
//
// ENG-761: as on Microsoft's sign-in, a person may sign in with their address and password alone, without naming their
// organisation. A person is one in the cell, with one password, a member of one or more organisations. With the password
// right: one organisation (that lets people sign in by password) is signed in to; several are named in the refusal
// auth.choose_organisation, for the person to choose and send again; none that allows a password, but one that signs in
// through its identity provider, is said (auth.sso_required, naming it), as it is no secret once the password is right.
// Before the password is right nothing differs from any other failure. A failure is recorded in each organisation the
// person belongs to, as it is an attempt on their member.

import type { SessionView } from '../../contracts/auth/session.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { membershipRepo, mfaFactorRepo, organisationRepo, userRepo } from '../../repos/iam/index.repo.ts';
import type { LoginOrganisation } from '../../repos/iam/organisation.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import type { AuthDeps } from './deps.service.ts';
import { mfaStateOf } from './sessions.service.ts';

export interface LoginInput {
  /** ENG-761: optional; without it, the address and password alone. */
  organisationSlug?: string | undefined;
  email: string;
  password: string;
  client?: { address?: string | undefined; userAgent?: string | undefined } | undefined;
}

const failed = (): AppError => new AppError('unauthenticated', 'the email address or password is not right', { code: 'auth.login_failed' });

interface Hashes { ipHash: Buffer | undefined; userAgentHash: Buffer | undefined }
type Pool = ReturnType<AuthDeps['databases']['pool']>;
type Issued = SessionView & { sessionToken: string };
type Account = NonNullable<Awaited<ReturnType<typeof userRepo.findForLogin>>>;

export async function login(deps: AuthDeps, input: LoginInput, correlationId: string): Promise<Issued> {
  const { security } = deps.config;
  const control = deps.databases.pool('control');
  const ipHash = deps.guard.addressHash(input.client?.address);
  const userAgentHash = deps.guard.userAgentHash(input.client?.userAgent);
  const window = security.rateLimits.windowSeconds;
  if (ipHash) await deps.guard.limit('login_address', ipHash, security.rateLimits.loginAttemptsPerAddress, window);
  await deps.guard.limit('login_email', deps.guard.emailHash(input.email), security.rateLimits.loginAttemptsPerEmail, window);
  if (input.organisationSlug === undefined) return loginByAddress(deps, input, correlationId, { ipHash, userAgentHash });

  const [organisation, user] = await inTransaction(control, {}, async (db) => [
    await organisationRepo.findForLogin(db, input.organisationSlug!),
    await userRepo.findForLogin(db, input.email),
  ] as const);

  const fail = async (reason: string, userId: string | null = null): Promise<never> => {
    if (organisation?.status === 'active') {
      await inTransaction(control, { organisationId: organisation.id }, (db) =>
        recordAuthEvent(db, { organisationId: organisation.id, correlationId, event: 'login_failed', userId, ipHash, detail: { reason } }));
    }
    throw failed();
  };

  if (!organisation || organisation.status !== 'active') {
    await deps.hasher.verify(input.password, deps.decoyHash);
    return fail('organisation');
  }
  if (organisation.ssoRequired) {
    throw new AppError('forbidden', 'this organisation signs in through its identity provider', { code: 'auth.sso_required' });
  }
  if (!user || user.status !== 'active' || user.ssoOnly || user.passwordHash === null) {
    await deps.hasher.verify(input.password, deps.decoyHash);
    return fail('account', user?.id ?? null);
  }
  if (user.lockedUntil !== null && Date.parse(user.lockedUntil) > Date.now()) return fail('locked', user.id);

  if (!await deps.hasher.verify(input.password, user.passwordHash)) {
    await inTransaction(control, { organisationId: organisation.id, userId: user.id }, async (db) => {
      const result = await userRepo.recordFailedLogin(db, user.id, security.lockoutThreshold, security.lockoutMinutes);
      await recordAuthEvent(db, { organisationId: organisation.id, correlationId, event: 'login_failed', userId: user.id, ipHash, detail: { reason: 'password' } });
      if (result.locked) {
        await recordAuthEvent(db, { organisationId: organisation.id, correlationId, event: 'lockout', userId: user.id, ipHash, detail: {} });
      }
    });
    throw failed();
  }

  const issued = await issueFor(deps, control, organisation, user, input.password, correlationId, { ipHash, userAgentHash });
  if (!issued) return fail('membership', user.id);
  return issued;
}

/** A session in the organisation for the person whose password was right; undefined where they hold no active membership there. */
async function issueFor(deps: AuthDeps, control: Pool, organisation: LoginOrganisation, user: Account, password: string, correlationId: string,
  { ipHash, userAgentHash }: Hashes): Promise<Issued | undefined> {
  const rehashed = user.passwordHash !== null && deps.hasher.needsRehash(user.passwordHash) ? await deps.hasher.hash(password) : undefined;
  const issued = await inTransaction(control, { organisationId: organisation.id, userId: user.id }, async (db) => {
    const membership = await membershipRepo.findByUserId(db, { userId: user.id, organisationId: organisation.id });
    if (!membership || membership.status !== 'active') return undefined;
    const mfa = mfaStateOf(null, await mfaFactorRepo.countConfirmed(db, user.id), organisation.mfaRequired);
    await userRepo.recordLogin(db, user.id, rehashed);
    const session = await deps.sessions.issue(db, { organisation, userId: user.id, membershipId: membership.id, mfa, ipHash, userAgentHash });
    await recordAuthEvent(db, {
      organisationId: organisation.id, correlationId, event: 'login', userId: user.id, membershipId: membership.id, ipHash,
      detail: { method: 'password', mfa },
    });
    return session;
  });
  if (!issued) return undefined;
  await issued.cache();
  return { ...issued.view, sessionToken: issued.token };
}

/** The active organisations the person is an active member of, with their names and short names. */
export async function organisationsOf(control: Pool, userId: string)
  : Promise<{ organisation: LoginOrganisation; name: string; slug: string }[]> {
  const memberships = await inTransaction(control, { userId }, (db) => membershipRepo.listForUser(db, userId), { readOnly: true });
  const out: { organisation: LoginOrganisation; name: string; slug: string }[] = [];
  for (const m of memberships.filter((x) => x.status === 'active')) {
    const organisation = await inTransaction(control, {}, (db) => organisationRepo.findForLogin(db, m.organisationSlug), { readOnly: true });
    if (organisation?.status === 'active') out.push({ organisation, name: m.organisationName, slug: m.organisationSlug });
  }
  return out;
}

/** ENG-761: the address and password alone, the organisation found from the person's memberships. */
async function loginByAddress(deps: AuthDeps, input: LoginInput, correlationId: string, hashes: Hashes): Promise<Issued> {
  const { security } = deps.config;
  const control = deps.databases.pool('control');
  const user = await inTransaction(control, {}, (db) => userRepo.findForLogin(db, input.email));
  if (!user || user.status !== 'active' || user.ssoOnly || user.passwordHash === null) {
    await deps.hasher.verify(input.password, deps.decoyHash);
    throw failed();
  }
  const theirs = await organisationsOf(control, user.id);
  const record = (event: 'login_failed' | 'lockout', detail: Record<string, string>) => Promise.all(theirs.map((o) =>
    inTransaction(control, { organisationId: o.organisation.id }, (db) =>
      recordAuthEvent(db, { organisationId: o.organisation.id, correlationId, event, userId: user.id, ipHash: hashes.ipHash, detail }))));
  if (user.lockedUntil !== null && Date.parse(user.lockedUntil) > Date.now()) {
    await record('login_failed', { reason: 'locked' });
    throw failed();
  }
  if (!await deps.hasher.verify(input.password, user.passwordHash)) {
    const result = await inTransaction(control, { userId: user.id }, (db) => userRepo.recordFailedLogin(db, user.id, security.lockoutThreshold, security.lockoutMinutes));
    await record('login_failed', { reason: 'password' });
    if (result.locked) await record('lockout', {});
    throw failed();
  }

  // The password is right: which organisation.
  const byPassword = theirs.filter((o) => !o.organisation.ssoRequired);
  if (byPassword.length === 0) {
    const sso = theirs[0];
    if (sso === undefined) {
      await deps.hasher.verify(input.password, deps.decoyHash);
      throw failed();
    }
    throw new AppError('forbidden', 'your organisation signs in through its identity provider', {
      code: 'auth.sso_required', details: { organisationSlug: sso.slug },
    });
  }
  if (byPassword.length > 1) {
    throw new AppError('conflict', 'you belong to more than one organisation: choose the one to sign in to', {
      // Details carry plain values: the organisations as JSON, [{ slug, name }], which the sign-in page reads.
      code: 'auth.choose_organisation', details: { organisations: JSON.stringify(byPassword.map((o) => ({ slug: o.slug, name: o.name }))) },
    });
  }
  const only = byPassword[0]!;
  const issued = await issueFor(deps, control, only.organisation, user, input.password, correlationId, hashes);
  if (!issued) throw failed();
  return issued;
}
