// Data access for ontology.relationship_chains, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  relationshipChainTable,
  type NewRelationshipChain,
  type RelationshipChain,
  type RelationshipChainChanges,
} from '../../models/ontology/relationshipChain.model.ts';

export const relationshipChainRepo = {
  insert(db: Queryable, row: NewRelationshipChain): Promise<RelationshipChain> {
    return insertRow(db, relationshipChainTable, row);
  },

  findById(db: Queryable, id: RelationshipChain['id']): Promise<RelationshipChain | undefined> {
    return findRow(db, relationshipChainTable, { id });
  },

  findBySignature(
    db: Queryable,
    key: Pick<RelationshipChain, 'organisationId' | 'signature'>,
  ): Promise<RelationshipChain | undefined> {
    return findRow(db, relationshipChainTable, key);
  },

  update(
    db: Queryable,
    id: RelationshipChain['id'],
    changes: RelationshipChainChanges,
  ): Promise<RelationshipChain | undefined> {
    return updateRow(db, relationshipChainTable, { id }, changes);
  },

  /** A chain an answer crossed: entered the first time, its uses counted and when it was last proven each time after (CH-79). */
  async prove(db: Queryable, row: Pick<NewRelationshipChain, 'id' | 'organisationId' | 'hops' | 'signature' | 'multiplies'>): Promise<RelationshipChain> {
    const { rows } = await db.query(
      `insert into ontology.relationship_chains (id, organisation_id, hops, signature, multiplies)
       values ($1, $2, $3, $4, $5)
       on conflict (organisation_id, signature) do update
         set uses = ontology.relationship_chains.uses + 1, last_proven_at = now(), multiplies = excluded.multiplies
       returning ${relationshipChainTable.select}`,
      [row.id, row.organisationId, JSON.stringify(row.hops), row.signature, row.multiplies]);
    return rows[0] as RelationshipChain;
  },

  /** The organisation's chains, the most recently proven first. */
  async recent(db: Queryable, limit: number): Promise<RelationshipChain[]> {
    const { rows } = await db.query(
      `select ${relationshipChainTable.select} from ontology.relationship_chains order by last_proven_at desc, id limit $1`, [limit]);
    return rows as RelationshipChain[];
  },
};
