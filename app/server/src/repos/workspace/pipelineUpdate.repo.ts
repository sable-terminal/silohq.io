// Data access for workspace.pipeline_updates, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  pipelineUpdateTable,
  type NewPipelineUpdate,
  type PipelineUpdate,
  type PipelineUpdateChanges,
} from '../../models/workspace/pipelineUpdate.model.ts';

export const pipelineUpdateRepo = {
  insert(db: Queryable, row: NewPipelineUpdate): Promise<PipelineUpdate> {
    return insertRow(db, pipelineUpdateTable, row);
  },

  findById(db: Queryable, id: PipelineUpdate['id']): Promise<PipelineUpdate | undefined> {
    return findRow(db, pipelineUpdateTable, { id });
  },

  update(
    db: Queryable,
    id: PipelineUpdate['id'],
    changes: PipelineUpdateChanges,
  ): Promise<PipelineUpdate | undefined> {
    return updateRow(db, pipelineUpdateTable, { id }, changes);
  },

  async lock(db: Queryable, id: string): Promise<PipelineUpdate | undefined> {
    const { rows } = await db.query(`select ${pipelineUpdateTable.select} from workspace.pipeline_updates where id = $1 for update`, [id]);
    return rows[0] as PipelineUpdate | undefined;
  },

  /** A pipeline's updates, newest first. */
  async listFor(db: Queryable, pipelineId: string, limit = 50): Promise<PipelineUpdate[]> {
    const { rows } = await db.query(
      `select ${pipelineUpdateTable.select} from workspace.pipeline_updates where pipeline_id = $1 order by created_at desc, id desc limit $2`,
      [pipelineId, limit]);
    return rows as PipelineUpdate[];
  },

  /** The open update (to be checked, or waiting) for a pipeline's join and a link, where there is one. */
  async findOpen(db: Queryable, pipelineId: string, step: number, patternId: string): Promise<PipelineUpdate | undefined> {
    const { rows } = await db.query(
      `select ${pipelineUpdateTable.select} from workspace.pipeline_updates
        where pipeline_id = $1 and step = $2 and pattern_id = $3 and status in ('checking', 'waiting')`, [pipelineId, step, patternId]);
    return rows[0] as PipelineUpdate | undefined;
  },

  /** Every update ever proposed for a pipeline's version, its join and a link: one is not proposed twice for the same. */
  async existsFor(db: Queryable, pipelineId: string, fromVersion: number, step: number, patternId: string): Promise<boolean> {
    const { rows } = await db.query(
      `select 1 from workspace.pipeline_updates where pipeline_id = $1 and from_version = $2 and step = $3 and pattern_id = $4 limit 1`,
      [pipelineId, fromVersion, step, patternId]);
    return rows.length > 0;
  },

  /** Open updates superseded, with why: those on these links, or (pipelineId) a pipeline's from an earlier version. */
  async supersede(db: Queryable, where: { patternIds?: readonly string[]; pipelineId?: string; beforeVersion?: number }, why: string): Promise<PipelineUpdate[]> {
    const { rows } = await db.query(
      `update workspace.pipeline_updates set status = 'superseded', why = $4
        where status in ('checking', 'waiting')
          and ($1::uuid[] is null or pattern_id = any($1::uuid[]))
          and ($2::uuid is null or pipeline_id = $2)
          and ($3::integer is null or from_version < $3)
       returning ${pipelineUpdateTable.select}`,
      [where.patternIds === undefined ? null : [...where.patternIds], where.pipelineId ?? null, where.beforeVersion ?? null, why.slice(0, 1000)]);
    return rows as PipelineUpdate[];
  },
};
