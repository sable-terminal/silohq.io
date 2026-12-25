// The consultations table: the only place its SQL lives. Postgres hosted, SQLite on a person's machine and in tests; one
// interface over both, as the enquiries table's.

import type { Pool } from '../infra/postgres.infra.ts';
import type { Database } from '../infra/sqlite.infra.ts';
import type { Consultation } from '../models/consultation.model.ts';
import { consultationRow } from '../schemas/consultation.schema.ts';

export interface NewConsultation {
  id: string;
  receivedAt: string;
  name: string;
  email: string;
  company: string;
  jobTitle: string;
  topic: string;
  message: string;
  industry: string | null;
  originPage: string | null;
  campaign: string | null;
  marketingConsent: boolean;
  attendeeTimeZone: string;
  startAt: string;
}

export interface Confirmed {
  providerUid: string;
  hostKey: string;
  startAt: string;
  endAt: string;
  status: 'booked' | 'unconfirmed';
  hostName: string | null;
  hostEmail: string | null;
  at: string;
}

export interface ConsultationRepo {
  /** Holds the address while the provider is asked. False: the address already has a consultation that is not cancelled. */
  reserve(c: NewConsultation): Promise<boolean>;
  confirm(id: string, booking: Confirmed): Promise<void>;
  /** Lets a hold go, where the provider did not take the booking. */
  release(id: string): Promise<void>;
  find(id: string): Promise<Consultation | undefined>;
  findByUid(uid: string): Promise<Consultation | undefined>;
  /** True where a consultation had that booking. */
  cancelByUid(uid: string, at: string): Promise<boolean>;
  rescheduleByUid(previousUid: string, uid: string, startAt: string, endAt: string, at: string): Promise<boolean>;
  /** Consultations with a host, not cancelled, received since a time: how consultations are shared between hosts. */
  countForHostSince(hostKey: string, since: string): Promise<number>;
  /** Taken by the provider, not yet told to the team, under the attempt limit, received no later than `before`. */
  pendingNotification(maxAttempts: number, before: string, limit: number): Promise<Consultation[]>;
  markNotified(id: string, at: string): Promise<void>;
  markFailed(id: string, kind: string): Promise<void>;
  recent(limit: number): Promise<Consultation[]>;
  /**
   * The privacy notice's retention (ENG-582): deletes every consultation whose last contact, the later of its last change
   * and its meeting, was before `before`; how many. One being reserved is left to its own flow.
   */
  deleteLastContactBefore(before: string): Promise<number>;
}

const rows = (list: unknown[]): Consultation[] => list.map((r) => consultationRow.parse(r));

/** A second consultation for one address: the unique index refused it, in SQLite's words or Postgres's code. */
const isTaken = (error: unknown): boolean =>
  (error as { code?: string }).code === '23505' || /UNIQUE constraint failed/.test((error as Error).message ?? '');

const SQL = {
  reserve: `insert into consultations (id, received_at, name, email, company, job_title, topic, message, industry, origin_page, campaign,
    marketing_consent, attendee_time_zone, start_at, status, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserving', ?)`,
  confirm: 'update consultations set provider_uid = ?, host_key = ?, start_at = ?, end_at = ?, status = ?, host_name = ?, host_email = ?, updated_at = ? where id = ?',
  forHost: "select count(*) as n from consultations where host_key = ? and status <> 'cancelled' and received_at >= ?",
  release: "delete from consultations where id = ? and status = 'reserving'",
  byId: 'select * from consultations where id = ?',
  byUid: 'select * from consultations where provider_uid = ?',
  cancel: "update consultations set status = 'cancelled', updated_at = ? where provider_uid = ?",
  reschedule: "update consultations set provider_uid = ?, start_at = ?, end_at = ?, status = 'rescheduled', updated_at = ? where provider_uid = ?",
  pending: `select * from consultations where status in ('booked', 'rescheduled', 'unconfirmed') and notified_at is null and notify_attempts < ?
    and received_at <= ? order by received_at limit ?`,
  notified: 'update consultations set notified_at = ?, notify_attempts = notify_attempts + 1, last_error = null where id = ?',
  failed: 'update consultations set notify_attempts = notify_attempts + 1, last_error = ? where id = ?',
  recent: 'select * from consultations order by received_at desc limit ?',
  expired: "delete from consultations where status <> 'reserving' and (case when start_at > updated_at then start_at else updated_at end) < ?",
} as const;

const numbered = (sql: string): string => {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
};

const reserveValues = (c: NewConsultation) => [c.id, c.receivedAt, c.name, c.email, c.company, c.jobTitle, c.topic, c.message, c.industry,
  c.originPage, c.campaign, c.marketingConsent ? 1 : 0, c.attendeeTimeZone, c.startAt, c.receivedAt];
const confirmValues = (id: string, b: Confirmed) => [b.providerUid, b.hostKey, b.startAt, b.endAt, b.status, b.hostName, b.hostEmail, b.at, id];

export function createConsultationRepo(db: Database): ConsultationRepo {
  const s = Object.fromEntries(Object.entries(SQL).map(([k, sql]) => [k, db.prepare(sql)])) as Record<keyof typeof SQL, ReturnType<Database['prepare']>>;
  return {
    async reserve(c) {
      try {
        s.reserve.run(...reserveValues(c));
        return true;
      } catch (error) {
        if (isTaken(error)) return false;
        throw error;
      }
    },
    async confirm(id, b) { s.confirm.run(...confirmValues(id, b)); },
    async release(id) { s.release.run(id); },
    async find(id) {
      const row = s.byId.get(id);
      return row === undefined ? undefined : consultationRow.parse(row);
    },
    async findByUid(uid) {
      const row = s.byUid.get(uid);
      return row === undefined ? undefined : consultationRow.parse(row);
    },
    async cancelByUid(uid, at) { return Number(s.cancel.run(at, uid).changes) > 0; },
    async rescheduleByUid(previousUid, uid, startAt, endAt, at) { return Number(s.reschedule.run(uid, startAt, endAt, at, previousUid).changes) > 0; },
    async countForHostSince(hostKey, since) { return Number((s.forHost.get(hostKey, since) as { n: number }).n); },
    async pendingNotification(maxAttempts, before, limit) { return rows(s.pending.all(maxAttempts, before, limit)); },
    async markNotified(id, at) { s.notified.run(at, id); },
    async markFailed(id, kind) { s.failed.run(kind.slice(0, 200), id); },
    async recent(limit) { return rows(s.recent.all(limit)); },
    async deleteLastContactBefore(before) { return Number(s.expired.run(before).changes); },
  };
}

export function createPostgresConsultationRepo(pool: Pool): ConsultationRepo {
  const q = async (sql: keyof typeof SQL, values: unknown[]) => pool.query(numbered(SQL[sql]), values);
  return {
    async reserve(c) {
      try {
        await q('reserve', reserveValues(c));
        return true;
      } catch (error) {
        if (isTaken(error)) return false;
        throw error;
      }
    },
    async confirm(id, b) { await q('confirm', confirmValues(id, b)); },
    async release(id) { await q('release', [id]); },
    async find(id) {
      const [row] = (await q('byId', [id])).rows;
      return row === undefined ? undefined : consultationRow.parse(row);
    },
    async findByUid(uid) {
      const [row] = (await q('byUid', [uid])).rows;
      return row === undefined ? undefined : consultationRow.parse(row);
    },
    async cancelByUid(uid, at) { return ((await q('cancel', [at, uid])).rowCount ?? 0) > 0; },
    async rescheduleByUid(previousUid, uid, startAt, endAt, at) { return ((await q('reschedule', [uid, startAt, endAt, at, previousUid])).rowCount ?? 0) > 0; },
    async countForHostSince(hostKey, since) { return Number(((await q('forHost', [hostKey, since])).rows[0] as { n: string | number }).n); },
    async pendingNotification(maxAttempts, before, limit) { return rows((await q('pending', [maxAttempts, before, limit])).rows); },
    async markNotified(id, at) { await q('notified', [at, id]); },
    async markFailed(id, kind) { await q('failed', [kind.slice(0, 200), id]); },
    async recent(limit) { return rows((await q('recent', [limit])).rows); },
    async deleteLastContactBefore(before) { return (await q('expired', [before])).rowCount ?? 0; },
  };
}
