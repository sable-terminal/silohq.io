// Data access for billing.token_transactions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  tokenTransactionTable,
  type NewTokenTransaction,
  type TokenTransaction,
  type TokenTransactionPrimaryKey,
} from '../../models/billing/tokenTransaction.model.ts';

export const tokenTransactionRepo = {
  insert(db: Queryable, row: NewTokenTransaction): Promise<TokenTransaction> {
    return insertRow(db, tokenTransactionTable, row);
  },

  findByKey(db: Queryable, key: TokenTransactionPrimaryKey): Promise<TokenTransaction | undefined> {
    return findRow(db, tokenTransactionTable, key);
  },

  // A ledger row by its identity alone, for replaying a charge (the primary key leads with id).
  async findById(db: Queryable, id: string): Promise<TokenTransaction | undefined> {
    const { rows } = await db.query(
      `select ${tokenTransactionTable.select} from ${tokenTransactionTable.sql} where id = $1::bigint limit 1`, [id]);
    return rows[0] as TokenTransaction | undefined;
  },

  // The organisation's ledger, newest first, optionally one membership's, keyset-paged on
  // (occurred_at, id): the dispute view (spec 73.6).
  async list(db: Queryable, organisationId: string, options: {
    membershipId?: string | undefined; before?: { occurredAt: string; id: string } | undefined; limit: number;
  }): Promise<TokenTransaction[]> {
    const { rows } = await db.query(
      `select ${tokenTransactionTable.select} from ${tokenTransactionTable.sql}
       where organisation_id = $1 and ($2::uuid is null or membership_id = $2::uuid)
         and ($3::timestamptz is null or (occurred_at, id) < ($3::timestamptz, $4::bigint))
       order by occurred_at desc, id desc limit $5`,
      [organisationId, options.membershipId ?? null, options.before?.occurredAt ?? null, options.before?.id ?? null, options.limit]);
    return rows as TokenTransaction[];
  },

  // Units charged to an engagement by operation and source (spec 73.5: the engagement cost report).
  async engagementTotals(db: Queryable, organisationId: string, engagementId: string): Promise<EngagementTotal[]> {
    const { rows } = await db.query(
      `select operation, pool, source, sum(weight)::text as units, count(*)::int as charges
       from billing.token_transactions where organisation_id = $1 and engagement_id = $2
       group by operation, pool, source order by operation, source`, [organisationId, engagementId]);
    return rows as EngagementTotal[];
  },

  /** Tokens charged to the organisation's AI engineer engagements since `from` (ENG-763: the monthly limit). */
  async engagementTokensSince(db: Queryable, organisationId: string, from: string): Promise<number> {
    const { rows } = await db.query(
      `select coalesce(sum(weight), 0)::text as used from billing.token_transactions
       where organisation_id = $1 and engagement_id is not null and pool = 'tokens' and occurred_at >= $2`, [organisationId, from]);
    return Number((rows[0] as { used: string }).used);
  },

  /** Tokens the organisation consumed from its allowances and its contract since `from` (74.3 overage). */
  async contractedTokensUsedSince(db: Queryable, from: string): Promise<number> {
    const { rows } = await db.query(
      `select coalesce(sum(weight), 0)::text as used from ${tokenTransactionTable.sql}
       where pool = 'tokens' and source in ('allowance', 'contract') and occurred_at >= $1`, [from]);
    return Math.round(Number((rows[0] as { used: string }).used));
  },
  /**
   * What work from code was charged over the last days in the organisation's calendar, today included (ENG-726): per
   * day, per credential or sign-in, per person (its owner's, whatever the row's source), and for the requests named.
   */
  async developerCredits(db: Queryable, scope: DeveloperCreditScope, days: number, correlationIds: readonly string[]): Promise<DeveloperCreditRows> {
    const { rows: [window] } = await db.query(
      `select o.calendar_time_zone as "timeZone",
              to_char((now() at time zone o.calendar_time_zone)::date - ($2::int - 1), 'YYYY-MM-DD') as "from",
              to_char((now() at time zone o.calendar_time_zone)::date, 'YYYY-MM-DD') as "to",
              ((now() at time zone o.calendar_time_zone)::date - ($2::int - 1))::timestamp at time zone o.calendar_time_zone as "since"
         from iam.organisations o where o.id = $1`, [scope.organisationId, days]);
    const { timeZone, from, to, since } = window as { timeZone: string; from: string; to: string; since: Date };
    const params: unknown[] = [scope.organisationId];
    const terms = developerTerms(scope, params);
    const base = [...params];
    const baseTerms = [...terms];
    params.push(since);
    terms.push(`t.occurred_at >= $${params.length}`);
    const where = terms.join(' and ');
    const daily = await db.query(
      `select to_char((t.occurred_at at time zone $${params.length + 1})::date, 'YYYY-MM-DD') as day, ${CHARGED}
         from billing.token_transactions t ${DEVELOPER_JOINS}
        where ${where} group by 1`, [...params, timeZone]);
    const subjects = await db.query(
      `select t.developer_credential_id as "credentialId", t.oauth_grant_id as "grantId",
              coalesce(c.membership_id, g.membership_id) as "membershipId", ${CHARGED}
         from billing.token_transactions t ${DEVELOPER_JOINS}
        where ${where}
        group by 1, 2, 3 order by sum(t.weight) filter (where t.pool = 'tokens') desc nulls last limit 500`, params);
    const people = await db.query(
      `select coalesce(c.membership_id, g.membership_id) as "membershipId", ${CHARGED}
         from billing.token_transactions t ${DEVELOPER_JOINS}
        where ${where}
        group by 1 order by sum(t.weight) filter (where t.pool = 'tokens') desc nulls last limit 500`, params);
    let requests: DeveloperCreditRows['requests'] = [];
    if (correlationIds.length > 0) {
      // Within the history's 90 days, whatever the window: a page of requests may reach further back than the chart.
      base.push(correlationIds);
      baseTerms.push(`t.correlation_id = any($${base.length}::uuid[])`, `t.occurred_at >= now() - interval '90 days'`);
      requests = (await db.query(
        `select t.correlation_id as "correlationId", ${CHARGED}
           from billing.token_transactions t ${DEVELOPER_JOINS}
          where ${baseTerms.join(' and ')}
          group by 1`, base)).rows as DeveloperCreditRows['requests'];
    }
    const byDay = new Map((daily.rows as ({ day: string } & Charged)[]).map((row) => [row.day, row]));
    const dayList: ({ day: string } & Charged)[] = [];
    for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d = new Date(d.getTime() + 86_400_000)) {
      const key = d.toISOString().slice(0, 10);
      dayList.push(byDay.get(key) ?? { day: key, tokens: '0', simulations: '0' });
    }
    return {
      from, to, timeZone, days: dayList,
      subjects: subjects.rows as DeveloperCreditRows['subjects'],
      people: people.rows as DeveloperCreditRows['people'],
      requests,
    };
  },
};

/** Whose developer charges (ENG-726): one person's or everyone's, one credential's or sign-in's or all. */
export interface DeveloperCreditScope {
  organisationId: string;
  membershipId: string | null;
  credentialId?: string | undefined;
  grantId?: string | undefined;
}

/** numeric sums as text. */
interface Charged { tokens: string; simulations: string }

export interface DeveloperCreditRows {
  from: string;
  to: string;
  timeZone: string;
  days: ({ day: string } & Charged)[];
  subjects: ({ credentialId: string | null; grantId: string | null; membershipId: string } & Charged)[];
  people: ({ membershipId: string } & Charged)[];
  requests: ({ correlationId: string } & Charged)[];
}

const CHARGED = `coalesce(sum(t.weight) filter (where t.pool = 'tokens'), 0)::text as tokens,
              coalesce(sum(t.weight) filter (where t.pool = 'simulations'), 0)::text as simulations`;
const DEVELOPER_JOINS = `left join iam.developer_credentials c on c.organisation_id = t.organisation_id and c.id = t.developer_credential_id
         left join iam.oauth_grants g on g.organisation_id = t.organisation_id and g.id = t.oauth_grant_id`;

/** The terms of a scope, from $2 on ($1 is the organisation); only rows charged from code. */
function developerTerms(scope: DeveloperCreditScope, params: unknown[]): string[] {
  const terms = ['t.organisation_id = $1', '(t.developer_credential_id is not null or t.oauth_grant_id is not null)'];
  const add = (term: (n: string) => string, value: unknown): void => {
    params.push(value);
    terms.push(term(`$${params.length}`));
  };
  if (scope.membershipId !== null) add((n) => `coalesce(c.membership_id, g.membership_id) = ${n}`, scope.membershipId);
  if (scope.credentialId !== undefined) add((n) => `t.developer_credential_id = ${n}`, scope.credentialId);
  if (scope.grantId !== undefined) add((n) => `t.oauth_grant_id = ${n}`, scope.grantId);
  return terms;
}

export interface EngagementTotal {
  operation: TokenTransaction['operation'];
  pool: TokenTransaction['pool'];
  source: TokenTransaction['source'];
  /** numeric as text. */
  units: string;
  charges: number;
}
