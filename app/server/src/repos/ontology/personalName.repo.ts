// Data access for ontology.personal_names, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  personalNameTable,
  type NewPersonalName,
  type PersonalName,
  type PersonalNameChanges,
} from '../../models/ontology/personalName.model.ts';

export const personalNameRepo = {
  insert(db: Queryable, row: NewPersonalName): Promise<PersonalName> {
    return insertRow(db, personalNameTable, row);
  },

  findById(db: Queryable, id: PersonalName['id']): Promise<PersonalName | undefined> {
    return findRow(db, personalNameTable, { id });
  },

  findByMembershipIdAndElementKindAndElementId(
    db: Queryable,
    key: Pick<PersonalName, 'organisationId' | 'membershipId' | 'elementKind' | 'elementId'>,
  ): Promise<PersonalName | undefined> {
    return findRow(db, personalNameTable, key);
  },

  update(
    db: Queryable,
    id: PersonalName['id'],
    changes: PersonalNameChanges,
  ): Promise<PersonalName | undefined> {
    return updateRow(db, personalNameTable, { id }, changes);
  },

  remove(db: Queryable, id: PersonalName['id']): Promise<boolean> {
    return deleteRow(db, personalNameTable, { id });
  },

  /** A person's own names, each kind in the order they were given. */
  async mine(db: Queryable, membershipId: string): Promise<PersonalName[]> {
    const { rows } = await db.query(
      `select ${personalNameTable.select} from ontology.personal_names where membership_id = $1 order by element_kind, created_at, id`, [membershipId]);
    return rows as PersonalName[];
  },
};
