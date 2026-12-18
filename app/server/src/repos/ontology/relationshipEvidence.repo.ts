// Data access for ontology.relationship_evidence, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// C.H.A.O.S (ENG-636): what each test or decision about a pattern found. Inserted, never changed.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  relationshipEvidenceTable,
  type NewRelationshipEvidence,
  type RelationshipEvidence,
} from '../../models/ontology/relationshipEvidence.model.ts';

export const relationshipEvidenceRepo = {
  insert(db: Queryable, row: NewRelationshipEvidence): Promise<RelationshipEvidence> {
    return insertRow(db, relationshipEvidenceTable, row);
  },

  findById(db: Queryable, id: RelationshipEvidence['id']): Promise<RelationshipEvidence | undefined> {
    return findRow(db, relationshipEvidenceTable, { id });
  },

  /** Every fingerprint already tested for the pattern (16 hex characters each), so a repeat counts once (CH-34). */
  async fingerprintsOf(db: Queryable, patternId: string): Promise<Set<string>> {
    const { rows } = await db.query(
      'select fingerprints from ontology.relationship_evidence where pattern_id = $1 and fingerprints is not null', [patternId]);
    const out = new Set<string>();
    for (const r of rows as { fingerprints: Buffer }[]) {
      const hex = r.fingerprints.toString('hex');
      for (let i = 0; i < hex.length; i += 16) out.add(hex.slice(i, i + 16));
    }
    return out;
  },

  /** The pattern's evidence, latest first. */
  /** Each pattern's first discovery evidence: what discovery saw before any test (stage 7: the scorer's features). */
  async firstDiscoveries(db: Queryable, patternIds: readonly string[]): Promise<{ patternId: string; tested: number; matched: number }[]> {
    if (patternIds.length === 0) return [];
    const { rows } = await db.query(
      `select distinct on (pattern_id) pattern_id as "patternId", tested, matched from ontology.relationship_evidence
        where pattern_id = any($1::uuid[]) and kind = 'discovery' order by pattern_id, created_at, id`, [patternIds]);
    return rows as { patternId: string; tested: number; matched: number }[];
  },

  async forPattern(db: Queryable, patternId: string, limit: number): Promise<RelationshipEvidence[]> {
    const { rows } = await db.query(
      `select ${relationshipEvidenceTable.select} from ontology.relationship_evidence where pattern_id = $1 order by created_at desc, id desc limit $2`,
      [patternId, limit]);
    return rows as RelationshipEvidence[];
  },
};
