// Data access for siloes.data_silo_database_access, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloDatabaseAccessTable,
  type DataSiloDatabaseAccess,
  type DataSiloDatabaseAccessChanges,
  type NewDataSiloDatabaseAccess,
} from '../../models/siloes/dataSiloDatabaseAccess.model.ts';

/** A person's access to one of the organisation's own databases: the highest of their grants. */
export interface DataSiloAccessOf {
  databaseId: string;
  engineName: string;
  level: 'read' | 'write';
}

export const dataSiloDatabaseAccessRepo = {
  insert(db: Queryable, row: NewDataSiloDatabaseAccess): Promise<DataSiloDatabaseAccess> {
    return insertRow(db, dataSiloDatabaseAccessTable, row);
  },

  findById(db: Queryable, id: DataSiloDatabaseAccess['id']): Promise<DataSiloDatabaseAccess | undefined> {
    return findRow(db, dataSiloDatabaseAccessTable, { id });
  },

  update(db: Queryable, id: DataSiloDatabaseAccess['id'], changes: DataSiloDatabaseAccessChanges): Promise<DataSiloDatabaseAccess | undefined> {
    return updateRow(db, dataSiloDatabaseAccessTable, { id }, changes);
  },

  /** A database's live grants, oldest first. */
  async listLive(db: Queryable, databaseId: string): Promise<DataSiloDatabaseAccess[]> {
    const { rows } = await db.query(
      `select ${dataSiloDatabaseAccessTable.select} from siloes.data_silo_database_access
       where database_id = $1 and revoked_at is null order by granted_at, id`, [databaseId]);
    return rows as DataSiloDatabaseAccess[];
  },

  /**
   * The databases a member may use, and how (ENG-687): a live grant names them, a scope they sit in or beneath, or the
   * whole organisation; the highest level of any. Only active databases; a membership no longer active has none.
   */
  async accessOf(db: Queryable, membershipId: string): Promise<DataSiloAccessOf[]> {
    const { rows } = await db.query(
      `select d.id as "databaseId", d.engine_name as "engineName",
              case when bool_or(a.level = 'write') then 'write' else 'read' end as level
       from siloes.data_silo_database_access a
       join siloes.data_silo_databases d on d.organisation_id = a.organisation_id and d.id = a.database_id and d.status = 'active'
       join iam.memberships m on m.organisation_id = a.organisation_id and m.id = $1 and m.status = 'active'
       where a.revoked_at is null
         and (a.grantee_membership_id = $1
              or a.grantee_organisation
              or a.grantee_scope_id in (
                select es.id from iam.scopes es
                join iam.scopes s on s.organisation_id = es.organisation_id and s.path <@ es.path
                join iam.scope_memberships sm on sm.organisation_id = s.organisation_id and sm.scope_id = s.id
                where sm.membership_id = $1 and sm.inactive_since is null))
       group by d.id, d.engine_name
       order by d.engine_name`, [membershipId]);
    return rows as DataSiloAccessOf[];
  },
};
