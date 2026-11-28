// Data access for siloes.file_rasters (D316), in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context,
// except claim, which reaches across organisations through its definer function.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  fileRasterTable,
  type FileRaster,
  type FileRasterChanges,
  type FileRasterPrimaryKey,
  type NewFileRaster,
} from '../../models/siloes/fileRaster.model.ts';

export const fileRasterRepo = {
  insert(db: Queryable, row: NewFileRaster): Promise<FileRaster> {
    return insertRow(db, fileRasterTable, row);
  },

  findByKey(db: Queryable, key: FileRasterPrimaryKey): Promise<FileRaster | undefined> {
    return findRow(db, fileRasterTable, key);
  },

  /** Locked against a purge removing it while its tiles are written. */
  async findForUpdate(db: Queryable, siloFileId: string): Promise<FileRaster | undefined> {
    const { rows } = await db.query(`select ${fileRasterTable.select} from siloes.file_rasters where silo_file_id = $1 for update`, [siloFileId]);
    return rows[0] as FileRaster | undefined;
  },

  update(db: Queryable, key: FileRasterPrimaryKey, changes: FileRasterChanges): Promise<FileRaster | undefined> {
    return updateRow(db, fileRasterTable, key, changes);
  },

  async claim(db: Queryable, batch: number, now: string): Promise<{ organisationId: string; siloFileId: string }[]> {
    const { rows } = await db.query('select organisation_id as "organisationId", silo_file_id as "siloFileId" from siloes.claim_file_rasters($1, $2)', [batch, now]);
    return rows as { organisationId: string; siloFileId: string }[];
  },

  /** These files' rasters removed (a purge); the tile archives are the caller's. */
  async removeForFiles(db: Queryable, siloFileIds: readonly string[]): Promise<number> {
    if (siloFileIds.length === 0) return 0;
    const { rowCount } = await db.query('delete from siloes.file_rasters where silo_file_id = any($1::uuid[])', [siloFileIds]);
    return rowCount ?? 0;
  },
};
