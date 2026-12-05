// Data access for workspace.personal_providers, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  personalProviderTable,
  type NewPersonalProvider,
  type PersonalProvider,
  type PersonalProviderPrimaryKey,
} from '../../models/workspace/personalProvider.model.ts';

export const personalProviderRepo = {
  insert(db: Queryable, row: NewPersonalProvider): Promise<PersonalProvider> {
    return insertRow(db, personalProviderTable, row);
  },

  findByKey(db: Queryable, key: PersonalProviderPrimaryKey): Promise<PersonalProvider | undefined> {
    return findRow(db, personalProviderTable, key);
  },

  remove(db: Queryable, key: PersonalProviderPrimaryKey): Promise<boolean> {
    return deleteRow(db, personalProviderTable, key);
  },

  /** Every provider allowed in the organisation (under RLS). */
  async list(db: Queryable): Promise<PersonalProvider[]> {
    const { rows } = await db.query(`select ${personalProviderTable.select} from workspace.personal_providers order by connector_slug`);
    return rows as PersonalProvider[];
  },
};
