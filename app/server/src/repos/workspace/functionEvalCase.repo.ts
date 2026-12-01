// Data access for workspace.function_eval_cases, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  functionEvalCaseTable,
  type FunctionEvalCase,
  type FunctionEvalCaseChanges,
  type NewFunctionEvalCase,
} from '../../models/workspace/functionEvalCase.model.ts';

export const functionEvalCaseRepo = {
  insert(db: Queryable, row: NewFunctionEvalCase): Promise<FunctionEvalCase> {
    return insertRow(db, functionEvalCaseTable, row);
  },

  findById(db: Queryable, id: FunctionEvalCase['id']): Promise<FunctionEvalCase | undefined> {
    return findRow(db, functionEvalCaseTable, { id });
  },

  findByEvalIdAndTextHash(
    db: Queryable,
    key: Pick<FunctionEvalCase, 'organisationId' | 'evalId' | 'textHash'>,
  ): Promise<FunctionEvalCase | undefined> {
    return findRow(db, functionEvalCaseTable, key);
  },

  update(
    db: Queryable,
    id: FunctionEvalCase['id'],
    changes: FunctionEvalCaseChanges,
  ): Promise<FunctionEvalCase | undefined> {
    return updateRow(db, functionEvalCaseTable, { id }, changes);
  },

  remove(db: Queryable, id: FunctionEvalCase['id']): Promise<boolean> {
    return deleteRow(db, functionEvalCaseTable, { id });
  },

  /** An evaluation's cases, oldest first. */
  async listFor(db: Queryable, evalId: string): Promise<FunctionEvalCase[]> {
    const { rows } = await db.query(
      `select ${functionEvalCaseTable.select} from workspace.function_eval_cases where eval_id = $1 order by created_at, id`, [evalId]);
    return rows as FunctionEvalCase[];
  },

  async countFor(db: Queryable, evalId: string): Promise<number> {
    const { rows } = await db.query(`select count(*)::int as n from workspace.function_eval_cases where eval_id = $1`, [evalId]);
    return (rows[0] as { n: number }).n;
  },
};
