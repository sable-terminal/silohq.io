// Data access for ontology.field_fingerprint_sets, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fieldFingerprintSetTable,
  type FieldFingerprintSet,
  type FieldFingerprintSetPrimaryKey,
  type NewFieldFingerprintSet,
} from '../../models/ontology/fieldFingerprintSet.model.ts';

export const fieldFingerprintSetRepo = {
  insert(db: Queryable, row: NewFieldFingerprintSet): Promise<FieldFingerprintSet> {
    return insertRow(db, fieldFingerprintSetTable, row);
  },

  findByKey(db: Queryable, key: FieldFingerprintSetPrimaryKey): Promise<FieldFingerprintSet | undefined> {
    return findRow(db, fieldFingerprintSetTable, key);
  },

  remove(db: Queryable, key: FieldFingerprintSetPrimaryKey): Promise<boolean> {
    return deleteRow(db, fieldFingerprintSetTable, key);
  },

  /** A connection's index removed whole (its fingerprints with it), before it is indexed again. */
  async removeForConnection(db: Queryable, connectionId: string): Promise<number> {
    const { rowCount } = await db.query('delete from ontology.field_fingerprint_sets where connection_id = $1', [connectionId]);
    return rowCount ?? 0;
  },

  /** The connections indexed, each with the key version its fingerprints were made under. */
  async indexedConnections(db: Queryable): Promise<{ connectionId: string; hmacKeyVersionId: string }[]> {
    const { rows } = await db.query(
      `select distinct connection_id as "connectionId", hmac_key_version_id as "hmacKeyVersionId" from ontology.field_fingerprint_sets`);
    return rows as { connectionId: string; hmacKeyVersionId: string }[];
  },

  /** The fields indexed for these connections. */
  async forConnections(db: Queryable, connectionIds: readonly string[]): Promise<FieldFingerprintSet[]> {
    const { rows } = await db.query(`select ${fieldFingerprintSetTable.select} from ontology.field_fingerprint_sets where connection_id = any($1::uuid[])`, [connectionIds]);
    return rows as FieldFingerprintSet[];
  },
};
