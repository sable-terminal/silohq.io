// Data access for workspace.block_versions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app, insert only: a version is never changed (ENG-622).
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  blockVersionTable,
  type BlockVersion,
  type BlockVersionPrimaryKey,
  type NewBlockVersion,
} from '../../models/workspace/blockVersion.model.ts';

export const blockVersionRepo = {
  insert(db: Queryable, row: NewBlockVersion): Promise<BlockVersion> {
    return insertRow(db, blockVersionTable, row);
  },

  findByKey(db: Queryable, key: BlockVersionPrimaryKey): Promise<BlockVersion | undefined> {
    return findRow(db, blockVersionTable, key);
  },

  /** The current version of each of the organisation's blocks not archived. */
  async listCurrent(db: Queryable): Promise<BlockVersion[]> {
    const { rows } = await db.query(
      `select ${blockVersionTable.select.split(', ').map((c) => `v.${c}`).join(', ')} from workspace.block_versions v
       join workspace.blocks b on b.organisation_id = v.organisation_id and b.id = v.block_id and b.version = v.version
       where b.archived_at is null`);
    return rows as BlockVersion[];
  },

  /** A block's versions, newest first. */
  async listFor(db: Queryable, blockId: string, limit = 200): Promise<BlockVersion[]> {
    const { rows } = await db.query(`select ${blockVersionTable.select} from workspace.block_versions where block_id = $1 order by version desc limit $2`, [blockId, limit]);
    return rows as BlockVersion[];
  },
};
