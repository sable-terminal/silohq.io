// Data access for workspace.ask_checks, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import { askCheckTable, type AskCheck, type NewAskCheck } from '../../models/workspace/askCheck.model.ts';

export const askCheckRepo = {
  insert(db: Queryable, row: NewAskCheck): Promise<AskCheck> {
    return insertRow(db, askCheckTable, row);
  },

  findById(db: Queryable, id: AskCheck['id']): Promise<AskCheck | undefined> {
    return findRow(db, askCheckTable, { id });
  },

  findByTurnId(
    db: Queryable,
    key: Pick<AskCheck, 'organisationId' | 'turnId'>,
  ): Promise<AskCheck | undefined> {
    return findRow(db, askCheckTable, key);
  },

  remove(db: Queryable, id: AskCheck['id']): Promise<boolean> {
    return deleteRow(db, askCheckTable, { id });
  },

  /** A person's checks, oldest first. */
  async listMine(db: Queryable, ownerMembershipId: string): Promise<AskCheck[]> {
    const { rows } = await db.query(
      `select ${askCheckTable.select} from workspace.ask_checks where owner_membership_id = $1 order by created_at, id limit 200`, [ownerMembershipId]);
    return rows as AskCheck[];
  },
};
