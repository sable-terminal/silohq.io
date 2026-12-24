// Developer Mode's usage and request history (ENG-726, docs/siloDeveloperMode.doc.md 2.7), from iam.developer_requests.
//
// - A member reads their own: their membership is the filter, so asking for another person's credential finds nothing
//   rather than telling it exists. They need not hold developer.use: someone whose role was taken away may still see
//   what their credentials did.
// - every: the whole organisation's, or one person's, for a holder of developer.manage across the organisation (the
//   policy service decides, as for listing everyone's credentials).
// - Read-only, under the organisation's row-level security.

import type { HandlerOutput, ParsedInput } from '../../contracts/endpoint.contract.ts';
import type { listDeveloperRequests, readDeveloperUsage } from '../../contracts/auth/developerUsage.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { developerRequestRepo, type DeveloperRequestScope } from '../../repos/iam/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import type { AuthDeps } from './deps.service.ts';
import { demand } from './developerCredentials.service.ts';

interface Whose {
  every?: 'true' | 'false' | undefined;
  membershipId?: string | undefined;
  credentialId?: string | undefined;
  grantId?: string | undefined;
}

/** The scope a member may read: their own, or, managing Developer Mode, everyone's or one person's. */
async function scopeOf(deps: AuthDeps, ctx: HandlerContext, whose: Whose): Promise<DeveloperRequestScope> {
  const own = ctx.request.membershipId;
  if (own === undefined) throw new AppError('forbidden', 'sign in as a member', { code: 'auth.not_permitted' });
  const every = whose.every === 'true';
  if (!every && whose.membershipId !== undefined && whose.membershipId !== own) {
    throw new AppError('validation', 'another person\'s usage is read with every=true', { code: 'auth.developer_usage_whose' });
  }
  if (every) await demand(deps, ctx, 'developer.manage');
  return {
    organisationId: ctx.request.organisationId!,
    membershipId: every ? whose.membershipId ?? null : own,
    credentialId: whose.credentialId,
    grantId: whose.grantId,
  };
}

export async function listRequests(deps: AuthDeps, ctx: HandlerContext, query: ParsedInput<typeof listDeveloperRequests>['query'])
  : Promise<HandlerOutput<typeof listDeveloperRequests>> {
  const scope = await scopeOf(deps, ctx, query);
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => developerRequestRepo.page(db, {
    ...scope, route: query.route, outcome: query.outcome, status: query.status, errorCode: query.errorCode, from: query.from, to: query.to,
    before: query.beforeOccurredAt === undefined ? undefined : { occurredAt: query.beforeOccurredAt, id: query.beforeId! },
    limit: query.limit + 1,
  }), { readOnly: true });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    requests: page,
    next: rows.length > query.limit && last !== undefined ? { beforeOccurredAt: last.occurredAt, beforeId: last.id } : null,
  };
}

export async function readUsage(deps: AuthDeps, ctx: HandlerContext, query: ParsedInput<typeof readDeveloperUsage>['query'])
  : Promise<HandlerOutput<typeof readDeveloperUsage>> {
  const scope = await scopeOf(deps, ctx, query);
  return inTransaction(deps.databases.pool('control'), ctx.request, (db) => developerRequestRepo.usage(db, scope, query.days), { readOnly: true });
}
