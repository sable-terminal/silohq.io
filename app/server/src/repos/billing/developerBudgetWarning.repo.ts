// Data access for billing.developer_budget_warnings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// Developer Mode's budgets (ENG-725): each reaching 80% or 100%, once per subject, period and threshold.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  developerBudgetWarningTable,
  type DeveloperBudgetWarning,
  type DeveloperBudgetWarningChanges,
  type NewDeveloperBudgetWarning,
} from '../../models/billing/developerBudgetWarning.model.ts';

export const developerBudgetWarningRepo = {
  insert(db: Queryable, row: NewDeveloperBudgetWarning): Promise<DeveloperBudgetWarning> {
    return insertRow(db, developerBudgetWarningTable, row);
  },

  findById(db: Queryable, id: DeveloperBudgetWarning['id']): Promise<DeveloperBudgetWarning | undefined> {
    return findRow(db, developerBudgetWarningTable, { id });
  },

  findBySubjectKindAndSubjectIdAndPeriodStartAndThreshold(
    db: Queryable,
    key: Pick<DeveloperBudgetWarning, 'organisationId' | 'subjectKind' | 'subjectId' | 'periodStart' | 'threshold'>,
  ): Promise<DeveloperBudgetWarning | undefined> {
    return findRow(db, developerBudgetWarningTable, key);
  },

  update(
    db: Queryable,
    id: DeveloperBudgetWarning['id'],
    changes: DeveloperBudgetWarningChanges,
  ): Promise<DeveloperBudgetWarning | undefined> {
    return updateRow(db, developerBudgetWarningTable, { id }, changes);
  },

  /** Records a threshold reached unless it already was this period; whether it was recorded now. */
  async recordOnce(db: Queryable, row: Pick<DeveloperBudgetWarning, 'id' | 'organisationId' | 'subjectKind' | 'subjectId' | 'membershipId'
    | 'periodStart' | 'threshold' | 'usedTokens' | 'budgetTokens' | 'action' | 'reachedAt'>): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into billing.developer_budget_warnings
         (id, organisation_id, subject_kind, subject_id, membership_id, period_start, threshold, used_tokens, budget_tokens, action, reached_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict on constraint developer_budget_warnings_key do nothing`,
      [row.id, row.organisationId, row.subjectKind, row.subjectId, row.membershipId, row.periodStart, row.threshold, row.usedTokens,
        row.budgetTokens, row.action, row.reachedAt]);
    return rowCount === 1;
  },

  /** Warnings the holders of developer.manage have not been told of yet. */
  async unsent(db: Queryable): Promise<DeveloperBudgetWarning[]> {
    const { rows } = await db.query(
      `select ${developerBudgetWarningTable.select} from billing.developer_budget_warnings where notified_at is null order by created_at, id limit 100`);
    return rows as DeveloperBudgetWarning[];
  },
};
