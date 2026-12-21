// Data access for siloes.data_silo_statement_results, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { insertRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloStatementResultTable,
  type DataSiloStatementResult,
  type NewDataSiloStatementResult,
} from '../../models/siloes/dataSiloStatementResult.model.ts';

export const dataSiloStatementResultRepo = {
  insert(db: Queryable, row: NewDataSiloStatementResult): Promise<DataSiloStatementResult> {
    return insertRow(db, dataSiloStatementResultTable, row);
  },

  /** A statement's result while it is kept. */
  async findLive(db: Queryable, statementId: string, now: string): Promise<DataSiloStatementResult | undefined> {
    const { rows } = await db.query(
      `select ${dataSiloStatementResultTable.select} from siloes.data_silo_statement_results where statement_id = $1 and expires_at > $2`,
      [statementId, now]);
    return rows[0] as DataSiloStatementResult | undefined;
  },
};
