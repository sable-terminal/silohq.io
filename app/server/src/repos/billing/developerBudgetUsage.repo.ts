// Data access for billing.developer_budget_usage, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// Developer Mode's budgets (ENG-725): the tokens charged through each credential, OAuth grant and person, per period.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  developerBudgetUsageTable,
  type DeveloperBudgetUsage,
  type DeveloperBudgetUsageChanges,
  type DeveloperBudgetUsagePrimaryKey,
  type NewDeveloperBudgetUsage,
} from '../../models/billing/developerBudgetUsage.model.ts';

export const developerBudgetUsageRepo = {
  insert(db: Queryable, row: NewDeveloperBudgetUsage): Promise<DeveloperBudgetUsage> {
    return insertRow(db, developerBudgetUsageTable, row);
  },

  findByKey(db: Queryable, key: DeveloperBudgetUsagePrimaryKey): Promise<DeveloperBudgetUsage | undefined> {
    return findRow(db, developerBudgetUsageTable, key);
  },

  update(
    db: Queryable,
    key: DeveloperBudgetUsagePrimaryKey,
    changes: DeveloperBudgetUsageChanges,
  ): Promise<DeveloperBudgetUsage | undefined> {
    return updateRow(db, developerBudgetUsageTable, key, changes);
  },

  /**
   * The row for a subject and period, made if absent and locked for the charge's transaction, so racing charges count one
   * after the other.
   */
  async lock(db: Queryable, row: Pick<DeveloperBudgetUsage, 'organisationId' | 'subjectKind' | 'subjectId' | 'periodStart'>): Promise<number> {
    await db.query(
      `insert into billing.developer_budget_usage (organisation_id, subject_kind, subject_id, period_start) values ($1, $2, $3, $4)
       on conflict do nothing`, [row.organisationId, row.subjectKind, row.subjectId, row.periodStart]);
    const { rows } = await db.query(
      `select tokens from billing.developer_budget_usage
        where organisation_id = $1 and subject_kind = $2 and subject_id = $3 and period_start = $4 for update`,
      [row.organisationId, row.subjectKind, row.subjectId, row.periodStart]);
    return Number((rows[0] as { tokens: string }).tokens);
  },

  /** Adds a charge's tokens to a locked row; returns the new total. */
  async add(db: Queryable, row: Pick<DeveloperBudgetUsage, 'organisationId' | 'subjectKind' | 'subjectId' | 'periodStart'>, tokens: number): Promise<number> {
    const { rows } = await db.query(
      `update billing.developer_budget_usage set tokens = tokens + $5
        where organisation_id = $1 and subject_kind = $2 and subject_id = $3 and period_start = $4 returning tokens`,
      [row.organisationId, row.subjectKind, row.subjectId, row.periodStart, tokens]);
    return Number((rows[0] as { tokens: string }).tokens);
  },

  /**
   * Whether a session is a developer session in the caller's organisation, and the organisation's budgets for it, through
   * iam.developer_session_controls. Undefined for any other session.
   */
  async sessionControls(db: Queryable, sessionId: string): Promise<{
    membershipId: string; credentialId: string | null; grantId: string | null; budgetPeriod: 'day' | 'period';
    budgetTokensPerson: number | null; budgetTokensCredential: number | null; budgetAction: 'alert' | 'refuse';
  } | undefined> {
    const { rows } = await db.query(
      `select membership_id as "membershipId", credential_id as "credentialId", grant_id as "grantId", budget_period as "budgetPeriod",
              budget_tokens_person as "budgetTokensPerson", budget_tokens_credential as "budgetTokensCredential", budget_action as "budgetAction"
         from iam.developer_session_controls($1)`, [sessionId]);
    const row = rows[0] as { membershipId: string; credentialId: string | null; grantId: string | null; budgetPeriod: 'day' | 'period';
      budgetTokensPerson: string | null; budgetTokensCredential: string | null; budgetAction: 'alert' | 'refuse' } | undefined;
    if (row === undefined) return undefined;
    return {
      ...row,
      budgetTokensPerson: row.budgetTokensPerson === null ? null : Number(row.budgetTokensPerson),
      budgetTokensCredential: row.budgetTokensCredential === null ? null : Number(row.budgetTokensCredential),
    };
  },
};
