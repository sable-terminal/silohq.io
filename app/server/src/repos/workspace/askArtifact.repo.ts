// Data access for workspace.ask_artifacts, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// silo_report may read only some columns, so cannot use these finders, which
// select every column; give them their own query.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  askArtifactTable,
  type AskArtifact,
  type AskArtifactChanges,
  type NewAskArtifact,
} from '../../models/workspace/askArtifact.model.ts';

export const askArtifactRepo = {
  insert(db: Queryable, row: NewAskArtifact): Promise<AskArtifact> {
    return insertRow(db, askArtifactTable, row);
  },

  findById(db: Queryable, id: AskArtifact['id']): Promise<AskArtifact | undefined> {
    return findRow(db, askArtifactTable, { id });
  },

  findByThreadIdAndMadeAtSequence(
    db: Queryable,
    key: Pick<AskArtifact, 'organisationId' | 'threadId' | 'madeAtSequence'>,
  ): Promise<AskArtifact | undefined> {
    return findRow(db, askArtifactTable, key);
  },

  async findForUpdate(db: Queryable, id: AskArtifact['id']): Promise<AskArtifact | undefined> {
    const { rows } = await db.query(`select ${askArtifactTable.select} from workspace.ask_artifacts where id = $1 for update`, [id]);
    return rows[0] as AskArtifact | undefined;
  },

  /** What Ask made in a thread, in the order its turns made them. */
  async listByThread(db: Queryable, threadId: string): Promise<AskArtifact[]> {
    const { rows } = await db.query(
      `select ${askArtifactTable.select} from workspace.ask_artifacts where thread_id = $1 order by made_at_sequence limit 500`, [threadId]);
    return rows as AskArtifact[];
  },

  update(
    db: Queryable,
    id: AskArtifact['id'],
    changes: AskArtifactChanges,
  ): Promise<AskArtifact | undefined> {
    return updateRow(db, askArtifactTable, { id }, changes);
  },

  /** The version shown of each thing Ask made in these threads: its outline (references, no words), and whether it was kept. */
  async shownIn(db: Queryable, threadIds: readonly string[]): Promise<{ threadId: string; outline: unknown; kept: boolean }[]> {
    if (threadIds.length === 0) return [];
    const { rows } = await db.query(
      `select a.thread_id as "threadId", v.outline, (a.kept_report_id is not null or a.kept_workbook_id is not null or a.kept_notebook_id is not null) as kept
       from workspace.ask_artifacts a join workspace.ask_artifact_versions v
         on v.organisation_id = a.organisation_id and v.artifact_id = a.id and v.version = a.current_version
       where a.thread_id = any($1::uuid[])`, [threadIds]);
    return rows as { threadId: string; outline: unknown; kept: boolean }[];
  },
};
