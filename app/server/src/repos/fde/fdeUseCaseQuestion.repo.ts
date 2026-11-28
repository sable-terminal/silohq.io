// Data access for fde.fde_use_case_questions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  fdeUseCaseQuestionTable,
  type FdeUseCaseQuestion,
  type FdeUseCaseQuestionChanges,
  type NewFdeUseCaseQuestion,
} from '../../models/fde/fdeUseCaseQuestion.model.ts';

export const fdeUseCaseQuestionRepo = {
  insert(db: Queryable, row: NewFdeUseCaseQuestion): Promise<FdeUseCaseQuestion> {
    return insertRow(db, fdeUseCaseQuestionTable, row);
  },

  findById(db: Queryable, id: FdeUseCaseQuestion['id']): Promise<FdeUseCaseQuestion | undefined> {
    return findRow(db, fdeUseCaseQuestionTable, { id });
  },

  findByUseCaseIdAndOrdinal(
    db: Queryable,
    key: Pick<FdeUseCaseQuestion, 'organisationId' | 'useCaseId' | 'ordinal'>,
  ): Promise<FdeUseCaseQuestion | undefined> {
    return findRow(db, fdeUseCaseQuestionTable, key);
  },

  update(
    db: Queryable,
    id: FdeUseCaseQuestion['id'],
    changes: FdeUseCaseQuestionChanges,
  ): Promise<FdeUseCaseQuestion | undefined> {
    return updateRow(db, fdeUseCaseQuestionTable, { id }, changes);
  },

  async findForUpdate(db: Queryable, id: string): Promise<FdeUseCaseQuestion | undefined> {
    const { rows } = await db.query(`select ${fdeUseCaseQuestionTable.select} from fde.fde_use_case_questions where id = $1 for update`, [id]);
    return rows[0] as FdeUseCaseQuestion | undefined;
  },

  async listForUseCase(db: Queryable, useCaseId: string): Promise<FdeUseCaseQuestion[]> {
    const { rows } = await db.query(
      `select ${fdeUseCaseQuestionTable.select} from fde.fde_use_case_questions where use_case_id = $1 order by ordinal`, [useCaseId]);
    return rows as FdeUseCaseQuestion[];
  },

  /** The questions waiting on a person, oldest first. */
  async listOpenFor(db: Queryable, membershipId: string, limit: number): Promise<FdeUseCaseQuestion[]> {
    const { rows } = await db.query(
      `select ${fdeUseCaseQuestionTable.select} from fde.fde_use_case_questions where asked_of = $1 and status = 'open' order by created_at, ordinal limit $2`,
      [membershipId, limit]);
    return rows as FdeUseCaseQuestion[];
  },

  async nextOrdinal(db: Queryable, useCaseId: string): Promise<number> {
    const { rows } = await db.query(
      'select coalesce(max(ordinal), 0) + 1 as next from fde.fde_use_case_questions where use_case_id = $1', [useCaseId]);
    return Number((rows[0] as { next: number }).next);
  },

  /** A phase's open questions withdrawn (a rebuild asks again). */
  async withdrawOpen(db: Queryable, useCaseId: string, phase: string): Promise<number> {
    const { rowCount } = await db.query(
      `update fde.fde_use_case_questions set status = 'withdrawn' where use_case_id = $1 and phase = $2 and status = 'open'`, [useCaseId, phase]);
    return rowCount ?? 0;
  },
};
