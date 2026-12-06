// Data access for ontology.personal_sets, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  personalSetTable,
  type NewPersonalSet,
  type PersonalSet,
  type PersonalSetChanges,
} from '../../models/ontology/personalSet.model.ts';

export const personalSetRepo = {
  insert(db: Queryable, row: NewPersonalSet): Promise<PersonalSet> {
    return insertRow(db, personalSetTable, row);
  },

  /** Proposed to the organisation (their own model): its proposal and the API name it would have there. */
  update(db: Queryable, id: PersonalSet['id'], changes: PersonalSetChanges): Promise<PersonalSet | undefined> {
    return updateRow(db, personalSetTable, { id }, changes);
  },

  findById(db: Queryable, id: PersonalSet['id']): Promise<PersonalSet | undefined> {
    return findRow(db, personalSetTable, { id });
  },

  findByMembershipIdAndObjectSetId(
    db: Queryable,
    key: Pick<PersonalSet, 'organisationId' | 'membershipId' | 'objectSetId'>,
  ): Promise<PersonalSet | undefined> {
    return findRow(db, personalSetTable, key);
  },

  remove(db: Queryable, id: PersonalSet['id']): Promise<boolean> {
    return deleteRow(db, personalSetTable, { id });
  },

  /** A person's, oldest first (the organisation is the request context's, under RLS). */
  async mine(db: Queryable, membershipId: string): Promise<PersonalSet[]> {
    const { rows } = await db.query(
      `select ${personalSetTable.select} from ontology.personal_sets where membership_id = $1 order by created_at, id`, [membershipId]);
    return rows as PersonalSet[];
  },

  /** Added once: a set already in the person's model stays as it is. */
  async addOnce(db: Queryable, row: { id: string; organisationId: string; membershipId: string; objectSetId: string }): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into ontology.personal_sets (id, organisation_id, membership_id, object_set_id) values ($1, $2, $3, $4)
       on conflict (organisation_id, membership_id, object_set_id) do nothing`, [row.id, row.organisationId, row.membershipId, row.objectSetId]);
    return (rowCount ?? 0) > 0;
  },
};
