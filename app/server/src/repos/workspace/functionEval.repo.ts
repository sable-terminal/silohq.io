// Data access for workspace.function_evals, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  functionEvalTable,
  type FunctionEval,
  type FunctionEvalChanges,
  type NewFunctionEval,
} from '../../models/workspace/functionEval.model.ts';

export const functionEvalRepo = {
  insert(db: Queryable, row: NewFunctionEval): Promise<FunctionEval> {
    return insertRow(db, functionEvalTable, row);
  },

  findById(db: Queryable, id: FunctionEval['id']): Promise<FunctionEval | undefined> {
    return findRow(db, functionEvalTable, { id });
  },

  update(
    db: Queryable,
    id: FunctionEval['id'],
    changes: FunctionEvalChanges,
  ): Promise<FunctionEval | undefined> {
    return updateRow(db, functionEvalTable, { id }, changes);
  },

  /** A person's evaluations not archived, newest first; of one function where given. */
  async listMine(db: Queryable, ownerMembershipId: string, functionId: string | undefined, limit: number): Promise<FunctionEval[]> {
    const { rows } = await db.query(
      `select ${functionEvalTable.select} from workspace.function_evals
        where owner_membership_id = $1 and archived_at is null and ($2::uuid is null or function_id = $2)
        order by updated_at desc, id desc limit $3`,
      [ownerMembershipId, functionId ?? null, limit]);
    return rows as FunctionEval[];
  },

  /** Locked for a change to it or its cases. */
  async findForUpdate(db: Queryable, id: string): Promise<FunctionEval | undefined> {
    const { rows } = await db.query(`select ${functionEvalTable.select} from workspace.function_evals where id = $1 for update`, [id]);
    return rows[0] as FunctionEval | undefined;
  },
};
