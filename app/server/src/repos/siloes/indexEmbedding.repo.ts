// Data access for siloes.index_embeddings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  indexEmbeddingTable,
  type IndexEmbedding,
  type IndexEmbeddingChanges,
  type IndexEmbeddingPrimaryKey,
  type NewIndexEmbedding,
} from '../../models/siloes/indexEmbedding.model.ts';

export const indexEmbeddingRepo = {
  insert(db: Queryable, row: NewIndexEmbedding): Promise<IndexEmbedding> {
    return insertRow(db, indexEmbeddingTable, row);
  },

  findByKey(db: Queryable, key: IndexEmbeddingPrimaryKey): Promise<IndexEmbedding | undefined> {
    return findRow(db, indexEmbeddingTable, key);
  },

  update(
    db: Queryable,
    key: IndexEmbeddingPrimaryKey,
    changes: IndexEmbeddingChanges,
  ): Promise<IndexEmbedding | undefined> {
    return updateRow(db, indexEmbeddingTable, key, changes);
  },

  remove(db: Queryable, key: IndexEmbeddingPrimaryKey): Promise<boolean> {
    return deleteRow(db, indexEmbeddingTable, key);
  },

  /** D389: each object's text hash and model, where it has an embedding. */
  async hashesFor(db: Queryable, definitionId: string, objectIds: readonly string[]): Promise<Map<string, { textHash: string; model: string }>> {
    if (objectIds.length === 0) return new Map();
    const { rows } = await db.query(
      'select object_id as "objectId", text_hash as "textHash", model from siloes.index_embeddings where definition_id = $1 and object_id = any($2::uuid[])',
      [definitionId, objectIds]);
    return new Map((rows as { objectId: string; textHash: string; model: string }[]).map((r) => [r.objectId, { textHash: r.textHash, model: r.model }]));
  },

  /** Embeddings kept: replacing an object's earlier one. */
  async keep(db: Queryable, rows: readonly { organisationId: string; siloId: string; definitionId: string; objectId: string; textHash: string; embedding: readonly number[]; model: string; observedAt: string }[]): Promise<void> {
    for (const row of rows) {
      await db.query(
        `insert into siloes.index_embeddings (organisation_id, silo_id, definition_id, object_id, text_hash, embedding, model, observed_at)
         values ($1, $2, $3, $4, $5, $6::vector, $7, $8)
         on conflict (organisation_id, definition_id, object_id) do update set
           text_hash = excluded.text_hash, embedding = excluded.embedding, model = excluded.model, observed_at = excluded.observed_at`,
        [row.organisationId, row.siloId, row.definitionId, row.objectId, row.textHash, `[${row.embedding.join(',')}]`, row.model, row.observedAt]);
    }
  },

  /** Objects this refresh observed, unchanged, marked observed. */
  async observed(db: Queryable, definitionId: string, objectIds: readonly string[], at: string): Promise<void> {
    if (objectIds.length === 0) return;
    await db.query('update siloes.index_embeddings set observed_at = $3 where definition_id = $1 and object_id = any($2::uuid[])', [definitionId, objectIds, at]);
  },

  /** Objects a completed refresh did not observe (gone at the source), or all of a nomination's: let go. */
  async removeUnobserved(db: Queryable, definitionId: string, before: string | null): Promise<number> {
    const { rowCount } = before === null
      ? await db.query('delete from siloes.index_embeddings where definition_id = $1', [definitionId])
      : await db.query('delete from siloes.index_embeddings where definition_id = $1 and observed_at < $2', [definitionId, before]);
    return rowCount ?? 0;
  },

  /** A Silo's, purged with it. */
  async removeForSilo(db: Queryable, siloId: string): Promise<number> {
    const { rowCount } = await db.query('delete from siloes.index_embeddings where silo_id = $1', [siloId]);
    return rowCount ?? 0;
  },

  /** The objects nearest in meaning to a vector, of these nominations: most similar first. */
  async nearest(db: Queryable, definitionIds: readonly string[], vector: readonly number[], limit: number): Promise<{ definitionId: string; objectId: string; similarity: number }[]> {
    if (definitionIds.length === 0) return [];
    const { rows } = await db.query(
      `select definition_id as "definitionId", object_id as "objectId", 1 - (embedding <=> $2::vector) as similarity
         from siloes.index_embeddings where definition_id = any($1::uuid[])
         order by embedding <=> $2::vector limit $3`,
      [definitionIds, `[${vector.join(',')}]`, limit]);
    return (rows as { definitionId: string; objectId: string; similarity: string | number }[]).map((r) => ({ ...r, similarity: Number(r.similarity) }));
  },
};
