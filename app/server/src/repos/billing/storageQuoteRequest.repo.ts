// Data access for billing.storage_quote_requests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  storageQuoteRequestTable,
  type NewStorageQuoteRequest,
  type StorageQuoteRequest,
  type StorageQuoteRequestChanges,
} from '../../models/billing/storageQuoteRequest.model.ts';

export const storageQuoteRequestRepo = {
  insert(db: Queryable, row: NewStorageQuoteRequest): Promise<StorageQuoteRequest> {
    return insertRow(db, storageQuoteRequestTable, row);
  },

  findById(db: Queryable, id: StorageQuoteRequest['id']): Promise<StorageQuoteRequest | undefined> {
    return findRow(db, storageQuoteRequestTable, { id });
  },

  update(
    db: Queryable,
    id: StorageQuoteRequest['id'],
    changes: StorageQuoteRequestChanges,
  ): Promise<StorageQuoteRequest | undefined> {
    return updateRow(db, storageQuoteRequestTable, { id }, changes);
  },

  /** The organisation's requests, newest first. */
  async listForOrganisation(db: Queryable, limit: number): Promise<StorageQuoteRequest[]> {
    const { rows } = await db.query(
      `select ${storageQuoteRequestTable.select} from billing.storage_quote_requests order by requested_at desc, id desc limit $1`, [limit]);
    return rows as StorageQuoteRequest[];
  },

  /** Requests open or quoted across organisations, oldest first, for staff to answer: identifiers only. */
  async openAcross(db: Queryable, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id, id from billing.open_storage_quote_requests($1)', [limit]);
    return (rows as { organisation_id: string; id: string }[]).map((r) => ({ organisationId: r.organisation_id, id: r.id }));
  },
};
