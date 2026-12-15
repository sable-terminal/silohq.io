// Data access for workspace.block_runs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app, insert only (ENG-622: each run through the registry).
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import { blockRunTable, type BlockRun, type NewBlockRun } from '../../models/workspace/blockRun.model.ts';

export const blockRunRepo = {
  insert(db: Queryable, row: NewBlockRun): Promise<BlockRun> {
    return insertRow(db, blockRunTable, row);
  },

  findById(db: Queryable, id: BlockRun['id']): Promise<BlockRun | undefined> {
    return findRow(db, blockRunTable, { id });
  },

  /** Each block's last test run, by its name. */
  async lastTests(db: Queryable): Promise<BlockRun[]> {
    const { rows } = await db.query(
      `select distinct on (block_ref) ${blockRunTable.select} from workspace.block_runs where purpose = 'test' order by block_ref, started_at desc`);
    return rows as BlockRun[];
  },

  /** A block's runs, newest first; only its test runs when asked. */
  async listFor(db: Queryable, blockRef: string, options: { purpose?: 'run' | 'test'; version?: number; limit?: number } = {}): Promise<BlockRun[]> {
    const { rows } = await db.query(
      `select ${blockRunTable.select} from workspace.block_runs where block_ref = $1 and ($2::text is null or purpose = $2) and ($3::int is null or version = $3)
       order by started_at desc limit $4`, [blockRef, options.purpose ?? null, options.version ?? null, options.limit ?? 50]);
    return rows as BlockRun[];
  },
};
