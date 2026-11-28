// Data access for siloes.file_texts, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context,
// except claim, which reaches across organisations through its definer function.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  fileTextTable,
  type FileText,
  type FileTextChanges,
  type FileTextPrimaryKey,
  type NewFileText,
} from '../../models/siloes/fileText.model.ts';

export const fileTextRepo = {
  insert(db: Queryable, row: NewFileText): Promise<FileText> {
    return insertRow(db, fileTextTable, row);
  },

  findByKey(db: Queryable, key: FileTextPrimaryKey): Promise<FileText | undefined> {
    return findRow(db, fileTextTable, key);
  },

  /** Locks the text against a purge removing it while it is written. */
  async findForUpdate(db: Queryable, siloFileId: string): Promise<FileText | undefined> {
    const { rows } = await db.query(`select ${fileTextTable.select} from siloes.file_texts where silo_file_id = $1 for update`, [siloFileId]);
    return rows[0] as FileText | undefined;
  },

  update(db: Queryable, key: FileTextPrimaryKey, changes: FileTextChanges): Promise<FileText | undefined> {
    return updateRow(db, fileTextTable, key, changes);
  },

  /** Texts due across organisations (pending, or to hash again), each leased: identifiers only. */
  async claim(db: Queryable, batch: number, now: string): Promise<{ organisationId: string; siloFileId: string }[]> {
    const { rows } = await db.query('select organisation_id as "organisationId", silo_file_id as "siloFileId" from siloes.claim_file_texts($1, $2)', [batch, now]);
    return rows as { organisationId: string; siloFileId: string }[];
  },

  async listForFiles(db: Queryable, siloFileIds: readonly string[]): Promise<FileText[]> {
    if (siloFileIds.length === 0) return [];
    const { rows } = await db.query(`select ${fileTextTable.select} from siloes.file_texts where silo_file_id = any($1::uuid[])`, [siloFileIds]);
    return rows as FileText[];
  },

  /** Texts whose terms were hashed under an older key, set to be hashed again from their kept text. */
  async rehashOlderThan(db: Queryable, keyVersionId: string): Promise<number> {
    const { rowCount } = await db.query(
      `update siloes.file_texts set status = 'reindex', lease_expires_at = null, attempts = 0
        where status = 'done' and key_version_id <> $1`, [keyVersionId]);
    return rowCount ?? 0;
  },

  async countRehashing(db: Queryable): Promise<number> {
    const { rows } = await db.query(`select count(*)::int as n from siloes.file_texts where status = 'reindex'`);
    return (rows[0] as { n: number }).n;
  },

  /** A Silo's texts that failed for a reason now gone, read again (a recording once its Silo's carve-out is acknowledged). */
  async requeueFailed(db: Queryable, siloId: string, failure: string): Promise<number> {
    const { rowCount } = await db.query(
      `update siloes.file_texts set status = 'pending', failure = null, lease_expires_at = null, attempts = 0
        where silo_id = $1 and status = 'failed' and failure = $2`, [siloId, failure]);
    return rowCount ?? 0;
  },

  /** These files' texts and their terms removed (a purge); the text objects are the caller's. */
  async removeForFiles(db: Queryable, siloFileIds: readonly string[]): Promise<number> {
    if (siloFileIds.length === 0) return 0;
    const { rowCount } = await db.query('delete from siloes.file_texts where silo_file_id = any($1::uuid[])', [siloFileIds]);
    return rowCount ?? 0;
  },
};
