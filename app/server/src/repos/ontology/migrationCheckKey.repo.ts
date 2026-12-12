// Data access for ontology.migration_check_keys, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  migrationCheckKeyTable,
  type MigrationCheckKey,
  type MigrationCheckKeyPrimaryKey,
  type NewMigrationCheckKey,
} from '../../models/ontology/migrationCheckKey.model.ts';

export const migrationCheckKeyRepo = {
  insert(db: Queryable, row: NewMigrationCheckKey): Promise<MigrationCheckKey> {
    return insertRow(db, migrationCheckKeyTable, row);
  },

  findByKey(db: Queryable, key: MigrationCheckKeyPrimaryKey): Promise<MigrationCheckKey | undefined> {
    return findRow(db, migrationCheckKeyTable, key);
  },

  remove(db: Queryable, key: MigrationCheckKeyPrimaryKey): Promise<boolean> {
    return deleteRow(db, migrationCheckKeyTable, key);
  },

  /** A page of one side's records; a record already held (the same key and identifier) is held once. */
  async insertMany(db: Queryable, organisationId: string, runId: string, side: number,
    rows: readonly { keyHash: Buffer; identifier: string; valueHashes: Buffer }[]): Promise<number> {
    if (rows.length === 0) return 0;
    const { rowCount } = await db.query(`insert into ontology.migration_check_keys (organisation_id, run_id, side, key_hash, identifier, value_hashes)
      select $1, $2, $3, k, i, v from unnest($4::bytea[], $5::text[], $6::bytea[]) as t(k, i, v)
      on conflict do nothing`,
    [organisationId, runId, side, rows.map((r) => r.keyHash), rows.map((r) => r.identifier), rows.map((r) => r.valueHashes)]);
    return rowCount ?? 0;
  },

  /** A run's records, deleted when it ends. */
  async removeForRun(db: Queryable, runId: string): Promise<number> {
    const { rowCount } = await db.query('delete from ontology.migration_check_keys where run_id = $1', [runId]);
    return rowCount ?? 0;
  },

  /** What a run that stopped without ending left behind (a worker lost): any run no longer queued or running. */
  async removeLeftOver(db: Queryable): Promise<number> {
    const { rowCount } = await db.query(`delete from ontology.migration_check_keys k where not exists (
      select 1 from ontology.migration_check_runs r where r.id = k.run_id and r.status in ('queued', 'running'))`);
    return rowCount ?? 0;
  },

  /**
   * What a run found, in full: records of an old system whose key the new one does not hold, records of the new one no
   * old one holds, records sharing a key within one system (per side), and matched records whose compared values
   * differ, in all and per compared field (slots: the compared fields, 8 bytes each; all zero where an old system has
   * no field for one).
   */
  async findings(db: Queryable, runId: string, slots: number)
    : Promise<{ onlyOld: number; onlyNew: number; different: number; byField: number[]; duplicates: { side: number; records: number }[] }> {
    await bulk(db);
    const { rows: [missing] } = await db.query(`select
        (select count(*) from ontology.migration_check_keys o where o.run_id = $1 and o.side >= 0 and not exists (
          select 1 from ontology.migration_check_keys n where n.run_id = $1 and n.side = -1 and n.key_hash = o.key_hash))::bigint as only_old,
        (select count(*) from ontology.migration_check_keys n where n.run_id = $1 and n.side = -1 and not exists (
          select 1 from ontology.migration_check_keys o where o.run_id = $1 and o.side >= 0 and o.key_hash = n.key_hash))::bigint as only_new`,
    [runId]);
    const { rows: duplicates } = await db.query(`select side, sum(c)::bigint as records from (
        select side, count(*) as c from ontology.migration_check_keys where run_id = $1 group by side, key_hash having count(*) > 1) d
      group by side order by side`, [runId]);
    let different = 0;
    const byField = Array.from({ length: slots }, () => 0);
    if (slots > 0) {
      const { rows } = await db.query(`${DIFFERING}
        select -1 as slot, count(*)::bigint as n from differing_only
        union all
        select slot, count(*)::bigint from differing_only, unnest(slots) as slot group by slot`, [runId, slots]);
      for (const r of rows as { slot: number; n: string }[]) {
        if (r.slot === -1) different = Number(r.n);
        else byField[r.slot] = Number(r.n);
      }
    }
    return {
      onlyOld: Number(missing.only_old), onlyNew: Number(missing.only_new), different, byField,
      duplicates: (duplicates as { side: number; records: string }[]).map((d) => ({ side: d.side, records: Number(d.records) })),
    };
  },

  /**
   * Keeps a run's differences, at most limit: those that arrived different first, then those only in an old system,
   * only in the new one, and sharing a key; each kind in system and identifier order. labels: the compared fields'.
   */
  async keepDifferences(db: Queryable, organisationId: string, runId: string, slots: number, labels: readonly string[], limit: number): Promise<number> {
    await bulk(db);
    const { rowCount } = await db.query(`${DIFFERING},
      found as (
        select 0 as rank, 'different' as kind, side, identifier, matched, array(select ($3::text[])[i + 1] from unnest(slots) as i) as fields
          from differing_only
        union all
        select 1, 'only_old', o.side, o.identifier, null, '{}'::text[] from ontology.migration_check_keys o
          where o.run_id = $1 and o.side >= 0 and not exists (
            select 1 from ontology.migration_check_keys n where n.run_id = $1 and n.side = -1 and n.key_hash = o.key_hash)
        union all
        select 2, 'only_new', -1, n.identifier, null, '{}'::text[] from ontology.migration_check_keys n
          where n.run_id = $1 and n.side = -1 and not exists (
            select 1 from ontology.migration_check_keys o where o.run_id = $1 and o.side >= 0 and o.key_hash = n.key_hash)
        union all
        select 3, 'duplicate', k.side, k.identifier, null, '{}'::text[] from ontology.migration_check_keys k
          where k.run_id = $1 and (k.side, k.key_hash) in (
            select side, key_hash from ontology.migration_check_keys where run_id = $1 group by side, key_hash having count(*) > 1)
      )
      insert into ontology.migration_check_differences (organisation_id, run_id, seq, kind, side, identifier, matched, fields)
      select $4, $1, (n - 1)::int, kind, side, identifier, matched, fields from (
        select f.*, row_number() over (order by rank, side, identifier, matched) as n from found f) numbered
      where n <= $5`, [runId, slots, labels, organisationId, limit]);
    return rowCount ?? 0;
  },
};

/**
 * A whole run's records compared at once, in this transaction only: by hashing, never record against record (the table
 * is filled moments before and has no statistics, so the planner would otherwise loop over one side for each record of
 * the other), with room to hash in memory, and time for millions.
 */
async function bulk(db: Queryable): Promise<void> {
  await db.query(`set local enable_nestloop = off`);
  await db.query(`set local work_mem = '64MB'`);
  await db.query(`set local statement_timeout = '20min'`);
}

/**
 * Matched records (an old system's record and the new one's holding its key) and the compared fields whose values
 * differ, by slot: those an old system has a field for (not all zero) whose 8 bytes are not the new one's.
 */
const DIFFERING = `with differing as (
    select o.side, o.identifier, n.identifier as matched, array(
        select i from generate_series(0, $2::int - 1) as i
        where substring(o.value_hashes from i * 8 + 1 for 8) <> '\\x0000000000000000'::bytea
          and substring(o.value_hashes from i * 8 + 1 for 8) is distinct from substring(n.value_hashes from i * 8 + 1 for 8)
      ) as slots
    from ontology.migration_check_keys o
    join ontology.migration_check_keys n on n.run_id = o.run_id and n.side = -1 and n.key_hash = o.key_hash
    where o.run_id = $1 and o.side >= 0
  ),
  differing_only as (select * from differing where cardinality(slots) > 0)`;
