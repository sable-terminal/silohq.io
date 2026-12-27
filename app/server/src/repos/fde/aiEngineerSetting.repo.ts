// Data access for fde.ai_engineer_settings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  aiEngineerSettingTable,
  type AiEngineerSetting,
  type AiEngineerSettingChanges,
  type NewAiEngineerSetting,
} from '../../models/fde/aiEngineerSetting.model.ts';

export const aiEngineerSettingRepo = {
  insert(db: Queryable, row: NewAiEngineerSetting): Promise<AiEngineerSetting> {
    return insertRow(db, aiEngineerSettingTable, row);
  },

  findByOrganisationId(
    db: Queryable,
    organisationId: AiEngineerSetting['organisationId'],
  ): Promise<AiEngineerSetting | undefined> {
    return findRow(db, aiEngineerSettingTable, { organisationId });
  },

  update(
    db: Queryable,
    organisationId: AiEngineerSetting['organisationId'],
    changes: AiEngineerSettingChanges,
  ): Promise<AiEngineerSetting | undefined> {
    return updateRow(db, aiEngineerSettingTable, { organisationId }, changes);
  },

  /** The organisation's row, made with the defaults the first time it is needed. */
  async ensure(db: Queryable, organisationId: string): Promise<AiEngineerSetting> {
    await db.query('insert into fde.ai_engineer_settings (organisation_id) values ($1) on conflict (organisation_id) do nothing', [organisationId]);
    return (await findRow(db, aiEngineerSettingTable, { organisationId }))!;
  },

  /**
   * The row, locked until the transaction ends: every charge to an engagement of the organisation takes it, so two at
   * once cannot both pass the monthly limit (ENG-763).
   */
  async lockForCharge(db: Queryable, organisationId: string): Promise<AiEngineerSetting> {
    await db.query('insert into fde.ai_engineer_settings (organisation_id) values ($1) on conflict (organisation_id) do nothing', [organisationId]);
    const { rows } = await db.query(`select ${aiEngineerSettingTable.select} from fde.ai_engineer_settings where organisation_id = $1 for update`, [organisationId]);
    return rows[0] as AiEngineerSetting;
  },
};
