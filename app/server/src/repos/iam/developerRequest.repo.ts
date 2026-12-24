// Data access for iam.developer_requests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  developerRequestTable,
  type DeveloperRequest,
  type DeveloperRequestPrimaryKey,
  type NewDeveloperRequest,
} from '../../models/iam/developerRequest.model.ts';

/** Whose requests (ENG-726): one person's or everyone's, one credential's or sign-in's or all. */
export interface DeveloperRequestScope {
  organisationId: string;
  membershipId: string | null;
  credentialId?: string | undefined;
  grantId?: string | undefined;
}

export interface DeveloperRequestFilter extends DeveloperRequestScope {
  route?: string | undefined;
  outcome?: 'succeeded' | 'failed' | undefined;
  status?: number | undefined;
  errorCode?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  before?: { occurredAt: string; id: string } | undefined;
  limit: number;
}

/** A request as the history shows it (ENG-726): with its credential's or signed-in tool's name and its person's. */
export interface DeveloperRequestView {
  id: string;
  credentialId: string | null;
  grantId: string | null;
  subjectName: string;
  membershipId: string;
  personName: string;
  route: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  status: number;
  errorCode: string | null;
  durationMs: number;
  correlationId: string;
  userAgent: string | null;
  occurredAt: string;
}

interface Counts { requests: number; failed: number }

/** The usage of a window (ENG-726): per day, per credential or sign-in, per person, per route and per error code. */
export interface DeveloperUsageRows {
  from: string;
  to: string;
  timeZone: string;
  days: ({ day: string } & Counts)[];
  subjects: ({ credentialId: string | null; grantId: string | null; subjectName: string; membershipId: string; personName: string; p95Ms: number; lastAt: string } & Counts)[];
  people: ({ membershipId: string; personName: string } & Counts)[];
  routes: ({ route: string } & Counts)[];
  errors: { errorCode: string; count: number }[];
}

/** The terms of a scope, from $2 on ($1 is the organisation). */
function scopeTerms(scope: DeveloperRequestScope, params: unknown[]): string[] {
  const terms = ['r.organisation_id = $1'];
  const add = (term: (n: string) => string, value: unknown): void => {
    params.push(value);
    terms.push(term(`$${params.length}`));
  };
  if (scope.membershipId !== null) add((n) => `r.membership_id = ${n}`, scope.membershipId);
  if (scope.credentialId !== undefined) add((n) => `r.credential_id = ${n}`, scope.credentialId);
  if (scope.grantId !== undefined) add((n) => `r.grant_id = ${n}`, scope.grantId);
  return terms;
}

const iso = (v: string | Date): string => new Date(v).toISOString();
const SUBJECT_JOINS = `left join iam.developer_credentials c on c.organisation_id = r.organisation_id and c.id = r.credential_id
         left join iam.oauth_grants g on g.organisation_id = r.organisation_id and g.id = r.grant_id
         left join iam.member_profiles p on p.membership_id = r.membership_id`;
const SUBJECT_NAME = `coalesce(c.name, g.client_name, '')`;
const PERSON_NAME = `coalesce(btrim(p.first_name || ' ' || p.last_name), '')`;

export const developerRequestRepo = {
  insert(db: Queryable, row: NewDeveloperRequest): Promise<DeveloperRequest> {
    return insertRow(db, developerRequestTable, row);
  },

  findByKey(db: Queryable, key: DeveloperRequestPrimaryKey): Promise<DeveloperRequest | undefined> {
    return findRow(db, developerRequestTable, key);
  },

  /** One organisation's batch of request rows in one statement (ENG-722): each a credential's or a grant's (ENG-723). */
  async insertMany(db: Queryable, rows: readonly NewDeveloperRequest[]): Promise<void> {
    if (rows.length === 0) return;
    const values: unknown[] = [];
    const tuples = rows.map((row, i) => {
      values.push(row.organisationId, row.credentialId ?? null, row.grantId ?? null, row.membershipId, row.route, row.method, row.status,
        row.errorCode ?? null, row.durationMs, row.correlationId, row.ipHash ?? null, row.userAgent ?? null, row.occurredAt);
      const at = i * 13;
      return `(${Array.from({ length: 13 }, (_, k) => `$${at + k + 1}`).join(', ')})`;
    });
    await db.query(
      `insert into iam.developer_requests (organisation_id, credential_id, grant_id, membership_id, route, method, status, error_code,
         duration_ms, correlation_id, ip_hash, user_agent, occurred_at) values ${tuples.join(', ')}`, values);
  },

  /** A page of the history, newest first (ENG-726); within the 90 days kept, so old partitions are not read. */
  async page(db: Queryable, filter: DeveloperRequestFilter): Promise<DeveloperRequestView[]> {
    const params: unknown[] = [filter.organisationId];
    const terms = scopeTerms(filter, params);
    const add = (term: (n: string) => string, value: unknown): void => {
      params.push(value);
      terms.push(term(`$${params.length}`));
    };
    terms.push(`r.occurred_at >= now() - interval '90 days'`);
    if (filter.route !== undefined) add((n) => `r.route = ${n}`, filter.route);
    if (filter.outcome === 'succeeded') terms.push('r.status < 400');
    if (filter.outcome === 'failed') terms.push('r.status >= 400');
    if (filter.status !== undefined) add((n) => `r.status = ${n}`, filter.status);
    if (filter.errorCode !== undefined) add((n) => `r.error_code = ${n}`, filter.errorCode);
    if (filter.from !== undefined) add((n) => `r.occurred_at >= ${n}`, filter.from);
    if (filter.to !== undefined) add((n) => `r.occurred_at < ${n}`, filter.to);
    if (filter.before !== undefined) {
      params.push(filter.before.occurredAt, filter.before.id);
      terms.push(`(r.occurred_at, r.id) < ($${params.length - 1}::timestamptz, $${params.length}::bigint)`);
    }
    params.push(filter.limit);
    const { rows } = await db.query(
      `select r.id::text as id, r.credential_id as "credentialId", r.grant_id as "grantId", ${SUBJECT_NAME} as "subjectName",
              r.membership_id as "membershipId", ${PERSON_NAME} as "personName", r.route, r.method, r.status, r.error_code as "errorCode",
              r.duration_ms as "durationMs", r.correlation_id as "correlationId", r.user_agent as "userAgent", r.occurred_at as "occurredAt"
         from iam.developer_requests r
         ${SUBJECT_JOINS}
        where ${terms.join(' and ')}
        order by r.occurred_at desc, r.id desc
        limit $${params.length}`, params);
    return (rows as DeveloperRequestView[]).map((row) => ({ ...row, occurredAt: iso(row.occurredAt) }));
  },

  /** The usage of the last days in the organisation's calendar, today included (ENG-726). */
  async usage(db: Queryable, scope: DeveloperRequestScope, days: number): Promise<DeveloperUsageRows> {
    const { rows: [window] } = await db.query(
      `select o.calendar_time_zone as "timeZone",
              to_char((now() at time zone o.calendar_time_zone)::date - ($2::int - 1), 'YYYY-MM-DD') as "from",
              to_char((now() at time zone o.calendar_time_zone)::date, 'YYYY-MM-DD') as "to",
              ((now() at time zone o.calendar_time_zone)::date - ($2::int - 1))::timestamp at time zone o.calendar_time_zone as "since"
         from iam.organisations o where o.id = $1`, [scope.organisationId, days]);
    const { timeZone, from, to, since } = window as { timeZone: string; from: string; to: string; since: Date };
    const params: unknown[] = [scope.organisationId];
    const terms = scopeTerms(scope, params);
    params.push(since);
    terms.push(`r.occurred_at >= $${params.length}`);
    const where = terms.join(' and ');
    const tz = params.push(timeZone);
    const counted = `count(*)::int as requests, (count(*) filter (where r.status >= 400))::int as failed`;
    const daily = await db.query(
      `select to_char((r.occurred_at at time zone $${tz})::date, 'YYYY-MM-DD') as day, ${counted}
         from iam.developer_requests r where ${where} group by 1`, params);
    const withoutZone = params.slice(0, -1);
    const subjects = await db.query(
      `select r.credential_id as "credentialId", r.grant_id as "grantId", min(${SUBJECT_NAME}) as "subjectName", r.membership_id as "membershipId",
              min(${PERSON_NAME}) as "personName", ${counted},
              round(percentile_cont(0.95) within group (order by r.duration_ms))::int as "p95Ms", max(r.occurred_at) as "lastAt"
         from iam.developer_requests r
         ${SUBJECT_JOINS}
        where ${where}
        group by r.credential_id, r.grant_id, r.membership_id
        order by requests desc, "lastAt" desc
        limit 500`, withoutZone);
    const people = await db.query(
      `select r.membership_id as "membershipId", min(${PERSON_NAME}) as "personName", ${counted}
         from iam.developer_requests r
         left join iam.member_profiles p on p.membership_id = r.membership_id
        where ${where}
        group by r.membership_id
        order by requests desc
        limit 500`, withoutZone);
    const routes = await db.query(
      `select r.route, ${counted} from iam.developer_requests r where ${where} group by r.route order by requests desc, r.route limit 10`, withoutZone);
    const errors = await db.query(
      `select r.error_code as "errorCode", count(*)::int as count from iam.developer_requests r
        where ${where} and r.error_code is not null group by r.error_code order by count desc, r.error_code limit 10`, withoutZone);
    const byDay = new Map((daily.rows as ({ day: string } & Counts)[]).map((row) => [row.day, row]));
    const dayList: ({ day: string } & Counts)[] = [];
    for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d = new Date(d.getTime() + 86_400_000)) {
      const key = d.toISOString().slice(0, 10);
      dayList.push(byDay.get(key) ?? { day: key, requests: 0, failed: 0 });
    }
    return {
      from, to, timeZone, days: dayList,
      subjects: (subjects.rows as DeveloperUsageRows['subjects']).map((row) => ({ ...row, lastAt: iso(row.lastAt) })),
      people: people.rows as DeveloperUsageRows['people'],
      routes: routes.rows as DeveloperUsageRows['routes'],
      errors: errors.rows as DeveloperUsageRows['errors'],
    };
  },
};
