// Data access for workspace.usage_counts, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  usageCountTable,
  type NewUsageCount,
  type UsageCount,
  type UsageCountChanges,
  type UsageCountPrimaryKey,
} from '../../models/workspace/usageCount.model.ts';

export const usageCountRepo = {
  insert(db: Queryable, row: NewUsageCount): Promise<UsageCount> {
    return insertRow(db, usageCountTable, row);
  },

  findByKey(db: Queryable, key: UsageCountPrimaryKey): Promise<UsageCount | undefined> {
    return findRow(db, usageCountTable, key);
  },

  update(
    db: Queryable,
    key: UsageCountPrimaryKey,
    changes: UsageCountChanges,
  ): Promise<UsageCount | undefined> {
    return updateRow(db, usageCountTable, key, changes);
  },

  remove(db: Queryable, key: UsageCountPrimaryKey): Promise<boolean> {
    return deleteRow(db, usageCountTable, key);
  },

  /** Adds uses to their day's counts, each key once (the organisation is the request context's, under RLS). */
  async count(db: Queryable, rows: readonly UsageCount[]): Promise<number> {
    if (rows.length === 0) return 0;
    const values: unknown[] = [];
    const tuples = rows.map((r) => {
      values.push(r.organisationId, r.membershipId, r.elementKind, r.elementId, r.objectTypeId, r.how, r.day, r.uses);
      const n = values.length;
      return `($${n - 7}::uuid, $${n - 6}::uuid, $${n - 5}, $${n - 4}, $${n - 3}::uuid, $${n - 2}, $${n - 1}::date, $${n}::integer)`;
    });
    const { rowCount } = await db.query(
      `insert into workspace.usage_counts (organisation_id, membership_id, element_kind, element_id, object_type_id, how, day, uses)
       values ${tuples.join(', ')}
       on conflict (organisation_id, membership_id, element_kind, element_id, how, day) do update set uses = usage_counts.uses + excluded.uses`, values);
    return rowCount ?? 0;
  },

  /**
   * A person's uses since a day, each thing and how it was used taken together: how many times in all, how many since
   * `recentFrom`, the last day, and a score in which a use counts half as much every `halfLifeDays`.
   */
  async learned(db: Queryable, membershipId: string, input: { today: string; since: string; recentFrom: string; halfLifeDays: number })
    : Promise<{ elementKind: UsageCount['elementKind']; elementId: string; objectTypeId: string | null; how: UsageCount['how']; uses: number; recent: number; lastDay: string; score: number }[]> {
    const { rows } = await db.query(
      `select element_kind as "elementKind", element_id as "elementId", object_type_id as "objectTypeId", how,
              sum(uses)::integer as uses,
              coalesce(sum(uses) filter (where day >= $3::date), 0)::integer as recent,
              to_char(max(day), 'YYYY-MM-DD') as "lastDay",
              sum(uses * power(0.5, ($4::date - day)::float8 / $5::float8))::float8 as score
         from workspace.usage_counts
        where membership_id = $1 and day >= $2::date
        group by element_kind, element_id, object_type_id, how`,
      [membershipId, input.since, input.recentFrom, input.today, input.halfLifeDays]);
    return rows as never;
  },

  /** Every count of a person's: what a reset deletes. */
  async forget(db: Queryable, membershipId: string): Promise<number> {
    const { rowCount } = await db.query('delete from workspace.usage_counts where membership_id = $1', [membershipId]);
    return rowCount ?? 0;
  },
};
