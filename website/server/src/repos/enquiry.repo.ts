// The enquiries table: the only place its SQL lives. Kept in Postgres when the server runs hosted (a container's own disk
// does not survive a restart or a redeploy), in SQLite on a person's machine and in tests; one interface over both.

import type { Pool } from '../infra/postgres.infra.ts';
import type { Database } from '../infra/sqlite.infra.ts';
import type { Enquiry, Interest } from '../models/enquiry.model.ts';
import { enquiryRow } from '../schemas/enquiry.schema.ts';

export interface NewEnquiry {
  id: string;
  receivedAt: string;
  name: string;
  email: string;
  company: string;
  role: string | null;
  interest: Interest;
  message: string | null;
  industry: string | null;
}

export interface EnquiryRepo {
  insert(e: NewEnquiry): Promise<void>;
  find(id: string): Promise<Enquiry | undefined>;
  /** Not yet told to anyone, oldest first, under the attempt limit, received no later than `before`. */
  pendingNotification(maxAttempts: number, before: string, limit: number): Promise<Enquiry[]>;
  markNotified(id: string, at: string): Promise<void>;
  markFailed(id: string, kind: string): Promise<void>;
  recent(limit: number): Promise<Enquiry[]>;
  /** Enquiries from one address since a time: one address is not allowed to flood the inbox. */
  countFromEmailSince(email: string, at: string): Promise<number>;
  /** The privacy notice's retention (ENG-582): deletes every enquiry received before `before`; how many. */
  deleteReceivedBefore(before: string): Promise<number>;
}

const rows = (list: unknown[]): Enquiry[] => list.map((r) => enquiryRow.parse(r));

const SQL = {
  insert: 'insert into enquiries (id, received_at, name, email, company, role, interest, message, industry) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  byId: 'select * from enquiries where id = ?',
  pending: 'select * from enquiries where notified_at is null and notify_attempts < ? and received_at <= ? order by received_at limit ?',
  notified: 'update enquiries set notified_at = ?, notify_attempts = notify_attempts + 1, last_error = null where id = ?',
  failed: 'update enquiries set notify_attempts = notify_attempts + 1, last_error = ? where id = ?',
  recent: 'select * from enquiries order by received_at desc limit ?',
  since: 'select count(*) as n from enquiries where lower(email) = lower(?) and received_at >= ?',
  expired: 'delete from enquiries where received_at < ?',
} as const;

/** The same statement with Postgres's numbered parameters. */
const numbered = (sql: string): string => {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
};

export function createEnquiryRepo(db: Database): EnquiryRepo {
  const s = Object.fromEntries(Object.entries(SQL).map(([k, sql]) => [k, db.prepare(sql)])) as Record<keyof typeof SQL, ReturnType<Database['prepare']>>;
  return {
    async insert(e) {
      s.insert.run(e.id, e.receivedAt, e.name, e.email, e.company, e.role, e.interest, e.message, e.industry);
    },
    async find(id) {
      const row = s.byId.get(id);
      return row === undefined ? undefined : enquiryRow.parse(row);
    },
    async pendingNotification(maxAttempts, before, limit) {
      return rows(s.pending.all(maxAttempts, before, limit));
    },
    async markNotified(id, at) {
      s.notified.run(at, id);
    },
    async markFailed(id, kind) {
      s.failed.run(kind.slice(0, 200), id);
    },
    async recent(limit) {
      return rows(s.recent.all(limit));
    },
    async countFromEmailSince(email, at) {
      return Number((s.since.get(email, at) as { n: number }).n);
    },
    async deleteReceivedBefore(before) {
      return Number(s.expired.run(before).changes);
    },
  };
}

export function createPostgresEnquiryRepo(pool: Pool): EnquiryRepo {
  const q = async (sql: keyof typeof SQL, values: unknown[]) => (await pool.query(numbered(SQL[sql]), values)).rows as unknown[];
  return {
    async insert(e) {
      await q('insert', [e.id, e.receivedAt, e.name, e.email, e.company, e.role, e.interest, e.message, e.industry]);
    },
    async find(id) {
      const [row] = await q('byId', [id]);
      return row === undefined ? undefined : enquiryRow.parse(row);
    },
    async pendingNotification(maxAttempts, before, limit) {
      return rows(await q('pending', [maxAttempts, before, limit]));
    },
    async markNotified(id, at) {
      await q('notified', [at, id]);
    },
    async markFailed(id, kind) {
      await q('failed', [kind.slice(0, 200), id]);
    },
    async recent(limit) {
      return rows(await q('recent', [limit]));
    },
    async countFromEmailSince(email, at) {
      const [row] = await q('since', [email, at]);
      return Number((row as { n: string | number }).n);
    },
    async deleteReceivedBefore(before) {
      return (await pool.query(numbered(SQL.expired), [before])).rowCount ?? 0;
    },
  };
}
