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
};
