// Data access for recognition.clause_libraries (D314), in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  clauseLibraryTable,
  type ClauseLibrary,
  type ClauseLibraryChanges,
  type NewClauseLibrary,
} from '../../models/recognition/clauseLibrary.model.ts';

export const clauseLibraryRepo = {
  insert(db: Queryable, row: NewClauseLibrary): Promise<ClauseLibrary> {
    return insertRow(db, clauseLibraryTable, row);
  },

  findById(db: Queryable, id: ClauseLibrary['id']): Promise<ClauseLibrary | undefined> {
    return findRow(db, clauseLibraryTable, { id });
  },

  /** Locked for a save that must see the version it was read at. */
  async findForUpdate(db: Queryable, id: string): Promise<ClauseLibrary | undefined> {
    const { rows } = await db.query(`select ${clauseLibraryTable.select} from recognition.clause_libraries where id = $1 for update`, [id]);
    return rows[0] as ClauseLibrary | undefined;
  },

  async list(db: Queryable, archived: boolean): Promise<ClauseLibrary[]> {
    const { rows } = await db.query(
      `select ${clauseLibraryTable.select} from recognition.clause_libraries where (archived_at is not null) = $1 order by lower(name), id`, [archived]);
    return rows as ClauseLibrary[];
  },

  update(db: Queryable, id: ClauseLibrary['id'], changes: ClauseLibraryChanges): Promise<ClauseLibrary | undefined> {
    return updateRow(db, clauseLibraryTable, { id }, changes);
  },
};
