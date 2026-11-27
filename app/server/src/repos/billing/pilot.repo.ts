// Data access for billing.pilots, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  pilotTable,
  type NewPilot,
  type Pilot,
  type PilotChanges,
} from '../../models/billing/pilot.model.ts';

export const pilotRepo = {
  insert(db: Queryable, row: NewPilot): Promise<Pilot> {
    return insertRow(db, pilotTable, row);
  },

  findById(db: Queryable, id: Pilot['id']): Promise<Pilot | undefined> {
    return findRow(db, pilotTable, { id });
  },

  findByOrganisationId(db: Queryable, organisationId: Pilot['organisationId']): Promise<Pilot | undefined> {
    return findRow(db, pilotTable, { organisationId });
  },

  update(db: Queryable, id: Pilot['id'], changes: PilotChanges): Promise<Pilot | undefined> {
    return updateRow(db, pilotTable, { id }, changes);
  },

  /** In the organisation's context: its pilot, locked for the change about to be made. */
  async lockForOrganisation(db: Queryable, organisationId: string): Promise<Pilot | undefined> {
    const { rows } = await db.query(`select ${pilotTable.select} from ${pilotTable.sql} where organisation_id = $1 for update`, [organisationId]);
    return rows[0] as Pilot | undefined;
  },

  async lockById(db: Queryable, id: string): Promise<Pilot | undefined> {
    const { rows } = await db.query(`select ${pilotTable.select} from ${pilotTable.sql} where id = $1 for update`, [id]);
    return rows[0] as Pilot | undefined;
  },

  /** Pilots with work due, across organisations: identifiers only (security definer). */
  async due(db: Queryable, now: string, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id as "organisationId", id from billing.pilots_due($1::timestamptz, $2)', [now, limit]);
    return rows as { organisationId: string; id: string }[];
  },
};
