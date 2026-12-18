// Data access for fleet.schema_packs, in plain SQL through base.repo.ts; no ORM.
// Read by directory_reader, fleet_writer; written by fleet_writer.
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  schemaPackTable,
  type NewSchemaPack,
  type SchemaPack,
  type SchemaPackChanges,
} from '../../models/fleet/schemaPack.model.ts';

export const schemaPackRepo = {
  insert(db: Queryable, row: NewSchemaPack): Promise<SchemaPack> {
    return insertRow(db, schemaPackTable, row);
  },

  findById(db: Queryable, id: SchemaPack['id']): Promise<SchemaPack | undefined> {
    return findRow(db, schemaPackTable, { id });
  },

  update(db: Queryable, id: SchemaPack['id'], changes: SchemaPackChanges): Promise<SchemaPack | undefined> {
    return updateRow(db, schemaPackTable, { id }, changes);
  },

  async listAll(db: Queryable): Promise<SchemaPack[]> {
    const { rows } = await db.query(`select ${schemaPackTable.select} from fleet.schema_packs order by lower(vendor), lower(product), created_at, id`);
    return rows as SchemaPack[];
  },

  /** What the cells install: reviewed and withdrawn packs, never drafts, in id order. */
  async listForCells(db: Queryable): Promise<SchemaPack[]> {
    const { rows } = await db.query(`select ${schemaPackTable.select} from fleet.schema_packs where status in ('reviewed', 'withdrawn') order by id`);
    return rows as SchemaPack[];
  },
};
