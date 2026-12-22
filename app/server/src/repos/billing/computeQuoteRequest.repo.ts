// Data access for billing.compute_quote_requests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  computeQuoteRequestTable,
  type ComputeQuoteRequest,
  type ComputeQuoteRequestChanges,
  type NewComputeQuoteRequest,
} from '../../models/billing/computeQuoteRequest.model.ts';

export const computeQuoteRequestRepo = {
  insert(db: Queryable, row: NewComputeQuoteRequest): Promise<ComputeQuoteRequest> {
    return insertRow(db, computeQuoteRequestTable, row);
  },

  findById(db: Queryable, id: ComputeQuoteRequest['id']): Promise<ComputeQuoteRequest | undefined> {
    return findRow(db, computeQuoteRequestTable, { id });
  },

  update(
    db: Queryable,
    id: ComputeQuoteRequest['id'],
    changes: ComputeQuoteRequestChanges,
  ): Promise<ComputeQuoteRequest | undefined> {
    return updateRow(db, computeQuoteRequestTable, { id }, changes);
  },

  /** The organisation's requests, newest first. */
  async listForOrganisation(db: Queryable, limit: number): Promise<ComputeQuoteRequest[]> {
    const { rows } = await db.query(
      `select ${computeQuoteRequestTable.select} from billing.compute_quote_requests order by requested_at desc, id desc limit $1`, [limit]);
    return rows as ComputeQuoteRequest[];
  },

  /** Requests open or quoted across organisations, oldest first, for staff to answer: identifiers only. */
  async openAcross(db: Queryable, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id, id from billing.open_compute_quote_requests($1)', [limit]);
    return (rows as { organisation_id: string; id: string }[]).map((r) => ({ organisationId: r.organisation_id, id: r.id }));
  },
};
