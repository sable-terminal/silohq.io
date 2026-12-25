// A contract customer's organisation and its first administrator's link (ENG-747, contracts/auth/organisationClaim).
//
// - Created by Silo staff on this cell, with no members: the plan is Enterprise, as its contract makes it; on a
//   dedicated, sovereign or self-managed cell Silo staff ask before any access, as at sign-up.
// - The link: a one-time token, its hash kept, valid 14 days, for an organisation with no founder yet. A new link revokes
//   the last. It is in the customer's own Silo (this cell's app host), at /claim/ with the token in the fragment.
// - Used: the organisation renamed as its administrator names it; their account made (or, where one exists, proved by
//   its password); a membership, the founding super admin's grant, and a session. Audited as organisation_claimed.

import { auditEventMessage } from '../../contracts/audit/auditEvent.contract.ts';
import { CLAIM_DAYS } from '../../contracts/auth/organisationClaim.contract.ts';
import type { SessionView } from '../../contracts/auth/session.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { membershipRepo, organisationClaimRepo, organisationRepo, roleAssignmentRepo, userRepo } from '../../repos/iam/index.repo.ts';
import { outboxRepo } from '../../repos/platform/index.repo.ts';
import { normaliseEmail } from '../../utils/email.util.ts';
import { AppError, fromDatabaseError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { hashToken, issueToken } from '../../utils/token.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import type { AuthDeps } from './deps.service.ts';
import { login } from './login.service.ts';
import { checkNewPassword } from './passwordReset.service.ts';

const invalid = (): AppError =>
  new AppError('unauthenticated', 'this link has expired, was already used or was replaced: ask Silo for a new one', { code: 'claim.invalid' });

const staffOf = (ctx: Pick<HandlerContext, 'request'>): string => {
  if (ctx.request.operatorId === undefined) {
    throw new AppError('forbidden', 'contract organisations are made by Silo staff, from the admin portal', { code: 'claim.staff_required' });
  }
  return ctx.request.operatorId;
};

export function createOrganisationClaims(deps: AuthDeps) {
  const control = deps.databases.pool('control');

  /** The live claim a token names, or a refusal that says nothing of why. */
  async function live(token: string) {
    const claim = await inTransaction(control, {}, (db) => organisationClaimRepo.byTokenHash(db, hashToken(token)), { readOnly: true });
    if (claim === undefined || claim.usedAt !== null || claim.revokedAt !== null || Date.parse(claim.expiresAt) <= Date.now()) throw invalid();
    return claim;
  }

  return {
    async createOrganisation(ctx: HandlerContext, body: { name: string; slug: string; timeZone: string }) {
      const operatorId = staffOf(ctx);
      const organisationId = uuidv7();
      try {
        await inTransaction(control, { organisationId }, async (db) => {
          await organisationRepo.insert(db, {
            id: organisationId, name: body.name, slug: body.slug, plan: 'enterprise', cellId: deps.config.cell.id, calendarTimeZone: body.timeZone,
          });
          if (deps.config.cell.kind !== 'commercial') await organisationRepo.update(db, organisationId, { operatorAccessApprovalRequired: true });
          // tenant_placed (6.7): the organisation's data lives in this cell from now on.
          await outboxRepo.insert(db, {
            id: uuidv7(), organisationId, topic: auditEventMessage.topic, orderingKey: organisationId, event: auditEventMessage.name,
            schemaVersion: auditEventMessage.version, correlationId: ctx.correlationId,
            payload: auditEventMessage.schema.parse({
              event: 'tenant_placed', actor: { kind: 'service', service: 'auth' }, subjectMembershipId: null, scopeId: null,
              resource: { type: 'organisation', id: organisationId }, purposeSessionId: null, operatorAccessSessionId: null, ipHash: null,
              detail: { cell_id: deps.config.cell.id, plan: 'enterprise', route: 'contract', operator_id: operatorId },
            }),
          });
        });
      } catch (error) {
        // Only the database's refusals are said in words here; anything else is a fault, raised as it is.
        const fromDatabase = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code);
        if (!isAppError(error) && !fromDatabase) throw error;
        const mapped = isAppError(error) ? error : fromDatabaseError(error);
        if (mapped.category === 'conflict') throw new AppError('conflict', 'that short name is taken; choose another', { code: 'claim.slug_taken' });
        if (mapped.code === 'db.23514' || mapped.code === 'db.22023') {
          throw new AppError('validation', 'that is not a time zone', { code: 'claim.time_zone' });
        }
        throw mapped;
      }
      return { id: organisationId, name: body.name, slug: body.slug };
    },

    async issue(ctx: HandlerContext) {
      const operatorId = staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      const { token, hash } = issueToken('organisation_claim');
      const expiresAt = new Date(Date.now() + CLAIM_DAYS * 86_400_000).toISOString();
      await inTransaction(control, ctx.request, async (db) => {
        const members = await membershipRepo.activeIds(db);
        if (members.length > 0) throw new AppError('conflict', 'this organisation has its administrator already: invite others from its Silo', { code: 'claim.has_members' });
        await organisationClaimRepo.revokeLive(db);
        const claim = await organisationClaimRepo.insert(db, { id: uuidv7(), organisationId, tokenHash: hash, expiresAt, issuedBy: operatorId });
        await outboxRepo.insert(db, {
          id: uuidv7(), organisationId, topic: auditEventMessage.topic, orderingKey: organisationId, event: auditEventMessage.name,
          schemaVersion: auditEventMessage.version, correlationId: ctx.correlationId,
          payload: auditEventMessage.schema.parse({
            event: 'organisation_claim_issued', actor: { kind: 'service', service: 'auth' }, subjectMembershipId: null, scopeId: null,
            resource: { type: 'organisation_claim', id: claim.id }, purposeSessionId: null, operatorAccessSessionId: null, ipHash: null,
            detail: { operator_id: operatorId, expires_at: expiresAt },
          }),
        });
      });
      return { url: `https://${deps.config.cell.hosts.app}/claim/#token=${token}`, expiresAt };
    },

    async read(token: string) {
      const claim = await live(token);
      return { organisationName: claim.organisationName, organisationSlug: claim.organisationSlug, expiresAt: new Date(claim.expiresAt).toISOString() };
    },

    async complete(input: {
      token: string; organisationName: string; firstName: string; lastName: string; jobTitle?: string | undefined; email: string; password: string;
      client?: { address?: string | undefined; userAgent?: string | undefined } | undefined;
    }, correlationId: string): Promise<SessionView & { sessionToken: string }> {
      const claim = await live(input.token);
      const email = normaliseEmail(input.email);
      const existing = await inTransaction(control, {}, (db) => userRepo.findForLogin(db, email), { readOnly: true });
      let userId: string;
      let newUser: { passwordHash: string } | undefined;
      if (existing) {
        if (existing.status !== 'active' || existing.passwordHash === null || !await deps.hasher.verify(input.password, existing.passwordHash)) {
          throw new AppError('unauthenticated', 'the password is not right for this account', { code: 'auth.login_failed' });
        }
        userId = existing.id;
      } else {
        await checkNewPassword(deps, input.password);
        userId = uuidv7();
        newUser = { passwordHash: await deps.hasher.hash(input.password) };
      }
      const organisationId = claim.organisationId;
      const membershipId = uuidv7();
      await inTransaction(control, { organisationId, userId }, async (db) => {
        await organisationRepo.update(db, organisationId, { name: input.organisationName });
        if (newUser) {
          await userRepo.insert(db, {
            id: userId, firstName: input.firstName, lastName: input.lastName, email, passwordHash: newUser.passwordHash,
            emailVerifiedAt: new Date().toISOString(),
          });
        }
        await membershipRepo.insert(db, {
          id: membershipId, userId, organisationId, status: 'active', joinedAt: new Date().toISOString(), jobTitle: input.jobTitle ?? null,
        });
        if (!await organisationClaimRepo.use(db, claim.id, membershipId)) throw invalid();
        await roleAssignmentRepo.grantFoundingSuperAdmin(db, organisationId, membershipId);
        await recordAuthEvent(db, {
          organisationId, correlationId, event: 'organisation_claimed', userId, membershipId,
          detail: { claim_id: claim.id, new_account: newUser !== undefined },
        });
      });
      return login(deps, { organisationSlug: claim.organisationSlug, email, password: input.password, client: input.client }, correlationId);
    },
  };
}

export type OrganisationClaims = ReturnType<typeof createOrganisationClaims>;
