// Developer Mode's credentials (ENG-722, docs/siloDeveloperMode.doc.md 2.1–2.4): a person's own, to use Silo from code
// as themselves.
//
// - Making one and rotating its secret need developer.use (the Developer role, on a scope the person belongs to); listing
//   everyone's, and revoking another person's, need developer.manage across the organisation. The policy service decides, as it does for SCIM tokens.
//   Its owner may always revoke their own, even after losing developer.use.
// - The secret (silo_dev_…, 256 random bits) is shown once and kept as its SHA-256.
// - The exchange: the credential's id and secret, in its organisation, for an access session of at most
//   DEVELOPER_SESSION_MINUTES that never outlives the credential. It is refused alike for a wrong id or secret, a revoked
//   or expired credential, a person who is not an active member, and an organisation that is not active. Attempts are
//   limited per credential and per address, as an API client's are.
// - Each request resolves the session in Postgres (never a hot copy): live, its credential live, its membership and
//   user active. Revoking a credential or rotating its secret revokes its live sessions; suspending or removing the
//   person revokes their membership's sessions, these among them.
// - Request rows from the gateway are written per organisation, under its row-level security.
// - An OAuth grant's sessions (developerOAuth.service.ts, ENG-723) resolve here too: live while the grant is.

import {
  DEVELOPER_CREDENTIAL_MAX_DAYS, DEVELOPER_SESSION_MINUTES, type BearerSessionView, type DeveloperCredentialView, type DeveloperRequest,
  type DeveloperScope,
} from '../../contracts/auth/developerCredential.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { DeveloperCredential } from '../../models/iam/developerCredential.model.ts';
import {
  developerCredentialRepo, developerRequestRepo, membershipRepo, oauthGrantRepo, organisationRepo, sessionRepo,
} from '../../repos/iam/index.repo.ts';
import { constantTimeEqual } from '../../utils/crypto.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { hashToken, issueToken, parseSessionToken } from '../../utils/token.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import { resolveClientSession } from './clientSessions.service.ts';
import type { AuthDeps } from './deps.service.ts';
import { refuseWhilePaused } from './sessions.service.ts';

const DAY_MS = 86_400_000;

const refused = (): AppError => new AppError('unauthenticated', 'the credential id or secret is not right, or the credential is revoked or expired', {
  code: 'auth.developer_credential_invalid',
});
const invalidSession = (): AppError => new AppError('unauthenticated', 'the access token is not valid; exchange the credential again', {
  code: 'auth.session_invalid',
});
const notFound = (): AppError => new AppError('not_found', 'no such developer credential', { code: 'auth.developer_credential_not_found' });

/**
 * developer.use: held on a scope the person belongs to, as an Admin grants the Developer role. developer.manage: held
 * across the organisation, since it reaches everyone's credentials.
 */
export async function holds(deps: AuthDeps, ctx: HandlerContext, permission: 'developer.use' | 'developer.manage'): Promise<boolean> {
  const decision = await deps.services.call(authorise, {
    body: { permission, ...(permission === 'developer.manage' ? { organisationWide: true as const } : {}) },
  }, {
    request: ctx.request, correlationId: ctx.correlationId,
  });
  return decision.decision === 'allow';
}

export async function demand(deps: AuthDeps, ctx: HandlerContext, permission: 'developer.use' | 'developer.manage'): Promise<string> {
  if (ctx.request.membershipId === undefined || !await holds(deps, ctx, permission)) {
    throw new AppError('forbidden', permission === 'developer.use'
      ? 'you do not have Developer Mode: an admin can give you the Developer role'
      : 'you may not manage other people\'s developer credentials', { code: 'auth.not_permitted', details: { permission } });
  }
  return ctx.request.membershipId;
}

const statusOf = (row: DeveloperCredential, at = Date.now()): DeveloperCredentialView['status'] =>
  row.revokedAt !== null ? 'revoked' : Date.parse(row.expiresAt) <= at ? 'expired' : 'active';

function viewOf(row: DeveloperCredential, ownerName: string): DeveloperCredentialView {
  return {
    id: row.id, name: row.name, scopes: row.scopes as DeveloperScope[], membershipId: row.membershipId, ownerName, status: statusOf(row),
    createdAt: row.createdAt, expiresAt: row.expiresAt, rotatedAt: row.rotatedAt, lastUsedAt: row.lastUsedAt, revokedAt: row.revokedAt,
  };
}

export async function createCredential(deps: AuthDeps, ctx: HandlerContext, input: { name: string; scopes: DeveloperScope[]; expiresAt: string })
  : Promise<{ credential: DeveloperCredentialView; secret: string }> {
  const membershipId = await demand(deps, ctx, 'developer.use');
  const organisationId = ctx.request.organisationId!;
  const expires = Date.parse(input.expiresAt);
  const at = Date.now();
  if (expires <= at + 60_000) {
    throw new AppError('validation', 'a credential must last at least a minute from now', { code: 'auth.developer_credential_expiry' });
  }
  if (expires > at + DEVELOPER_CREDENTIAL_MAX_DAYS * DAY_MS) {
    throw new AppError('validation', `a credential lasts at most ${DEVELOPER_CREDENTIAL_MAX_DAYS} days`, {
      code: 'auth.developer_credential_expiry', details: { maxDays: DEVELOPER_CREDENTIAL_MAX_DAYS },
    });
  }
  const { token, hash } = issueToken('developer_secret');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await developerCredentialRepo.insert(db, {
      id: uuidv7(), organisationId, membershipId, name: input.name, secretHash: hash, scopes: input.scopes,
      expiresAt: new Date(expires).toISOString(), createdBy: membershipId,
    });
    await recordAuthEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'developer_credential_created', membershipId,
      detail: { credential_id: row.id, scope_count: input.scopes.length, may_write: input.scopes.some((s) => s.endsWith(':write')), expires_at: row.expiresAt },
    });
    return { credential: viewOf(row, await developerCredentialRepo.ownerName(db, membershipId)), secret: token };
  });
}

export async function listCredentials(deps: AuthDeps, ctx: HandlerContext, every: boolean): Promise<{ credentials: DeveloperCredentialView[] }> {
  if (ctx.request.membershipId === undefined) throw new AppError('forbidden', 'sign in as a member', { code: 'auth.not_permitted' });
  if (every) await demand(deps, ctx, 'developer.manage');
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => developerCredentialRepo.listWithOwners(db, every ? null : ctx.request.membershipId!), { readOnly: true });
  return { credentials: rows.map((row) => viewOf(row, row.ownerName)) };
}

async function ownOrManaged(deps: AuthDeps, ctx: HandlerContext, credentialId: string, ownerOnly: boolean): Promise<DeveloperCredential> {
  if (ctx.request.membershipId === undefined) throw new AppError('forbidden', 'sign in as a member', { code: 'auth.not_permitted' });
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => developerCredentialRepo.findById(db, credentialId),
    { readOnly: true });
  if (row === undefined) throw notFound();
  if (row.membershipId === ctx.request.membershipId) return row;
  // Someone else's: not found to anyone who may not manage credentials, so its existence is not told.
  if (ownerOnly || !await holds(deps, ctx, 'developer.manage')) throw notFound();
  return row;
}

export async function revokeCredential(deps: AuthDeps, ctx: HandlerContext, credentialId: string): Promise<{ credential: DeveloperCredentialView }> {
  const row = await ownOrManaged(deps, ctx, credentialId, false);
  const { view, ended } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    let current = row;
    let sessions: string[] = [];
    if (row.revokedAt === null) {
      current = (await developerCredentialRepo.update(db, row.id, {
        revokedAt: new Date().toISOString(), revokedBy: ctx.request.membershipId!, version: row.version + 1,
      }))!;
      sessions = await sessionRepo.revokeForDeveloperCredential(db, row.id);
      await recordAuthEvent(db, {
        organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'developer_credential_revoked',
        membershipId: ctx.request.membershipId!,
        detail: { credential_id: row.id, owner_membership_id: row.membershipId, sessions_ended: sessions.length },
      });
    }
    return { view: viewOf(current, await developerCredentialRepo.ownerName(db, row.membershipId)), ended: sessions };
  });
  await deps.sessions.dropCopies(row.organisationId, ended);
  return { credential: view };
}

export async function rotateCredential(deps: AuthDeps, ctx: HandlerContext, credentialId: string)
  : Promise<{ credential: DeveloperCredentialView; secret: string }> {
  await demand(deps, ctx, 'developer.use');
  const row = await ownOrManaged(deps, ctx, credentialId, true);
  if (statusOf(row) !== 'active') {
    throw new AppError('conflict', `this credential is ${statusOf(row)}: make a new one`, { code: 'auth.developer_credential_not_active' });
  }
  const { token, hash } = issueToken('developer_secret');
  const { result, ended } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = (await developerCredentialRepo.update(db, row.id, {
      secretHash: hash, rotatedAt: new Date().toISOString(), version: row.version + 1,
    }))!;
    const sessions = await sessionRepo.revokeForDeveloperCredential(db, row.id);
    await recordAuthEvent(db, {
      organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'developer_credential_rotated',
      membershipId: row.membershipId, detail: { credential_id: row.id, sessions_ended: sessions.length },
    });
    return { result: { credential: viewOf(updated, await developerCredentialRepo.ownerName(db, row.membershipId)), secret: token }, ended: sessions };
  });
  await deps.sessions.dropCopies(row.organisationId, ended);
  return result;
}

export async function issueDeveloperSession(deps: AuthDeps, input: {
  organisationId: string; clientId: string; clientSecret: string; client?: { address?: string | undefined; userAgent?: string | undefined } | undefined;
  /** Fewer scopes than the credential's, for this session only (the OAuth token endpoint's scope, ENG-723). */
  scopes?: readonly DeveloperScope[] | undefined;
}, correlationId: string): Promise<{ accessToken: string; tokenType: 'Bearer'; expiresAt: string; scopes: DeveloperScope[] }> {
  const { security } = deps.config;
  const ipHash = deps.guard.addressHash(input.client?.address);
  const userAgentHash = deps.guard.userAgentHash(input.client?.userAgent);
  const window = security.rateLimits.windowSeconds;
  if (ipHash) await deps.guard.limit('developer_session_address', ipHash, security.rateLimits.loginAttemptsPerAddress, window);
  await deps.guard.limit('developer_session', input.clientId, security.rateLimits.loginAttemptsPerEmail, window);

  const control = deps.databases.pool('control');
  const now = Date.now();
  const found = await inTransaction(control, { organisationId: input.organisationId }, async (db) => {
    const credential = await developerCredentialRepo.findById(db, input.clientId);
    const membership = credential === undefined ? undefined : await membershipRepo.findById(db, credential.membershipId);
    const active = membership !== undefined && await developerCredentialRepo.ownerActive(db, membership.id);
    return { organisation: await organisationRepo.findById(db, input.organisationId), credential, membership, active };
  }, { readOnly: true });
  const { organisation, credential, membership, active } = found;
  const matches = credential !== undefined && constantTimeEqual(credential.secretHash, hashToken(input.clientSecret));
  if (!organisation || organisation.status !== 'active' || !credential || !matches || statusOf(credential, now) !== 'active'
    || !membership || !active) {
    throw refused();
  }
  if (input.scopes !== undefined && !input.scopes.every((scope) => credential.scopes.includes(scope))) {
    throw new AppError('validation', 'a session may have only scopes its credential has', { code: 'oauth.invalid_scope' });
  }
  const scopes = input.scopes === undefined ? credential.scopes as DeveloperScope[] : [...input.scopes];
  const expiresAt = new Date(Math.min(now + DEVELOPER_SESSION_MINUTES * 60_000, Date.parse(credential.expiresAt))).toISOString();
  const issued = await inTransaction(control, { organisationId: input.organisationId }, async (db) => {
    const session = await deps.sessions.issueDeveloper(db, {
      organisationId: input.organisationId, userId: membership.userId, membershipId: membership.id, credentialId: credential.id,
      scopes, expiresAt, ipHash, userAgentHash,
    });
    await developerCredentialRepo.markUsed(db, credential.id);
    await recordAuthEvent(db, {
      organisationId: input.organisationId, correlationId, event: 'session_issued', membershipId: membership.id, ipHash,
      detail: { kind: 'developer', credential_id: credential.id },
    });
    return session;
  });
  await issued.cache();
  return { accessToken: issued.token, tokenType: 'Bearer', expiresAt, scopes };
}

/** Who a bearer token is: an API client's principal, or a person through a developer credential or an OAuth grant. */
export async function resolveBearer(deps: AuthDeps, accessToken: string, writes = false): Promise<BearerSessionView> {
  const parsed = parseSessionToken(accessToken);
  if (!parsed) throw invalidSession();
  const control = deps.databases.pool('control');
  const row = await inTransaction(control, {}, (db) => sessionRepo.resolveDeveloperByTokenHash(db, parsed.hash), { readOnly: true });
  if (row === undefined) return { kind: 'api_client', ...await resolveClientSession(deps, accessToken, writes) };
  if (row.id !== parsed.sessionId || row.organisationId !== parsed.organisationId) throw invalidSession();
  const live = await inTransaction(control, { organisationId: row.organisationId }, async (db) => {
    const organisation = await organisationRepo.findById(db, row.organisationId);
    if (organisation?.status !== 'active') return false;
    if (row.credentialId !== null) {
      const credential = await developerCredentialRepo.findById(db, row.credentialId);
      if (credential === undefined || statusOf(credential) !== 'active') return false;
    } else if (row.grantId === null || !await oauthGrantRepo.live(db, row.grantId)) {
      return false;
    }
    return developerCredentialRepo.ownerActive(db, row.membershipId);
  }, { readOnly: true });
  if (!live) throw invalidSession();
  if (writes) await refuseWhilePaused(deps.databases, row.organisationId);
  return {
    kind: 'developer', sessionId: row.id, userId: row.userId, organisationId: row.organisationId, membershipId: row.membershipId,
    authMethod: 'developer', mfa: 'satisfied', idleExpiresAt: row.expiresAt, absoluteExpiresAt: row.expiresAt,
    credentialId: row.credentialId, grantId: row.grantId, scopes: row.scopes as DeveloperScope[],
  };
}

/** The gateway's batch of request rows, written per organisation under its row-level security. */
export async function recordRequests(deps: AuthDeps, requests: readonly DeveloperRequest[]): Promise<void> {
  const byOrganisation = new Map<string, DeveloperRequest[]>();
  for (const r of requests) byOrganisation.set(r.organisationId, [...(byOrganisation.get(r.organisationId) ?? []), r]);
  for (const [organisationId, rows] of byOrganisation) {
    await inTransaction(deps.databases.pool('control'), { organisationId }, (db) => developerRequestRepo.insertMany(db, rows.map((r) => ({
      organisationId, credentialId: r.credentialId, grantId: r.grantId, membershipId: r.membershipId, route: r.route, method: r.method, status: r.status,
      errorCode: r.errorCode, durationMs: r.durationMs, correlationId: r.correlationId,
      ipHash: deps.guard.addressHash(r.address ?? undefined) ?? null, occurredAt: r.occurredAt,
    }))));
  }
}
