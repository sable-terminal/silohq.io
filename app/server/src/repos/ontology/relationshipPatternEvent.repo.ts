// Data access for ontology.relationship_pattern_events, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  relationshipPatternEventTable,
  type NewRelationshipPatternEvent,
  type RelationshipPatternEvent,
} from '../../models/ontology/relationshipPatternEvent.model.ts';

export const relationshipPatternEventRepo = {
  insert(db: Queryable, row: NewRelationshipPatternEvent): Promise<RelationshipPatternEvent> {
    return insertRow(db, relationshipPatternEventTable, row);
  },

  findById(db: Queryable, id: RelationshipPatternEvent['id']): Promise<RelationshipPatternEvent | undefined> {
    return findRow(db, relationshipPatternEventTable, { id });
  },

  /** The pattern's history, latest first. */
  async forPattern(db: Queryable, patternId: string, limit: number): Promise<RelationshipPatternEvent[]> {
    const { rows } = await db.query(
      `select ${relationshipPatternEventTable.select} from ontology.relationship_pattern_events where pattern_id = $1 order by created_at desc, id desc limit $2`,
      [patternId, limit]);
    return rows as RelationshipPatternEvent[];
  },

  /**
   * Stage 9 (ENG-645): when the pattern last began to stand unbroken: the latest change that made it proven or confirmed
   * and not stale again after it was rejected or made stale; null where it never was either (it has stood since the map
   * first saw it).
   */
  async standingSince(db: Queryable, patternId: string): Promise<string | null> {
    const { rows } = await db.query<{ at: string | null }>(
      `with broken as (
         select created_at, id from ontology.relationship_pattern_events
          where pattern_id = $1 and (stale or to_state = 'rejected') order by created_at desc, id desc limit 1)
       select min(e.created_at) as at
         from ontology.relationship_pattern_events e, broken b
        where e.pattern_id = $1 and (e.created_at, e.id) > (b.created_at, b.id) and not e.stale and e.to_state in ('validated', 'confirmed')`,
      [patternId]);
    return rows[0]?.at ?? null;
  },
};
