// Data access for files.media_set_syncs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  mediaSetSyncTable,
  type MediaSetSync,
  type MediaSetSyncChanges,
  type NewMediaSetSync,
} from '../../models/files/mediaSetSync.model.ts';

export const mediaSetSyncRepo = {
  insert(db: Queryable, row: NewMediaSetSync): Promise<MediaSetSync> {
    return insertRow(db, mediaSetSyncTable, row);
  },

  findById(db: Queryable, id: MediaSetSync['id']): Promise<MediaSetSync | undefined> {
    return findRow(db, mediaSetSyncTable, { id });
  },

  findByMediaSetIdAndConnectionIdAndFolder(
    db: Queryable,
    key: Pick<MediaSetSync, 'organisationId' | 'mediaSetId' | 'connectionId' | 'folder'>,
  ): Promise<MediaSetSync | undefined> {
    return findRow(db, mediaSetSyncTable, key);
  },

  findByServicePrincipalId(
    db: Queryable,
    key: Pick<MediaSetSync, 'organisationId' | 'servicePrincipalId'>,
  ): Promise<MediaSetSync | undefined> {
    return findRow(db, mediaSetSyncTable, key);
  },

  update(
    db: Queryable,
    id: MediaSetSync['id'],
    changes: MediaSetSyncChanges,
  ): Promise<MediaSetSync | undefined> {
    return updateRow(db, mediaSetSyncTable, { id }, changes);
  },

  remove(db: Queryable, id: MediaSetSync['id']): Promise<boolean> {
    return deleteRow(db, mediaSetSyncTable, { id });
  },

  async listForSet(db: Queryable, mediaSetId: string): Promise<MediaSetSync[]> {
    const { rows } = await db.query(`select ${mediaSetSyncTable.select} from files.media_set_syncs where media_set_id = $1 order by created_at, id`, [mediaSetId]);
    return rows as MediaSetSync[];
  },

  async findForUpdate(db: Queryable, id: string): Promise<MediaSetSync | undefined> {
    const { rows } = await db.query(`select ${mediaSetSyncTable.select} from files.media_set_syncs where id = $1 for update`, [id]);
    return rows[0] as MediaSetSync | undefined;
  },

  /** Due syncs across organisations (files.claim_due_media_syncs: identifiers only, each leased), for the worker. */
  async claimDue(db: Queryable, batch: number, now: string): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id as "organisationId", id from files.claim_due_media_syncs($1, $2)', [batch, now]);
    return rows as { organisationId: string; id: string }[];
  },

  /**
   * What a sync's principal is granted (policy, D312): read on its connection, while the sync stands
   * and its set is not archived. Undefined for a principal that is no sync's.
   */
  async grantedToPrincipal(db: Queryable, servicePrincipalId: string): Promise<string[] | undefined> {
    const { rows } = await db.query(
      `select s.connection_id as "connectionId", m.archived_at is null as live from files.media_set_syncs s
       join files.media_sets m on m.organisation_id = s.organisation_id and m.id = s.media_set_id
       where s.service_principal_id = $1`, [servicePrincipalId]);
    const row = rows[0] as { connectionId: string; live: boolean } | undefined;
    return row === undefined ? undefined : row.live ? [row.connectionId] : [];
  },
};
