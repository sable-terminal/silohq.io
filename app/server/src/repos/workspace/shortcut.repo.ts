// Data access for workspace.shortcuts, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  shortcutTable,
  type NewShortcut,
  type Shortcut,
  type ShortcutChanges,
} from '../../models/workspace/shortcut.model.ts';

export const shortcutRepo = {
  insert(db: Queryable, row: NewShortcut): Promise<Shortcut> {
    return insertRow(db, shortcutTable, row);
  },

  findById(db: Queryable, id: Shortcut['id']): Promise<Shortcut | undefined> {
    return findRow(db, shortcutTable, { id });
  },

  update(db: Queryable, id: Shortcut['id'], changes: ShortcutChanges): Promise<Shortcut | undefined> {
    return updateRow(db, shortcutTable, { id }, changes);
  },

  remove(db: Queryable, id: Shortcut['id']): Promise<boolean> {
    return deleteRow(db, shortcutTable, { id });
  },

  async listForMember(db: Queryable, membershipId: string): Promise<Shortcut[]> {
    const { rows } = await db.query(
      `select ${shortcutTable.select} from workspace.shortcuts where membership_id = $1 order by position, created_at`, [membershipId]);
    return rows as Shortcut[];
  },

  async countForMember(db: Queryable, membershipId: string): Promise<number> {
    const { rows } = await db.query('select count(*)::int as n from workspace.shortcuts where membership_id = $1', [membershipId]);
    return Number((rows[0] as { n: number }).n);
  },

  /** The next position down the rail for a member: max plus one, in the inserting transaction. */
  async nextPosition(db: Queryable, membershipId: string): Promise<number> {
    const { rows } = await db.query(
      'select coalesce(max(position), 0) + 1 as next from workspace.shortcuts where membership_id = $1', [membershipId]);
    return Number((rows[0] as { next: number }).next);
  },
};
