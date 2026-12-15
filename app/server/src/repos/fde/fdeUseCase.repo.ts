// Data access for fde.fde_use_cases, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  fdeUseCaseTable,
  type FdeUseCase,
  type FdeUseCaseChanges,
  type NewFdeUseCase,
} from '../../models/fde/fdeUseCase.model.ts';

export const fdeUseCaseRepo = {
  insert(db: Queryable, row: NewFdeUseCase): Promise<FdeUseCase> {
    return insertRow(db, fdeUseCaseTable, row);
  },

  findById(db: Queryable, id: FdeUseCase['id']): Promise<FdeUseCase | undefined> {
    return findRow(db, fdeUseCaseTable, { id });
  },

  update(db: Queryable, id: FdeUseCase['id'], changes: FdeUseCaseChanges): Promise<FdeUseCase | undefined> {
    return updateRow(db, fdeUseCaseTable, { id }, changes);
  },

  async findForUpdate(db: Queryable, id: string): Promise<FdeUseCase | undefined> {
    const { rows } = await db.query(`select ${fdeUseCaseTable.select} from fde.fde_use_cases where id = $1 for update`, [id]);
    return rows[0] as FdeUseCase | undefined;
  },

  /** ENG-561: use cases asked for from these findings, or about these subjects, none abandoned; newest first. */
  async forFindings(db: Queryable, findingIds: readonly string[], subjects: readonly string[]): Promise<FdeUseCase[]> {
    const { rows } = await db.query(
      `select ${fdeUseCaseTable.select} from fde.fde_use_cases
        where status <> 'abandoned' and (finding_id = any($1::uuid[]) or finding_subject = any($2::uuid[]))
        order by created_at desc limit 500`, [findingIds, subjects]);
    return rows as FdeUseCase[];
  },

  async listForEngagement(db: Queryable, engagementId: string, limit: number): Promise<FdeUseCase[]> {
    const { rows } = await db.query(
      `select ${fdeUseCaseTable.select} from fde.fde_use_cases where engagement_id = $1 order by created_at desc limit $2`, [engagementId, limit]);
    return rows as FdeUseCase[];
  },
};
