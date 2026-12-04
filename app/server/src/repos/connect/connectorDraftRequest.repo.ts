// Data access for connect.connector_draft_requests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  connectorDraftRequestTable,
  type ConnectorDraftRequest,
  type NewConnectorDraftRequest,
} from '../../models/connect/connectorDraftRequest.model.ts';

export const connectorDraftRequestRepo = {
  insert(db: Queryable, row: NewConnectorDraftRequest): Promise<ConnectorDraftRequest> {
    return insertRow(db, connectorDraftRequestTable, row);
  },

  findById(db: Queryable, id: ConnectorDraftRequest['id']): Promise<ConnectorDraftRequest | undefined> {
    return findRow(db, connectorDraftRequestTable, { id });
  },
};
