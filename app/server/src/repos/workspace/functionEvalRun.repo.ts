// Data access for workspace.function_eval_runs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  functionEvalRunTable,
  type FunctionEvalRun,
  type NewFunctionEvalRun,
} from '../../models/workspace/functionEvalRun.model.ts';

export const functionEvalRunRepo = {
  insert(db: Queryable, row: NewFunctionEvalRun): Promise<FunctionEvalRun> {
    return insertRow(db, functionEvalRunTable, row);
  },

  findById(db: Queryable, id: FunctionEvalRun['id']): Promise<FunctionEvalRun | undefined> {
    return findRow(db, functionEvalRunTable, { id });
  },

  /** An evaluation's runs, newest first. */
  async listFor(db: Queryable, evalId: string, limit: number): Promise<FunctionEvalRun[]> {
    const { rows } = await db.query(
      `select ${functionEvalRunTable.select} from workspace.function_eval_runs where eval_id = $1 order by started_at desc, id desc limit $2`, [evalId, limit]);
    return rows as FunctionEvalRun[];
  },
};
