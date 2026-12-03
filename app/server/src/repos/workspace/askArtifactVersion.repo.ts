// Data access for workspace.ask_artifact_versions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// silo_report may read only some columns, so cannot use these finders, which
// select every column; give them their own query.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  askArtifactVersionTable,
  type AskArtifactVersion,
  type NewAskArtifactVersion,
} from '../../models/workspace/askArtifactVersion.model.ts';

export const askArtifactVersionRepo = {
  insert(db: Queryable, row: NewAskArtifactVersion): Promise<AskArtifactVersion> {
    return insertRow(db, askArtifactVersionTable, row);
  },

  findById(db: Queryable, id: AskArtifactVersion['id']): Promise<AskArtifactVersion | undefined> {
    return findRow(db, askArtifactVersionTable, { id });
  },

  findByArtifactIdAndVersion(
    db: Queryable,
    key: Pick<AskArtifactVersion, 'organisationId' | 'artifactId' | 'version'>,
  ): Promise<AskArtifactVersion | undefined> {
    return findRow(db, askArtifactVersionTable, key);
  },

  /** Every version of one artifact, oldest first: at most an artifact's limit. */
  async listByArtifact(db: Queryable, artifactId: string): Promise<AskArtifactVersion[]> {
    const { rows } = await db.query(
      `select ${askArtifactVersionTable.select} from workspace.ask_artifact_versions where artifact_id = $1 order by version limit 1000`, [artifactId]);
    return rows as AskArtifactVersion[];
  },

  /** The versions shown now of a thread's artifacts. */
  async listCurrent(db: Queryable, threadId: string): Promise<AskArtifactVersion[]> {
    const { rows } = await db.query(
      `select ${askArtifactVersionTable.select.split(', ').map((c) => `v.${c}`).join(', ')}
         from workspace.ask_artifacts a
         join workspace.ask_artifact_versions v on v.organisation_id = a.organisation_id and v.artifact_id = a.id and v.version = a.current_version
        where a.thread_id = $1 order by a.made_at_sequence limit 500`, [threadId]);
    return rows as AskArtifactVersion[];
  },

  /** D419: the versions Ask made in a thread, by the turn that made each (a turn makes at most one). */
  async listAskedForThread(db: Queryable, threadId: string): Promise<{ artifactId: string; version: number; change: string; turnSequence: number }[]> {
    const { rows } = await db.query(
      `select v.artifact_id as "artifactId", v.version, v.change, v.turn_sequence as "turnSequence"
         from workspace.ask_artifacts a
         join workspace.ask_artifact_versions v on v.organisation_id = a.organisation_id and v.artifact_id = a.id
        where a.thread_id = $1 and v.made_by = 'ask' order by v.turn_sequence limit 2000`, [threadId]);
    return rows as { artifactId: string; version: number; change: string; turnSequence: number }[];
  },
};
