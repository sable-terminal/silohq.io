// Data access for ontology.relationship_lessons, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  relationshipLessonTable,
  type NewRelationshipLesson,
  type RelationshipLesson,
  type RelationshipLessonChanges,
} from '../../models/ontology/relationshipLesson.model.ts';

export const relationshipLessonRepo = {
  insert(db: Queryable, row: NewRelationshipLesson): Promise<RelationshipLesson> {
    return insertRow(db, relationshipLessonTable, row);
  },

  findById(db: Queryable, id: RelationshipLesson['id']): Promise<RelationshipLesson | undefined> {
    return findRow(db, relationshipLessonTable, { id });
  },

  update(
    db: Queryable,
    id: RelationshipLesson['id'],
    changes: RelationshipLessonChanges,
  ): Promise<RelationshipLesson | undefined> {
    return updateRow(db, relationshipLessonTable, { id }, changes);
  },

  /** ENG-800: the lessons in force (not forgotten), oldest first. */
  async listOpen(db: Queryable, limit = 1_000): Promise<RelationshipLesson[]> {
    const { rows } = await db.query(
      `select ${relationshipLessonTable.select} from ontology.relationship_lessons where forgotten_at is null order by learned_at, id limit $1`, [limit]);
    return rows as RelationshipLesson[];
  },

  /** The name lesson in force for one key and name, locked, if there is one. */
  async lockOpenName(db: Queryable, target: { connectionId: string; object: string; field: string }, name: string): Promise<RelationshipLesson | undefined> {
    const { rows } = await db.query(
      `select ${relationshipLessonTable.select} from ontology.relationship_lessons
        where kind = 'name' and forgotten_at is null and target_connection_id = $1 and target_object = $2 and target_field = $3 and lower(name) = lower($4) for update`,
      [target.connectionId, target.object, target.field, name]);
    return rows[0] as RelationshipLesson | undefined;
  },

  /** The system lesson in force for a connection, locked, if there is one. */
  async lockOpenSystem(db: Queryable, connectionId: string): Promise<RelationshipLesson | undefined> {
    const { rows } = await db.query(
      `select ${relationshipLessonTable.select} from ontology.relationship_lessons
        where kind = 'system' and forgotten_at is null and holder_connection_id = $1 for update`, [connectionId]);
    return rows[0] as RelationshipLesson | undefined;
  },

  /** Counts a use: how many links it was applied to this time. */
  async recordUses(db: Queryable, id: string, applied: number): Promise<void> {
    await db.query('update ontology.relationship_lessons set uses = uses + $2, last_used_at = now() where id = $1', [id, applied]);
  },
};
