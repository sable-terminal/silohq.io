// Data access for ontology.question_plans, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  questionPlanTable,
  type NewQuestionPlan,
  type QuestionPlan,
  type QuestionPlanChanges,
} from '../../models/ontology/questionPlan.model.ts';

export const questionPlanRepo = {
  insert(db: Queryable, row: NewQuestionPlan): Promise<QuestionPlan> {
    return insertRow(db, questionPlanTable, row);
  },

  findById(db: Queryable, id: QuestionPlan['id']): Promise<QuestionPlan | undefined> {
    return findRow(db, questionPlanTable, { id });
  },

  findByQuestionKey(
    db: Queryable,
    key: Pick<QuestionPlan, 'organisationId' | 'questionKey'>,
  ): Promise<QuestionPlan | undefined> {
    return findRow(db, questionPlanTable, key);
  },

  update(
    db: Queryable,
    id: QuestionPlan['id'],
    changes: QuestionPlanChanges,
  ): Promise<QuestionPlan | undefined> {
    return updateRow(db, questionPlanTable, { id }, changes);
  },

  /**
   * ENG-830: the plan a question was checked into, kept for its key; a question planned again (asked to work harder, or
   * rephrased) replaces it.
   */
  async remember(db: Queryable, row: Pick<QuestionPlan, 'id' | 'organisationId' | 'questionKey' | 'compiledManifestId' | 'planBindingId'
    | 'ontologyVersionId' | 'createdByMembershipId'> & { kind?: QuestionPlan['kind']; sealed?: Buffer | null }): Promise<void> {
    await db.query(
      `insert into ontology.question_plans (id, organisation_id, question_key, kind, compiled_manifest_id, plan_binding_id, sealed, ontology_version_id,
         created_by_membership_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (organisation_id, question_key) do update set kind = excluded.kind, compiled_manifest_id = excluded.compiled_manifest_id,
         plan_binding_id = excluded.plan_binding_id, sealed = excluded.sealed, ontology_version_id = excluded.ontology_version_id, uses = 1, last_used_at = now()`,
      [row.id, row.organisationId, row.questionKey, row.kind ?? 'plan', row.compiledManifestId, row.planBindingId, row.sealed ?? null, row.ontologyVersionId,
        row.createdByMembershipId]);
  },

  /** ENG-830: a kept plan used again: counted, and when. */
  async used(db: Queryable, id: QuestionPlan['id']): Promise<void> {
    await db.query('update ontology.question_plans set uses = uses + 1, last_used_at = now() where id = $1', [id]);
  },
};
