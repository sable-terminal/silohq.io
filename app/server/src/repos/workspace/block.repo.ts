// Data access for workspace.blocks, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app (ENG-622: the organisation's blocks in the capability registry).
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  blockTable,
  type Block,
  type BlockChanges,
  type NewBlock,
} from '../../models/workspace/block.model.ts';

export const blockRepo = {
  insert(db: Queryable, row: NewBlock): Promise<Block> {
    return insertRow(db, blockTable, row);
  },

  findById(db: Queryable, id: Block['id']): Promise<Block | undefined> {
    return findRow(db, blockTable, { id });
  },

  update(db: Queryable, id: Block['id'], changes: BlockChanges): Promise<Block | undefined> {
    return updateRow(db, blockTable, { id }, changes);
  },

  /** The organisation's block of a name, if it has one now (ENG-622: names are unique among blocks not archived). */
  async findByName(db: Queryable, name: string): Promise<Block | undefined> {
    const { rows } = await db.query(`select ${blockTable.select} from workspace.blocks where name = $1 and archived_at is null`, [name]);
    return rows[0] as Block | undefined;
  },

  /** The organisation's blocks not archived, by name. */
  async listActive(db: Queryable, limit = 1000): Promise<Block[]> {
    const { rows } = await db.query(`select ${blockTable.select} from workspace.blocks where archived_at is null order by name limit $1`, [limit]);
    return rows as Block[];
  },
};
