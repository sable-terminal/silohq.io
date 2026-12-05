// Data access for ontology.personal_shares, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  personalShareTable,
  type NewPersonalShare,
  type PersonalShare,
  type PersonalShareChanges,
} from '../../models/ontology/personalShare.model.ts';

export const personalShareRepo = {
  insert(db: Queryable, row: NewPersonalShare): Promise<PersonalShare> {
    return insertRow(db, personalShareTable, row);
  },

  findById(db: Queryable, id: PersonalShare['id']): Promise<PersonalShare | undefined> {
    return findRow(db, personalShareTable, { id });
  },

  update(
    db: Queryable,
    id: PersonalShare['id'],
    changes: PersonalShareChanges,
  ): Promise<PersonalShare | undefined> {
    return updateRow(db, personalShareTable, { id }, changes);
  },

  /** Live shares a person made (the organisation is the request context's, under RLS). */
  async madeBy(db: Queryable, membershipId: string): Promise<PersonalShare[]> {
    const { rows } = await db.query(
      `select ${personalShareTable.select} from ontology.personal_shares where membership_id = $1 and revoked_at is null order by created_at, id`, [membershipId]);
    return rows as PersonalShare[];
  },

  /** Live shares made with a person. */
  async sharedWith(db: Queryable, membershipId: string): Promise<PersonalShare[]> {
    const { rows } = await db.query(
      `select ${personalShareTable.select} from ontology.personal_shares where shared_with = $1 and revoked_at is null order by created_at, id`, [membershipId]);
    return rows as PersonalShare[];
  },

  /** The live share of one element with one person, where there is one. */
  async live(db: Queryable, elementKind: PersonalShare['elementKind'], elementId: string, sharedWith: string): Promise<PersonalShare | undefined> {
    const { rows } = await db.query(
      `select ${personalShareTable.select} from ontology.personal_shares
        where element_kind = $1 and element_id = $2 and shared_with = $3 and revoked_at is null`, [elementKind, elementId, sharedWith]);
    return rows[0] as PersonalShare | undefined;
  },

  /** Every live share of an element (its removal ends them). */
  async ofElement(db: Queryable, elementKind: PersonalShare['elementKind'], elementId: string): Promise<PersonalShare[]> {
    const { rows } = await db.query(
      `select ${personalShareTable.select} from ontology.personal_shares where element_kind = $1 and element_id = $2 and revoked_at is null`, [elementKind, elementId]);
    return rows as PersonalShare[];
  },
};
