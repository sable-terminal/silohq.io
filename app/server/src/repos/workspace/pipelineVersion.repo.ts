// Data access for workspace.pipeline_versions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app, insert only: a version is never changed (ENG-623).
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  pipelineVersionTable,
  type NewPipelineVersion,
  type PipelineVersion,
  type PipelineVersionPrimaryKey,
} from '../../models/workspace/pipelineVersion.model.ts';

export const pipelineVersionRepo = {
  insert(db: Queryable, row: NewPipelineVersion): Promise<PipelineVersion> {
    return insertRow(db, pipelineVersionTable, row);
  },

  findByKey(db: Queryable, key: PipelineVersionPrimaryKey): Promise<PipelineVersion | undefined> {
    return findRow(db, pipelineVersionTable, key);
  },

  /** Writes a version unless it is already kept (two callers ensuring the same version at once both succeed). */
  async insertIfAbsent(db: Queryable, row: NewPipelineVersion): Promise<void> {
    await db.query(
      `insert into workspace.pipeline_versions (organisation_id, pipeline_id, version, name, document, saved_by, saved_at, restored_from)
       values ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()), $8) on conflict (organisation_id, pipeline_id, version) do nothing`,
      [row.organisationId, row.pipelineId, row.version, row.name, JSON.stringify(row.document), row.savedBy, row.savedAt ?? null, row.restoredFrom ?? null]);
  },

  /** A pipeline's versions, newest first (ENG-623). */
  async listFor(db: Queryable, pipelineId: string, limit = 200): Promise<PipelineVersion[]> {
    const { rows } = await db.query(
      `select ${pipelineVersionTable.select} from workspace.pipeline_versions where pipeline_id = $1 order by version desc limit $2`, [pipelineId, limit]);
    return rows as PipelineVersion[];
  },
};
