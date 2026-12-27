// Self-serve sign-up (decision 2026-11-14; D78). A plan (ENG-744) and its users, or the fixed paid
// pilot (decision 2026-11-27); Enterprise stays on contract, the sovereign build has no
// self-serve sign-up, and a plan is sold on a shared commercial cell only.
//
// Start: the founder's name, job title and address, the organisation's name, slug and time zone,
// and its plan and users (the name and title are kept only until the sign-up completes). A link with a
// one-time token goes to the address; the answer is the same whether or not the address has
// an account. Requests are limited per client address and per address, like resets.
//
// Complete: the token verifies the address. In one transaction: the organisation (on this
// cell, with the plan), the person when the cell has none with the address (verified now),
// their membership, and the founding super admin grant (a definer function, as provisioning
// makes it), the sign-up marked done and organisation_signed_up recorded. Then the slug and
// the new person are registered with the directory, the founder is signed in, and the
// subscription's checkout is started as them, or the pilot (by card, its checkout; by invoice,
// it starts at once). Until the provider's verified webhook writes
// the subscription, the organisation has no entitlement: billing's own routes take it on. ENG-773: and it is
// awaiting_payment, its writes refused bar paying, until billing records the payment (the subscription's webhook, the
// pilot's start, a contract's activation) and makes it active.
//
// Sent for approval (ENG-771): the one signing up names the person who approves the purchase.
// Their own link confirms their address and sends the request (confirmSignupRequest), and the
// approver gets a link of their own for seven days: it shows who asked and the plan, which they
// may change; approving creates the organisation with the approver as founder (their checkout,
// their pilot invoice) and invites the one who asked as an Admin; declining creates nothing and
// emails the one who asked, with the reason when given.

import { auditEventMessage } from '../../contracts/audit/auditEvent.contract.ts';
import { outboxRepo } from '../../repos/platform/index.repo.ts';
import { domainOf } from './domains.service.ts';
import { startCheckout } from '../../contracts/billing/subscription.contract.ts';
import { startPilot } from '../../contracts/billing/pilot.contract.ts';
import type { PlanId } from '../../contracts/billing/pricing.contract.ts';
import { APPROVAL_DAYS, SIGNUP_HOURS } from '../../contracts/auth/signup.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { Signup } from '../../models/iam/signup.model.ts';
import { createInvitation } from './invitations.service.ts';
import type { SessionView } from '../../contracts/auth/session.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import {
  membershipRepo, organisationDomainRepo, organisationRepo, roleAssignmentRepo, roleRepo, signupRepo, userRepo,
} from '../../repos/iam/index.repo.ts';
import { normaliseEmail } from '../../utils/email.util.ts';
import { AppError, fromDatabaseError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { hashToken, issueToken } from '../../utils/token.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import type { AuthDeps } from './deps.service.ts';
import { login } from './login.service.ts';
import { checkNewPassword } from './passwordReset.service.ts';

/** Sign-ups per address an hour. */
export const SIGNUPS_PER_EMAIL = 5;

type Client = { address?: string | undefined; userAgent?: string | undefined } | undefined;

function available(deps: AuthDeps): void {
  if (deps.config.cell.buildTarget === 'sovereign') {
    throw new AppError('forbidden', 'the sovereign deployment is on contract: there is no self-serve sign-up', { code: 'signup.unavailable' });
  }
}

type Approver = { firstName: string; lastName: string; email: string; note?: string | undefined };

const invalidLink = () => new AppError('unauthenticated', 'this sign-up link is not valid; sign up again', { code: 'signup.invalid' });
const fullName = (first: string | null, last: string | null): string => `${first ?? ''} ${last ?? ''}`.trim();
/** ENG-771: what a sign-up's link is for. */
const purposeOf = (s: Signup): 'create' | 'send_for_approval' | 'approve' =>
  s.approverEmail === null ? 'create' : s.approvalRequestedAt === null ? 'send_for_approval' : 'approve';

export async function startSignup(deps: AuthDeps, input: {
  firstName: string; lastName: string; jobTitle?: string | undefined; email: string; organisationName: string; organisationSlug: string;
  plan: PlanId | 'pilot'; seats?: number | undefined; pilotPayment?: 'card' | 'invoice' | undefined;
  purchaseOrder?: string | undefined; timeZone?: string | undefined; approver?: Approver | undefined; client?: Client;
}, correlationId: string): Promise<{ expiresAt: string }> {
  available(deps);
  // Self-serve plans are on Silo's shared cloud only (Tommy, 25 December 2026; ENG-744): a dedicated, VPC-linked or
  // on-site deployment is a contract, set up from the staff console.
  if (input.plan !== 'pilot' && deps.config.cell.kind !== 'commercial') {
    throw new AppError('forbidden', 'plans are bought on Silo\'s shared cloud; this deployment is on contract', { code: 'signup.shared_cloud_only' });
  }
  const { security } = deps.config;
  const ipHash = deps.guard.addressHash(input.client?.address);
  if (ipHash) await deps.guard.limit('login_address', ipHash, security.rateLimits.loginAttemptsPerAddress, security.rateLimits.windowSeconds);
  await deps.guard.limit('signup_email', deps.guard.emailHash(input.email), SIGNUPS_PER_EMAIL, 3600);
  // ENG-771: the person who approves it is not sent more requests than anyone is sent sign-up links.
  if (input.approver !== undefined) await deps.guard.limit('signup_email', deps.guard.emailHash(input.approver.email), SIGNUPS_PER_EMAIL, 3600);
  const control = deps.databases.pool('control');
  const email = normaliseEmail(input.email);
  const approverEmail = input.approver === undefined ? undefined : normaliseEmail(input.approver.email);
  if (approverEmail === email) {
    throw new AppError('validation', 'the person who approves it is someone else', { code: 'signup.approver_self' });
  }
  if (await inTransaction(control, {}, (db) => organisationRepo.findForLogin(db, input.organisationSlug), { readOnly: true }) !== undefined) {
    throw new AppError('conflict', 'that organisation address is taken; choose another', { code: 'signup.slug_taken' });
  }
  // A domain an organisation here has verified is claimed (D79): its people are invited, not signed up apart.
  if (await inTransaction(control, {}, (db) => organisationDomainRepo.claimed(db, domainOf(email)), { readOnly: true })) {
    throw new AppError('conflict', 'your company\'s organisation on Silo has claimed this email domain: ask its administrator to invite you', {
      code: 'signup.domain_claimed',
    });
  }
  const { token, hash } = issueToken('signup');
  const expiresAt = new Date(Date.now() + SIGNUP_HOURS * 3_600_000).toISOString();
  await inTransaction(control, {}, async (db) => {
    await signupRepo.purgeExpired(db);
    const pilot = input.plan === 'pilot';
    await signupRepo.insert(db, {
      id: uuidv7(), firstName: input.firstName, lastName: input.lastName, jobTitle: input.jobTitle ?? null, email,
      // The browser's zone, sent without asking: one the database does not know is not the person's to fix.
      calendarTimeZone: input.timeZone !== undefined && await signupRepo.knownTimeZone(db, input.timeZone) ? input.timeZone : 'Europe/London',
      organisationName: input.organisationName, organisationSlug: input.organisationSlug, plan: input.plan,
      term: pilot ? null : 'annual', seats: input.seats!, pilotPayment: pilot ? input.pilotPayment! : null,
      purchaseOrder: pilot ? input.purchaseOrder ?? null : null, tokenHash: hash, expiresAt,
      ...(input.approver === undefined ? {} : {
        approverEmail: approverEmail!, approverFirstName: input.approver.firstName, approverLastName: input.approver.lastName, approvalNote: input.approver.note ?? null,
      }),
    });
  });
  await deps.signupDelivery.deliver({
    email, organisationName: input.organisationName, token, expiresAt, correlationId,
    ...(input.approver === undefined ? {} : {
      purpose: 'send_for_approval' as const, approver: { name: fullName(input.approver.firstName, input.approver.lastName), email: approverEmail! },
    }),
  });
  return { expiresAt };
}

/**
 * ENG-771: the one who asked confirms their address with their link, which sends the request to the approver with a link of
 * their own for seven days; theirs no longer works.
 */
export async function confirmSignupRequest(deps: AuthDeps, token: string, correlationId: string): Promise<{ approverEmail: string; expiresAt: string }> {
  available(deps);
  const control = deps.databases.pool('control');
  const oldHash = hashToken(token);
  const signup = await inTransaction(control, {}, (db) => signupRepo.findLiveByTokenHash(db, oldHash), { readOnly: true });
  if (signup === undefined || purposeOf(signup) !== 'send_for_approval') throw invalidLink();
  const next = issueToken('signup');
  const expiresAt = new Date(Date.now() + APPROVAL_DAYS * 86_400_000).toISOString();
  const sent = await inTransaction(control, {}, (db) => signupRepo.requestApproval(db, signup.id, oldHash, next.hash, expiresAt));
  if (!sent) throw invalidLink();
  await deps.signupDelivery.deliver({
    email: signup.approverEmail!, organisationName: signup.organisationName, token: next.token, expiresAt, correlationId, purpose: 'approve',
    requester: { name: fullName(signup.firstName, signup.lastName), email: signup.email },
  });
  return { approverEmail: signup.approverEmail!, expiresAt };
}

/** ENG-771: the approver declines it: nothing is created, the link stops working, and the one who asked is emailed. */
export async function declineSignup(deps: AuthDeps, input: { token: string; reason?: string | undefined }, correlationId: string)
  : Promise<{ declined: true }> {
  available(deps);
  const control = deps.databases.pool('control');
  const signup = await inTransaction(control, {}, (db) => signupRepo.findLiveByTokenHash(db, hashToken(input.token)), { readOnly: true });
  if (signup === undefined || purposeOf(signup) !== 'approve') throw invalidLink();
  if (!await inTransaction(control, {}, (db) => signupRepo.decline(db, signup.id, input.reason ?? null))) throw invalidLink();
  await deps.signupDelivery.declined({
    email: signup.email, organisationName: signup.organisationName, approverName: fullName(signup.approverFirstName, signup.approverLastName),
    reason: input.reason ?? null, correlationId,
  });
  deps.logger.info('a sign-up sent for approval was declined', { event: 'signup.declined' });
  return { declined: true };
}

/**
 * ENG-761: what the link is for, to the one holding it; refused as invalid where it is not a live sign-up's. ENG-771: and
 * on a sign-up sent for approval, whether it is the one who asked confirming or the approver deciding, with who asked, the
 * plan and the note.
 */
export async function readSignup(deps: AuthDeps, token: string): Promise<{
  purpose: 'create' | 'send_for_approval' | 'approve'; email: string; organisationName: string; account: 'new' | 'existing' | 'sso_only';
  organisationSlug: string; plan: PlanId | 'pilot'; seats: number; pilotPayment: 'card' | 'invoice' | null; purchaseOrder: string | null;
  requester: { name: string; jobTitle: string | null; email: string } | null; approver: { firstName: string; lastName: string; email: string } | null;
  note: string | null;
}> {
  available(deps);
  const control = deps.databases.pool('control');
  const signup = await inTransaction(control, {}, (db) => signupRepo.findLiveByTokenHash(db, hashToken(token)), { readOnly: true });
  if (signup === undefined) throw invalidLink();
  const purpose = purposeOf(signup);
  const holder = purpose === 'approve' ? signup.approverEmail! : signup.email;
  const existing = await inTransaction(control, {}, (db) => userRepo.findForLogin(db, holder), { readOnly: true });
  const account = existing === undefined ? 'new' as const : existing.passwordHash === null || existing.ssoOnly ? 'sso_only' as const : 'existing' as const;
  return {
    purpose, email: holder, organisationName: signup.organisationName, account, organisationSlug: signup.organisationSlug,
    plan: signup.plan, seats: signup.seats, pilotPayment: signup.pilotPayment, purchaseOrder: signup.purchaseOrder,
    requester: purpose === 'create' ? null : { name: fullName(signup.firstName, signup.lastName), jobTitle: signup.jobTitle, email: signup.email },
    approver: purpose === 'create' ? null : { firstName: signup.approverFirstName!, lastName: signup.approverLastName!, email: signup.approverEmail! },
    note: purpose === 'create' ? null : signup.approvalNote,
  };
}

export async function completeSignup(deps: AuthDeps, input: {
  token: string; password: string; firstName?: string | undefined; lastName?: string | undefined;
  changes?: { plan: PlanId | 'pilot'; seats: number; pilotPayment?: 'card' | 'invoice' | undefined; purchaseOrder?: string | undefined } | undefined;
  client?: Client;
}, correlationId: string): Promise<SessionView & { sessionToken: string; checkoutUrl: string | null; invited: string | null }> {
  available(deps);
  const control = deps.databases.pool('control');
  const invalid = invalidLink();
  const signup = await inTransaction(control, {}, (db) => signupRepo.findLiveByTokenHash(db, hashToken(input.token)), { readOnly: true });
  if (signup === undefined) throw invalid;
  const purpose = purposeOf(signup);
  if (purpose === 'send_for_approval') {
    throw new AppError('validation', 'this link sends the request to the person who approves it; it does not create the organisation', {
      code: 'signup.awaiting_confirmation',
    });
  }
  // ENG-771: the approver creates it as its founder, on the plan as they leave it; the one who asked is invited after.
  const approving = purpose === 'approve';
  if (!approving && (input.changes !== undefined || input.firstName !== undefined || input.lastName !== undefined)) {
    throw new AppError('validation', 'only the person who approves a request changes its plan or names themselves here', { code: 'signup.changes_not_allowed' });
  }
  if (approving && input.changes !== undefined && input.changes.plan !== 'pilot' && deps.config.cell.kind !== 'commercial') {
    throw new AppError('forbidden', 'plans are bought on Silo\'s shared cloud; this deployment is on contract', { code: 'signup.shared_cloud_only' });
  }
  const chosen = input.changes === undefined
    ? { plan: signup.plan, seats: signup.seats, pilotPayment: signup.pilotPayment, purchaseOrder: signup.purchaseOrder }
    : {
      plan: input.changes.plan, seats: input.changes.seats, pilotPayment: input.changes.pilotPayment ?? null,
      purchaseOrder: input.changes.purchaseOrder ?? null,
    };
  const founder = approving
    ? {
      email: signup.approverEmail!, firstName: input.firstName ?? signup.approverFirstName!, lastName: input.lastName ?? signup.approverLastName!,
      jobTitle: null,
    }
    : { email: signup.email, firstName: signup.firstName!, lastName: signup.lastName!, jobTitle: signup.jobTitle };

  const existing = await inTransaction(control, {}, (db) => userRepo.findForLogin(db, founder.email), { readOnly: true });
  let userId: string;
  let newUser: { passwordHash: string } | undefined;
  if (existing) {
    // The account exists: its owner proves it with their current password.
    if (existing.status !== 'active' || existing.passwordHash === null || !await deps.hasher.verify(input.password, existing.passwordHash)) {
      throw new AppError('unauthenticated', 'the password is not right for this account', { code: 'auth.login_failed' });
    }
    userId = existing.id;
  } else {
    await checkNewPassword(deps, input.password);
    userId = uuidv7();
    newUser = { passwordHash: await deps.hasher.hash(input.password) };
  }

  const organisationId = uuidv7();
  const membershipId = uuidv7();
  try {
    await inTransaction(control, { organisationId, userId }, async (db) => {
      await organisationRepo.insert(db, {
        id: organisationId, name: signup.organisationName, slug: signup.organisationSlug, plan: chosen.plan, cellId: deps.config.cell.id,
        calendarTimeZone: signup.calendarTimeZone,
        // ENG-773: nothing is written in it, bar paying, until billing records the payment and makes it active.
        billingStatus: 'awaiting_payment',
      });
      // Walkthrough, 6 Dec 2026: on a dedicated, sovereign or self-managed cell (defence customers), Silo staff ask first.
      if (deps.config.cell.kind !== 'commercial') await organisationRepo.update(db, organisationId, { operatorAccessApprovalRequired: true });
      if (newUser) {
        await userRepo.insert(db, {
          id: userId, firstName: founder.firstName, lastName: founder.lastName, email: founder.email, passwordHash: newUser.passwordHash,
          emailVerifiedAt: new Date().toISOString(),
        });
      }
      await membershipRepo.insert(db, {
        id: membershipId, userId, organisationId, status: 'active', joinedAt: new Date().toISOString(), jobTitle: founder.jobTitle,
      });
      await roleAssignmentRepo.grantFoundingSuperAdmin(db, organisationId, membershipId);
      if (!await signupRepo.complete(db, signup.id, organisationId, chosen)) throw invalid;
      await recordAuthEvent(db, {
        organisationId, correlationId, event: 'organisation_signed_up', userId, membershipId,
        detail: {
          plan: chosen.plan, term: chosen.plan === 'pilot' ? 'fixed' : 'annual', seats: chosen.seats, new_account: newUser !== undefined,
          ...(chosen.pilotPayment === null ? {} : { payment: chosen.pilotPayment }),
          ...(approving ? { approved_on_request: true } : {}),
        },
      });
      // tenant_placed (6.7): the organisation's data lives in this cell from now on; read beside a later migration's events.
      await outboxRepo.insert(db, {
        id: uuidv7(), organisationId, topic: auditEventMessage.topic, orderingKey: organisationId, event: auditEventMessage.name,
        schemaVersion: auditEventMessage.version, correlationId,
        payload: auditEventMessage.schema.parse({
          event: 'tenant_placed', actor: { kind: 'membership', membershipId }, subjectMembershipId: null, scopeId: null,
          resource: { type: 'organisation', id: organisationId }, purposeSessionId: null, operatorAccessSessionId: null, ipHash: null,
          detail: { cell_id: deps.config.cell.id, plan: chosen.plan, route: 'signup' },
        }),
      });
    });
  } catch (error) {
    const mapped = isAppError(error) ? error : fromDatabaseError(error);
    if (mapped.category === 'conflict' && mapped.code !== 'signup.invalid') {
      throw new AppError('conflict', 'that organisation address was taken meanwhile; sign up again with another', { code: 'signup.slug_taken' });
    }
    if (mapped.details['sqlstate'] === '22023' || mapped.code === 'db.22023') {
      throw new AppError('validation', 'that is not a time zone', { code: 'signup.time_zone' });
    }
    throw error;
  }
  await deps.directory.registerOrganisation(signup.organisationSlug, correlationId);
  if (newUser) await deps.directory.registerIdentity({ userId, email: founder.email }, correlationId);
  const session = await login(deps, { organisationSlug: signup.organisationSlug, email: founder.email, password: input.password, client: input.client },
    correlationId);
  // As the founder, in the session just opened: the policy service decides billing.manage and member.invite for a person by their session.
  const request = { organisationId, membershipId, userId, sessionId: session.sessionId };

  // ENG-771: the one who asked joins as an Admin. A failure here leaves the organisation made; the founder can invite them.
  let invited: string | null = null;
  if (approving) {
    try {
      const admin = await inTransaction(control, { organisationId }, (db) => roleRepo.findByName(db, { organisationId, name: 'Admin' }), { readOnly: true });
      if (admin === undefined || !admin.systemRole) throw new AppError('internal', 'the organisation has no Admin role', { code: 'signup.admin_role_missing' });
      const ctx: Pick<HandlerContext, 'request' | 'correlationId'> = { request, correlationId };
      await createInvitation(deps, ctx, { email: signup.email, roleId: admin.id });
      invited = signup.email;
    } catch (error) {
      deps.logger.failure('the person who asked could not be invited when their request was approved', error, {
        event: 'signup.requester_invite_failed', organisationId,
      });
    }
  }

  let checkoutUrl: string | null = null;
  const as = { request, correlationId, idempotencyKey: `signup-${signup.id}` };
  try {
    if (chosen.plan === 'pilot') {
      const started = await deps.services.call(startPilot, {
        body: {
          payment: chosen.pilotPayment!, seats: chosen.seats, billingEmail: founder.email,
          ...(chosen.purchaseOrder === null ? {} : { purchaseOrder: chosen.purchaseOrder }),
        },
      }, as);
      checkoutUrl = started.checkoutUrl;
    } else {
      const checkout = await deps.services.call(startCheckout, { body: { plan: chosen.plan, seats: chosen.seats } }, as);
      checkoutUrl = checkout.checkoutUrl;
    }
  } catch (error) {
    deps.logger.failure('the checkout could not be started at sign-up; billing starts it again', error, { event: 'signup.checkout_deferred', organisationId });
  }
  return { ...session, checkoutUrl, invited };
}
