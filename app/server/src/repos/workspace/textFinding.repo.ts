// Data access for workspace.text_findings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  textFindingTable,
  type NewTextFinding,
  type TextFinding,
  type TextFindingChanges,
} from '../../models/workspace/textFinding.model.ts';

export const textFindingRepo = {
  insert(db: Queryable, row: NewTextFinding): Promise<TextFinding> {
    return insertRow(db, textFindingTable, row);
  },

  findById(db: Queryable, id: TextFinding['id']): Promise<TextFinding | undefined> {
    return findRow(db, textFindingTable, { id });
  },

  findByObjectTypeId(
    db: Queryable,
    key: Pick<TextFinding, 'organisationId' | 'objectTypeId'>,
  ): Promise<TextFinding | undefined> {
    return findRow(db, textFindingTable, key);
  },

  /** A connection's findings, by type. */
  async listForConnection(db: Queryable, connectionId: string): Promise<TextFinding[]> {
    const { rows } = await db.query(`select ${textFindingTable.select} from workspace.text_findings where connection_id = $1 order by created_at`, [connectionId]);
    return rows as TextFinding[];
  },

  update(
    db: Queryable,
    id: TextFinding['id'],
    changes: TextFindingChanges,
  ): Promise<TextFinding | undefined> {
    return updateRow(db, textFindingTable, { id }, changes);
  },
};
