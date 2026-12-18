// Data access for workspace.pipeline_join_links, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  pipelineJoinLinkTable,
  type NewPipelineJoinLink,
  type PipelineJoinLink,
} from '../../models/workspace/pipelineJoinLink.model.ts';

export const pipelineJoinLinkRepo = {
  insert(db: Queryable, row: NewPipelineJoinLink): Promise<PipelineJoinLink> {
    return insertRow(db, pipelineJoinLinkTable, row);
  },

  findById(db: Queryable, id: PipelineJoinLink['id']): Promise<PipelineJoinLink | undefined> {
    return findRow(db, pipelineJoinLinkTable, { id });
  },

  findByPipelineIdAndVersionAndStepAndPatternId(
    db: Queryable,
    key: Pick<PipelineJoinLink, 'organisationId' | 'pipelineId' | 'version' | 'step' | 'patternId'>,
  ): Promise<PipelineJoinLink | undefined> {
    return findRow(db, pipelineJoinLinkTable, key);
  },

  /** A version's joins' links, as it was saved; written once (a second write of the same is left as it was). */
  async record(db: Queryable, rows: readonly NewPipelineJoinLink[]): Promise<void> {
    for (const r of rows) {
      await db.query(
        `insert into workspace.pipeline_join_links (id, organisation_id, pipeline_id, version, step, pattern_id, state, stale, validation_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (organisation_id, pipeline_id, version, step, pattern_id) do nothing`,
        [r.id, r.organisationId, r.pipelineId, r.version, r.step, r.patternId, r.state, r.stale, r.validationId ?? null]);
    }
  },

  /** What a version's joins stood on, by step. */
  async forVersion(db: Queryable, pipelineId: string, version: number): Promise<PipelineJoinLink[]> {
    const { rows } = await db.query(
      `select ${pipelineJoinLinkTable.select} from workspace.pipeline_join_links where pipeline_id = $1 and version = $2 order by step, pattern_id`,
      [pipelineId, version]);
    return rows as PipelineJoinLink[];
  },

  /**
   * The joins of pipelines' versions in use (not archived) that stood on these links while they held (validated or
   * confirmed, not out of date), with each pipeline's owner: told when a link stops holding (CH-75).
   */
  async inUseOn(db: Queryable, patternIds: readonly string[]): Promise<(PipelineJoinLink & { ownerMembershipId: string })[]> {
    if (patternIds.length === 0) return [];
    const { rows } = await db.query(
      `select ${pipelineJoinLinkTable.select.split(', ').map((c) => `l.${c.trim()}`).join(', ')}, p.owner_membership_id as "ownerMembershipId"
         from workspace.pipeline_join_links l
         join workspace.pipelines p on p.organisation_id = l.organisation_id and p.id = l.pipeline_id and p.version = l.version
        where l.pattern_id = any($1::uuid[]) and p.archived_at is null and l.state in ('validated', 'confirmed') and not l.stale`,
      [patternIds]);
    return rows as (PipelineJoinLink & { ownerMembershipId: string })[];
  },
};
