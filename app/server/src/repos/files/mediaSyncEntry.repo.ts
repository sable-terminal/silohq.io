// Data access for files.media_sync_entries, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  mediaSyncEntryTable,
  type MediaSyncEntry,
  type MediaSyncEntryChanges,
  type MediaSyncEntryPrimaryKey,
  type NewMediaSyncEntry,
} from '../../models/files/mediaSyncEntry.model.ts';

export const mediaSyncEntryRepo = {
  insert(db: Queryable, row: NewMediaSyncEntry): Promise<MediaSyncEntry> {
    return insertRow(db, mediaSyncEntryTable, row);
  },

  findByKey(db: Queryable, key: MediaSyncEntryPrimaryKey): Promise<MediaSyncEntry | undefined> {
    return findRow(db, mediaSyncEntryTable, key);
  },

  update(
    db: Queryable,
    key: MediaSyncEntryPrimaryKey,
    changes: MediaSyncEntryChanges,
  ): Promise<MediaSyncEntry | undefined> {
    return updateRow(db, mediaSyncEntryTable, key, changes);
  },

  remove(db: Queryable, key: MediaSyncEntryPrimaryKey): Promise<boolean> {
    return deleteRow(db, mediaSyncEntryTable, key);
  },

  async listForSync(db: Queryable, syncId: string): Promise<MediaSyncEntry[]> {
    const { rows } = await db.query(`select ${mediaSyncEntryTable.select} from files.media_sync_entries where sync_id = $1`, [syncId]);
    return rows as MediaSyncEntry[];
  },

  /** What a sync saw of one file, kept or replaced. */
  async put(db: Queryable, row: Pick<MediaSyncEntry, 'organisationId' | 'syncId' | 'name' | 'sizeBytes' | 'modifiedAt' | 'sha256' | 'checksum' | 'mediaItemId'>): Promise<void> {
    await db.query(
      `insert into files.media_sync_entries (organisation_id, sync_id, name, size_bytes, modified_at, sha256, checksum, media_item_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (organisation_id, sync_id, name) do update
         set size_bytes = excluded.size_bytes, modified_at = excluded.modified_at, sha256 = excluded.sha256, checksum = excluded.checksum,
             media_item_id = excluded.media_item_id, seen_at = now()`,
      [row.organisationId, row.syncId, row.name, row.sizeBytes, row.modifiedAt, row.sha256, row.checksum, row.mediaItemId]);
  },
};
