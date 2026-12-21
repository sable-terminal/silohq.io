// Data access for siloes.data_silo_engine_users, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, type Queryable } from '../base.repo.ts';
import { dataSiloEngineUserTable, type DataSiloEngineUser } from '../../models/siloes/dataSiloEngineUser.model.ts';

export const dataSiloEngineUserRepo = {
  find(db: Queryable, membershipId: DataSiloEngineUser['membershipId']): Promise<DataSiloEngineUser | undefined> {
    return findRow(db, dataSiloEngineUserTable, { membershipId });
  },

  /** A person's engine user, made (or made again after it was dropped). */
  async record(db: Queryable, row: Pick<DataSiloEngineUser, 'organisationId' | 'membershipId' | 'engineUser'>): Promise<void> {
    await db.query(
      `insert into siloes.data_silo_engine_users (organisation_id, membership_id, engine_user) values ($1, $2, $3)
       on conflict (organisation_id, membership_id) do update set dropped_at = null`,
      [row.organisationId, row.membershipId, row.engineUser]);
  },

  /** The organisation's people's engine users not dropped. */
  async listLive(db: Queryable): Promise<DataSiloEngineUser[]> {
    const { rows } = await db.query(
      `select ${dataSiloEngineUserTable.select} from siloes.data_silo_engine_users where dropped_at is null order by created_at`);
    return rows as DataSiloEngineUser[];
  },

  async markDropped(db: Queryable, membershipId: string, at: string): Promise<void> {
    await db.query('update siloes.data_silo_engine_users set dropped_at = $2 where membership_id = $1', [membershipId, at]);
  },
};
