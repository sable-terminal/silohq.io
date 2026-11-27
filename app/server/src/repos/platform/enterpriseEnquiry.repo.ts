// Data access for platform.enterprise_enquiries, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  enterpriseEnquiryTable,
  type EnterpriseEnquiry,
  type EnterpriseEnquiryChanges,
  type NewEnterpriseEnquiry,
} from '../../models/platform/enterpriseEnquiry.model.ts';

export const enterpriseEnquiryRepo = {
  insert(db: Queryable, row: NewEnterpriseEnquiry): Promise<EnterpriseEnquiry> {
    return insertRow(db, enterpriseEnquiryTable, row);
  },

  findById(db: Queryable, id: EnterpriseEnquiry['id']): Promise<EnterpriseEnquiry | undefined> {
    return findRow(db, enterpriseEnquiryTable, { id });
  },

  findByReference(
    db: Queryable,
    reference: EnterpriseEnquiry['reference'],
  ): Promise<EnterpriseEnquiry | undefined> {
    return findRow(db, enterpriseEnquiryTable, { reference });
  },

  update(
    db: Queryable,
    id: EnterpriseEnquiry['id'],
    changes: EnterpriseEnquiryChanges,
  ): Promise<EnterpriseEnquiry | undefined> {
    return updateRow(db, enterpriseEnquiryTable, { id }, changes);
  },

  remove(db: Queryable, id: EnterpriseEnquiry['id']): Promise<boolean> {
    return deleteRow(db, enterpriseEnquiryTable, { id });
  },

  async lockByReference(db: Queryable, reference: string): Promise<EnterpriseEnquiry | undefined> {
    const { rows } = await db.query(
      `select ${enterpriseEnquiryTable.select} from ${enterpriseEnquiryTable.sql} where reference = $1 for update`, [reference]);
    return rows[0] as EnterpriseEnquiry | undefined;
  },

  /** The newest first, in one status or every one. */
  async queue(db: Queryable, status: EnterpriseEnquiry['status'] | undefined, limit: number): Promise<EnterpriseEnquiry[]> {
    const { rows } = await db.query(
      `select ${enterpriseEnquiryTable.select} from ${enterpriseEnquiryTable.sql}
       where ($1::text is null or status = $1) order by created_at desc, id desc limit $2`, [status ?? null, limit]);
    return rows as EnterpriseEnquiry[];
  },

  /** Deletes enquiries closed before the instant given; how many. */
  async purgeClosedBefore(db: Queryable, before: string): Promise<number> {
    const { rowCount } = await db.query(
      `delete from ${enterpriseEnquiryTable.sql} where status = 'closed' and closed_at < $1`, [before]);
    return rowCount ?? 0;
  },
};
