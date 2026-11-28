// Data access for recognition.clause_standards (D314), in plain SQL; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.

import type { Queryable } from '../base.repo.ts';
import { clauseStandardTable, type ClauseStandard } from '../../models/recognition/clauseStandard.model.ts';

export const clauseStandardRepo = {
  async listForLibraries(db: Queryable, libraryIds: readonly string[]): Promise<ClauseStandard[]> {
    if (libraryIds.length === 0) return [];
    const { rows } = await db.query(
      `select ${clauseStandardTable.select} from recognition.clause_standards where library_id = any($1::uuid[]) order by library_id, position`, [[...libraryIds]]);
    return rows as ClauseStandard[];
  },

  /** A library's clauses replaced whole, in this order. */
  async replace(db: Queryable, organisationId: string, libraryId: string, clauses: readonly { key: string; title: string; text: string; required: boolean }[]): Promise<void> {
    await db.query('delete from recognition.clause_standards where library_id = $1', [libraryId]);
    if (clauses.length === 0) return;
    await db.query(
      `insert into recognition.clause_standards (organisation_id, library_id, key, position, title, body, required)
       select $1, $2, c.key, (c.position - 1)::int, c.title, c.body, c.required
         from unnest($3::text[], $4::text[], $5::text[], $6::boolean[]) with ordinality as c(key, title, body, required, position)`,
      [organisationId, libraryId, clauses.map((c) => c.key), clauses.map((c) => c.title), clauses.map((c) => c.text), clauses.map((c) => c.required)]);
  },
};
