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
    & { discoveredBy?: string | null; linkTypeId?: string | null; routeId?: string | null; rule?: NewRelationshipPattern['rule'] | undefined; meaning?: NewRelationshipPattern['meaning'] | undefined }): Promise<RelationshipPattern | undefined> {
    // The rule (C.H.A.O.S, ENG-641: how the key compares, exact unless converted or of several fields).
    const { rows } = await db.query(
      `insert into ontology.relationship_patterns (id, organisation_id, holder_connection_id, holder_object, holder_field, target_connection_id,
         target_object, target_field, expected_cardinality, state, confidence, confidence_method, origin, discovered_by, link_type_id, route_id, rule, meaning)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, coalesce($17::jsonb, '{"compare": "exact"}'::jsonb), $18::jsonb)
       on conflict (organisation_id, holder_connection_id, holder_object, holder_field, target_connection_id, target_object, target_field) do nothing
       returning ${relationshipPatternTable.select}`,
      [row.id, row.organisationId, row.holderConnectionId, row.holderObject, row.holderField, row.targetConnectionId, row.targetObject, row.targetField,
        row.expectedCardinality, row.state, row.confidence, row.confidenceMethod, row.origin, row.discoveredBy ?? null, row.linkTypeId ?? null, row.routeId ?? null,
        row.rule === undefined ? null : JSON.stringify(row.rule), row.meaning === undefined || row.meaning === null ? null : JSON.stringify(row.meaning)]);
    return rows[0] as RelationshipPattern | undefined;
  },

  /** Stage 9 (ENG-645): a piece of evidence's markings gathered onto its pattern; none is ever taken off. */
  async addMarkings(db: Queryable, id: string, markingIds: readonly string[]): Promise<void> {
    if (markingIds.length === 0) return;
    await db.query(
      `update ontology.relationship_patterns
          set marking_ids = (select coalesce(array_agg(distinct m order by m), '{}') from unnest(marking_ids || $2::uuid[]) as m)
        where id = $1 and not (marking_ids @> $2::uuid[])`, [id, markingIds]);
  },

  /** The pattern, locked for a change of its state or counts. */
  async lock(db: Queryable, id: string): Promise<RelationshipPattern | undefined> {
    const { rows } = await db.query(`select ${relationshipPatternTable.select} from ontology.relationship_patterns where id = $1 for update`, [id]);
    return rows[0] as RelationshipPattern | undefined;
  },

  /** Stage 12: a task needed these and was refused for their meaning: asked about first. */
  async markWanted(db: Queryable, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await db.query('update ontology.relationship_patterns set wanted_at = now() where id = any($1::uuid[])', [ids]);
  },

  /** Stage 12: the patterns named, those that exist (a person's answer decides only the links they were shown). */
  async findByIds(db: Queryable, ids: readonly string[]): Promise<RelationshipPattern[]> {
    if (ids.length === 0) return [];
    const { rows } = await db.query(`select ${relationshipPatternTable.select} from ontology.relationship_patterns where id = any($1::uuid[])`, [ids]);
    return rows as RelationshipPattern[];
  },

  /** Patterns with an end in this source object (and field, where named), not rejected: what a change there makes stale. */
  async onEnd(db: Queryable, connectionId: string, object: string, field: string | null): Promise<RelationshipPattern[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternTable.select} from ontology.relationship_patterns
        where state <> 'rejected'
          and ((holder_connection_id = $1 and holder_object = $2 and ($3::text is null or holder_field = $3))
            or (target_connection_id = $1 and target_object = $2 and ($3::text is null or target_field = $3)))`, [connectionId, object, field]);
    return rows as RelationshipPattern[];
  },

  /**
   * A connection's patterns a background run may test: those not yet tested, those stale, and, on a re-check, the found
   * links already proven; never one rejected or declared.
   */
  async candidatesFor(db: Queryable, connectionId: string, recheck: boolean, limit: number): Promise<RelationshipPattern[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternTable.select} from ontology.relationship_patterns
        where (holder_connection_id = $1 or target_connection_id = $1) and state <> 'rejected'
          and origin not in ('declared_key', 'person_declared')
          and (state in ('discovered', 'inferred') or stale or ($2 and state in ('validated', 'confirmed')))
        order by created_at limit $3`, [connectionId, recheck, limit]);
    return rows as RelationshipPattern[];
  },

  /** Patterns with an outcome: tested and validated or rejected, or decided by a person (stage 7: the scorer's labels). */
  async decided(db: Queryable, limit: number): Promise<RelationshipPattern[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternTable.select} from ontology.relationship_patterns
        where state in ('validated', 'confirmed', 'rejected') and origin not in ('declared_key', 'person_declared')
        order by updated_at desc limit $1`, [limit]);
    return rows as RelationshipPattern[];
  },

  /** The organisation's proven patterns' ends: what a new pattern may be like (CH-72). */
  async provenEnds(db: Queryable, limit: number): Promise<{ targetConnectionId: string; targetObject: string; targetField: string; holderField: string }[]> {
    const { rows } = await db.query(
      `select target_connection_id as "targetConnectionId", target_object as "targetObject", target_field as "targetField", holder_field as "holderField"
         from ontology.relationship_patterns where state in ('validated', 'confirmed') and not stale limit $1`, [limit]);
    return rows as { targetConnectionId: string; targetObject: string; targetField: string; holderField: string }[];
  },

  /** Patterns as a person lists them, each with its latest test's or decision's words, the latest changed first. */
  async listWithStatement(db: Queryable, filter: { state?: string | undefined; connectionId?: string | undefined }, limit: number)
    : Promise<(RelationshipPattern & { statement: string | null })[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternTable.select},
              -- What the latest test or decision found; discovery's word only where there is none (stage 7: a join written
              -- down adds discovery evidence, which never stands in for what a test found).
              (select e.statement from ontology.relationship_evidence e where e.pattern_id = p.id
                order by (e.kind <> 'discovery') desc, e.created_at desc, e.id desc limit 1) as statement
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
