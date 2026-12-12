// Data access for action.bulk_load_outcomes, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  bulkLoadOutcomeTable,
  type BulkLoadOutcome,
  type BulkLoadOutcomePrimaryKey,
  type NewBulkLoadOutcome,
} from '../../models/action/bulkLoadOutcome.model.ts';

export const bulkLoadOutcomeRepo = {
  insert(db: Queryable, row: NewBulkLoadOutcome): Promise<BulkLoadOutcome> {
    return insertRow(db, bulkLoadOutcomeTable, row);
  },

  findByKey(db: Queryable, key: BulkLoadOutcomePrimaryKey): Promise<BulkLoadOutcome | undefined> {
    return findRow(db, bulkLoadOutcomeTable, key);
  },

  remove(db: Queryable, key: BulkLoadOutcomePrimaryKey): Promise<boolean> {
    return deleteRow(db, bulkLoadOutcomeTable, key);
  },

  /** A page of a load's outcomes after a seq, of one kind or both (bulk_load_outcomes_kind, or the key). */
  async page(db: Queryable, loadId: string, options: { outcome?: 'failed' | 'unknown' | undefined; after: number; limit: number }): Promise<BulkLoadOutcome[]> {
    const { rows } = options.outcome === undefined
      ? await db.query(`select ${bulkLoadOutcomeTable.select} from action.bulk_load_outcomes where load_id = $1 and seq > $2 order by seq limit $3`,
        [loadId, options.after, options.limit])
      : await db.query(`select ${bulkLoadOutcomeTable.select} from action.bulk_load_outcomes where load_id = $1 and outcome = $2 and seq > $3 order by seq limit $4`,
        [loadId, options.outcome, options.after, options.limit]);
    return rows as BulkLoadOutcome[];
  },

  /** A page's outcomes kept, numbered on from the load's kept count; none past the bound. */
  async insertMany(db: Queryable, organisationId: string, loadId: string, from: number,
    rows: readonly { outcome: 'failed' | 'unknown'; identifier: string; reason: string | null }[]): Promise<number> {
    if (rows.length === 0) return 0;
    const { rowCount } = await db.query(`insert into action.bulk_load_outcomes (organisation_id, load_id, seq, outcome, identifier, reason)
      select $1, $2, $3 + n - 1, o, i, r from unnest($4::text[], $5::text[], $6::text[]) with ordinality as t(o, i, r, n)
      on conflict do nothing`,
    [organisationId, loadId, from, rows.map((r) => r.outcome), rows.map((r) => r.identifier), rows.map((r) => r.reason)]);
    return rowCount ?? 0;
  },
};
