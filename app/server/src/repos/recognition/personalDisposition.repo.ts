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

  /** Records a decision; with ifNewer, only over an older one (a Lens carried over never undoes a later decision). */
  async record(db: Queryable, row: { organisationId: string; membershipId: string; findingId: string; disposition: PersonalDisposition['disposition']; recordedAt: string },
    ifNewer = false): Promise<PersonalDisposition | undefined> {
    const { rows } = await db.query(
      `insert into recognition.personal_dispositions (organisation_id, membership_id, finding_id, disposition, recorded_at)
       values ($1, $2, $3, $4, $5)
       on conflict (organisation_id, membership_id, finding_id) do update set disposition = excluded.disposition, recorded_at = excluded.recorded_at
       ${ifNewer ? 'where recognition.personal_dispositions.recorded_at < excluded.recorded_at' : ''}
       returning ${personalDispositionTable.select}`, [row.organisationId, row.membershipId, row.findingId, row.disposition, row.recordedAt]);
    return rows[0] as PersonalDisposition | undefined;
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
