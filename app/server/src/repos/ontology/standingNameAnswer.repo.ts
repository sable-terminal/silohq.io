// Data access for ontology.standing_name_answers, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  standingNameAnswerTable,
  type NewStandingNameAnswer,
  type StandingNameAnswer,
  type StandingNameAnswerChanges,
} from '../../models/ontology/standingNameAnswer.model.ts';

export const standingNameAnswerRepo = {
  insert(db: Queryable, row: NewStandingNameAnswer): Promise<StandingNameAnswer> {
    return insertRow(db, standingNameAnswerTable, row);
  },

  findById(db: Queryable, id: StandingNameAnswer['id']): Promise<StandingNameAnswer | undefined> {
    return findRow(db, standingNameAnswerTable, { id });
  },

  update(
    db: Queryable,
    id: StandingNameAnswer['id'],
    changes: StandingNameAnswerChanges,
  ): Promise<StandingNameAnswer | undefined> {
    return updateRow(db, standingNameAnswerTable, { id }, changes);
  },

  /** The answers standing now (not withdrawn), oldest first. */
  async listOpen(db: Queryable, limit = 500): Promise<StandingNameAnswer[]> {
    const { rows } = await db.query(
      `select ${standingNameAnswerTable.select} from ontology.standing_name_answers where withdrawn_at is null order by decided_at, id limit $1`, [limit]);
    return rows as StandingNameAnswer[];
  },

  /** The answer standing now for one key and name, locked, if there is one. */
  async lockOpenFor(db: Queryable, target: { connectionId: string; object: string; field: string }, name: string): Promise<StandingNameAnswer | undefined> {
    const { rows } = await db.query(
      `select ${standingNameAnswerTable.select} from ontology.standing_name_answers
        where withdrawn_at is null and target_connection_id = $1 and target_object = $2 and target_field = $3 and lower(name) = lower($4) for update`,
      [target.connectionId, target.object, target.field, name]);
    return rows[0] as StandingNameAnswer | undefined;
  },

  /** Counts a use: how many links it decided this time. */
  async recordUses(db: Queryable, id: string, decided: number): Promise<void> {
    await db.query('update ontology.standing_name_answers set uses = uses + $2, last_used_at = now() where id = $1', [id, decided]);
  },
};
