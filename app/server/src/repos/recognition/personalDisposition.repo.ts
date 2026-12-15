// Data access for recognition.personal_dispositions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  personalDispositionTable,
  type NewPersonalDisposition,
  type PersonalDisposition,
  type PersonalDispositionChanges,
  type PersonalDispositionPrimaryKey,
} from '../../models/recognition/personalDisposition.model.ts';

export const personalDispositionRepo = {
  insert(db: Queryable, row: NewPersonalDisposition): Promise<PersonalDisposition> {
    return insertRow(db, personalDispositionTable, row);
  },

  findByKey(db: Queryable, key: PersonalDispositionPrimaryKey): Promise<PersonalDisposition | undefined> {
    return findRow(db, personalDispositionTable, key);
  },

  update(
    db: Queryable,
    key: PersonalDispositionPrimaryKey,
    changes: PersonalDispositionChanges,
  ): Promise<PersonalDisposition | undefined> {
    return updateRow(db, personalDispositionTable, key, changes);
  },

  remove(db: Queryable, key: PersonalDispositionPrimaryKey): Promise<boolean> {
    return deleteRow(db, personalDispositionTable, key);
  },

  /**
   * Records a decision; with ifNewer, only over an older one (a Lens carried over never undoes a later decision). ENG-609:
   * what was at stake when decided, and when one put off comes back (a date, sooner if it gets worse, or both).
   */
  async record(db: Queryable, row: {
    organisationId: string; membershipId: string; findingId: string; disposition: PersonalDisposition['disposition']; recordedAt: string;
    score?: number | null | undefined; deferUntil?: string | null | undefined; orWorse?: boolean | null | undefined;
  }, ifNewer = false): Promise<PersonalDisposition | undefined> {
    const deferred = row.disposition === 'deferred';
    const { rows } = await db.query(
      `insert into recognition.personal_dispositions (organisation_id, membership_id, finding_id, disposition, recorded_at, score, defer_until, defer_or_worse)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (organisation_id, membership_id, finding_id) do update set disposition = excluded.disposition, recorded_at = excluded.recorded_at,
         score = excluded.score, defer_until = excluded.defer_until, defer_or_worse = excluded.defer_or_worse
       ${ifNewer ? 'where recognition.personal_dispositions.recorded_at < excluded.recorded_at' : ''}
       returning ${personalDispositionTable.select}`,
      [row.organisationId, row.membershipId, row.findingId, row.disposition, row.recordedAt, row.score ?? null,
        deferred ? row.deferUntil ?? null : null, deferred ? row.orWorse ?? null : null]);
    return rows[0] as PersonalDisposition | undefined;
  },

  /** ENG-609: everyone's own decisions on one finding, to carry to the next run's finding about the same thing. */
  async listForFinding(db: Queryable, findingId: string): Promise<PersonalDisposition[]> {
    const { rows } = await db.query(
      `select ${personalDispositionTable.select} from recognition.personal_dispositions where finding_id = $1`, [findingId]);
    return rows as PersonalDisposition[];
  },

  /** A person's decisions on these findings. */
  async listFor(db: Queryable, membershipId: string, findingIds: readonly string[]): Promise<PersonalDisposition[]> {
    if (findingIds.length === 0) return [];
    const { rows } = await db.query(
      `select ${personalDispositionTable.select} from recognition.personal_dispositions where membership_id = $1 and finding_id = any($2::uuid[])`,
      [membershipId, findingIds]);
    return rows as PersonalDisposition[];
  },
};
