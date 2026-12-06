// The enquiries table: the only place its SQL lives.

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
}

const rows = (list: unknown[]): Enquiry[] => list.map((r) => enquiryRow.parse(r));

export function createEnquiryRepo(db: Database) {
  const insert = db.prepare(`insert into enquiries (id, received_at, name, email, company, role, interest, message)
    values (?, ?, ?, ?, ?, ?, ?, ?)`);
  const byId = db.prepare('select * from enquiries where id = ?');
  const pending = db.prepare('select * from enquiries where notified_at is null and notify_attempts < ? and received_at <= ? order by received_at limit ?');
  const notified = db.prepare('update enquiries set notified_at = ?, notify_attempts = notify_attempts + 1, last_error = null where id = ?');
  const failed = db.prepare('update enquiries set notify_attempts = notify_attempts + 1, last_error = ? where id = ?');
  const recent = db.prepare('select * from enquiries order by received_at desc limit ?');
  const since = db.prepare('select count(*) as n from enquiries where lower(email) = lower(?) and received_at >= ?');

  return {
    insert(e: NewEnquiry): void {
      insert.run(e.id, e.receivedAt, e.name, e.email, e.company, e.role, e.interest, e.message);
    },
    find(id: string): Enquiry | undefined {
      const row = byId.get(id);
      return row === undefined ? undefined : enquiryRow.parse(row);
    },
    /** Not yet told to anyone, oldest first, under the attempt limit, received no later than `before`. */
    pendingNotification(maxAttempts: number, before: string, limit: number): Enquiry[] {
      return rows(pending.all(maxAttempts, before, limit));
    },
    markNotified(id: string, at: string): void {
      notified.run(at, id);
    },
    markFailed(id: string, kind: string): void {
      failed.run(kind.slice(0, 200), id);
    },
    recent(limit: number): Enquiry[] {
      return rows(recent.all(limit));
    },
    /** Enquiries from one address since a time: one address is not allowed to flood the inbox. */
    countFromEmailSince(email: string, at: string): number {
      return Number((since.get(email, at) as { n: number }).n);
    },
  };
}

export type EnquiryRepo = ReturnType<typeof createEnquiryRepo>;
