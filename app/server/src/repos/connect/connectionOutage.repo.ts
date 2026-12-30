// Data access for connect.connection_outages, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  connectionOutageTable,
  type ConnectionOutage,
  type ConnectionOutageChanges,
  type NewConnectionOutage,
} from '../../models/connect/connectionOutage.model.ts';

export const connectionOutageRepo = {
  insert(db: Queryable, row: NewConnectionOutage): Promise<ConnectionOutage> {
    return insertRow(db, connectionOutageTable, row);
  },

  findById(db: Queryable, id: ConnectionOutage['id']): Promise<ConnectionOutage | undefined> {
    return findRow(db, connectionOutageTable, { id });
  },

  update(
    db: Queryable,
    id: ConnectionOutage['id'],
    changes: ConnectionOutageChanges,
  ): Promise<ConnectionOutage | undefined> {
    return updateRow(db, connectionOutageTable, { id }, changes);
  },

  /** ENG-818: the outages still open (not answering now), of these connections, or of all the organisation's where none are named. */
  async open(db: Queryable, connectionIds?: readonly string[]): Promise<ConnectionOutage[]> {
    const { rows } = await db.query(
      `select ${connectionOutageTable.select} from connect.connection_outages
       where ended_at is null and ($1::uuid[] is null or connection_id = any($1::uuid[]))
       order by started_at`, [connectionIds === undefined ? null : [...connectionIds]]);
    return rows as ConnectionOutage[];
  },
};
