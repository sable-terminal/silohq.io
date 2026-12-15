// Data access for action.bulk_load_matches, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  bulkLoadMatchTable,
  type BulkLoadMatch,
  type BulkLoadMatchPrimaryKey,
  type NewBulkLoadMatch,
} from '../../models/action/bulkLoadMatch.model.ts';

export const bulkLoadMatchRepo = {
  insert(db: Queryable, row: NewBulkLoadMatch): Promise<BulkLoadMatch> {
    return insertRow(db, bulkLoadMatchTable, row);
  },

  findByKey(db: Queryable, key: BulkLoadMatchPrimaryKey): Promise<BulkLoadMatch | undefined> {
    return findRow(db, bulkLoadMatchTable, key);
  },

  remove(db: Queryable, key: BulkLoadMatchPrimaryKey): Promise<boolean> {
    return deleteRow(db, bulkLoadMatchTable, key);
  },

  /** ENG-559: a load's index emptied, to be read again from the target. */
  async clear(db: Queryable, loadId: string): Promise<void> {
    await db.query('delete from action.bulk_load_matches where load_id = $1', [loadId]);
  },

  /** ENG-559: target records by the Silo object each is; the first of two records of one object is kept. Returns how many were new. */
  async insertMany(db: Queryable, organisationId: string, loadId: string, pairs: readonly { siloObjectId: string; identifier: string }[]): Promise<number> {
    if (pairs.length === 0) return 0;
    const { rowCount } = await db.query(`insert into action.bulk_load_matches (organisation_id, load_id, silo_object_id, identifier)
      select $1, $2, o, i from unnest($3::uuid[], $4::text[]) as t(o, i)
      on conflict do nothing`, [organisationId, loadId, pairs.map((p) => p.siloObjectId), pairs.map((p) => p.identifier)]);
    return rowCount ?? 0;
  },

  /** ENG-559: the target's identifiers of these Silo objects, where the target holds them. */
  async lookup(db: Queryable, loadId: string, siloObjectIds: readonly string[]): Promise<Map<string, string>> {
    if (siloObjectIds.length === 0) return new Map();
    const { rows } = await db.query('select silo_object_id as "siloObjectId", identifier from action.bulk_load_matches where load_id = $1 and silo_object_id = any($2::uuid[])',
      [loadId, siloObjectIds]);
    return new Map((rows as { siloObjectId: string; identifier: string }[]).map((r) => [r.siloObjectId, r.identifier]));
  },
};
