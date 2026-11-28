// Data access for siloes.series_holdings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  seriesHoldingTable,
  type NewSeriesHolding,
  type SeriesHolding,
  type SeriesHoldingChanges,
  type SeriesHoldingPrimaryKey,
} from '../../models/siloes/seriesHolding.model.ts';

export const seriesHoldingRepo = {
  insert(db: Queryable, row: NewSeriesHolding): Promise<SeriesHolding> {
    return insertRow(db, seriesHoldingTable, row);
  },

  findByKey(db: Queryable, key: SeriesHoldingPrimaryKey): Promise<SeriesHolding | undefined> {
    return findRow(db, seriesHoldingTable, key);
  },

  update(
    db: Queryable,
    key: SeriesHoldingPrimaryKey,
    changes: SeriesHoldingChanges,
  ): Promise<SeriesHolding | undefined> {
    return updateRow(db, seriesHoldingTable, key, changes);
  },

  remove(db: Queryable, key: SeriesHoldingPrimaryKey): Promise<boolean> {
    return deleteRow(db, seriesHoldingTable, key);
  },

  /**
   * The Silo's rows for these series, made where missing and locked for this transaction, in key
   * order (so two appends never wait on each other crosswise): appends to a series take turns.
   */
  async lockForWrite(db: Queryable, organisationId: string, siloId: string, keys: readonly string[]): Promise<SeriesHolding[]> {
    const sorted = [...new Set(keys)].sort();
    await db.query(
      `insert into siloes.series_holdings (organisation_id, silo_id, series_key)
       select $1, $2, k from unnest($3::text[]) as k on conflict do nothing`, [organisationId, siloId, sorted]);
    const { rows } = await db.query(
      `select ${seriesHoldingTable.select} from siloes.series_holdings
       where organisation_id = $1 and silo_id = $2 and series_key = any($3::text[]) order by series_key for update`, [organisationId, siloId, sorted]);
    return rows as SeriesHolding[];
  },

  /** Bytes the Silo's raw files hold, for metering. */
  async bytesHeld(db: Queryable, siloId: string): Promise<bigint> {
    const { rows } = await db.query('select coalesce(sum(bytes), 0)::text as bytes from siloes.series_holdings where silo_id = $1', [siloId]);
    return BigInt((rows[0] as { bytes: string }).bytes);
  },

  /** How many series and points the Silo holds. */
  async totals(db: Queryable, siloId: string): Promise<{ series: number; points: number }> {
    const { rows } = await db.query(
      'select count(*)::int as series, coalesce(sum(points), 0)::text as points from siloes.series_holdings where silo_id = $1', [siloId]);
    const r = rows[0] as { series: number; points: string };
    return { series: r.series, points: Number(r.points) };
  },

  /** Every series of the Silo, for a sweep or a purge. */
  async listForSilo(db: Queryable, siloId: string): Promise<SeriesHolding[]> {
    const { rows } = await db.query(`select ${seriesHoldingTable.select} from siloes.series_holdings where silo_id = $1 order by series_key`, [siloId]);
    return rows as SeriesHolding[];
  },

  /** A purged Silo's rows. */
  async removeForSilo(db: Queryable, siloId: string): Promise<number> {
    const { rowCount } = await db.query('delete from siloes.series_holdings where silo_id = $1', [siloId]);
    return rowCount ?? 0;
  },
};
