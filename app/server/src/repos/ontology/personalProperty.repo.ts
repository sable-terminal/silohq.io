// Data access for ontology.personal_properties, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  personalPropertyTable,
  type NewPersonalProperty,
  type PersonalProperty,
  type PersonalPropertyChanges,
} from '../../models/ontology/personalProperty.model.ts';

export const personalPropertyRepo = {
  insert(db: Queryable, row: NewPersonalProperty): Promise<PersonalProperty> {
    return insertRow(db, personalPropertyTable, row);
  },

  findById(db: Queryable, id: PersonalProperty['id']): Promise<PersonalProperty | undefined> {
    return findRow(db, personalPropertyTable, { id });
  },

  findByMembershipIdAndObjectTypeIdAndApiName(
    db: Queryable,
    key: Pick<PersonalProperty, 'organisationId' | 'membershipId' | 'objectTypeId' | 'apiName'>,
  ): Promise<PersonalProperty | undefined> {
    return findRow(db, personalPropertyTable, key);
  },

  update(
    db: Queryable,
    id: PersonalProperty['id'],
    changes: PersonalPropertyChanges,
  ): Promise<PersonalProperty | undefined> {
    return updateRow(db, personalPropertyTable, { id }, changes);
  },

  remove(db: Queryable, id: PersonalProperty['id']): Promise<boolean> {
    return deleteRow(db, personalPropertyTable, { id });
  },

  /** A person's own, oldest first (the organisation is the request context's, under RLS). */
  async mine(db: Queryable, membershipId: string): Promise<PersonalProperty[]> {
    const { rows } = await db.query(
      `select ${personalPropertyTable.select} from ontology.personal_properties where membership_id = $1 order by created_at, id`, [membershipId]);
    return rows as PersonalProperty[];
  },
};
