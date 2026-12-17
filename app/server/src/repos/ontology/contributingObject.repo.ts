// Data access for ontology.contributing_objects, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  contributingObjectTable,
  type ContributingObject,
  type NewContributingObject,
} from '../../models/ontology/contributingObject.model.ts';

export const contributingObjectRepo = {
  insert(db: Queryable, row: NewContributingObject): Promise<ContributingObject> {
    return insertRow(db, contributingObjectTable, row);
  },

  findById(db: Queryable, id: ContributingObject['id']): Promise<ContributingObject | undefined> {
    return findRow(db, contributingObjectTable, { id });
  },

  findByObjectTypeVersionIdAndConnectionIdAndSourceObject(
    db: Queryable,
    key: Pick<ContributingObject, 'organisationId' | 'objectTypeVersionId' | 'connectionId' | 'sourceObject'>,
  ): Promise<ContributingObject | undefined> {
    return findRow(db, contributingObjectTable, key);
  },

  /** D379: the source objects of a connection that some object type reads already, applied or not. */
  /** The connector version a connection's source object is read through now (its latest type version's), if it feeds a type. */
  async connectorVersionOf(db: Queryable, connectionId: string, sourceObject: string): Promise<string | undefined> {
    const { rows } = await db.query<{ connector_version: string }>(
      'select connector_version from ontology.contributing_objects where connection_id = $1 and source_object = $2 order by created_at desc limit 1',
      [connectionId, sourceObject]);
    return rows[0]?.connector_version;
  },

  async sourceObjectsOf(db: Queryable, connectionId: string): Promise<string[]> {
    const { rows } = await db.query<{ source_object: string }>(
      'select distinct source_object from ontology.contributing_objects where connection_id = $1', [connectionId]);
    return rows.map((r) => r.source_object);
  },

  /** The rows of these object type versions. */
  async listForVersions(db: Queryable, typeVersionIds: readonly string[]): Promise<ContributingObject[]> {
    if (typeVersionIds.length === 0) return [];
    const { rows } = await db.query(
      `select ${contributingObjectTable.select} from ontology.contributing_objects where object_type_version_id = any($1::uuid[])`, [typeVersionIds]);
    return rows as ContributingObject[];
  },
};
