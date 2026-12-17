// Data access for ontology.relationship_patterns, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// C.H.A.O.S (ENG-636, D441): the relationship map's patterns. Changed only by the map service, which writes the evidence
// and the history beside each change (the migration's guard refuses a validation without a passing test).

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  relationshipPatternTable,
  type NewRelationshipPattern,
  type RelationshipPattern,
  type RelationshipPatternChanges,
} from '../../models/ontology/relationshipPattern.model.ts';

export const relationshipPatternRepo = {
  insert(db: Queryable, row: NewRelationshipPattern): Promise<RelationshipPattern> {
    return insertRow(db, relationshipPatternTable, row);
  },

  findById(db: Queryable, id: RelationshipPattern['id']): Promise<RelationshipPattern | undefined> {
    return findRow(db, relationshipPatternTable, { id });
  },

  findByHolderConnectionIdAndHolderObjectAndHolderFieldAndTargetConnectionIdAndTargetObjectAndTargetField(
    db: Queryable,
    key: Pick<RelationshipPattern, 'organisationId' | 'holderConnectionId' | 'holderObject' | 'holderField' | 'targetConnectionId' | 'targetObject' | 'targetField'>,
  ): Promise<RelationshipPattern | undefined> {
    return findRow(db, relationshipPatternTable, key);
  },

  update(
    db: Queryable,
    id: RelationshipPattern['id'],
    changes: RelationshipPatternChanges,
  ): Promise<RelationshipPattern | undefined> {
    return updateRow(db, relationshipPatternTable, { id }, changes);
  },

  /**
   * Enters a pattern unless one with the same ends exists already (two questions entering one route at once): the row
   * entered, or undefined where another got there first.
   */
  async insertUnlessPresent(db: Queryable, row: Pick<NewRelationshipPattern, 'id' | 'organisationId' | 'holderConnectionId' | 'holderObject' | 'holderField'
    | 'targetConnectionId' | 'targetObject' | 'targetField' | 'expectedCardinality' | 'state' | 'confidence' | 'confidenceMethod' | 'origin'>
    & { discoveredBy?: string | null; linkTypeId?: string | null; routeId?: string | null }): Promise<RelationshipPattern | undefined> {
    const { rows } = await db.query(
      `insert into ontology.relationship_patterns (id, organisation_id, holder_connection_id, holder_object, holder_field, target_connection_id,
         target_object, target_field, expected_cardinality, state, confidence, confidence_method, origin, discovered_by, link_type_id, route_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       on conflict (organisation_id, holder_connection_id, holder_object, holder_field, target_connection_id, target_object, target_field) do nothing
       returning ${relationshipPatternTable.select}`,
      [row.id, row.organisationId, row.holderConnectionId, row.holderObject, row.holderField, row.targetConnectionId, row.targetObject, row.targetField,
        row.expectedCardinality, row.state, row.confidence, row.confidenceMethod, row.origin, row.discoveredBy ?? null, row.linkTypeId ?? null, row.routeId ?? null]);
    return rows[0] as RelationshipPattern | undefined;
  },

  /** The pattern, locked for a change of its state or counts. */
  async lock(db: Queryable, id: string): Promise<RelationshipPattern | undefined> {
    const { rows } = await db.query(`select ${relationshipPatternTable.select} from ontology.relationship_patterns where id = $1 for update`, [id]);
    return rows[0] as RelationshipPattern | undefined;
  },

  /** Patterns still to be tested that a connection holds or is referred to by, the strongest first (CH-31). */
  async untestedFor(db: Queryable, connectionId: string, limit: number): Promise<RelationshipPattern[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternTable.select} from ontology.relationship_patterns
        where state in ('discovered', 'inferred') and not stale and (holder_connection_id = $1 or target_connection_id = $1)
        order by confidence desc, created_at limit $2`, [connectionId, limit]);
    return rows as RelationshipPattern[];
  },

  /** Patterns as a person lists them, each with its latest test's or decision's words, the latest changed first. */
  async listWithStatement(db: Queryable, filter: { state?: string | undefined; connectionId?: string | undefined }, limit: number)
    : Promise<(RelationshipPattern & { statement: string | null })[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternTable.select},
              (select e.statement from ontology.relationship_evidence e where e.pattern_id = p.id order by e.created_at desc, e.id desc limit 1) as statement
         from ontology.relationship_patterns p
        where ($1::text is null or p.state = $1) and ($2::uuid is null or p.holder_connection_id = $2 or p.target_connection_id = $2)
        order by p.updated_at desc, p.id limit $3`, [filter.state ?? null, filter.connectionId ?? null, limit]);
    return rows as (RelationshipPattern & { statement: string | null })[];
  },

  /** The organisation's patterns, the strongest first (for a map view and for tests). */
  async list(db: Queryable, limit: number): Promise<RelationshipPattern[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternTable.select} from ontology.relationship_patterns order by confidence desc, created_at limit $1`, [limit]);
    return rows as RelationshipPattern[];
  },
};
