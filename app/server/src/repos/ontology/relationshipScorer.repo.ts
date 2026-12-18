// Data access for ontology.relationship_scorers, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  relationshipScorerTable,
  type NewRelationshipScorer,
  type RelationshipScorer,
  type RelationshipScorerChanges,
} from '../../models/ontology/relationshipScorer.model.ts';

export const relationshipScorerRepo = {
  insert(db: Queryable, row: NewRelationshipScorer): Promise<RelationshipScorer> {
    return insertRow(db, relationshipScorerTable, row);
  },

  findByOrganisationId(
    db: Queryable,
    organisationId: RelationshipScorer['organisationId'],
  ): Promise<RelationshipScorer | undefined> {
    return findRow(db, relationshipScorerTable, { organisationId });
  },

  update(
    db: Queryable,
    organisationId: RelationshipScorer['organisationId'],
    changes: RelationshipScorerChanges,
  ): Promise<RelationshipScorer | undefined> {
    return updateRow(db, relationshipScorerTable, { organisationId }, changes);
  },

  /** The organisation's scorer replaced by a new fit, its version one higher. */
  async save(db: Queryable, row: { organisationId: string; baseVersion: string; weights: number[]; fit: Record<string, unknown> }): Promise<RelationshipScorer> {
    const { rows } = await db.query(
      `insert into ontology.relationship_scorers (organisation_id, version, base_version, weights, fit)
       values ($1, 1, $2, $3::jsonb, $4::jsonb)
       on conflict (organisation_id) do update set version = ontology.relationship_scorers.version + 1, base_version = excluded.base_version,
         weights = excluded.weights, fit = excluded.fit, fitted_at = now()
       returning ${relationshipScorerTable.select}`, [row.organisationId, row.baseVersion, JSON.stringify(row.weights), JSON.stringify(row.fit)]);
    return rows[0] as RelationshipScorer;
  },
};
