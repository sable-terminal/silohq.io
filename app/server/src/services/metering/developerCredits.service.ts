// Developer Mode's credits (ENG-726, docs/siloDeveloperMode.doc.md 2.7): what work done from code was charged, from the
// ledger rows that name a developer credential or an OAuth grant (ENG-725).
//
// - A member reads what their own credentials and signed-in tools were charged: their membership is the filter, so asking
//   for another person's credential finds nothing rather than telling it exists.
// - every: the whole organisation's, or one person's, for a holder of developer.manage across the organisation (the
//   policy service decides). Neither needs billing.view: these are the charges of work from code, not the bill.

import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { HandlerOutput, ParsedInput } from '../../contracts/endpoint.contract.ts';
import { correlationIdsOf, type listDeveloperCredits } from '../../contracts/metering/developerCredits.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { tokenTransactionRepo, type DeveloperCreditScope } from '../../repos/billing/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import type { MeteringDeps } from './deps.service.ts';
import { fromUnits, toUnits } from './funds.service.ts';

const tidy = (text: string): string => fromUnits(toUnits(text));

async function scopeOf(deps: MeteringDeps, ctx: HandlerContext, query: ParsedInput<typeof listDeveloperCredits>['query']): Promise<DeveloperCreditScope> {
  const own = ctx.request.membershipId;
  if (own === undefined) throw new AppError('forbidden', 'this is for a member of the organisation', { code: 'metering.not_permitted' });
  const every = query.every === 'true';
  if (!every && query.membershipId !== undefined && query.membershipId !== own) {
    throw new AppError('validation', 'another person\'s credits are read with every=true', { code: 'metering.developer_credits_whose' });
  }
  if (every) {
    const decision = await deps.services.call(authorise, { body: { permission: 'developer.manage', organisationWide: true } }, {
      request: ctx.request, correlationId: ctx.correlationId,
    });
    if (decision.decision !== 'allow') {
      throw new AppError('forbidden', 'you may not see other people\'s Developer Mode credits', {
        code: 'metering.not_permitted', details: { permission: 'developer.manage' },
      });
    }
  }
  return {
    organisationId: ctx.request.organisationId!, membershipId: every ? query.membershipId ?? null : own,
    credentialId: query.credentialId, grantId: query.grantId,
  };
}

export async function listCredits(deps: MeteringDeps, ctx: HandlerContext, query: ParsedInput<typeof listDeveloperCredits>['query'])
  : Promise<HandlerOutput<typeof listDeveloperCredits>> {
  const scope = await scopeOf(deps, ctx, query);
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => tokenTransactionRepo.developerCredits(db, scope, query.days, correlationIdsOf(query.correlationIds)), { readOnly: true });
  const charged = <T extends { tokens: string; simulations: string }>(row: T): T => ({ ...row, tokens: tidy(row.tokens), simulations: tidy(row.simulations) });
  return {
    from: rows.from, to: rows.to, timeZone: rows.timeZone,
    days: rows.days.map(charged), subjects: rows.subjects.map(charged), people: rows.people.map(charged), requests: rows.requests.map(charged),
  };
}
