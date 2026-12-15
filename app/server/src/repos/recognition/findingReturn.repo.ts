// Data access for recognition.finding_returns, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app, append only (ENG-609): a decision that came back is kept as it was.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  findingReturnTable,
  type FindingReturn,
  type NewFindingReturn,
} from '../../models/recognition/findingReturn.model.ts';

export const findingReturnRepo = {
  insert(db: Queryable, row: NewFindingReturn): Promise<FindingReturn> {
    return insertRow(db, findingReturnTable, row);
  },

  findById(db: Queryable, id: FindingReturn['id']): Promise<FindingReturn | undefined> {
    return findRow(db, findingReturnTable, { id });
  },

  findByFindingIdAndMembershipId(
    db: Queryable,
    key: Pick<FindingReturn, 'organisationId' | 'findingId' | 'membershipId'>,
  ): Promise<FindingReturn | undefined> {
    return findRow(db, findingReturnTable, key);
  },

  /** The decisions that came back on these findings: the organisation's, and one person's own where a membership is named. */
  async listFor(db: Queryable, findingIds: readonly string[], membershipId?: string): Promise<FindingReturn[]> {
    if (findingIds.length === 0) return [];
    const { rows } = await db.query(
      `select ${findingReturnTable.select} from recognition.finding_returns
        where finding_id = any($1::uuid[]) and (membership_id is null or membership_id = $2)`, [findingIds, membershipId ?? null]);
    return rows as FindingReturn[];
  },

  /** Every decision that came back on one finding, everyone's: carried to the next run's finding until decided again. */
  async listForFinding(db: Queryable, findingId: string): Promise<FindingReturn[]> {
    const { rows } = await db.query(`select ${findingReturnTable.select} from recognition.finding_returns where finding_id = $1`, [findingId]);
    return rows as FindingReturn[];
  },
};
