// Data access for ontology.link_types, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  linkTypeTable,
  type LinkType,
  type LinkTypeChanges,
  type NewLinkType,
} from '../../models/ontology/linkType.model.ts';

export const linkTypeRepo = {
  insert(db: Queryable, row: NewLinkType): Promise<LinkType> {
    return insertRow(db, linkTypeTable, row);
  },

  findById(db: Queryable, id: LinkType['id']): Promise<LinkType | undefined> {
    return findRow(db, linkTypeTable, { id });
  },

  findByApiName(
    db: Queryable,
    key: Pick<LinkType, 'organisationId' | 'apiName'>,
  ): Promise<LinkType | undefined> {
    return findRow(db, linkTypeTable, key);
  },

  update(db: Queryable, id: LinkType['id'], changes: LinkTypeChanges): Promise<LinkType | undefined> {
    return updateRow(db, linkTypeTable, { id }, changes);
  },

  /** Every name the organisation's link types hold, on main or on a branch. */
  async apiNames(db: Queryable, organisationId: LinkType['organisationId']): Promise<string[]> {
    const { rows } = await db.query<{ api_name: string }>('select api_name from ontology.link_types where organisation_id = $1', [organisationId]);
    return rows.map((r) => r.api_name);
  },
};
