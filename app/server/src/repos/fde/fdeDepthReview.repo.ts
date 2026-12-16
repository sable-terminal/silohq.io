// Data access for fde.fde_depth_reviews, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeDepthReviewTable,
  type FdeDepthReview,
  type NewFdeDepthReview,
} from '../../models/fde/fdeDepthReview.model.ts';

export const fdeDepthReviewRepo = {
  insert(db: Queryable, row: NewFdeDepthReview): Promise<FdeDepthReview> {
    return insertRow(db, fdeDepthReviewTable, row);
  },

  findById(db: Queryable, id: FdeDepthReview['id']): Promise<FdeDepthReview | undefined> {
    return findRow(db, fdeDepthReviewTable, { id });
  },

  /** A use case's latest depth review. */
  async latestFor(db: Queryable, useCaseId: string): Promise<FdeDepthReview | undefined> {
    const { rows } = await db.query(
      `select ${fdeDepthReviewTable.select} from fde.fde_depth_reviews where use_case_id = $1 order by created_at desc, id desc limit 1`, [useCaseId]);
    return rows[0] as FdeDepthReview | undefined;
  },
};
