// Data access for siloes.file_text_terms, the blind index of file texts (D313), in plain SQL; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.

import type { Queryable } from '../base.repo.ts';

/** Rows one insert carries. */
const BATCH = 5_000;

export const fileTextTermRepo = {
  /** A file's terms replaced by these (each 16 bytes). */
  async replaceForFile(db: Queryable, organisationId: string, siloFileId: string, terms: readonly Buffer[]): Promise<void> {
    await db.query('delete from siloes.file_text_terms where silo_file_id = $1', [siloFileId]);
    for (let i = 0; i < terms.length; i += BATCH) {
      await db.query(
        `insert into siloes.file_text_terms (organisation_id, term, silo_file_id)
         select $1, t, $2 from unnest($3::bytea[]) as t on conflict do nothing`,
        [organisationId, siloFileId, terms.slice(i, i + BATCH)]);
    }
  },

  /**
   * Files whose text holds at least atLeast of these terms (all of them by default), hashed under
   * this key version, those holding the most first, then the newest: identifiers only, at most limit.
   */
  async filesMatching(db: Queryable, terms: readonly Buffer[], keyVersionId: string, limit: number, atLeast = terms.length): Promise<string[]> {
    if (terms.length === 0) return [];
    const { rows } = await db.query(
      `select t.silo_file_id as "siloFileId"
         from siloes.file_text_terms t
         join siloes.file_texts x on x.organisation_id = t.organisation_id and x.silo_file_id = t.silo_file_id
        where t.term = any($1::bytea[]) and x.status = 'done' and x.key_version_id = $2
        group by t.silo_file_id, x.extracted_at
       having count(*) >= $3
        order by count(*) desc, x.extracted_at desc, t.silo_file_id
        limit $4`,
      [terms, keyVersionId, Math.max(1, Math.min(atLeast, terms.length)), limit]);
    return (rows as { siloFileId: string }[]).map((r) => r.siloFileId);
  },
};
