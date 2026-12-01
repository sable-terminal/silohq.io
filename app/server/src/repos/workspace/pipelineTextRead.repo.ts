// Data access for workspace.pipeline_text_reads, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  pipelineTextReadTable,
  type NewPipelineTextRead,
  type PipelineTextRead,
  type PipelineTextReadPrimaryKey,
} from '../../models/workspace/pipelineTextRead.model.ts';

export const pipelineTextReadRepo = {
  insert(db: Queryable, row: NewPipelineTextRead): Promise<PipelineTextRead> {
    return insertRow(db, pipelineTextReadTable, row);
  },

  findByKey(db: Queryable, key: PipelineTextReadPrimaryKey): Promise<PipelineTextRead | undefined> {
    return findRow(db, pipelineTextReadTable, key);
  },

  remove(db: Queryable, key: PipelineTextReadPrimaryKey): Promise<boolean> {
    return deleteRow(db, pipelineTextReadTable, key);
  },

  /** What a pipeline's AI step read from the texts with these hashes. */
  async readFor(db: Queryable, pipelineId: string, stepKey: string, textHashes: readonly string[]): Promise<PipelineTextRead[]> {
    if (textHashes.length === 0) return [];
    const { rows } = await db.query(
      `select ${pipelineTextReadTable.select} from workspace.pipeline_text_reads where pipeline_id = $1 and step_key = $2 and text_hash = any($3::text[])`,
      [pipelineId, stepKey, textHashes]);
    return rows as PipelineTextRead[];
  },

  /** Kept: a text read again (two runs at once) keeps what was read first. */
  async keep(db: Queryable, rows: readonly NewPipelineTextRead[]): Promise<void> {
    if (rows.length === 0) return;
    await db.query(
      `insert into workspace.pipeline_text_reads (organisation_id, pipeline_id, step_key, text_hash, "values", model)
       select * from unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::bytea[], $6::text[])
       on conflict do nothing`,
      [rows.map((r) => r.organisationId), rows.map((r) => r.pipelineId), rows.map((r) => r.stepKey), rows.map((r) => r.textHash), rows.map((r) => r.values), rows.map((r) => r.model)]);
  },

  /** After a completed run: only what its AI steps' rows still need is kept (each step's key and the hashes of the texts it was given). */
  async prune(db: Queryable, pipelineId: string, kept: readonly { stepKey: string; textHashes: readonly string[] }[]): Promise<number> {
    const { rowCount } = await db.query(
      `delete from workspace.pipeline_text_reads r where r.pipeline_id = $1 and not exists (
         select 1 from jsonb_to_recordset($2::jsonb) as k(step_key text, text_hashes text[])
          where k.step_key = r.step_key and r.text_hash = any(k.text_hashes))`,
      [pipelineId, JSON.stringify(kept.map((k) => ({ step_key: k.stepKey, text_hashes: k.textHashes })))]);
    return rowCount ?? 0;
  },

  /** All a pipeline's: it was archived. */
  async removeForPipeline(db: Queryable, pipelineId: string): Promise<number> {
    const { rowCount } = await db.query('delete from workspace.pipeline_text_reads where pipeline_id = $1', [pipelineId]);
    return rowCount ?? 0;
  },
};
