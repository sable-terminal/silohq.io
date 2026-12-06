// Data access for workspace.personal_sources, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  personalSourceTable,
  type NewPersonalSource,
  type PersonalSource,
  type PersonalSourceChanges,
} from '../../models/workspace/personalSource.model.ts';

export const personalSourceRepo = {
  insert(db: Queryable, row: NewPersonalSource): Promise<PersonalSource> {
    return insertRow(db, personalSourceTable, row);
  },

  findById(db: Queryable, id: PersonalSource['id']): Promise<PersonalSource | undefined> {
    return findRow(db, personalSourceTable, { id });
  },

  update(
    db: Queryable,
    id: PersonalSource['id'],
    changes: PersonalSourceChanges,
  ): Promise<PersonalSource | undefined> {
    return updateRow(db, personalSourceTable, { id }, changes);
  },

  /** A person's own, not removed, oldest first (the organisation is the request context's, under RLS). */
  /** Their own data now: neither removed nor given to the organisation. */
  async mine(db: Queryable, membershipId: string): Promise<PersonalSource[]> {
    const { rows } = await db.query(
      `select ${personalSourceTable.select} from workspace.personal_sources where membership_id = $1 and removed_at is null and given_at is null order by created_at, id`,
      [membershipId]);
    return rows as PersonalSource[];
  },

  /** As Your model lists them: theirs now, and those given to the organisation. */
  async listed(db: Queryable, membershipId: string): Promise<PersonalSource[]> {
    const { rows } = await db.query(
      `select ${personalSourceTable.select} from workspace.personal_sources where membership_id = $1 and removed_at is null order by created_at, id`, [membershipId]);
    return rows as PersonalSource[];
  },

  /** The source a declassification gives to the organisation. */
  async byGift(db: Queryable, declassificationId: string): Promise<PersonalSource | undefined> {
    const { rows } = await db.query(
      `select ${personalSourceTable.select} from workspace.personal_sources where give_declassification_id = $1`, [declassificationId]);
    return rows[0] as PersonalSource | undefined;
  },
};
