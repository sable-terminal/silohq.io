// Data access for ontology.personal_model_reads, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  personalModelReadTable,
  type NewPersonalModelRead,
  type PersonalModelRead,
} from '../../models/ontology/personalModelRead.model.ts';

export const personalModelReadRepo = {
  insert(db: Queryable, row: NewPersonalModelRead): Promise<PersonalModelRead> {
    return insertRow(db, personalModelReadTable, row);
  },

  findById(db: Queryable, id: PersonalModelRead['id']): Promise<PersonalModelRead | undefined> {
    return findRow(db, personalModelReadTable, { id });
  },

  /** The latest reads of a person's own model, newest first, each with the name of who read it (iam.member_profiles). */
  async latestFor(db: Queryable, membershipId: string, limit: number): Promise<{ id: string; readBy: string; readByName: string; readAt: string }[]> {
    const { rows } = await db.query(
      `select r.id, r.read_by as "readBy", coalesce(nullif(btrim(p.first_name || ' ' || p.last_name), ''), 'Someone') as "readByName", r.read_at as "readAt"
         from ontology.personal_model_reads r left join iam.member_profiles p on p.membership_id = r.read_by
        where r.membership_id = $1 order by r.read_at desc, r.id desc limit $2`, [membershipId, limit]);
    return (rows as { id: string; readBy: string; readByName: string; readAt: string | Date }[])
      .map((r) => ({ ...r, readAt: r.readAt instanceof Date ? r.readAt.toISOString() : r.readAt }));
  },
};
